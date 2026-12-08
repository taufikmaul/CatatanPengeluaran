"""
app/bot/callbacks.py — Handler untuk inline keyboard button callbacks
Port dari handleCallbackQuery di GAS
"""
from sqlalchemy.ext.asyncio import AsyncSession
from app.bot import telegram_client as tg
from app.agent import tools
from app.utils.formatters import (
    fmt_rupiah,
    format_expense_items_summary,
    build_expense_action_keyboard,
    is_ongkir_or_tukar_cash,
    extract_insight_from_text,
    extract_items_block_from_text,
)
from app.config import settings


async def handle_callback_query(cb: dict, db: AsyncSession) -> None:
    """Dispatch callback berdasarkan data field."""
    cb_id = cb["id"]
    chat_id = cb["message"]["chat"]["id"]
    thread_id = cb["message"].get("message_thread_id")
    data = cb.get("data", "")

    # Jawab dulu agar spinner hilang
    await tg.answer_callback_query(cb_id)

    if data == "menu_rekap":
        from app.agent.hermes import HermesAgent
        # Ambil user_id dari message sender
        user_tg_id = cb["from"]["id"]
        from app.utils.auth import get_or_create_user
        user = await get_or_create_user(db, user_tg_id)
        agent = HermesAgent(db, user.id, chat_id, thread_id)
        await agent._handle_report()

    elif data == "menu_hutang":
        from app.agent.hermes import HermesAgent
        user_tg_id = cb["from"]["id"]
        from app.utils.auth import get_or_create_user
        user = await get_or_create_user(db, user_tg_id)
        agent = HermesAgent(db, user.id, chat_id, thread_id)
        await agent._handle_hutang()

    elif data == "menu_reimburse":
        from app.agent.hermes import HermesAgent
        from app.utils.auth import get_or_create_user
        user = await get_or_create_user(db, cb["from"]["id"])
        agent = HermesAgent(db, user.id, chat_id, thread_id)
        await agent._handle_reimburse()

    elif data.startswith("req_app:"):
        await _handle_req_approve(cb, db, chat_id, thread_id, data)

    elif data.startswith("req_rej:"):
        await _handle_req_reject(cb, db, chat_id, thread_id, data)

    elif data.startswith("req_view:"):
        await _handle_req_view(cb, db, chat_id, thread_id, data)

    elif data.startswith("req_ord:"):
        await _handle_req_order(cb, db, chat_id, thread_id, data)

    elif data.startswith("req_ref:"):
        await _handle_req_refresh(cb, db, chat_id, thread_id, data)

    elif data.startswith("req_ful:"):
        await _handle_req_fulfill(cb, db, chat_id, thread_id, data)

    elif data.startswith("reimb_user:"):
        await _handle_reimb_user_paid(cb, db, chat_id, thread_id, data)

    elif data.startswith("prod_ok:"):
        await _handle_prod_confirm(cb, db, chat_id, thread_id, data)

    elif data.startswith("prod_no:"):
        await _handle_prod_cancel(cb, db, chat_id, thread_id, data)

    elif data.startswith("prod_sz:"):
        await _handle_prod_set_size(cb, db, chat_id, thread_id, data)

    elif data == "prod_yest":
        await _handle_prod_clone_yesterday(cb, db, chat_id, thread_id)

    elif data == "menu_audit":
        from app.agent.hermes import HermesAgent
        user_tg_id = cb["from"]["id"]
        from app.utils.auth import get_or_create_user
        user = await get_or_create_user(db, user_tg_id)
        agent = HermesAgent(db, user.id, chat_id, thread_id)
        await agent._handle_audit_kategori()

    elif data in ("menu_analisis", "refresh_ai_analysis"):
        from app.agent.hermes import HermesAgent
        user_tg_id = cb["from"]["id"]
        from app.utils.auth import get_or_create_user
        user = await get_or_create_user(db, user_tg_id)
        agent = HermesAgent(db, user.id, chat_id, thread_id)
        await agent._handle_ai_analysis(force_refresh=(data == "refresh_ai_analysis"))

    elif data == "action_autofix":
        if not settings.is_admin_telegram(cb["from"]["id"]):
            await tg.send_message(
                chat_id,
                "⛔ *Akses ditolak.* Hanya admin/owner yang dapat menjalankan Auto-Fix kategori.",
                thread_id,
            )
            return
        sent = await tg.send_message(
            chat_id,
            "⏳ *Auto-Fix dimulai...*\n_Menganalisis & memperbaiki kategori via AI..._",
            thread_id,
        )
        msg_id = sent["result"]["message_id"] if sent else None

        result = await tools.tool_autofix_categories(db)
        await db.commit()

        if result.get("error"):
            text = "❌ Auto-Fix gagal. Coba lagi."
        else:
            sisa = f"\n_Masih tersisa {result['remaining']} data, klik lagi._" if result.get("remaining", 0) > 0 else ""
            text = f"✅ *Auto-Fix Selesai!*\nBerhasil memperbaiki *{result['fixed_count']} kategori*.{sisa}"

        if msg_id:
            await tg.edit_message(chat_id, msg_id, text)

    elif data == "menu_bantuan":
        help_msg = (
            "💡 *Panduan Penggunaan Bot:*\n\n"
            "1. 📷 Kirim *foto struk* belanja langsung\n"
            "2. 🎤 Kirim *voice note* belanja\n"
            "3. ✏️ Ketik `/catat [detail belanja]`\n"
            "4. 🚚 Ketik `/ongkir` untuk panduan & catat kurir\n"
            "5. 🔄 Ketik `/tukercash` untuk panduan & catat tarik tunai\n"
            "6. 🔎 Ketik `/audit` untuk cek kategori\n"
            "7. 🔢 Ketik `/audit hitung` untuk fix rumus\n\n"
            f"📂 *Kategori valid ({len(settings.valid_categories)}):*\n"
            + "\n".join(f"▪️ {c}" for c in settings.valid_categories)
        )
        await tg.send_message(chat_id, help_msg, thread_id)

    elif data == "menu_config":
        if not settings.is_admin_telegram(cb["from"]["id"]):
            await tg.send_message(
                chat_id,
                "⛔ *Akses ditolak.* Informasi konfigurasi sistem hanya untuk admin/owner.",
                thread_id,
            )
            return
        msg = (
            f"⚙️ *Konfigurasi Aktif:*\n"
            f"- Provider AI: *Sumopod AI*\n"
            f"- Model: `{settings.sumopod_model}`\n"
            f"- Database: *PostgreSQL*"
        )
        await tg.send_message(chat_id, msg, thread_id)

    elif data == "retry_scan":
        await tg.send_message(chat_id, "🔄 Silakan kirim ulang foto/voice/teks.", thread_id)

    elif data == "force_save_duplicate":
        from app.agent.memory import get_user_context, update_user_context
        from app.utils.auth import get_or_create_user
        from app.agent.hermes import HermesAgent

        user = await get_or_create_user(db, cb["from"]["id"])
        ctx = await get_user_context(db, user.id)
        pending = ctx.get("pending_duplicate")

        msg_id = cb["message"].get("message_id")

        if not pending or not pending.get("items"):
            await tg.edit_message(
                chat_id,
                msg_id,
                "⚠️ *Data tidak ditemukan atau sudah kedaluwarsa.*\nSilakan input ulang pengeluaran.",
            )
            return

        items = pending["items"]
        msg_link = pending.get("msg_link", "")

        saved = await tools.tool_save_expenses(
            db, items, msg_link, user.id, actor=f"telegram:{cb['from']['id']}"
        )
        await db.commit()
        await update_user_context(db, user.id, {"pending_duplicate": None})

        if not saved:
            await tg.edit_message(
                chat_id,
                msg_id,
                "❌ Gagal menyimpan pengeluaran (nominal tidak boleh Rp 0 atau minus).",
            )
            return

        agent = HermesAgent(db, user.id, chat_id, thread_id)
        await agent._send_save_success(msg_id, items, saved_expenses=saved)

    elif data == "cancel_duplicate":
        from app.agent.memory import update_user_context
        from app.utils.auth import get_or_create_user

        user = await get_or_create_user(db, cb["from"]["id"])
        await update_user_context(db, user.id, {"pending_duplicate": None})

        msg_id = cb["message"].get("message_id")
        cancel_msg = "❌ *Pencatatan Dibatalkan.*\nData pengeluaran duplikat tidak disimpan."
        if msg_id:
            await tg.edit_message(chat_id, msg_id, cancel_msg)
        else:
            await tg.send_message(chat_id, cancel_msg, thread_id)

    elif data.startswith("undo_save:"):
        from app.services.expense_service import get_expense_by_id, delete_expense

        ids_raw = data.split(":", 1)[1]
        expense_ids = [int(x) for x in ids_raw.split(",") if x.strip().isdigit()]
        sender_actor = f"telegram:{cb['from']['id']}"

        # Ambil detail items sebelum dihapus agar tetap tersimpan di teks chat untuk pencarian
        sender_tg_id = cb["from"]["id"]
        is_tg_admin = settings.is_admin_telegram(sender_tg_id)
        expenses_to_delete = []
        unauthorized_ids = []
        for eid in expense_ids:
            exp = await get_expense_by_id(db, eid)
            if exp:
                if exp.user_id and not is_tg_admin:
                    owner_tg_id = exp.user.telegram_id if getattr(exp, "user", None) else None
                    if owner_tg_id is not None and owner_tg_id != sender_tg_id:
                        unauthorized_ids.append(eid)
                        continue
                expenses_to_delete.append(exp)

        if unauthorized_ids and not expenses_to_delete:
            await tg.send_message(
                chat_id,
                "⛔ *Akses ditolak.* Hanya pembuat transaksi atau admin/owner yang dapat membatalkan pencatatan ini.",
                thread_id,
            )
            return

        deleted_count = 0
        for exp in expenses_to_delete:
            if await delete_expense(db, exp.id, actor=sender_actor):
                deleted_count += 1
        # Hapus juga ID yang belum ter-fetch (kecuali yang ditolak otorisasinya)
        for eid in expense_ids:
            if eid not in [e.id for e in expenses_to_delete] and eid not in unauthorized_ids:
                if await delete_expense(db, eid, actor=sender_actor):
                    deleted_count += 1
        await db.commit()

        items_summary, total_val = format_expense_items_summary(expenses_to_delete, strikethrough=True)
        if not items_summary:
            items_summary = extract_items_block_from_text(cb.get("message", {}).get("text", ""))

        msg_id = cb["message"].get("message_id")
        items_block = f"\n\n📝 *Item yang Dibatalkan:*\n{items_summary}" if items_summary else ""
        total_block = f"\n\n💰 *Total Dibatalkan: {fmt_rupiah(total_val)}*" if total_val > 0 else ""

        cancel_text = (
            f"🗑️ *Pencatatan Dibatalkan!*\n"
            f"_{deleted_count} item telah dihapus dari database._"
            f"{items_block}"
            f"{total_block}"
        )
        is_ongkir_or_cash = is_ongkir_or_tukar_cash(
            expenses=expenses_to_delete,
            topic_type=settings.get_thread_topic_type(thread_id),
            text=cb.get("message", {}).get("text", ""),
        )
        if is_ongkir_or_cash:
            keyboard = {"inline_keyboard": []} if msg_id else None
        else:
            keyboard = {
                "inline_keyboard": [
                    [{"text": "🌐 Lihat Dashboard", "url": settings.public_dashboard_url}]
                ]
            }
        if msg_id:
            await tg.edit_message(chat_id, msg_id, cancel_text, keyboard)
        else:
            await tg.send_message(chat_id, cancel_text, thread_id, keyboard)

    elif data.startswith("unpaid_save:"):
        from app.services.expense_service import update_expense, get_expense_by_id

        ids_raw = data.split(":", 1)[1]
        expense_ids = [int(x) for x in ids_raw.split(",") if x.strip().isdigit()]
        sender_actor = f"telegram:{cb['from']['id']}"
        updated_expenses = []
        for eid in expense_ids:
            exp = await update_expense(db, eid, {"pay_status": "Belum Lunas"}, actor=sender_actor)
            if exp:
                updated_expenses.append(exp)
        await db.commit()

        items_summary, total_val = format_expense_items_summary(updated_expenses)
        if not items_summary:
            items_summary = extract_items_block_from_text(cb.get("message", {}).get("text", ""))

        is_reimb = any(bool(e.is_reimbursement) for e in updated_expenses)
        reimb_label = "💼 Ya (Ditalangi)" if is_reimb else "🏷️ Tidak (Reguler)"
        insight = extract_insight_from_text(cb.get("message", {}).get("text", ""))

        msg_id = cb["message"].get("message_id")
        unpaid_text = (
            f"⏳ *Status: BELUM LUNAS (HUTANG)*\n\n"
            f"📝 *Rincian:*\n{items_summary}\n\n"
            f"💰 *Total: {fmt_rupiah(total_val)}*\n"
            f"💳 *Status Bayar:* ⏳ Belum Lunas (Hutang)\n"
            f"💼 *Status Reimburse:* {reimb_label}\n\n"
            f"_Klik tombol 'Tandai Lunas' di bawah jika tagihan ini sudah dibayar._"
            f"{insight}"
        )
        keyboard = build_expense_action_keyboard(
            ids_raw,
            is_paid=False,
            is_reimb=is_reimb,
            dashboard_url=settings.public_dashboard_url,
            expenses=updated_expenses,
            topic_type=settings.get_thread_topic_type(thread_id),
        )
        if msg_id:
            await tg.edit_message(chat_id, msg_id, unpaid_text, keyboard)
        else:
            await tg.send_message(chat_id, unpaid_text, thread_id, keyboard)

    elif data.startswith("mark_paid:"):
        from app.services.expense_service import update_expense, get_expense_by_id

        ids_raw = data.split(":", 1)[1]
        expense_ids = [int(x) for x in ids_raw.split(",") if x.strip().isdigit()]
        sender_actor = f"telegram:{cb['from']['id']}"
        updated_expenses = []
        for eid in expense_ids:
            exp = await update_expense(db, eid, {"pay_status": "Lunas"}, actor=sender_actor)
            if exp:
                updated_expenses.append(exp)
        await db.commit()

        items_summary, total_val = format_expense_items_summary(updated_expenses)
        if not items_summary:
            items_summary = extract_items_block_from_text(cb.get("message", {}).get("text", ""))

        is_reimb = any(bool(e.is_reimbursement) for e in updated_expenses)
        reimb_label = "💼 Ya (Ditalangi)" if is_reimb else "🏷️ Tidak (Reguler)"
        insight = extract_insight_from_text(cb.get("message", {}).get("text", ""))

        msg_id = cb["message"].get("message_id")
        paid_text = (
            f"✅ *Status: LUNAS (Telah Dilunasi)*\n\n"
            f"📝 *Rincian:*\n{items_summary}\n\n"
            f"💰 *Total: {fmt_rupiah(total_val)}*\n"
            f"💳 *Status Bayar:* ✅ Lunas\n"
            f"💼 *Status Reimburse:* {reimb_label}\n\n"
            f"_Status pembayaran di database telah diperbarui menjadi Lunas._"
            f"{insight}"
        )
        keyboard = build_expense_action_keyboard(
            ids_raw,
            is_paid=True,
            is_reimb=is_reimb,
            dashboard_url=settings.public_dashboard_url,
            expenses=updated_expenses,
            topic_type=settings.get_thread_topic_type(thread_id),
        )
        if msg_id:
            await tg.edit_message(chat_id, msg_id, paid_text, keyboard)
        else:
            await tg.send_message(chat_id, paid_text, thread_id, keyboard)

    elif data.startswith("toggle_reimb:"):
        from app.services.expense_service import get_expense_by_id, update_expense

        ids_raw = data.split(":", 1)[1]
        expense_ids = [int(x) for x in ids_raw.split(",") if x.strip().isdigit()]
        sender_actor = f"telegram:{cb['from']['id']}"

        current_states = []
        expenses_to_update = []
        for eid in expense_ids:
            exp = await get_expense_by_id(db, eid)
            if exp:
                current_states.append(bool(exp.is_reimbursement))
                expenses_to_update.append(exp)

        # Jika ada yang belum reimbursement, tandai semua jadi reimbursement (True).
        # Jika semua sudah reimbursement, batalkan jadi False.
        new_state = not all(current_states) if current_states else True
        for exp in expenses_to_update:
            updates = {"is_reimbursement": new_state}
            if not new_state:
                updates["reimbursed_at"] = None
            await update_expense(db, exp.id, updates, actor=sender_actor)
        await db.commit()

        items_summary, total_val = format_expense_items_summary(expenses_to_update)
        if not items_summary:
            items_summary = extract_items_block_from_text(cb.get("message", {}).get("text", ""))

        is_paid = not any(
            str(e.pay_status or "Lunas").lower() in ("belum lunas", "hutang", "tempo")
            for e in expenses_to_update
        )
        pay_label = "✅ Lunas" if is_paid else "⏳ Belum Lunas (Hutang)"
        reimb_header = "💼 *Status: REIMBURSEMENT (Ditalangi)*" if new_state else "🏷️ *Status: BUKAN REIMBURSEMENT (Reguler)*"
        reimb_label = "💼 Ya (Ditalangi)" if new_state else "🏷️ Tidak (Reguler)"
        insight = extract_insight_from_text(cb.get("message", {}).get("text", ""))

        msg_id = cb["message"].get("message_id")
        reimb_text = (
            f"{reimb_header}\n\n"
            f"📝 *Rincian:*\n{items_summary}\n\n"
            f"💰 *Total: {fmt_rupiah(total_val)}*\n"
            f"💳 *Status Bayar:* {pay_label}\n"
            f"💼 *Status Reimburse:* {reimb_label}\n\n"
            f"_Data transaksi berhasil diperbarui di database._"
            f"{insight}"
        )
        keyboard = build_expense_action_keyboard(
            ids_raw,
            is_paid=is_paid,
            is_reimb=new_state,
            dashboard_url=settings.public_dashboard_url,
            expenses=expenses_to_update,
            topic_type=settings.get_thread_topic_type(thread_id),
        )
        if msg_id:
            await tg.edit_message(chat_id, msg_id, reimb_text, keyboard)
        else:
            await tg.send_message(chat_id, reimb_text, thread_id, keyboard)


