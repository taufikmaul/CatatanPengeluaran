"""
app/services/expense_service.py — CRUD pengeluaran ke PostgreSQL
Port dari saveDataToSheet, checkDuplicateInSheet, generateReport, cekHargaTerakhir
"""
from datetime import datetime, date
from decimal import Decimal
from collections import defaultdict
from difflib import SequenceMatcher
import json
import logging
import re
import uuid
from typing import Any
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, func, and_, or_
from sqlalchemy.orm import selectinload
from app.models.expense import Expense
from app.models.expense_payment import ExpensePayment
from app.models.bank_account import BankAccount
from app.models.user import User
from app.models.expense_log import ExpenseLog
from app.utils.formatters import parse_due_date
from app.utils.transfer_helpers import parse_transfer_datetime, validate_safe_proof_url

logger = logging.getLogger(__name__)


def is_paid_status(status: str | None) -> bool:
    """True hanya jika status pembayaran tepat 'Lunas'."""
    return (status or "").strip().lower() == "lunas"


def is_dp_status(status: str | None) -> bool:
    """True jika status pembayaran menandakan DP / cicilan sebagian."""
    st = (status or "").strip().lower()
    return any(k in st for k in ("dp", "sebagian", "partial"))


def is_unpaid_or_dp_status(status: str | None) -> bool:
    """True jika tagihan masih memiliki kewajiban pembayaran (Belum Lunas atau DP)."""
    st = (status or "").strip().lower()
    if st == "lunas":
        return False
    return any(k in st for k in ("belum", "hutang", "tempo", "dp", "sebagian", "partial"))


def get_expense_payment_breakdown(e: Expense) -> tuple[float, float, float, float]:
    """Kembalikan (total_price, paid_amount, remaining_amount, progress_pct)."""
    total = max(0.0, float(e.total_price or 0))
    if is_paid_status(e.pay_status):
        return total, total, 0.0, 100.0 if total > 0 else 0.0
    raw_paid = max(0.0, float(getattr(e, "paid_amount", 0) or 0))
    paid = min(total, raw_paid)
    remaining = max(0.0, total - paid)
    pct = round((paid / total) * 100, 1) if total > 0 else 0.0
    return total, paid, remaining, pct


def unpaid_status_clause():
    """SQLAlchemy filter untuk seluruh status yang masih memiliki sisa tagihan."""
    return or_(
        Expense.pay_status.ilike("%belum%"),
        Expense.pay_status.ilike("%hutang%"),
        Expense.pay_status.ilike("%tempo%"),
        Expense.pay_status.ilike("%dp%"),
        Expense.pay_status.ilike("%sebagian%"),
        Expense.pay_status.ilike("%partial%"),
    )


async def _resolve_account_for_expense_payment(
    db: AsyncSession,
    preferred_id: int | None,
    pay_method: str | None,
    expense_bank_id: int | None = None,
) -> int | None:
    """
    Tentukan bank_account_id yang tepat untuk pencatatan transaksi/pembayaran:
    1. Prioritas 1: preferred_id (yang dipilih user di form/modal)
    2. Prioritas 2: expense_bank_id (rekening parent expense jika ada)
    3. Prioritas 3: pemetaan channel_mappings berdasarkan pay_method
    4. Prioritas 4: rekening default aktif
    """
    if preferred_id is not None:
        return preferred_id
    if expense_bank_id is not None:
        return expense_bank_id
    try:
        from app.services.bank_account_service import build_channel_account_map, resolve_bank_account_for_tx
        ch_map, def_acc = await build_channel_account_map(db)
        acc_id, _ = resolve_bank_account_for_tx(pay_method or "Tunai", "", ch_map, def_acc)
        return acc_id
    except Exception:
        return None


async def record_expense_log(
    db: AsyncSession,
    expense_id: int | None,
    action: str,
    actor: str = "system",
    details: dict | str | None = None,
    *,
    entity_type: str = "expense",
    entity_id: int | None = None,
) -> ExpenseLog:
    """
    Catat log aksi / riwayat perubahan pada data belanja atau pemindahan rekening.
    Action: CREATE, UPDATE, DELETE, STATUS_CHANGE, TRANSFER_CREATE, TRANSFER_UPDATE, TRANSFER_DELETE
    Actor: telegram:<id>, dashboard:admin, dashboard:admin_input, import:csv, sync:sheets, system
    """
    details_str = json.dumps(details, default=str) if isinstance(details, dict) else (details or "")
    resolved_entity_type = (entity_type or "expense").strip() or "expense"
    resolved_entity_id = entity_id if entity_id is not None else expense_id
    log_entry = ExpenseLog(
        expense_id=expense_id,
        entity_type=resolved_entity_type,
        entity_id=resolved_entity_id,
        action=action.upper(),
        actor=actor,
        details=details_str,
    )
    db.add(log_entry)
    return log_entry


def _to_dec_or_none(val: Any) -> Decimal | None:
    if val is None or val == "":
        return None
    try:
        return Decimal(str(val))
    except Exception:
        return None


async def save_expenses(
    db: AsyncSession,
    items: list[dict],
    msg_link: str = "Private Chat",
    user_id: int | None = None,
    actor: str | None = None,
    allow_zero: bool = True,
    allow_draft_warning: bool = True,
) -> list[Expense]:
    """
    Simpan list item pengeluaran ke Postgres.
    Port dari saveDataToSheet di GAS + auto-match ke MasterItem baku.
    """
    from app.services.master_item_service import match_and_normalize_extracted_items

    await match_and_normalize_extracted_items(db, items, allow_draft_warning=allow_draft_warning)

    saved = []
    today = date.today()

    for item in items:
        qty = Decimal(str(item.get("qty") or 1))
        unit_price = Decimal(str(item.get("harga_satuan") or 0))
        shipping_fee = Decimal(str(item.get("ongkir") or item.get("shipping_fee") or 0))
        tax = Decimal(str(item.get("tax") or item.get("pajak") or 0))
        other_fee = Decimal(str(item.get("biaya_lainnya") or item.get("other_fee") or 0))
        discount = Decimal(str(item.get("diskon") or item.get("discount") or 0))

        raw_tot = item.get("total_harga") if item.get("total_harga") is not None else item.get("total_price")
        if raw_tot is not None:
            total_price = Decimal(str(raw_tot))
        else:
            total_price = (qty * unit_price) + shipping_fee + tax + other_fee - discount

        # Jangan simpan pengeluaran minus atau 0 (jika allow_zero=False)
        if total_price < 0 or (total_price == 0 and not allow_zero):
            continue

        # Parse tanggal dengan memprioritaskan tanggal pemesanan jika tersedia
        raw_date = (
            item.get("tanggal_pemesanan")
            or item.get("waktu_pesanan")
            or item.get("order_date")
            or item.get("tanggal")
            or str(today)
        )
        try:
            expense_date = date.fromisoformat(str(raw_date)[:10])
        except (ValueError, TypeError):
            expense_date = today

        from app.services.accounting_lock_service import ensure_period_open
        await ensure_period_open(db, expense_date)

        is_reimb = bool(item.get("is_reimbursement", False))
        ket = str(item.get("keterangan", ""))
        brg = str(item.get("barang", ""))
        if any(w in ket.lower() or w in brg.lower() for w in ("reimburse", "rembes", "ditalangi", "talangan")):
            is_reimb = True

        inv_num = item.get("no_invoice") or item.get("invoice_number") or item.get("no_nota") or "-"

        # Resolusi data khusus Tukar Cash & Ongkir
        item_cat = (item.get("kategori") or item.get("category") or "").strip()
        item_raw_name = (item.get("barang") or item.get("item_name") or "Barang").strip()
        is_tukar = (
            item_cat.lower() == "tukar cash"
            or "tukar cash" in item_raw_name.lower()
            or "tarik tunai" in item_raw_name.lower()
        )
        is_ongk = (
            item_cat.lower() == "ongkir"
            or item_raw_name.lower().startswith("ongkir")
        )

        sup_id = item.get("supplier_id")
        sup_name = item.get("toko_supplier") or item.get("supplier") or "-"

        if is_tukar:
            item_cat = "Tukar Cash"
            sup_name = "-"
            sup_id = None
            pay_method = "Tunai"
            master_item_id = None
        elif is_ongk:
            item_cat = "Ongkir"
            master_item_id = None
            pay_method = item.get("metode_bayar") or item.get("pay_method") or "Tunai"
            # Ongkir by default BUKAN talangan, kecuali ada kata kunci eksplisit
            has_reimb_keyword = any(
                w in ket.lower() or w in brg.lower() for w in ("reimburse", "rembes", "ditalangi", "talangan")
            )
            if not has_reimb_keyword:
                is_reimb = False
            # Resolusi master kurir (supplier_type='kurir')
            if not sup_id and sup_name and str(sup_name).strip() not in ("-", "None", ""):
                from app.services.supplier_service import get_or_create_supplier_by_name
                courier_obj = await get_or_create_supplier_by_name(
                    db, str(sup_name), auto_create=True, supplier_type="kurir"
                )
                if courier_obj:
                    sup_id = courier_obj.id
                    sup_name = courier_obj.name
            elif sup_id and (not sup_name or sup_name == "-"):
                from app.models.supplier import Supplier
                s_obj = await db.get(Supplier, sup_id)
                if s_obj:
                    sup_name = s_obj.name
        else:
            item_cat = item_cat or "Operasional"
            pay_method = item.get("metode_bayar") or item.get("pay_method") or "Tunai"
            master_item_id = item.get("master_item_id")
            # Resolusi master supplier (toko/vendor) hanya untuk belanja reguler
            if not sup_id and sup_name and str(sup_name).strip() not in ("-", "None", ""):
                from app.services.supplier_service import get_or_create_supplier_by_name
                supplier_obj = await get_or_create_supplier_by_name(db, str(sup_name), auto_create=True)
                if supplier_obj:
                    sup_id = supplier_obj.id
                    sup_name = supplier_obj.name
            elif sup_id and (not sup_name or sup_name == "-"):
                from app.models.supplier import Supplier
                s_obj = await db.get(Supplier, sup_id)
                if s_obj:
                    sup_name = s_obj.name

        from app.services.master_data_service import normalize_payment_method_name
        pay_method = normalize_payment_method_name(pay_method)

        raw_stat = str(item.get("status_pembayaran") or item.get("pay_status") or "").strip().lower()
        if raw_stat in ("belum lunas", "hutang", "tempo", "unpaid"):
            resolved_pay_status = "Belum Lunas"
        elif pay_method == "COD":
            notes_clean = str(item.get("keterangan") or item.get("notes") or "").lower()
            is_explicit_paid = any(k in notes_clean for k in ("sudah lunas", "sudah dibayar", "lunas kasir", "sudah bayar"))
            if is_explicit_paid or raw_stat == "lunas":
                resolved_pay_status = "Lunas"
            else:
                resolved_pay_status = "Belum Lunas"
        else:
            resolved_pay_status = "Lunas"

        raw_due = item.get("jatuh_tempo") or item.get("due_date") or "-"
        parsed_due = parse_due_date(raw_due)
        normalized_due = parsed_due.isoformat() if parsed_due else (str(raw_due).strip() or "-")

        expense = Expense(
            expense_date=expense_date,
            supplier=sup_name,
            supplier_id=sup_id,
            item_name=item_raw_name,
            qty=qty if qty > 0 else Decimal("1"),
            unit=(item.get("satuan") or item.get("unit") or "Pcs").strip() or "Pcs",
            category=item_cat,
            unit_price=unit_price,
            shipping_fee=shipping_fee,
            tax=tax,
            other_fee=other_fee,
            discount=discount,
            total_price=total_price,
            pay_method=pay_method,
            pay_status=resolved_pay_status,
            due_date=normalized_due,
            notes=item.get("keterangan") or item.get("notes") or "-",
            is_reimbursement=is_reimb,
            invoice_number=str(inv_num),
            invoice_group_id=item.get("invoice_group_id"),
            invoice_proof_url=item.get("invoice_proof_url"),
            invoice_proof_name=item.get("invoice_proof_name"),
            purchase_request_id=item.get("purchase_request_id"),
            purchase_request_item_id=item.get("purchase_request_item_id"),
            msg_link=msg_link,
            user_id=user_id,
            master_item_id=master_item_id,
            packaging_id=item.get("packaging_id") if not is_tukar and not is_ongk else None,
            retail_qty=_to_dec_or_none(item.get("retail_qty")) if not is_tukar and not is_ongk else None,
            retail_unit=item.get("retail_unit") if not is_tukar and not is_ongk else None,
            base_qty=_to_dec_or_none(item.get("base_qty")) if not is_tukar and not is_ongk else None,
            base_unit=item.get("base_unit") if not is_tukar and not is_ongk else None,
            base_unit_price=_to_dec_or_none(item.get("base_unit_price")) if not is_tukar and not is_ongk else None,
            review_status=item.get("review_status") or "CONFIRMED",
            review_warning=item.get("review_warning"),
            bank_account_id=item.get("bank_account_id"),
            sheets_synced=False,
        )
        db.add(expense)
        saved.append(expense)

    _assign_batch_invoice_group_ids(saved, include_ongkir=False)
    await db.flush()

    effective_actor = actor or (f"telegram:{user_id}" if user_id else "system")
    for exp in saved:
        is_cod = (exp.pay_method or "").strip().upper() == "COD" or "cod" in (exp.notes or "").lower()
        if is_dp_status(exp.pay_status) and float(exp.paid_amount or 0) > 0:
            target_acc = await _resolve_account_for_expense_payment(
                db, exp.bank_account_id, exp.pay_method or "Transfer", exp.bank_account_id
            )
            if exp.bank_account_id is None and target_acc is not None:
                exp.bank_account_id = target_acc
            db.add(
                ExpensePayment(
                    expense_id=exp.id,
                    payment_type="dp",
                    amount=exp.paid_amount,
                    dp_percent=exp.dp_percent,
                    payment_date=exp.expense_date or date.today(),
                    pay_method=exp.pay_method or "Transfer",
                    bank_account_id=target_acc,
                    notes="Pembayaran DP awal",
                    actor=effective_actor,
                )
            )
        elif is_paid_status(exp.pay_status) and is_cod:
            # Transaksi COD yang langsung lunas saat dicatat
            cod_note = exp.notes if exp.notes and exp.notes != "-" else "Pelunasan COD (Bayar di Kasir)"
            target_acc = await _resolve_account_for_expense_payment(
                db, exp.bank_account_id, exp.pay_method or "Tunai", exp.bank_account_id
            )
            if exp.bank_account_id is None and target_acc is not None:
                exp.bank_account_id = target_acc
            db.add(
                ExpensePayment(
                    expense_id=exp.id,
                    payment_type="settlement",
                    amount=exp.total_price,
                    payment_date=exp.expense_date or date.today(),
                    pay_method=exp.pay_method or "Tunai",
                    bank_account_id=target_acc,
                    notes=cod_note,
                    actor=effective_actor,
                )
            )
        elif exp.is_reimbursement and exp.reimbursed_at is not None:
            user_label = exp.user.name if getattr(exp, "user", None) and exp.user and exp.user.name else "karyawan"
            target_acc = await _resolve_account_for_expense_payment(
                db, exp.bank_account_id, "Transfer", exp.bank_account_id
            )
            if exp.bank_account_id is None and target_acc is not None:
                exp.bank_account_id = target_acc
            db.add(
                ExpensePayment(
                    expense_id=exp.id,
                    payment_type="reimbursement",
                    amount=exp.total_price,
                    payment_date=exp.reimbursed_at.date() if hasattr(exp.reimbursed_at, "date") else date.today(),
                    pay_method="Transfer",
                    bank_account_id=target_acc,
                    notes=f"Penggantian uang talangan kepada {user_label}",
                    actor=effective_actor,
                )
            )
    for idx, exp in enumerate(saved):
        await record_expense_log(
            db,
            expense_id=exp.id,
            action="CREATE",
            actor=effective_actor,
            details={
                "item_name": exp.item_name,
                "total_price": float(exp.total_price),
                "supplier": exp.supplier,
                "expense_date": str(exp.expense_date),
                "category": exp.category,
                "pay_status": exp.pay_status,
                "msg_link": exp.msg_link,
            },
        )
        src_item = items[idx] if idx < len(items) else {}
        exp_cat_l = (exp.category or "").strip().lower()
        if exp_cat_l == "asset":
            from app.services.asset_service import sync_expense_to_fixed_assets
            await sync_expense_to_fixed_assets(
                db,
                exp,
                actor=effective_actor,
                warranty_months=src_item.get("warranty_months"),
                useful_life_months=src_item.get("useful_life_months"),
                location=src_item.get("location"),
            )
        elif exp_cat_l == "maintenance" and src_item.get("asset_id"):
            from app.services.asset_service import add_asset_maintenance
            await add_asset_maintenance(
                db,
                asset_id=int(src_item["asset_id"]),
                maintenance_date=exp.expense_date,
                maintenance_type=src_item.get("maintenance_type") or "Perbaikan",
                vendor_name=exp.supplier or "-",
                cost=exp.total_price,
                description=f"{exp.item_name} — {exp.notes}" if exp.notes and exp.notes != "-" else exp.item_name,
                next_service_date=src_item.get("next_service_date"),
                expense_id=exp.id,
                create_expense=False,
                actor=effective_actor,
            )

    await db.flush()

    from app.services.purchase_request_service import auto_match_and_fulfill
    for exp in saved:
        try:
            async with db.begin_nested():
                await auto_match_and_fulfill(db, exp, commit=False)
        except Exception as e:
            # Gunakan SAVEPOINT agar kegagalan opsional tidak merusak transaksi Postgres utama
            logger.warning("auto_match_and_fulfill dilewati untuk expense #%s: %s", exp.id, e)

    from app.services.inventory_service import sync_expense_inventory_effect
    for exp in saved:
        try:
            async with db.begin_nested():
                await sync_expense_inventory_effect(db, exp, actor=effective_actor)
                await db.flush()
        except Exception as e:
            logger.warning("sync_expense_inventory_effect dilewati untuk expense #%s: %s", exp.id, e)

    return saved


def _normalize_name_units(text: str) -> str:
    s = text.lower()
    # Normalisasi satuan ukuran dan singkatan belanja umum
    s = re.sub(r"\b(liter|ltr|lt)\b", "l", s)
    s = re.sub(r"\b(kilogram|kilo)\b", "kg", s)
    s = re.sub(r"\b(gram|gr)\b", "g", s)
    s = re.sub(r"\b(pieces|piece|pcs|pc)\b", "pcs", s)
    s = re.sub(r"\b(bungkus|bks)\b", "bks", s)
    s = re.sub(r"\b(botol|btl)\b", "btl", s)
    s = re.sub(r"\b(karton|ktn|ctn)\b", "ctn", s)
    s = re.sub(r"\b(dus|kardus)\b", "dus", s)
    s = re.sub(r"\b(sachet|sct)\b", "sct", s)
    # Satukan angka dan satuan (mis. 2 l -> 2l, 500 g -> 500g)
    s = re.sub(r"(\d+)\s+(l|kg|g|pcs|bks|btl|ctn|dus|sct)\b", r"\1\2", s)
    return s


def calculate_name_similarity(name_a: str, name_b: str) -> float:
    """
    Hitung tingkat kemiripan teks antara dua nama barang (0.0 sampai 1.0).
    Mendukung perbandingan teks langsung, normalisasi karakter non-alfanumerik,
    normalisasi satuan standar, dan perbandingan token yang diurutkan (token sort).
    """
    if not name_a or not name_b:
        return 0.0
    s_a = re.sub(r"\s+", " ", name_a.strip().lower())
    s_b = re.sub(r"\s+", " ", name_b.strip().lower())
    if s_a == s_b:
        return 1.0

    direct_ratio = SequenceMatcher(None, s_a, s_b).ratio()

    # Normalisasi tanda baca
    clean_a = re.sub(r"[^\w\s]", "", s_a)
    clean_b = re.sub(r"[^\w\s]", "", s_b)
    clean_ratio = SequenceMatcher(None, clean_a, clean_b).ratio() if clean_a and clean_b else 0.0

    # Normalisasi satuan & singkatan umum
    unit_norm_a = _normalize_name_units(clean_a)
    unit_norm_b = _normalize_name_units(clean_b)
    unit_ratio = SequenceMatcher(None, unit_norm_a, unit_norm_b).ratio() if unit_norm_a and unit_norm_b else 0.0

    # Token-sort comparison (menangani perbedaan urutan kata)
    toks_a = " ".join(sorted(unit_norm_a.split()))
    toks_b = " ".join(sorted(unit_norm_b.split()))
    tok_ratio = SequenceMatcher(None, toks_a, toks_b).ratio() if toks_a and toks_b else 0.0

    best = max(direct_ratio, clean_ratio, unit_ratio, tok_ratio)
    return round(best, 4)


def expense_to_dict(e: Expense) -> dict:
    """Konversi instance Expense ke format dict response standar."""
    user_name = None
    if getattr(e, "user", None) and e.user and e.user.name:
        user_name = e.user.name
    elif getattr(e, "user_id", None):
        user_name = f"User #{e.user_id}"

    return {
        "id": e.id,
        "created_at": e.created_at,
        "expense_date": str(e.expense_date),
        "supplier": e.supplier or "-",
        "item_name": e.item_name or "-",
        "qty": float(e.qty or 1),
        "unit": getattr(e, "unit", "Pcs") or "Pcs",
        "category": e.category or "Operasional",
        "unit_price": float(e.unit_price or 0),
        "shipping_fee": float(e.shipping_fee or 0),
        "tax": float(e.tax or 0),
        "other_fee": float(e.other_fee or 0),
        "discount": float(e.discount or 0),
        "total_price": float(e.total_price or 0),
        "pay_method": e.pay_method or "Tunai",
        "pay_status": e.pay_status or "Lunas",
        "due_date": e.due_date or "-",
        "notes": e.notes or "-",
        "msg_link": e.msg_link or "Web Dashboard",
        "is_reimbursement": bool(e.is_reimbursement),
        "invoice_number": e.invoice_number or "-",
        "reimbursed_at": e.reimbursed_at,
        "user_id": e.user_id,
        "user_name": user_name,
        "master_item_id": getattr(e, "master_item_id", None),
        "bank_account_id": getattr(e, "bank_account_id", None),
        "reconciled_at": getattr(e, "reconciled_at", None),
        "reconciled_ref": getattr(e, "reconciled_ref", None),
        "sheets_synced": bool(e.sheets_synced),
    }


async def find_duplicate_expenses(
    db: AsyncSession,
    items: list[dict],
    lookback_rows: int = 50,
) -> list[dict]:
    """
    Cari duplikasi pengeluaran dan kembalikan rincian kecocokan:
    Return list of dict:
    [
        {
            "new_item": item,
            "existing_expense": existing, # instance of Expense
        }
    ]
    1. Memprioritaskan tanggal pemesanan (tanggal_pemesanan / order_date). Jika tanggal berbeda, bukan duplikat.
    2. Jika no_invoice ada pada kedua data dan berbeda, bukan duplikat. Jika sama, duplikat.
    3. Jika item_name tersedia, bandingkan nama barang (kemiripan >= 90% agar barang berbeda dari toko yang sama tidak terblokir).
    """
    result = await db.execute(
        select(Expense)
        .options(selectinload(Expense.user))
        .order_by(Expense.id.desc())
        .limit(lookback_rows)
    )
    recent = result.scalars().all()

    matches = []
    matched_existing_ids = set()

    for item in items:
        raw_date = str(
            item.get("tanggal_pemesanan")
            or item.get("waktu_pesanan")
            or item.get("order_date")
            or item.get("tanggal")
            or date.today().isoformat()
        )[:10]
        new_supplier = str(item.get("toko_supplier") or item.get("supplier") or "").strip().lower()
        new_item = str(item.get("barang") or item.get("item_name") or "").strip().lower()
        new_total = float(item.get("total_harga") if item.get("total_harga") is not None else (item.get("total_price") or 0))
        new_invoice = str(item.get("no_invoice") or item.get("invoice_number") or "").strip()

        if new_total <= 0:
            continue

        for existing in recent:
            if existing.id in matched_existing_ids:
                continue

            existing_date = str(existing.expense_date)
            existing_supplier = (existing.supplier or "").strip().lower()
            existing_item = (existing.item_name or "").strip().lower()
            existing_total = float(existing.total_price or 0)
            existing_invoice = (existing.invoice_number or "").strip()

            # Jika kedua data memiliki invoice valid yang berbeda, bukan duplikat
            if existing_invoice and existing_invoice != "-" and new_invoice and new_invoice != "-":
                if existing_invoice.lower() == new_invoice.lower():
                    matches.append({"new_item": item, "existing_expense": existing})
                    matched_existing_ids.add(existing.id)
                    break
                continue

            # Tanggal pemesanan harus sama persis
            if existing_date != raw_date:
                continue

            # Toko / supplier harus sama
            if existing_supplier != new_supplier:
                continue

            # Nominal harus sama
            if abs(existing_total - new_total) >= 1:
                continue

            # Jika nama barang tersedia pada kedua data, bandingkan nama barang (kemiripan >= 90%)
            if existing_item and new_item:
                sim = calculate_name_similarity(existing_item, new_item)
                if sim >= 0.90:
                    matches.append({"new_item": item, "existing_expense": existing})
                    matched_existing_ids.add(existing.id)
                    break
                continue

            matches.append({"new_item": item, "existing_expense": existing})
            matched_existing_ids.add(existing.id)
            break

    return matches


async def check_duplicate(
    db: AsyncSession,
    items: list[dict],
    lookback_rows: int = 50,
) -> bool:
    """
    Cek apakah transaksi ini sudah pernah dicatat.
    Kembalikan True jika ada duplikat, False jika tidak.
    """
    matches = await find_duplicate_expenses(db, items, lookback_rows=lookback_rows)
    return len(matches) > 0


