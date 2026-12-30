"""
app/bot/webhook.py — FastAPI router untuk Telegram webhook
Menggantikan doPost() di Google Apps Script
"""
import asyncio
import hmac
import logging
import time
import traceback
from collections import OrderedDict
from fastapi import APIRouter, Request, Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession
from app.database.connection import get_db
from app.config import settings
from app.utils.auth import is_user_authenticated, authenticate_user, get_or_create_user
from app.bot import telegram_client as tg
from app.bot.callbacks import handle_callback_query
from app.agent.hermes import HermesAgent

logger = logging.getLogger(__name__)
router = APIRouter()

# Cache LRU sederhana untuk deduplikasi callback & retry media Telegram (in-memory, 1 worker)
_processed_callbacks: OrderedDict[str, None] = OrderedDict()
_processed_media_messages: OrderedDict[tuple[int, int, str], None] = OrderedDict()
_background_tasks: set[asyncio.Task] = set()
_DEDUP_MAX_SIZE = 1000


def _mark_seen(cache: OrderedDict, key) -> bool:
    """Return True jika key baru (ditandai sekarang), False jika sudah pernah diproses."""
    if key in cache:
        return False
    cache[key] = None
    while len(cache) > _DEDUP_MAX_SIZE:
        cache.popitem(last=False)
    return True


def _spawn_background_task(coro) -> asyncio.Task:
    """Simpan referensi kuat ke background task agar tidak di-GC di tengah eksekusi."""
    task = asyncio.create_task(coro)
    _background_tasks.add(task)
    task.add_done_callback(_background_tasks.discard)
    return task


