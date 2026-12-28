"""
app/services/purchase_request_service.py — Layanan CRUD & Alur Pengajuan Belanja Multi-Item
Mendukung 3 peran:
1. Karyawan Toko/Dapur: Mengajukan daftar belanja multi-item yang simple & cepat
2. Purchasing: Mapping supplier, mengelompokkan pesanan per supplier, generate format WA/Email, order
3. Gudang: Memeriksa fisik (sesuai/kurang/lebih), input tanggal expired, dan catatan kondisi
"""
from datetime import datetime, date, timedelta
from decimal import Decimal
import logging
from typing import Any
from sqlalchemy import select, func, and_, or_, desc
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.models.purchase_request import PurchaseRequest, PurchaseRequestItem
from app.models.user import User
from app.models.master_item import MasterItem
from app.models.supplier import Supplier
from app.models.expense import Expense

logger = logging.getLogger(__name__)


def _generate_req_number(req_id: int, req_date: date) -> str:
    """Format nomor request: REQ-YYYYMMDD-ID"""
    d_str = req_date.strftime("%Y%m%d")
    return f"REQ-{d_str}-{req_id:03d}"


async def create_purchase_request(
    db: AsyncSession,
    item_name: str | None = None,
    qty: Decimal | float = 1,
    unit: str = "Pcs",
    category: str | None = None,
    estimated_price: Decimal | float | None = None,
    urgency: str = "NORMAL",
    notes: str = "-",
    user_id: int | None = None,
    requester_name: str = "-",
    request_date: date | None = None,
    title: str = "Request Belanja",
    items: list[dict] | None = None,
    status: str = "PENDING",
) -> PurchaseRequest:
    """
    Buat data pengajuan belanja baru.
    Mendukung pembuatan multi-item (jika items diberikan) atau single item (fallback),
    serta penyimpanan sebagai DRAFT sebelum diajukan untuk approval.
    """
    raw_status = (status or "PENDING").strip().upper()
    if raw_status not in ("DRAFT", "PENDING"):
        raise ValueError("Status awal pengajuan hanya boleh DRAFT atau PENDING.")
    clean_status = raw_status

    clean_urgency = "URGENT" if str(urgency).upper() in ("URGENT", "MENDESAK", "DARURAT") else "NORMAL"
    req_date = request_date or date.today()

    # Resolusi nama pemohon
    req_name = requester_name.strip() if requester_name else "-"
    if user_id and req_name in ("-", "", "None"):
        u_res = await db.execute(select(User).where(User.id == user_id))
        user_obj = u_res.scalar_one_or_none()
        if user_obj and user_obj.name:
            req_name = user_obj.name

    fallback_item_name = "Draft Belanja" if clean_status == "DRAFT" else "Item Belanja"

    # Header pengajuan
    req = PurchaseRequest(
        title=title.strip() if title else "Request Belanja",
        request_date=req_date,
        user_id=user_id,
        requester_name=req_name or "Staf Toko",
        urgency=clean_urgency,
        notes=notes.strip() if notes else "-",
        status=clean_status,
        # Simpan ringkasan single-item untuk backward compatibility jika ada
        item_name=item_name.strip() if item_name else (items[0].get("item_name") if items else fallback_item_name),
        qty=Decimal(str(qty)) if qty else Decimal("1"),
        unit=unit.strip() if unit else "Pcs",
        category=category,
        estimated_price=Decimal(str(estimated_price)) if estimated_price is not None else None,
    )
    db.add(req)
    await db.flush()

    # Set nomor request resmi
    req.request_number = _generate_req_number(req.id, req_date)

    # Siapkan daftar item detail
    raw_items = items if items else []
    if not raw_items and item_name:
        raw_items = [{
            "item_name": item_name,
            "qty": qty,
            "unit": unit,
            "category": category,
            "estimated_price": estimated_price,
            "notes": notes,
        }]

    # Lookup master items untuk auto-assign supplier & harga estimasi
    from app.services.master_item_service import list_master_items, find_best_master_match
    master_items = await list_master_items(db)

    for it in raw_items:
        it_name = (it.get("item_name") or it.get("barang") or "").strip()
        if not it_name:
            continue

        it_qty = Decimal(str(it.get("qty") or 1))
        it_unit = (it.get("unit") or it.get("satuan") or "Pcs").strip() or "Pcs"
        it_cat = it.get("category") or it.get("kategori") or "Bahan Kue"
        it_notes = (it.get("notes") or it.get("catatan") or "-").strip()

        # Cek kecocokan master item
        matched_master = find_best_master_match(it_name, master_items)
        master_id = matched_master.id if matched_master else None
        sup_id = None
        sup_name = "-"
        est_price = Decimal(str(it["estimated_price"])) if it.get("estimated_price") is not None else None

        if matched_master:
            it_cat = matched_master.category or it_cat
            if matched_master.default_supplier and matched_master.default_supplier != "-":
                sup_name = matched_master.default_supplier
                # Cari supplier_id jika ada di tabel suppliers
                s_res = await db.execute(select(Supplier).where(Supplier.name == sup_name))
                s_obj = s_res.scalar_one_or_none()
                if s_obj:
                    sup_id = s_obj.id

        # Fallback estimasi harga dari histori jika kosong
        if est_price is None:
            try:
                from app.services.expense_service import search_last_price
                last_exp = await search_last_price(db, it_name)
                if last_exp:
                    if last_exp.unit_price:
                        est_price = Decimal(str(last_exp.unit_price))
                    if sup_name == "-" and last_exp.supplier and last_exp.supplier != "-":
                        sup_name = last_exp.supplier
                        sup_id = last_exp.supplier_id
            except Exception:
                pass

        req_item = PurchaseRequestItem(
            request_id=req.id,
            item_name=it_name,
            master_item_id=master_id,
            qty=it_qty,
            unit=it_unit,
            category=it_cat,
            notes=it_notes,
            supplier_id=sup_id,
            supplier_name=sup_name,
            estimated_price=est_price,
            order_status="PENDING",
            receiving_status="PENDING",
        )
        db.add(req_item)

    await db.commit()
    
    # Ambil data lengkap beserta items & relasi untuk notifikasi Telegram (hanya jika bukan DRAFT)
    fresh_req = await get_purchase_request_by_id(db, req.id)
    if fresh_req:
        if clean_status == "PENDING":
            try:
                from app.services.purchase_request_alert_service import notify_new_purchase_request
                await notify_new_purchase_request(fresh_req, db=db)
                await _persist_tg_tracking(db, fresh_req)
            except Exception as alert_err:
                logger.warning("Gagal mengirim notifikasi request belanja baru: %s", alert_err)
        elif clean_status == "APPROVED":
            try:
                from app.services.purchase_request_alert_service import notify_purchase_request_approved
                await notify_purchase_request_approved(
                    fresh_req,
                    actor=fresh_req.reviewer_name or fresh_req.requester_name or "Admin",
                    db=db,
                )
                await _persist_tg_tracking(db, fresh_req)
            except Exception as alert_err:
                logger.warning("Gagal mengirim notifikasi approval request baru: %s", alert_err)
        return fresh_req

    await db.refresh(req)
    return req