async def audit_duplicate_expenses(
    db: AsyncSession,
    min_similarity: float = 0.90,
    month: int | None = None,
    year: int | None = None,
    category: str | None = None,
    limit: int = 150,
) -> dict:
    """
    Audit duplikasi data transaksi pengeluaran.
    Klasifikasi duplikat:
    1. Tanggal sama (expense_date sama)
    2. Nominal sama (total_price sama)
    3. Nama mirip >= 90% (atau min_similarity yang ditentukan, default 0.90)
    """
    # Filter awal cepat: hanya ambil tanggal & nominal yang memiliki kemunculan >= 2
    dup_keys_query = (
        select(Expense.expense_date, Expense.total_price)
        .where(Expense.total_price > 0)
    )

    if month and year:
        start = date(year, month, 1)
        end = date(year + 1, 1, 1) if month == 12 else date(year, month + 1, 1)
        dup_keys_query = dup_keys_query.where(and_(Expense.expense_date >= start, Expense.expense_date < end))
    elif year:
        start = date(year, 1, 1)
        end = date(year + 1, 1, 1)
        dup_keys_query = dup_keys_query.where(and_(Expense.expense_date >= start, Expense.expense_date < end))

    if category:
        dup_keys_query = dup_keys_query.where(Expense.category == category)

    dup_keys_query = (
        dup_keys_query
        .group_by(Expense.expense_date, Expense.total_price)
        .having(func.count(Expense.id) >= 2)
    )
    dup_keys_res = await db.execute(dup_keys_query)
    candidate_keys = dup_keys_res.all()

    if not candidate_keys:
        return {
            "total_duplicates": 0,
            "pairs": [],
            "total_potential_waste": 0.0,
            "duplicate_count": 0,
        }

    key_conditions = [
        and_(Expense.expense_date == row.expense_date, Expense.total_price == row.total_price)
        for row in candidate_keys
    ]

    query = (
        select(Expense)
        .options(selectinload(Expense.user))
        .where(or_(*key_conditions))
    )
    if category:
        query = query.where(Expense.category == category)

    query = query.order_by(Expense.expense_date.desc(), Expense.id.asc())
    result = await db.execute(query)
    expenses = result.scalars().all()

    # Kelompokkan pengeluaran berdasarkan (tanggal_str, nominal_bulat)
    buckets: dict[tuple[str, float], list[Expense]] = defaultdict(list)
    for exp in expenses:
        key = (str(exp.expense_date), round(float(exp.total_price or 0), 2))
        buckets[key].append(exp)

    pairs = []
    seen_duplicate_ids = set()
    total_potential_waste = 0.0

    for (d_str, nom_val), items in buckets.items():
        if len(items) < 2:
            continue

        n = len(items)
        for i in range(n):
            exp_a = items[i]
            for j in range(i + 1, n):
                exp_b = items[j]

                sim = calculate_name_similarity(exp_a.item_name, exp_b.item_name)
                if sim >= min_similarity:
                    # Tentukan rekomendasi data mana yang dipertahankan dan dihapus
                    if exp_a.sheets_synced and not exp_b.sheets_synced:
                        keep_id, delete_id = exp_a.id, exp_b.id
                    elif exp_b.sheets_synced and not exp_a.sheets_synced:
                        keep_id, delete_id = exp_b.id, exp_a.id
                    elif (exp_a.invoice_number and exp_a.invoice_number != "-") and not (exp_b.invoice_number and exp_b.invoice_number != "-"):
                        keep_id, delete_id = exp_a.id, exp_b.id
                    elif (exp_b.invoice_number and exp_b.invoice_number != "-") and not (exp_a.invoice_number and exp_a.invoice_number != "-"):
                        keep_id, delete_id = exp_b.id, exp_a.id
                    elif exp_a.id <= exp_b.id:
                        keep_id, delete_id = exp_a.id, exp_b.id
                    else:
                        keep_id, delete_id = exp_b.id, exp_a.id

                    sim_pct = int(round(sim * 100))
                    reason = (
                        f"Tanggal sama ({d_str}), nominal sama (Rp {nom_val:,.0f}), "
                        f"nama mirip {sim_pct}%"
                    )

                    pairs.append({
                        "expense_a": expense_to_dict(exp_a),
                        "expense_b": expense_to_dict(exp_b),
                        "similarity_score": sim,
                        "similarity_pct": sim_pct,
                        "expense_date": d_str,
                        "total_price": nom_val,
                        "reason": reason,
                        "suggested_keep_id": keep_id,
                        "suggested_delete_id": delete_id,
                    })

                    if delete_id not in seen_duplicate_ids:
                        seen_duplicate_ids.add(delete_id)
                        total_potential_waste += nom_val

                    if len(pairs) >= limit:
                        break
            if len(pairs) >= limit:
                break
        if len(pairs) >= limit:
            break

    return {
        "ok": True,
        "total_duplicates": len(pairs),
        "total_potential_waste": round(total_potential_waste, 2),
        "pairs": pairs,
    }


async def get_monthly_report(
    db: AsyncSession,
    year: int,
    month: int,
    month_end: int | None = None,
) -> dict:
    """
    Generate rekap bulan tertentu atau rentang multi-bulan (misal Jan - Feb, Jan - Jul).
    Port dari generateReport di GAS.
    Return dict dengan total_lunas, per_kategori, list_hutang.
    """
    m_end = month_end or month
    start_date = date(year, month, 1)
    if m_end == 12:
        end_date = date(year + 1, 1, 1)
    else:
        end_date = date(year, m_end + 1, 1)

    result = await db.execute(
        select(Expense).where(
            and_(
                Expense.expense_date >= start_date,
                Expense.expense_date < end_date,
            )
        )
    )
    expenses = result.scalars().all()

    total_lunas = 0.0
    total_tukar_cash = 0.0
    tukar_cash_count = 0
    total_ongkir = 0.0
    ongkir_count = 0
    ongkir_reimburse_count = 0
    ongkir_reimburse_total = 0.0
    ongkir_by_courier_map: dict[str, dict[str, Any]] = {}
    per_kategori: dict[str, float] = {}
    per_metode_bayar: dict[str, float] = {}
    list_hutang: list[dict] = []
    reimburse_pending_count = 0
    reimburse_pending_total = 0.0

    for e in expenses:
        nominal = float(e.total_price or 0)
        status = (e.pay_status or "").lower()
        kat = e.category or "Lainnya"
        item_l = (e.item_name or "").lower()
        sup_l = (e.supplier or "").lower()

        # Deteksi Tukar Cash (tarik tunai karyawan)
        is_tukar_cash = kat.lower() == "tukar cash" or "tukar cash" in item_l or "tarik tunai" in item_l
        if is_tukar_cash:
            total_tukar_cash += nominal
            tukar_cash_count += 1

        # Deteksi Ongkir & Kurir
        is_ongkir = (
            kat.lower() == "ongkir"
            or item_l.startswith("ongkir")
            or "ongkir" in item_l
            or any(k in sup_l for k in ("gosend", "gocar", "grabexpress", "lalamove", "maxim", "shopee express", "spx", "jne", "j&t", "sicepat", "anteraja"))
        )
        if is_ongkir and not is_tukar_cash:
            total_ongkir += nominal
            ongkir_count += 1
            if bool(e.is_reimbursement):
                ongkir_reimburse_count += 1
                ongkir_reimburse_total += nominal
            courier_label = (e.supplier or "Kurir Lainnya").strip() or "Kurir Lainnya"
            if courier_label == "-":
                courier_label = "Kurir Lainnya"
            c_key = courier_label.lower()
            if c_key not in ongkir_by_courier_map:
                ongkir_by_courier_map[c_key] = {
                    "courier_name": courier_label,
                    "supplier_id": e.supplier_id,
                    "trip_count": 0,
                    "total_amount": 0.0,
                    "is_subscribed": bool(getattr(getattr(e, "supplier_rel", None), "is_subscribed", False)),
                }
            ongkir_by_courier_map[c_key]["trip_count"] += 1
            ongkir_by_courier_map[c_key]["total_amount"] += nominal
            if not ongkir_by_courier_map[c_key]["supplier_id"] and e.supplier_id:
                ongkir_by_courier_map[c_key]["supplier_id"] = e.supplier_id
        elif float(e.shipping_fee or 0) > 0 and not is_tukar_cash:
            total_ongkir += float(e.shipping_fee)

        if bool(e.is_reimbursement) and not e.reimbursed_at:
            reimburse_pending_count += 1
            reimburse_pending_total += nominal

        # Agregasi Metode Pembayaran
        metode = (e.pay_method or "Tunai").strip() or "Tunai"
        per_metode_bayar[metode] = per_metode_bayar.get(metode, 0.0) + nominal

        # Eksklusi Ongkir & Tukar Cash dari belanja toko reguler (total_lunas, list_hutang, per_kategori)
        if not is_tukar_cash and not is_ongkir:
            total_val, paid_val, remaining_val, _ = get_expense_payment_breakdown(e)
            if is_paid_status(e.pay_status):
                total_lunas += total_val
                per_kategori[kat] = per_kategori.get(kat, 0.0) + total_val
            elif is_unpaid_or_dp_status(e.pay_status):
                # Standar Akrual (SAK EMKM): pengakuan beban kategori (HPP/OPEX) dicatat penuh saat transaksi terjadi,
                # sedangkan total_lunas hanya mencatat porsi kas yang sudah terbayar dan list_hutang mencatat sisa kewajiban.
                per_kategori[kat] = per_kategori.get(kat, 0.0) + total_val
                if paid_val > 0:
                    total_lunas += paid_val
                if remaining_val > 0 or not is_dp_status(e.pay_status):
                    list_hutang.append({
                        "id": e.id,
                        "barang": e.item_name,
                        "supplier": e.supplier or "-",
                        "nominal": remaining_val,
                        "total_invoice": total_val,
                        "paid_amount": paid_val,
                        "tempo": e.due_date or "-",
                        "tanggal": str(e.expense_date),
                        "kategori": e.category or "Lainnya",
                        "status": e.pay_status or "Belum Lunas",
                    })

    regular_count = len([
        e for e in expenses
        if (e.category or "").lower() not in ("ongkir", "tukar cash")
        and not (e.item_name or "").lower().startswith("ongkir")
        and "tukar cash" not in (e.item_name or "").lower()
        and "tarik tunai" not in (e.item_name or "").lower()
    ])

    # Ambil pemetaan Chart of Accounts (COA) untuk klasifikasi akuntansi standar
    from app.services.master_data_service import get_category_accounting_map
    coa_map = await get_category_accounting_map(db)

    per_account_group: dict[str, float] = {
        "HPP": 0.0,
        "OPEX": 0.0,
        "ASSET": 0.0,
        "CASH_TRANSFER": total_tukar_cash,
    }

    # Ongkir dialokasikan ke HPP (Beban Angkut Penjualan)
    per_account_group["HPP"] += total_ongkir

    for kat, amount in per_kategori.items():
        coa = coa_map.get(kat, {})
        grp = coa.get("account_group") or "OPEX"
        per_account_group[grp] = per_account_group.get(grp, 0.0) + amount

    total_laba_rugi = per_account_group.get("HPP", 0.0) + per_account_group.get("OPEX", 0.0)

    accounting_breakdown: list[dict] = []
    for kat, amount in per_kategori.items():
        coa = coa_map.get(kat, {})
        code = coa.get("account_code") or "-"
        name = coa.get("account_name") or kat
        grp = coa.get("account_group") or "OPEX"
        rep = coa.get("report_type") or "LABA_RUGI"
        pct = round((amount / total_laba_rugi) * 100, 1) if total_laba_rugi > 0 and grp in ("HPP", "OPEX") else 0.0
        accounting_breakdown.append({
            "category": kat,
            "account_code": code,
            "account_name": name,
            "account_group": grp,
            "report_type": rep,
            "total": amount,
            "percentage": pct,
        })

    if total_ongkir > 0:
        ongkir_coa = coa_map.get("Ongkir", {})
        accounting_breakdown.append({
            "category": "Ongkir",
            "account_code": ongkir_coa.get("account_code") or "5-1500",
            "account_name": ongkir_coa.get("account_name") or "Beban Angkut Penjualan (Delivery)",
            "account_group": "HPP",
            "report_type": "LABA_RUGI",
            "total": total_ongkir,
            "percentage": round((total_ongkir / total_laba_rugi) * 100, 1) if total_laba_rugi > 0 else 0.0,
        })

    if total_tukar_cash > 0:
        tukar_coa = coa_map.get("Tukar Cash", {})
        accounting_breakdown.append({
            "category": "Tukar Cash",
            "account_code": tukar_coa.get("account_code") or "1-1199",
            "account_name": tukar_coa.get("account_name") or "Kas Kliring / Penukaran Tunai",
            "account_group": "CASH_TRANSFER",
            "report_type": "ARUS_KAS",
            "total": total_tukar_cash,
            "percentage": 0.0,
        })

    accounting_breakdown.sort(key=lambda x: (x["account_code"], -x["total"]))

    ongkir_by_courier = sorted(
        [
            {
                **row,
                "total_amount": round(row["total_amount"], 2),
                "avg_per_trip": round(row["total_amount"] / row["trip_count"], 2) if row["trip_count"] > 0 else 0.0,
            }
            for row in ongkir_by_courier_map.values()
        ],
        key=lambda x: (-x["total_amount"], -x["trip_count"]),
    )

    return {
        "total_lunas": total_lunas,
        "total_tukar_cash": total_tukar_cash,
        "tukar_cash_count": tukar_cash_count,
        "total_ongkir": total_ongkir,
        "ongkir_count": ongkir_count,
        "ongkir_reimburse_count": ongkir_reimburse_count,
        "ongkir_reimburse_total": ongkir_reimburse_total,
        "ongkir_by_courier": ongkir_by_courier,
        "total_belanja_riil": total_lunas,
        "per_kategori": per_kategori,
        "per_metode_bayar": per_metode_bayar,
        "per_account_group": per_account_group,
        "accounting_breakdown": accounting_breakdown,
        "list_hutang": list_hutang,
        "reimburse_pending_count": reimburse_pending_count,
        "reimburse_pending_total": reimburse_pending_total,
        "expense_count": regular_count,
        "month": month,
        "month_end": m_end,
        "year": year,
    }


async def get_price_inflation_summary(
    db: AsyncSession,
    cur_year: int,
    cur_month: int,
    prev_year: int,
    prev_month: int,
    cur_month_end: int | None = None,
) -> dict[str, Any]:
    """
    Hitung ringkasan inflasi harga beli satuan (unit price) barang antara bulan berjalan dan bulan sebelumnya.
    Membandingkan item-item yang dibeli pada kedua bulan tersebut.
    """
    m_end = cur_month_end or cur_month
    cur_start = date(cur_year, cur_month, 1)
    cur_end = date(cur_year + 1, 1, 1) if m_end == 12 else date(cur_year, m_end + 1, 1)

    prev_start = date(prev_year, prev_month, 1)
    prev_end = date(prev_year + 1, 1, 1) if prev_month == 12 else date(prev_year, prev_month + 1, 1)

    # Ambil pengeluaran bulan berjalan yang memiliki unit_price > 0
    cur_res = await db.execute(
        select(Expense).where(
            and_(
                Expense.expense_date >= cur_start,
                Expense.expense_date < cur_end,
                Expense.unit_price > 0,
            )
        ).order_by(Expense.expense_date.desc(), Expense.id.desc())
    )
    cur_expenses = cur_res.scalars().all()

    if not cur_expenses:
        return {
            "price_inflation_pct": None,
            "items_compared_count": 0,
            "items_inflated_count": 0,
            "items_deflated_count": 0,
            "items_stable_count": 0,
            "top_inflated_items": [],
        }

    # Kelompokkan harga terakhir per item di bulan berjalan (ambil yang terbaru)
    cur_items: dict[str, dict[str, Any]] = {}
    for exp in cur_expenses:
        name_key = (exp.item_name or "").strip().lower()
        if not name_key or name_key in cur_items:
            continue
        cur_items[name_key] = {
            "item_name": exp.item_name,
            "category": exp.category or "Lainnya",
            "unit_price": float(exp.unit_price or 0),
            "unit": exp.unit or "Pcs",
        }

    item_keys = list(cur_items.keys())
    if not item_keys:
        return {
            "price_inflation_pct": None,
            "items_compared_count": 0,
            "items_inflated_count": 0,
            "items_deflated_count": 0,
            "items_stable_count": 0,
            "top_inflated_items": [],
        }

    # Ambil pengeluaran bulan sebelumnya untuk item-item tersebut (ambil yang terbaru)
    prev_res = await db.execute(
        select(Expense).where(
            and_(
                Expense.expense_date >= prev_start,
                Expense.expense_date < prev_end,
                Expense.unit_price > 0,
                func.lower(Expense.item_name).in_(item_keys),
            )
        ).order_by(Expense.expense_date.desc(), Expense.id.desc())
    )
    prev_expenses = prev_res.scalars().all()

    prev_items: dict[str, float] = {}
    for exp in prev_expenses:
        name_key = (exp.item_name or "").strip().lower()
        if not name_key or name_key in prev_items:
            continue
        prev_items[name_key] = float(exp.unit_price or 0)

    compared_items: list[dict[str, Any]] = []
    inflated_count = 0
    deflated_count = 0
    stable_count = 0

    for name_key, cur_data in cur_items.items():
        if name_key not in prev_items:
            continue
        prev_price = prev_items[name_key]
        cur_price = cur_data["unit_price"]
        if prev_price <= 0:
            continue

        diff = cur_price - prev_price
        pct = (diff / prev_price) * 100.0

        if pct > 0.05:
            inflated_count += 1
        elif pct < -0.05:
            deflated_count += 1
        else:
            stable_count += 1

        compared_items.append({
            "item_name": cur_data["item_name"],
            "category": cur_data["category"],
            "unit": cur_data["unit"],
            "previous_price": prev_price,
            "current_price": cur_price,
            "diff_price": round(diff, 2),
            "percent_change": round(pct, 1),
        })

    compared_count = len(compared_items)
    avg_inflation = None
    if compared_count > 0:
        total_pct = sum(item["percent_change"] for item in compared_items)
        avg_inflation = round(total_pct / compared_count, 1)

    compared_items.sort(key=lambda x: x["percent_change"], reverse=True)

    return {
        "price_inflation_pct": avg_inflation,
        "items_compared_count": compared_count,
        "items_inflated_count": inflated_count,
        "items_deflated_count": deflated_count,
        "items_stable_count": stable_count,
        "top_inflated_items": compared_items[:5],
    }


async def search_last_price(db: AsyncSession, keyword: str) -> Expense | None:
    """
    Cari harga terakhir suatu barang berdasarkan keyword dari transaksi paling baru.
    Port dari cekHargaTerakhir di GAS.
    """
    result = await db.execute(
        select(Expense)
        .where(Expense.item_name.ilike(f"%{keyword}%"))
        .order_by(Expense.expense_date.desc(), Expense.id.desc())
        .limit(1)
    )
    return result.scalar_one_or_none()


def _resolve_configured_base_unit(master_item) -> str | None:
    """Ambil satuan terkecil / satuan resep yang dikonfigurasi pada MasterItem."""
    from app.services.master_item_service import normalize_recipe_unit

    if not master_item:
        return None
    if getattr(master_item, "satuan_resep", None) and str(master_item.satuan_resep).strip():
        raw = str(master_item.satuan_resep).strip()
        return normalize_recipe_unit(raw) or raw
    active_pkgs = [p for p in (getattr(master_item, "packagings", None) or []) if p.is_active]
    if active_pkgs:
        def_pkg = next((p for p in active_pkgs if p.is_default), active_pkgs[0])
        if def_pkg and def_pkg.base_unit and str(def_pkg.base_unit).strip():
            raw = str(def_pkg.base_unit).strip()
            return normalize_recipe_unit(raw) or raw
    return None


def _resolve_ecer_base_price_from_isi_paket(
    master_item,
    row_unit: str | None,
    qty: float,
    eff_price: float,
    target_base_unit: str,
) -> tuple[float | None, str | None, float | None]:
    """
    Fallback khusus untuk MasterItem lama yang mengisi satuan_ecer + isi_paket + satuan_resep
    tanpa baris MasterItemPackaging (mis. satuan_beli='Dus', satuan_ecer='Pouch', isi_paket='8 pouch @ 2kg').
    """
    import re
    from app.services.master_item_service import (
        _units_match,
        _convert_qty_to_smallest_unit,
        convert_unit_price_between_base_units,
    )

    if not master_item or not row_unit or eff_price <= 0:
        return None, None, None
    satuan_ecer = getattr(master_item, "satuan_ecer", None)
    if not satuan_ecer or not _units_match(satuan_ecer, row_unit):
        return None, None, None

    isi_paket = (getattr(master_item, "isi_paket", None) or "").strip()
    if isi_paket:
        for seg in re.split(r"[,;]", isi_paket):
            s = seg.strip()
            if not s:
                continue
            m_mult = re.search(
                r"(\d+(?:[.,]\d+)?)\s*([a-zA-Z]+)\s*(?:x|@)?\s*(\d+(?:[.,]\d+)?)\s*([a-zA-Z]+)",
                s,
                re.IGNORECASE,
            )
            if m_mult and _units_match(m_mult.group(2), satuan_ecer):
                inner_qty = float(m_mult.group(3).replace(",", "."))
                inner_unit, inner_factor = _convert_qty_to_smallest_unit(inner_qty, m_mult.group(4))
                if inner_unit and inner_factor and inner_factor > 0:
                    raw_price = round(eff_price / inner_factor, 4)
                    converted = convert_unit_price_between_base_units(raw_price, inner_unit, target_base_unit)
                    if converted is not None and converted > 0:
                        b_qty = round((eff_price * qty) / converted, 4)
                        return b_qty, target_base_unit, converted

            m_count = re.search(r"(\d+(?:[.,]\d+)?)\s*([a-zA-Z]+)", s)
            if (
                m_count
                and _units_match(m_count.group(2), satuan_ecer)
                and getattr(master_item, "konversi_resep", None)
                and float(master_item.konversi_resep) > 0
                and getattr(master_item, "satuan_resep", None)
            ):
                count_val = float(m_count.group(1).replace(",", "."))
                if count_val > 0:
                    per_ecer_konv = float(master_item.konversi_resep) / count_val
                    raw_price = round(eff_price / per_ecer_konv, 4)
                    converted = convert_unit_price_between_base_units(
                        raw_price, master_item.satuan_resep, target_base_unit
                    )
                    if converted is not None and converted > 0:
                        b_qty = round((eff_price * qty) / converted, 4)
                        return b_qty, target_base_unit, converted

    return None, None, None


def _resolve_row_base_price(
    r: Expense,
    eff_price: float,
    matched_master,
    configured_base_unit: str | None,
    pkg_last_prices: dict[int, float],
) -> tuple[float | None, str | None, float | None]:
    """Hitung (base_qty, base_unit, base_unit_price) per transaksi untuk normalisasi riwayat harga."""
    from app.services.master_item_service import (
        convert_unit_price_between_base_units,
        normalize_recipe_unit,
        resolve_packaging_conversion,
    )

    if eff_price <= 0:
        return None, None, None

    qty_val = float(r.qty or 1) if float(r.qty or 0) > 0 else 1.0
    stored_b_unit_raw = (getattr(r, "base_unit", None) or "").strip() or None
    stored_b_unit = normalize_recipe_unit(stored_b_unit_raw) or stored_b_unit_raw
    stored_b_qty = (
        float(r.base_qty)
        if getattr(r, "base_qty", None) is not None and float(r.base_qty) > 0
        else None
    )
    stored_b_price = (
        float(r.base_unit_price)
        if getattr(r, "base_unit_price", None) is not None and float(r.base_unit_price) > 0
        else None
    )
    if stored_b_price is None and stored_b_qty and stored_b_qty > 0:
        stored_b_price = round((eff_price * qty_val) / stored_b_qty, 4)

    if configured_base_unit:
        if stored_b_price is not None and stored_b_price > 0 and stored_b_unit:
            converted = convert_unit_price_between_base_units(
                stored_b_price, stored_b_unit, configured_base_unit
            )
            if converted is not None and converted > 0:
                b_qty = round((eff_price * qty_val) / converted, 4)
                return b_qty, configured_base_unit, converted

        conv = resolve_packaging_conversion(
            matched_master,
            qty=qty_val,
            unit=getattr(r, "unit", None),
            unit_price=eff_price,
            raw_text=f"{r.item_name or ''} {r.notes or ''}",
            explicit_packaging_id=getattr(r, "packaging_id", None),
            pkg_last_prices=pkg_last_prices,
            allow_draft_warning=False,
        )
        if conv.get("base_unit_price") is not None and conv.get("base_unit"):
            converted = convert_unit_price_between_base_units(
                float(conv["base_unit_price"]), conv["base_unit"], configured_base_unit
            )
            if converted is not None and converted > 0:
                b_qty = round((eff_price * qty_val) / converted, 4)
                return b_qty, configured_base_unit, converted

        return _resolve_ecer_base_price_from_isi_paket(
            matched_master,
            getattr(r, "unit", None),
            qty_val,
            eff_price,
            configured_base_unit,
        )

    if stored_b_price is not None and stored_b_price > 0 and stored_b_unit:
        return stored_b_qty, stored_b_unit, stored_b_price

    conv = resolve_packaging_conversion(
        matched_master,
        qty=qty_val,
        unit=getattr(r, "unit", None),
        unit_price=eff_price,
        raw_text=f"{r.item_name or ''} {r.notes or ''}",
        explicit_packaging_id=getattr(r, "packaging_id", None),
        pkg_last_prices=pkg_last_prices,
        allow_draft_warning=False,
    )
    if conv.get("base_unit_price") is not None and conv.get("base_unit"):
        raw_bu = str(conv["base_unit"]).strip()
        return (
            conv.get("base_qty"),
            normalize_recipe_unit(raw_bu) or raw_bu,
            float(conv["base_unit_price"]),
        )
    return None, None, None