async def _handle_reimb_user_paid(
    cb: dict, db: AsyncSession, chat_id: int, thread_id: int | None, data: str
) -> None:
    """Admin menandai seluruh talangan milik satu user sudah diganti, lalu DM user tersebut."""
    from app.services.expense_service import (
        get_outstanding_reimbursements,
        group_reimbursements_by_user,
        mark_reimbursed,
    )
    from app.bot.reimburse import build_admin_review, build_paid_notification
    from app.models.user import User

    if not settings.is_admin_telegram(cb["from"]["id"]):
        await tg.send_message(
            chat_id,
            "⛔ *Akses ditolak.* Hanya admin/owner yang dapat menandai talangan sudah diganti.",
            thread_id,
        )
        return

    raw_uid = data.split(":", 1)[1].strip()
    if not raw_uid.isdigit():
        return
    uid = int(raw_uid)

    if uid == 0:
        outstanding = [e for e in await get_outstanding_reimbursements(db) if e.user_id is None]
    else:
        outstanding = await get_outstanding_reimbursements(db, user_id=uid)

    paid = await mark_reimbursed(db, [e.id for e in outstanding], actor=f"telegram:{cb['from']['id']}")
    await db.commit()

    # Notifikasi DM ke pemilik talangan (abaikan jika user belum pernah chat bot / gagal kirim)
    if paid and uid:
        owner = await db.get(User, uid)
        if owner and owner.telegram_id and owner.telegram_id != chat_id:
            await tg.send_message(owner.telegram_id, build_paid_notification(paid))

    # Perbarui pesan review admin dengan sisa talangan
    remaining = await get_outstanding_reimbursements(db)
    groups = await group_reimbursements_by_user(db, remaining)
    text, keyboard = build_admin_review(groups)
    total_paid = sum(float(e.total_price or 0) for e in paid)
    paid_items_lines = "\n".join([f"• {e.item_name} ({fmt_rupiah(float(e.total_price or 0))})" for e in paid[:10]])
    paid_header = f"✅ *{len(paid)} talangan ({fmt_rupiah(total_paid)}) ditandai sudah diganti:*\n{paid_items_lines}\n\n" if paid else ""
    text = paid_header + text

    msg_id = cb["message"].get("message_id")
    if msg_id:
        await tg.edit_message(chat_id, msg_id, text, keyboard)
    else:
        await tg.send_message(chat_id, text, thread_id, keyboard)