async def get_purchase_requests(
    db: AsyncSession,
    status: str | None = None,
    urgency: str | None = None,
    user_id: int | None = None,
    search: str | None = None,
    start_date: date | None = None,
    end_date: date | None = None,
    limit: int = 100,
    offset: int = 0,
) -> tuple[list[PurchaseRequest], int]:
    """Ambil daftar header pengajuan belanja lengkap dengan rincian itemnya."""
    query = select(PurchaseRequest).options(
        selectinload(PurchaseRequest.items).selectinload(PurchaseRequestItem.supplier),
        selectinload(PurchaseRequest.items).selectinload(PurchaseRequestItem.master_item),
        selectinload(PurchaseRequest.items).selectinload(PurchaseRequestItem.expense),
    )
    count_query = select(func.count(PurchaseRequest.id))

    filters = []
    if status and status.upper() != "ALL":
        filters.append(PurchaseRequest.status == status.upper())
    if urgency and urgency.upper() != "ALL":
        filters.append(PurchaseRequest.urgency == urgency.upper())
    if user_id:
        filters.append(PurchaseRequest.user_id == user_id)
    if search and search.strip():
        term = f"%{search.strip().lower()}%"
        filters.append(
            or_(
                func.lower(PurchaseRequest.title).like(term),
                func.lower(PurchaseRequest.request_number).like(term),
                func.lower(PurchaseRequest.requester_name).like(term),
                func.lower(PurchaseRequest.notes).like(term),
                PurchaseRequest.items.any(func.lower(PurchaseRequestItem.item_name).like(term)),
            )
        )
    if start_date:
        filters.append(PurchaseRequest.request_date >= start_date)
    if end_date:
        filters.append(PurchaseRequest.request_date <= end_date)

    if filters:
        query = query.where(and_(*filters))
        count_query = count_query.where(and_(*filters))

    query = query.order_by(
        desc(PurchaseRequest.urgency == "URGENT"),
        desc(PurchaseRequest.request_date),
        desc(PurchaseRequest.id),
    ).offset(offset).limit(limit)

    total_res = await db.execute(count_query)
    total_count = total_res.scalar_one_or_none() or 0

    items_res = await db.execute(query)
    items = list(items_res.scalars().all())

    return items, total_count


async def _persist_tg_tracking(db: AsyncSession, req: PurchaseRequest | None) -> None:
    """Persist kolom tracking pesan Telegram bila ada perubahan setelah notifikasi terkirim."""
    if req is not None and db.is_modified(req):
        await db.commit()


async def get_purchase_request_by_id(
    db: AsyncSession, request_id: int
) -> PurchaseRequest | None:
    """Ambil detail satu pengajuan belanja."""
    res = await db.execute(
        select(PurchaseRequest)
        .options(
            selectinload(PurchaseRequest.items).selectinload(PurchaseRequestItem.supplier),
            selectinload(PurchaseRequest.items).selectinload(PurchaseRequestItem.master_item),
            selectinload(PurchaseRequest.items).selectinload(PurchaseRequestItem.expense),
        )
        .where(PurchaseRequest.id == request_id)
        .execution_options(populate_existing=True)
    )
    return res.scalar_one_or_none()


async def submit_purchase_request(
    db: AsyncSession,
    request_id: int,
) -> PurchaseRequest | None:
    """Ajukan draft pengajuan belanja (DRAFT -> PENDING) agar masuk antrean approval."""
    req = await get_purchase_request_by_id(db, request_id)
    if not req:
        return None
    if req.status != "DRAFT":
        raise ValueError("Hanya pengajuan berstatus Draft yang dapat diajukan untuk approval.")

    has_items = bool(req.items and len(req.items) > 0) or bool(
        req.item_name and req.item_name.strip() and req.item_name.strip() != "Draft Belanja"
    )
    if not has_items:
        raise ValueError("Tambahkan minimal 1 barang sebelum mengirim pengajuan.")

    req.status = "PENDING"
    await db.commit()
    fresh_req = await get_purchase_request_by_id(db, req.id) or req
    try:
        from app.services.purchase_request_alert_service import notify_new_purchase_request
        await notify_new_purchase_request(fresh_req, db=db)
        await _persist_tg_tracking(db, fresh_req)
    except Exception as alert_err:
        logger.warning("Gagal mengirim notifikasi pengajuan draft: %s", alert_err)
    return fresh_req


async def approve_purchase_request(
    db: AsyncSession,
    request_id: int,
    reviewer_id: int | None = None,
    reviewer_name: str | None = None,
) -> PurchaseRequest | None:
    """Setujui pengajuan belanja (oleh Admin / Owner)."""
    req = await get_purchase_request_by_id(db, request_id)
    if not req:
        return None
    if req.status == "DRAFT":
        raise ValueError("Pengajuan masih berstatus Draft dan belum dikirim untuk approval.")

    req.status = "APPROVED"
    req.reviewed_by_id = reviewer_id
    req.reviewer_name = reviewer_name or req.reviewer_name or "Admin"
    req.reviewed_at = datetime.utcnow()
    req.reject_reason = None

    await db.commit()
    fresh_req = await get_purchase_request_by_id(db, req.id) or req
    try:
        from app.services.purchase_request_alert_service import notify_purchase_request_approved
        await notify_purchase_request_approved(
            fresh_req,
            actor=fresh_req.reviewer_name or "Owner / Manager",
            db=db,
        )
        await _persist_tg_tracking(db, fresh_req)
    except Exception as alert_err:
        logger.warning("Gagal mengirim notifikasi approval belanja disetujui: %s", alert_err)
    return fresh_req


async def reject_purchase_request(
    db: AsyncSession,
    request_id: int,
    reviewer_id: int | None = None,
    reviewer_name: str | None = None,
    reason: str | None = None,
) -> PurchaseRequest | None:
    """Tolak pengajuan belanja."""
    req = await get_purchase_request_by_id(db, request_id)
    if not req:
        return None
    if req.status == "DRAFT":
        raise ValueError("Pengajuan masih berstatus Draft dan belum dikirim untuk approval.")

    req.status = "REJECTED"
    req.reviewed_by_id = reviewer_id
    req.reviewer_name = reviewer_name or req.reviewer_name or "Admin"
    req.reviewed_at = datetime.utcnow()
    req.reject_reason = reason or "Ditolak oleh admin"

    await db.commit()
    fresh_req = await get_purchase_request_by_id(db, req.id) or req
    try:
        from app.services.purchase_request_alert_service import notify_purchase_request_rejected
        await notify_purchase_request_rejected(
            fresh_req, actor=fresh_req.reviewer_name or "Owner / Manager", db=db
        )
        await _persist_tg_tracking(db, fresh_req)
    except Exception as alert_err:
        logger.warning("Gagal mengirim notifikasi approval belanja ditolak: %s", alert_err)
    return fresh_req


# ──────────────────────────────────────────────
# Modul Purchasing: Kelompokkan per Supplier & Order
# ──────────────────────────────────────────────