async def get_item_price_history(
    db: AsyncSession,
    item_name: str | None = None,
    master_item_id: int | None = None,
) -> dict:
    """
    Ambil riwayat pembelian suatu barang beserta statistik harga satuan
    (termurah, rata-rata, tertinggi, terakhir) dan perbandingan harga antar toko/supplier.
    Mendukung pencarian via ID Item Baku (produk ID) maupun nama barang/alias,
    serta normalisasi harga ke satuan terkecil / satuan resep (base_unit) bila tersedia.
    """
    from app.models.master_item import MasterItem
    from app.services.master_item_service import (
        convert_unit_price_between_base_units,
        resolve_effective_unit_price,
    )

    matched_master = None
    if master_item_id:
        m_res = await db.execute(select(MasterItem).where(MasterItem.id == master_item_id))
        matched_master = m_res.scalar_one_or_none()

    clean_q = (item_name or "").strip()
    if not matched_master and clean_q:
        # Cari MasterItem berdasarkan nama baku atau alias
        m_res = await db.execute(
            select(MasterItem).where(func.lower(func.trim(MasterItem.item_name)) == clean_q.lower())
        )
        matched_master = m_res.scalar_one_or_none()
        if not matched_master:
            all_m_res = await db.execute(select(MasterItem))
            all_masters = list(all_m_res.scalars().all())
            for m in all_masters:
                aliases = [a.strip().lower() for a in (m.aliases or "").split(",") if a.strip()]
                if clean_q.lower() in aliases:
                    matched_master = m
                    break

    target_master_id = matched_master.id if matched_master else master_item_id
    display_name = matched_master.item_name if matched_master else clean_q
    configured_base_unit = _resolve_configured_base_unit(matched_master)

    if not target_master_id and not clean_q:
        return {
            "item_name": "",
            "master_item_id": None,
            "base_unit": configured_base_unit,
            "has_recipe_unit": bool(configured_base_unit),
            "tx_count": 0,
            "min_price": 0.0,
            "max_price": 0.0,
            "avg_price": 0.0,
            "latest_price": 0.0,
            "cheapest_supplier": "-",
            "base_min_price": None,
            "base_max_price": None,
            "base_avg_price": None,
            "base_latest_price": None,
            "base_cheapest_supplier": None,
            "suppliers_comparison": [],
            "history": [],
        }

    # Cari data transaksi:
    # - Jika item terdaftar sebagai MasterItem (target_master_id ada), ambil transaksi yang
    #   terhubung langsung via master_item_id ATAU transaksi yang belum ter-link (master_item_id IS NULL)
    #   dengan nama persis sama — agar tidak menarik transaksi milik MasterItem lain.
    conditions = []
    if target_master_id:
        conditions.append(Expense.master_item_id == target_master_id)
        name_candidates = set()
        if display_name:
            name_candidates.add(display_name.strip().lower())
        if clean_q:
            name_candidates.add(clean_q.lower())
        for nm in name_candidates:
            conditions.append(
                and_(
                    Expense.master_item_id.is_(None),
                    func.lower(func.trim(Expense.item_name)) == nm,
                )
            )
    else:
        if display_name:
            conditions.append(func.lower(func.trim(Expense.item_name)) == display_name.strip().lower())
        if clean_q and clean_q.lower() != (display_name or "").strip().lower():
            conditions.append(func.lower(func.trim(Expense.item_name)) == clean_q.lower())

    exact_res = await db.execute(
        select(Expense)
        .where(or_(*conditions))
        .order_by(Expense.expense_date.desc(), Expense.id.desc())
    )
    rows = list(exact_res.scalars().all())

    # Fallback substring (ilike) HANYA untuk pencarian teks bebas non-MasterItem
    if not rows and not target_master_id and clean_q:
        like_res = await db.execute(
            select(Expense)
            .where(Expense.item_name.ilike(f"%{clean_q}%"))
            .order_by(Expense.expense_date.desc(), Expense.id.desc())
        )
        rows = list(like_res.scalars().all())

    if not rows:
        return {
            "item_name": display_name or clean_q,
            "master_item_id": target_master_id,
            "base_unit": configured_base_unit,
            "has_recipe_unit": bool(configured_base_unit),
            "tx_count": 0,
            "min_price": 0.0,
            "max_price": 0.0,
            "avg_price": 0.0,
            "latest_price": 0.0,
            "cheapest_supplier": "-",
            "base_min_price": None,
            "base_max_price": None,
            "base_avg_price": None,
            "base_latest_price": None,
            "base_cheapest_supplier": None,
            "suppliers_comparison": [],
            "history": [],
        }

    pkg_last_prices: dict[int, float] = {}
    for r in rows:
        if (getattr(r, "review_status", None) or "CONFIRMED") == "DRAFT_WARNING":
            continue
        pid = getattr(r, "packaging_id", None)
        if pid is not None and int(pid) not in pkg_last_prices:
            eff_p = resolve_effective_unit_price(r.unit_price, r.total_price, r.qty)
            if eff_p > 0:
                pkg_last_prices[int(pid)] = eff_p

    enriched_rows: list[tuple[Expense, float, float | None, str | None, float | None]] = []
    row_base_by_id: dict[int, tuple[float | None, str | None, float | None]] = {}
    for r in rows:
        up = resolve_effective_unit_price(r.unit_price, r.total_price, r.qty)
        b_qty, b_unit, b_price = _resolve_row_base_price(
            r, up, matched_master, configured_base_unit, pkg_last_prices
        )
        row_base_by_id[r.id] = (b_qty, b_unit, b_price)
        if up > 0:
            enriched_rows.append((r, up, b_qty, b_unit, b_price))

    # Tentukan item_base_unit bila MasterItem tidak eksplisit menyetel satuan_resep,
    # hanya jika seluruh transaksi bernilai harga dapat dinormalisasi ke 1 satuan dasar yang kompatibel.
    item_base_unit = configured_base_unit
    if not item_base_unit and enriched_rows:
        candidate_unit = enriched_rows[0][3]
        if candidate_unit:
            all_compatible = True
            normalized_enriched = []
            for r, up, b_qty, b_unit, b_price in enriched_rows:
                if b_price is None or not b_unit:
                    all_compatible = False
                    break
                conv_p = convert_unit_price_between_base_units(b_price, b_unit, candidate_unit)
                if conv_p is None:
                    all_compatible = False
                    break
                qty_val = float(r.qty or 1) if float(r.qty or 0) > 0 else 1.0
                conv_q = round((up * qty_val) / conv_p, 4) if conv_p > 0 else b_qty
                normalized_enriched.append((r, up, conv_q, candidate_unit, conv_p))
            if all_compatible:
                item_base_unit = candidate_unit
                enriched_rows = normalized_enriched
                for r, _, conv_q, conv_u, conv_p in normalized_enriched:
                    row_base_by_id[r.id] = (conv_q, conv_u, conv_p)

    prices = [up for _, up, _, _, _ in enriched_rows]
    min_price = min(prices) if prices else 0.0
    max_price = max(prices) if prices else 0.0
    avg_price = round(sum(prices) / len(prices), 2) if prices else 0.0
    latest_price = enriched_rows[0][1] if enriched_rows else 0.0

    base_prices = [bp for _, _, _, _, bp in enriched_rows if bp is not None and bp > 0]
    base_min_price = round(min(base_prices), 4) if base_prices else None
    base_max_price = round(max(base_prices), 4) if base_prices else None
    base_avg_price = round(sum(base_prices) / len(base_prices), 4) if base_prices else None
    base_latest_price = next((bp for _, _, _, _, bp in enriched_rows if bp is not None and bp > 0), None)

    # Perbandingan harga per toko/supplier
    sup_map: dict[str, dict] = {}
    cheapest_supplier = "-"
    cheapest_val = None
    base_cheapest_supplier: str | None = None
    base_cheapest_val: float | None = None

    for r, up, _, _, bp in enriched_rows:
        sup_raw = (r.supplier or "-").strip() or "-"
        if cheapest_val is None or up < cheapest_val:
            cheapest_val = up
            cheapest_supplier = sup_raw
        if bp is not None and bp > 0 and (base_cheapest_val is None or bp < base_cheapest_val):
            base_cheapest_val = bp
            base_cheapest_supplier = sup_raw

        skey = sup_raw.lower()
        if skey not in sup_map:
            sup_map[skey] = {
                "supplier": sup_raw,
                "min_price": up,
                "max_price": up,
                "latest_price": up,
                "base_min_price": round(bp, 4) if (bp is not None and bp > 0) else None,
                "base_max_price": round(bp, 4) if (bp is not None and bp > 0) else None,
                "base_latest_price": round(bp, 4) if (bp is not None and bp > 0) else None,
                "last_date": str(r.expense_date),
                "tx_count": 1,
            }
        else:
            entry = sup_map[skey]
            entry["tx_count"] += 1
            if up < entry["min_price"]:
                entry["min_price"] = up
            if up > entry["max_price"]:
                entry["max_price"] = up
            if bp is not None and bp > 0:
                rbp = round(bp, 4)
                if entry["base_min_price"] is None or rbp < entry["base_min_price"]:
                    entry["base_min_price"] = rbp
                if entry["base_max_price"] is None or rbp > entry["base_max_price"]:
                    entry["base_max_price"] = rbp
                if entry["base_latest_price"] is None:
                    entry["base_latest_price"] = rbp

    if item_base_unit and base_prices:
        suppliers_comparison = sorted(
            sup_map.values(),
            key=lambda x: (
                x["base_min_price"] if x.get("base_min_price") is not None else float("inf"),
                x["min_price"],
                -x["tx_count"],
            ),
        )
    else:
        suppliers_comparison = sorted(
            sup_map.values(),
            key=lambda x: (x["min_price"], -x["tx_count"]),
        )

    history = []
    for r in rows[:50]:
        b_qty, b_unit, b_price = row_base_by_id.get(r.id, (None, None, None))
        history.append(
            {
                "id": r.id,
                "expense_date": str(r.expense_date),
                "supplier": r.supplier or "-",
                "item_name": r.item_name,
                "qty": float(r.qty or 1),
                "unit": getattr(r, "unit", "Pcs") or "Pcs",
                "unit_price": resolve_effective_unit_price(r.unit_price, r.total_price, r.qty),
                "base_qty": b_qty,
                "base_unit": b_unit,
                "base_unit_price": b_price,
                "review_status": getattr(r, "review_status", "CONFIRMED") or "CONFIRMED",
                "total_price": float(r.total_price or 0),
                "category": r.category or "Operasional",
                "notes": r.notes or "-",
                "master_item_id": r.master_item_id,
            }
        )

    return {
        "item_name": display_name or rows[0].item_name,
        "master_item_id": target_master_id,
        "base_unit": item_base_unit,
        "has_recipe_unit": bool(configured_base_unit),
        "tx_count": len(rows),
        "min_price": min_price,
        "max_price": max_price,
        "avg_price": avg_price,
        "latest_price": latest_price,
        "cheapest_supplier": cheapest_supplier,
        "base_min_price": base_min_price,
        "base_max_price": base_max_price,
        "base_avg_price": base_avg_price,
        "base_latest_price": base_latest_price,
        "base_cheapest_supplier": base_cheapest_supplier,
        "suppliers_comparison": suppliers_comparison,
        "history": history,
    }


def _is_valid_invoice_no(inv: str | None) -> bool:
    """True jika nomor invoice terisi nilai nyata selain placeholder '-'."""
    if not inv:
        return False
    cleaned = inv.strip().lower()
    return cleaned not in ("", "-", "none", "null", "n/a")


def _norm_supplier_name(e: Expense) -> str:
    """Normalisasi nama supplier untuk kunci pengelompokan invoice."""
    sup = (getattr(e, "supplier", None) or "").strip().lower()
    if sup in ("", "-", "none", "null"):
        return "-"
    return sup


def _is_groupable_tg_link(msg_link: str | None) -> bool:
    """True hanya jika msg_link adalah URL pesan Telegram spesifik yang memuat message ID."""
    if not msg_link:
        return False
    raw = msg_link.strip().lower()
    return ("t.me/" in raw or "telegram.me/" in raw) and raw.startswith(("http://", "https://"))


def _compute_invoice_group_key(e: Expense) -> str:
    """
    Hitung kunci grup invoice deterministik (Opsi B Smart Grouping):
    1. invoice_number valid + tanggal + supplier ternormalisasi
    2. invoice_group_id eksplisit (untuk input multi-item tanpa no. invoice)
    3. fallback msg_link URL pesan Telegram spesifik + tanggal + supplier
    4. transaksi tunggal per ID
    """
    if _is_valid_invoice_no(e.invoice_number):
        dt_str = e.expense_date.isoformat() if e.expense_date else ""
        return f"inv:{e.invoice_number.strip().lower()}|{dt_str}|{_norm_supplier_name(e)}"
    gid = (getattr(e, "invoice_group_id", None) or "").strip()
    if gid:
        return f"grp:{gid}"
    if _is_groupable_tg_link(e.msg_link):
        dt_str = e.expense_date.isoformat() if e.expense_date else ""
        return f"tg:{e.msg_link.strip()}|{dt_str}|{_norm_supplier_name(e)}"
    return f"single:{e.id}"


def _assign_batch_invoice_group_ids(
    expenses: list[Expense],
    *,
    include_ongkir: bool = False,
) -> None:
    """
    Tetapkan invoice_group_id bersama untuk item dalam 1 batch yang berbagi
    (expense_date, supplier) dan berjumlah minimal 2 item.
    """
    buckets: dict[tuple[str, str], list[Expense]] = defaultdict(list)
    for exp in expenses:
        if getattr(exp, "invoice_group_id", None):
            continue
        cat_l = (exp.category or "").strip().lower()
        name_l = (exp.item_name or "").strip().lower()
        if cat_l == "tukar cash" or "tukar cash" in name_l or "tarik tunai" in name_l:
            continue
        if not include_ongkir and (cat_l == "ongkir" or name_l.startswith("ongkir")):
            continue
        dt_str = exp.expense_date.isoformat() if exp.expense_date else ""
        buckets[(dt_str, _norm_supplier_name(exp))].append(exp)

    for group_items in buckets.values():
        if len(group_items) >= 2:
            gid = f"grp-{uuid.uuid4().hex[:12]}"
            for exp in group_items:
                exp.invoice_group_id = gid


def _apply_special_type_filter(
    query,
    *,
    special_type: str | None = None,
    category: str | None = None,
    status: str | None = None,
    is_reimbursement: bool | None = None,
    include_ongkir: bool = False,
    talangan_type: str | None = None,
):
    """Terapkan filter khusus tipe transaksi (tukar_cash, ongkir, talangan, unpaid, default)."""
    if special_type == "tukar_cash":
        return query.where(
            or_(
                Expense.category.ilike("%tukar cash%"),
                Expense.item_name.ilike("%tukar cash%"),
                Expense.item_name.ilike("%tarik tunai%"),
            )
        )
    if special_type == "ongkir":
        return query.where(
            or_(
                Expense.category.ilike("ongkir%"),
                Expense.item_name.ilike("ongkir%"),
                Expense.item_name.ilike("%ongkir%"),
                Expense.supplier.ilike("%gosend%"),
                Expense.supplier.ilike("%grabexpress%"),
                Expense.supplier.ilike("%lalamove%"),
                Expense.supplier.ilike("%maxim%"),
                Expense.supplier.ilike("%j&t%"),
                Expense.supplier.ilike("%sicepat%"),
            )
        )
    if special_type in ("all_cash_delivery", "cash_or_delivery", "tukar_cash_ongkir"):
        return query.where(
            or_(
                Expense.category.ilike("%tukar cash%"),
                Expense.item_name.ilike("%tukar cash%"),
                Expense.item_name.ilike("%tarik tunai%"),
                Expense.category.ilike("ongkir%"),
                Expense.item_name.ilike("ongkir%"),
                Expense.item_name.ilike("%ongkir%"),
                Expense.supplier.ilike("%gosend%"),
                Expense.supplier.ilike("%grabexpress%"),
                Expense.supplier.ilike("%lalamove%"),
                Expense.supplier.ilike("%maxim%"),
                Expense.supplier.ilike("%j&t%"),
                Expense.supplier.ilike("%sicepat%"),
            )
        )
    if special_type == "talangan":
        if talangan_type == "ongkir":
            return query.where(
                or_(
                    func.lower(Expense.category) == "ongkir",
                    Expense.item_name.ilike("ongkir%"),
                    Expense.supplier.ilike("%gosend%"),
                    Expense.supplier.ilike("%grabexpress%"),
                    Expense.supplier.ilike("%lalamove%"),
                    Expense.supplier.ilike("%maxim%"),
                    Expense.supplier.ilike("%j&t%"),
                    Expense.supplier.ilike("%sicepat%"),
                )
            )
        if talangan_type == "belanja":
            return query.where(
                and_(
                    or_(Expense.category.is_(None), func.lower(Expense.category) != "ongkir"),
                    ~Expense.item_name.ilike("ongkir%"),
                )
            )
        if talangan_type == "all" or include_ongkir:
            return query
        if category != "Ongkir":
            return query.where(
                and_(
                    or_(Expense.category.is_(None), func.lower(Expense.category) != "ongkir"),
                    ~Expense.item_name.ilike("ongkir%"),
                )
            )
        return query
    if special_type in ("all", "unpaid") or is_reimbursement is True or (status and any(k in status.lower() for k in ("belum", "hutang", "dp", "sebagian", "tempo"))):
        return query
    if category not in ("Ongkir", "Tukar Cash"):
        return query.where(
            and_(
                or_(
                    Expense.category.is_(None),
                    Expense.category.not_in(["Ongkir", "Tukar Cash"]),
                ),
                ~Expense.item_name.ilike("ongkir%"),
                ~Expense.item_name.ilike("%tukar cash%"),
                ~Expense.item_name.ilike("%tarik tunai%"),
            )
        )
    return query


def _build_expense_filter_query(
    *,
    category: str | None = None,
    month: int | None = None,
    year: int | None = None,
    search: str | None = None,
    status: str | None = None,
    pay_method: str | None = None,
    is_reimbursement: bool | None = None,
    user_id: int | None = None,
    supplier_id: int | None = None,
    supplier: str | None = None,
    special_type: str | None = None,
    reimbursed_status: str | None = None,
    sort_by: str | None = None,
    sort_order: str | None = None,
    include_ongkir: bool = False,
    talangan_type: str | None = None,
    month_end: int | None = None,
    start_date: date | None = None,
    end_date: date | None = None,
    review_status: str | None = None,
):
    """Bangun query Expense dengan filter & pengurutan terpadu."""
    resolved_order = (sort_order or ("asc" if sort_by == "due_date" else "desc")).lower()
    is_asc = resolved_order == "asc"

    if sort_by == "due_date":
        from sqlalchemy import case
        due_col = Expense.due_date.asc() if is_asc else Expense.due_date.desc()
        query = select(Expense).order_by(
            case((Expense.due_date.in_(("-", "", "None")), 1), else_=0),
            due_col,
            Expense.expense_date.desc(),
            Expense.id.desc(),
        )
    elif sort_by == "total_price":
        price_col = Expense.total_price.asc() if is_asc else Expense.total_price.desc()
        query = select(Expense).order_by(price_col, Expense.expense_date.desc(), Expense.id.desc())
    elif sort_by == "supplier":
        sup_col = (
            func.lower(func.coalesce(Expense.supplier, "")).asc()
            if is_asc
            else func.lower(func.coalesce(Expense.supplier, "")).desc()
        )
        query = select(Expense).order_by(sup_col, Expense.expense_date.desc(), Expense.id.desc())
    else:
        date_col = Expense.expense_date.asc() if is_asc else Expense.expense_date.desc()
        id_col = Expense.id.asc() if is_asc else Expense.id.desc()
        query = select(Expense).order_by(date_col, id_col)

    query = _apply_special_type_filter(
        query,
        special_type=special_type,
        category=category,
        status=status,
        is_reimbursement=is_reimbursement,
        include_ongkir=include_ongkir,
        talangan_type=talangan_type,
    )

    if category:
        query = query.where(Expense.category == category)
    if start_date:
        query = query.where(Expense.expense_date >= start_date)
    if end_date:
        query = query.where(Expense.expense_date <= end_date)
    if not start_date and not end_date and month and year:
        m_end = month_end or month
        start = date(year, month, 1)
        end = date(year + 1, 1, 1) if m_end == 12 else date(year, m_end + 1, 1)
        query = query.where(and_(Expense.expense_date >= start, Expense.expense_date < end))
    if status:
        st_lower = status.strip().lower()
        if st_lower == "lunas":
            query = query.where(func.lower(Expense.pay_status) == "lunas")
        elif st_lower in ("belum lunas", "unpaid", "hutang", "tempo"):
            query = query.where(unpaid_status_clause())
        elif st_lower in ("dp", "dp / sebagian", "sebagian", "partial"):
            query = query.where(
                or_(
                    Expense.pay_status.ilike("%dp%"),
                    Expense.pay_status.ilike("%sebagian%"),
                    Expense.pay_status.ilike("%partial%"),
                )
            )
        else:
            query = query.where(Expense.pay_status.ilike(f"%{status}%"))
    if pay_method and pay_method.strip():
        pm_clean = pay_method.strip()
        query = query.where(
            or_(
                func.lower(Expense.pay_method) == func.lower(pm_clean),
                Expense.pay_method.ilike(f"%{pm_clean}%"),
            )
        )
    if is_reimbursement is not None:
        query = query.where(Expense.is_reimbursement == is_reimbursement)
    if reimbursed_status == "pending":
        query = query.where(Expense.reimbursed_at.is_(None))
    elif reimbursed_status == "reimbursed":
        query = query.where(Expense.reimbursed_at.isnot(None))
    if user_id is not None:
        query = query.where(Expense.user_id == user_id)
    if supplier_id is not None:
        query = query.where(Expense.supplier_id == supplier_id)
    elif supplier:
        query = query.where(Expense.supplier == supplier)
    if review_status:
        query = query.where(Expense.review_status == review_status.strip().upper())
    if search:
        search_term = f"%{search.strip()}%"
        query = query.outerjoin(User, Expense.user_id == User.id).where(
            or_(
                Expense.item_name.ilike(search_term),
                Expense.supplier.ilike(search_term),
                Expense.notes.ilike(search_term),
                Expense.invoice_number.ilike(search_term),
                Expense.reimbursed_by.ilike(search_term),
                Expense.reimbursed_ref.ilike(search_term),
                User.name.ilike(search_term),
            )
        )
    return query


async def get_all_expenses_paginated(
    db: AsyncSession,
    page: int = 1,
    per_page: int = 50,
    category: str | None = None,
    month: int | None = None,
    year: int | None = None,
    search: str | None = None,
    status: str | None = None,
    pay_method: str | None = None,
    is_reimbursement: bool | None = None,
    user_id: int | None = None,
    supplier_id: int | None = None,
    supplier: str | None = None,
    special_type: str | None = None,
    reimbursed_status: str | None = None,
    sort_by: str | None = None,
    sort_order: str | None = None,
    include_ongkir: bool = False,
    talangan_type: str | None = None,
    month_end: int | None = None,
    start_date: date | None = None,
    end_date: date | None = None,
    review_status: str | None = None,
) -> tuple[list[Expense], int]:
    """Untuk dashboard web: paginated list dengan filter kategori, bulan, tahun, search, status, reimbursement, user, supplier, dan special_type (tukar_cash, ongkir, all_cash_delivery, talangan, unpaid)."""
    query = _build_expense_filter_query(
        category=category,
        month=month,
        year=year,
        search=search,
        status=status,
        pay_method=pay_method,
        is_reimbursement=is_reimbursement,
        user_id=user_id,
        supplier_id=supplier_id,
        supplier=supplier,
        special_type=special_type,
        reimbursed_status=reimbursed_status,
        sort_by=sort_by,
        sort_order=sort_order,
        include_ongkir=include_ongkir,
        talangan_type=talangan_type,
        month_end=month_end,
        start_date=start_date,
        end_date=end_date,
        review_status=review_status,
    )

    count_result = await db.execute(select(func.count()).select_from(query.subquery()))
    total = count_result.scalar() or 0

    query = query.offset((page - 1) * per_page).limit(per_page)
    result = await db.execute(query)
    return result.scalars().all(), total


def _matches_due_urgency(e: Expense, due_urgency: str | None, today: date) -> bool:
    """Filter ketepatan jatuh tempo lokal ('overdue' atau 'soon')."""
    if not due_urgency:
        return True
    ps_low = (e.pay_status or "").strip().lower()
    if ps_low in ("lunas", "paid"):
        return False
    due_d = parse_due_date(e.due_date)
    if not due_d:
        return False
    days_left = (due_d - today).days
    if due_urgency == "overdue":
        return days_left < 0
    if due_urgency == "soon":
        return 0 <= days_left <= 7
    return True


def _build_invoice_group_dict(
    group_key: str,
    items: list[Expense],
    matched_ids: set[int],
) -> dict[str, Any]:
    """Susun ringkasan agregat 1 grup invoice dari daftar item anggotanya."""
    ordered_items = sorted(items, key=lambda x: (x.expense_date or date.min, x.id))
    primary = ordered_items[0]

    # Pilih nomor invoice valid pertama jika ada
    inv_no = "-"
    for it in ordered_items:
        if _is_valid_invoice_no(it.invoice_number):
            inv_no = it.invoice_number.strip()
            break

    inv_group_id = next((it.invoice_group_id for it in ordered_items if getattr(it, "invoice_group_id", None)), None)

    # Pilih msg_link terbaik (prioritas link Telegram t.me)
    best_msg_link = primary.msg_link or "Web Dashboard"
    for it in ordered_items:
        if _is_groupable_tg_link(it.msg_link):
            best_msg_link = it.msg_link.strip()
            break

    # Kategori unik berurutan
    categories: list[str] = []
    for it in ordered_items:
        cat = (it.category or "Operasional").strip() or "Operasional"
        if cat not in categories:
            categories.append(cat)

    # User penginput
    user_id = next((it.user_id for it in ordered_items if it.user_id is not None), None)
    user_name = None
    for it in ordered_items:
        if getattr(it, "user", None) and it.user and it.user.name:
            user_name = it.user.name
            break
    if not user_name and user_id is not None:
        user_name = f"User #{user_id}"

    # Metode bayar
    pay_methods = []
    for it in ordered_items:
        pm = (it.pay_method or "Tunai").strip() or "Tunai"
        if pm not in pay_methods:
            pay_methods.append(pm)
    group_pay_method = pay_methods[0] if len(pay_methods) == 1 else f"{pay_methods[0]} (+{len(pay_methods) - 1})"

    subtotal_items = 0.0
    shipping_fee = 0.0
    tax = 0.0
    other_fee = 0.0
    discount = 0.0
    total_amount = 0.0
    paid_amount = 0.0
    remaining_amount = 0.0

    paid_count = 0
    dp_count = 0
    unpaid_count = 0
    reimb_items: list[Expense] = []
    reimb_pending_total = 0.0
    reimb_done_count = 0
    latest_reimb_at = None

    unpaid_due_dates: list[date] = []
    all_due_dates: list[date] = []

    for it in ordered_items:
        subtotal_items += max(0.0, float(it.qty or 0) * float(it.unit_price or 0))
        shipping_fee += float(it.shipping_fee or 0)
        tax += float(it.tax or 0)
        other_fee += float(it.other_fee or 0)
        discount += float(it.discount or 0)

        tot_v, paid_v, rem_v, _ = get_expense_payment_breakdown(it)
        total_amount += tot_v
        paid_amount += paid_v
        remaining_amount += rem_v

        if is_paid_status(it.pay_status):
            paid_count += 1
        elif is_dp_status(it.pay_status) or paid_v > 0:
            dp_count += 1
        else:
            unpaid_count += 1

        due_d = parse_due_date(it.due_date)
        if due_d:
            all_due_dates.append(due_d)
            if not is_paid_status(it.pay_status):
                unpaid_due_dates.append(due_d)

        if bool(it.is_reimbursement):
            reimb_items.append(it)
            if it.reimbursed_at is not None:
                reimb_done_count += 1
                if latest_reimb_at is None or it.reimbursed_at > latest_reimb_at:
                    latest_reimb_at = it.reimbursed_at
            else:
                reimb_pending_total += tot_v

    total_items_len = len(ordered_items)
    all_paid = paid_count == total_items_len
    has_unpaid_or_dp = (unpaid_count + dp_count) > 0
    is_mixed_pay = paid_count > 0 and has_unpaid_or_dp
    is_dp_group = (not all_paid) and (dp_count > 0 or paid_amount > 0)

    if all_paid:
        group_pay_status = "Lunas"
    elif is_dp_group:
        group_pay_status = "DP / Sebagian"
    elif is_mixed_pay:
        group_pay_status = "Sebagian Lunas"
    else:
        group_pay_status = "Belum Lunas"

    progress_pct = round((paid_amount / total_amount) * 100, 1) if total_amount > 0 else (100.0 if all_paid else 0.0)

    chosen_due = min(unpaid_due_dates) if unpaid_due_dates else (min(all_due_dates) if all_due_dates else None)
    due_date_str = chosen_due.isoformat() if chosen_due else "-"

    reimb_total_count = len(reimb_items)
    reimb_pending_count = reimb_total_count - reimb_done_count
    if reimb_total_count == 0:
        reimb_status = "none"
    elif reimb_pending_count == 0:
        reimb_status = "reimbursed"
    elif reimb_done_count == 0:
        reimb_status = "pending"
    else:
        reimb_status = "partial"

    matched_in_group = [it.id for it in ordered_items if it.id in matched_ids]
    first_proof_url = next((it.invoice_proof_url for it in ordered_items if getattr(it, "invoice_proof_url", None)), None)
    first_proof_name = next((it.invoice_proof_name for it in ordered_items if getattr(it, "invoice_proof_name", None)), None)
    req_numbers: list[str] = []
    for it in ordered_items:
        pr = getattr(it, "purchase_request", None)
        if pr and getattr(pr, "request_number", None) and pr.request_number not in req_numbers:
            req_numbers.append(pr.request_number)
        elif getattr(it, "purchase_request_id", None):
            fallback_no = f"REQ-{it.purchase_request_id}"
            if fallback_no not in req_numbers:
                req_numbers.append(fallback_no)

    return {
        "group_key": group_key,
        "invoice_number": inv_no,
        "invoice_group_id": inv_group_id,
        "invoice_proof_url": first_proof_url,
        "invoice_proof_name": first_proof_name,
        "purchase_request_numbers": req_numbers,
        "is_grouped": total_items_len > 1 or _is_valid_invoice_no(inv_no),
        "expense_date": str(primary.expense_date),
        "supplier": primary.supplier or "-",
        "supplier_id": getattr(primary, "supplier_id", None),
        "user_id": user_id,
        "user_name": user_name,
        "msg_link": best_msg_link,
        "pay_method": group_pay_method,
        "items_count": total_items_len,
        "matched_items_count": len(matched_in_group),
        "matched_item_ids": matched_in_group,
        "categories": categories,
        "primary_category": categories[0] if categories else "Operasional",
        "subtotal_items": round(subtotal_items, 2),
        "shipping_fee": round(shipping_fee, 2),
        "tax": round(tax, 2),
        "other_fee": round(other_fee, 2),
        "discount": round(discount, 2),
        "total_amount": round(total_amount, 2),
        "paid_amount": round(paid_amount, 2),
        "remaining_amount": round(remaining_amount, 2),
        "payment_progress_pct": progress_pct,
        "pay_status": group_pay_status,
        "is_paid": all_paid,
        "is_dp": is_dp_group,
        "is_mixed_pay_status": is_mixed_pay,
        "due_date": due_date_str,
        "is_reimbursement": reimb_total_count > 0,
        "reimbursed_status": reimb_status,
        "reimbursed_count": reimb_done_count,
        "reimbursement_pending_count": reimb_pending_count,
        "reimbursement_pending_total": round(reimb_pending_total, 2),
        "reimbursed_at": latest_reimb_at if reimb_status == "reimbursed" else None,
        "items": ordered_items,
        "_sort_due_date": chosen_due,
        "_sort_exp_date": primary.expense_date or date.min,
        "_sort_max_id": max(it.id for it in ordered_items),
    }