async def _handle_req_approve(
    cb: dict, db: AsyncSession, chat_id: int, thread_id: int | None, data: str
) -> None:
    """Admin menyetujui pengajuan belanja via tombol inline."""
    from app.services.purchase_request_alert_service import (
        build_owner_approval_text_and_keyboard,
        parse_owner_tg_messages,
    )
    from app.services.purchase_request_service import approve_purchase_request
    from app.utils.auth import get_or_create_user

    if not settings.is_admin_telegram(cb["from"]["id"]):
        await tg.send_message(
            chat_id,
            "⛔ *Akses ditolak.* Hanya admin/owner yang dapat menyetujui pengajuan belanja.",
            thread_id,
        )
        return

    reviewer_user = await get_or_create_user(db, cb["from"]["id"])
    reviewer_name = cb["from"].get("first_name") or "Admin"

    req_id_str = data.split(":", 1)[1].strip()
    if not req_id_str.isdigit():
        return
    req_id = int(req_id_str)

    req = await approve_purchase_request(
        db, req_id, reviewer_id=reviewer_user.id, reviewer_name=reviewer_name
    )
    if not req:
        return

    msg_id = cb["message"].get("message_id")
    already_synced = any(
        ref["chat_id"] == chat_id and ref["message_id"] == msg_id
        for ref in parse_owner_tg_messages(getattr(req, "owner_tg_messages", None))
    )
    if already_synced:
        return

    updated_text, updated_kb = build_owner_approval_text_and_keyboard(
        req, decision_status="APPROVED", actor=reviewer_name
    )
    if msg_id:
        await tg.edit_message(chat_id, msg_id, updated_text, updated_kb)
    else:
        await tg.send_message(chat_id, updated_text, thread_id, updated_kb)


