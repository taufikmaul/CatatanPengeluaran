"""
app/agent/hermes.py — Hermes Agent Orchestrator
Otak utama: menerima context, memilih tools, menjalankan chain, dan membalas
"""
import logging
import re
import secrets
import time
from datetime import date, datetime, timezone
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from app.agent.intent import Intent, classify_intent
from app.agent.memory import get_user_context, update_user_context, add_conversation_turn
from app.agent import tools
from app.bot import telegram_client as tg
from app.utils.formatters import (
    fmt_rupiah,
    fmt_date_id,
    fmt_datetime_id,
    fmt_qty,
    escape_markdown,
    build_items_summary,
    build_progress_text,
    build_expense_action_keyboard,
    build_transaction_dashboard_url,
    is_ongkir_or_tukar_cash,
)
from app.config import settings
from app.services.ai_error_log_service import ai_error_db_context

logger = logging.getLogger(__name__)


def build_production_draft_preview(draft: dict, owner_user_id: int) -> tuple[str, dict]:
    """Bangun pesan pratinjau draft produksi beserta inline keyboard konfirmasi / pilih ukuran."""
    items = draft.get("items") or []
    val = draft.get("validation") or {}
    needs_size = val.get("needs_size_indices") or []
    unmapped = val.get("unmapped_indices") or []
    outliers = val.get("outlier_warnings") or []
    deficits = val.get("deficit_warnings") or []
    draft_id = draft.get("draft_id") or ""
    prod_date = draft.get("production_date") or date.today().isoformat()

    lines = [
        f"Draft Catatan Produksi ({prod_date})",
        "",
    ]
    stream_labels = {
        "cake_stock": "Cake Stock",
        "cake_ready": "Cake Ready",
        "custom": "Custom",
        "batch_pastry": "Pastry/Box",
    }
    for idx, it in enumerate(items, 1):
        st_lbl = stream_labels.get(it.get("stream_type"), it.get("stream_type"))
        qty_g = float(it.get("qty_good") or 0)
        qty_r = float(it.get("qty_reject") or 0)
        rej_str = f" | Reject: {qty_r:g} ({it.get('reject_reason') or 'Rusak'})" if qty_r > 0 else ""
        size_warn = " [BUTUH UKURAN]" if it.get("needs_size_clarification") else ""
        unmap_warn = " [Item Baru]" if not it.get("is_mapped", True) and not it.get("needs_size_clarification") else ""
        lines.append(
            f"{idx}. [{st_lbl}] {it.get('product_name_snapshot')} = {qty_g:g} pcs{rej_str}{size_warn}{unmap_warn}"
        )

    if outliers:
        lines.append("")
        lines.append("Peringatan Qty Tidak Wajar:")
        for ow in outliers[:3]:
            lines.append(f"- {ow['product_name']}: {ow['qty_good']:g} pcs (rata-rata 30h: {ow['avg_30d']:g})")

    if deficits:
        lines.append("")
        lines.append("Peringatan Saldo Base Cake Akan Minus:")
        for dw in deficits[:4]:
            lines.append(f"- {dw['base_menu_name']} -> proyeksi sisa {dw['projected_balance']:g}")

    if unmapped:
        lines.append("")
        lines.append(f"Catatan: {len(unmapped)} item belum terpetakan di MenuProduct.")

    keyboard_rows: list[list[dict]] = []
    if needs_size:
        target_idx = needs_size[0]
        target_item = items[target_idx]
        lines.append("")
        lines.append(f"Pilih ukuran loyang untuk: {target_item.get('product_name_snapshot')}")
        size_choices = ["12 cm pendek", "12 cm tinggi", "14 cm", "16 cm", "18 cm", "20 cm"]
        for row_start in range(0, len(size_choices), 3):
            chunk = size_choices[row_start : row_start + 3]
            keyboard_rows.append(
                [
                    {
                        "text": sz,
                        "callback_data": f"prod_sz:{owner_user_id}:{draft_id}:{target_idx}:{sz}",
                    }
                    for sz in chunk
                ]
            )
        keyboard_rows.append(
            [{"text": "Batal", "callback_data": f"prod_no:{owner_user_id}:{draft_id}"}]
        )
    else:
        keyboard_rows.append(
            [
                {"text": "Simpan Produksi", "callback_data": f"prod_ok:{owner_user_id}:{draft_id}"},
                {"text": "Batal", "callback_data": f"prod_no:{owner_user_id}:{draft_id}"},
            ]
        )
        keyboard_rows.append(
            [{"text": "Edit di Web", "url": f"{settings.public_dashboard_url}/produksi"}]
        )

    return "\n".join(lines), {"inline_keyboard": keyboard_rows}


def _parse_purchase_request_text(text: str) -> dict:
    """Ekstrak nama barang, qty, unit, urgency, notes dari input teks request belanja."""
    t = text.strip()
    # Bersihkan prefix command jika ada
    t = re.sub(r"^/(request|minta_beli|ajukan|beli|req)\s*", "", t, flags=re.IGNORECASE).strip()
    t = re.sub(r"^(tolong\s+beli|minta\s+beli|request\s+beli|ajukan\s+belanja|beliin)\s*", "", t, flags=re.IGNORECASE).strip()

    urgency = "NORMAL"
    if re.search(r"\b(urgent|darurat|mendesak|segera|asap|penting)\b", t, re.IGNORECASE):
        urgency = "URGENT"
        t = re.sub(r"\b(urgent|darurat|mendesak|segera|asap|penting)\b", "", t, flags=re.IGNORECASE).strip()

    notes = "-"
    # Ekstrak notes di dalam kurung siku [...] atau tanda kurung (...)
    bracket_m = re.search(r"[\[\(](.*?)[\]\)]", t)
    if bracket_m:
        notes = bracket_m.group(1).strip()
        t = (t[:bracket_m.start()] + " " + t[bracket_m.end():]).strip()
    else:
        # Cek kata kunci "buat ..." atau "untuk ..." atau "catatan: ..."
        notes_m = re.search(r"\b(buat|untuk|catatan:?)\s+(.+)$", t, re.IGNORECASE)
        if notes_m:
            notes = notes_m.group(2).strip()
            t = t[:notes_m.start()].strip()

    # Ekstrak kuantitas & satuan
    qty = 1.0
    unit = "Pcs"
    item_name = t

    known_units = {
        "sak", "kg", "kilo", "gram", "gr", "g", "liter", "ltr", "l",
        "box", "kotak", "pack", "bungkus", "bks", "pcs", "pc", "butir", "ikat",
        "dus", "karton", "ctn", "kaleng", "klg", "botol", "btl", "lusin", "roll"
    }

    match_start = re.search(r"^(\d+(?:[.,]\d+)?)\s*([a-zA-Z]+)?\s+(.+)$", t)
    match_end = re.search(r"(\d+(?:[.,]\d+)?)\s*([a-zA-Z]+)?$", t)

    if match_start:
        q_str = match_start.group(1).replace(",", ".")
        u_str = (match_start.group(2) or "").lower()
        if u_str in known_units or not u_str:
            try:
                qty = float(q_str)
                unit = u_str.capitalize() if u_str else "Pcs"
                item_name = match_start.group(3).strip()
            except ValueError:
                pass
    elif match_end:
        q_str = match_end.group(1).replace(",", ".")
        u_str = (match_end.group(2) or "").lower()
        try:
            qty = float(q_str)
            unit = u_str.capitalize() if u_str else "Pcs"
            item_name = t[:match_end.start()].strip()
        except ValueError:
            pass

    if not item_name:
        item_name = t or "Barang Belanja"

    return {
        "item_name": item_name,
        "qty": qty,
        "unit": unit,
        "urgency": urgency,
        "notes": notes,
    }