async def sync_purchase_request_lifecycle_status(
    db: AsyncSession,
    req_id: int,
    *,
    fallback_expense_id: int | None = None,
) -> PurchaseRequest | None:
    """
    Sinkronkan status header PurchaseRequest secara deterministik berdasarkan:
    - order_status item (PENDING / ORDERED / CANCELLED)
    - receiving_status item (PENDING / SESUAI / KURANG / LEBIH / RUSAK)
    - invoice_status item (PENDING / WAITING_INVOICE / INVOICED) + expense_id
    Request hanya menjadi FULFILLED jika semua item aktif sudah diterima Gudang DAN tertaut invoice.
    """
    req = await get_purchase_request_by_id(db, req_id)
    if not req or not req.items:
        return req
    if req.status in ("REJECTED", "DRAFT"):
        return req

    active = [i for i in req.items if (i.order_status or "PENDING") != "CANCELLED"]
    if not active:
        req.status = "CANCELLED"
        return req

    if not req.expense_id:
        first_exp_id = next((i.expense_id for i in active if i.expense_id is not None), None)
        if first_exp_id is not None:
            req.expense_id = first_exp_id
        elif fallback_expense_id is not None and any(
            getattr(i, "invoice_status", "PENDING") == "INVOICED" for i in active
        ):
            req.expense_id = fallback_expense_id

    all_received = all((i.receiving_status or "PENDING") != "PENDING" for i in active)
    all_invoiced = all(
        getattr(i, "invoice_status", "PENDING") == "INVOICED" and i.expense_id is not None
        for i in active
    )
    all_ordered = all((i.order_status or "PENDING") == "ORDERED" for i in active)
    any_ordered = any((i.order_status or "PENDING") == "ORDERED" for i in active)

    if all_received and all_invoiced:
        req.status = "FULFILLED"
        if not req.fulfilled_at:
            req.fulfilled_at = datetime.utcnow()
    elif all_received:
        req.status = "RECEIVED"
    elif all_ordered:
        req.status = "ORDERED"
    elif any_ordered:
        req.status = "PARTIAL_ORDERED"
    else:
        req.status = "APPROVED"
    return req


async def _sync_parent_request_order_status(db: AsyncSession, req_id: int) -> None:
    """Sinkronkan status header PurchaseRequest berdasarkan order, invoice, & penerimaan item."""
    await sync_purchase_request_lifecycle_status(db, req_id)


async def get_supplier_options_for_item(
    db: AsyncSession,
    item_id: int,
) -> dict | None:
    """
    Ambil daftar supplier TERDAFTAR yang memiliki barang ini (berdasarkan riwayat
    belanja maupun default_supplier di MasterItem), beserta daftar supplier terdaftar lainnya.
    """
    from app.services.master_item_service import (
        list_master_items,
        find_best_master_match,
        _normalize_str,
        _parse_aliases,
    )
    from app.services.supplier_service import find_best_supplier_match

    item = await db.get(PurchaseRequestItem, item_id)
    if not item:
        return None

    sup_res = await db.execute(
        select(Supplier)
        .where(Supplier.is_active == True)
        .order_by(func.lower(Supplier.name))
    )
    active_suppliers = list(sup_res.scalars().all())
    sup_by_id = {s.id: s for s in active_suppliers}

    master_items = await list_master_items(db)
    matched_master: MasterItem | None = None
    if item.master_item_id:
        matched_master = next((m for m in master_items if m.id == item.master_item_id), None)
    if not matched_master:
        matched_master = find_best_master_match(item.item_name, master_items)

    lower_names: set[str] = {item.item_name.strip().lower()}
    norm_names: set[str] = {_normalize_str(item.item_name)}
    if matched_master:
        lower_names.add(matched_master.item_name.strip().lower())
        norm_names.add(_normalize_str(matched_master.item_name))
        for alias in _parse_aliases(matched_master.aliases):
            lower_names.add(alias.strip().lower())
            norm_names.add(_normalize_str(alias))
    lower_names.discard("")
    norm_names.discard("")

    default_supplier_id: int | None = None
    if matched_master and matched_master.default_supplier and matched_master.default_supplier.strip() not in ("", "-"):
        def_sup = find_best_supplier_match(matched_master.default_supplier, active_suppliers)
        if def_sup:
            default_supplier_id = def_sup.id

    exp_conds = []
    if lower_names:
        exp_conds.append(func.lower(func.trim(Expense.item_name)).in_(list(lower_names)))
    if matched_master:
        exp_conds.append(Expense.master_item_id == matched_master.id)
    significant_tokens = [t for t in _normalize_str(item.item_name).split() if len(t) >= 3]
    if significant_tokens:
        exp_conds.append(func.lower(Expense.item_name).like(f"%{significant_tokens[0]}%"))

    supplier_stats: dict[int, dict[str, Any]] = {}
    if exp_conds:
        exp_stmt = (
            select(
                Expense.supplier_id,
                Expense.supplier,
                Expense.item_name,
                Expense.master_item_id,
                Expense.unit_price,
                Expense.expense_date,
            )
            .where(Expense.category != "Tukar Cash")
            .where(or_(*exp_conds))
            .order_by(desc(Expense.expense_date), desc(Expense.id))
        )
        exp_rows = (await db.execute(exp_stmt)).all()

        for row in exp_rows:
            is_item_match = bool(
                (matched_master and row.master_item_id == matched_master.id)
                or (_normalize_str(row.item_name or "") in norm_names)
            )
            if not is_item_match:
                continue

            matched_sup: Supplier | None = None
            if row.supplier_id and row.supplier_id in sup_by_id:
                matched_sup = sup_by_id[row.supplier_id]
            elif row.supplier and row.supplier.strip() not in ("", "-"):
                matched_sup = find_best_supplier_match(row.supplier, active_suppliers)

            if not matched_sup:
                continue

            st = supplier_stats.setdefault(
                matched_sup.id,
                {"tx_count": 0, "last_unit_price": None, "last_date": None},
            )
            st["tx_count"] += 1
            if st["last_date"] is None and row.expense_date:
                st["last_date"] = row.expense_date.isoformat()
            if st["last_unit_price"] is None and row.unit_price and float(row.unit_price) > 0:
                st["last_unit_price"] = float(row.unit_price)

    matching_suppliers: list[dict] = []
    other_suppliers: list[dict] = []

    for sup in active_suppliers:
        st = supplier_stats.get(sup.id)
        is_default = default_supplier_id == sup.id
        has_item = bool(st or is_default)
        entry = {
            "id": sup.id,
            "name": sup.name,
            "phone": sup.phone or "",
            "address": sup.address or "",
            "has_item": has_item,
            "is_default_supplier": is_default,
            "tx_count": int(st["tx_count"]) if st else 0,
            "last_unit_price": st["last_unit_price"] if st else None,
            "last_date": st["last_date"] if st else None,
        }
        if has_item:
            matching_suppliers.append(entry)
        else:
            other_suppliers.append(entry)

    matching_suppliers.sort(
        key=lambda x: (
            1 if x["is_default_supplier"] else 0,
            x["tx_count"],
            x["last_date"] or "",
        ),
        reverse=True,
    )

    return {
        "item_id": item.id,
        "item_name": item.item_name,
        "matching_suppliers": matching_suppliers,
        "other_suppliers": other_suppliers,
    }


async def _get_item_with_request(
    db: AsyncSession, item_id: int
) -> PurchaseRequestItem | None:
    """Ambil PurchaseRequestItem beserta relasi request lengkap & supplier."""
    res = await db.execute(
        select(PurchaseRequestItem)
        .options(
            selectinload(PurchaseRequestItem.request).selectinload(PurchaseRequest.items),
            selectinload(PurchaseRequestItem.supplier),
        )
        .where(PurchaseRequestItem.id == item_id)
        .execution_options(populate_existing=True)
    )
    return res.scalar_one_or_none()