async def _handle_req_reject(
    cb: dict, db: AsyncSession, chat_id: int, thread_id: int | None, data: str
) -> None:
    """Admin menolak pengajuan belanja via tombol inline."""
    from app.services.purchase_request_alert_service import (
        build_owner_approval_text_and_keyboard,
        parse_owner_tg_messages,
    )
    from app.services.purchase_request_service import reject_purchase_request
    from app.utils.auth import get_or_create_user

    if not settings.is_admin_telegram(cb["from"]["id"]):
        await tg.send_message(
            chat_id,
            "⛔ *Akses ditolak.* Hanya admin/owner yang dapat menolak pengajuan belanja.",
            thread_id,
        )
        return

    reviewer_user = await get_or_create_user(db, cb["from"]["id"])
    reviewer_name = cb["from"].get("first_name") or "Admin"

    req_id_str = data.split(":", 1)[1].strip()
    if not req_id_str.isdigit():
        return
    req_id = int(req_id_str)

    req = await reject_purchase_request(
        db, req_id, reviewer_id=reviewer_user.id, reviewer_name=reviewer_name, reason="Ditolak admin"
    )
    if not req:
        return

    msg_id = cb["message"].get("message_id")
    already_synced = any(
        ref["chat_id"] == chat_id and ref["message_id"] == msg_id
        for ref in parse_owner_tg_messages(getattr(req, "owner_tg_messages", None))
    )
    if already_synced:
        return

    updated_text, updated_kb = build_owner_approval_text_and_keyboard(
        req,
        decision_status="REJECTED",
        actor=reviewer_name,
        reason=req.reject_reason or "Ditolak admin",
    )
    if msg_id:
        await tg.edit_message(chat_id, msg_id, updated_text, updated_kb)
    else:
        await tg.send_message(chat_id, updated_text, thread_id, updated_kb)