async def get_grouped_expenses_paginated(
    db: AsyncSession,
    page: int = 1,
    per_page: int = 25,
    category: str | None = None,
    month: int | None = None,
    year: int | None = None,
    search: str | None = None,
    status: str | None = None,
    pay_method: str | None = None,
    is_reimbursement: bool | None = None,
    user_id: int | None = None,
    supplier_id: int | None = None,
    supplier: str | None = None,
    special_type: str | None = None,
    reimbursed_status: str | None = None,
    sort_by: str | None = None,
    sort_order: str | None = None,
    due_urgency: str | None = None,
    include_ongkir: bool = False,
    talangan_type: str | None = None,
    month_end: int | None = None,
    start_date: date | None = None,
    end_date: date | None = None,
    review_status: str | None = None,
) -> tuple[list[dict[str, Any]], int, int]:
    """
    Ambil daftar transaksi yang sudah dikelompokkan dalam 1 grup invoice (Smart Grouping Opsi B)
    dengan pagination pada level invoice agar 1 invoice tidak pernah terpotong lintas halaman.
    Return: (paged_groups, total_groups, total_items).
    """
    query = _build_expense_filter_query(
        category=category,
        month=month,
        year=year,
        search=search,
        status=status,
        pay_method=pay_method,
        is_reimbursement=is_reimbursement,
        user_id=user_id,
        supplier_id=supplier_id,
        supplier=supplier,
        special_type=special_type,
        reimbursed_status=reimbursed_status,
        sort_by=sort_by,
        sort_order=sort_order,
        include_ongkir=include_ongkir,
        talangan_type=talangan_type,
        month_end=month_end,
        start_date=start_date,
        end_date=end_date,
        review_status=review_status,
    )

    res = await db.execute(query)
    matched_rows = list(res.scalars().all())
    if due_urgency:
        today = date.today()
        matched_rows = [e for e in matched_rows if _matches_due_urgency(e, due_urgency, today)]

    if not matched_rows:
        return [], 0, 0

    matched_ids = {e.id for e in matched_rows}
    matched_keys = {_compute_invoice_group_key(e) for e in matched_rows}

    inv_tokens = {e.invoice_number.strip().lower() for e in matched_rows if _is_valid_invoice_no(e.invoice_number)}
    grp_tokens = {e.invoice_group_id.strip() for e in matched_rows if getattr(e, "invoice_group_id", None)}
    tg_tokens = {
        e.msg_link.strip()
        for e in matched_rows
        if not _is_valid_invoice_no(e.invoice_number)
        and not (getattr(e, "invoice_group_id", None) or "").strip()
        and _is_groupable_tg_link(e.msg_link)
    }

    by_id: dict[int, Expense] = {e.id: e for e in matched_rows}
    sibling_clauses = []
    if inv_tokens:
        sibling_clauses.append(func.lower(func.trim(Expense.invoice_number)).in_(inv_tokens))
    if grp_tokens:
        sibling_clauses.append(Expense.invoice_group_id.in_(grp_tokens))
    if tg_tokens:
        sibling_clauses.append(Expense.msg_link.in_(tg_tokens))

    if sibling_clauses:
        sib_query = select(Expense).where(or_(*sibling_clauses))
        if is_reimbursement is True or special_type == "talangan":
            sib_query = sib_query.where(Expense.is_reimbursement == True)  # noqa: E712
            sib_query = _apply_special_type_filter(
                sib_query,
                special_type="talangan",
                category=category,
                include_ongkir=include_ongkir,
                talangan_type=talangan_type,
            )
        elif special_type not in ("all", "unpaid", "tukar_cash", "ongkir", "all_cash_delivery", "cash_or_delivery", "tukar_cash_ongkir"):
            sib_query = _apply_special_type_filter(
                sib_query,
                special_type=special_type,
                category=category,
                status=status,
                is_reimbursement=is_reimbursement,
                include_ongkir=include_ongkir,
                talangan_type=talangan_type,
            )
        sib_res = await db.execute(sib_query)
        for cand in sib_res.scalars().all():
            if cand.id not in by_id and _compute_invoice_group_key(cand) in matched_keys:
                by_id[cand.id] = cand

    grouped_map: dict[str, list[Expense]] = defaultdict(list)
    for exp in by_id.values():
        grouped_map[_compute_invoice_group_key(exp)].append(exp)

    groups = [
        _build_invoice_group_dict(g_key, g_items, matched_ids)
        for g_key, g_items in grouped_map.items()
    ]

    resolved_order = (sort_order or ("asc" if sort_by == "due_date" else "desc")).lower()
    is_desc = resolved_order != "asc"

    if sort_by == "due_date":
        with_due = [g for g in groups if g["_sort_due_date"] is not None]
        without_due = [g for g in groups if g["_sort_due_date"] is None]
        with_due.sort(key=lambda g: (g["_sort_due_date"], g["_sort_exp_date"], g["_sort_max_id"]), reverse=is_desc)
        without_due.sort(key=lambda g: (g["_sort_exp_date"], g["_sort_max_id"]), reverse=True)
        groups = with_due + without_due
    elif sort_by == "total_price":
        groups.sort(key=lambda g: (g["total_amount"], g["_sort_exp_date"], g["_sort_max_id"]), reverse=is_desc)
    elif sort_by == "supplier":
        groups.sort(key=lambda g: ((g["supplier"] or "").lower(), g["_sort_exp_date"], g["_sort_max_id"]), reverse=is_desc)
    else:
        groups.sort(key=lambda g: (g["_sort_exp_date"], g["_sort_max_id"]), reverse=is_desc)

    total_groups = len(groups)
    total_items = sum(g["items_count"] for g in groups)
    start_idx = (page - 1) * per_page
    paged_groups = groups[start_idx : start_idx + per_page]

    for g in paged_groups:
        g.pop("_sort_due_date", None)
        g.pop("_sort_exp_date", None)
        g.pop("_sort_max_id", None)

    return paged_groups, total_groups, total_items


async def get_all_expense_users(db: AsyncSession) -> list[User]:
    """Ambil seluruh user yang terdaftar untuk filter dan atribusi penginput nota."""
    result = await db.execute(
        select(User).order_by(func.coalesce(User.name, "").asc(), User.id.asc())
    )
    return result.scalars().all()


async def get_expense_by_id(db: AsyncSession, expense_id: int) -> Expense | None:
    """Ambil satu expense berdasarkan ID."""
    result = await db.execute(select(Expense).where(Expense.id == expense_id))
    return result.scalar_one_or_none()


async def update_expense(
    db: AsyncSession,
    expense_id: int,
    updates: dict,
    actor: str = "system",
) -> Expense | None:
    """Update field expense yang ada dan catat perubahan di expense_logs."""
    expense = await get_expense_by_id(db, expense_id)
    if not expense:
        return None

    from app.services.accounting_lock_service import ensure_period_open
    await ensure_period_open(db, expense.expense_date)

    # Catat status, pembayaran, dan master_item_id awal sebelum updates diaplikasikan
    old_pay_status = expense.pay_status
    old_paid_amount = Decimal(str(expense.paid_amount or 0))
    old_master_item_id = expense.master_item_id
    was_lunas = is_paid_status(old_pay_status)
    was_dp = is_dp_status(old_pay_status)

    reimb_touch_keys = {
        "reimbursed_at",
        "reimbursed_bank_account_id",
        "reimbursed_by",
        "reimbursed_method",
        "reimbursed_ref",
        "reimbursed_to_account",
        "reimbursed_proof_url",
        "reimbursed_proof_name",
        "reimbursed_notes",
        "reimbursed_admin_fee",
    }

    changes = {}
    for field, val in updates.items():
        if hasattr(expense, field):
            old_val = getattr(expense, field)
            # Khusus konversi jika perlu
            if field in ("qty", "unit_price", "shipping_fee", "tax", "other_fee", "discount", "total_price", "paid_amount", "dp_percent", "retail_qty", "base_qty", "base_unit_price") and val is not None:
                val = Decimal(str(val))
            elif field == "reimbursed_admin_fee":
                val = Decimal(str(round(max(0.0, float(val or 0.0)), 2)))
            elif field == "expense_date" and isinstance(val, str):
                try:
                    val = date.fromisoformat(val[:10])
                except (ValueError, TypeError):
                    continue
            if field == "expense_date" and val is not None:
                await ensure_period_open(db, val)
            elif field == "due_date" and val is not None:
                parsed_d = parse_due_date(str(val))
                if parsed_d:
                    val = parsed_d.isoformat()
            elif field == "reimbursed_at":
                val = parse_transfer_datetime(val) if val not in (None, "") else None
            elif field == "reimbursed_proof_url":
                val = validate_safe_proof_url(val)
            elif field == "reimbursed_bank_account_id" and val is not None:
                from fastapi import HTTPException, status as http_status
                val = int(val)
                acc_obj = await db.get(BankAccount, val)
                if not acc_obj:
                    raise HTTPException(
                        status_code=http_status.HTTP_404_NOT_FOUND,
                        detail=f"Rekening sumber penggantian #{val} tidak ditemukan.",
                    )
            elif field in ("reimbursed_by", "reimbursed_method", "reimbursed_ref", "reimbursed_to_account", "reimbursed_proof_name", "reimbursed_notes"):
                val = val.strip() if isinstance(val, str) and val.strip() else None

            # Deteksi perubahan nilai
            if isinstance(old_val, Decimal) and isinstance(val, Decimal):
                is_diff = old_val != val
            else:
                is_diff = str(old_val) != str(val)
            if is_diff:
                changes[field] = {
                    "old": float(old_val) if isinstance(old_val, Decimal) else (str(old_val) if old_val is not None else None),
                    "new": float(val) if isinstance(val, Decimal) else (str(val) if val is not None else None),
                }
            setattr(expense, field, val)

    # Sinkronisasi unit_price <-> total_price saat salah satunya diedit terpisah
    qty_dec = Decimal(str(expense.qty or 0))
    ship_dec = Decimal(str(expense.shipping_fee or 0))
    tax_dec = Decimal(str(expense.tax or 0))
    other_dec = Decimal(str(expense.other_fee or 0))
    disc_dec = Decimal(str(expense.discount or 0))
    if "total_price" in updates and "unit_price" not in updates and qty_dec > 0:
        base_amount = Decimal(str(expense.total_price or 0)) - ship_dec - tax_dec - other_dec + disc_dec
        if base_amount > 0:
            new_up = (base_amount / qty_dec).quantize(Decimal("0.01"))
            old_up = Decimal(str(expense.unit_price or 0))
            if new_up != old_up:
                changes["unit_price"] = {"old": float(old_up), "new": float(new_up)}
                expense.unit_price = new_up
    elif ("unit_price" in updates or "qty" in updates) and "total_price" not in updates and qty_dec > 0:
        calc_total = (qty_dec * Decimal(str(expense.unit_price or 0))) + ship_dec + tax_dec + other_dec - disc_dec
        if calc_total > 0:
            old_tp = Decimal(str(expense.total_price or 0))
            if calc_total != old_tp:
                changes["total_price"] = {"old": float(old_tp), "new": float(calc_total)}
                expense.total_price = calc_total

    # Sinkronisasi konsistensi paid_amount & ExpensePayment saat pay_status / total_price berubah
    total_dec = Decimal(str(expense.total_price or 0))
    existing_payments = list(getattr(expense, "payments", None) or [])
    is_now_lunas = is_paid_status(expense.pay_status)

    if is_now_lunas:
        # Hitung akumulasi pembayaran bertahap non-settlement (DP awal & cicilan)
        sum_non_settlement = sum(
            Decimal(str(p.amount or 0))
            for p in existing_payments
            if p.payment_type not in ("settlement", "reimbursement")
        )
        # Jika transaksi sebelumnya berstatus DP atau ada paid_amount awal (belum Lunas) tanpa baris ExpensePayment (data legacy)
        if (was_dp or (not was_lunas and old_paid_amount > 0)) and not any(p.payment_type == "dp" for p in existing_payments):
            dp_base_amt = old_paid_amount if old_paid_amount > 0 else Decimal(
                str(round(float(total_dec) * (float(expense.dp_percent or 0) / 100.0), 2))
            )
            if dp_base_amt > 0:
                retro_acc = await _resolve_account_for_expense_payment(
                    db, expense.bank_account_id, expense.pay_method or "Transfer", expense.bank_account_id
                )
                if expense.bank_account_id is None and retro_acc is not None:
                    expense.bank_account_id = retro_acc
                retro_dp = ExpensePayment(
                    expense_id=expense.id,
                    payment_type="dp",
                    amount=dp_base_amt,
                    dp_percent=expense.dp_percent,
                    payment_date=expense.expense_date or date.today(),
                    pay_method=expense.pay_method or "Transfer",
                    bank_account_id=retro_acc,
                    notes="Pembayaran DP awal",
                    actor=actor,
                )
                db.add(retro_dp)
                existing_payments.append(retro_dp)
                sum_non_settlement += dp_base_amt

        remaining_dec = total_dec - sum_non_settlement
        non_reimb_payments = [p for p in existing_payments if p.payment_type != "reimbursement"]
        if remaining_dec > 0 and (was_dp or (not was_lunas and old_paid_amount > 0) or len(non_reimb_payments) > 0 or not was_lunas):
            existing_settlement = next((p for p in existing_payments if p.payment_type == "settlement"), None)
            is_cod = (expense.pay_method or "").strip().upper() == "COD" or "cod" in (expense.notes or "").lower() or (updates.get("pay_method") == "COD")
            has_inst = any(p.payment_type == "installment" for p in existing_payments)
            has_dp = any(p.payment_type == "dp" for p in existing_payments)
            if is_cod:
                default_settle_notes = "Pelunasan COD (Bayar di Kasir)"
            elif has_inst:
                default_settle_notes = "Pelunasan Akhir (Termin)"
            elif has_dp:
                default_settle_notes = "Pelunasan Akhir (Sisa DP)"
            else:
                default_settle_notes = "Pelunasan via edit transaksi"

            settle_notes = updates.get("settlement_notes") or updates.get("notes") or default_settle_notes
            if is_cod and (not settle_notes or settle_notes in ("-", "Pelunasan via edit transaksi")):
                settle_notes = "Pelunasan COD (Bayar di Kasir)"

            settle_acc = await _resolve_account_for_expense_payment(
                db, expense.bank_account_id, expense.pay_method or "Transfer", expense.bank_account_id
            )
            if expense.bank_account_id is None and settle_acc is not None:
                expense.bank_account_id = settle_acc

            if existing_settlement:
                existing_settlement.amount = remaining_dec
                existing_settlement.payment_date = date.today()
                if expense.bank_account_id is not None:
                    existing_settlement.bank_account_id = expense.bank_account_id
                elif settle_acc is not None:
                    existing_settlement.bank_account_id = settle_acc
                if expense.pay_method:
                    existing_settlement.pay_method = expense.pay_method
                if not existing_settlement.notes or existing_settlement.notes in ("-", "Pelunasan via edit transaksi"):
                    existing_settlement.notes = settle_notes
            else:
                db.add(
                    ExpensePayment(
                        expense_id=expense.id,
                        payment_type="settlement",
                        amount=remaining_dec,
                        payment_date=date.today(),
                        pay_method=expense.pay_method or "Transfer",
                        bank_account_id=settle_acc,
                        reference_no=updates.get("reference_no") or updates.get("settlement_reference_no"),
                        notes=settle_notes,
                        actor=actor,
                    )
                )
        expense.paid_amount = total_dec
    elif is_dp_status(expense.pay_status):
        expense.pay_status = "DP / Sebagian"
        # Jika revert dari status Lunas: hapus settlement payment agar track record kembali akurat
        if was_lunas:
            for p in list(existing_payments):
                if p.payment_type == "settlement":
                    await db.delete(p)
                    existing_payments.remove(p)

        sum_kept = sum(
            Decimal(str(p.amount or 0)) for p in existing_payments if p.payment_type != "settlement"
        )
        paid_dec = Decimal(str(expense.paid_amount or 0))
        if expense.dp_type == "percent" and expense.dp_percent and float(expense.dp_percent) > 0 and "paid_amount" not in updates:
            paid_dec = (total_dec * Decimal(str(expense.dp_percent)) / Decimal("100")).quantize(Decimal("0.01"))
            expense.paid_amount = paid_dec
        elif sum_kept > 0 and "paid_amount" not in updates:
            paid_dec = sum_kept
            expense.paid_amount = paid_dec

        if paid_dec >= total_dec and total_dec > 0:
            expense.pay_status = "Lunas"
            expense.paid_amount = total_dec
        elif paid_dec > 0:
            if not expense.dp_percent and total_dec > 0:
                expense.dp_percent = (paid_dec / total_dec * Decimal("100")).quantize(Decimal("0.01"))
            if not existing_payments:
                dp_acc = await _resolve_account_for_expense_payment(
                    db, expense.bank_account_id, expense.pay_method or "Transfer", expense.bank_account_id
                )
                if expense.bank_account_id is None and dp_acc is not None:
                    expense.bank_account_id = dp_acc
                db.add(
                    ExpensePayment(
                        expense_id=expense.id,
                        payment_type="dp",
                        amount=paid_dec,
                        dp_percent=expense.dp_percent,
                        payment_date=expense.expense_date or date.today(),
                        pay_method=expense.pay_method or "Transfer",
                        bank_account_id=dp_acc,
                        notes="Pembayaran DP awal",
                        actor=actor,
                    )
                )
    else:
        # Status Belum Lunas: jika sebelumnya Lunas atau DP, bersihkan settlement payment
        if was_lunas or was_dp:
            for p in list(existing_payments):
                if p.payment_type == "settlement":
                    await db.delete(p)
                    existing_payments.remove(p)
        if "pay_status" in updates and float(expense.paid_amount or 0) > 0 and "paid_amount" not in updates:
            expense.paid_amount = Decimal("0")
            expense.dp_type = None
            expense.dp_percent = None

    # Sinkronisasi payment & metadata reimbursement saat field reimbursed_* / total_price berubah via PUT
    if expense.is_reimbursement and ((reimb_touch_keys & set(updates.keys())) or "total_price" in changes):
        if expense.reimbursed_at is None:
            for p in list(existing_payments):
                if p.payment_type == "reimbursement":
                    await db.delete(p)
                    existing_payments.remove(p)
            if "reimbursed_at" in updates:
                expense.reimbursed_bank_account_id = None
                expense.reimbursed_by = None
                expense.reimbursed_method = None
                expense.reimbursed_ref = None
                expense.reimbursed_to_account = None
                expense.reimbursed_proof_url = None
                expense.reimbursed_proof_name = None
                expense.reimbursed_notes = None
                expense.reimbursed_admin_fee = Decimal("0")
        elif (reimb_touch_keys & set(updates.keys())) or any(p.payment_type == "reimbursement" for p in existing_payments):
            target_reimb_acc = await _resolve_account_for_expense_payment(
                db,
                expense.reimbursed_bank_account_id or expense.bank_account_id,
                expense.reimbursed_method or "Transfer",
                expense.bank_account_id,
            )
            if expense.reimbursed_bank_account_id is None and target_reimb_acc is not None:
                expense.reimbursed_bank_account_id = target_reimb_acc
            if "reimbursed_bank_account_id" in updates and updates["reimbursed_bank_account_id"] is not None:
                expense.bank_account_id = expense.reimbursed_bank_account_id
            elif expense.bank_account_id is None and target_reimb_acc is not None:
                expense.bank_account_id = target_reimb_acc
            if not expense.reimbursed_method:
                expense.reimbursed_method = "Transfer"
            await _sync_reimbursement_payment(
                db,
                expense,
                transfer_dt=expense.reimbursed_at,
                bank_account_id=target_reimb_acc,
                pay_method=expense.reimbursed_method or "Transfer",
                reference_no=expense.reimbursed_ref,
                proof_url=expense.reimbursed_proof_url,
                proof_name=expense.reimbursed_proof_name,
                paid_by=expense.reimbursed_by,
                notes=expense.reimbursed_notes,
                actor=actor,
            )

    # Deteksi perubahan field
    item_name_changed = "item_name" in changes
    supplier_changed = "supplier" in changes
    cat_lower = (expense.category or "").strip().lower()
    item_lower = (expense.item_name or "").strip().lower()
    is_special = cat_lower in ("tukar cash", "ongkir") or "tukar cash" in item_lower or item_lower.startswith("ongkir") or "tarik tunai" in item_lower

    # 1. Resolusi & Sinkronisasi Master Item
    if is_special:
        if expense.master_item_id is not None:
            changes["master_item_id"] = {
                "old": expense.master_item_id,
                "new": None,
            }
            expense.master_item_id = None
    elif item_name_changed or (expense.master_item_id is None and expense.item_name):
        from app.services.master_item_service import (
            list_master_items,
            find_best_master_match,
            extract_derivative,
            sync_derivative_to_isi_paket,
            learn_alias_for_master_item,
        )
        master_items = await list_master_items(db)

        # Jika user mengganti master_item_id secara eksplisit ke ID baru, prioritaskan kandidat tersebut;
        # jika item_name berubah sementara master_item_id masih ID lama/kosong, lakukan pencocokan ulang penuh
        # agar perubahan mis. 'Gula' -> 'Gula Halus' berpindah ke MasterItem yang tepat.
        req_mid = updates.get("master_item_id")
        explicit_new_mid = req_mid is not None and req_mid != old_master_item_id
        matched = None
        if explicit_new_mid:
            cand = next((m for m in master_items if m.id == req_mid), None)
            if cand:
                c_name = cand.item_name.lower()
                cur_name = expense.item_name.lower()
                c_aliases = [a.strip().lower() for a in (cand.aliases or "").split(",") if a.strip()]
                if c_name == cur_name or c_name in cur_name or cur_name in c_name or any(a == cur_name or a in cur_name for a in c_aliases):
                    matched = cand

        if not matched:
            matched = find_best_master_match(
                expense.item_name,
                master_items,
                supplier=expense.supplier,
                category=expense.category,
            )

        new_mid = matched.id if matched else None
        if new_mid != expense.master_item_id:
            changes["master_item_id"] = {
                "old": expense.master_item_id,
                "new": new_mid,
            }
            expense.master_item_id = new_mid

        if matched:
            # Learning loop: bila user secara eksplisit menautkan transaksi ke MasterItem,
            # simpan nama asli dari catatan "Struk:" (jika spesifik) sebagai alias otomatis.
            if explicit_new_mid and expense.notes:
                struk_match = re.search(r"Struk:\s*([^|]+)", expense.notes)
                if struk_match:
                    raw_struk_name = struk_match.group(1).strip()
                    learn_alias_for_master_item(matched, raw_struk_name)
            # Jika kategori belum ditentukan spesifik, sesuaikan ke kategori Master Item
            if matched.category and ("category" not in updates or updates.get("category") in (None, "", "Operasional")):
                if expense.category != matched.category:
                    changes["category"] = {"old": expense.category, "new": matched.category}
                    expense.category = matched.category
            # Sinkronkan turunan isi kemasan jika ada
            deriv = extract_derivative(expense.item_name) or extract_derivative(expense.notes or "")
            if deriv:
                updated_isi, isi_changed = sync_derivative_to_isi_paket(matched.isi_paket, deriv)
                if isi_changed:
                    matched.isi_paket = updated_isi
            # Jika MasterItem belum memiliki default supplier dan expense memiliki supplier, isi default supplier
            if (not matched.default_supplier or matched.default_supplier == "-") and expense.supplier and expense.supplier != "-":
                matched.default_supplier = expense.supplier

    # 2. Resolusi & Sinkronisasi Master Supplier
    if is_special and cat_lower == "tukar cash":
        if expense.supplier != "-":
            expense.supplier = "-"
        if expense.supplier_id is not None:
            changes["supplier_id"] = {
                "old": expense.supplier_id,
                "new": None,
            }
            expense.supplier_id = None
    else:
        raw_sup = (expense.supplier or "").strip()
        if not raw_sup or raw_sup in ("-", "None", "null"):
            if expense.supplier != "-":
                expense.supplier = "-"
            if expense.supplier_id is not None:
                changes["supplier_id"] = {
                    "old": expense.supplier_id,
                    "new": None,
                }
                expense.supplier_id = None
        else:
            from app.services.supplier_service import get_or_create_supplier_by_name
            if "supplier_id" in updates and updates["supplier_id"] and not supplier_changed:
                from app.models.supplier import Supplier
                s_obj = await db.get(Supplier, updates["supplier_id"])
                if s_obj:
                    if expense.supplier_id != s_obj.id:
                        changes["supplier_id"] = {"old": expense.supplier_id, "new": s_obj.id}
                        expense.supplier_id = s_obj.id
                    if expense.supplier != s_obj.name:
                        expense.supplier = s_obj.name
            else:
                supplier_obj = await get_or_create_supplier_by_name(
                    db,
                    raw_sup,
                    auto_create=True,
                    supplier_type="kurir" if cat_lower == "ongkir" else "toko",
                )
                if supplier_obj:
                    if expense.supplier_id != supplier_obj.id:
                        changes["supplier_id"] = {
                            "old": expense.supplier_id,
                            "new": supplier_obj.id,
                        }
                        expense.supplier_id = supplier_obj.id
                    if expense.supplier != supplier_obj.name:
                        expense.supplier = supplier_obj.name

    # Normalisasi satuan ke master data yang terdaftar
    if "unit" in updates and expense.unit:
        from app.services.master_data_service import normalize_unit_to_master
        norm_u = await normalize_unit_to_master(db, expense.unit)
        if norm_u and norm_u != expense.unit:
            changes["unit"] = {"old": expense.unit, "new": norm_u}
            expense.unit = norm_u

    # Hitung ulang snapshot konversi kemasan jika qty/unit/unit_price/master_item/packaging berubah
    conversion_triggers = {"qty", "unit", "unit_price", "total_price", "master_item_id", "packaging_id"}
    if not is_special and (conversion_triggers & set(updates.keys())) and "base_qty" not in updates:
        from app.models.master_item import MasterItem
        from app.services.master_item_service import resolve_packaging_conversion

        mi_obj = await db.get(MasterItem, expense.master_item_id) if expense.master_item_id else None
        explicit_pid = updates.get("packaging_id") if "packaging_id" in updates else expense.packaging_id
        if "unit" in updates and "packaging_id" not in updates and mi_obj:
            explicit_pid = None
        conv = resolve_packaging_conversion(
            mi_obj,
            qty=float(expense.qty or 1),
            unit=expense.unit,
            unit_price=float(expense.unit_price or 0),
            raw_text=f"{expense.item_name or ''} {expense.notes or ''}",
            explicit_packaging_id=explicit_pid,
            allow_draft_warning=False,
        )
        expense.packaging_id = conv["packaging_id"]
        if conv["resolved_unit"] and "unit" not in updates and "packaging_id" in updates:
            expense.unit = conv["resolved_unit"]
        expense.retail_qty = _to_dec_or_none(conv["retail_qty"])
        expense.retail_unit = conv["retail_unit"]
        expense.base_qty = _to_dec_or_none(conv["base_qty"])
        expense.base_unit = conv["base_unit"]
        expense.base_unit_price = _to_dec_or_none(conv["base_unit_price"])
        if any(k in updates for k in ("unit", "packaging_id", "master_item_id")):
            expense.review_status = "CONFIRMED"
            expense.review_warning = None

    # Normalisasi metode bayar ke format baku
    if "pay_method" in updates and expense.pay_method:
        from app.services.master_data_service import normalize_payment_method_name
        norm_pm = normalize_payment_method_name(expense.pay_method)
        if norm_pm and norm_pm != expense.pay_method:
            changes["pay_method"] = {"old": expense.pay_method, "new": norm_pm}
            expense.pay_method = norm_pm

    # Tandai sheets_synced = False agar perubahan tersinkron ulang jika perlu
    expense.sheets_synced = False

    # Catat log jika ada perubahan field
    if changes:
        action = "STATUS_CHANGE" if set(changes.keys()) <= {"pay_status"} else "UPDATE"
        await record_expense_log(
            db,
            expense_id=expense.id,
            action=action,
            actor=actor,
            details={
                "item_name": expense.item_name,
                "supplier": expense.supplier,
                "changes": changes,
            },
        )

        from app.services.alert_service import notify_high_value_expense_action
        diff_lines = [f"• {k}: {v.get('old')} ➔ {v.get('new')}" for k, v in changes.items()]
        await notify_high_value_expense_action(
            action=action,
            item_name=expense.item_name,
            total_price=float(expense.total_price or 0),
            actor=actor,
            date_str=str(expense.expense_date),
            supplier=expense.supplier,
            changes_diff="\n".join(diff_lines),
        )

    # Sinkronkan perubahan ke Inventaris Aset Tetap jika terkait kategori Asset
    if "category" in changes or cat_lower == "asset":
        from app.services.asset_service import sync_expense_to_fixed_assets
        await sync_expense_to_fixed_assets(db, expense, actor=actor)

    try:
        from app.services.inventory_service import sync_expense_inventory_effect
        await sync_expense_inventory_effect(db, expense, actor=actor)
    except Exception:
        pass

    await db.flush()
    return expense