class HermesAgent:
    """
    Hermes: Full Agentic Orchestrator untuk CatatanPengeluaran.
    
    Cara kerja:
    1. Terima pesan dari user
    2. Classify intent
    3. Ambil user memory/context
    4. Pilih & jalankan tool chain
    5. Enrich response dengan insight dari context
    6. Update memory
    7. Kirim balasan ke Telegram
    """

    def __init__(self, db: AsyncSession, user_id: int, chat_id: int, thread_id: int | None):
        self.db = db
        self.user_id = user_id
        self.chat_id = chat_id
        self.thread_id = thread_id
        self._error_notified = False
        self._download_ms: int | None = None
        self._progress_msg_id: int | None = None

    @staticmethod
    def _extract_message_id(sent: dict | None) -> int | None:
        """Ambil message_id secara aman dari respons Telegram sendMessage."""
        if not isinstance(sent, dict):
            return None
        result = sent.get("result")
        if isinstance(result, dict):
            msg_id = result.get("message_id")
            if isinstance(msg_id, int):
                return msg_id
        return None

    async def _deliver_message(
        self,
        msg_id: int | None,
        text: str,
        reply_markup: dict | None = None,
        parse_mode: str | None = "Markdown",
    ) -> dict | None:
        """
        Edit pesan progress yang sudah ada; bila edit gagal (rate-limit, timeout,
        pesan terhapus, dsb.), fallback kirim pesan baru agar user tidak pernah
        kehilangan respons bot.
        """
        extra_kwargs = {} if parse_mode == "Markdown" else {"parse_mode": parse_mode}
        if msg_id:
            res = await tg.edit_message(
                self.chat_id,
                msg_id,
                text,
                reply_markup=reply_markup,
                **extra_kwargs,
            )
            if isinstance(res, dict):
                if res.get("ok"):
                    return res
                desc = str(res.get("description", "")).lower()
                if "message is not modified" in desc:
                    return res
            logger.warning(
                "edit_message gagal (chat=%s msg=%s), fallback ke send_message",
                self.chat_id,
                msg_id,
            )
        return await tg.send_message(
            self.chat_id,
            text,
            self.thread_id,
            reply_markup=reply_markup,
            **extra_kwargs,
        )

    async def _safe_update_context(self, updates: dict) -> None:
        """Update context memory secara non-kritis agar tidak menggagalkan transaksi utama."""
        try:
            async with self.db.begin_nested():
                await update_user_context(self.db, self.user_id, updates)
        except Exception as ctx_err:
            logger.warning("Gagal update user context (user=%s): %s", self.user_id, ctx_err)

    # ──────────────────────────────────────────────
    # Entry point utama
    # ──────────────────────────────────────────────

    async def process(
        self,
        text: str = "",
        has_photo: bool = False,
        has_voice: bool = False,
        photo_base64: str | None = None,
        voice_base64: str | None = None,
        caption: str = "",
        msg_link: str = "Private Chat",
        sender_name: str = "",
        download_ms: int | None = None,
        progress_msg_id: int | None = None,
    ) -> None:
        """Proses pesan dari user dan kirim balasan ke Telegram."""
        self._download_ms = download_ms
        self._progress_msg_id = progress_msg_id
        with ai_error_db_context(self.db):
            await self._process_with_context(
                text=text,
                has_photo=has_photo,
                has_voice=has_voice,
                photo_base64=photo_base64,
                voice_base64=voice_base64,
                caption=caption,
                msg_link=msg_link,
                sender_name=sender_name,
            )

    async def _process_with_context(
        self,
        text: str = "",
        has_photo: bool = False,
        has_voice: bool = False,
        photo_base64: str | None = None,
        voice_base64: str | None = None,
        caption: str = "",
        msg_link: str = "Private Chat",
        sender_name: str = "",
    ) -> None:
        intent, param = classify_intent(text, has_photo, has_voice)
        ctx = await get_user_context(self.db, self.user_id)
        topic_type = settings.get_thread_topic_type(self.thread_id)

        # Simpan turn user ke memory
        await add_conversation_turn(self.db, self.user_id, "user", text or "[media]")

        # Route topik khusus Catatan Produksi atau command /produksi
        is_prod_photo = has_photo and (
            topic_type == "produksi" or "/produksi" in (caption or "").lower()
        )
        is_prod_voice = has_voice and topic_type == "produksi"
        is_prod_text = intent == Intent.CMD_PRODUKSI or (
            topic_type == "produksi"
            and not has_photo
            and not has_voice
            and intent in (Intent.TEXT_INPUT, Intent.CMD_CATAT, Intent.UNKNOWN)
        )

        # Route ke handler yang sesuai
        if is_prod_photo:
            await self._handle_production_photo(photo_base64, caption, msg_link, sender_name)

        elif is_prod_voice:
            await self._handle_production_voice(voice_base64, msg_link, sender_name)

        elif is_prod_text:
            await self._handle_production_text(param or text, msg_link, sender_name)

        elif intent == Intent.SCAN_RECEIPT:
            await self._handle_receipt(photo_base64, caption, msg_link, sender_name)

        elif intent == Intent.VOICE_INPUT:
            await self._handle_voice(voice_base64, msg_link)

        elif intent in (Intent.CMD_CATAT, Intent.TEXT_INPUT):
            await self._handle_text_input(param or text, msg_link)

        elif intent == Intent.CMD_ONGKIR:
            if not param or len(param.strip()) < 3:
                msg = (
                    "🚚 *FORMAT LAPORAN ONGKIR (DELIVERY CAKE)*\n\n"
                    "💡 *Cara Paling Cepat & Mudah:*\n"
                    "• 📸 Kirim foto screenshot aplikasi GoSend/Grab/Lalamove\n"
                    "• ⚡ Format Cepat: `/ongkir 25.000 GoSend Car, Gopay, ke Tebet`\n"
                    "• 🎤 Atau kirim voice note singkat"
                )
                await tg.send_message(self.chat_id, msg, self.thread_id)
                return
            content = f"Ongkir: {param}"
            await self._handle_text_input(content, msg_link)

        elif intent == Intent.CMD_TUKAR_CASH:
            if not param or len(param.strip()) < 3:
                msg = (
                    "🔄 *FORMAT LAPORAN TUKAR CASH (TARIK TUNAI)*\n\n"
                    "💡 *Cara Paling Cepat & Mudah:*\n"
                    "• 📸 Kirim screenshot bukti transfer m-banking\n"
                    "• ⚡ Format Cepat: `/tukercash 100.000 Budi (Transfer BCA)`\n"
                    "• 🎤 Atau kirim voice note singkat\n\n"
                    "_Otomatis tercatat kas fisik kasir keluar & bukti bank tersimpan di catatan._"
                )
                await tg.send_message(self.chat_id, msg, self.thread_id)
                return
            content = f"Tukar Cash /tukercash: {param}"
            await self._handle_text_input(content, msg_link)

        elif intent == Intent.CMD_REKAP or intent == Intent.QUERY_REPORT:
            await self._handle_report()

        elif intent == Intent.CMD_HUTANG:
            await self._handle_hutang()

        elif intent == Intent.CMD_REIMBURSE:
            await self._handle_reimburse()

        elif intent == Intent.QUERY_TREND:
            await self._handle_trend()

        elif intent == Intent.CMD_HARGA or intent == Intent.QUERY_PRICE:
            keyword = param.strip() if param else text
            await self._handle_price_search(keyword)

        elif intent == Intent.CMD_AUDIT_HITUNG:
            await self._handle_audit_hitung()

        elif intent == Intent.CMD_AUDIT:
            await self._handle_audit_kategori()

        elif intent == Intent.CMD_ANALISIS:
            await self._handle_ai_analysis()

        elif intent == Intent.CMD_REQUEST:
            await self._handle_purchase_request(param or text)

        elif intent == Intent.CMD_MENU:
            await self._handle_menu()

        elif intent == Intent.CMD_CONFIG:
            await self._handle_config()

        else:
            # Tidak dikenali → tunjukkan menu
            await self._handle_menu()

        # Update last intent di memory
        await update_user_context(self.db, self.user_id, {
            "last_intent": intent,
            "last_action_at": datetime.now(timezone.utc).isoformat(),
        })

    # ──────────────────────────────────────────────
    # Handlers
    # ──────────────────────────────────────────────

    async def _handle_receipt(
        self, base64_img: str | None, caption: str, msg_link: str, sender_name: str
    ) -> None:
        """Handle foto struk — extract → check duplicate → save & commit → insight."""
        # Pakai ulang pesan progress awal dari webhook bila sudah dikirim paralel saat download
        msg_id = self._progress_msg_id
        self._progress_msg_id = None

        if not base64_img:
            self._error_notified = True
            await self._deliver_message(msg_id, "❌ Gagal mengunduh gambar.")
            return

        t_start = time.perf_counter()
        img_kb = round((len(base64_img) * 3 / 4) / 1024.0, 1)
        ai_ms = 0
        dup_ms = 0
        db_ms = 0
        tg_ms = 0
        item_count = 0
        outcome = "started"

        if not msg_id:
            t_tg0 = time.perf_counter()
            sent = await tg.send_message(
                self.chat_id,
                build_progress_text(1, "Menganalisis struk via AI...", total_steps=3),
                self.thread_id,
            )
            tg_ms += round((time.perf_counter() - t_tg0) * 1000)
            msg_id = self._extract_message_id(sent)

        try:
            if "/tukercash" in caption.lower():
                caption += f" (Input oleh: {sender_name})"

            t_ai0 = time.perf_counter()
            extracted = await tools.tool_extract_image(base64_img, caption)
            ai_ms = round((time.perf_counter() - t_ai0) * 1000)

            if extracted.get("error") or not extracted.get("items"):
                outcome = "extract_error"
                err_msg = extracted.get("message") or "❌ Gagal membaca struk. Coba foto lebih jelas."
                if not err_msg.startswith("❌"):
                    err_msg = f"❌ {err_msg}"
                keyboard = {"inline_keyboard": [[{"text": "🔄 Coba Lagi", "callback_data": "retry_scan"}]]}
                self._error_notified = True
                t_tg1 = time.perf_counter()
                await self._deliver_message(msg_id, err_msg, keyboard)
                tg_ms += round((time.perf_counter() - t_tg1) * 1000)
                return

            item_count = len(extracted["items"])
            t_tg2 = time.perf_counter()
            await tg.update_progress(
                self.chat_id, msg_id, 2, "Mengecek duplikasi & menyimpan...", total_steps=3
            )
            tg_ms += round((time.perf_counter() - t_tg2) * 1000)

            t_dup0 = time.perf_counter()
            duplicate_matches = await tools.tool_find_duplicates(self.db, extracted["items"])
            dup_ms = round((time.perf_counter() - t_dup0) * 1000)
            if duplicate_matches:
                outcome = "duplicate"
                t_tg3 = time.perf_counter()
                await self._send_duplicate_warning(msg_id, extracted["items"], msg_link, duplicate_matches=duplicate_matches)
                tg_ms += round((time.perf_counter() - t_tg3) * 1000)
                await self.db.commit()
                return

            t_db0 = time.perf_counter()
            saved = await tools.tool_save_expenses(
                self.db, extracted["items"], msg_link, self.user_id, actor=f"telegram:{self.user_id}"
            )
            if not saved:
                outcome = "empty_valid"
                db_ms = round((time.perf_counter() - t_db0) * 1000)
                self._error_notified = True
                t_tg4 = time.perf_counter()
                await self._deliver_message(
                    msg_id,
                    "❌ Tidak ada pengeluaran valid untuk disimpan (nominal tidak boleh Rp 0 atau minus).",
                )
                tg_ms += round((time.perf_counter() - t_tg4) * 1000)
                return

            # Update memory secara non-kritis lalu commit sebelum mengirim status berhasil
            item_names = [i.get("barang", "") for i in extracted["items"]]
            await self._safe_update_context({
                "last_items": item_names,
                "last_supplier": extracted["items"][0].get("toko_supplier") if extracted["items"] else None,
            })
            await self.db.commit()
            db_ms = round((time.perf_counter() - t_db0) * 1000)

            # Buat balasan sukses dengan insight (fallback send_message bila edit gagal)
            t_tg5 = time.perf_counter()
            await self._send_save_success(msg_id, extracted["items"], extracted.get("items", []), saved_expenses=saved)
            tg_ms += round((time.perf_counter() - t_tg5) * 1000)
            outcome = "saved"
        except Exception as e:
            outcome = "exception"
            logger.exception("Error in _handle_receipt: %s", e)
            try:
                await self.db.rollback()
            except Exception:
                pass
            self._error_notified = True
            t_tg_err = time.perf_counter()
            await self._deliver_message(
                msg_id,
                "❌ *Terjadi kendala saat memproses struk.*\nSilakan coba lagi beberapa saat lagi.",
            )
            tg_ms += round((time.perf_counter() - t_tg_err) * 1000)
            raise
        finally:
            total_ms = round((time.perf_counter() - t_start) * 1000) + (self._download_ms or 0)
            logger.info(
                "receipt_timing outcome=%s chat=%s items=%s img_kb=%.1f download_ms=%s ai_ms=%s dup_ms=%s db_ms=%s tg_ms=%s total_ms=%s",
                outcome,
                self.chat_id,
                item_count,
                img_kb,
                self._download_ms if self._download_ms is not None else -1,
                ai_ms,
                dup_ms,
                db_ms,
                tg_ms,
                total_ms,
            )

    async def _handle_voice(self, base64_audio: str | None, msg_link: str) -> None:
        """Handle voice note — transcribe → check duplicate → save & commit."""
        if not base64_audio:
            self._error_notified = True
            await tg.send_message(self.chat_id, "❌ Gagal mengunduh audio.", self.thread_id)
            return

        sent = await tg.send_message(
            self.chat_id,
            build_progress_text(1, "Transkripsi via AI...", total_steps=3),
            self.thread_id,
        )
        msg_id = self._extract_message_id(sent)

        try:
            extracted = await tools.tool_extract_voice(base64_audio)

            if extracted.get("error") or not extracted.get("items"):
                err_msg = extracted.get("message") or "❌ Gagal memproses suara."
                if not err_msg.startswith("❌"):
                    err_msg = f"❌ {err_msg}"
                keyboard = {"inline_keyboard": [[{"text": "🔄 Coba Lagi", "callback_data": "retry_scan"}]]}
                self._error_notified = True
                await self._deliver_message(msg_id, err_msg, keyboard)
                return

            await tg.update_progress(
                self.chat_id, msg_id, 2, "Mengecek duplikasi & menyimpan...", total_steps=3
            )
            duplicate_matches = await tools.tool_find_duplicates(self.db, extracted["items"])
            if duplicate_matches:
                await self._send_duplicate_warning(msg_id, extracted["items"], msg_link, duplicate_matches=duplicate_matches)
                await self.db.commit()
                return

            saved = await tools.tool_save_expenses(
                self.db, extracted["items"], msg_link, self.user_id, actor=f"telegram:{self.user_id}"
            )
            if not saved:
                self._error_notified = True
                await self._deliver_message(
                    msg_id,
                    "❌ Tidak ada pengeluaran valid untuk disimpan (nominal tidak boleh Rp 0 atau minus).",
                )
                return
            await self.db.commit()
            await self._send_save_success(msg_id, extracted["items"], saved_expenses=saved)
        except Exception as e:
            logger.exception("Error in _handle_voice: %s", e)
            try:
                await self.db.rollback()
            except Exception:
                pass
            self._error_notified = True
            await self._deliver_message(
                msg_id,
                "❌ *Terjadi kendala saat memproses rekaman suara.*\nSilakan coba lagi beberapa saat lagi.",
            )
            raise

    async def _handle_text_input(self, text: str, msg_link: str) -> None:
        """Handle input teks biasa atau /catat."""
        if not text:
            await tg.send_message(
                self.chat_id,
                "⚠️ *Format Salah!*\nGunakan: `/catat [detail belanja]`",
                self.thread_id,
            )
            return

        sent = await tg.send_message(
            self.chat_id,
            build_progress_text(1, "Menganalisis teks via AI...", total_steps=3),
            self.thread_id,
        )
        msg_id = self._extract_message_id(sent)

        try:
            extracted = await tools.tool_extract_text(text)

            if extracted.get("error") or not extracted.get("items"):
                err_msg = extracted.get("message") or "❌ Gagal memproses teks. Coba format ulang."
                if not err_msg.startswith("❌"):
                    err_msg = f"❌ {err_msg}"
                self._error_notified = True
                await self._deliver_message(msg_id, err_msg)
                return

            await tg.update_progress(
                self.chat_id, msg_id, 2, "Mengecek duplikasi & menyimpan...", total_steps=3
            )
            duplicate_matches = await tools.tool_find_duplicates(self.db, extracted["items"])
            if duplicate_matches:
                await self._send_duplicate_warning(msg_id, extracted["items"], msg_link, duplicate_matches=duplicate_matches)
                await self.db.commit()
                return

            saved = await tools.tool_save_expenses(
                self.db, extracted["items"], msg_link, self.user_id, actor=f"telegram:{self.user_id}"
            )
            if not saved:
                self._error_notified = True
                await self._deliver_message(
                    msg_id,
                    "❌ Tidak ada pengeluaran valid untuk disimpan (nominal tidak boleh Rp 0 atau minus).",
                )
                return
            await self.db.commit()
            await self._send_save_success(msg_id, extracted["items"], saved_expenses=saved)
        except Exception as e:
            logger.exception("Error in _handle_text_input: %s", e)
            try:
                await self.db.rollback()
            except Exception:
                pass
            self._error_notified = True
            await self._deliver_message(
                msg_id,
                "❌ *Terjadi kendala saat memproses teks belanja.*",
            )
            raise

    async def _handle_report(self) -> None:
        """Generate dan kirim laporan bulanan."""
        now = datetime.now()
        report = await tools.tool_get_report(self.db, now.year, now.month)

        # Format nama bulan
        MONTHS = ["Januari","Februari","Maret","April","Mei","Juni",
                  "Juli","Agustus","September","Oktober","November","Desember"]
        bulan = MONTHS[report["month"] - 1]

        msg = f"📊 *REKAP {bulan.upper()} {report['year']}*\n\n"
        total_belanja = report.get("total_belanja_riil", report["total_lunas"])
        total_tukar = report.get("total_tukar_cash", 0)

        msg += f"💰 *Belanja Toko (Lunas): {fmt_rupiah(total_belanja)}*\n"
        if total_tukar > 0:
            msg += f"🔄 *Tukar Cash (Tarik Tunai): {fmt_rupiah(total_tukar)}* _(kas keluar, uang masuk rekening)_\n"

        from app.services.budget_service import get_effective_budget
        eff_budget_data = await get_effective_budget(self.db, report["year"], report["month"])
        cat_budgets = eff_budget_data.get("category_amounts", {})
        eff_budget = float(eff_budget_data.get("total_budget", 0))

        if eff_budget > 0:
            total_all = float(total_belanja) + sum(
                h.get("nominal", 0) for h in report.get("list_hutang", [])
            )
            pct = round((total_all / eff_budget) * 100.0, 1)
            icon_b = "🔴" if pct >= 95 else ("🟡" if pct >= 75 else "🟢")
            msg += (
                f"🎯 *Anggaran Total: {icon_b} {pct}%* "
                f"({fmt_rupiah(total_all)} / {fmt_rupiah(eff_budget)})\n"
            )

        msg += "\n📂 *Breakdown Kategori:*\n"

        for kat, total in sorted(report["per_kategori"].items(), key=lambda x: -x[1]):
            cat_limit = cat_budgets.get(kat, 0)
            if cat_limit > 0:
                cpct = round((total / cat_limit) * 100.0, 1)
                cicon = "🔴" if cpct >= 95 else ("🟡" if cpct >= 75 else "🟢")
                msg += f"▪️ {kat}: {fmt_rupiah(total)} / {fmt_rupiah(cat_limit)} ({cicon} {cpct}%)\n"
            else:
                msg += f"▪️ {kat}: {fmt_rupiah(total)}\n"

        if report["list_hutang"]:
            msg += "\n⚠️ *Tagihan Belum Lunas:*\n"
            for h in report["list_hutang"]:
                msg += f"• *{h['barang']}* — {fmt_rupiah(h['nominal'])} (Tempo: {h['tempo']})\n"

        keyboard = {
            "inline_keyboard": [[
                {"text": "📊 Buka Dashboard", "url": settings.public_dashboard_url}
            ]]
        }
        await tg.send_message(self.chat_id, msg, self.thread_id, keyboard)

    async def _handle_hutang(self) -> None:
        """Tampilkan semua tagihan Belum Lunas beserta tombol inline pelunasan cepat."""
        from sqlalchemy import select, or_
        from app.models.expense import Expense

        from app.services.expense_service import get_expense_payment_breakdown, unpaid_status_clause

        result = await self.db.execute(
            select(Expense)
            .where(unpaid_status_clause())
            .order_by(Expense.expense_date.asc(), Expense.id.asc())
        )
        unpaid_list = list(result.scalars().all())
        if not unpaid_list:
            await tg.send_message(
                self.chat_id,
                "✅ *Semua Tagihan Lunas!*\nTidak ada catatan hutang/tempo yang tertunda saat ini.",
                self.thread_id,
            )
            return

        total_hutang = sum(get_expense_payment_breakdown(e)[2] for e in unpaid_list)
        today_str = datetime.now().date().isoformat()
        msg = (
            f"💳 *DAFTAR TAGIHAN BELUM LUNAS*\n"
            f"Total Sisa: *{len(unpaid_list)} tagihan ({fmt_rupiah(total_hutang)})*\n\n"
        )

        inline_rows = []
        for idx, e in enumerate(unpaid_list[:8], start=1):
            tot_val, paid_val, rem_val, pct_val = get_expense_payment_breakdown(e)
            nominal = fmt_rupiah(rem_val)
            dp_note = f" _(DP {pct_val:.0f}% dari {fmt_rupiah(tot_val)})_" if paid_val > 0 else ""
            sup = f" ({escape_markdown(e.supplier)})" if e.supplier and e.supplier != "-" else ""
            tempo = ""
            if "cod" in (e.pay_method or "").lower() or "cod" in (e.notes or "").lower():
                tempo = " 📦 _(COD Kasir)_"
            elif e.due_date and e.due_date != "-":
                tempo = f" 🚨 *Tempo: {e.due_date}*" if e.due_date <= today_str else f" _(Tempo: {e.due_date})_"
            msg += f"{idx}. *#{e.id} {escape_markdown(e.item_name)}*{sup} — Sisa {nominal}{dp_note}{tempo}\n"
            inline_rows.append([
                {
                    "text": f"✅ Tandai Lunas #{e.id} ({e.item_name[:18]})",
                    "callback_data": f"mark_paid:{e.id}",
                }
            ])

        if len(unpaid_list) > 8:
            msg += f"\n_...dan {len(unpaid_list) - 8} tagihan lainnya di Dashboard._\n"

        inline_rows.append([
            {"text": "🌐 Buka Dashboard", "url": settings.public_dashboard_url}
        ])
        await tg.send_message(
            self.chat_id,
            msg,
            self.thread_id,
            {"inline_keyboard": inline_rows},
        )

    async def _handle_reimburse(self) -> None:
        """Review talangan: admin melihat semua user (dengan tombol ganti), user biasa hanya miliknya."""
        from app.models.user import User
        from app.services.expense_service import (
            get_outstanding_reimbursements,
            group_reimbursements_by_user,
        )
        from app.bot.reimburse import build_admin_review, build_user_review

        user = await self.db.get(User, self.user_id) if self.user_id else None
        is_admin = bool(user and settings.is_admin_telegram(user.telegram_id))

        if is_admin:
            items = await get_outstanding_reimbursements(self.db)
            groups = await group_reimbursements_by_user(self.db, items)
            text, keyboard = build_admin_review(groups)
        else:
            items = await get_outstanding_reimbursements(self.db, user_id=self.user_id)
            groups = await group_reimbursements_by_user(self.db, items)
            text, keyboard = build_user_review(groups[0] if groups else None)

        await tg.send_message(self.chat_id, text, self.thread_id, keyboard)

    async def _handle_trend(self) -> None:
        """Bandingkan tren pengeluaran bulan ini vs bulan lalu."""
        now = datetime.now()
        cur_report = await tools.tool_get_report(self.db, now.year, now.month)
        if now.month == 1:
            prev_m, prev_y = 12, now.year - 1
        else:
            prev_m, prev_y = now.month - 1, now.year
        prev_report = await tools.tool_get_report(self.db, prev_y, prev_m)

        MONTHS = ["Januari","Februari","Maret","April","Mei","Juni",
                  "Juli","Agustus","September","Oktober","November","Desember"]
        cur_name = MONTHS[now.month - 1]
        prev_name = MONTHS[prev_m - 1]

        cur_total = float(cur_report["total_lunas"])
        prev_total = float(prev_report["total_lunas"])

        msg = f"📈 *TREN PENGELUARAN ({cur_name.upper()} vs {prev_name.upper()})*\n\n"
        msg += f"• *{cur_name} {now.year}:* {fmt_rupiah(cur_total)}\n"
        msg += f"• *{prev_name} {prev_y}:* {fmt_rupiah(prev_total)}\n\n"

        if prev_total > 0:
            diff = cur_total - prev_total
            pct = round((diff / prev_total) * 100.0, 1)
            arah = f"🔴 Naik +{pct}%" if diff > 0 else f"🟢 Turun {pct}%"
            msg += f"📊 *Perubahan MoM:* {arah} ({fmt_rupiah(abs(diff))})\n"
        else:
            msg += "_Belum ada data pembanding di bulan sebelumnya._\n"

        await tg.send_message(self.chat_id, msg, self.thread_id)

    async def _handle_price_search(self, keyword: str) -> None:
        """Cari harga terakhir suatu barang."""
        if not keyword:
            await tg.send_message(self.chat_id, "⚠️ Masukkan nama bahan.\nContoh: `/harga tepung`", self.thread_id)
            return

        found = await tools.tool_search_price(self.db, keyword)
        if found:
            tgl = fmt_date_id(found.expense_date)
            msg = (
                f"✅ *Ditemukan!*\n"
                f"📦 {found.item_name}\n"
                f"💰 Satuan: {fmt_rupiah(float(found.unit_price))}\n"
                f"🏢 Toko: {found.supplier}\n"
                f"📅 Tanggal: {tgl}"
            )
        else:
            msg = f"❌ Barang *\"{keyword}\"* belum pernah tercatat."

        await tg.send_message(self.chat_id, msg, self.thread_id)

    async def _handle_audit_hitung(self) -> None:
        """Audit dan auto-fix perhitungan matematika di DB."""
        sent = await tg.send_message(
            self.chat_id,
            "⏳ *Memulai Audit & Auto-Fix...*\n_Mengecek dan memperbaiki rumus (Qty × Harga)..._",
            self.thread_id,
        )
        msg_id = sent["result"]["message_id"] if sent else None

        result = await tools.tool_audit_calculations(self.db)

        if result["fixed_count"] == 0:
            text = "✅ *Audit Selesai!*\nDatabase aman. Tidak ada perhitungan yang salah."
        else:
            lines = "\n".join(
                f"- Baris {f['id']}: {f['barang']} ({fmt_rupiah(f['lama'])} ➡️ {fmt_rupiah(f['baru'])})"
                for f in result["fixed_items"][:15]
            )
            text = f"✅ *Auto-Fix Selesai!*\nBerhasil mengoreksi *{result['fixed_count']} baris*:\n\n{lines}"

        if msg_id:
            await tg.edit_message(self.chat_id, msg_id, text)

    async def _handle_audit_kategori(self) -> None:
        """Audit kategori tidak valid di DB."""
        sent = await tg.send_message(
            self.chat_id,
            "⏳ Memeriksa konsistensi kategori...",
            self.thread_id,
        )
        msg_id = sent["result"]["message_id"] if sent else None

        result = await tools.tool_audit_categories(self.db)

        if result["invalid_count"] == 0:
            text = "✅ *Audit Selesai!*\nSemua data menggunakan kategori baku."
        else:
            lines = "\n".join(
                f"- ID {i['id']}: {i['barang']} ({i['kategori']})"
                for i in result["invalid_items"][:15]
            )
            extra = f"\n\n_...dan {result['invalid_count'] - 15} lainnya._" if result["invalid_count"] > 15 else ""
            text = f"⚠️ *Ditemukan {result['invalid_count']} Kategori Tidak Baku:*\n\n{lines}{extra}"
            keyboard = {
                "inline_keyboard": [
                    [{"text": "🛠️ Auto-Fix dengan AI", "callback_data": "action_autofix"}],
                ]
            }
            if msg_id:
                await tg.edit_message(self.chat_id, msg_id, text, keyboard)
                return

        if msg_id:
            await tg.edit_message(self.chat_id, msg_id, text)

    async def _handle_ai_analysis(self, force_refresh: bool = False) -> None:
        """Evaluasi keuangan mendalam menggunakan AI Financial Analysis."""
        from app.services.ai_analysis_service import generate_ai_analysis

        sent = await tg.send_message(
            self.chat_id,
            "🤖 *Menganalisis Keuangan via AI...*\n_Menghitung serapan anggaran, tren pengeluaran, dan anomali harga..._",
            self.thread_id,
        )
        msg_id = sent["result"]["message_id"] if sent else None

        now = datetime.now()
        analysis = await generate_ai_analysis(self.db, now.year, now.month, force_refresh=force_refresh)

        status_icon = "🟢" if analysis["health_status"] == "SEHAT" else ("🟡" if analysis["health_status"] == "PERLU_PERHATIAN" else "🔴")
        status_label = analysis["health_status"].replace("_", " ")

        msg = (
            f"🤖 *ANALISIS KEUANGAN AI HISTORYCAKE*\n"
            f"📅 Periode: *{analysis['month_name']} {analysis['year']}*\n"
            f"Status: {status_icon} *{status_label}* (Skor: {analysis['health_score']}/100)\n\n"
            f"📌 *Ringkasan Eksekutif:*\n{analysis['summary']}\n\n"
        )

        if analysis.get("key_insights"):
            msg += "💡 *Insight Kunci:*\n"
            for item in analysis["key_insights"][:3]:
                msg += f"• {item}\n"
            msg += "\n"

        if analysis.get("price_alerts"):
            msg += "⚠️ *Dinamika & Lonjakan Harga:*\n"
            for alert in analysis["price_alerts"][:2]:
                msg += f"• {alert}\n"
            msg += "\n"

        if analysis.get("actionable_recommendations"):
            msg += "🎯 *Rekomendasi Aksi:*\n"
            for idx, rec in enumerate(analysis["actionable_recommendations"][:3], 1):
                msg += f"{idx}. {rec}\n"

        keyboard = {
            "inline_keyboard": [
                [
                    {"text": "🔄 Refresh Analisis", "callback_data": "refresh_ai_analysis"},
                    {"text": "📊 Rekap Angka", "callback_data": "menu_rekap"},
                ],
                [
                    {"text": "🌐 Buka Dashboard Lengkap", "url": settings.public_dashboard_url},
                ],
            ]
        }

        if msg_id:
            await tg.edit_message(self.chat_id, msg_id, msg, keyboard)
        else:
            await tg.send_message(self.chat_id, msg, self.thread_id, keyboard)

    async def _handle_menu(self) -> None:
        """Tampilkan menu utama."""
        menu_text = (
            "📋 *MENU UTAMA*\n\n"
            "🤖 /analisis - Analisis keuangan pintar AI\n"
            "🛒 /request [detail] - Request belanja bahan / barang\n"
            "📊 /rekap - Laporan bulan ini\n"
            "🚚 /ongkir - Panduan & catat ongkir kurir\n"
            "🔄 /tukercash - Panduan & catat tukar cash kasir\n"
            "💳 /hutang - Cek & lunasi tagihan\n"
            "💼 /reimburse - Review talangan (reimburse)\n"
            "🔍 /harga [nama] - Cari harga terakhir\n"
            "✏️ /catat [detail] - Catat belanja teks\n"
            "🧁 /produksi [detail] - Catat produksi harian dapur\n"
            "🔎 /audit - Cek kategori data\n"
            "🔢 /audit hitung - Fix perhitungan\n\n"
            "💡 Atau langsung kirim *foto struk* / *voice note*!"
        )
        keyboard = {
            "inline_keyboard": [
                [
                    {"text": "🛒 Request Belanja", "callback_data": "req_view:approved"},
                    {"text": "🤖 Analisis AI", "callback_data": "menu_analisis"},
                    {"text": "📊 Rekap", "callback_data": "menu_rekap"},
                ],
                [
                    {"text": "💳 Tagihan", "callback_data": "menu_hutang"},
                    {"text": "🔎 Audit", "callback_data": "menu_audit"},
                    {"text": "🌐 Dashboard", "url": settings.public_dashboard_url},
                ],
            ]
        }
        await tg.send_message(self.chat_id, menu_text, self.thread_id, keyboard)

    async def _handle_purchase_request(self, param: str) -> None:
        """
        Handler pengajuan request belanja via Telegram.
        Mendukung pembuatan request, cek pending (checklist belanja), dan approval.
        """
        from app.services.purchase_request_service import (
            create_purchase_request,
            get_purchase_requests,
        )
        from app.models.user import User

        p = param.strip()
        lower = p.lower()

        # Jika user minta list/pending/checklist
        if lower in ("pending", "daftar", "list", "siap beli", "siap_beli", "checklist", "status", "cek"):
            items, total = await get_purchase_requests(self.db, limit=20)
            if not items:
                await tg.send_message(
                    self.chat_id,
                    "📋 *Daftar Request Belanja:*\nSaat ini belum ada pengajuan belanja aktif.\n\n"
                    "Ketik `/request <nama barang> <qty>` untuk mengajukan kebutuhan belanja baru.",
                    self.thread_id,
                )
                return

            approved_items = [i for i in items if i.status == "APPROVED"]
            pending_items = [i for i in items if i.status == "PENDING"]

            lines = ["📋 *DAFTAR REQUEST BELANJA:*\n"]
            if approved_items:
                lines.append("🛒 *Siap Dibelanjakan (Disetujui):*")
                for it in approved_items:
                    urg_icon = "🔴 [URGENT] " if it.urgency == "URGENT" else "▫️ "
                    price_info = f" (~Rp {it.estimated_price:,.0f})" if it.estimated_price else ""
                    lines.append(f"{urg_icon}*{it.item_name}* ({float(it.qty):g} {it.unit}){price_info} — _{it.requester_name}_")
                lines.append("")

            if pending_items:
                lines.append("⏳ *Menunggu Persetujuan Admin:*")
                for it in pending_items:
                    urg_icon = "🔴 [URGENT] " if it.urgency == "URGENT" else "▫️ "
                    lines.append(f"{urg_icon}*{it.item_name}* ({float(it.qty):g} {it.unit}) — _{it.requester_name}_")
                lines.append("")

            lines.append("💡 _Saat belanja sudah dibeli & struk dicatat, status otomatis terpenuhi._")
            await tg.send_message(self.chat_id, "\n".join(lines), self.thread_id)
            return

        # Jika kosong atau minta panduan
        if not p or lower in ("bantuan", "help", "info", "?"):
            guide = (
                "🛒 *Form Request Belanja Cepat*\n\n"
                "Ajukan kebutuhan bahan/barang operasional toko dengan mudah:\n\n"
                "⚡ *Format Cepat 1 Baris:*\n"
                "`/request <nama barang> <jumlah> [catatan/urgent]`\n\n"
                "📌 *Contoh Penggunaan:*\n"
                "• `/request Tepung Cakra 5 sak urgent buat orderan besok`\n"
                "• `/request Keju Kraft 3 box [beli di Toko Makmur]`\n"
                "• Atau ketik biasa: _\"Tolong beliin telur ayam 10 kg segera\"_\n\n"
                "📋 *Cek Belanjaan Siap Beli:*\n"
                "Ketik `/request pending` untuk melihat daftar belanjaan yang sudah disetujui."
            )
            keyboard = {
                "inline_keyboard": [
                    [
                        {"text": "📋 Checklist Siap Beli", "callback_data": "req_view:approved"},
                        {"text": "⏳ Menunggu Approval", "callback_data": "req_view:pending"},
                    ],
                ]
            }
            await tg.send_message(self.chat_id, guide, self.thread_id, keyboard)
            return

        # Parsing input request belanja
        parsed = _parse_purchase_request_text(p)
        user_res = await self.db.execute(select(User).where(User.id == self.user_id))
        user_obj = user_res.scalar_one_or_none()
        requester_name = user_obj.name if user_obj and user_obj.name else "Staf Toko"

        req = await create_purchase_request(
            self.db,
            item_name=parsed["item_name"],
            qty=parsed["qty"],
            unit=parsed["unit"],
            urgency=parsed["urgency"],
            notes=parsed["notes"],
            user_id=self.user_id,
            requester_name=requester_name,
        )

        from app.services.purchase_request_alert_service import (
            build_purchase_request_web_url,
            get_owner_approval_targets,
        )
        owner_chat_ids = {cid for cid, _ in get_owner_approval_targets()}
        detail_url = build_purchase_request_web_url("approval", req.id)
        confirm_kb = (
            {"inline_keyboard": [[{"text": "🔍 Detail Web", "url": detail_url}]]}
            if detail_url
            else None
        )

        urg_label = "🔴 MENDESAK (URGENT)" if req.urgency == "URGENT" else "🟢 Biasa"
        est_price_str = f"\n💰 *Estimasi Biaya:* ~Rp {req.estimated_price:,.0f}" if req.estimated_price else ""
        notes_str = f"\n📝 *Catatan:* {req.notes}" if req.notes and req.notes != "-" else ""

        if self.chat_id in owner_chat_ids:
            short_msg = (
                f"✅ *Pengajuan Belanja (#REQ-{req.id})* berhasil dicatat.\n"
                f"_Kartu approval sudah dikirim ke chat Anda di atas._"
            )
            await tg.send_message(self.chat_id, short_msg, self.thread_id, confirm_kb)
            return

        confirm_msg = (
            f"✅ *Pengajuan Belanja Berhasil Dibuat! (#REQ-{req.id})*\n\n"
            f"📦 *Barang:* {req.item_name}\n"
            f"📊 *Jumlah:* {float(req.qty):g} {req.unit}\n"
            f"⚡ *Urgensi:* {urg_label}\n"
            f"👤 *Pemohon:* {req.requester_name}"
            f"{est_price_str}"
            f"{notes_str}\n\n"
            f"⏳ _Notifikasi approval sudah dikirim ke Telegram Owner._"
        )
        await tg.send_message(self.chat_id, confirm_msg, self.thread_id, confirm_kb)

    async def _handle_config(self) -> None:
        """Tampilkan konfigurasi aktif."""
        from app.services.ai_config_test_service import get_ai_providers_config_status

        status_map = get_ai_providers_config_status()
        sumopod_status = "Terkonfigurasi" if status_map["sumopod"]["configured"] else "Belum Diatur"
        openrouter_status = "Terkonfigurasi" if status_map["openrouter"]["configured"] else "Belum Diatur"
        msg = (
            f"⚙️ *Konfigurasi Aktif:*\n"
            f"- Hermes AI & Sumopod: *{sumopod_status}* (`{settings.sumopod_model}`)\n"
            f"- OpenRouter: *{openrouter_status}* (`{settings.ai_analysis_model}`)\n"
            f"- Database: *PostgreSQL / SQLite*"
        )
        await tg.send_message(self.chat_id, msg, self.thread_id)

    # ──────────────────────────────────────────────
    # Handler: Catatan Produksi Dapur (Draft -> Confirm)
    # ──────────────────────────────────────────────

    async def _handle_production_text(
        self, text: str, msg_link: str, sender_name: str = ""
    ) -> None:
        clean_param = re.sub(r"^/(?:produksi|catatan_produksi|prod)\b\s*", "", (text or "").strip(), flags=re.IGNORECASE)
        if not clean_param or len(clean_param) < 3:
            guide = (
                "Format Catatan Produksi Dapur:\n\n"
                "1. Kirim chat natural atau voice note:\n"
                "/produksi Cake stock coklat 12 pendek 26, bogel belgian 10, custom strawberry cheese 16cm 2, reject 1 bantat\n"
                "2. Atau kirim foto papan tulis / nota produksi di topik Produksi."
            )
            await tg.send_message(self.chat_id, guide, self.thread_id, parse_mode=None)
            return

        sent = await tg.send_message(
            self.chat_id, build_progress_text(0, "Memproses laporan produksi..."), self.thread_id
        )
        msg_id = self._extract_message_id(sent)
        try:
            await tg.update_progress(self.chat_id, msg_id, 2, "Mencocokkan katalog produksi...")
            res = await tools.tool_extract_production(self.db, text=clean_param)
            await self._present_production_draft(
                msg_id=msg_id,
                obs=res,
                msg_link=msg_link,
                source_channel="telegram_text",
                raw_text=clean_param,
                sender_name=sender_name,
            )
        except Exception as e:
            logger.exception("Error in _handle_production_text: %s", e)
            if msg_id:
                await tg.edit_message(
                    self.chat_id,
                    msg_id,
                    "Terjadi kendala saat memproses catatan produksi.",
                    parse_mode=None,
                )
            raise

    async def _handle_production_photo(
        self,
        base64_img: str | None,
        caption: str,
        msg_link: str,
        sender_name: str = "",
    ) -> None:
        if not base64_img:
            await tg.send_message(self.chat_id, "Gagal mengunduh foto catatan produksi.", self.thread_id, parse_mode=None)
            return
        sent = await tg.send_message(
            self.chat_id, build_progress_text(0, "Membaca foto catatan produksi..."), self.thread_id
        )
        msg_id = self._extract_message_id(sent)
        try:
            await tg.update_progress(self.chat_id, msg_id, 2, "Ekstraksi item dari gambar...")
            res = await tools.tool_extract_production(
                self.db, base64_image=base64_img, caption=caption
            )
            await self._present_production_draft(
                msg_id=msg_id,
                obs=res,
                msg_link=msg_link,
                source_channel="telegram_photo",
                raw_text=caption or "[foto catatan produksi]",
                sender_name=sender_name,
            )
        except Exception as e:
            logger.exception("Error in _handle_production_photo: %s", e)
            if msg_id:
                await tg.edit_message(
                    self.chat_id,
                    msg_id,
                    "Terjadi kendala saat membaca foto catatan produksi.",
                    parse_mode=None,
                )
            raise

    async def _handle_production_voice(
        self,
        base64_audio: str | None,
        msg_link: str,
        sender_name: str = "",
    ) -> None:
        if not base64_audio:
            await tg.send_message(self.chat_id, "Gagal mengunduh voice note produksi.", self.thread_id, parse_mode=None)
            return
        sent = await tg.send_message(
            self.chat_id, build_progress_text(0, "Memproses voice note produksi..."), self.thread_id
        )
        msg_id = self._extract_message_id(sent)
        try:
            await tg.update_progress(self.chat_id, msg_id, 2, "Transkripsi & ekstrak item...")
            res = await tools.tool_extract_production(self.db, base64_audio=base64_audio)
            await self._present_production_draft(
                msg_id=msg_id,
                obs=res,
                msg_link=msg_link,
                source_channel="telegram_voice",
                raw_text="[voice note produksi]",
                sender_name=sender_name,
            )
        except Exception as e:
            logger.exception("Error in _handle_production_voice: %s", e)
            if msg_id:
                await tg.edit_message(
                    self.chat_id,
                    msg_id,
                    "Terjadi kendala saat memproses voice note produksi.",
                    parse_mode=None,
                )
            raise

    async def _present_production_draft(
        self,
        *,
        msg_id: int | None,
        obs: dict,
        msg_link: str,
        source_channel: str,
        raw_text: str,
        sender_name: str,
    ) -> None:
        if obs.get("status") == "error":
            err_text = obs.get("summary") or "Gagal memproses laporan produksi."
            if msg_id:
                await tg.edit_message(self.chat_id, msg_id, err_text, parse_mode=None)
            else:
                await tg.send_message(self.chat_id, err_text, self.thread_id, parse_mode=None)
            return

        draft_id = secrets.token_hex(4)
        data = obs.get("data") or {}
        draft = {
            "type": "production_draft",
            "draft_id": draft_id,
            "production_date": data.get("production_date") or date.today().isoformat(),
            "source_channel": source_channel,
            "performed_by": sender_name or None,
            "msg_link": msg_link,
            "raw_input_text": raw_text,
            "notes": data.get("notes"),
            "items": data.get("items") or [],
            "validation": data,
        }
        await update_user_context(self.db, self.user_id, {"pending_action": draft})

        preview_text, keyboard = build_production_draft_preview(draft, self.user_id)
        if msg_id:
            await tg.edit_message(self.chat_id, msg_id, preview_text, keyboard, parse_mode=None)
        else:
            await tg.send_message(self.chat_id, preview_text, self.thread_id, keyboard, parse_mode=None)

    # ──────────────────────────────────────────────
    # Helper: Build duplicate warning & save success message
    # ──────────────────────────────────────────────

    async def _send_duplicate_warning(
        self,
        msg_id: int | None,
        items: list[dict],
        msg_link: str,
        duplicate_matches: list[dict] | None = None,
    ) -> None:
        """Kirim peringatan duplikat dengan penjelasan lengkap data pembanding di database dan waktu pencatatannya."""
        await update_user_context(self.db, self.user_id, {
            "pending_duplicate": {
                "items": items,
                "msg_link": msg_link,
            }
        })

        total_new = sum(
            float(itm.get("total_harga") if itm.get("total_harga") is not None else (itm.get("total_price") or 0))
            for itm in items
        )

        match_lines = []
        if duplicate_matches:
            for i, m in enumerate(duplicate_matches[:5], 1):
                new_itm = m.get("new_item", {})
                existing = m.get("existing_expense")
                new_nm = escape_markdown(new_itm.get("barang") or new_itm.get("item_name") or "Item")
                new_qty = fmt_qty(new_itm.get("qty") or new_itm.get("jumlah") or 1)
                new_sat = escape_markdown((new_itm.get("satuan") or new_itm.get("unit") or "Pcs").strip())
                new_tot = float(new_itm.get("total_harga") if new_itm.get("total_harga") is not None else (new_itm.get("total_price") or 0))

                # Ambil info user penginput lama jika ada
                creator = "Web / Sistem"
                try:
                    if existing and getattr(existing, "user", None) and existing.user and existing.user.name:
                        creator = existing.user.name
                    elif existing and getattr(existing, "user_id", None):
                        creator = f"User #{existing.user_id}"
                except Exception:
                    if existing and getattr(existing, "user_id", None):
                        creator = f"User #{existing.user_id}"
                creator = escape_markdown(creator)

                exist_nm = escape_markdown(getattr(existing, "item_name", "-") if existing else "-")
                exist_sup = escape_markdown(getattr(existing, "supplier", "-") if existing else "-")
                exist_id = getattr(existing, "id", "-") if existing else "-"
                exist_date = fmt_date_id(getattr(existing, "expense_date", None)) if existing else "-"
                exist_created = fmt_datetime_id(getattr(existing, "created_at", None)) if existing else "-"
                exist_tot = fmt_rupiah(float(getattr(existing, "total_price", 0) or 0)) if existing else "-"

                match_lines.append(
                    f"*{i}. Data Baru: {new_nm}* ({new_qty} {new_sat} — {fmt_rupiah(new_tot)})\n"
                    f"   ↳ ⚠️ *Sama dengan Data:* ID `#{exist_id}` • *{exist_nm}* ({exist_sup})\n"
                    f"   ↳ 💰 *Nominal Lama:* {exist_tot}\n"
                    f"   ↳ 📅 *Tanggal Transaksi:* {exist_date}\n"
                    f"   ↳ 🕒 *Waktu Dicatat:* {exist_created} (oleh {creator})"
                )

            if len(duplicate_matches) > 5:
                match_lines.append(f"_...dan {len(duplicate_matches) - 5} item duplikat lainnya_")

        detail_match_str = "\n\n".join(match_lines) if match_lines else ""

        if not detail_match_str:
            item_lines = []
            for i, itm in enumerate(items[:5], 1):
                nm = escape_markdown(itm.get("barang") or "Item")
                qty = fmt_qty(itm.get("qty") or itm.get("jumlah") or 1)
                sat = escape_markdown(itm.get("satuan") or "")
                tot = float(itm.get("total_harga") or 0)
                item_lines.append(f"{i}. {nm} ({qty} {sat}) — {fmt_rupiah(tot)}")
            detail_match_str = "\n".join(item_lines)

        warn_msg = (
            "⚠️ *Double Input Terdeteksi!*\n\n"
            "Transaksi yang kamu kirim terdeteksi sudah pernah dicatat di database:\n\n"
            f"{detail_match_str}\n\n"
            f"💰 *Total Belanja Baru: {fmt_rupiah(total_new)}*\n\n"
            "_Jika transaksi ini memang pembelian baru yang terpisah, klik_ *Tetap Simpan* _di bawah._"
        )
        keyboard = {
            "inline_keyboard": [
                [
                    {"text": "✅ Tetap Simpan", "callback_data": "force_save_duplicate"},
                    {"text": "❌ Batalkan", "callback_data": "cancel_duplicate"},
                ]
            ]
        }
        await self._deliver_message(msg_id, warn_msg, keyboard)

    async def _send_save_success(
        self,
        msg_id: int | None,
        items: list[dict],
        original_items: list[dict] | None = None,
        saved_expenses: list | None = None,
    ) -> None:
        """
        Kirim/edit pesan sukses + tambah insight dari Hermes
        (cek harga historis, komentar kontekstual, dll) + tombol aksi cepat.
        """
        item_list_str, total = build_items_summary(items)

        # Cari insight harga untuk item pertama (non-kritis)
        insight = ""
        if items:
            first = items[0]
            keyword = first.get("barang", "")
            current_price = float(first.get("harga_satuan") or 0)
            if keyword and current_price > 0:
                try:
                    insight_text = await tools.tool_get_price_insight(self.db, keyword, current_price)
                    if insight_text:
                        insight = f"\n\n{insight_text}"
                except Exception as ins_err:
                    logger.warning("Gagal mengambil insight harga untuk '%s': %s", keyword, ins_err)

        # Status reimbursement & pembayaran
        is_reimb = any(getattr(e, "is_reimbursement", False) for e in (saved_expenses or []))
        is_paid = not any(
            str(getattr(e, "pay_status", "Lunas") or "Lunas").lower() in ("belum lunas", "hutang", "tempo")
            for e in (saved_expenses or [])
        )
        is_cod = any(
            "cod" in str(getattr(e, "pay_method", "") or "").lower()
            or "cod" in str(getattr(e, "notes", "") or "").lower()
            for e in (saved_expenses or [])
        )
        if is_paid:
            pay_label = "✅ Lunas"
        elif is_cod:
            pay_label = "⏳ Belum Lunas (COD - Bayar di Kasir)"
        else:
            pay_label = "⏳ Belum Lunas (Hutang)"
        reimb_label = "💼 Ya (Ditalangi)" if is_reimb else "🏷️ Tidak (Reguler)"

        dash_url = (settings.public_dashboard_url or "").strip()
        draft_warnings: list[str] = []
        conversion_notes: list[str] = []
        for exp in (saved_expenses or []):
            r_status = getattr(exp, "review_status", "CONFIRMED") or "CONFIRMED"
            r_warn = getattr(exp, "review_warning", None)
            if r_status == "DRAFT_WARNING":
                warn_text = r_warn or "Varian kemasan perlu dikonfirmasi di Web."
                exp_id = getattr(exp, "id", None)
                item_link = (
                    build_transaction_dashboard_url(dash_url, str(exp_id), review_draft=True)
                    if dash_url and exp_id is not None
                    else ""
                )
                link_line = f"\n  👉 [Konfirmasi di Web]({item_link})" if item_link else ""
                draft_warnings.append(
                    f"• *{escape_markdown(exp.item_name)}*: {escape_markdown(warn_text)}{link_line}"
                )
            elif getattr(exp, "base_qty", None) and getattr(exp, "base_unit", None):
                b_qty = fmt_qty(float(exp.base_qty))
                b_unit = escape_markdown(exp.base_unit)
                r_part = ""
                if getattr(exp, "retail_qty", None) and getattr(exp, "retail_unit", None):
                    if str(exp.retail_unit).lower() != str(exp.unit or "").lower() or float(exp.retail_qty) != float(exp.qty or 0):
                        r_part = f"{fmt_qty(float(exp.retail_qty))} {escape_markdown(exp.retail_unit)} → "
                price_part = ""
                if getattr(exp, "base_unit_price", None) and float(exp.base_unit_price) > 0:
                    price_part = f" ({fmt_rupiah(float(exp.base_unit_price))}/{b_unit})"
                conversion_notes.append(
                    f"• {escape_markdown(exp.item_name)}: {r_part}*{b_qty} {b_unit}*{price_part}"
                )

        conv_block = ""
        if conversion_notes:
            conv_block = "\n\n📦 *Konversi Otomatis:*\n" + "\n".join(conversion_notes)

        draft_block = ""
        if draft_warnings:
            fallback_hint = "\n👉 Silakan buka Dashboard Web untuk konfirmasi kemasan." if not dash_url else ""
            draft_block = (
                "\n\n⚠️ *Draft — Perlu Konfirmasi Kemasan di Web:*\n"
                + "\n".join(draft_warnings)
                + fallback_hint
            )

        header_title = (
            f"⚠️ *Disimpan sebagai Draft ({len(items)} Item)*"
            if draft_warnings
            else f"✅ *Berhasil Disimpan! ({len(items)} Item)*"
        )

        # Ringkasan pencocokan ke Master Item (kecuali Ongkir & Tukar Cash)
        master_status_block = ""
        trackable_exps = [
            e for e in (saved_expenses or [])
            if not is_ongkir_or_tukar_cash(
                category=getattr(e, "category", None),
                item_name=getattr(e, "item_name", None),
            )
        ]
        if trackable_exps:
            linked_cnt = sum(1 for e in trackable_exps if getattr(e, "master_item_id", None) is not None)
            unlinked_names = [
                escape_markdown(getattr(e, "item_name", "Item"))
                for e in trackable_exps
                if getattr(e, "master_item_id", None) is None
            ]
            if unlinked_names:
                preview = ", ".join(unlinked_names[:3])
                more = f" (+{len(unlinked_names) - 3} lainnya)" if len(unlinked_names) > 3 else ""
                master_status_block = (
                    f"\n🔗 *Master Item:* {linked_cnt}/{len(trackable_exps)} cocok\n"
                    f"🆕 *Belum terdaftar:* {preview}{more}"
                )
            else:
                master_status_block = (
                    f"\n🔗 *Master Item:* {linked_cnt}/{len(trackable_exps)} cocok"
                )

        success_msg = (
            f"{header_title}\n\n"
            f"📝 *Rincian:*\n{item_list_str}\n\n"
            f"💰 *Total: {fmt_rupiah(total)}*\n"
            f"💳 *Status Bayar:* {pay_label}\n"
            f"💼 *Status Reimburse:* {reimb_label}"
            f"{master_status_block}"
            f"{conv_block}"
            f"{draft_block}\n\n"
            f"_Data telah masuk ke database._"
            f"{insight}"
        )

        # Susun tombol aksi cepat jika ID tersedia
        saved_ids = [
            str(e.id) for e in (saved_expenses or [])[:10] if getattr(e, "id", None) is not None
        ]
        ids_str = ",".join(saved_ids)
        topic_type = settings.get_thread_topic_type(self.thread_id)
        keyboard = build_expense_action_keyboard(
            ids_str,
            is_paid=is_paid,
            is_reimb=is_reimb,
            dashboard_url=settings.public_dashboard_url,
            items=items,
            expenses=saved_expenses,
            topic_type=topic_type,
        )

        await self._deliver_message(msg_id, success_msg, keyboard)

        # Simpan ke memory (non-kritis)
        try:
            async with self.db.begin_nested():
                await add_conversation_turn(self.db, self.user_id, "assistant", success_msg[:300])
        except Exception as mem_err:
            logger.warning("Gagal menyimpan conversation turn assistant: %s", mem_err)