async def _handle_req_order(
    cb: dict, db: AsyncSession, chat_id: int, thread_id: int | None, data: str
) -> None:
    """Purchasing/Admin menandai item siap pesan dalam Request sebagai sudah DIPESAN via tombol Telegram."""
    from app.services.purchase_request_service import (
        get_purchase_request_by_id,
        mark_items_as_ordered,
    )
    from app.utils.auth import is_user_authenticated

    sender_id = (cb.get("from") or {}).get("id")
    sender_name = ((cb.get("from") or {}).get("first_name") or "Purchasing").strip()
    in_topic = settings.is_request_belanja_thread(chat_id, thread_id)
    if not (
        in_topic
        or settings.is_admin_telegram(sender_id)
        or (sender_id is not None and await is_user_authenticated(db, sender_id))
    ):
        await tg.send_message(chat_id, "⛔ *Akses ditolak.*", thread_id)
        return

    req_id_str = data.split(":", 1)[1].strip()
    if not req_id_str.isdigit():
        return
    req = await get_purchase_request_by_id(db, int(req_id_str))
    if not req:
        return

    pending_ids = [
        it.id
        for it in (req.items or [])
        if it.order_status == "PENDING"
        and (getattr(it, "receiving_status", None) or "PENDING") == "PENDING"
    ]
    if not pending_ids:
        from app.services.purchase_request_alert_service import sync_purchase_request_topic_message
        await sync_purchase_request_topic_message(
            req, event_note="Seluruh item aktif sudah berstatus dipesan", actor=sender_name, db=db
        )
        return

    # Pastikan topic_tg_* tercatat jika aksi dilakukan langsung pada pesan topik ini
    msg_id = (cb.get("message") or {}).get("message_id")
    if msg_id and not req.topic_tg_message_id and in_topic:
        req.topic_tg_chat_id = chat_id
        req.topic_tg_thread_id = thread_id
        req.topic_tg_message_id = int(msg_id)
        await db.commit()

    await mark_items_as_ordered(db, pending_ids, actor=f"{sender_name} (Telegram)")