@router.post("/webhook")
@router.post("/webhook/ingest")
async def webhook(request: Request, db: AsyncSession = Depends(get_db)):
    """
    Entry point utama — semua update dari Telegram masuk sini
    (langsung lewat /webhook atau melalui Cloudflare Worker Queue ke /webhook/ingest).
    """
    expected_secret = (getattr(settings, "telegram_webhook_secret", "") or "").strip()
    if expected_secret and expected_secret != "change_this_to_a_random_webhook_secret":
        header_secret = (request.headers.get("x-telegram-bot-api-secret-token") or "").strip()
        if not header_secret or not hmac.compare_digest(header_secret, expected_secret):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Forbidden")

    try:
        update = await request.json()

        # ── Callback Query (tombol inline) ──
        if "callback_query" in update:
            cb = update["callback_query"]
            cb_id = cb["id"]

            cb_msg = cb.get("message") or {}
            cb_chat = cb_msg.get("chat") or {}
            cb_chat_id = cb_chat.get("id")
            cb_chat_type = cb_chat.get("type")
            cb_thread_id = cb_msg.get("message_thread_id")
            cb_from_id = (cb.get("from") or {}).get("id")
            cb_data = cb.get("data", "")

            if cb_chat_type in ("group", "supergroup"):
                if isinstance(cb_chat_id, int) and cb_chat_id < 0:
                    from app.services.purchase_request_alert_service import remember_supergroup_chat_id
                    remember_supergroup_chat_id(cb_chat_id)
                if settings.is_request_belanja_thread(cb_chat_id, cb_thread_id):
                    # Topic Khusus Request Belanja hanya untuk aktivitas request belanja, bukan pencatatan
                    if not cb_data.startswith(("req_app:", "req_rej:", "req_view:", "req_ord:", "req_ref:", "req_ful:")):
                        return {"ok": True}
                elif not settings.is_thread_allowed(cb_thread_id):
                    return {"ok": True}
            if cb_chat_type == "private" and cb_from_id is not None:
                if not await is_user_authenticated(db, cb_from_id):
                    return {"ok": True}

            # Deduplikasi
            if not _mark_seen(_processed_callbacks, cb_id):
                return {"ok": True}

            _spawn_background_task(_process_callback(cb))
            return {"ok": True}

        # ── Pesan Biasa ──
        message = update.get("message")
        if not message:
            return {"ok": True}

        chat_id = message["chat"]["id"]
        chat_type = message["chat"]["type"]
        thread_id = message.get("message_thread_id")
        sender_id = message["from"]["id"]
        sender_username = message["from"].get("username")
        sender_name = (
            message["from"].get("first_name", "")
            + (" " + message["from"].get("last_name", "") if message["from"].get("last_name") else "")
        ).strip()
        text = (message.get("text") or "").strip()
        msg_id = message["message_id"]
        chat_username = message.get("chat", {}).get("username")

        # Build msg link
        msg_link = tg.build_msg_link(chat_id, chat_type, thread_id, msg_id, chat_username=chat_username)

        # ── Penautan Akun Pegawai via /start link_<token> atau /link <token> di chat private ──
        if chat_type == "private" and text:
            link_token: str | None = None
            if text.startswith("/start "):
                arg = text[7:].strip()
                if arg.startswith("link_"):
                    link_token = arg[5:].strip()
            elif text.startswith("/link "):
                link_token = text[6:].strip()

            if link_token is not None:
                from app.services.staff_auth_service import complete_staff_telegram_link

                ok, msg_text, _staff = await complete_staff_telegram_link(
                    db,
                    token=link_token,
                    telegram_id=sender_id,
                    telegram_username=sender_username,
                    telegram_display_name=sender_name,
                )
                await db.commit()
                prefix = "✅ " if ok else "⚠️ "
                await tg.send_message(chat_id, prefix + msg_text, thread_id)
                return {"ok": True}

        # ── Autentikasi ──
        is_authorized = False

        if chat_type == "private":
            if await is_user_authenticated(db, sender_id):
                is_authorized = True
            else:
                caption_text = (message.get("caption") or "").strip()
                if text == settings.bot_password or caption_text == settings.bot_password:
                    await authenticate_user(db, sender_id, sender_name)
                    await db.commit()
                    await tg.send_message(chat_id, "🔓 *Akses Diterima! Selamat datang.*", thread_id)
                    # Lanjut ke pipeline normal (menu tampil dari classify_intent)
                    is_authorized = True
                else:
                    await tg.send_message(chat_id, "🔒 *Bot Terkunci.* Masukkan password.", thread_id)
                    return {"ok": True}

        elif chat_type in ("group", "supergroup"):
            if isinstance(chat_id, int) and chat_id < 0:
                from app.services.purchase_request_alert_service import remember_supergroup_chat_id
                remember_supergroup_chat_id(chat_id)
            # Topic Khusus Request Belanja hanya menampilkan feed aktivitas, tidak ada pencatatan pesan
            if settings.is_request_belanja_thread(chat_id, thread_id):
                return {"ok": True}
            if settings.is_thread_allowed(thread_id):
                is_authorized = True

        if not is_authorized:
            return {"ok": True}

        # ── Get or create user ──
        user = await get_or_create_user(db, sender_id, sender_name)
        await db.commit()

        # ── Media: foto atau dokumen gambar (struk dikirim sebagai file/document) ──
        photo_file_id: str | None = None
        if message.get("photo"):
            photo = message["photo"]
            # Pilih resolusi optimal (second-to-last untuk hemat bandwidth)
            photo_idx = len(photo) - 2 if len(photo) > 1 else len(photo) - 1
            photo_file_id = photo[photo_idx]["file_id"]
        elif message.get("document"):
            doc = message["document"]
            mime_type = (doc.get("mime_type") or "").lower()
            file_name = (doc.get("file_name") or "").lower()
            if mime_type.startswith("image/") or file_name.endswith((".jpg", ".jpeg", ".png", ".webp", ".heic")):
                photo_file_id = doc.get("file_id")

        if photo_file_id:
            if not _mark_seen(_processed_media_messages, (chat_id, msg_id, photo_file_id)):
                logger.info(
                    "Duplicate photo webhook ignored (chat=%s msg=%s file_id=%s)",
                    chat_id,
                    msg_id,
                    photo_file_id,
                )
                return {"ok": True}

            caption = (message.get("caption") or "").strip()

            # Sisipkan context topic jika postingan berada di topic khusus
            topic_type = settings.get_thread_topic_type(thread_id)
            if topic_type == "tukar_cash" and "/tukercash" not in caption.lower():
                caption = f"{caption} /tukercash".strip()
            elif topic_type == "ongkir" and "ongkir" not in caption.lower():
                caption = f"{caption} (Kategori Ongkir)".strip()
            elif topic_type == "produksi" and "/produksi" not in caption.lower():
                caption = f"/produksi {caption}".strip()

            # Download async di background untuk tidak block webhook Telegram
            _spawn_background_task(
                _process_photo(
                    file_id=photo_file_id,
                    caption=caption,
                    chat_id=chat_id,
                    thread_id=thread_id,
                    msg_link=msg_link,
                    user_id=user.id,
                    sender_name=sender_name,
                    db=db,
                )
            )
            return {"ok": True}

        # ── Media: voice note ──
        if message.get("voice"):
            file_id = message["voice"]["file_id"]
            if not _mark_seen(_processed_media_messages, (chat_id, msg_id, file_id)):
                logger.info(
                    "Duplicate voice webhook ignored (chat=%s msg=%s file_id=%s)",
                    chat_id,
                    msg_id,
                    file_id,
                )
                return {"ok": True}

            _spawn_background_task(
                _process_voice(
                    file_id=file_id,
                    chat_id=chat_id,
                    thread_id=thread_id,
                    msg_link=msg_link,
                    user_id=user.id,
                    db=db,
                )
            )
            return {"ok": True}

        # ── Teks (commands + natural language) ──
        if text:
            topic_type = settings.get_thread_topic_type(thread_id)
            if topic_type == "tukar_cash" and "/tukercash" not in text.lower():
                text = f"{text} /tukercash".strip()
            elif topic_type == "ongkir" and "ongkir" not in text.lower():
                text = f"{text} (Ongkir)".strip()
            elif topic_type == "produksi" and not text.lower().startswith("/"):
                text = f"/produksi {text}".strip()

            agent = HermesAgent(db, user.id, chat_id, thread_id)
            await agent.process(
                text=text,
                msg_link=msg_link,
                sender_name=sender_name,
            )
            await db.commit()

    except Exception as e:
        # Jangan telan exception: traceback wajib muncul di log container.
        traceback.print_exc()
        print(f"[WEBHOOK ERROR] {type(e).__name__}: {e}")

    return {"ok": True}