async def confirm_expense_unit(
    db: AsyncSession,
    expense_id: int,
    *,
    master_item_id: int | None = None,
    packaging_id: int | None = None,
    qty: float | None = None,
    unit: str | None = None,
    unit_price: float | None = None,
    retail_qty: float | None = None,
    retail_unit: str | None = None,
    base_qty: float | None = None,
    base_unit: str | None = None,
    actor: str = "system",
) -> Expense | None:
    """Konfirmasi transaksi DRAFT_WARNING di Web dan perbarui snapshot konversi kemasan."""
    expense = await get_expense_by_id(db, expense_id)
    if not expense:
        return None

    from app.services.accounting_lock_service import ensure_period_open
    await ensure_period_open(db, expense.expense_date)

    from app.models.master_item import MasterItem
    from app.services.master_data_service import normalize_unit_to_master
    from app.services.master_item_service import resolve_packaging_conversion

    if master_item_id is not None:
        expense.master_item_id = master_item_id
    if qty is not None and qty > 0:
        expense.qty = Decimal(str(qty))
    if unit_price is not None and unit_price >= 0:
        expense.unit_price = Decimal(str(unit_price))
    if unit is not None and unit.strip():
        norm_u = await normalize_unit_to_master(db, unit.strip())
        expense.unit = norm_u or unit.strip()

    mi_obj = await db.get(MasterItem, expense.master_item_id) if expense.master_item_id else None
    if base_qty is not None and base_qty > 0 and base_unit:
        expense.packaging_id = packaging_id
        expense.retail_qty = _to_dec_or_none(retail_qty) if retail_qty is not None else expense.qty
        expense.retail_unit = retail_unit or expense.unit
        expense.base_qty = Decimal(str(round(base_qty, 4)))
        expense.base_unit = base_unit.strip()
        up_val = float(expense.unit_price or 0)
        q_val = float(expense.qty or 1)
        expense.base_unit_price = (
            Decimal(str(round((q_val * up_val) / float(base_qty), 4)))
            if up_val > 0 and base_qty > 0
            else None
        )
    else:
        conv = resolve_packaging_conversion(
            mi_obj,
            qty=float(expense.qty or 1),
            unit=expense.unit,
            unit_price=float(expense.unit_price or 0),
            raw_text=f"{expense.item_name or ''} {expense.notes or ''}",
            explicit_packaging_id=packaging_id,
            allow_draft_warning=False,
        )
        expense.packaging_id = conv["packaging_id"]
        if conv["resolved_unit"]:
            norm_res = await normalize_unit_to_master(db, conv["resolved_unit"])
            expense.unit = norm_res or conv["resolved_unit"]
        expense.retail_qty = _to_dec_or_none(conv["retail_qty"])
        expense.retail_unit = conv["retail_unit"]
        expense.base_qty = _to_dec_or_none(conv["base_qty"])
        expense.base_unit = conv["base_unit"]
        expense.base_unit_price = _to_dec_or_none(conv["base_unit_price"])

    old_status = expense.review_status
    expense.review_status = "CONFIRMED"
    expense.review_warning = None
    expense.sheets_synced = False

    await record_expense_log(
        db,
        expense_id=expense.id,
        action="CONFIRM_UNIT",
        actor=actor,
        details={
            "old_review_status": old_status,
            "packaging_id": expense.packaging_id,
            "unit": expense.unit,
            "retail_qty": float(expense.retail_qty) if expense.retail_qty is not None else None,
            "retail_unit": expense.retail_unit,
            "base_qty": float(expense.base_qty) if expense.base_qty is not None else None,
            "base_unit": expense.base_unit,
            "base_unit_price": float(expense.base_unit_price) if expense.base_unit_price is not None else None,
        },
    )
    try:
        from app.services.inventory_service import sync_expense_inventory_effect
        await sync_expense_inventory_effect(db, expense, actor=actor)
    except Exception:
        pass

    await db.flush()
    return expense


async def delete_expense(
    db: AsyncSession,
    expense_id: int,
    actor: str = "system",
) -> bool:
    """Hapus satu record pengeluaran dan catat log aksi DELETE."""
    expense = await get_expense_by_id(db, expense_id)
    if not expense:
        return False

    from app.services.accounting_lock_service import ensure_period_open
    await ensure_period_open(db, expense.expense_date)

    total_price_val = float(expense.total_price or 0)
    item_name_val = expense.item_name
    supplier_val = expense.supplier
    date_val = str(expense.expense_date)

    # Catat log DELETE sebelum data dihapus dengan snapshot komprehensif
    await record_expense_log(
        db,
        expense_id=expense.id,
        action="DELETE",
        actor=actor,
        details={
            "deleted_expense": {
                "id": expense.id,
                "item_name": expense.item_name,
                "supplier": expense.supplier,
                "total_price": total_price_val,
                "unit_price": float(expense.unit_price or 0),
                "qty": float(expense.qty or 1),
                "unit": expense.unit,
                "shipping_fee": float(expense.shipping_fee or 0),
                "tax": float(expense.tax or 0),
                "other_fee": float(expense.other_fee or 0),
                "discount": float(expense.discount or 0),
                "expense_date": date_val,
                "category": expense.category,
                "pay_status": expense.pay_status,
                "pay_method": getattr(expense, "pay_method", "Tunai"),
                "bank_account_id": getattr(expense, "bank_account_id", None),
                "is_reimbursement": bool(expense.is_reimbursement),
                "reimbursed_at": str(expense.reimbursed_at) if getattr(expense, "reimbursed_at", None) else None,
                "reimbursed_bank_account_id": getattr(expense, "reimbursed_bank_account_id", None),
                "reimbursed_by": getattr(expense, "reimbursed_by", None),
                "reimbursed_method": getattr(expense, "reimbursed_method", None),
                "reimbursed_ref": getattr(expense, "reimbursed_ref", None),
                "reimbursed_to_account": getattr(expense, "reimbursed_to_account", None),
                "reimbursed_proof_url": getattr(expense, "reimbursed_proof_url", None),
                "reimbursed_proof_name": getattr(expense, "reimbursed_proof_name", None),
                "reimbursed_notes": getattr(expense, "reimbursed_notes", None),
                "reimbursed_admin_fee": float(getattr(expense, "reimbursed_admin_fee", 0) or 0),
                "notes": expense.notes,
                "invoice_number": expense.invoice_number,
                "invoice_group_id": getattr(expense, "invoice_group_id", None),
                "user_id": expense.user_id,
                "master_item_id": expense.master_item_id,
                "msg_link": expense.msg_link,
            }
        },
    )

    from app.services.asset_service import remove_assets_for_deleted_expense
    await remove_assets_for_deleted_expense(db, expense.id, actor=actor)

    try:
        from app.services.inventory_service import reverse_movements_by_ref
        await reverse_movements_by_ref(
            db,
            ref_type="expense",
            ref_id=expense.id,
            reversal_date=expense.expense_date or date.today(),
            actor=actor,
            reason=f"Hapus pengeluaran #{expense.id}",
        )
    except Exception:
        pass

    await db.delete(expense)
    await db.flush()

    from app.services.alert_service import notify_high_value_expense_action
    await notify_high_value_expense_action(
        action="DELETE",
        item_name=item_name_val,
        total_price=total_price_val,
        actor=actor,
        date_str=date_val,
        supplier=supplier_val,
    )

    return True


async def get_monthly_chart_data(
    db: AsyncSession,
    year: int,
    month: int,
    month_end: int | None = None,
) -> list[dict]:
    """Mengambil akumulasi harian pengeluaran dalam satu bulan atau rentang bulan untuk visualisasi chart (exclude Tukar Cash & Ongkir)."""
    m_end = month_end or month
    start = date(year, month, 1)
    end = date(year + 1, 1, 1) if m_end == 12 else date(year, m_end + 1, 1)

    result = await db.execute(
        select(
            Expense.expense_date,
            func.sum(Expense.total_price).label("daily_total"),
            func.count(Expense.id).label("count"),
        )
        .where(
            and_(
                Expense.expense_date >= start,
                Expense.expense_date < end,
                or_(
                    Expense.category.is_(None),
                    Expense.category.not_in(["Ongkir", "Tukar Cash"]),
                ),
                ~Expense.item_name.ilike("ongkir%"),
                ~Expense.item_name.ilike("%tukar cash%"),
                ~Expense.item_name.ilike("%tarik tunai%"),
            )
        )
        .group_by(Expense.expense_date)
        .order_by(Expense.expense_date.asc())
    )
    rows = result.all()
    return [
        {
            "date": str(r.expense_date),
            "total": float(r.daily_total or 0),
            "count": int(r.count or 0),
        }
        for r in rows
    ]


async def get_monthly_leaderboards(
    db: AsyncSession,
    year: int,
    month: int,
    month_end: int | None = None,
) -> dict:
    """
    Menghitung statistik analitik mendalam dan leaderboard untuk dashboard:
    - Top 5 Item Paling Sering Dibeli (frekuensi & volume)
    - Top 5 Item Paling Mahal / Pengeluaran Terbesar (budget share)
    - Top 5 Item dengan Harga Satuan Tertinggi (unit price)
    - Top 5 Item yang Mengalami Lonjakan Kenaikan Harga Drastis (price spike)
    - Top 5 Supplier / Toko dengan Pengeluaran Terbesar
    - Ringkasan KPI Eksekutif (rata-rata per transaksi, rata-rata harian, transaksi terbesar, ragam item)
    """
    m_end = month_end or month
    start_date = date(year, month, 1)
    end_date = date(year + 1, 1, 1) if m_end == 12 else date(year, m_end + 1, 1)

    result = await db.execute(
        select(Expense)
        .where(and_(Expense.expense_date >= start_date, Expense.expense_date < end_date))
        .order_by(Expense.expense_date.asc(), Expense.id.asc())
    )
    all_raw_expenses = result.scalars().all()
    # Exclude Ongkir & Tukar Cash dari analisis leaderboard belanja toko
    month_expenses = [
        e for e in all_raw_expenses
        if (e.category or "").strip().lower() not in ("ongkir", "tukar cash")
        and not (e.item_name or "").lower().startswith("ongkir")
        and "tukar cash" not in (e.item_name or "").lower()
        and "tarik tunai" not in (e.item_name or "").lower()
    ]

    if not month_expenses:
        return {
            "top_frequent_items": [],
            "top_expensive_items": [],
            "top_unit_price_items": [],
            "top_price_spikes": [],
            "top_suppliers": [],
            "summary_metrics": {
                "daily_average": 0.0,
                "average_per_transaction": 0.0,
                "max_single_transaction": None,
                "unique_items_count": 0,
                "unique_suppliers_count": 0,
                "active_days_count": 0,
            },
        }

    total_month_spent = sum(float(e.total_price or 0) for e in month_expenses)
    total_lunas_spent = sum(
        float(e.total_price or 0)
        for e in month_expenses
        if (e.pay_status or "").lower() == "lunas"
    )

    items_map: dict[str, dict] = {}
    suppliers_map: dict[str, dict] = {}
    active_days: set[date] = set()
    max_expense = None

    for e in month_expenses:
        total_p = float(e.total_price or 0)
        unit_p = float(e.unit_price or 0)
        qty = float(e.qty or 0)
        active_days.add(e.expense_date)

        if max_expense is None or total_p > float(max_expense.total_price or 0):
            max_expense = e

        # Agregasi Item
        raw_name = (e.item_name or "Barang").strip()
        norm_name = raw_name.lower()
        if norm_name not in items_map:
            items_map[norm_name] = {
                "item_name": raw_name,
                "category": e.category or "Operasional",
                "count": 0,
                "total_qty": 0.0,
                "total_spent": 0.0,
                "max_unit_price": unit_p,
                "supplier": e.supplier or "-",
                "last_expense_date": str(e.expense_date),
            }
        item_entry = items_map[norm_name]
        item_entry["count"] += 1
        item_entry["total_qty"] += qty
        item_entry["total_spent"] += total_p
        if unit_p > item_entry["max_unit_price"]:
            item_entry["max_unit_price"] = unit_p
            item_entry["supplier"] = e.supplier or "-"
        item_entry["last_expense_date"] = str(e.expense_date)

        # Agregasi Supplier
        raw_supplier = (e.supplier or "-").strip()
        if raw_supplier and raw_supplier != "-":
            norm_sup = raw_supplier.lower()
            if norm_sup not in suppliers_map:
                suppliers_map[norm_sup] = {
                    "supplier": raw_supplier,
                    "count": 0,
                    "total_spent": 0.0,
                }
            suppliers_map[norm_sup]["count"] += 1
            suppliers_map[norm_sup]["total_spent"] += total_p

    # Top 5 Sering Dibeli
    sorted_frequent = sorted(
        items_map.values(),
        key=lambda x: (x["count"], x["total_qty"], x["total_spent"]),
        reverse=True,
    )[:5]
    top_frequent_items = [
        {
            "item_name": it["item_name"],
            "category": it["category"],
            "count": it["count"],
            "total_qty": round(it["total_qty"], 2),
            "total_spent": round(it["total_spent"], 2),
            "avg_unit_price": round(it["total_spent"] / it["total_qty"], 2) if it["total_qty"] > 0 else 0.0,
        }
        for it in sorted_frequent
    ]

    # Top 5 Item Paling Mahal / Pengeluaran Terbesar
    sorted_expensive = sorted(
        items_map.values(),
        key=lambda x: x["total_spent"],
        reverse=True,
    )[:5]
    top_expensive_items = [
        {
            "item_name": it["item_name"],
            "category": it["category"],
            "total_spent": round(it["total_spent"], 2),
            "count": it["count"],
            "total_qty": round(it["total_qty"], 2),
            "max_unit_price": round(it["max_unit_price"], 2),
            "percentage": round((it["total_spent"] / total_month_spent * 100), 1) if total_month_spent > 0 else 0.0,
        }
        for it in sorted_expensive
    ]

    # Top 5 Item dengan Harga Satuan Termahal
    sorted_unit_price = sorted(
        items_map.values(),
        key=lambda x: x["max_unit_price"],
        reverse=True,
    )[:5]
    top_unit_price_items = [
        {
            "item_name": it["item_name"],
            "category": it["category"],
            "supplier": it["supplier"],
            "unit_price": round(it["max_unit_price"], 2),
            "last_date": it["last_expense_date"],
        }
        for it in sorted_unit_price
    ]

    # Top 5 Supplier Terbanyak
    sorted_suppliers = sorted(
        suppliers_map.values(),
        key=lambda x: x["total_spent"],
        reverse=True,
    )[:5]
    top_suppliers = [
        {
            "supplier": s["supplier"],
            "count": s["count"],
            "total_spent": round(s["total_spent"], 2),
            "percentage": round((s["total_spent"] / total_month_spent * 100), 1) if total_month_spent > 0 else 0.0,
        }
        for s in sorted_suppliers
    ]

    # Top 5 Kenaikan Harga Drastis (Price Spikes)
    distinct_item_keys = list(items_map.keys())
    price_spikes = []

    if distinct_item_keys:
        hist_result = await db.execute(
            select(Expense)
            .where(
                and_(
                    Expense.expense_date < end_date,
                    func.lower(Expense.item_name).in_(distinct_item_keys),
                    Expense.unit_price > 0,
                )
            )
            .order_by(Expense.expense_date.asc(), Expense.id.asc())
        )
        all_hist = hist_result.scalars().all()

        hist_by_item: dict[str, list[Expense]] = {}
        for h in all_hist:
            k = (h.item_name or "").strip().lower()
            hist_by_item.setdefault(k, []).append(h)

        for norm_name, records in hist_by_item.items():
            current_month_records = [r for r in records if r.expense_date >= start_date]
            if not current_month_records:
                continue

            latest_record = current_month_records[-1]
            latest_price = float(latest_record.unit_price or 0)
            if latest_price <= 0:
                continue

            # Prioritas 1: cari pembelian sebelum bulan ini
            prior_records = [r for r in records if r.expense_date < start_date and float(r.unit_price or 0) > 0]
            baseline_record = None
            if prior_records:
                baseline_record = prior_records[-1]
            else:
                # Prioritas 2: pembelian lebih awal dalam bulan yang sama
                earlier_month_records = [
                    r for r in current_month_records[:-1]
                    if float(r.unit_price or 0) > 0 and float(r.unit_price or 0) < latest_price
                ]
                if earlier_month_records:
                    baseline_record = earlier_month_records[0]

            if baseline_record:
                base_price = float(baseline_record.unit_price or 0)
                if base_price > 0 and latest_price > base_price:
                    diff = latest_price - base_price
                    pct_change = (diff / base_price) * 100.0
                    price_spikes.append({
                        "item_name": latest_record.item_name,
                        "category": latest_record.category or "Operasional",
                        "supplier": latest_record.supplier or "-",
                        "previous_price": round(base_price, 2),
                        "current_price": round(latest_price, 2),
                        "diff_price": round(diff, 2),
                        "percent_change": round(pct_change, 1),
                        "previous_date": str(baseline_record.expense_date),
                        "latest_date": str(latest_record.expense_date),
                    })

    price_spikes.sort(key=lambda x: (x["percent_change"], x["diff_price"]), reverse=True)
    top_price_spikes = price_spikes[:5]

    # Summary Metrics
    active_days_count = len(active_days)
    expense_count = len(month_expenses)
    daily_average = round(total_lunas_spent / active_days_count, 2) if active_days_count > 0 else 0.0
    avg_per_transaction = round(total_month_spent / expense_count, 2) if expense_count > 0 else 0.0

    max_single_tx = None
    if max_expense:
        max_single_tx = {
            "item_name": max_expense.item_name,
            "supplier": max_expense.supplier or "-",
            "amount": float(max_expense.total_price or 0),
            "date": str(max_expense.expense_date),
            "category": max_expense.category or "Operasional",
        }

    return {
        "top_frequent_items": top_frequent_items,
        "top_expensive_items": top_expensive_items,
        "top_unit_price_items": top_unit_price_items,
        "top_price_spikes": top_price_spikes,
        "top_suppliers": top_suppliers,
        "summary_metrics": {
            "daily_average": daily_average,
            "average_per_transaction": avg_per_transaction,
            "max_single_transaction": max_single_tx,
            "unique_items_count": len(items_map),
            "unique_suppliers_count": len(suppliers_map),
            "active_days_count": active_days_count,
        },
    }


async def get_unsynced_to_sheets(db: AsyncSession, limit: int = 500) -> list[Expense]:
    """Ambil expense yang belum di-sync ke Google Sheets."""
    result = await db.execute(
        select(Expense)
        .where(or_(Expense.sheets_synced == False, Expense.sheets_synced.is_(None)))  # noqa: E712
        .order_by(Expense.id.asc())
        .limit(limit)
    )
    return result.scalars().all()


async def mark_synced_to_sheets(db: AsyncSession, expense_ids: list[int]) -> None:
    """Tandai expense sebagai sudah di-sync ke Sheets."""
    from sqlalchemy import update
    await db.execute(
        update(Expense)
        .where(Expense.id.in_(expense_ids))
        .values(sheets_synced=True)
    )


def make_duplicate_key(expense_date: date | str, supplier: str | None, item_name: str | None, total_price: float | Decimal) -> str:
    """Helper untuk membuat key identifikasi duplikasi pengeluaran."""
    d_str = str(expense_date)[:10]
    s_str = (supplier or "-").strip().lower()
    i_str = (item_name or "").strip().lower()
    t_val = int(round(float(total_price or 0)))
    return f"{d_str}|{s_str}|{i_str}|{t_val}"


async def bulk_check_duplicates(
    db: AsyncSession,
    items: list[dict],
) -> set[str]:
    """
    Cek duplikasi secara bulk untuk list pengeluaran baru.
    Mencari transaksi yang sudah ada dengan tanggal, supplier, nama barang, dan nominal yang sama.
    Return: set key duplikat.
    """
    if not items:
        return set()

    dates = {item["expense_date"] for item in items if item.get("expense_date")}
    if not dates:
        return set()

    min_date = min(dates)
    max_date = max(dates)

    result = await db.execute(
        select(Expense).where(
            and_(
                Expense.expense_date >= min_date,
                Expense.expense_date <= max_date,
            )
        )
    )
    existing_expenses = result.scalars().all()

    existing_keys = {
        make_duplicate_key(e.expense_date, e.supplier, e.item_name, e.total_price)
        for e in existing_expenses
    }
    return existing_keys