async def _handle_req_refresh(
    cb: dict, db: AsyncSession, chat_id: int, thread_id: int | None, data: str
) -> None:
    """Segarkan pesan Topic Request Belanja dengan kondisi terbaru dari database."""
    from app.services.purchase_request_alert_service import (
        build_topic_request_text_and_keyboard,
        sync_purchase_request_topic_message,
    )
    from app.services.purchase_request_service import (
        _persist_tg_tracking,
        get_purchase_request_by_id,
    )

    sender_name = ((cb.get("from") or {}).get("first_name") or "Tim").strip()
    req_id_str = data.split(":", 1)[1].strip()
    if not req_id_str.isdigit():
        return
    req = await get_purchase_request_by_id(db, int(req_id_str))
    if not req:
        return

    msg_id = (cb.get("message") or {}).get("message_id")
    if req.topic_tg_message_id:
        await sync_purchase_request_topic_message(
            req, event_note="Status disinkronkan manual", actor=sender_name, db=db
        )
        await _persist_tg_tracking(db, req)
    elif msg_id:
        req.topic_tg_chat_id = chat_id
        req.topic_tg_thread_id = thread_id
        req.topic_tg_message_id = int(msg_id)
        await db.commit()
        text, kb = build_topic_request_text_and_keyboard(
            req, event_note="Status disinkronkan manual", actor=sender_name
        )
        await tg.edit_message(chat_id, int(msg_id), text, kb)


