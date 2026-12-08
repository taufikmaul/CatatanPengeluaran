"""
app/services/purchase_request_alert_service.py — Layanan Notifikasi Telegram untuk Alur Request Belanja

Alur komunikasi Telegram:
1. Request Belanja disubmit (PENDING) -> kirim list daftar belanja ke Telegram Owner
   dengan tombol approval (`✅ Setujui` / `❌ Tolak`) & tombol `🔍 Detail Web`.
2. Setelah di-approve -> update pesan Owner dan kirim 1 pesan ringkasan ke
   Topic Khusus Request Belanja sesuai ID yang dikonfigurasi, dengan tombol `🔍 Detail Web`
   dan action (`🛍️ Tandai Dipesan`, `🔄 Refresh`).
3. Setiap perubahan berikutnya (penetapan supplier, koreksi item, barang susulan, pembatalan item,
   status dipesan -> muncul keterangan `Dipesan` + tombol `📦 Cek Barang`, serta hasil cek gudang)
   memperbarui pesan Topic tersebut secara in-place (`edit_message`).
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from decimal import Decimal
import json
import logging
import re
from typing import Any
from urllib.parse import urlparse

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.bot import telegram_client as tg
from app.config import settings
from app.models.expense import Expense
from app.models.purchase_request import PurchaseRequest, PurchaseRequestItem
from app.utils.formatters import escape_markdown, fmt_rupiah

logger = logging.getLogger(__name__)
WIB_TZ = timezone(timedelta(hours=7))

# Fallback cache in-memory untuk chat ID supergroup terakhir yang aktif di webhook/DB
_last_seen_supergroup_chat_id: int | None = None
_TME_SUPERGROUP_RE = re.compile(r"t\.me/c/(\d+)(?:/(\d+))?(?:/(\d+))?", re.IGNORECASE)


def _now_wib_label() -> str:
    return datetime.now(WIB_TZ).strftime("%d/%m %H:%M WIB")


def _fmt_qty(val: Decimal | float | int | None) -> str:
    if val is None:
        return "0"
    try:
        return f"{float(val):g}"
    except (TypeError, ValueError):
        return str(val)


def _extract_message_id(resp: dict | None) -> int | None:
    if not isinstance(resp, dict):
        return None
    result = resp.get("result")
    if isinstance(result, dict):
        msg_id = result.get("message_id")
        if msg_id is not None:
            try:
                return int(msg_id)
            except (TypeError, ValueError):
                return None
    return None


def parse_owner_tg_messages(raw: str | None) -> list[dict[str, int]]:
    """Parse JSON list referensi pesan Telegram Owner: [{'chat_id': int, 'message_id': int}]."""
    if not raw:
        return []
    try:
        data = json.loads(raw)
        if not isinstance(data, list):
            return []
        cleaned: list[dict[str, int]] = []
        for entry in data:
            if not isinstance(entry, dict):
                continue
            cid = entry.get("chat_id")
            mid = entry.get("message_id")
            if cid is not None and mid is not None:
                cleaned.append({"chat_id": int(cid), "message_id": int(mid)})
        return cleaned
    except Exception:
        return []


def dump_owner_tg_messages(refs: list[dict[str, int]]) -> str | None:
    """Serialize list referensi pesan Owner menjadi JSON."""
    if not refs:
        return None
    seen: set[tuple[int, int]] = set()
    unique_refs: list[dict[str, int]] = []
    for r in refs:
        key = (int(r["chat_id"]), int(r["message_id"]))
        if key not in seen:
            seen.add(key)
            unique_refs.append({"chat_id": key[0], "message_id": key[1]})
    return json.dumps(unique_refs)


def remember_supergroup_chat_id(chat_id: int | str | None) -> int | None:
    """Catat sementara ID supergroup Telegram (< 0) aktif sebagai fallback auto-discovery."""
    global _last_seen_supergroup_chat_id
    cid = _parse_chat_id_value(chat_id)
    if cid is not None and cid < 0:
        _last_seen_supergroup_chat_id = cid
    return cid


def _parse_chat_id_value(raw: Any) -> int | None:
    if raw is None:
        return None
    clean = str(raw).strip()
    if not clean:
        return None
    m = _TME_SUPERGROUP_RE.search(clean)
    if m:
        return int(f"-100{m.group(1)}")
    if clean.lstrip("-").isdigit():
        return int(clean)
    return None


def _extract_chat_candidates(raw: Any) -> list[int]:
    if not raw:
        return []
    out: list[int] = []
    for part in str(raw).split(","):
        cid = _parse_chat_id_value(part)
        if cid is not None and cid not in out:
            out.append(cid)
    return out


def _clean_thread_id(val: Any) -> int | None:
    if val in (None, ""):
        return None
    try:
        tid = int(str(val).strip())
        return tid if tid > 0 else None
    except (ValueError, TypeError):
        return None


def _pick_preferred_chat(candidates: list[int], *, prefer_group: bool = True) -> int | None:
    if not candidates:
        return None
    if prefer_group:
        for cid in candidates:
            if cid < 0:
                return cid
    return candidates[0]


def build_topic_telegram_link(
    chat_id: int | str | None,
    thread_id: int | str | None = None,
    message_id: int | str | None = None,
) -> str | None:
    """Bangun link deep-link Telegram (`https://t.me/c/<id>/<topic>/<msg>` atau `tg://user?id=`)."""
    cid = _parse_chat_id_value(chat_id)
    if cid is None:
        return None

    tid = _clean_thread_id(thread_id)
    mid = _clean_thread_id(message_id)

    if cid < 0:
        clean_id = str(cid)
        if clean_id.startswith("-100"):
            clean_id = clean_id[4:]
        elif clean_id.startswith("-"):
            clean_id = clean_id[1:]
        if not clean_id:
            return None
        if tid and mid:
            return f"https://t.me/c/{clean_id}/{tid}/{mid}"
        if tid:
            return f"https://t.me/c/{clean_id}/{tid}"
        if mid:
            return f"https://t.me/c/{clean_id}/{mid}"
        return None

    return f"tg://user?id={cid}"


def get_target_chat_and_thread() -> tuple[int | None, int | None]:
    """
    Ambil target chat ID dan thread ID untuk Topic Khusus Request Belanja.
    Prioritas Chat ID:
    1. REQUEST_BELANJA_CHAT_ID (diutamakan ID grup < 0)
    2. ID supergroup (< 0) dari REPORT_CHAT_ID, DASHBOARD_PIN_CHAT_ID, atau PRODUKSI_CHAT_ID
    3. Supergroup aktif terakhir di memori (_last_seen_supergroup_chat_id)
    4. Fallback ID personal REPORT_CHAT_ID / DASHBOARD_PIN_CHAT_ID bila tidak ada grup
    """
    explicit_candidates = _extract_chat_candidates(settings.request_belanja_chat_id)
    req_thread = _clean_thread_id(settings.request_belanja_thread_id)
    if explicit_candidates:
        return _pick_preferred_chat(explicit_candidates, prefer_group=True), req_thread

    # Jika Chat ID Grup Request Belanja dikosongkan ("sama dengan Grup Toko"),
    # utamakan chat ID berbentuk supergroup/group (< 0) agar thread_id tidak jatuh ke DM pribadi.
    report_candidates = _extract_chat_candidates(settings.report_chat_id)
    for cid in report_candidates:
        if cid < 0:
            tid = req_thread if req_thread is not None else _clean_thread_id(settings.report_thread_id)
            return cid, tid

    for attr_name in ("dashboard_pin_chat_id", "produksi_chat_id"):
        group_candidates = _extract_chat_candidates(getattr(settings, attr_name, None))
        for cid in group_candidates:
            if cid < 0:
                return cid, req_thread

    if _last_seen_supergroup_chat_id is not None and _last_seen_supergroup_chat_id < 0:
        return _last_seen_supergroup_chat_id, req_thread

    # Fallback terakhir ke chat ID personal bila belum ada ID grup sama sekali
    if report_candidates:
        tid = req_thread if req_thread is not None else _clean_thread_id(settings.report_thread_id)
        return report_candidates[0], tid

    pin_candidates = _extract_chat_candidates(settings.dashboard_pin_chat_id)
    if pin_candidates:
        return pin_candidates[0], req_thread

    return None, None


async def resolve_target_chat_and_thread(
    db: AsyncSession | None = None,
) -> tuple[int | None, int | None]:
    """
    Versi async `get_target_chat_and_thread`: jika Chat ID Grup Request Belanja kosong dan
    setting lain hanya berisi DM pribadi (> 0), cari ID supergroup (< 0) dari riwayat DB.
    """
    chat_id, thread_id = get_target_chat_and_thread()
    explicit_candidates = _extract_chat_candidates(settings.request_belanja_chat_id)
    if explicit_candidates or (chat_id is not None and chat_id < 0):
        return chat_id, thread_id

    if db is not None:
        req_thread = _clean_thread_id(settings.request_belanja_thread_id)
        try:
            stmt_pr = (
                select(PurchaseRequest.topic_tg_chat_id)
                .where(PurchaseRequest.topic_tg_chat_id < 0)
                .order_by(PurchaseRequest.id.desc())
                .limit(1)
            )
            res_pr = await db.execute(stmt_pr)
            found_pr_chat = res_pr.scalar_one_or_none()
            if found_pr_chat is not None and int(found_pr_chat) < 0:
                remember_supergroup_chat_id(int(found_pr_chat))
                return int(found_pr_chat), req_thread

            stmt_exp = (
                select(Expense.msg_link)
                .where(Expense.msg_link.ilike("%t.me/c/%"))
                .order_by(Expense.id.desc())
                .limit(10)
            )
            res_exp = await db.execute(stmt_exp)
            for link in res_exp.scalars().all():
                parsed_cid = _parse_chat_id_value(link)
                if parsed_cid is not None and parsed_cid < 0:
                    remember_supergroup_chat_id(parsed_cid)
                    return parsed_cid, req_thread
        except Exception as exc:
            logger.debug("Auto-discovery grup request belanja dari DB dilewati: %s", exc)

    return chat_id, thread_id


def get_owner_approval_targets() -> list[tuple[int, int | None]]:
    """
    Ambil daftar chat ID Telegram Owner untuk notifikasi approval.
    Prioritas:
    1. ADMIN_TELEGRAM_IDS
    2. DASHBOARD_PIN_CHAT_ID (beserta DASHBOARD_PIN_THREAD_ID bila grup)
    3. Fallback ke get_target_chat_and_thread()
    """
    targets: list[tuple[int, int | None]] = []
    seen_chats: set[int] = set()

    if settings.admin_telegram_ids:
        for cid in _extract_chat_candidates(settings.admin_telegram_ids):
            if cid not in seen_chats:
                seen_chats.add(cid)
                targets.append((cid, None))

    if not targets and settings.dashboard_pin_chat_id:
        for cid in _extract_chat_candidates(settings.dashboard_pin_chat_id):
            tid = (_clean_thread_id(settings.dashboard_pin_thread_id)) if cid < 0 else None
            if cid not in seen_chats:
                seen_chats.add(cid)
                targets.append((cid, tid))

    if not targets:
        topic_chat, topic_thread = get_target_chat_and_thread()
        if topic_chat:
            targets.append((topic_chat, topic_thread))

    return targets


async def resolve_owner_approval_targets(
    db: AsyncSession | None = None,
) -> list[tuple[int, int | None]]:
    """Ambil target Owner approval dengan dukungan auto-discovery supergroup dari DB bila fallback."""
    targets = get_owner_approval_targets()
    if targets:
        return targets
    topic_chat, topic_thread = await resolve_target_chat_and_thread(db)
    if topic_chat:
        return [(topic_chat, topic_thread)]
    return []


def build_purchase_request_web_url(stage: str, request_id: int) -> str:
    """Bangun deep link ke halaman web spesifik untuk Request Belanja / Gudang."""
    base = (settings.public_dashboard_url or "").strip().rstrip("/")
    if not base:
        return ""
    parsed = urlparse(base)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        return ""
    # Telegram Bot API menolak URL button mengarah ke localhost/loopback
    if (parsed.hostname or "").lower() in ("localhost", "127.0.0.1", "0.0.0.0"):
        return ""
    clean_stage = stage.strip().lstrip("/")
    return f"{base}/{clean_stage}?request_id={request_id}"


def _build_request_items_preview(req: PurchaseRequest, max_items: int = 25) -> str:
    items = list(req.items or [])
    if not items and req.item_name:
        est = f" (~{fmt_rupiah(float(req.estimated_price) * float(req.qty or 1))})" if req.estimated_price else ""
        safe_name = escape_markdown(req.item_name)
        safe_unit = escape_markdown(req.unit or "Pcs")
        return f"1. *{safe_name}* — {_fmt_qty(req.qty)} {safe_unit}{est}"

    if not items:
        return "_Tidak ada detail barang_"

    lines: list[str] = []
    for idx, it in enumerate(items[:max_items], start=1):
        safe_name = escape_markdown(it.item_name)
        safe_unit = escape_markdown(it.unit or "Pcs")
        est = ""
        if it.estimated_price and float(it.estimated_price) > 0:
            est = f" (~{fmt_rupiah(float(it.estimated_price) * float(it.qty or 1))})"
        sup = ""
        if it.supplier_name and it.supplier_name != "-":
            sup = f" • 🏪 {escape_markdown(it.supplier_name)}"
        note = ""
        if it.notes and it.notes != "-":
            note = f" _({escape_markdown(it.notes)})_"
        lines.append(f"{idx}. *{safe_name}* — {_fmt_qty(it.qty)} {safe_unit}{est}{sup}{note}")

    if len(items) > max_items:
        lines.append(f"_...dan {len(items) - max_items} barang lainnya_")
    return "\n".join(lines)


def _format_topic_item_line(idx: int, it: PurchaseRequestItem) -> str:
    safe_name = escape_markdown(it.item_name)
    safe_unit = escape_markdown(it.unit or "Pcs")
    qty_str = _fmt_qty(it.qty)
    sup_str = (
        f" • 🏪 {escape_markdown(it.supplier_name)}"
        if it.supplier_name and it.supplier_name != "-"
        else ""
    )
    susulan_tag = " `[Susulan]`" if (it.notes and "susulan" in it.notes.lower()) else ""

    if it.order_status == "CANCELLED":
        raw_cancel = getattr(it, "cancel_reason", None) or (
            it.notes if it.notes and it.notes != "-" else None
        )
        reason_str = (
            f" ({escape_markdown(raw_cancel)})"
            if raw_cancel
            else ""
        )
        return f"🚫 {idx}. {safe_name} ({qty_str} {safe_unit}) — *Dibatalkan*{reason_str}"

    inv_status = (getattr(it, "invoice_status", None) or "PENDING").upper()
    inv_tag = ""
    if inv_status == "INVOICED" or getattr(it, "expense_id", None) is not None:
        exp_obj = it.__dict__.get("expense")
        if exp_obj is not None:
            inv_no = getattr(exp_obj, "invoice_number", None)
            pay_st = getattr(exp_obj, "pay_status", None)
            inv_bits = []
            if inv_no and inv_no != "-":
                inv_bits.append(f"#{escape_markdown(inv_no)}")
            if pay_st:
                inv_bits.append(escape_markdown(pay_st))
            inv_tag = f" | 🧾 Invoice ({', '.join(inv_bits)})" if inv_bits else " | 🧾 Ada Invoice"
        else:
            inv_tag = " | 🧾 Ada Invoice"
    elif it.order_status == "ORDERED":
        inv_tag = " | 🧾 Menunggu Invoice"

    recv_status = (getattr(it, "receiving_status", None) or "PENDING").upper()
    if recv_status != "PENDING":
        recv_qty = _fmt_qty(it.qty_received if it.qty_received is not None else it.qty)
        if recv_status == "SESUAI":
            badge = "✅"
            check_label = f"Sesuai ({recv_qty} {safe_unit})"
        elif recv_status == "KURANG":
            badge = "⚠️"
            check_label = f"Kurang ({recv_qty}/{qty_str} {safe_unit})"
        elif recv_status == "LEBIH":
            badge = "🔵"
            check_label = f"Lebih ({recv_qty}/{qty_str} {safe_unit})"
        else:
            badge = "❗"
            check_label = f"{escape_markdown(recv_status)} ({recv_qty} {safe_unit})"

        exp_str = f" | Exp: {it.expired_date.strftime('%d/%m/%Y')}" if it.expired_date else ""
        note_str = (
            f" | Catatan: {escape_markdown(it.receiving_notes)}"
            if it.receiving_notes and it.receiving_notes != "-"
            else ""
        )
        by_str = f" | Oleh: {escape_markdown(it.received_by)}" if it.received_by else ""
        inv_qty_val = getattr(it, "invoiced_qty", None)
        three_way_warn = ""
        if inv_qty_val is not None and it.qty_received is not None and abs(float(it.qty_received) - float(inv_qty_val)) > 0.001:
            three_way_warn = f" | ⚠️ Selisih vs Inv ({_fmt_qty(inv_qty_val)})"
        return (
            f"{badge} {idx}. *{safe_name}*{susulan_tag} — {qty_str} {safe_unit}{sup_str}{inv_tag}\n"
            f"   └ 📦 Cek Gudang: *{check_label}*{three_way_warn}{exp_str}{by_str}{note_str}"
        )

    if it.order_status == "ORDERED":
        ord_time = ""
        if it.ordered_at:
            ord_time = f" ({it.ordered_at.strftime('%d/%m %H:%M')})"
        note_part = (
            f" • _{escape_markdown(it.notes)}_"
            if it.notes and it.notes != "-" and "susulan" not in it.notes.lower()
            else ""
        )
        return f"🛍️ {idx}. *{safe_name}*{susulan_tag} — {qty_str} {safe_unit} — *DIPESAN*{ord_time}{sup_str}{inv_tag}{note_part}"

    est_str = ""
    if it.estimated_price and float(it.estimated_price) > 0:
        est_str = f" (~{fmt_rupiah(float(it.estimated_price) * float(it.qty or 1))})"
    return f"⏳ {idx}. *{safe_name}*{susulan_tag} — {qty_str} {safe_unit} — _Siap dipesan_{sup_str}{est_str}"


def build_owner_approval_text_and_keyboard(
    req: PurchaseRequest,
    *,
    decision_status: str | None = None,
    actor: str | None = None,
    reason: str | None = None,
) -> tuple[str, dict]:
    """Bangun pesan approval request belanja untuk Owner Telegram beserta keyboard inline."""
    req_num = escape_markdown(req.request_number or f"REQ-{req.id}")
    title = escape_markdown(req.title or "Request Belanja")
    requester = escape_markdown(req.requester_name or "-")
    urg_badge = "🔴 MENDESAK (URGENT)" if req.urgency == "URGENT" else "🟢 Biasa"
    tgl = req.request_date.strftime("%d/%m/%Y") if req.request_date else "-"
    notes_line = (
        f"\n📝 *Catatan:* {escape_markdown(req.notes)}"
        if req.notes and req.notes != "-"
        else ""
    )

    items = list(req.items or [])
    total_est = sum(
        float(it.estimated_price or 0) * float(it.qty or 1)
        for it in items
        if it.order_status != "CANCELLED"
    )
    if not items and req.estimated_price:
        total_est = float(req.estimated_price) * float(req.qty or 1)
    est_line = f"\n💰 *Total Estimasi:* ~{fmt_rupiah(total_est)}" if total_est > 0 else ""

    items_block = _build_request_items_preview(req)
    item_count = len(items) if items else (1 if req.item_name else 0)

    detail_url = build_purchase_request_web_url("approval", req.id)
    reviewer_label = escape_markdown(actor or req.reviewer_name or "Owner / Manager")

    if decision_status == "APPROVED":
        header = "✅ *REQUEST BELANJA DISETUJUI*"
        footer = (
            f"\n👑 *Disetujui oleh:* {reviewer_label} ({_now_wib_label()})\n"
            f"📌 _Daftar belanja telah diteruskan ke Topic Request Belanja._"
        )
        rows = [[{"text": "🔍 Detail Web", "url": detail_url}]] if detail_url else []
    elif decision_status == "REJECTED":
        reason_label = escape_markdown(reason or req.reject_reason or "Ditolak oleh admin")
        header = "❌ *REQUEST BELANJA DITOLAK*"
        footer = (
            f"\n👑 *Ditolak oleh:* {reviewer_label} ({_now_wib_label()})\n"
            f"💬 *Alasan:* {reason_label}"
        )
        rows = [[{"text": "🔍 Detail Web", "url": detail_url}]] if detail_url else []
    else:
        header = "🛒 *PENGAJUAN REQUEST BELANJA — BUTUH APPROVAL OWNER*"
        footer = "\n⏳ _Silakan setujui, tolak, atau buka detail di web dashboard._"
        rows = [
            [
                {"text": "✅ Setujui", "callback_data": f"req_app:{req.id}"},
                {"text": "❌ Tolak", "callback_data": f"req_rej:{req.id}"},
            ]
        ]
        if detail_url:
            rows.append([{"text": "🔍 Detail Web", "url": detail_url}])

    text = (
        f"{header}\n"
        f"🔖 *No:* `{req_num}` • *Judul:* {title}\n"
        f"👤 *Pemohon:* {requester} • 📅 *Tgl:* {tgl} • ⚡ {urg_badge}"
        f"{notes_line}{est_line}\n\n"
        f"📋 *Daftar Belanja ({item_count} item):*\n{items_block}"
        f"{footer}"
    )
    if len(text) > 3950:
        text = text[:3940] + "\n_... (lihat detail lengkap di web)_"

    return text, {"inline_keyboard": rows}


def build_topic_request_text_and_keyboard(
    req: PurchaseRequest,
    *,
    event_note: str | None = None,
    actor: str | None = None,
) -> tuple[str, dict]:
    """Bangun pesan live-tracked untuk Topic Khusus Request Belanja beserta tombol aksi & web link."""
    req_num = escape_markdown(req.request_number or f"REQ-{req.id}")
    title = escape_markdown(req.title or "Request Belanja")
    requester = escape_markdown(req.requester_name or "-")
    tgl = req.request_date.strftime("%d/%m/%Y") if req.request_date else "-"
    urg_badge = "🔴 URGENT" if req.urgency == "URGENT" else "🟢 Biasa"
    notes_line = (
        f"\n📝 *Catatan:* {escape_markdown(req.notes)}"
        if req.notes and req.notes != "-"
        else ""
    )
    approver_line = (
        f" • 👑 *ACC:* {escape_markdown(req.reviewer_name)}"
        if req.reviewer_name
        else ""
    )

    items = list(req.items or [])
    cancelled_cnt = sum(1 for it in items if it.order_status == "CANCELLED")
    received_cnt = sum(
        1
        for it in items
        if it.order_status != "CANCELLED"
        and (getattr(it, "receiving_status", None) or "PENDING").upper() != "PENDING"
    )
    ordered_cnt = sum(
        1
        for it in items
        if it.order_status == "ORDERED"
        and (getattr(it, "receiving_status", None) or "PENDING").upper() == "PENDING"
    )
    pending_cnt = sum(
        1
        for it in items
        if it.order_status == "PENDING"
        and (getattr(it, "receiving_status", None) or "PENDING").upper() == "PENDING"
    )
    active_cnt = len(items) - cancelled_cnt

    status_map = {
        "PENDING": ("⏳", "MENUNGGU APPROVAL"),
        "APPROVED": ("🟢", "SIAP DIPESAN (Disetujui)"),
        "PARTIAL_ORDERED": ("🛍️", "DIPESAN SEBAGIAN"),
        "ORDERED": ("📦", "SUDAH DIPESAN (Menunggu Cek Gudang)"),
        "RECEIVED": ("📬", "SUDAH DITERIMA & DICEK GUDANG"),
        "FULFILLED": ("✅", "SELESAI / TERPENUHI"),
        "REJECTED": ("❌", "DITOLAK"),
        "CANCELLED": ("🚫", "DIBATALKAN"),
    }
    st_icon, st_label = status_map.get(req.status or "APPROVED", ("📌", str(req.status)))

    item_lines: list[str] = []
    if items:
        for idx, it in enumerate(items[:25], start=1):
            item_lines.append(_format_topic_item_line(idx, it))
        if len(items) > 25:
            item_lines.append(f"_...dan {len(items) - 25} item lainnya (lihat Web)_")
    elif req.item_name:
        item_lines.append(
            f"⏳ 1. *{escape_markdown(req.item_name)}* — {_fmt_qty(req.qty)} {escape_markdown(req.unit or 'Pcs')}"
        )
    else:
        item_lines.append("_Belum ada item belanja_")

    summary_parts = [
        f"{pending_cnt} Siap Pesan",
        f"{ordered_cnt} Dipesan",
        f"{received_cnt} Dicek Gudang",
    ]
    if cancelled_cnt > 0:
        summary_parts.append(f"{cancelled_cnt} Batal")
    summary_line = f"📊 *Progres:* {' • '.join(summary_parts)}"

    update_line = ""
    if event_note:
        actor_part = f" oleh {escape_markdown(actor)}" if actor else ""
        update_line = f"\n🔄 *Update ({_now_wib_label()}):* {escape_markdown(event_note)}{actor_part}"
    else:
        update_line = f"\n🔄 *Disinkronkan:* {_now_wib_label()}"

    text = (
        f"{st_icon} *REQUEST BELANJA — {req_num}*\n"
        f"📌 *{title}* | Status: *{st_label}*\n"
        f"👤 *Pemohon:* {requester} • 📅 *Tgl:* {tgl} • ⚡ {urg_badge}{approver_line}"
        f"{notes_line}\n\n"
        f"📋 *Daftar Barang ({active_cnt} aktif):*\n"
        + "\n".join(item_lines)
        + f"\n\n{summary_line}"
        + update_line
    )
    if len(text) > 3950:
        text = text[:3940] + "\n_... (buka Detail Web untuk daftar lengkap)_"

    # Build contextual inline keyboard
    detail_url = build_purchase_request_web_url("purchasing", req.id)
    gudang_url = build_purchase_request_web_url("gudang", req.id)
    rows: list[list[dict[str, str]]] = []

    row1: list[dict[str, str]] = []
    if detail_url:
        row1.append({"text": "🔍 Detail Web", "url": detail_url})
    if req.status not in ("REJECTED", "CANCELLED", "FULFILLED") and pending_cnt > 0:
        row1.append({"text": "🛍️ Tandai Dipesan", "callback_data": f"req_ord:{req.id}"})
    if row1:
        rows.append(row1)

    active_items = [it for it in items if it.order_status != "CANCELLED"]
    all_invoiced = bool(active_items) and all(
        getattr(it, "expense_id", None) is not None and (getattr(it, "invoice_status", None) or "").upper() == "INVOICED"
        for it in active_items
    )
    row2: list[dict[str, str]] = []
    if (ordered_cnt > 0 or received_cnt > 0) and gudang_url and req.status not in ("REJECTED", "CANCELLED"):
        cek_label = "📦 Cek Barang (Web)" if ordered_cnt > 0 else "📦 Hasil Cek Barang (Web)"
        row2.append({"text": cek_label, "url": gudang_url})
    if req.status not in ("REJECTED", "CANCELLED", "FULFILLED") and pending_cnt == 0 and ordered_cnt == 0 and received_cnt > 0 and all_invoiced:
        row2.append({"text": "🏁 Tandai Selesai", "callback_data": f"req_ful:{req.id}"})
    if row2:
        rows.append(row2)

    if req.status not in ("REJECTED", "CANCELLED", "FULFILLED"):
        rows.append([{"text": "🔄 Refresh Status", "callback_data": f"req_ref:{req.id}"}])

    return text, {"inline_keyboard": rows}


async def _send_topic_alert(
    text: str,
    reply_markup: dict | None = None,
    *,
    db: AsyncSession | None = None,
) -> tuple[int | None, int | None, int | None]:
    """Helper internal untuk mengirim pesan ke Topic Request Belanja tanpa pernah melempar exception."""
    chat_id, thread_id = await resolve_target_chat_and_thread(db)
    if not chat_id:
        logger.warning(
            "Target Chat ID Topic Request Belanja belum terkonfigurasi. Pesan tidak dikirim."
        )
        return None, None, None
    try:
        resp = await tg.send_message(
            chat_id=chat_id,
            text=text,
            thread_id=thread_id,
            reply_markup=reply_markup,
        )
        return chat_id, thread_id, _extract_message_id(resp)
    except Exception as exc:
        logger.warning("Gagal mengirim alert Request Belanja ke Telegram (%s): %s", chat_id, exc)
        return chat_id, thread_id, None


async def _edit_or_send_topic_message(
    req: PurchaseRequest,
    *,
    event_note: str | None = None,
    actor: str | None = None,
    db: AsyncSession | None = None,
) -> tuple[int, int | None, int] | None:
    """
    Edit pesan Topic Khusus Request Belanja jika message_id sudah tersimpan,
    atau kirim pesan baru ke Topic jika belum ada. Mengembalikan (chat_id, thread_id, msg_id)
    hanya jika baru terbuat/berubah.
    """
    text, keyboard = build_topic_request_text_and_keyboard(
        req, event_note=event_note, actor=actor
    )
    resolved_chat_id, resolved_thread_id = await resolve_target_chat_and_thread(db)

    if req.topic_tg_chat_id and req.topic_tg_message_id:
        existing_cid = int(req.topic_tg_chat_id)
        # Jika riwayat lama sempat mengirim ke DM (>0), tapi grup target (<0) kini tersedia,
        # kirim pesan baru ke grup topik alih-alih mengedit DM lama.
        should_migrate_to_group = (
            existing_cid > 0
            and resolved_chat_id is not None
            and resolved_chat_id < 0
        )
        if not should_migrate_to_group:
            try:
                resp = await tg.edit_message(
                    chat_id=existing_cid,
                    message_id=int(req.topic_tg_message_id),
                    text=text,
                    reply_markup=keyboard,
                )
                if isinstance(resp, dict) and resp.get("ok") is False:
                    desc = str(resp.get("description", "")).lower()
                    if "message is not modified" in desc:
                        return None
                    logger.warning(
                        "Edit pesan Topic #REQ-%s (%s/%s) ditolak Telegram (%s); mencoba kirim pesan baru.",
                        req.id,
                        existing_cid,
                        req.topic_tg_message_id,
                        resp.get("description"),
                    )
                elif resp is None:
                    logger.warning(
                        "Edit pesan Topic #REQ-%s (%s/%s) gagal (no response); mencoba kirim pesan baru.",
                        req.id,
                        existing_cid,
                        req.topic_tg_message_id,
                    )
                else:
                    return None
            except Exception as exc:
                logger.warning(
                    "Gagal update pesan Topic #REQ-%s (%s/%s): %s",
                    req.id,
                    req.topic_tg_chat_id,
                    req.topic_tg_message_id,
                    exc,
                )
                return None

    chat_id, thread_id = resolved_chat_id, resolved_thread_id
    if not chat_id:
        logger.warning(
            "Gagal mengirim pesan Topic #REQ-%s: Chat ID grup Telegram belum terkonfigurasi.",
            req.id,
        )
        return None
    try:
        resp = await tg.send_message(
            chat_id=chat_id,
            text=text,
            thread_id=thread_id,
            reply_markup=keyboard,
        )
        msg_id = _extract_message_id(resp)
        if msg_id:
            req.topic_tg_chat_id = chat_id
            req.topic_tg_thread_id = thread_id
            req.topic_tg_message_id = msg_id
            return chat_id, thread_id, msg_id
        logger.warning(
            "Telegram menolak kirim pesan Topic #REQ-%s (chat=%s thread=%s): %s",
            req.id,
            chat_id,
            thread_id,
            (resp or {}).get("description") if isinstance(resp, dict) else "No response",
        )
    except Exception as exc:
        logger.warning("Gagal mengirim pesan Topic #REQ-%s: %s", req.id, exc)
    return None


async def _update_owner_notifications(
    req: PurchaseRequest,
    *,
    decision_status: str | None = None,
    actor: str | None = None,
    reason: str | None = None,
) -> list[dict[str, int]]:
    """Update seluruh pesan Owner approval yang sudah terkirim."""
    refs = parse_owner_tg_messages(getattr(req, "owner_tg_messages", None))
    if not refs:
        return []
    text, keyboard = build_owner_approval_text_and_keyboard(
        req, decision_status=decision_status, actor=actor, reason=reason
    )
    for ref in refs:
        try:
            await tg.edit_message(
                chat_id=ref["chat_id"],
                message_id=ref["message_id"],
                text=text,
                reply_markup=keyboard,
            )
        except Exception as exc:
            logger.warning(
                "Gagal update notifikasi Owner (%s/%s) untuk #REQ-%s: %s",
                ref["chat_id"],
                ref["message_id"],
                req.id,
                exc,
            )
    return refs


async def sync_purchase_request_topic_message(
    req: PurchaseRequest,
    *,
    event_note: str | None = None,
    actor: str | None = None,
    db: AsyncSession | None = None,
) -> tuple[int, int | None, int] | None:
    """Sinkronkan status terbaru request belanja ke pesan Topic Telegram secara in-place."""
    if req.status == "DRAFT":
        return None
    if req.status == "PENDING" and not req.topic_tg_message_id:
        await _update_owner_notifications(req, actor=actor)
        return None
    return await _edit_or_send_topic_message(req, event_note=event_note, actor=actor, db=db)


async def notify_new_purchase_request(
    req: PurchaseRequest,
    *,
    db: AsyncSession | None = None,
) -> list[dict[str, int]]:
    """Notifikasi saat pengajuan belanja baru diajukan -> kirim ke Telegram Owner untuk approval."""
    targets = await resolve_owner_approval_targets(db)
    if not targets:
        return []

    text, keyboard = build_owner_approval_text_and_keyboard(req)
    sent_refs: list[dict[str, int]] = []
    for chat_id, thread_id in targets:
        try:
            resp = await tg.send_message(
                chat_id=chat_id,
                text=text,
                thread_id=thread_id,
                reply_markup=keyboard,
            )
            msg_id = _extract_message_id(resp)
            if msg_id:
                sent_refs.append({"chat_id": chat_id, "message_id": msg_id})
        except Exception as exc:
            logger.warning("Gagal kirim approval request ke Owner (%s): %s", chat_id, exc)

    if sent_refs:
        req.owner_tg_messages = dump_owner_tg_messages(sent_refs)
    return sent_refs


async def notify_purchase_request_updated(
    req: PurchaseRequest,
    actor: str = "Staf / Admin",
    *,
    db: AsyncSession | None = None,
) -> None:
    """Notifikasi saat daftar/detail request belanja diperbarui."""
    if req.status == "PENDING":
        existing = parse_owner_tg_messages(getattr(req, "owner_tg_messages", None))
        if existing:
            await _update_owner_notifications(req, actor=actor)
        else:
            await notify_new_purchase_request(req, db=db)
        return

    if req.status != "DRAFT":
        await sync_purchase_request_topic_message(
            req, event_note="Daftar belanja diperbarui", actor=actor, db=db
        )


async def notify_purchase_request_deleted(
    req_number: str,
    title: str,
    requester_name: str,
    items_summary: str | list[str],
    actor: str = "Admin",
    *,
    owner_tg_messages: str | None = None,
    topic_tg_chat_id: int | None = None,
    topic_tg_message_id: int | None = None,
) -> None:
    """Notifikasi saat pengajuan belanja dibatalkan / dihapus."""
    if isinstance(items_summary, list):
        summary_str = ", ".join(items_summary) if items_summary else "-"
    else:
        summary_str = items_summary or "-"
    cancel_text = (
        f"🗑️ *PENGAJUAN BELANJA DIHAPUS — {escape_markdown(req_number)}*\n"
        f"📌 *Judul:* {escape_markdown(title)}\n"
        f"👤 *Pemohon:* {escape_markdown(requester_name)}\n"
        f"📦 *Daftar Item:* {escape_markdown(summary_str)}\n"
        f"🔧 *Dihapus Oleh:* {escape_markdown(actor)} ({_now_wib_label()})"
    )
    empty_kb = {"inline_keyboard": []}
    for ref in parse_owner_tg_messages(owner_tg_messages):
        try:
            await tg.edit_message(ref["chat_id"], ref["message_id"], cancel_text, empty_kb)
        except Exception:
            pass
    if topic_tg_chat_id and topic_tg_message_id:
        try:
            await tg.edit_message(
                int(topic_tg_chat_id), int(topic_tg_message_id), cancel_text, empty_kb
            )
        except Exception:
            pass
        return
    if not owner_tg_messages:
        await _send_topic_alert(cancel_text)


async def notify_purchase_request_approved(
    req: PurchaseRequest,
    actor: str = "Owner / Manager",
    *,
    db: AsyncSession | None = None,
) -> tuple[int, int | None, int] | None:
    """
    Saat request belanja disetujui:
    1. Edit pesan approval Owner -> tampilkan status Disetujui + Detail Web.
    2. Kirim pesan ringkasan belanja ke Topic Khusus Request Belanja dengan Detail Web & action buttons.
    """
    await _update_owner_notifications(req, decision_status="APPROVED", actor=actor)
    return await _edit_or_send_topic_message(
        req,
        event_note="Disetujui Owner — siap diproses Purchasing",
        actor=actor,
        db=db,
    )


async def notify_purchase_request_rejected(
    req: PurchaseRequest,
    reason: str | None = None,
    actor: str = "Owner / Manager",
    *,
    db: AsyncSession | None = None,
) -> None:
    """Saat request belanja ditolak: edit notif Owner dan Topic jika ada."""
    final_reason = reason or req.reject_reason or "Ditolak oleh admin"
    updated_owner = await _update_owner_notifications(
        req, decision_status="REJECTED", actor=actor, reason=final_reason
    )
    if req.topic_tg_chat_id and req.topic_tg_message_id:
        await _edit_or_send_topic_message(
            req, event_note=f"Ditolak ({final_reason})", actor=actor, db=db
        )
    elif not updated_owner:
        text, kb = build_owner_approval_text_and_keyboard(
            req, decision_status="REJECTED", actor=actor, reason=final_reason
        )
        for chat_id, thread_id in await resolve_owner_approval_targets(db):
            try:
                await tg.send_message(
                    chat_id=chat_id, text=text, thread_id=thread_id, reply_markup=kb
                )
            except Exception as exc:
                logger.warning("Gagal kirim info penolakan ke Owner (%s): %s", chat_id, exc)


async def notify_purchasing_supplier_assigned(
    item: PurchaseRequestItem,
    actor: str = "Purchasing",
    *,
    req: PurchaseRequest | None = None,
    db: AsyncSession | None = None,
) -> tuple[int, int | None, int] | None:
    """Update Topic saat supplier ditetapkan/diubah untuk item."""
    parent_req = req or getattr(item, "request", None)
    sup_name = item.supplier_name or "-"
    note = f"Supplier diset: {item.item_name} -> {sup_name}"
    if parent_req is not None:
        return await sync_purchase_request_topic_message(
            parent_req, event_note=note, actor=actor, db=db
        )
    req_num = getattr(item, "request_id", "-")
    msg = (
        f"🏪 *SUPPLIER DITETAPKAN — REQ-{req_num}*\n"
        f"📦 *{escape_markdown(item.item_name)}* ({_fmt_qty(item.qty)} {escape_markdown(item.unit)}) -> *{escape_markdown(sup_name)}*"
    )
    await _send_topic_alert(msg, db=db)
    return None


async def notify_purchasing_item_updated(
    item: PurchaseRequestItem,
    actor: str = "Purchasing",
    *,
    req: PurchaseRequest | None = None,
    db: AsyncSession | None = None,
) -> tuple[int, int | None, int] | None:
    """Update Topic saat item dikoreksi."""
    parent_req = req or getattr(item, "request", None)
    note = f"Item dikoreksi: {item.item_name} ({_fmt_qty(item.qty)} {item.unit})"
    if parent_req is not None:
        return await sync_purchase_request_topic_message(
            parent_req, event_note=note, actor=actor, db=db
        )
    msg = (
        f"✏️ *KOREKSI ITEM BELANJA — {escape_markdown(item.item_name)}*\n"
        f"📊 {_fmt_qty(item.qty)} {escape_markdown(item.unit)}"
    )
    await _send_topic_alert(msg, db=db)
    return None


async def notify_purchasing_item_added(
    item: PurchaseRequestItem,
    actor: str = "Purchasing",
    *,
    req: PurchaseRequest | None = None,
    db: AsyncSession | None = None,
) -> tuple[int, int | None, int] | None:
    """Update Topic saat 1 barang susulan ditambahkan."""
    parent_req = req or getattr(item, "request", None)
    note = f"Tambahan barang susulan: {item.item_name} ({_fmt_qty(item.qty)} {item.unit})"
    if parent_req is not None:
        return await sync_purchase_request_topic_message(
            parent_req, event_note=note, actor=actor, db=db
        )
    msg = (
        f"➕ *BARANG SUSULAN — {escape_markdown(item.item_name)}*\n"
        f"📊 {_fmt_qty(item.qty)} {escape_markdown(item.unit)}"
    )
    await _send_topic_alert(msg, db=db)
    return None


async def notify_purchasing_items_batch_added(
    req: PurchaseRequest,
    added_items: list[PurchaseRequestItem],
    actor: str = "Purchasing",
    *,
    db: AsyncSession | None = None,
) -> tuple[int, int | None, int] | None:
    """Update Topic sekaligus setelah beberapa barang susulan ditambahkan."""
    if len(added_items) == 1:
        it = added_items[0]
        note = f"Tambahan barang susulan: {it.item_name} ({_fmt_qty(it.qty)} {it.unit})"
    else:
        preview = ", ".join(it.item_name for it in added_items[:3])
        if len(added_items) > 3:
            preview += f" (+{len(added_items) - 3} lainnya)"
        note = f"Tambahan {len(added_items)} barang susulan: {preview}"
    return await sync_purchase_request_topic_message(
        req, event_note=note, actor=actor, db=db
    )


async def notify_purchasing_item_cancelled(
    item: PurchaseRequestItem,
    reason: str,
    actor: str = "Purchasing",
    *,
    req: PurchaseRequest | None = None,
    db: AsyncSession | None = None,
) -> tuple[int, int | None, int] | None:
    """Update Topic saat item dibatalkan / ditandai stok kosong."""
    parent_req = req or getattr(item, "request", None)
    note = f"Item dibatalkan: {item.item_name} ({reason})"
    if parent_req is not None:
        return await sync_purchase_request_topic_message(
            parent_req, event_note=note, actor=actor, db=db
        )
    msg = (
        f"🚫 *ITEM TIDAK TERSEDIA — {escape_markdown(item.item_name)}*\n"
        f"💬 Alasan: {escape_markdown(reason)}"
    )
    await _send_topic_alert(msg, db=db)
    return None


async def notify_purchasing_ordered(
    items: list[PurchaseRequestItem],
    supplier_name: str | None = None,
    actor: str = "Purchasing",
    *,
    reqs: list[PurchaseRequest] | None = None,
    db: AsyncSession | None = None,
) -> list[tuple[int, int | None, int]]:
    """Update pesan Topic agar menampilkan keterangan DIPESAN & tombol Cek Barang."""
    created_topic_refs: list[tuple[int, int | None, int]] = []
    if not items and not reqs:
        return created_topic_refs

    target_reqs: dict[int, PurchaseRequest] = {}
    for r in reqs or []:
        if getattr(r, "id", None):
            target_reqs[int(r.id)] = r
    for it in items:
        r = getattr(it, "request", None)
        if r is not None and getattr(r, "id", None) and int(r.id) not in target_reqs:
            target_reqs[int(r.id)] = r

    sup_label = supplier_name
    if not sup_label:
        sups = {it.supplier_name for it in items if it.supplier_name and it.supplier_name != "-"}
        if len(sups) == 1:
            sup_label = next(iter(sups))

    item_names = ", ".join(it.item_name for it in items[:3])
    if len(items) > 3:
        item_names += f" (+{len(items) - 3} lainnya)"
    sup_suffix = f" ({sup_label})" if sup_label else ""
    note = f"Dipesan: {item_names}{sup_suffix}"

    if target_reqs:
        for req_obj in target_reqs.values():
            res = await sync_purchase_request_topic_message(
                req_obj, event_note=note, actor=actor, db=db
            )
            if res:
                created_topic_refs.append(res)
        return created_topic_refs

    # Fallback jika dipanggil dengan item terisolasi (tanpa relasi request)
    lines = [
        f"• *{escape_markdown(it.item_name)}* — {_fmt_qty(it.qty)} {escape_markdown(it.unit)}"
        for it in items[:15]
    ]
    msg = (
        f"🛍️ *PESANAN BELANJA DIPROSES / DIPESAN*\n"
        f"🏪 *Supplier:* {escape_markdown(sup_label or 'Multi-Supplier')}\n"
        f"🛒 *Daftar Dipesan:*\n" + "\n".join(lines) + f"\n\n🔧 *Oleh:* {escape_markdown(actor)}"
    )
    await _send_topic_alert(msg, db=db)
    return created_topic_refs


async def notify_warehouse_received(
    item: PurchaseRequestItem,
    actor: str = "Staf Gudang",
    all_received: bool = False,
    *,
    req: PurchaseRequest | None = None,
    db: AsyncSession | None = None,
) -> tuple[int, int | None, int] | None:
    """Update pesan Topic dengan hasil pengecekan fisik gudang (sesuai/kurang/lebih & exp date)."""
    parent_req = req or getattr(item, "request", None)
    status_check = (getattr(item, "receiving_status", None) or "SESUAI").upper()
    recv_qty = _fmt_qty(item.qty_received if item.qty_received is not None else item.qty)
    status_word = {
        "SESUAI": "Sesuai",
        "KURANG": f"Kurang ({recv_qty}/{_fmt_qty(item.qty)} {item.unit})",
        "LEBIH": f"Lebih ({recv_qty}/{_fmt_qty(item.qty)} {item.unit})",
    }.get(status_check, status_check)

    note = f"Cek gudang: {item.item_name} — {status_word}"
    inv_qty_val = getattr(item, "invoiced_qty", None)
    if inv_qty_val is not None and item.qty_received is not None and abs(float(item.qty_received) - float(inv_qty_val)) > 0.001:
        note += f" (Selisih vs Invoice {_fmt_qty(inv_qty_val)})"
    if all_received:
        note += " (Semua item request sudah dicek)"

    if parent_req is not None:
        return await sync_purchase_request_topic_message(
            parent_req, event_note=note, actor=actor, db=db
        )

    exp_str = (
        f"\n📅 *Exp Date:* `{item.expired_date.strftime('%d/%m/%Y')}`"
        if getattr(item, "expired_date", None)
        else ""
    )
    note_str = (
        f"\n📝 *Catatan:* {escape_markdown(item.receiving_notes)}"
        if item.receiving_notes and item.receiving_notes != "-"
        else ""
    )
    msg = (
        f"📦 *CEK BARANG GUDANG — {escape_markdown(item.item_name)}*\n"
        f"⚖️ *Hasil:* {escape_markdown(status_word)} ({escape_markdown(status_check)})\n"
        f"👤 *Petugas:* {escape_markdown(actor)}"
        f"{exp_str}{note_str}"
    )
    await _send_topic_alert(msg, db=db)
    return None


async def notify_purchase_request_fulfilled(
    req: PurchaseRequest,
    actor: str = "Purchasing / Sistem",
    source_note: str | None = None,
    *,
    db: AsyncSession | None = None,
) -> tuple[int, int | None, int] | None:
    """Update pesan Topic menjadi status selesai / terpenuhi."""
    note = source_note or "Semua barang request belanja selesai direalisasikan"
    return await sync_purchase_request_topic_message(
        req, event_note=note, actor=actor, db=db
    )