async def update_item_supplier(
    db: AsyncSession,
    item_id: int,
    supplier_id: int | None = None,
    supplier_name: str | None = None,
    estimated_price: Decimal | float | None = None,
    require_registered: bool = False,
    actor: str = "Purchasing",
) -> PurchaseRequestItem | None:
    """Purchasing mengaitkan item belanjaan dengan supplier terdaftar."""
    from app.services.supplier_service import find_best_supplier_match

    item = await _get_item_with_request(db, item_id)
    if not item:
        return None

    if supplier_id is not None:
        sup = await db.get(Supplier, supplier_id)
        if not sup or not sup.is_active:
            raise ValueError("Supplier terdaftar tidak ditemukan atau tidak aktif.")
        item.supplier_id = sup.id
        item.supplier_name = sup.name
    elif supplier_name is not None:
        clean_sup = supplier_name.strip()
        sup_res = await db.execute(select(Supplier).where(Supplier.is_active == True))
        active_suppliers = list(sup_res.scalars().all())
        matched_sup = find_best_supplier_match(clean_sup, active_suppliers)
        if matched_sup:
            item.supplier_id = matched_sup.id
            item.supplier_name = matched_sup.name
        elif require_registered:
            raise ValueError("Supplier belum terdaftar. Pilih supplier dari daftar terdaftar.")
        else:
            item.supplier_id = None
            item.supplier_name = clean_sup

    if estimated_price is not None:
        item.estimated_price = Decimal(str(estimated_price))

    await db.commit()
    item = await _get_item_with_request(db, item.id) or item
    fresh_req = await get_purchase_request_by_id(db, item.request_id)
    try:
        from app.services.purchase_request_alert_service import notify_purchasing_supplier_assigned
        await notify_purchasing_supplier_assigned(item, actor=actor, req=fresh_req, db=db)
        await _persist_tg_tracking(db, fresh_req)
    except Exception as alert_err:
        logger.warning("Gagal mengirim notifikasi penetapan supplier: %s", alert_err)
    return item


async def update_purchasing_item(
    db: AsyncSession,
    item_id: int,
    item_name: str | None = None,
    qty: Decimal | float | None = None,
    unit: str | None = None,
    category: str | None = None,
    estimated_price: Decimal | float | None = None,
    notes: str | None = None,
    actor: str = "Purchasing",
) -> PurchaseRequestItem | None:
    """Koreksi detail item belanja (qty kurang/berubah, nama, satuan, harga, catatan) di halaman Purchasing."""
    item = await _get_item_with_request(db, item_id)
    if not item:
        return None
    if item.receiving_status and item.receiving_status != "PENDING":
        raise ValueError("Item sudah diperiksa gudang sehingga tidak dapat dikoreksi.")
    if item.order_status == "CANCELLED":
        raise ValueError("Item yang sudah dibatalkan tidak dapat diubah.")

    if item_name is not None and item_name.strip():
        clean_name = item_name.strip()
        item.item_name = clean_name
        from app.services.master_item_service import list_master_items, find_best_master_match
        master_items = await list_master_items(db)
        matched = find_best_master_match(clean_name, master_items)
        item.master_item_id = matched.id if matched else None

    if qty is not None:
        item.qty = Decimal(str(qty))
    if unit is not None and unit.strip():
        item.unit = unit.strip()
    if category is not None and category.strip():
        item.category = category.strip()
    if estimated_price is not None:
        item.estimated_price = Decimal(str(estimated_price))
    if notes is not None:
        item.notes = notes.strip() or "-"

    await db.commit()
    item = await _get_item_with_request(db, item.id) or item
    fresh_req = await get_purchase_request_by_id(db, item.request_id)
    try:
        from app.services.purchase_request_alert_service import notify_purchasing_item_updated
        await notify_purchasing_item_updated(item, actor=actor, req=fresh_req, db=db)
        await _persist_tg_tracking(db, fresh_req)
    except Exception as alert_err:
        logger.warning("Gagal mengirim notifikasi koreksi item purchasing: %s", alert_err)
    return item


async def cancel_purchasing_item(
    db: AsyncSession,
    item_id: int,
    reason: str = "Barang tidak tersedia di supplier",
    actor: str = "Purchasing",
) -> PurchaseRequestItem | None:
    """Tandai item belanja tidak ada / dibatalkan dari antrean Purchasing."""
    item = await _get_item_with_request(db, item_id)
    if not item:
        return None
    if item.receiving_status and item.receiving_status != "PENDING":
        raise ValueError("Item sudah diterima gudang sehingga tidak dapat dibatalkan.")

    clean_reason = (reason or "").strip() or "Barang tidak tersedia di supplier"
    item.order_status = "CANCELLED"
    cancel_tag = f"[Dibatalkan Purchasing: {clean_reason}]"
    if not item.notes or item.notes == "-":
        item.notes = cancel_tag
    elif cancel_tag not in item.notes:
        item.notes = f"{item.notes} {cancel_tag}"

    await db.flush()
    await _sync_parent_request_order_status(db, item.request_id)
    await db.commit()
    item = await _get_item_with_request(db, item.id) or item
    fresh_req = await get_purchase_request_by_id(db, item.request_id)
    try:
        from app.services.purchase_request_alert_service import notify_purchasing_item_cancelled
        await notify_purchasing_item_cancelled(
            item, reason=clean_reason, actor=actor, req=fresh_req, db=db
        )
        await _persist_tg_tracking(db, fresh_req)
    except Exception as alert_err:
        logger.warning("Gagal mengirim notifikasi pembatalan item purchasing: %s", alert_err)
    return item


async def _resolve_target_request_for_susulan(
    db: AsyncSession,
    *,
    request_id: int | None,
    first_item_name: str,
    first_qty: Decimal | float,
    first_unit: str,
    first_category: str | None,
    actor: str,
) -> PurchaseRequest:
    """Tentukan atau buat header PurchaseRequest untuk item susulan purchasing."""
    target_req: PurchaseRequest | None = None
    if request_id is not None:
        target_req = await get_purchase_request_by_id(db, request_id)
        if not target_req or target_req.status in ("REJECTED", "CANCELLED"):
            raise ValueError("Request belanja tujuan tidak valid.")
        return target_req

    latest_res = await db.execute(
        select(PurchaseRequest)
        .where(PurchaseRequest.status.in_(["APPROVED", "PARTIAL_ORDERED", "ORDERED"]))
        .order_by(desc(PurchaseRequest.id))
        .limit(1)
    )
    target_req = latest_res.scalar_one_or_none()
    if target_req:
        return target_req

    today = date.today()
    target_req = PurchaseRequest(
        title="Koreksi / Susulan Purchasing",
        request_date=today,
        requester_name=actor or "Purchasing",
        urgency="NORMAL",
        notes="Ditambahkan langsung melalui halaman Purchasing",
        status="APPROVED",
        item_name=first_item_name,
        qty=Decimal(str(first_qty)),
        unit=(first_unit or "Pcs").strip() or "Pcs",
        category=first_category or "Bahan Kue",
    )
    db.add(target_req)
    await db.flush()
    target_req.request_number = _generate_req_number(target_req.id, today)
    return target_req