async def batch_insert_expenses(
    db: AsyncSession,
    items: list[dict],
    sheets_synced: bool = True,
    user_id: int | None = None,
    actor: str = "system",
    assign_group_ids: bool = False,
) -> list[Expense]:
    """
    Simpan sekumpulan pengeluaran (misal dari CSV) ke Postgres secara batch.
    Flag sheets_synced default=True agar data historis impor tidak membebani Google Sheets.
    """
    from app.services.master_item_service import match_and_normalize_extracted_items

    await match_and_normalize_extracted_items(db, items, preserve_explicit_pay_status=True)

    saved = []
    today = date.today()

    for item in items:
        tot = Decimal(str(item.get("total_price") if item.get("total_price") is not None else (item.get("total_harga") or 0)))
        if tot <= 0:
            continue

        raw_date = item.get("expense_date", today)
        if isinstance(raw_date, str):
            try:
                expense_date = date.fromisoformat(raw_date[:10])
            except (ValueError, TypeError):
                expense_date = today
        elif isinstance(raw_date, date):
            expense_date = raw_date
        else:
            expense_date = today

        from app.services.accounting_lock_service import ensure_period_open
        await ensure_period_open(db, expense_date)

        raw_cat = item.get("category") or "Operasional"
        cat_lower = raw_cat.strip().lower()
        item_raw_name = item.get("item_name") or "Barang"
        is_tukar = cat_lower == "tukar cash" or "tukar cash" in item_raw_name.lower() or "tarik tunai" in item_raw_name.lower()

        sup_id = item.get("supplier_id")
        sup_name = (item.get("supplier") or "-").strip()

        if is_tukar:
            sup_name = "-"
            sup_id = None
        elif not sup_id and sup_name not in ("-", "None", ""):
            from app.services.supplier_service import get_or_create_supplier_by_name
            s_obj = await get_or_create_supplier_by_name(
                db,
                sup_name,
                auto_create=True,
                supplier_type="kurir" if cat_lower == "ongkir" else "toko",
            )
            if s_obj:
                sup_id = s_obj.id
                sup_name = s_obj.name

        raw_pay_status = item.get("pay_status") or "Lunas"
        dp_type_val = item.get("dp_type")
        dp_percent_val = Decimal(str(item["dp_percent"])) if item.get("dp_percent") is not None else None
        raw_paid_amount = Decimal(str(item.get("paid_amount") or 0))

        if is_dp_status(raw_pay_status):
            if dp_type_val == "percent" and dp_percent_val is not None and 0 < dp_percent_val < 100 and raw_paid_amount <= 0:
                raw_paid_amount = (tot * dp_percent_val / Decimal("100")).quantize(Decimal("0.01"))
            if raw_paid_amount >= tot:
                raw_pay_status = "Lunas"
                raw_paid_amount = tot
            elif raw_paid_amount > 0:
                raw_pay_status = "DP / Sebagian"
                if dp_percent_val is None and tot > 0:
                    dp_percent_val = (raw_paid_amount / tot * Decimal("100")).quantize(Decimal("0.01"))
            else:
                raw_pay_status = "Belum Lunas"
                raw_paid_amount = Decimal("0")
        elif is_paid_status(raw_pay_status):
            raw_pay_status = "Lunas"
            raw_paid_amount = tot
        else:
            raw_paid_amount = Decimal("0")

        expense = Expense(
            expense_date=expense_date,
            supplier=sup_name,
            supplier_id=sup_id,
            item_name=item_raw_name,
            qty=Decimal(str(item.get("qty") or 1)),
            unit=(item.get("unit") or item.get("satuan") or "Pcs").strip() or "Pcs",
            category=raw_cat,
            unit_price=Decimal(str(item.get("unit_price") or 0)),
            shipping_fee=Decimal(str(item.get("shipping_fee") or item.get("ongkir") or 0)),
            tax=Decimal(str(item.get("tax") or item.get("pajak") or 0)),
            other_fee=Decimal(str(item.get("other_fee") or item.get("biaya_lainnya") or 0)),
            discount=Decimal(str(item.get("discount") or item.get("diskon") or 0)),
            total_price=tot,
            pay_method=item.get("pay_method") or "Tunai",
            pay_status=raw_pay_status,
            due_date=item.get("due_date") or "-",
            paid_amount=raw_paid_amount,
            dp_type=dp_type_val if is_dp_status(raw_pay_status) else None,
            dp_percent=dp_percent_val if is_dp_status(raw_pay_status) else None,
            notes=item.get("notes") or "-",
            is_reimbursement=bool(item.get("is_reimbursement", False)),
            invoice_number=str(item.get("invoice_number") or item.get("no_invoice") or "-"),
            invoice_group_id=item.get("invoice_group_id"),
            invoice_proof_url=item.get("invoice_proof_url"),
            invoice_proof_name=item.get("invoice_proof_name"),
            purchase_request_id=item.get("purchase_request_id"),
            purchase_request_item_id=item.get("purchase_request_item_id"),
            msg_link=item.get("msg_link") or "Import CSV",
            user_id=item.get("user_id") or user_id,
            master_item_id=item.get("master_item_id"),
            packaging_id=item.get("packaging_id") if not is_tukar else None,
            retail_qty=_to_dec_or_none(item.get("retail_qty")) if not is_tukar else None,
            retail_unit=item.get("retail_unit") if not is_tukar else None,
            base_qty=_to_dec_or_none(item.get("base_qty")) if not is_tukar else None,
            base_unit=item.get("base_unit") if not is_tukar else None,
            base_unit_price=_to_dec_or_none(item.get("base_unit_price")) if not is_tukar else None,
            review_status=item.get("review_status") or "CONFIRMED",
            review_warning=item.get("review_warning"),
            bank_account_id=item.get("bank_account_id"),
            sheets_synced=sheets_synced,
        )
        db.add(expense)
        saved.append(expense)

    if assign_group_ids:
        _assign_batch_invoice_group_ids(saved, include_ongkir=True)

    await db.flush()

    valid_src_items = [
        item for item in items
        if Decimal(str(item.get("total_price") if item.get("total_price") is not None else (item.get("total_harga") or 0))) > 0
    ]

    for idx, exp in enumerate(saved):
        src_item = valid_src_items[idx] if idx < len(valid_src_items) else {}
        if is_dp_status(exp.pay_status) and float(exp.paid_amount or 0) > 0:
            raw_dp_date = src_item.get("dp_payment_date")
            if isinstance(raw_dp_date, date):
                dp_pay_date = raw_dp_date
            elif isinstance(raw_dp_date, str) and raw_dp_date.strip():
                try:
                    dp_pay_date = date.fromisoformat(raw_dp_date.strip()[:10])
                except (ValueError, TypeError):
                    dp_pay_date = exp.expense_date or date.today()
            else:
                dp_pay_date = exp.expense_date or date.today()

            target_acc = await _resolve_account_for_expense_payment(
                db, exp.bank_account_id, exp.pay_method or "Transfer", exp.bank_account_id
            )
            if exp.bank_account_id is None and target_acc is not None:
                exp.bank_account_id = target_acc

            db.add(
                ExpensePayment(
                    expense_id=exp.id,
                    payment_type="dp",
                    amount=exp.paid_amount,
                    dp_percent=exp.dp_percent,
                    payment_date=dp_pay_date,
                    pay_method=exp.pay_method or "Transfer",
                    bank_account_id=target_acc,
                    reference_no=src_item.get("dp_reference_no"),
                    notes="Pembayaran DP awal",
                    actor=actor,
                )
            )
    for idx, exp in enumerate(saved):
        await record_expense_log(
            db,
            expense_id=exp.id,
            action="CREATE",
            actor=actor,
            details={
                "item_name": exp.item_name,
                "total_price": float(exp.total_price),
                "supplier": exp.supplier,
                "expense_date": str(exp.expense_date),
                "category": exp.category,
                "msg_link": exp.msg_link,
            },
        )
        src_item = valid_src_items[idx] if idx < len(valid_src_items) else {}
        exp_cat_l = (exp.category or "").strip().lower()
        if exp_cat_l == "asset":
            from app.services.asset_service import sync_expense_to_fixed_assets
            await sync_expense_to_fixed_assets(
                db,
                exp,
                actor=actor,
                warranty_months=src_item.get("warranty_months"),
                useful_life_months=src_item.get("useful_life_months"),
                location=src_item.get("location") or src_item.get("asset_location"),
            )
        elif exp_cat_l == "maintenance" and src_item.get("asset_id"):
            from app.services.asset_service import add_asset_maintenance
            await add_asset_maintenance(
                db,
                asset_id=int(src_item["asset_id"]),
                maintenance_date=exp.expense_date,
                maintenance_type=src_item.get("maintenance_type") or "Perbaikan",
                vendor_name=exp.supplier or "-",
                cost=exp.total_price,
                description=f"{exp.item_name} — {exp.notes}" if exp.notes and exp.notes != "-" else exp.item_name,
                next_service_date=src_item.get("next_service_date"),
                expense_id=exp.id,
                create_expense=False,
                actor=actor,
            )

    await db.flush()

    from app.services.purchase_request_service import auto_match_and_fulfill
    for exp in saved:
        try:
            async with db.begin_nested():
                await auto_match_and_fulfill(db, exp, commit=False)
        except Exception as e:
            # Gunakan SAVEPOINT agar kegagalan opsional tidak merusak transaksi Postgres utama
            logger.warning("auto_match_and_fulfill dilewati untuk expense #%s: %s", exp.id, e)

    from app.services.inventory_service import sync_expense_inventory_effect
    for exp in saved:
        try:
            async with db.begin_nested():
                await sync_expense_inventory_effect(db, exp, actor=actor)
                await db.flush()
        except Exception as e:
            logger.warning("sync_expense_inventory_effect dilewati untuk expense #%s: %s", exp.id, e)

    return saved



# ──────────────────────────────────────────────
# Reimbursement (talangan) per user
# ──────────────────────────────────────────────

async def get_outstanding_reimbursements(
    db: AsyncSession,
    user_id: int | None = None,
    include_ongkir: bool = False,
) -> list[Expense]:
    """Ambil talangan (reimbursement) yang belum diganti.

    user_id=None → semua user (untuk admin). Selain itu hanya milik user tersebut.
    """
    query = (
        select(Expense)
        .where(Expense.is_reimbursement == True)  # noqa: E712
        .where(Expense.reimbursed_at.is_(None))
        .order_by(Expense.expense_date.asc(), Expense.id.asc())
    )
    if user_id is not None:
        query = query.where(Expense.user_id == user_id)
    if not include_ongkir:
        query = query.where(
            and_(
                or_(Expense.category.is_(None), func.lower(Expense.category) != "ongkir"),
                ~Expense.item_name.ilike("ongkir%"),
            )
        )
    result = await db.execute(query)
    return list(result.scalars().all())


async def group_reimbursements_by_user(
    db: AsyncSession,
    expenses: list[Expense],
) -> list[dict]:
    """Kelompokkan talangan per user → [{user_id, telegram_id, name, items, total}]."""
    user_ids = {e.user_id for e in expenses if e.user_id is not None}
    users: dict[int, User] = {}
    if user_ids:
        res = await db.execute(select(User).where(User.id.in_(user_ids)))
        users = {u.id: u for u in res.scalars().all()}

    groups: dict[int | None, dict] = {}
    for e in expenses:
        g = groups.get(e.user_id)
        if g is None:
            u = users.get(e.user_id) if e.user_id is not None else None
            g = {
                "user_id": e.user_id,
                "telegram_id": u.telegram_id if u else None,
                "name": (u.name if u and u.name else None) or ("Tanpa User (Web)" if e.user_id is None else f"User #{e.user_id}"),
                "items": [],
                "total": 0.0,
            }
            groups[e.user_id] = g
        g["items"].append(e)
        g["total"] += float(e.total_price or 0)

    return sorted(groups.values(), key=lambda g: -g["total"])


async def _sync_reimbursement_payment(
    db: AsyncSession,
    expense: Expense,
    *,
    transfer_dt: datetime,
    bank_account_id: int | None,
    pay_method: str,
    reference_no: str | None = None,
    proof_url: str | None = None,
    proof_name: str | None = None,
    paid_by: str | None = None,
    notes: str | None = None,
    actor: str = "system",
) -> ExpensePayment:
    """Pastikan ExpensePayment(payment_type='reimbursement') selalu sinkron dengan detail penggantian talangan."""
    existing_payments = await get_expense_payments(db, expense.id)
    reimb_pay = next((p for p in existing_payments if p.payment_type == "reimbursement"), None)

    user_name = None
    if expense.user_id:
        user_obj = await db.get(User, expense.user_id)
        if user_obj and user_obj.name:
            user_name = user_obj.name
    user_label = user_name or "karyawan"
    resolved_notes = (notes or "").strip() or f"Penggantian uang talangan kepada {user_label}"

    if reimb_pay is not None:
        reimb_pay.amount = Decimal(str(expense.total_price or 0))
        reimb_pay.payment_date = transfer_dt.date()
        reimb_pay.pay_method = pay_method or "Transfer"
        reimb_pay.bank_account_id = bank_account_id
        reimb_pay.reference_no = reference_no
        reimb_pay.proof_url = proof_url
        reimb_pay.proof_name = proof_name
        reimb_pay.paid_by = paid_by
        reimb_pay.notes = resolved_notes
        reimb_pay.actor = actor
        return reimb_pay

    reimb_pay = ExpensePayment(
        expense_id=expense.id,
        payment_type="reimbursement",
        amount=Decimal(str(expense.total_price or 0)),
        payment_date=transfer_dt.date(),
        pay_method=pay_method or "Transfer",
        bank_account_id=bank_account_id,
        reference_no=reference_no,
        proof_url=proof_url,
        proof_name=proof_name,
        paid_by=paid_by,
        notes=resolved_notes,
        actor=actor,
    )
    db.add(reimb_pay)
    return reimb_pay


def _snapshot_reimbursement_fields(e: Expense) -> dict[str, Any]:
    return {
        "reimbursed_at": str(e.reimbursed_at) if e.reimbursed_at else None,
        "reimbursed_bank_account_id": getattr(e, "reimbursed_bank_account_id", None),
        "reimbursed_by": getattr(e, "reimbursed_by", None),
        "reimbursed_method": getattr(e, "reimbursed_method", None),
        "reimbursed_ref": getattr(e, "reimbursed_ref", None),
        "reimbursed_to_account": getattr(e, "reimbursed_to_account", None),
        "reimbursed_proof_url": getattr(e, "reimbursed_proof_url", None),
        "reimbursed_proof_name": getattr(e, "reimbursed_proof_name", None),
        "reimbursed_notes": getattr(e, "reimbursed_notes", None),
        "reimbursed_admin_fee": float(getattr(e, "reimbursed_admin_fee", 0) or 0),
    }


def _diff_reimbursement_snapshots(old_snap: dict[str, Any], new_snap: dict[str, Any]) -> dict[str, dict[str, Any]]:
    changes: dict[str, dict[str, Any]] = {}
    for key, new_val in new_snap.items():
        old_val = old_snap.get(key)
        if old_val != new_val:
            changes[key] = {"old": old_val, "new": new_val}
    return changes


async def mark_reimbursed(
    db: AsyncSession,
    expense_ids: list[int],
    actor: str = "system",
    *,
    bank_account_id: int | None = None,
    reimbursed_at: datetime | str | None = None,
    reimbursed_by: str | None = None,
    pay_method: str | None = None,
    reference_no: str | None = None,
    to_account: str | None = None,
    proof_url: str | None = None,
    proof_name: str | None = None,
    notes: str | None = None,
    admin_fee: float = 0.0,
) -> list[Expense]:
    """Tandai talangan sudah diganti. Hanya memproses item reimbursement yang belum diganti."""
    return await settle_reimbursements(
        db,
        expense_ids=expense_ids,
        action="mark_reimbursed",
        actor=actor,
        bank_account_id=bank_account_id,
        reimbursed_at=reimbursed_at,
        reimbursed_by=reimbursed_by,
        pay_method=pay_method,
        reference_no=reference_no,
        to_account=to_account,
        proof_url=proof_url,
        proof_name=proof_name,
        notes=notes,
        admin_fee=admin_fee,
    )


async def settle_reimbursements(
    db: AsyncSession,
    expense_ids: list[int],
    action: str = "mark_reimbursed",
    actor: str = "system",
    bank_account_id: int | None = None,
    reimbursed_at: datetime | str | None = None,
    reimbursed_by: str | None = None,
    pay_method: str | None = None,
    reference_no: str | None = None,
    to_account: str | None = None,
    proof_url: str | None = None,
    proof_name: str | None = None,
    notes: str | None = None,
    admin_fee: float | None = 0.0,
) -> list[Expense]:
    """Tandai talangan sebagai sudah diganti, perbarui detail transfer, atau batalkan status penggantian."""
    from fastapi import HTTPException, status as http_status

    if not expense_ids:
        return []

    if action not in ("mark_reimbursed", "update_details", "unmark"):
        raise HTTPException(
            status_code=http_status.HTTP_400_BAD_REQUEST,
            detail=f"Aksi penggantian talangan tidak valid: '{action}'.",
        )

    acc_name_cache: dict[int, str] = {}
    if bank_account_id is not None:
        acc_obj = await db.get(BankAccount, bank_account_id)
        if not acc_obj:
            raise HTTPException(
                status_code=http_status.HTTP_404_NOT_FOUND,
                detail=f"Rekening sumber dana #{bank_account_id} tidak ditemukan.",
            )
        acc_name_cache[acc_obj.id] = acc_obj.name

    clean_proof_url = validate_safe_proof_url(proof_url) if proof_url is not None else None
    clean_by = reimbursed_by.strip() if isinstance(reimbursed_by, str) and reimbursed_by.strip() else None
    clean_method = pay_method.strip() if isinstance(pay_method, str) and pay_method.strip() else None
    clean_ref = reference_no.strip() if isinstance(reference_no, str) and reference_no.strip() else None
    clean_to_acc = to_account.strip() if isinstance(to_account, str) and to_account.strip() else None
    clean_proof_name = proof_name.strip() if isinstance(proof_name, str) and proof_name.strip() else None
    clean_notes = notes.strip() if isinstance(notes, str) and notes.strip() else None
    fee_dec = Decimal(str(round(max(0.0, float(admin_fee or 0.0)), 2))) if admin_fee is not None else None

    res = await db.execute(
        select(Expense)
        .where(Expense.id.in_(expense_ids))
        .where(Expense.is_reimbursement == True)  # noqa: E712
        .order_by(Expense.id.asc())
    )
    items = list(res.scalars().all())
    parsed_transfer_dt = (
        parse_transfer_datetime(reimbursed_at)
        if action == "mark_reimbursed" or (action == "update_details" and reimbursed_at is not None)
        else None
    )
    updated: list[Expense] = []
    settled_idx = 0
    updated_idx = 0

    async def _get_acc_name(acc_id: int | None) -> str | None:
        if acc_id is None:
            return None
        if acc_id not in acc_name_cache:
            acc = await db.get(BankAccount, acc_id)
            if acc:
                acc_name_cache[acc_id] = acc.name
        return acc_name_cache.get(acc_id)

    for e in items:
        if action == "mark_reimbursed":
            if e.reimbursed_at is None:
                from app.services.accounting_lock_service import ensure_period_open
                await ensure_period_open(db, parsed_transfer_dt)
                old_snap = _snapshot_reimbursement_fields(e)
                target_acc = await _resolve_account_for_expense_payment(
                    db, bank_account_id, clean_method or "Transfer", e.bank_account_id
                )
                item_method = clean_method or "Transfer"
                item_fee = (fee_dec if fee_dec is not None else Decimal("0")) if settled_idx == 0 else Decimal("0")

                e.reimbursed_at = parsed_transfer_dt
                e.reimbursed_bank_account_id = target_acc
                if bank_account_id is not None:
                    e.bank_account_id = bank_account_id
                elif e.bank_account_id is None and target_acc is not None:
                    e.bank_account_id = target_acc
                e.reimbursed_by = clean_by
                e.reimbursed_method = item_method
                e.reimbursed_ref = clean_ref
                e.reimbursed_to_account = clean_to_acc
                e.reimbursed_proof_url = clean_proof_url
                e.reimbursed_proof_name = clean_proof_name
                e.reimbursed_notes = clean_notes
                e.reimbursed_admin_fee = item_fee
                e.sheets_synced = False

                await _sync_reimbursement_payment(
                    db,
                    e,
                    transfer_dt=parsed_transfer_dt,
                    bank_account_id=target_acc,
                    pay_method=item_method,
                    reference_no=clean_ref,
                    proof_url=clean_proof_url,
                    proof_name=clean_proof_name,
                    paid_by=clean_by,
                    notes=clean_notes,
                    actor=actor,
                )

                new_snap = _snapshot_reimbursement_fields(e)
                changes = _diff_reimbursement_snapshots(old_snap, new_snap)
                acc_name = await _get_acc_name(target_acc)
                await record_expense_log(
                    db,
                    expense_id=e.id,
                    entity_type="expense",
                    entity_id=e.id,
                    action="UPDATE",
                    actor=actor,
                    details={
                        "item_name": e.item_name,
                        "supplier": e.supplier,
                        "total_price": float(e.total_price or 0),
                        "sub_action": "REIMBURSEMENT_SETTLE",
                        "reimbursed_bank_account_name": acc_name,
                        "changes": changes,
                    },
                )
                settled_idx += 1
                updated.append(e)

        elif action == "update_details":
            if e.reimbursed_at is not None:
                from app.services.accounting_lock_service import ensure_period_open
                await ensure_period_open(db, e.reimbursed_at)
                if parsed_transfer_dt is not None:
                    await ensure_period_open(db, parsed_transfer_dt)
                old_snap = _snapshot_reimbursement_fields(e)
                item_dt = parsed_transfer_dt if parsed_transfer_dt is not None else e.reimbursed_at
                item_method = clean_method if pay_method is not None else (e.reimbursed_method or "Transfer")
                preferred_acc = bank_account_id if bank_account_id is not None else e.reimbursed_bank_account_id
                target_acc = await _resolve_account_for_expense_payment(
                    db, preferred_acc, item_method, e.bank_account_id
                )

                e.reimbursed_at = item_dt
                e.reimbursed_bank_account_id = target_acc
                if bank_account_id is not None:
                    e.bank_account_id = bank_account_id
                elif e.bank_account_id is None and target_acc is not None:
                    e.bank_account_id = target_acc

                if reimbursed_by is not None:
                    e.reimbursed_by = clean_by
                if pay_method is not None:
                    e.reimbursed_method = item_method
                elif not e.reimbursed_method:
                    e.reimbursed_method = item_method
                if reference_no is not None:
                    e.reimbursed_ref = clean_ref
                if to_account is not None:
                    e.reimbursed_to_account = clean_to_acc
                if proof_url is not None:
                    e.reimbursed_proof_url = clean_proof_url
                if proof_name is not None:
                    e.reimbursed_proof_name = clean_proof_name
                if notes is not None:
                    e.reimbursed_notes = clean_notes
                if fee_dec is not None:
                    e.reimbursed_admin_fee = fee_dec if updated_idx == 0 else Decimal("0")
                e.sheets_synced = False

                await _sync_reimbursement_payment(
                    db,
                    e,
                    transfer_dt=item_dt,
                    bank_account_id=target_acc,
                    pay_method=e.reimbursed_method or "Transfer",
                    reference_no=e.reimbursed_ref,
                    proof_url=e.reimbursed_proof_url,
                    proof_name=e.reimbursed_proof_name,
                    paid_by=e.reimbursed_by,
                    notes=e.reimbursed_notes,
                    actor=actor,
                )

                new_snap = _snapshot_reimbursement_fields(e)
                changes = _diff_reimbursement_snapshots(old_snap, new_snap)
                if changes:
                    acc_name = await _get_acc_name(target_acc)
                    await record_expense_log(
                        db,
                        expense_id=e.id,
                        entity_type="expense",
                        entity_id=e.id,
                        action="UPDATE",
                        actor=actor,
                        details={
                            "item_name": e.item_name,
                            "supplier": e.supplier,
                            "total_price": float(e.total_price or 0),
                            "sub_action": "REIMBURSEMENT_UPDATE",
                            "reimbursed_bank_account_name": acc_name,
                            "changes": changes,
                        },
                    )
                updated_idx += 1
                updated.append(e)

        elif action == "unmark":
            if e.reimbursed_at is not None:
                from app.services.accounting_lock_service import ensure_period_open
                await ensure_period_open(db, e.reimbursed_at)
                old_snap = _snapshot_reimbursement_fields(e)
                e.reimbursed_at = None
                e.reimbursed_bank_account_id = None
                e.reimbursed_by = None
                e.reimbursed_method = None
                e.reimbursed_ref = None
                e.reimbursed_to_account = None
                e.reimbursed_proof_url = None
                e.reimbursed_proof_name = None
                e.reimbursed_notes = None
                e.reimbursed_admin_fee = Decimal("0")
                e.sheets_synced = False

                existing_payments = list(getattr(e, "payments", None) or [])
                if not existing_payments:
                    existing_payments = await get_expense_payments(db, e.id)
                for p in existing_payments:
                    if p.payment_type == "reimbursement":
                        await db.delete(p)

                new_snap = _snapshot_reimbursement_fields(e)
                changes = _diff_reimbursement_snapshots(old_snap, new_snap)
                await record_expense_log(
                    db,
                    expense_id=e.id,
                    entity_type="expense",
                    entity_id=e.id,
                    action="UPDATE",
                    actor=actor,
                    details={
                        "item_name": e.item_name,
                        "supplier": e.supplier,
                        "total_price": float(e.total_price or 0),
                        "sub_action": "REIMBURSEMENT_UNMARK",
                        "changes": changes,
                    },
                )
                updated.append(e)

    await db.flush()
    return updated


async def get_reimbursement_summary(
    db: AsyncSession,
    month: int | None = None,
    year: int | None = None,
    user_id: int | None = None,
    include_ongkir: bool = False,
    talangan_type: str | None = None,
    start_date: date | None = None,
    end_date: date | None = None,
) -> dict:
    """Ringkasan statistik data talangan (reimbursement) & rincian per user.

    start_date/end_date (inklusif) lebih diutamakan daripada month/year.
    """
    query = select(Expense).where(Expense.is_reimbursement == True)  # noqa: E712
    if talangan_type == "ongkir":
        query = query.where(
            or_(
                func.lower(Expense.category) == "ongkir",
                Expense.item_name.ilike("ongkir%"),
                Expense.supplier.ilike("%gosend%"),
                Expense.supplier.ilike("%grabexpress%"),
                Expense.supplier.ilike("%lalamove%"),
                Expense.supplier.ilike("%maxim%"),
                Expense.supplier.ilike("%j&t%"),
                Expense.supplier.ilike("%sicepat%"),
            )
        )
    elif talangan_type == "belanja":
        query = query.where(
            and_(
                or_(Expense.category.is_(None), func.lower(Expense.category) != "ongkir"),
                ~Expense.item_name.ilike("ongkir%"),
            )
        )
    elif talangan_type == "all" or include_ongkir:
        pass
    else:
        query = query.where(
            and_(
                or_(Expense.category.is_(None), func.lower(Expense.category) != "ongkir"),
                ~Expense.item_name.ilike("ongkir%"),
            )
        )
    if start_date or end_date:
        if start_date:
            query = query.where(Expense.expense_date >= start_date)
        if end_date:
            query = query.where(Expense.expense_date <= end_date)
    elif month and year:
        start = date(year, month, 1)
        end = date(year + 1, 1, 1) if month == 12 else date(year, month + 1, 1)
        query = query.where(and_(Expense.expense_date >= start, Expense.expense_date < end))
    if user_id is not None:
        query = query.where(Expense.user_id == user_id)

    res = await db.execute(query)
    expenses = list(res.scalars().all())

    user_ids = {e.user_id for e in expenses if e.user_id is not None}
    users_map: dict[int, User] = {}
    if user_ids:
        u_res = await db.execute(select(User).where(User.id.in_(user_ids)))
        users_map = {u.id: u for u in u_res.scalars().all()}

    pending_count = 0
    pending_total = 0.0
    reimbursed_count = 0
    reimbursed_total = 0.0

    belanja_pending_count = 0
    belanja_pending_total = 0.0
    ongkir_pending_count = 0
    ongkir_pending_total = 0.0

    belanja_reimbursed_count = 0
    belanja_reimbursed_total = 0.0
    ongkir_reimbursed_count = 0
    ongkir_reimbursed_total = 0.0

    belanja_total_count = 0
    belanja_total_nominal = 0.0
    ongkir_total_count = 0
    ongkir_total_nominal = 0.0

    by_user_dict: dict[int | None, dict] = {}

    for e in expenses:
        nominal = float(e.total_price or 0)
        is_pending = e.reimbursed_at is None
        is_ongkir = (
            (e.category and e.category.lower() == "ongkir")
            or (e.item_name and e.item_name.lower().startswith("ongkir"))
            or (e.supplier and any(k in e.supplier.lower() for k in ("gosend", "grabexpress", "lalamove", "maxim", "sicepat", "j&t")))
        )

        if is_pending:
            pending_count += 1
            pending_total += nominal
            if is_ongkir:
                ongkir_pending_count += 1
                ongkir_pending_total += nominal
            else:
                belanja_pending_count += 1
                belanja_pending_total += nominal
        else:
            reimbursed_count += 1
            reimbursed_total += nominal
            if is_ongkir:
                ongkir_reimbursed_count += 1
                ongkir_reimbursed_total += nominal
            else:
                belanja_reimbursed_count += 1
                belanja_reimbursed_total += nominal

        if is_ongkir:
            ongkir_total_count += 1
            ongkir_total_nominal += nominal
        else:
            belanja_total_count += 1
            belanja_total_nominal += nominal

        uid = e.user_id
        if uid not in by_user_dict:
            u = users_map.get(uid) if uid is not None else None
            user_name = (u.name if u and u.name else None) or ("Tanpa User (Web)" if uid is None else f"User #{uid}")
            by_user_dict[uid] = {
                "user_id": uid,
                "user_name": user_name,
                "telegram_id": u.telegram_id if u else None,
                "pending_count": 0,
                "pending_total": 0.0,
                "reimbursed_count": 0,
                "reimbursed_total": 0.0,
                "total_count": 0,
                "total_nominal": 0.0,
                "belanja_pending_count": 0,
                "belanja_pending_total": 0.0,
                "ongkir_pending_count": 0,
                "ongkir_pending_total": 0.0,
                "belanja_reimbursed_count": 0,
                "belanja_reimbursed_total": 0.0,
                "ongkir_reimbursed_count": 0,
                "ongkir_reimbursed_total": 0.0,
                "belanja_total_count": 0,
                "belanja_total_nominal": 0.0,
                "ongkir_total_count": 0,
                "ongkir_total_nominal": 0.0,
            }

        g = by_user_dict[uid]
        g["total_count"] += 1
        g["total_nominal"] += nominal
        if is_ongkir:
            g["ongkir_total_count"] += 1
            g["ongkir_total_nominal"] += nominal
        else:
            g["belanja_total_count"] += 1
            g["belanja_total_nominal"] += nominal

        if is_pending:
            g["pending_count"] += 1
            g["pending_total"] += nominal
            if is_ongkir:
                g["ongkir_pending_count"] += 1
                g["ongkir_pending_total"] += nominal
            else:
                g["belanja_pending_count"] += 1
                g["belanja_pending_total"] += nominal
        else:
            g["reimbursed_count"] += 1
            g["reimbursed_total"] += nominal
            if is_ongkir:
                g["ongkir_reimbursed_count"] += 1
                g["ongkir_reimbursed_total"] += nominal
            else:
                g["belanja_reimbursed_count"] += 1
                g["belanja_reimbursed_total"] += nominal

    by_user = sorted(
        by_user_dict.values(),
        key=lambda item: (-item["pending_total"], -item["total_nominal"])
    )

    return {
        "ok": True,
        "pending_count": pending_count,
        "pending_total": pending_total,
        "reimbursed_count": reimbursed_count,
        "reimbursed_total": reimbursed_total,
        "total_count": len(expenses),
        "total_nominal": pending_total + reimbursed_total,
        "belanja_pending_count": belanja_pending_count,
        "belanja_pending_total": belanja_pending_total,
        "ongkir_pending_count": ongkir_pending_count,
        "ongkir_pending_total": ongkir_pending_total,
        "belanja_reimbursed_count": belanja_reimbursed_count,
        "belanja_reimbursed_total": belanja_reimbursed_total,
        "ongkir_reimbursed_count": ongkir_reimbursed_count,
        "ongkir_reimbursed_total": ongkir_reimbursed_total,
        "belanja_total_count": belanja_total_count,
        "belanja_total_nominal": belanja_total_nominal,
        "ongkir_total_count": ongkir_total_count,
        "ongkir_total_nominal": ongkir_total_nominal,
        "by_user": by_user,
    }