# ──────────────────────────────────────────────
# Background task helpers
# ──────────────────────────────────────────────

async def _process_callback(cb: dict) -> None:
    """Jalankan callback query dengan database session independen."""
    from app.database.connection import AsyncSessionLocal
    try:
        async with AsyncSessionLocal() as session:
            await handle_callback_query(cb, session)
            await session.commit()
    except Exception as e:
        traceback.print_exc()
        print(f"[_process_callback error] {e}")


async def _process_photo(
    file_id: str,
    caption: str,
    chat_id: int,
    thread_id: int | None,
    msg_link: str,
    user_id: int,
    sender_name: str,
    db: AsyncSession | None = None,
) -> None:
    """Download foto paralel dengan pengiriman pesan ack awal, lalu proses dengan Hermes Agent."""
    from app.database.connection import AsyncSessionLocal
    from app.utils.formatters import build_progress_text

    agent: HermesAgent | None = None
    ack_msg_id: int | None = None
    try:
        is_prod_photo = (
            settings.get_thread_topic_type(thread_id) == "produksi"
            or "/produksi" in (caption or "").lower()
        )
        t_dl0 = time.perf_counter()
        if is_prod_photo:
            base64_img = await tg.get_file_base64(file_id)
        else:
            # Kirim pesan "Memproses..." paralel dengan download foto agar karyawan langsung dapat respon.
            # Pakai return_exceptions=True agar ack_msg_id tetap tertangkap bila download gagal (no orphan message).
            dl_res, ack_res = await asyncio.gather(
                tg.get_file_base64(file_id),
                tg.send_message(
                    chat_id,
                    build_progress_text(1, "Menganalisis struk via AI...", total_steps=3),
                    thread_id,
                ),
                return_exceptions=True,
            )
            if isinstance(ack_res, dict):
                ack_msg_id = HermesAgent._extract_message_id(ack_res)
            if isinstance(dl_res, BaseException):
                raise dl_res
            base64_img = dl_res
        download_ms = round((time.perf_counter() - t_dl0) * 1000)

        async with AsyncSessionLocal() as session:
            try:
                agent = HermesAgent(session, user_id, chat_id, thread_id)
                await agent.process(
                    has_photo=True,
                    photo_base64=base64_img,
                    caption=caption,
                    msg_link=msg_link,
                    sender_name=sender_name,
                    download_ms=download_ms,
                    progress_msg_id=ack_msg_id,
                )
                await session.commit()
            except Exception:
                await session.rollback()
                raise
    except Exception as e:
        logger.exception("[_process_photo error] chat=%s user=%s: %s", chat_id, user_id, e)
        if not getattr(agent, "_error_notified", False):
            err_text = "❌ *Terjadi kendala saat memproses foto struk.*\nSilakan kirim ulang foto beberapa saat lagi."
            if ack_msg_id:
                res = await tg.edit_message(chat_id, ack_msg_id, err_text)
                if not isinstance(res, dict) or not res.get("ok"):
                    await tg.send_message(chat_id, err_text, thread_id)
            else:
                await tg.send_message(chat_id, err_text, thread_id)


async def _process_voice(
    file_id: str,
    chat_id: int,
    thread_id: int | None,
    msg_link: str,
    user_id: int,
    db: AsyncSession | None = None,
) -> None:
    """Download voice note dan proses dengan Hermes Agent."""
    from app.database.connection import AsyncSessionLocal
    agent: HermesAgent | None = None
    try:
        async with AsyncSessionLocal() as session:
            try:
                base64_audio = await tg.get_file_base64(file_id)
                agent = HermesAgent(session, user_id, chat_id, thread_id)
                await agent.process(
                    has_voice=True,
                    voice_base64=base64_audio,
                    msg_link=msg_link,
                )
                await session.commit()
            except Exception:
                await session.rollback()
                raise
    except Exception as e:
        logger.exception("[_process_voice error] chat=%s user=%s: %s", chat_id, user_id, e)
        if not getattr(agent, "_error_notified", False):
            await tg.send_message(
                chat_id,
                "❌ *Terjadi kendala saat memproses voice note.*\nSilakan kirim ulang beberapa saat lagi.",
                thread_id,
            )