async def _create_purchasing_item_row(
    db: AsyncSession,
    *,
    target_req: PurchaseRequest,
    item_name: str,
    qty: Decimal | float,
    unit: str,
    category: str | None,
    supplier_id: int | None,
    supplier_name: str | None,
    estimated_price: Decimal | float | None,
    notes: str,
    master_items: list,
    active_suppliers: list[Supplier],
) -> PurchaseRequestItem:
    """Bangun satu baris PurchaseRequestItem untuk pengadaan dengan resolusi master & supplier."""
    from app.services.master_item_service import find_best_master_match
    from app.services.supplier_service import find_best_supplier_match

    clean_name = (item_name or "").strip()
    if not clean_name:
        raise ValueError("Nama barang wajib diisi.")

    matched_master = find_best_master_match(clean_name, master_items)

    resolved_sup_id: int | None = None
    resolved_sup_name: str = "-"
    if supplier_id is not None:
        sup = next((s for s in active_suppliers if s.id == supplier_id), None)
        if not sup:
            raise ValueError("Supplier terdaftar tidak ditemukan.")
        resolved_sup_id = sup.id
        resolved_sup_name = sup.name
    elif supplier_name and supplier_name.strip() not in ("", "-"):
        matched_sup = find_best_supplier_match(supplier_name.strip(), active_suppliers)
        if matched_sup:
            resolved_sup_id = matched_sup.id
            resolved_sup_name = matched_sup.name
    elif matched_master and matched_master.default_supplier and matched_master.default_supplier != "-":
        matched_sup = find_best_supplier_match(matched_master.default_supplier, active_suppliers)
        if matched_sup:
            resolved_sup_id = matched_sup.id
            resolved_sup_name = matched_sup.name

    est_price = Decimal(str(estimated_price)) if estimated_price is not None else None
    if est_price is None:
        try:
            from app.services.expense_service import search_last_price
            last_exp = await search_last_price(db, clean_name)
            if last_exp and last_exp.unit_price:
                est_price = Decimal(str(last_exp.unit_price))
        except Exception:
            pass

    clean_note = (notes or "").strip()
    if not clean_note or clean_note == "-":
        final_note = "Susulan Purchasing"
    elif "susulan" not in clean_note.lower():
        final_note = f"Susulan: {clean_note}"
    else:
        final_note = clean_note

    new_item = PurchaseRequestItem(
        request_id=target_req.id,
        item_name=clean_name,
        master_item_id=matched_master.id if matched_master else None,
        qty=Decimal(str(qty)),
        unit=(unit or "Pcs").strip() or "Pcs",
        category=(category or (matched_master.category if matched_master else "Bahan Kue")) or "Bahan Kue",
        notes=final_note,
        supplier_id=resolved_sup_id,
        supplier_name=resolved_sup_name,
        estimated_price=est_price,
        order_status="PENDING",
        receiving_status="PENDING",
    )
    db.add(new_item)
    return new_item


async def add_purchasing_item(
    db: AsyncSession,
    item_name: str,
    qty: Decimal | float = 1,
    unit: str = "Pcs",
    category: str | None = "Bahan Kue",
    supplier_id: int | None = None,
    supplier_name: str | None = None,
    estimated_price: Decimal | float | None = None,
    notes: str = "",
    request_id: int | None = None,
    actor: str = "Purchasing",
) -> PurchaseRequestItem:
    """Tambah barang susulan / koreksi kekurangan langsung dari halaman Purchasing."""
    clean_name = (item_name or "").strip()
    if not clean_name:
        raise ValueError("Nama barang wajib diisi.")

    target_req = await _resolve_target_request_for_susulan(
        db,
        request_id=request_id,
        first_item_name=clean_name,
        first_qty=qty,
        first_unit=unit,
        first_category=category,
        actor=actor,
    )

    from app.services.master_item_service import list_master_items
    master_items = await list_master_items(db)
    sup_res = await db.execute(select(Supplier).where(Supplier.is_active == True))
    active_suppliers = list(sup_res.scalars().all())

    new_item = await _create_purchasing_item_row(
        db,
        target_req=target_req,
        item_name=clean_name,
        qty=qty,
        unit=unit,
        category=category,
        supplier_id=supplier_id,
        supplier_name=supplier_name,
        estimated_price=estimated_price,
        notes=notes,
        master_items=master_items,
        active_suppliers=active_suppliers,
    )
    await db.flush()
    await _sync_parent_request_order_status(db, target_req.id)
    await db.commit()
    loaded_item = await _get_item_with_request(db, new_item.id) or new_item
    fresh_req = await get_purchase_request_by_id(db, target_req.id)
    try:
        from app.services.purchase_request_alert_service import notify_purchasing_item_added
        await notify_purchasing_item_added(
            loaded_item, actor=actor, req=fresh_req, db=db
        )
        await _persist_tg_tracking(db, fresh_req)
    except Exception as alert_err:
        logger.warning("Gagal mengirim notifikasi item tambahan purchasing: %s", alert_err)
    return loaded_item


async def add_purchasing_items_batch(
    db: AsyncSession,
    items_data: list[dict],
    request_id: int | None = None,
    default_supplier_id: int | None = None,
    default_supplier_name: str | None = None,
    actor: str = "Purchasing",
) -> list[PurchaseRequestItem]:
    """Tambah beberapa barang susulan sekaligus dan sinkronkan pesan Topic Request Belanja."""
    cleaned_entries = [it for it in (items_data or []) if (it.get("item_name") or "").strip()]
    if not cleaned_entries:
        raise ValueError("Minimal 1 barang susulan wajib diisi.")

    first = cleaned_entries[0]
    target_req = await _resolve_target_request_for_susulan(
        db,
        request_id=request_id,
        first_item_name=first["item_name"].strip(),
        first_qty=first.get("qty", 1),
        first_unit=first.get("unit", "Pcs"),
        first_category=first.get("category"),
        actor=actor,
    )

    from app.services.master_item_service import list_master_items
    master_items = await list_master_items(db)
    sup_res = await db.execute(select(Supplier).where(Supplier.is_active == True))
    active_suppliers = list(sup_res.scalars().all())

    created_items: list[PurchaseRequestItem] = []
    for entry in cleaned_entries:
        item_entity = await _create_purchasing_item_row(
            db,
            target_req=target_req,
            item_name=entry["item_name"],
            qty=entry.get("qty", 1),
            unit=entry.get("unit", "Pcs"),
            category=entry.get("category"),
            supplier_id=entry.get("supplier_id") if entry.get("supplier_id") is not None else default_supplier_id,
            supplier_name=entry.get("supplier_name") or default_supplier_name,
            estimated_price=entry.get("estimated_price"),
            notes=entry.get("notes", ""),
            master_items=master_items,
            active_suppliers=active_suppliers,
        )
        created_items.append(item_entity)

    await db.flush()
    await _sync_parent_request_order_status(db, target_req.id)
    await db.commit()

    refreshed_req = await get_purchase_request_by_id(db, target_req.id)
    loaded_items = [
        await _get_item_with_request(db, it.id) or it
        for it in created_items
    ]
    if refreshed_req:
        try:
            from app.services.purchase_request_alert_service import notify_purchasing_items_batch_added
            await notify_purchasing_items_batch_added(
                refreshed_req, loaded_items, actor=actor, db=db
            )
            await _persist_tg_tracking(db, refreshed_req)
        except Exception as alert_err:
            logger.warning("Gagal mengirim notifikasi batch item susulan: %s", alert_err)

    return loaded_items