async def get_unpaid_summary(
    db: AsyncSession,
    month: int | None = None,
    year: int | None = None,
    supplier_id: int | None = None,
    start_date: date | None = None,
    end_date: date | None = None,
) -> dict:
    """Ringkasan statistik transaksi belum lunas & DP, tempo terdekat, dan rekap per supplier."""
    query = select(Expense).where(unpaid_status_clause())
    if start_date or end_date:
        if start_date:
            query = query.where(Expense.expense_date >= start_date)
        if end_date:
            query = query.where(Expense.expense_date <= end_date)
    elif month and year:
        start = date(year, month, 1)
        end = date(year + 1, 1, 1) if month == 12 else date(year, month + 1, 1)
        query = query.where(and_(Expense.expense_date >= start, Expense.expense_date < end))
    if supplier_id is not None:
        query = query.where(Expense.supplier_id == supplier_id)

    res = await db.execute(query)
    expenses = list(res.scalars().all())

    today = date.today()
    total_unpaid_count = len(expenses)
    total_unpaid_nominal = 0.0
    total_invoice_nominal = 0.0
    dp_count = 0
    dp_paid_nominal = 0.0
    dp_remaining_nominal = 0.0
    overdue_count = 0
    overdue_nominal = 0.0
    due_today_count = 0
    due_today_nominal = 0.0
    due_soon_count = 0
    due_soon_nominal = 0.0
    no_due_date_count = 0

    parsed_items = []
    by_supplier_dict: dict[str, dict] = {}

    for e in expenses:
        total_val, paid_val, remaining_val, _ = get_expense_payment_breakdown(e)
        nom = remaining_val
        total_unpaid_nominal += nom
        total_invoice_nominal += total_val

        if is_dp_status(e.pay_status) or paid_val > 0:
            dp_count += 1
            dp_paid_nominal += paid_val
            dp_remaining_nominal += remaining_val

        due_d = parse_due_date(e.due_date)
        days_left = None
        is_overdue = False
        is_today = False
        urgency = "none"

        if due_d:
            days_left = (due_d - today).days
            if days_left < 0:
                is_overdue = True
                urgency = "overdue"
                overdue_count += 1
                overdue_nominal += nom
            elif days_left == 0:
                is_today = True
                urgency = "today"
                due_today_count += 1
                due_today_nominal += nom
            elif days_left <= 7:
                urgency = "soon"
                due_soon_count += 1
                due_soon_nominal += nom
            else:
                urgency = "upcoming"

            parsed_items.append({
                "expense_id": e.id,
                "item_name": e.item_name,
                "supplier": e.supplier or "-",
                "due_date": str(e.due_date),
                "parsed_due_date": due_d.isoformat(),
                "total_price": total_val,
                "paid_amount": paid_val,
                "remaining_amount": remaining_val,
                "pay_status": e.pay_status or "Belum Lunas",
                "days_left": days_left,
                "is_overdue": is_overdue,
                "is_today": is_today,
                "urgency": urgency,
                "_due_d": due_d,
            })
        else:
            no_due_date_count += 1

        # Group by supplier
        sup_name = (e.supplier or "-").strip()
        if not sup_name or sup_name in ("-", "None", ""):
            sup_name = "Tanpa Toko / Supplier"

        if sup_name not in by_supplier_dict:
            by_supplier_dict[sup_name] = {
                "supplier_id": getattr(e, "supplier_id", None),
                "supplier_name": sup_name,
                "unpaid_count": 0,
                "unpaid_total": 0.0,
                "dp_count": 0,
                "dp_paid_total": 0.0,
                "paid_count": 0,
                "paid_total": 0.0,
                "total_count": 0,
                "total_nominal": 0.0,
                "nearest_due_date": None,
                "nearest_days_left": None,
                "has_overdue": False,
                "_earliest_date": None,
            }

        g = by_supplier_dict[sup_name]
        g["unpaid_count"] += 1
        g["unpaid_total"] += nom
        g["total_count"] += 1
        g["total_nominal"] += total_val
        if is_dp_status(e.pay_status) or paid_val > 0:
            g["dp_count"] += 1
            g["dp_paid_total"] += paid_val
        if is_overdue:
            g["has_overdue"] = True
        if due_d:
            if g["_earliest_date"] is None or due_d < g["_earliest_date"]:
                g["_earliest_date"] = due_d
                g["nearest_due_date"] = due_d.isoformat()
                g["nearest_days_left"] = (due_d - today).days

    # Temukan jatuh tempo terdekat
    nearest_due = None
    if parsed_items:
        parsed_items.sort(key=lambda x: (x["_due_d"], -x["remaining_amount"]))
        top = parsed_items[0]
        nearest_due = {
            "expense_id": top["expense_id"],
            "item_name": top["item_name"],
            "supplier": top["supplier"],
            "due_date": top["due_date"],
            "parsed_due_date": top["parsed_due_date"],
            "total_price": top["total_price"],
            "paid_amount": top["paid_amount"],
            "remaining_amount": top["remaining_amount"],
            "pay_status": top["pay_status"],
            "days_left": top["days_left"],
            "is_overdue": top["is_overdue"],
            "is_today": top["is_today"],
            "urgency": top["urgency"],
        }

    by_supplier = []
    for g in by_supplier_dict.values():
        g.pop("_earliest_date", None)
        by_supplier.append(g)

    by_supplier.sort(key=lambda s: -s["unpaid_total"])

    return {
        "ok": True,
        "total_unpaid_count": total_unpaid_count,
        "total_unpaid_nominal": total_unpaid_nominal,
        "unpaid_count": total_unpaid_count,
        "unpaid_total": total_unpaid_nominal,
        "dp_count": dp_count,
        "dp_paid_nominal": dp_paid_nominal,
        "dp_remaining_nominal": dp_remaining_nominal,
        "total_invoice_nominal": total_invoice_nominal,
        "paid_count": 0,
        "paid_total": 0.0,
        "total_count": total_unpaid_count,
        "overdue_count": overdue_count,
        "overdue_nominal": overdue_nominal,
        "overdue_total": overdue_nominal,
        "due_today_count": due_today_count,
        "due_today_nominal": due_today_nominal,
        "due_soon_count": due_soon_count,
        "due_soon_nominal": due_soon_nominal,
        "no_due_date_count": no_due_date_count,
        "nearest_due": nearest_due,
        "by_supplier": by_supplier,
    }


async def settle_unpaid_expenses(
    db: AsyncSession,
    expense_ids: list[int],
    action: str = "mark_paid",
    actor: str = "system",
    bank_account_id: int | None = None,
    pay_method: str | None = None,
    payment_date: date | None = None,
    reference_no: str | None = None,
    notes: str | None = None,
) -> list[Expense]:
    """Tandai transaksi belum lunas / DP menjadi lunas (catat pelunasan) atau batalkan pelunasan."""
    if not expense_ids:
        return []

    res = await db.execute(select(Expense).where(Expense.id.in_(expense_ids)))
    items = list(res.scalars().all())
    updated = []

    pay_dt = payment_date or date.today()
    for e in items:
        old_status = e.pay_status
        total_val, paid_val, remaining_val, _ = get_expense_payment_breakdown(e)

        if action == "mark_paid":
            if is_paid_status(old_status):
                continue
            existing_payments = list(getattr(e, "payments", None) or [])
            if paid_val > 0 and not any(p.payment_type in ("dp", "installment") for p in existing_payments):
                is_explicit_dp = is_dp_status(e.pay_status) or e.dp_percent is not None
                initial_type = "dp" if is_explicit_dp else "installment"
                initial_note = "Pembayaran DP awal" if is_explicit_dp else "Pembayaran Termin #1"
                retro_dp = ExpensePayment(
                    expense_id=e.id,
                    payment_type=initial_type,
                    amount=Decimal(str(round(paid_val, 2))),
                    dp_percent=e.dp_percent,
                    payment_date=e.expense_date or date.today(),
                    pay_method=e.pay_method or "Transfer",
                    bank_account_id=e.bank_account_id,
                    notes=initial_note,
                    actor=actor,
                )
                db.add(retro_dp)
                existing_payments.append(retro_dp)

            if remaining_val > 0:
                is_cod = (e.pay_method or "").strip().upper() == "COD" or "cod" in (e.notes or "").lower()
                has_inst = any(p.payment_type == "installment" for p in existing_payments)
                has_dp = any(p.payment_type == "dp" for p in existing_payments)
                if notes and notes.strip() and notes.strip() != "-":
                    settle_note = notes.strip()
                elif is_cod:
                    settle_note = "Pelunasan COD (Bayar di Kasir)"
                elif has_inst:
                    settle_note = "Pelunasan Akhir (Termin)"
                elif has_dp:
                    settle_note = "Pelunasan Akhir (Sisa DP)"
                else:
                    settle_note = "Pelunasan tagihan"

                settle_method = pay_method or ("Tunai Kasir" if is_cod and (e.pay_method or "").strip().upper() == "COD" else (e.pay_method or "Transfer"))
                target_acc = await _resolve_account_for_expense_payment(
                    db, bank_account_id, settle_method, e.bank_account_id
                )
                db.add(
                    ExpensePayment(
                        expense_id=e.id,
                        payment_type="settlement",
                        amount=Decimal(str(round(remaining_val, 2))),
                        payment_date=pay_dt,
                        pay_method=settle_method,
                        bank_account_id=target_acc,
                        reference_no=reference_no,
                        notes=settle_note,
                        actor=actor,
                    )
                )
            e.pay_status = "Lunas"
            e.paid_amount = e.total_price
            if bank_account_id is not None:
                e.bank_account_id = bank_account_id
            elif e.bank_account_id is None and target_acc is not None:
                e.bank_account_id = target_acc
            if pay_method:
                e.pay_method = pay_method
            e.sheets_synced = False
            await record_expense_log(
                db,
                expense_id=e.id,
                action="STATUS_CHANGE",
                actor=actor,
                details={
                    "item_name": e.item_name,
                    "settled_amount": remaining_val,
                    "changes": {
                        "pay_status": {
                            "old": old_status,
                            "new": "Lunas",
                        }
                    },
                },
            )
            updated.append(e)
        else:
            # Batalkan status Lunas: hapus pembayaran bertipe 'settlement' jika ada,
            # pertahankan DP sebelumnya bila ada.
            existing_payments = list(getattr(e, "payments", None) or [])
            kept_payments = [p for p in existing_payments if p.payment_type != "settlement"]
            for p in existing_payments:
                if p.payment_type == "settlement":
                    await db.delete(p)
            kept_total = sum(float(p.amount or 0) for p in kept_payments)
            if kept_total > 0 and kept_total < total_val:
                target_status = "DP / Sebagian"
                e.paid_amount = Decimal(str(round(kept_total, 2)))
            else:
                target_status = "Belum Lunas"
                e.paid_amount = Decimal("0")
                e.dp_type = None
                e.dp_percent = None
            if old_status != target_status:
                e.pay_status = target_status
                e.sheets_synced = False
                await record_expense_log(
                    db,
                    expense_id=e.id,
                    action="STATUS_CHANGE",
                    actor=actor,
                    details={
                        "item_name": e.item_name,
                        "changes": {
                            "pay_status": {
                                "old": old_status,
                                "new": target_status,
                            }
                        },
                    },
                )
                updated.append(e)

    await db.flush()
    return updated


async def get_expense_payments(
    db: AsyncSession,
    expense_id: int,
) -> list[ExpensePayment]:
    """Ambil riwayat pembayaran DP, termin, dan pelunasan untuk satu expense."""
    res = await db.execute(
        select(ExpensePayment)
        .where(ExpensePayment.expense_id == expense_id)
        .order_by(ExpensePayment.payment_date.asc(), ExpensePayment.id.asc())
    )
    return list(res.scalars().all())


async def record_expense_payment(
    db: AsyncSession,
    expense_id: int,
    *,
    amount: float | None = None,
    dp_percent: float | None = None,
    payment_type: str | None = None,
    payment_date: date | None = None,
    pay_method: str = "Transfer",
    bank_account_id: int | None = None,
    reference_no: str | None = None,
    proof_url: str | None = None,
    proof_name: str | None = None,
    paid_by: str | None = None,
    notes: str = "-",
    due_date: str | None = None,
    settle_full: bool = False,
    actor: str = "system",
) -> tuple[Expense, ExpensePayment]:
    """Catat pembayaran DP, termin/cicilan, atau pelunasan sisa untuk suatu tagihan."""
    from fastapi import HTTPException, status as http_status

    expense = await get_expense_by_id(db, expense_id)
    if not expense:
        raise HTTPException(
            status_code=http_status.HTTP_404_NOT_FOUND,
            detail="Data tagihan tidak ditemukan.",
        )

    from app.services.accounting_lock_service import ensure_period_open
    await ensure_period_open(db, payment_date or date.today())

    total_val, old_paid, remaining_val, _ = get_expense_payment_breakdown(expense)
    if is_paid_status(expense.pay_status) or remaining_val <= 0:
        raise HTTPException(
            status_code=http_status.HTTP_400_BAD_REQUEST,
            detail="Tagihan ini sudah berstatus Lunas dan tidak memiliki sisa pembayaran.",
        )

    if settle_full:
        pay_amt = remaining_val
    elif dp_percent is not None:
        pay_amt = round(total_val * (float(dp_percent) / 100.0), 2)
        if abs(pay_amt - remaining_val) <= 1.0 or pay_amt > remaining_val:
            pay_amt = remaining_val
    elif amount is not None:
        pay_amt = round(float(amount), 2)
    else:
        raise HTTPException(
            status_code=http_status.HTTP_400_BAD_REQUEST,
            detail="Nominal pembayaran atau persentase DP harus diisi.",
        )

    if pay_amt <= 0:
        raise HTTPException(
            status_code=http_status.HTTP_400_BAD_REQUEST,
            detail="Nominal pembayaran harus lebih dari Rp 0.",
        )

    if pay_amt > remaining_val + 1.0:
        raise HTTPException(
            status_code=http_status.HTTP_400_BAD_REQUEST,
            detail=f"Nominal pembayaran (Rp {pay_amt:,.0f}) melebihi sisa tagihan (Rp {remaining_val:,.0f}).",
        )

    # Snap jika mendekati pelunasan penuh
    if abs(pay_amt - remaining_val) <= 1.0:
        pay_amt = remaining_val

    new_paid = round(old_paid + pay_amt, 2)
    is_now_full = new_paid >= total_val - 0.01

    existing_payments = await get_expense_payments(db, expense.id)
    is_cod = (expense.pay_method or "").strip().upper() == "COD" or "cod" in (expense.notes or "").lower()
    has_inst = any(p.payment_type == "installment" for p in existing_payments)
    has_dp = any(p.payment_type == "dp" for p in existing_payments)

    if is_now_full:
        resolved_type = "settlement"
        new_paid = total_val
    elif payment_type in ("dp", "installment", "settlement", "reimbursement"):
        resolved_type = payment_type
    elif old_paid <= 0:
        if dp_percent is not None or is_dp_status(expense.pay_status):
            resolved_type = "dp"
        else:
            resolved_type = "installment"
    else:
        resolved_type = "installment"

    computed_pct = dp_percent if dp_percent is not None else (
        round((pay_amt / total_val) * 100.0, 2) if total_val > 0 else None
    )

    clean_notes = (notes or "").strip()
    if not clean_notes or clean_notes == "-":
        if resolved_type == "settlement":
            if is_cod:
                resolved_notes = "Pelunasan COD (Bayar di Kasir)"
            elif has_inst:
                resolved_notes = "Pelunasan Akhir (Termin)"
            elif has_dp:
                resolved_notes = "Pelunasan Akhir (Sisa DP)"
            else:
                resolved_notes = "Pelunasan sisa tagihan"
        elif resolved_type == "installment":
            inst_num = len([p for p in existing_payments if p.payment_type == "installment"]) + 1
            pct_label = f" ({computed_pct}%)" if computed_pct else ""
            resolved_notes = f"Pembayaran Termin #{inst_num}{pct_label}"
        elif resolved_type == "dp":
            resolved_notes = f"Pembayaran DP awal ({computed_pct}%)" if computed_pct else "Pembayaran DP awal"
        else:
            resolved_notes = "-"
    else:
        resolved_notes = clean_notes

    effective_pay_method = pay_method or ("Tunai Kasir" if is_cod and resolved_type == "settlement" else (expense.pay_method or "Transfer"))
    target_bank_id = await _resolve_account_for_expense_payment(
        db, bank_account_id, effective_pay_method, expense.bank_account_id
    )

    clean_proof_url = validate_safe_proof_url(proof_url) if proof_url is not None else None
    clean_proof_name = proof_name.strip() if isinstance(proof_name, str) and proof_name.strip() else None
    clean_paid_by = paid_by.strip() if isinstance(paid_by, str) and paid_by.strip() else None

    payment = ExpensePayment(
        expense_id=expense.id,
        payment_type=resolved_type,
        amount=Decimal(str(round(pay_amt, 2))),
        dp_percent=Decimal(str(round(computed_pct, 2))) if computed_pct is not None else None,
        payment_date=payment_date or date.today(),
        pay_method=effective_pay_method,
        bank_account_id=target_bank_id,
        reference_no=reference_no.strip() if reference_no and reference_no.strip() else None,
        proof_url=clean_proof_url,
        proof_name=clean_proof_name,
        paid_by=clean_paid_by,
        notes=resolved_notes,
        actor=actor,
    )
    db.add(payment)

    old_status = expense.pay_status
    expense.paid_amount = Decimal(str(round(new_paid, 2)))
    if is_now_full:
        expense.pay_status = "Lunas"
        expense.paid_amount = expense.total_price
        if bank_account_id is not None:
            expense.bank_account_id = bank_account_id
        elif expense.bank_account_id is None and target_bank_id is not None:
            expense.bank_account_id = target_bank_id
        if pay_method:
            expense.pay_method = pay_method
    else:
        expense.pay_status = "DP / Sebagian"
        if expense.bank_account_id is None and target_bank_id is not None:
            expense.bank_account_id = target_bank_id
        if old_paid <= 0 and resolved_type == "dp":
            expense.dp_type = "percent" if dp_percent is not None else "amount"
            expense.dp_percent = Decimal(str(round(computed_pct, 2))) if computed_pct is not None else None
        elif old_paid <= 0 and resolved_type == "installment":
            expense.dp_type = "amount"
            expense.dp_percent = Decimal(str(round(computed_pct, 2))) if computed_pct is not None else None
        if due_date is not None and due_date.strip() and due_date.strip() != "-":
            parsed_d = parse_due_date(due_date.strip())
            expense.due_date = parsed_d.isoformat() if parsed_d else due_date.strip()

    expense.sheets_synced = False

    log_action = (
        "STATUS_CHANGE" if is_now_full else ("PAYMENT_DP" if resolved_type == "dp" else "PAYMENT_INSTALLMENT")
    )
    await record_expense_log(
        db,
        expense_id=expense.id,
        action=log_action,
        actor=actor,
        details={
            "item_name": expense.item_name,
            "payment_type": payment_type,
            "payment_amount": pay_amt,
            "paid_amount": new_paid,
            "remaining_amount": max(0.0, total_val - new_paid),
            "changes": {
                "pay_status": {"old": old_status, "new": expense.pay_status},
                "paid_amount": {"old": old_paid, "new": new_paid},
            },
        },
    )

    await db.flush()
    await db.refresh(expense)
    await db.refresh(payment)
    return expense, payment


async def record_invoice_payment(
    db: AsyncSession,
    expense_ids: list[int],
    *,
    amount: float | None = None,
    dp_percent: float | None = None,
    payment_type: str | None = None,
    payment_date: date | None = None,
    pay_method: str = "Transfer",
    bank_account_id: int | None = None,
    reference_no: str | None = None,
    proof_url: str | None = None,
    proof_name: str | None = None,
    paid_by: str | None = None,
    notes: str = "-",
    due_date: str | None = None,
    settle_full: bool = False,
    actor: str = "system",
) -> list[Expense]:
    """Catat pembayaran DP, termin/cicilan, atau pelunasan secara proporsional ke item belum lunas dalam 1 grup invoice."""
    from fastapi import HTTPException, status as http_status

    if not expense_ids:
        raise HTTPException(
            status_code=http_status.HTTP_400_BAD_REQUEST,
            detail="Daftar ID transaksi invoice tidak boleh kosong.",
        )

    res = await db.execute(
        select(Expense).where(Expense.id.in_(expense_ids)).order_by(Expense.id.asc())
    )
    items = list(res.scalars().all())
    if not items:
        raise HTTPException(
            status_code=http_status.HTTP_404_NOT_FOUND,
            detail="Data tagihan invoice tidak ditemukan.",
        )

    unpaid_entries: list[tuple[Expense, float, float]] = []
    total_group_val = 0.0
    total_remaining = 0.0
    for exp in items:
        t_val, _, rem_val, _ = get_expense_payment_breakdown(exp)
        total_group_val += t_val
        if not is_paid_status(exp.pay_status) and rem_val > 0:
            unpaid_entries.append((exp, t_val, rem_val))
            total_remaining += rem_val

    if not unpaid_entries or total_remaining <= 0:
        raise HTTPException(
            status_code=http_status.HTTP_400_BAD_REQUEST,
            detail="Seluruh item pada invoice ini sudah berstatus Lunas.",
        )

    if settle_full:
        target_pay_amt = round(total_remaining, 2)
    elif dp_percent is not None:
        target_pay_amt = round(total_group_val * (float(dp_percent) / 100.0), 2)
        if abs(target_pay_amt - total_remaining) <= 1.0 or target_pay_amt > total_remaining:
            target_pay_amt = round(total_remaining, 2)
    elif amount is not None:
        target_pay_amt = round(float(amount), 2)
    else:
        raise HTTPException(
            status_code=http_status.HTTP_400_BAD_REQUEST,
            detail="Nominal pembayaran atau persentase DP harus diisi.",
        )

    if target_pay_amt <= 0:
        raise HTTPException(
            status_code=http_status.HTTP_400_BAD_REQUEST,
            detail="Nominal pembayaran harus lebih dari Rp 0.",
        )

    if target_pay_amt > total_remaining + 1.0:
        raise HTTPException(
            status_code=http_status.HTTP_400_BAD_REQUEST,
            detail=f"Nominal pembayaran (Rp {target_pay_amt:,.0f}) melebihi sisa tagihan invoice (Rp {total_remaining:,.0f}).",
        )

    is_full_settlement = settle_full or abs(target_pay_amt - total_remaining) <= 1.0
    if is_full_settlement:
        target_pay_amt = round(total_remaining, 2)

    allocations: list[tuple[Expense, float, float]] = []
    if is_full_settlement:
        allocations = [(exp, rem_val, rem_val) for exp, _, rem_val in unpaid_entries]
    else:
        running = 0.0
        for idx, (exp, _, rem_val) in enumerate(unpaid_entries):
            if idx == len(unpaid_entries) - 1:
                share = round(max(0.0, min(rem_val, target_pay_amt - running)), 2)
            else:
                share = round(target_pay_amt * (rem_val / total_remaining), 2)
                share = min(rem_val, max(0.0, share))
            allocations.append((exp, share, rem_val))
            running = round(running + share, 2)

        diff = round(target_pay_amt - running, 2)
        if abs(diff) > 0.001:
            for idx in range(len(allocations) - 1, -1, -1):
                exp, share, rem_val = allocations[idx]
                adjusted = round(share + diff, 2)
                if 0 <= adjusted <= rem_val + 0.01:
                    allocations[idx] = (exp, min(rem_val, adjusted), rem_val)
                    diff = 0.0
                    break

    updated_expenses: list[Expense] = []
    for exp, alloc_amt, rem_val in allocations:
        if alloc_amt <= 0:
            continue
        item_full = is_full_settlement or abs(alloc_amt - rem_val) <= 0.01
        updated_exp, _ = await record_expense_payment(
            db,
            exp.id,
            amount=None if item_full else alloc_amt,
            payment_type=payment_type,
            payment_date=payment_date,
            pay_method=pay_method,
            bank_account_id=bank_account_id,
            reference_no=reference_no,
            proof_url=proof_url,
            proof_name=proof_name,
            paid_by=paid_by,
            notes=notes,
            due_date=due_date,
            settle_full=item_full,
            actor=actor,
        )
        updated_expenses.append(updated_exp)

    return updated_expenses


