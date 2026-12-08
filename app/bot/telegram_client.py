"""
app/bot/telegram_client.py — Telegram API client (async httpx)
Pengganti UrlFetchApp GAS: sendMessage, editMessage, getFile, dll
"""
import httpx
import base64
import logging
from typing import Any
from app.config import settings

logger = logging.getLogger(__name__)
TELEGRAM_BASE = f"https://api.telegram.org/bot{settings.telegram_token}"


def _strip_url_buttons(reply_markup: dict | None) -> dict | None:
    """Buang tombol bertipe `url` dari inline keyboard bila Telegram menolak URL (mis. localhost/HTTP)."""
    if not isinstance(reply_markup, dict):
        return None
    kb = reply_markup.get("inline_keyboard")
    if not isinstance(kb, list):
        return None
    cleaned_rows: list[list[dict]] = []
    for row in kb:
        if not isinstance(row, list):
            continue
        kept = [btn for btn in row if isinstance(btn, dict) and not btn.get("url")]
        if kept:
            cleaned_rows.append(kept)
    return {"inline_keyboard": cleaned_rows} if cleaned_rows else None


def _build_retry_payload(
    payload: dict[str, Any], desc: str, *, allow_strip_markup: bool = True
) -> tuple[dict[str, Any], bool]:
    """Sesuaikan payload Telegram saat terjadi error thread, Markdown entity, atau URL button."""
    low = (desc or "").lower()
    fallback = dict(payload)
    modified = False

    if "message_thread_id" in fallback and "thread" in low:
        fallback.pop("message_thread_id", None)
        modified = True

    if "parse_mode" in fallback and ("parse" in low or "entity" in low):
        fallback.pop("parse_mode", None)
        modified = True

    if allow_strip_markup and "reply_markup" in fallback and (
        "url" in low or "button" in low or "reply_markup" in low
    ):
        stripped = _strip_url_buttons(fallback.get("reply_markup"))
        if stripped is not None and stripped != fallback.get("reply_markup"):
            fallback["reply_markup"] = stripped
        else:
            fallback.pop("reply_markup", None)
        modified = True

    return fallback, modified


def _get_base_url() -> str:
    """Bangun base URL Telegram API secara dinamis dari settings.telegram_token terbaru."""
    return f"https://api.telegram.org/bot{settings.telegram_token}"


async def send_message(
    chat_id: int,
    text: str,
    thread_id: int | None = None,
    reply_markup: dict | None = None,
    parse_mode: str | None = "Markdown",
) -> dict | None:
    """Kirim pesan Telegram. Return response JSON dengan fallback jika entity/thread/URL error."""
    payload: dict[str, Any] = {
        "chat_id": chat_id,
        "text": text,
    }
    if parse_mode:
        payload["parse_mode"] = parse_mode
    # Chat pribadi (chat_id > 0) tidak menggunakan thread/forum topic
    if thread_id and chat_id < 0:
        payload["message_thread_id"] = thread_id
    if reply_markup:
        payload["reply_markup"] = reply_markup

    base_url = _get_base_url()
    try:
        async with httpx.AsyncClient(timeout=15) as client:
            res = await client.post(f"{base_url}/sendMessage", json=payload)
            data = res.json()
            if not data.get("ok"):
                desc = str(data.get("description", ""))
                logger.warning(
                    "Telegram sendMessage failed (chat=%s thread=%s code=%s): %s",
                    chat_id,
                    payload.get("message_thread_id"),
                    data.get("error_code"),
                    desc,
                )
                payload_fallback, modified = _build_retry_payload(payload, desc)
                if modified:
                    res_fb = await client.post(f"{base_url}/sendMessage", json=payload_fallback)
                    fb_data = res_fb.json()
                    if not fb_data.get("ok"):
                        desc2 = str(fb_data.get("description", ""))
                        logger.warning(
                            "Telegram sendMessage fallback still failed (chat=%s): %s",
                            chat_id,
                            desc2,
                        )
                        payload_fallback2, modified2 = _build_retry_payload(payload_fallback, desc2)
                        if modified2:
                            res_fb2 = await client.post(
                                f"{base_url}/sendMessage", json=payload_fallback2
                            )
                            return res_fb2.json()
                    return fb_data
            return data
    except Exception as e:
        logger.error("Exception in send_message: %s", e)
        return None