async def _handle_req_fulfill(
    cb: dict, db: AsyncSession, chat_id: int, thread_id: int | None, data: str
) -> None:
    """Tandai request belanja selesai (FULFILLED) melalui tombol Topic Telegram."""
    from app.services.purchase_request_service import fulfill_purchase_request
    from app.utils.auth import is_user_authenticated

    sender_id = (cb.get("from") or {}).get("id")
    sender_name = ((cb.get("from") or {}).get("first_name") or "Purchasing").strip()
    in_topic = settings.is_request_belanja_thread(chat_id, thread_id)
    if not (
        in_topic
        or settings.is_admin_telegram(sender_id)
        or (sender_id is not None and await is_user_authenticated(db, sender_id))
    ):
        await tg.send_message(chat_id, "⛔ *Akses ditolak.*", thread_id)
        return

    req_id_str = data.split(":", 1)[1].strip()
    if not req_id_str.isdigit():
        return
    try:
        await fulfill_purchase_request(
            db, int(req_id_str), actor=f"{sender_name} (Telegram)"
        )
    except ValueError as exc:
        await tg.send_message(chat_id, f"⚠️ *{exc}*", thread_id)


async def _handle_req_view(
    cb: dict, db: AsyncSession, chat_id: int, thread_id: int | None, data: str
) -> None:
    """Tampilkan daftar request belanja (approved / pending)."""
    from app.services.purchase_request_service import get_purchase_requests
    view_type = data.split(":", 1)[1].strip().upper() if ":" in data else "ALL"

    items, _ = await get_purchase_requests(db, status=view_type if view_type != "ALL" else None, limit=15)
    if not items:
        msg = f"📋 Tidak ada pengajuan belanja dengan status *{view_type}*."
    else:
        title = "🛒 *Daftar Siap Dibelanjakan:*" if view_type == "APPROVED" else "⏳ *Daftar Menunggu Approval:*"
        lines = [title]
        for it in items:
            urg_icon = "🔴 [URGENT] " if it.urgency == "URGENT" else "▫️ "
            lines.append(f"{urg_icon}*{it.item_name}* ({float(it.qty):g} {it.unit}) - _{it.requester_name}_")
        msg = "\n".join(lines)

    await tg.send_message(chat_id, msg, thread_id)


def _parse_prod_cb_parts(data: str, expected_min: int = 3) -> list[str] | None:
    parts = data.split(":", expected_min - 1)
    if len(parts) < expected_min:
        return None
    if not parts[1].isdigit():
        return None
    return parts


async def _handle_prod_confirm(
    cb: dict, db: AsyncSession, chat_id: int, thread_id: int | None, data: str
) -> None:
    """Simpan draft produksi secara idempoten dari tombol konfirmasi Telegram."""
    from app.agent.memory import get_user_context, update_user_context

    parts = _parse_prod_cb_parts(data, 3)
    msg_id = (cb.get("message") or {}).get("message_id")
    if not parts:
        return

    owner_uid = int(parts[1])
    draft_id = parts[2].strip()
    ctx = await get_user_context(db, owner_uid)
    pending = ctx.get("pending_action")

    if (
        not isinstance(pending, dict)
        or pending.get("type") != "production_draft"
        or pending.get("draft_id") != draft_id
    ):
        if msg_id:
            await tg.edit_message(
                chat_id,
                msg_id,
                "Draft catatan produksi ini sudah diproses atau kedaluwarsa.",
                None,
                parse_mode=None,
            )
        return

    val = pending.get("validation") or {}
    if val.get("needs_size_indices"):
        await tg.send_message(
            chat_id,
            "Masih ada item Custom yang belum dipilih ukurannya.",
            thread_id,
            parse_mode=None,
        )
        return

    # Hapus pending_action terlebih dahulu agar klik ganda tidak memproses ulang draft yang sama
    await update_user_context(db, owner_uid, {"pending_action": None})

    actor_tg_id = (cb.get("from") or {}).get("id")
    res = await tools.tool_commit_production_draft(
        db,
        draft=pending,
        actor=f"telegram:{actor_tg_id or owner_uid}",
    )
    await db.commit()

    batch = (res.get("data") or {}).get("batch") or {}
    deficits = (res.get("data") or {}).get("deficit_items") or []
    lines = [
        f"Catatan Produksi Tersimpan (Batch #{batch.get('id')}, {batch.get('production_date')})",
        res.get("summary") or "",
    ]
    if deficits:
        lines.append("")
        lines.append("Peringatan Defisit Base Cake:")
        for d in deficits[:4]:
            lines.append(f"- {d['base_menu_name']}: sisa {d['projected_balance']:g}")

    keyboard = {
        "inline_keyboard": [
            [{"text": "Lihat di Web", "url": f"{settings.public_dashboard_url}/produksi"}]
        ]
    }
    if msg_id:
        await tg.edit_message(chat_id, msg_id, "\n".join(lines), keyboard, parse_mode=None)
    else:
        await tg.send_message(chat_id, "\n".join(lines), thread_id, keyboard, parse_mode=None)