async def get_purchasing_grouped_orders(
    db: AsyncSession,
    status: str = "APPROVED",
    include_invoiced: bool = True,
) -> list[dict]:
    """
    Kelompokkan item-item belanjaan berdasarkan Supplier untuk halaman Purchasing.
    Mencakup item siap pesan (PENDING), item yang sudah dipesan namun menunggu invoice
    (WAITING_INVOICE), dan (opsional) item yang sudah ada invoice dari request aktif.
    """
    stmt = (
        select(PurchaseRequestItem)
        .join(PurchaseRequest, PurchaseRequestItem.request_id == PurchaseRequest.id)
        .options(
            selectinload(PurchaseRequestItem.request),
            selectinload(PurchaseRequestItem.supplier),
            selectinload(PurchaseRequestItem.expense),
        )
        .where(
            PurchaseRequest.status.in_(["APPROVED", "PARTIAL_ORDERED", "ORDERED", "RECEIVED"]),
            PurchaseRequestItem.order_status != "CANCELLED",
        )
        .order_by(PurchaseRequestItem.supplier_name.asc(), PurchaseRequestItem.id.asc())
    )
    if not include_invoiced:
        stmt = stmt.where(
            or_(
                PurchaseRequestItem.order_status == "PENDING",
                PurchaseRequestItem.invoice_status != "INVOICED",
            )
        )
    res = await db.execute(stmt)
    all_items = res.scalars().all()

    grouped: dict[str, dict] = {}
    for it in all_items:
        sup_key = it.supplier_name.strip() if it.supplier_name and it.supplier_name != "-" else "Belum Ditentukan"
        if sup_key not in grouped:
            sup_phone = it.supplier.phone if it.supplier and it.supplier.phone else ""
            sup_addr = it.supplier.address if it.supplier and it.supplier.address else ""
            grouped[sup_key] = {
                "supplier_name": sup_key,
                "supplier_id": it.supplier_id,
                "supplier_phone": sup_phone,
                "supplier_address": sup_addr,
                "total_items": 0,
                "items": [],
            }
        grouped[sup_key]["items"].append(it)
        grouped[sup_key]["total_items"] += 1

    return list(grouped.values())


def generate_whatsapp_order_text(
    supplier_name: str,
    items: list[Any],
    store_name: str = "Historycake Bakery",
    custom_notes: str = "",
) -> str:
    """
    Format teks pesanan WhatsApp / Email yang sopan & profesional.
    Siap di-copy 1-klik oleh purchasing.
    """
    today_str = date.today().strftime("%d %b %Y")
    lines = [
        f"Halo *{supplier_name}*,",
        f"Mohon disiapkan pesanan dari *{store_name}* untuk tanggal *{today_str}* ya kak:",
        "",
        "📋 *DAFTAR PESANAN:*",
    ]

    for idx, it in enumerate(items, 1):
        name = it.get("item_name") if isinstance(it, dict) else it.item_name
        qty = it.get("qty") if isinstance(it, dict) else float(it.qty)
        unit = it.get("unit") if isinstance(it, dict) else it.unit
        notes = it.get("notes") if isinstance(it, dict) else it.notes
        
        note_str = f" _({notes})_" if notes and notes != "-" else ""
        lines.append(f"{idx}. {name} — *{qty:g} {unit}*{note_str}")

    lines.append("")
    if custom_notes:
        lines.append(f"📌 *Catatan:* {custom_notes}")
    lines.append("Mohon konfirmasi ketersediaan barang dan total biayanya. Terima kasih! 🙏")

    return "\n".join(lines)


async def mark_items_as_ordered(
    db: AsyncSession,
    item_ids: list[int],
    actor: str = "Purchasing",
    invoice_status: str = "WAITING_INVOICE",
) -> list[PurchaseRequestItem]:
    """
    Tandai item-item belanjaan telah dipesan ke supplier (ORDERED) dengan status invoice menyusul.
    Otomatis mengupdate status PurchaseRequest terkait.
    """
    stmt = (
        select(PurchaseRequestItem)
        .options(
            selectinload(PurchaseRequestItem.request),
            selectinload(PurchaseRequestItem.supplier),
            selectinload(PurchaseRequestItem.expense),
        )
        .where(
            PurchaseRequestItem.id.in_(item_ids),
            PurchaseRequestItem.order_status != "CANCELLED",
        )
    )
    res = await db.execute(stmt)
    items = list(res.scalars().all())

    now = datetime.utcnow()
    affected_request_ids = set()

    for it in items:
        it.order_status = "ORDERED"
        if it.ordered_at is None:
            it.ordered_at = now
        if getattr(it, "invoice_status", "PENDING") != "INVOICED":
            it.invoice_status = invoice_status
        affected_request_ids.add(it.request_id)

    # Cek & update status header PurchaseRequest
    for req_id in affected_request_ids:
        await _sync_parent_request_order_status(db, req_id)

    await db.commit()

    reloaded_reqs: list[PurchaseRequest] = []
    for req_id in affected_request_ids:
        fresh_req = await get_purchase_request_by_id(db, req_id)
        if fresh_req:
            reloaded_reqs.append(fresh_req)

    # Sinkronkan pesan Telegram Topic Request Belanja (status dipesan + button Cek Barang)
    try:
        from app.services.purchase_request_alert_service import notify_purchasing_ordered
        sup_names = {it.supplier_name for it in items if it.supplier_name and it.supplier_name != "-"}
        sup_label = ", ".join(sup_names) if len(sup_names) == 1 else None
        await notify_purchasing_ordered(
            items, supplier_name=sup_label, actor=actor, reqs=reloaded_reqs, db=db
        )
        for req_obj in reloaded_reqs:
            await _persist_tg_tracking(db, req_obj)
    except Exception as alert_err:
        logger.warning("Gagal mengirim notifikasi pembelian belanja: %s", alert_err)

    return items


# ──────────────────────────────────────────────
# Modul Gudang: Pemeriksaan Fisik, Qty & Exp Date
# ──────────────────────────────────────────────

async def get_warehouse_incoming_items(
    db: AsyncSession,
    search: str | None = None,
) -> list[PurchaseRequestItem]:
    """
    Daftar item belanjaan yang sedang dalam status ORDERED (menunggu kedatangan fisik di gudang).
    """
    stmt = (
        select(PurchaseRequestItem)
        .join(PurchaseRequest, PurchaseRequestItem.request_id == PurchaseRequest.id)
        .options(
            selectinload(PurchaseRequestItem.request),
            selectinload(PurchaseRequestItem.supplier),
            selectinload(PurchaseRequestItem.expense),
        )
        .where(
            or_(
                PurchaseRequestItem.order_status == "ORDERED",
                PurchaseRequest.status == "ORDERED",
            )
        )
        .order_by(desc(PurchaseRequestItem.ordered_at), PurchaseRequestItem.id.asc())
    )
    if search and search.strip():
        term = f"%{search.strip().lower()}%"
        stmt = stmt.where(
            or_(
                func.lower(PurchaseRequestItem.item_name).like(term),
                func.lower(PurchaseRequestItem.supplier_name).like(term),
            )
        )
    res = await db.execute(stmt)
    return list(res.scalars().all())