async def delete_expense_payment(
    db: AsyncSession,
    expense_id: int,
    payment_id: int,
    actor: str = "system",
) -> Expense:
    """Hapus satu record pembayaran DP/termin/pelunasan dan hitung ulang sisa tagihan."""
    from fastapi import HTTPException, status as http_status

    expense = await get_expense_by_id(db, expense_id)
    if not expense:
        raise HTTPException(
            status_code=http_status.HTTP_404_NOT_FOUND,
            detail="Data tagihan tidak ditemukan.",
        )

    payment = await db.get(ExpensePayment, payment_id)
    if not payment or payment.expense_id != expense_id:
        raise HTTPException(
            status_code=http_status.HTTP_404_NOT_FOUND,
            detail="Riwayat pembayaran tidak ditemukan.",
        )

    from app.services.accounting_lock_service import ensure_period_open
    await ensure_period_open(db, payment.payment_date)

    deleted_amount = float(payment.amount or 0)
    deleted_type = payment.payment_type
    old_status = expense.pay_status
    old_paid = float(expense.paid_amount or 0)

    await db.delete(payment)
    await db.flush()

    remaining_payments = await get_expense_payments(db, expense_id)
    new_paid = round(sum(float(p.amount or 0) for p in remaining_payments), 2)
    total_val = float(expense.total_price or 0)

    if new_paid <= 0:
        expense.paid_amount = Decimal("0")
        expense.pay_status = "Belum Lunas"
        expense.dp_type = None
        expense.dp_percent = None
    elif new_paid >= total_val - 0.01:
        expense.paid_amount = expense.total_price
        expense.pay_status = "Lunas"
    else:
        expense.paid_amount = Decimal(str(new_paid))
        expense.pay_status = "DP / Sebagian"
        if total_val > 0:
            expense.dp_percent = Decimal(str(round((new_paid / total_val) * 100.0, 2)))

    expense.sheets_synced = False
    await record_expense_log(
        db,
        expense_id=expense.id,
        action="PAYMENT_DELETE",
        actor=actor,
        details={
            "item_name": expense.item_name,
            "deleted_payment_type": deleted_type,
            "deleted_amount": deleted_amount,
            "changes": {
                "pay_status": {"old": old_status, "new": expense.pay_status},
                "paid_amount": {"old": old_paid, "new": new_paid},
            },
        },
    )

    await db.flush()
    await db.refresh(expense)
    return expense


async def get_expense_logs(
    db: AsyncSession,
    expense_id: int,
) -> list[ExpenseLog]:
    """Ambil seluruh riwayat log perubahan untuk suatu transaksi belanja."""
    result = await db.execute(
        select(ExpenseLog)
        .where(ExpenseLog.expense_id == expense_id)
        .order_by(ExpenseLog.created_at.desc(), ExpenseLog.id.desc())
    )
    return list(result.scalars().all())


async def get_recent_expense_logs(
    db: AsyncSession,
    limit: int = 50,
    *,
    entity_type: str | None = None,
    action: str | None = None,
    search: str | None = None,
) -> list[ExpenseLog]:
    """Ambil log aktivitas perubahan transaksi terkini secara global."""
    query = select(ExpenseLog)
    if entity_type and entity_type.strip().upper() != "ALL":
        query = query.where(ExpenseLog.entity_type == entity_type.strip().lower())
    if action and action.strip().upper() != "ALL":
        act_up = action.strip().upper()
        if act_up == "TRANSFER":
            query = query.where(ExpenseLog.action.ilike("TRANSFER_%"))
        elif act_up == "REIMBURSEMENT":
            query = query.where(
                or_(
                    ExpenseLog.details.ilike("%REIMBURSEMENT_%"),
                    ExpenseLog.details.ilike("%reimbursed_%"),
                )
            )
        else:
            query = query.where(ExpenseLog.action == act_up)
    if search and search.strip():
        term = f"%{search.strip()}%"
        query = query.where(
            or_(
                ExpenseLog.actor.ilike(term),
                ExpenseLog.action.ilike(term),
                ExpenseLog.entity_type.ilike(term),
                ExpenseLog.details.ilike(term),
            )
        )
    result = await db.execute(
        query.order_by(ExpenseLog.created_at.desc(), ExpenseLog.id.desc()).limit(limit)
    )
    return list(result.scalars().all())


async def get_expense_log_by_id(
    db: AsyncSession,
    log_id: int,
) -> ExpenseLog | None:
    """Ambil satu entri log aksi berdasarkan ID."""
    result = await db.execute(select(ExpenseLog).where(ExpenseLog.id == log_id))
    return result.scalar_one_or_none()


async def restore_deleted_expense(
    db: AsyncSession,
    log_id: int,
    actor: str = "dashboard:admin",
) -> Expense | None:
    """Pulihkan data pengeluaran yang pernah dihapus berdasarkan ID ExpenseLog."""
    log = await get_expense_log_by_id(db, log_id)
    if not log or log.action != "DELETE":
        return None

    details = {}
    if log.details:
        try:
            details = json.loads(log.details) if isinstance(log.details, str) else log.details
        except Exception:
            details = {}

    snap = details.get("deleted_expense") or details.get("deleted_record")
    if not snap or not isinstance(snap, dict):
        return None

    exp_date = date.today()
    if snap.get("expense_date"):
        try:
            exp_date = date.fromisoformat(str(snap["expense_date"])[:10])
        except Exception:
            pass

    from app.services.accounting_lock_service import ensure_period_open
    await ensure_period_open(db, exp_date)

    restored_bank_id = snap.get("bank_account_id")
    if restored_bank_id is not None:
        if not await db.get(BankAccount, int(restored_bank_id)):
            restored_bank_id = None

    restored_reimb_at = None
    restored_reimb_bank_id = None
    if snap.get("is_reimbursement") and snap.get("reimbursed_at"):
        try:
            restored_reimb_at = parse_transfer_datetime(snap["reimbursed_at"])
        except Exception:
            restored_reimb_at = None
        raw_r_bank = snap.get("reimbursed_bank_account_id")
        if raw_r_bank is not None and await db.get(BankAccount, int(raw_r_bank)):
            restored_reimb_bank_id = int(raw_r_bank)
        elif restored_bank_id is not None:
            restored_reimb_bank_id = int(restored_bank_id)

    expense = Expense(
        expense_date=exp_date,
        supplier=snap.get("supplier") or "-",
        item_name=snap.get("item_name") or "Item Dipulihkan",
        category=snap.get("category") or "Operasional",
        qty=Decimal(str(snap.get("qty") or 1)),
        unit=(snap.get("unit") or "Pcs").strip() or "Pcs",
        unit_price=Decimal(str(snap.get("unit_price") or 0)),
        shipping_fee=Decimal(str(snap.get("shipping_fee") or 0)),
        tax=Decimal(str(snap.get("tax") or 0)),
        other_fee=Decimal(str(snap.get("other_fee") or 0)),
        discount=Decimal(str(snap.get("discount") or 0)),
        total_price=Decimal(str(snap.get("total_price") or 0)),
        pay_method=snap.get("pay_method") or snap.get("payment_method") or "Tunai",
        pay_status=snap.get("pay_status") or "Lunas",
        paid_amount=Decimal(str(snap.get("total_price") or 0)) if is_paid_status(snap.get("pay_status") or "Lunas") else Decimal("0"),
        bank_account_id=int(restored_bank_id) if restored_bank_id is not None else None,
        is_reimbursement=bool(snap.get("is_reimbursement", False)),
        reimbursed_at=restored_reimb_at,
        reimbursed_bank_account_id=restored_reimb_bank_id,
        reimbursed_by=snap.get("reimbursed_by") if restored_reimb_at else None,
        reimbursed_method=snap.get("reimbursed_method") if restored_reimb_at else None,
        reimbursed_ref=snap.get("reimbursed_ref") if restored_reimb_at else None,
        reimbursed_to_account=snap.get("reimbursed_to_account") if restored_reimb_at else None,
        reimbursed_proof_url=snap.get("reimbursed_proof_url") if restored_reimb_at else None,
        reimbursed_proof_name=snap.get("reimbursed_proof_name") if restored_reimb_at else None,
        reimbursed_notes=snap.get("reimbursed_notes") if restored_reimb_at else None,
        reimbursed_admin_fee=(
            Decimal(str(round(max(0.0, float(snap.get("reimbursed_admin_fee") or 0)), 2)))
            if restored_reimb_at
            else Decimal("0")
        ),
        notes=snap.get("notes") or "-",
        invoice_number=snap.get("invoice_number") or "-",
        invoice_group_id=snap.get("invoice_group_id"),
        user_id=snap.get("user_id"),
        master_item_id=snap.get("master_item_id"),
        msg_link=snap.get("msg_link") or "Restored Data",
        sheets_synced=False,
    )
    db.add(expense)
    await db.flush()

    if expense.is_reimbursement and restored_reimb_at is not None:
        target_reimb_acc = await _resolve_account_for_expense_payment(
            db,
            restored_reimb_bank_id or expense.bank_account_id,
            expense.reimbursed_method or "Transfer",
            expense.bank_account_id,
        )
        if expense.reimbursed_bank_account_id is None and target_reimb_acc is not None:
            expense.reimbursed_bank_account_id = target_reimb_acc
        await _sync_reimbursement_payment(
            db,
            expense,
            transfer_dt=restored_reimb_at,
            bank_account_id=target_reimb_acc,
            pay_method=expense.reimbursed_method or "Transfer",
            reference_no=expense.reimbursed_ref,
            proof_url=expense.reimbursed_proof_url,
            proof_name=expense.reimbursed_proof_name,
            paid_by=expense.reimbursed_by,
            notes=expense.reimbursed_notes,
            actor=actor,
        )

    await record_expense_log(
        db,
        expense_id=expense.id,
        action="RESTORE",
        actor=actor,
        details={
            "restored_from_log_id": log_id,
            "original_deleted_expense_id": log.expense_id,
            "item_name": expense.item_name,
            "total_price": float(expense.total_price),
            "expense_date": str(expense.expense_date),
        },
    )
    try:
        from app.services.inventory_service import sync_expense_inventory_effect
        await sync_expense_inventory_effect(db, expense, actor=actor)
    except Exception:
        pass
    await db.flush()

    from app.services.alert_service import notify_high_value_expense_action
    await notify_high_value_expense_action(
        action="RESTORE",
        item_name=expense.item_name,
        total_price=float(expense.total_price),
        actor=actor,
        date_str=str(expense.expense_date),
        supplier=expense.supplier,
        changes_diff=f"Dipulihkan dari log aksi #{log_id}",
    )

    return expense


async def get_data_hygiene_stats(db: AsyncSession) -> dict:
    """
    Hitung statistik kesehatan & kerapian data pengeluaran:
    - total_expenses
    - unlinked_master_item_count: Belanja reguler yang belum memiliki master_item_id
    - unlinked_supplier_count: Belanja reguler dengan nama supplier tapi belum terhubung ke supplier_id
    - unnormalized_units_count: Satuan tidak baku
    - unnormalized_pay_methods_count: Metode bayar tidak baku
    - hygiene_score: Skor 0 - 100
    """
    from app.services.master_data_service import get_valid_units, get_active_names
    from app.config import settings

    total_res = await db.execute(select(func.count(Expense.id)))
    total_expenses = total_res.scalar() or 0

    if total_expenses == 0:
        return {
            "total_expenses": 0,
            "unlinked_master_item_count": 0,
            "unlinked_supplier_count": 0,
            "unnormalized_units_count": 0,
            "unnormalized_pay_methods_count": 0,
            "unnormalized_categories_count": 0,
            "hygiene_score": 100,
            "is_clean": True,
        }

    # Belanja reguler yang belum terhubung master_item_id (exclude Tukar Cash & Ongkir)
    unlinked_items_query = select(func.count(Expense.id)).where(
        Expense.master_item_id.is_(None),
        func.lower(Expense.category) != "tukar cash",
        func.lower(Expense.category) != "ongkir",
        ~func.lower(Expense.item_name).like("%tukar cash%"),
        ~func.lower(Expense.item_name).like("%tarik tunai%"),
        ~func.lower(Expense.item_name).like("ongkir%"),
    )
    unlinked_items_res = await db.execute(unlinked_items_query)
    unlinked_master_item_count = unlinked_items_res.scalar() or 0

    # Belanja dengan nama supplier valid tapi belum terhubung supplier_id
    unlinked_supp_query = select(func.count(Expense.id)).where(
        Expense.supplier_id.is_(None),
        Expense.supplier.is_not(None),
        func.trim(Expense.supplier) != "",
        func.trim(Expense.supplier) != "-",
        func.trim(Expense.supplier) != "None",
        func.lower(Expense.category) != "tukar cash",
    )
    unlinked_supp_res = await db.execute(unlinked_supp_query)
    unlinked_supplier_count = unlinked_supp_res.scalar() or 0

    valid_units = set(await get_valid_units(db))
    valid_pay_methods = set(await get_active_names(db, "metode_bayar"))
    if not valid_pay_methods:
        valid_pay_methods = set(settings.valid_payment_methods)

    all_exp_res = await db.execute(select(Expense.id, Expense.unit, Expense.pay_method, Expense.category))
    rows = all_exp_res.fetchall()

    unnormalized_units_count = 0
    unnormalized_pay_methods_count = 0
    unnormalized_categories_count = 0
    valid_cats = {c.lower(): c for c in settings.valid_categories}

    for _, unit, pm, cat in rows:
        if unit and unit not in valid_units:
            unnormalized_units_count += 1
        if pm and pm not in valid_pay_methods:
            unnormalized_pay_methods_count += 1
        if cat and (cat not in settings.valid_categories and cat.lower() in valid_cats):
            unnormalized_categories_count += 1

    total_issues = (
        unlinked_master_item_count
        + unlinked_supplier_count
        + unnormalized_units_count
        + unnormalized_pay_methods_count
        + unnormalized_categories_count
    )
    max_possible = max(total_expenses * 3, 1)
    score = max(0, min(100, round(100 - (total_issues / max_possible * 100))))

    return {
        "total_expenses": total_expenses,
        "unlinked_master_item_count": unlinked_master_item_count,
        "unlinked_supplier_count": unlinked_supplier_count,
        "unnormalized_units_count": unnormalized_units_count,
        "unnormalized_pay_methods_count": unnormalized_pay_methods_count,
        "unnormalized_categories_count": unnormalized_categories_count,
        "hygiene_score": score,
        "is_clean": total_issues == 0,
    }


async def run_bulk_data_clean(db: AsyncSession, actor: str = "system") -> dict:
    """
    Eksekusi satu kali untuk membersihkan dan menstandarisasi semua data belanja yang ada:
    1. Sinkronisasi master item (fuzzy matching ke master item & standarisasi nama)
    2. Sinkronisasi supplier (hubungkan ke master supplier toko)
    3. Standarisasi satuan ke master data
    4. Standarisasi metode pembayaran
    5. Standarisasi casing nama kategori
    """
    from app.services.master_item_service import sync_existing_expenses_to_master
    from app.services import supplier_service
    from app.services.master_data_service import normalize_unit_to_master, normalize_payment_method_name
    from app.config import settings

    # 1. Sync ke Master Item
    item_sync_res = await sync_existing_expenses_to_master(db)
    items_matched = item_sync_res.get("matched_count", 0)

    # 2. Sync ke Master Supplier
    supp_sync_res = await supplier_service.sync_existing_expenses(db)
    suppliers_synced = supp_sync_res.get("synced_count", 0)

    # 3. Normalisasi Satuan, Metode Bayar & Kategori pada seluruh record
    all_expenses_res = await db.execute(select(Expense).order_by(Expense.id.asc()))
    all_expenses = all_expenses_res.scalars().all()

    units_normalized = 0
    pay_methods_normalized = 0
    categories_normalized = 0
    valid_cats = {c.lower(): c for c in settings.valid_categories}

    for exp in all_expenses:
        changed = False

        # Satuan
        if exp.unit:
            norm_u = await normalize_unit_to_master(db, exp.unit)
            if norm_u and norm_u != exp.unit:
                exp.unit = norm_u
                changed = True
                units_normalized += 1

        # Metode Bayar
        if exp.pay_method:
            norm_pm = normalize_payment_method_name(exp.pay_method)
            if norm_pm and norm_pm != exp.pay_method:
                exp.pay_method = norm_pm
                changed = True
                pay_methods_normalized += 1

        # Casing Kategori
        if exp.category and exp.category in valid_cats and exp.category != valid_cats[exp.category.lower()]:
            exp.category = valid_cats[exp.category.lower()]
            changed = True
            categories_normalized += 1

        if changed:
            exp.sheets_synced = False

    await db.flush()

    total_changes = items_matched + suppliers_synced + units_normalized + pay_methods_normalized + categories_normalized

    await record_expense_log(
        db,
        expense_id=None,
        action="BULK_DATA_CLEAN",
        actor=actor,
        details={
            "items_matched": items_matched,
            "suppliers_synced": suppliers_synced,
            "units_normalized": units_normalized,
            "pay_methods_normalized": pay_methods_normalized,
            "categories_normalized": categories_normalized,
            "total_changes": total_changes,
        },
    )
    await db.commit()

    return {
        "ok": True,
        "message": f"Berhasil membersihkan data: {items_matched} item dicocokkan, {suppliers_synced} supplier ditautkan, {units_normalized} satuan & {pay_methods_normalized} metode bayar distandarisasi.",
        "items_matched": items_matched,
        "suppliers_synced": suppliers_synced,
        "units_normalized": units_normalized,
        "pay_methods_normalized": pay_methods_normalized,
        "categories_normalized": categories_normalized,
        "total_changes": total_changes,
    }


async def check_invoice_duplicate(
    db: AsyncSession,
    invoice_number: str,
    exclude_expense_id: int | None = None,
) -> dict:
    """
    Cek apakah nomor invoice sudah pernah dicatat di database.
    Mencegah pencatatan nota berulang dari supplier yang sama atau sesi belanja yang sama.
    """
    if not invoice_number or str(invoice_number).strip() in ("-", "", "None", "null"):
        return {
            "is_duplicate": False,
            "invoice_number": "",
            "existing_expense": None,
            "message": None,
        }

    inv_clean = str(invoice_number).strip()
    stmt = (
        select(Expense)
        .where(
            func.lower(Expense.invoice_number) == inv_clean.lower(),
            Expense.invoice_number != "-",
        )
    )
    if exclude_expense_id:
        stmt = stmt.where(Expense.id != exclude_expense_id)

    stmt = stmt.order_by(Expense.expense_date.desc(), Expense.id.desc()).limit(1)
    res = await db.execute(stmt)
    existing = res.scalar_one_or_none()

    if existing:
        from app.utils.formatters import fmt_rupiah, fmt_date_id
        sup_info = f" (Toko: {existing.supplier})" if existing.supplier and existing.supplier != "-" else ""
        date_info = fmt_date_id(existing.expense_date)
        nom_info = fmt_rupiah(float(existing.total_price or 0))
        msg = f"No. Invoice '{inv_clean}' sudah tercatat pada {date_info}{sup_info} — {existing.item_name} ({nom_info})."
        return {
            "is_duplicate": True,
            "invoice_number": inv_clean,
            "existing_expense": {
                "id": existing.id,
                "item_name": existing.item_name,
                "supplier": existing.supplier,
                "expense_date": str(existing.expense_date),
                "total_price": float(existing.total_price or 0),
            },
            "message": msg,
        }

    return {
        "is_duplicate": False,
        "invoice_number": inv_clean,
        "existing_expense": None,
        "message": None,
    }


async def sync_changed_expenses_delta(
    db: AsyncSession,
    limit: int = 250,
    actor: str = "scheduler:auto_sync",
) -> dict:
    """
    Sinkronisasi inkremental (delta) untuk transaksi yang baru dibuat atau diubah:
    1. Mengidentifikasi transaksi yang baru tercatat di ExpenseLog sejak checkpoint terakhir.
    2. Mengidentifikasi transaksi reguler yang masih unlinked (master_item_id IS NULL atau supplier_id IS NULL).
    3. Menyinkronkan dan menghubungkannya ke MasterItem & Master Supplier tanpa membebani server.
    4. Memperbarui checkpoint last_auto_sync_log_id di system_settings.
    """
    from app.models.system_setting import SystemSetting
    from app.services.master_item_service import (
        list_master_items,
        find_best_master_match,
        extract_derivative,
        sync_derivative_to_isi_paket,
    )
    from app.services.supplier_service import get_or_create_supplier_by_name
    from app.models.supplier import Supplier

    # 1. Ambil checkpoint log ID terakhir dari database
    setting_res = await db.execute(
        select(SystemSetting).where(SystemSetting.key == "last_auto_sync_log_id")
    )
    setting_row = setting_res.scalar_one_or_none()
    last_log_id = int(setting_row.value) if setting_row and setting_row.value and setting_row.value.isdigit() else 0

    # 2. Ambil ID transaksi yang berubah dari ExpenseLog sejak checkpoint
    log_query = (
        select(ExpenseLog.id, ExpenseLog.expense_id)
        .where(
            ExpenseLog.id > last_log_id,
            ExpenseLog.expense_id.is_not(None),
            ExpenseLog.action.in_(["CREATE", "UPDATE", "STATUS_CHANGE"]),
        )
        .order_by(ExpenseLog.id.asc())
        .limit(limit)
    )
    log_rows = (await db.execute(log_query)).fetchall()

    changed_expense_ids = {row[1] for row in log_rows if row[1]}
    max_log_id_seen = max([row[0] for row in log_rows], default=last_log_id)

    # 3. Sertakan juga transaksi reguler yang belum terhubung (unlinked)
    unlinked_query = (
        select(Expense.id)
        .where(
            or_(
                and_(
                    Expense.master_item_id.is_(None),
                    func.lower(func.coalesce(Expense.category, "")) != "tukar cash",
                    func.lower(func.coalesce(Expense.category, "")) != "ongkir",
                    ~func.lower(Expense.item_name).like("%tukar cash%"),
                    ~func.lower(Expense.item_name).like("ongkir%"),
                    ~func.lower(Expense.item_name).like("%tarik tunai%"),
                ),
                and_(
                    Expense.supplier_id.is_(None),
                    Expense.supplier.is_not(None),
                    func.trim(Expense.supplier) != "",
                    func.trim(Expense.supplier) != "-",
                    func.trim(Expense.supplier) != "None",
                    func.lower(func.coalesce(Expense.category, "")) != "tukar cash",
                ),
            )
        )
        .order_by(Expense.id.desc())
        .limit(100)
    )
    unlinked_ids = set((await db.execute(unlinked_query)).scalars().all())

    all_target_ids = list(changed_expense_ids | unlinked_ids)
    if not all_target_ids:
        # Jika ada log baru tapi tidak ada expense_id yang perlu diproses, tetap perbarui checkpoint
        if max_log_id_seen > last_log_id:
            if not setting_row:
                setting_row = SystemSetting(key="last_auto_sync_log_id", value=str(max_log_id_seen))
                db.add(setting_row)
            else:
                setting_row.value = str(max_log_id_seen)
            await db.commit()

        return {
            "ok": True,
            "synced_count": 0,
            "target_count": 0,
            "checkpoint_log_id": max_log_id_seen,
            "message": "Tidak ada data transaksi yang perlu disinkronkan.",
        }

    # 4. Muat Master Items & Suppliers untuk pencocokan cepat
    master_items = await list_master_items(db)
    master_by_id = {m.id: m for m in master_items}

    expenses_query = select(Expense).where(Expense.id.in_(all_target_ids))
    expenses = (await db.execute(expenses_query)).scalars().all()

    updated_count = 0
    supplier_cache: dict[str, Supplier] = {}

    for exp in expenses:
        changed = False
        cat_lower = (exp.category or "").strip().lower()
        item_lower = (exp.item_name or "").strip().lower()
        is_tukar = cat_lower == "tukar cash" or "tukar cash" in item_lower or "tarik tunai" in item_lower
        is_ongkir = cat_lower == "ongkir" or item_lower.startswith("ongkir")

        # A. Sync Supplier
        if is_tukar:
            if exp.supplier != "-":
                exp.supplier = "-"
                changed = True
            if exp.supplier_id is not None:
                exp.supplier_id = None
                changed = True
        else:
            raw_sup = (exp.supplier or "").strip()
            if raw_sup and raw_sup not in ("-", "None", "null"):
                sup_norm = raw_sup.lower()
                supplier_obj = supplier_cache.get(sup_norm)
                if not supplier_obj:
                    supplier_obj = await get_or_create_supplier_by_name(db, raw_sup, auto_create=True)
                    if supplier_obj:
                        supplier_cache[sup_norm] = supplier_obj

                if supplier_obj:
                    if exp.supplier_id != supplier_obj.id:
                        exp.supplier_id = supplier_obj.id
                        changed = True
                    if exp.supplier != supplier_obj.name:
                        exp.supplier = supplier_obj.name
                        changed = True

        # B. Sync Master Item
        if is_tukar or is_ongkir:
            if exp.master_item_id is not None:
                exp.master_item_id = None
                changed = True
        else:
            if exp.item_name and (exp.master_item_id is None or exp.master_item_id not in master_by_id):
                matched = find_best_master_match(exp.item_name, master_items)
                if matched:
                    exp.master_item_id = matched.id
                    changed = True
                    if matched.category and exp.category in (None, "", "Operasional"):
                        old_cat_lower = (exp.category or "").strip().lower()
                        exp.category = matched.category
                        changed = True
                        if old_cat_lower == "asset" or (exp.category or "").strip().lower() == "asset":
                            from app.services.asset_service import sync_expense_to_fixed_assets
                            await sync_expense_to_fixed_assets(db, exp, actor="system:auto_sync")
                    # Turunan isi
                    deriv = extract_derivative(exp.item_name) or extract_derivative(exp.notes or "")
                    if deriv:
                        updated_isi, isi_changed = sync_derivative_to_isi_paket(matched.isi_paket, deriv)
                        if isi_changed:
                            matched.isi_paket = updated_isi
                    # Default supplier
                    if (not matched.default_supplier or matched.default_supplier == "-") and exp.supplier and exp.supplier != "-":
                        matched.default_supplier = exp.supplier

        if changed:
            exp.sheets_synced = False
            updated_count += 1

    # 5. Simpan checkpoint & log audit
    if not setting_row:
        setting_row = SystemSetting(key="last_auto_sync_log_id", value=str(max_log_id_seen))
        db.add(setting_row)
    else:
        setting_row.value = str(max_log_id_seen)

    if updated_count > 0:
        await record_expense_log(
            db,
            expense_id=None,
            action="AUTO_SYNC",
            actor=actor,
            details={
                "synced_count": updated_count,
                "target_count": len(all_target_ids),
                "checkpoint_log_id": max_log_id_seen,
            },
        )

    await db.commit()

    return {
        "ok": True,
        "synced_count": updated_count,
        "target_count": len(all_target_ids),
        "checkpoint_log_id": max_log_id_seen,
        "message": f"Berhasil menyinkronkan {updated_count} transaksi dari {len(all_target_ids)} target perubahan.",
    }