async def _handle_prod_cancel(
    cb: dict, db: AsyncSession, chat_id: int, thread_id: int | None, data: str
) -> None:
    """Batalkan draft produksi yang belum disimpan."""
    from app.agent.memory import get_user_context, update_user_context

    parts = _parse_prod_cb_parts(data, 3)
    msg_id = (cb.get("message") or {}).get("message_id")
    if not parts:
        return

    owner_uid = int(parts[1])
    draft_id = parts[2].strip()
    ctx = await get_user_context(db, owner_uid)
    pending = ctx.get("pending_action")

    if (
        isinstance(pending, dict)
        and pending.get("type") == "production_draft"
        and pending.get("draft_id") == draft_id
    ):
        await update_user_context(db, owner_uid, {"pending_action": None})

    if msg_id:
        await tg.edit_message(
            chat_id,
            msg_id,
            "Draft catatan produksi dibatalkan.",
            None,
            parse_mode=None,
        )


async def _handle_prod_set_size(
    cb: dict, db: AsyncSession, chat_id: int, thread_id: int | None, data: str
) -> None:
    """Lengkapi ukuran loyang item Custom langsung dari inline button lalu tampilkan ulang preview."""
    from app.agent.hermes import build_production_draft_preview
    from app.agent.memory import get_user_context, update_user_context
    from app.services.production_ai_service import match_and_validate_production_items

    parts = data.split(":", 4)
    if len(parts) < 5 or not parts[1].isdigit() or not parts[3].isdigit():
        return

    owner_uid = int(parts[1])
    draft_id = parts[2].strip()
    item_idx = int(parts[3])
    chosen_size = parts[4].strip()
    msg_id = (cb.get("message") or {}).get("message_id")

    ctx = await get_user_context(db, owner_uid)
    pending = ctx.get("pending_action")
    if (
        not isinstance(pending, dict)
        or pending.get("type") != "production_draft"
        or pending.get("draft_id") != draft_id
    ):
        if msg_id:
            await tg.edit_message(
                chat_id, msg_id, "Draft catatan produksi sudah kedaluwarsa.", None, parse_mode=None
            )
        return

    items = list(pending.get("items") or [])
    if 0 <= item_idx < len(items):
        items[item_idx] = {**items[item_idx], "size_label": chosen_size}

    revalidated = await match_and_validate_production_items(db, items)
    val_data = revalidated.get("data") or {}
    updated_draft = {
        **pending,
        "items": val_data.get("items") or items,
        "validation": val_data,
    }
    await update_user_context(db, owner_uid, {"pending_action": updated_draft})

    preview_text, keyboard = build_production_draft_preview(updated_draft, owner_uid)
    if msg_id:
        await tg.edit_message(chat_id, msg_id, preview_text, keyboard, parse_mode=None)
    else:
        await tg.send_message(chat_id, preview_text, thread_id, keyboard, parse_mode=None)


async def _handle_prod_clone_yesterday(
    cb: dict, db: AsyncSession, chat_id: int, thread_id: int | None
) -> None:
    """Buat draft produksi dari pola hari terakhir untuk dikonfirmasi user."""
    import secrets
    from datetime import date
    from app.agent.hermes import build_production_draft_preview
    from app.agent.memory import update_user_context
    from app.services.production_ai_service import match_and_validate_production_items
    from app.utils.auth import get_or_create_user

    user_tg_id = (cb.get("from") or {}).get("id")
    sender_name = ((cb.get("from") or {}).get("first_name") or "").strip()
    user = await get_or_create_user(db, user_tg_id, sender_name)

    res = await tools.tool_get_production_yesterday_pattern(db)
    entries = (res.get("data") or {}).get("entries") or []
    if not entries:
        await tg.send_message(
            chat_id,
            "Belum ada pola produksi dari hari sebelumnya untuk disalin.",
            thread_id,
            parse_mode=None,
        )
        return

    validated = await match_and_validate_production_items(db, entries)
    val_data = validated.get("data") or {}
    draft = {
        "type": "production_draft",
        "draft_id": secrets.token_hex(4),
        "production_date": date.today().isoformat(),
        "source_channel": "telegram_text",
        "performed_by": sender_name or None,
        "msg_link": "Telegram Reminder Clone",
        "raw_input_text": f"Salin pola {(res.get('data') or {}).get('source_date')}",
        "notes": f"Disalin dari pola {(res.get('data') or {}).get('source_date')}",
        "items": val_data.get("items") or [],
        "validation": val_data,
    }
    await update_user_context(db, user.id, {"pending_action": draft})
    preview_text, keyboard = build_production_draft_preview(draft, user.id)
    await tg.send_message(chat_id, preview_text, thread_id, keyboard, parse_mode=None)