async def receive_warehouse_item(
    db: AsyncSession,
    item_id: int,
    qty_received: Decimal | float,
    expired_date: date | None = None,
    received_by: str = "Gudang",
    receiving_notes: str = "-",
) -> PurchaseRequestItem | None:
    """
    Pemeriksaan fisik oleh Bagian Gudang:
    1. Mencatat Qty Diterima
    2. Menghitung status kesesuaian:
       - Sesuai jika qty_received == item.qty
       - Kurang jika qty_received < item.qty
       - Lebih jika qty_received > item.qty
    3. Mencatat Tanggal Expired (Tgl Exp)
    4. Catatan kondisi barang
    """
    res = await db.execute(
        select(PurchaseRequestItem)
        .options(
            selectinload(PurchaseRequestItem.request),
            selectinload(PurchaseRequestItem.supplier),
            selectinload(PurchaseRequestItem.expense),
        )
        .where(PurchaseRequestItem.id == item_id)
    )
    item = res.scalar_one_or_none()
    if not item:
        return None

    clean_qty = Decimal(str(qty_received))
    item.qty_received = clean_qty
    item.expired_date = expired_date
    item.received_by = received_by or "Gudang"
    item.received_at = datetime.utcnow()
    item.receiving_notes = receiving_notes.strip() if receiving_notes else "-"

    # Evaluasi status kesesuaian fisik (bandingkan terhadap qty invoice jika sudah ada, atau qty PO)
    baseline_qty = item.invoiced_qty if (item.invoiced_qty is not None and item.invoiced_qty > 0) else item.qty
    if clean_qty == baseline_qty:
        item.receiving_status = "SESUAI"
    elif clean_qty < baseline_qty:
        item.receiving_status = "KURANG"
    else:
        item.receiving_status = "LEBIH"

    # Sinkronkan status header PurchaseRequest (FULFILLED hanya jika seluruh item aktif
    # sudah diterima Gudang DAN memiliki invoice Purchasing)
    req = await sync_purchase_request_lifecycle_status(db, item.request_id)
    all_received = bool(req and req.status in ("RECEIVED", "FULFILLED"))

    try:
        from app.services.inventory_service import sync_pr_item_warehouse_receipt
        await sync_pr_item_warehouse_receipt(db, item, actor=received_by or "Gudang")
    except Exception as inv_err:
        logger.warning("Gagal menyinkronkan penerimaan gudang ke ledger stok: %s", inv_err)

    await db.commit()
    item = await _get_item_with_request(db, item.id) or item
    fresh_req = await get_purchase_request_by_id(db, item.request_id)

    # Update pesan Telegram Topic Request Belanja dengan hasil cek gudang
    try:
        from app.services.purchase_request_alert_service import notify_warehouse_received
        await notify_warehouse_received(
            item, actor=received_by, all_received=all_received, req=fresh_req, db=db
        )
        await _persist_tg_tracking(db, fresh_req)
    except Exception as alert_err:
        logger.warning("Gagal mengirim notifikasi penerimaan barang ke Telegram: %s", alert_err)

    return item


async def delete_purchase_request(
    db: AsyncSession,
    request_id: int,
    actor: str = "Admin / Staf",
) -> bool:
    """Hapus pengajuan belanja."""
    req = await get_purchase_request_by_id(db, request_id)
    if not req:
        return False

    was_draft = req.status == "DRAFT"
    req_number = req.request_number or f"REQ-{req.id}"
    title = req.title or "Request Belanja"
    requester_name = req.requester_name or "-"
    owner_tg_messages = req.owner_tg_messages
    topic_tg_chat_id = req.topic_tg_chat_id
    topic_tg_message_id = req.topic_tg_message_id
    items_summary = [
        f"{it.item_name} ({float(it.qty):g} {it.unit})"
        for it in (req.items or [])
    ] or ([f"{req.item_name} ({float(req.qty):g} {req.unit})"] if req.item_name else [])

    try:
        from app.services.inventory_service import reverse_movements_by_ref
        for it in (req.items or []):
            await reverse_movements_by_ref(
                db,
                ref_type="pr_item",
                ref_id=it.id,
                reversal_date=req.request_date,
                actor=actor,
                reason=f"Hapus request belanja {req_number}",
            )
    except Exception as inv_err:
        logger.warning("Gagal membalik ledger stok saat hapus request belanja: %s", inv_err)

    await db.delete(req)
    await db.commit()

    if not was_draft:
        try:
            from app.services.purchase_request_alert_service import notify_purchase_request_deleted
            await notify_purchase_request_deleted(
                req_number=req_number,
                title=title,
                requester_name=requester_name,
                items_summary=items_summary,
                actor=actor,
                owner_tg_messages=owner_tg_messages,
                topic_tg_chat_id=topic_tg_chat_id,
                topic_tg_message_id=topic_tg_message_id,
            )
        except Exception as alert_err:
            logger.warning("Gagal mengirim notifikasi penghapusan request belanja: %s", alert_err)
    return True


async def fulfill_purchase_request(
    db: AsyncSession,
    request_id: int,
    expense_id: int | None = None,
    actor: str = "Purchasing / Admin",
) -> PurchaseRequest | None:
    """
    Tandai pengajuan belanja telah terpenuhi/selesai (FULFILLED).
    Wajib memiliki invoice/expense tertaut untuk seluruh item aktif.
    """
    req = await get_purchase_request_by_id(db, request_id)
    if not req:
        return None
    if req.status == "DRAFT":
        raise ValueError("Pengajuan masih berstatus Draft dan belum diproses.")

    active_items = [i for i in (req.items or []) if (i.order_status or "PENDING") != "CANCELLED"]
    if expense_id is not None:
        exp_obj = await db.get(Expense, expense_id)
        if not exp_obj:
            raise ValueError(f"Pengeluaran #{expense_id} tidak ditemukan.")
        for it in active_items:
            if it.expense_id is None:
                it.expense_id = exp_obj.id
            if getattr(it, "invoice_status", "PENDING") != "INVOICED":
                it.invoice_status = "INVOICED"
            if it.order_status != "ORDERED":
                it.order_status = "ORDERED"
                it.ordered_at = it.ordered_at or datetime.utcnow()
        req.expense_id = req.expense_id or exp_obj.id
        if exp_obj.purchase_request_id is None:
            exp_obj.purchase_request_id = req.id
    elif active_items:
        missing_inv = [
            i.item_name
            for i in active_items
            if i.expense_id is None or getattr(i, "invoice_status", "PENDING") != "INVOICED"
        ]
        if missing_inv:
            preview = ", ".join(missing_inv[:3])
            suffix = f" (+{len(missing_inv) - 3} lainnya)" if len(missing_inv) > 3 else ""
            raise ValueError(
                f"Request belum dapat ditandai selesai karena masih ada item tanpa invoice: {preview}{suffix}."
            )
    elif req.expense_id is None:
        raise ValueError("Request belanja wajib tertaut invoice/pengeluaran sebelum ditandai selesai.")

    req.status = "FULFILLED"
    req.expense_id = req.expense_id or expense_id
    req.fulfilled_at = datetime.utcnow()
    await db.commit()

    fresh_req = await get_purchase_request_by_id(db, req.id) or req
    try:
        from app.services.purchase_request_alert_service import notify_purchase_request_fulfilled
        source_note = f"Tertaut dengan pengeluaran ID #{expense_id}" if expense_id else None
        await notify_purchase_request_fulfilled(fresh_req, actor=actor, source_note=source_note, db=db)
        await _persist_tg_tracking(db, fresh_req)
    except Exception as alert_err:
        logger.warning("Gagal mengirim notifikasi request belanja terpenuhi: %s", alert_err)
    return fresh_req