async def edit_message(
    chat_id: int,
    message_id: int,
    text: str,
    reply_markup: dict | None = None,
    parse_mode: str | None = "Markdown",
) -> dict | None:
    """Edit pesan yang sudah ada (untuk update progress bar). Dilengkapi fallback jika entity/URL error."""
    payload: dict[str, Any] = {
        "chat_id": chat_id,
        "message_id": message_id,
        "text": text,
    }
    if parse_mode:
        payload["parse_mode"] = parse_mode
    if reply_markup:
        payload["reply_markup"] = reply_markup

    base_url = _get_base_url()
    try:
        async with httpx.AsyncClient(timeout=15) as client:
            res = await client.post(f"{base_url}/editMessageText", json=payload)
            data = res.json()
            if not data.get("ok"):
                desc = str(data.get("description", ""))
                if "message is not modified" in desc.lower():
                    return data

                logger.warning(
                    "Telegram editMessageText failed (chat=%s msg=%s code=%s): %s",
                    chat_id,
                    message_id,
                    data.get("error_code"),
                    desc,
                )
                payload_fallback, modified = _build_retry_payload(payload, desc)
                if modified:
                    res_fb = await client.post(
                        f"{base_url}/editMessageText", json=payload_fallback
                    )
                    fb_data = res_fb.json()
                    if not fb_data.get("ok") and "message is not modified" not in str(
                        fb_data.get("description", "")
                    ).lower():
                        logger.warning(
                            "Telegram editMessageText fallback failed (chat=%s msg=%s): %s",
                            chat_id,
                            message_id,
                            fb_data.get("description"),
                        )
                    return fb_data
            return data
    except Exception as e:
        logger.error("Exception in edit_message: %s", e)
        return None


async def answer_callback_query(callback_query_id: str, text: str = "") -> None:
    """Jawab callback query agar loading spinner hilang."""
    base_url = _get_base_url()
    try:
        async with httpx.AsyncClient(timeout=10) as client:
            await client.post(
                f"{base_url}/answerCallbackQuery",
                json={"callback_query_id": callback_query_id, "text": text},
            )
    except Exception:
        pass


async def update_progress(
    chat_id: int,
    msg_id: int,
    step: int,
    status: str,
    total_steps: int = 4,
) -> None:
    """Update progress bar di pesan yang sudah ada."""
    from app.utils.formatters import build_progress_text
    text = build_progress_text(step, status, total_steps)
    await edit_message(chat_id, msg_id, text)


async def get_file_base64(file_id: str) -> str | None:
    """
    Download file Telegram (foto/audio) dan return sebagai base64 string.
    Menggantikan getTelegramImageBase64 dan getTelegramVoiceBase64 dari GAS.
    """
    base_url = _get_base_url()
    try:
        async with httpx.AsyncClient(timeout=30) as client:
            # 1. Dapatkan file path
            res = await client.get(f"{base_url}/getFile", params={"file_id": file_id})
            data = res.json()
            if not data.get("ok"):
                logger.error("Telegram getFile failed: %s", data.get("description"))
                return None
            file_path = data["result"]["file_path"]

            # 2. Download file bytes
            file_url = f"https://api.telegram.org/file/bot{settings.telegram_token}/{file_path}"
            file_res = await client.get(file_url)
            if file_res.status_code != 200:
                logger.error("Telegram file download failed with status %s", file_res.status_code)
                return None

            return base64.b64encode(file_res.content).decode("utf-8")
    except Exception as e:
        logger.error("Exception in get_file_base64: %s", e)
        return None


async def set_webhook(url: str) -> dict:
    """Set webhook URL ke Telegram (beserta secret_token bila dikonfigurasi)."""
    base_url = _get_base_url()
    payload: dict[str, Any] = {
        "url": url,
        "allowed_updates": ["message", "callback_query"],
    }
    secret = (getattr(settings, "telegram_webhook_secret", "") or "").strip()
    if secret and secret != "change_this_to_a_random_webhook_secret":
        payload["secret_token"] = secret
    async with httpx.AsyncClient(timeout=15) as client:
        res = await client.post(f"{base_url}/setWebhook", json=payload)
        return res.json()


def build_msg_link(
    chat_id: int,
    chat_type: str,
    thread_id: int | None,
    msg_id: int,
    chat_username: str | None = None,
) -> str:
    """Build link langsung ke pesan Telegram."""
    if chat_username:
        if thread_id:
            return f"https://t.me/{chat_username}/{thread_id}/{msg_id}"
        return f"https://t.me/{chat_username}/{msg_id}"

    if chat_type in ("supergroup", "group"):
        clean_id = str(chat_id)
        if clean_id.startswith("-100"):
            clean_id = clean_id[4:]
        elif clean_id.startswith("-"):
            clean_id = clean_id[1:]
        if thread_id:
            return f"https://t.me/c/{clean_id}/{thread_id}/{msg_id}"
        return f"https://t.me/c/{clean_id}/{msg_id}"

    if chat_type == "private":
        if chat_id:
            return f"tg://user?id={chat_id}"
        return "Private Chat"

    return "Private Chat"
