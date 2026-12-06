"""
app/agent/hermes.py — Hermes Agent Orchestrator
Otak utama: menerima context, memilih tools, menjalankan chain, dan membalas
"""
import logging
import re
from datetime import datetime, timezone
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
    ) -> None:
        """Proses pesan dari user dan kirim balasan ke Telegram."""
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

        # Simpan turn user ke memory
        await add_conversation_turn(self.db, self.user_id, "user", text or "[media]")

        # Route ke handler yang sesuai
        if intent == Intent.SCAN_RECEIPT:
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
        """Handle foto struk — extract → audit → check duplicate → save → insight."""
        if not base64_img:
            await tg.send_message(self.chat_id, "❌ Gagal mengunduh gambar.", self.thread_id)
            return

        # Kirim pesan progress awal
        sent = await tg.send_message(
            self.chat_id,
            build_progress_text(0, "Memulai..."),
            self.thread_id,
        )
        msg_id = sent["result"]["message_id"] if sent else None

        try:
            if "/tukercash" in caption.lower():
                caption += f" (Input oleh: {sender_name})"

            await tg.update_progress(self.chat_id, msg_id, 1, "Mengunduh gambar...")
            await tg.update_progress(self.chat_id, msg_id, 2, "Menganalisis struk via AI...")
            extracted = await tools.tool_extract_image(base64_img, caption)

            if extracted.get("error") or not extracted.get("items"):
                err_msg = extracted.get("message") or "❌ Gagal membaca struk. Coba foto lebih jelas."
                if not err_msg.startswith("❌"):
                    err_msg = f"❌ {err_msg}"
                keyboard = {"inline_keyboard": [[{"text": "🔄 Coba Lagi", "callback_data": "retry_scan"}]]}
                if msg_id:
                    await tg.edit_message(self.chat_id, msg_id, err_msg, keyboard)
                return

            await tg.update_progress(self.chat_id, msg_id, 3, "Mengecek duplikasi data...")
            duplicate_matches = await tools.tool_find_duplicates(self.db, extracted["items"])
            if duplicate_matches:
                await self._send_duplicate_warning(msg_id, extracted["items"], msg_link, duplicate_matches=duplicate_matches)
                return

            await tg.update_progress(self.chat_id, msg_id, 4, "Menyimpan ke database...")
            saved = await tools.tool_save_expenses(
                self.db, extracted["items"], msg_link, self.user_id, actor=f"telegram:{self.user_id}"
            )
            if not saved:
                if msg_id:
                    await tg.edit_message(self.chat_id, msg_id, "❌ Tidak ada pengeluaran valid untuk disimpan (nominal tidak boleh Rp 0 atau minus).")
                return

            # Buat balasan dengan insight
            await self._send_save_success(msg_id, extracted["items"], extracted.get("items", []), saved_expenses=saved)

            # Update memory dengan items yang baru disimpan
            item_names = [i.get("barang", "") for i in extracted["items"]]
            await update_user_context(self.db, self.user_id, {
                "last_items": item_names,
                "last_supplier": extracted["items"][0].get("toko_supplier") if extracted["items"] else None,
            })
        except Exception as e:
            logger.exception("Error in _handle_receipt: %s", e)
            if msg_id:
                await tg.edit_message(
                    self.chat_id,
                    msg_id,
                    "❌ *Terjadi kendala saat memproses struk.*\nSilakan coba lagi beberapa saat lagi.",
                )
            raise

    async def _handle_voice(self, base64_audio: str | None, msg_link: str) -> None:
        """Handle voice note — transcribe → extract → save."""
        if not base64_audio:
            await tg.send_message(self.chat_id, "❌ Gagal mengunduh audio.", self.thread_id)
            return

        sent = await tg.send_message(
            self.chat_id, build_progress_text(0, "Memulai..."), self.thread_id
        )
        msg_id = sent["result"]["message_id"] if sent else None

        try:
            await tg.update_progress(self.chat_id, msg_id, 1, "Mengunduh audio...")
            await tg.update_progress(self.chat_id, msg_id, 2, "Transkripsi via AI...")
            extracted = await tools.tool_extract_voice(base64_audio)

            if extracted.get("error") or not extracted.get("items"):
                err_msg = extracted.get("message") or "❌ Gagal memproses suara."
                if not err_msg.startswith("❌"):
                    err_msg = f"❌ {err_msg}"
                keyboard = {"inline_keyboard": [[{"text": "🔄 Coba Lagi", "callback_data": "retry_scan"}]]}
                if msg_id:
                    await tg.edit_message(self.chat_id, msg_id, err_msg, keyboard)
                return

            await tg.update_progress(self.chat_id, msg_id, 3, "Mengecek duplikasi...")
            duplicate_matches = await tools.tool_find_duplicates(self.db, extracted["items"])
            if duplicate_matches:
                await self._send_duplicate_warning(msg_id, extracted["items"], msg_link, duplicate_matches=duplicate_matches)
                return

            await tg.update_progress(self.chat_id, msg_id, 4, "Menyimpan ke database...")
            saved = await tools.tool_save_expenses(
                self.db, extracted["items"], msg_link, self.user_id, actor=f"telegram:{self.user_id}"
            )
            if not saved:
                if msg_id:
                    await tg.edit_message(self.chat_id, msg_id, "❌ Tidak ada pengeluaran valid untuk disimpan (nominal tidak boleh Rp 0 atau minus).")
                return
            await self._send_save_success(msg_id, extracted["items"], saved_expenses=saved)
        except Exception as e:
            logger.exception("Error in _handle_voice: %s", e)
            if msg_id:
                await tg.edit_message(
                    self.chat_id,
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
            self.chat_id, build_progress_text(0, "Memulai..."), self.thread_id
        )
        msg_id = sent["result"]["message_id"] if sent else None

        try:
            await tg.update_progress(self.chat_id, msg_id, 2, "Menganalisis teks via AI...")
            extracted = await tools.tool_extract_text(text)

            if extracted.get("error") or not extracted.get("items"):
                err_msg = extracted.get("message") or "❌ Gagal memproses teks. Coba format ulang."
                if not err_msg.startswith("❌"):
                    err_msg = f"❌ {err_msg}"
                if msg_id:
                    await tg.edit_message(self.chat_id, msg_id, err_msg)
                return

            await tg.update_progress(self.chat_id, msg_id, 3, "Mengecek duplikasi...")
            duplicate_matches = await tools.tool_find_duplicates(self.db, extracted["items"])
            if duplicate_matches:
                await self._send_duplicate_warning(msg_id, extracted["items"], msg_link, duplicate_matches=duplicate_matches)
                return

            await tg.update_progress(self.chat_id, msg_id, 4, "Menyimpan ke database...")
            saved = await tools.tool_save_expenses(
                self.db, extracted["items"], msg_link, self.user_id, actor=f"telegram:{self.user_id}"
            )
            if not saved:
                if msg_id:
                    await tg.edit_message(self.chat_id, msg_id, "❌ Tidak ada pengeluaran valid untuk disimpan (nominal tidak boleh Rp 0 atau minus).")
                return
            await self._send_save_success(msg_id, extracted["items"], saved_expenses=saved)
        except Exception as e:
            logger.exception("Error in _handle_text_input: %s", e)
            if msg_id:
                await tg.edit_message(
                    self.chat_id,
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

        urg_label = "🔴 MENDESAK (URGENT)" if req.urgency == "URGENT" else "🟢 Biasa"
        est_price_str = f"\n💰 *Estimasi Biaya:* ~Rp {req.estimated_price:,.0f}" if req.estimated_price else ""
        notes_str = f"\n📝 *Catatan:* {req.notes}" if req.notes and req.notes != "-" else ""

        confirm_msg = (
            f"✅ *Pengajuan Belanja Berhasil Dibuat! (#REQ-{req.id})*\n\n"
            f"📦 *Barang:* {req.item_name}\n"
            f"📊 *Jumlah:* {float(req.qty):g} {req.unit}\n"
            f"⚡ *Urgensi:* {urg_label}\n"
            f"👤 *Pemohon:* {req.requester_name}"
            f"{est_price_str}"
            f"{notes_str}\n\n"
            f"⏳ _Menunggu persetujuan admin/owner..._"
        )

        admin_keyboard = {
            "inline_keyboard": [
                [
                    {"text": "✅ Setujui", "callback_data": f"req_app:{req.id}"},
                    {"text": "❌ Tolak", "callback_data": f"req_rej:{req.id}"},
                ]
            ]
        }

        # Kirim konfirmasi ke chat/thread saat ini
        await tg.send_message(self.chat_id, confirm_msg, self.thread_id, admin_keyboard)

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
        if msg_id:
            await tg.edit_message(self.chat_id, msg_id, warn_msg, keyboard)
        else:
            await tg.send_message(self.chat_id, warn_msg, self.thread_id, keyboard)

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

        # Cari insight harga untuk item pertama (jika ada)
        insight = ""
        if items:
            first = items[0]
            keyword = first.get("barang", "")
            current_price = float(first.get("harga_satuan") or 0)
            if keyword and current_price > 0:
                insight_text = await tools.tool_get_price_insight(self.db, keyword, current_price)
                if insight_text:
                    insight = f"\n\n{insight_text}"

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

        success_msg = (
            f"{header_title}\n\n"
            f"📝 *Rincian:*\n{item_list_str}\n\n"
            f"💰 *Total: {fmt_rupiah(total)}*\n"
            f"💳 *Status Bayar:* {pay_label}\n"
            f"💼 *Status Reimburse:* {reimb_label}"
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

        if msg_id:
            await tg.edit_message(self.chat_id, msg_id, success_msg, keyboard)
        else:
            await tg.send_message(self.chat_id, success_msg, self.thread_id, keyboard)

        # Simpan ke memory
        await add_conversation_turn(self.db, self.user_id, "assistant", success_msg[:300])