async def get_purchase_request_stats(db: AsyncSession) -> dict:
    """Statistik ringkas pengajuan belanja untuk dashboard & bot."""
    from app.services.purchase_request_alert_service import (
        build_topic_telegram_link,
        resolve_target_chat_and_thread,
    )

    tg_chat_id, tg_thread_id = await resolve_target_chat_and_thread(db)
    tg_topic_url = build_topic_telegram_link(tg_chat_id, tg_thread_id)

    q = select(
        func.count(PurchaseRequest.id).label("total"),
        func.count(func.nullif(PurchaseRequest.status != "DRAFT", True)).label("draft"),
        func.count(func.nullif(PurchaseRequest.status != "PENDING", True)).label("pending"),
        func.count(func.nullif(PurchaseRequest.status != "APPROVED", True)).label("approved"),
        func.count(func.nullif(PurchaseRequest.status != "ORDERED", True)).label("ordered"),
        func.count(func.nullif(PurchaseRequest.status != "RECEIVED", True)).label("received"),
        func.count(func.nullif(PurchaseRequest.status != "FULFILLED", True)).label("fulfilled"),
        func.count(func.nullif(PurchaseRequest.status != "REJECTED", True)).label("rejected"),
        func.count(
            func.nullif(
                and_(PurchaseRequest.status == "PENDING", PurchaseRequest.urgency == "URGENT"),
                False,
            )
        ).label("urgent_pending"),
    )
    res = await db.execute(q)
    row = res.one_or_none()
    if not row:
        return {
            "total": 0,
            "draft": 0,
            "pending": 0,
            "approved": 0,
            "ordered": 0,
            "received": 0,
            "fulfilled": 0,
            "rejected": 0,
            "urgent_pending": 0,
            "telegram_topic_url": tg_topic_url,
        }

    return {
        "total": row.total or 0,
        "draft": getattr(row, "draft", 0) or 0,
        "pending": row.pending or 0,
        "approved": row.approved or 0,
        "ordered": getattr(row, "ordered", 0) or 0,
        "received": getattr(row, "received", 0) or 0,
        "fulfilled": row.fulfilled or 0,
        "rejected": row.rejected or 0,
        "urgent_pending": row.urgent_pending or 0,
        "telegram_topic_url": tg_topic_url,
    }


async def auto_match_and_fulfill(
    db: AsyncSession, expense: Expense, *, commit: bool = True
) -> list[PurchaseRequest]:
    """
    Otomatis cari item pengajuan belanja yang cocok (prioritas kode REQ-..., lalu nama barang)
    dan tautkan dengan pengeluaran baru. Header request hanya ditandai FULFILLED jika
    seluruh item aktif pada request tersebut sudah memiliki invoice/expense.
    """
    import re

    if not expense.item_name:
        return []

    explicit_req_nums: set[str] = set()
    for text_src in (getattr(expense, "notes", None), getattr(expense, "invoice_number", None)):
        if text_src:
            for m in re.findall(r"\bREQ-(?:\d{8}-)?\d+\b", str(text_src), flags=re.IGNORECASE):
                explicit_req_nums.add(m.upper())

    stmt = (
        select(PurchaseRequest)
        .options(selectinload(PurchaseRequest.items))
        .where(
            PurchaseRequest.status.in_(["APPROVED", "PARTIAL_ORDERED", "ORDERED", "RECEIVED"]),
        )
        .order_by(PurchaseRequest.request_date.asc())
    )
    if getattr(expense, "purchase_request_id", None):
        stmt = stmt.where(PurchaseRequest.id == expense.purchase_request_id)
    elif explicit_req_nums:
        stmt = stmt.where(func.upper(PurchaseRequest.request_number).in_(list(explicit_req_nums)))

    res = await db.execute(stmt)
    active_requests = res.scalars().all()

    item_name_clean = expense.item_name.strip().lower()
    matched: list[PurchaseRequest] = []
    fulfilled_reqs: list[PurchaseRequest] = []

    for req in active_requests:
        matched_item: PurchaseRequestItem | None = None
        target_po_item_id = getattr(expense, "purchase_request_item_id", None)
        for it in req.items:
            if (it.order_status or "PENDING") == "CANCELLED":
                continue
            if it.expense_id is not None:
                continue
            if target_po_item_id and it.id == target_po_item_id:
                matched_item = it
                break
            it_name = it.item_name.strip().lower()
            if it_name == item_name_clean or (len(it_name) > 3 and it_name in item_name_clean):
                matched_item = it
                break

        req_name = (req.item_name or "").strip().lower()
        if matched_item is not None:
            matched_item.expense_id = expense.id
            matched_item.invoice_status = "INVOICED"
            matched_item.invoiced_qty = expense.qty
            matched_item.actual_unit_price = expense.unit_price
            if getattr(expense, "invoice_proof_url", None):
                matched_item.invoice_proof_url = expense.invoice_proof_url
                matched_item.invoice_proof_name = expense.invoice_proof_name
            if getattr(expense, "purchase_request_id", None) is None:
                expense.purchase_request_id = req.id
            if getattr(expense, "purchase_request_item_id", None) is None:
                expense.purchase_request_item_id = matched_item.id
            if req.expense_id is None:
                req.expense_id = expense.id

            active_items = [i for i in req.items if (i.order_status or "PENDING") != "CANCELLED"]
            all_invoiced = all(i.expense_id is not None for i in active_items)
            all_received = all((i.receiving_status or "PENDING") != "PENDING" for i in active_items)
            # Pertahankan kompatibilitas single-item auto-fulfill atau saat semua item telah beres
            if all_invoiced and (len(active_items) == 1 or all_received):
                req.status = "FULFILLED"
                req.fulfilled_at = datetime.utcnow()
                fulfilled_reqs.append(req)
            matched.append(req)
        elif not req.items and req.expense_id is None and req_name == item_name_clean:
            req.status = "FULFILLED"
            req.expense_id = expense.id
            req.fulfilled_at = datetime.utcnow()
            if getattr(expense, "purchase_request_id", None) is None:
                expense.purchase_request_id = req.id
            matched.append(req)
            fulfilled_reqs.append(req)

    if matched:
        if commit:
            await db.commit()
        else:
            await db.flush()
        try:
            from app.services.purchase_request_alert_service import (
                notify_purchase_request_fulfilled,
                sync_purchase_request_topic_message,
            )
            for req in matched:
                if req in fulfilled_reqs:
                    await notify_purchase_request_fulfilled(
                        req,
                        actor="Sistem (Otomatis dari Pengeluaran)",
                        source_note=f"Cocok dengan pencatatan: {expense.item_name}",
                        db=db,
                    )
                else:
                    await sync_purchase_request_topic_message(
                        req,
                        event_note=f"Invoice tertaut untuk item: {expense.item_name}",
                        actor="Sistem (Otomatis dari Pengeluaran)",
                        db=db,
                    )
                if commit:
                    await _persist_tg_tracking(db, req)
                else:
                    await db.flush()
        except Exception as alert_err:
            logger.warning("Gagal mengirim notifikasi auto-fulfill request belanja: %s", alert_err)

    return matched
