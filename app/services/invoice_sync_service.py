"""
app/services/invoice_sync_service.py — Layanan rekonsiliasi OCR invoice vs item Purchase Request (PO)
serta eksekusi pencatatan Expense tertaut saat Purchasing/Admin mengunggah invoice.
"""
from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
import logging
import re
import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.models.expense import Expense
from app.models.expense_payment import ExpensePayment
from app.models.invoice_proof import InvoiceProof
from app.models.purchase_request import PurchaseRequest, PurchaseRequestItem
from app.models.supplier import Supplier

logger = logging.getLogger(__name__)

_UNIT_SYNONYMS = {
    "kilogram": "kg",
    "kilo": "kg",
    "gram": "g",
    "gr": "g",
    "liter": "l",
    "ltr": "l",
    "lt": "l",
    "bungkus": "bks",
    "pcs": "pcs",
    "pc": "pcs",
    "piece": "pcs",
    "pieces": "pcs",
    "botol": "btl",
    "btl": "btl",
    "kaleng": "klg",
    "klg": "klg",
    "karton": "dus",
    "karung": "sak",
}


def _tokenize_name(text: str | None) -> set[str]:
    if not text:
        return set()
    cleaned = re.sub(r"[^a-z0-9\s]+", " ", text.lower()).strip()
    tokens: set[str] = set()
    for raw in cleaned.split():
        tok = _UNIT_SYNONYMS.get(raw, raw)
        if len(tok) >= 2:
            tokens.add(tok)
    return tokens


def _score_po_vs_invoice_item(po_item: PurchaseRequestItem, inv_item: dict) -> float:
    score = 0.0
    inv_master_id = inv_item.get("master_item_id")
    if po_item.master_item_id and inv_master_id and int(po_item.master_item_id) == int(inv_master_id):
        score += 100.0

    po_name = (po_item.item_name or "").strip().lower()
    inv_name = (inv_item.get("barang") or inv_item.get("item_name") or "").strip().lower()
    if not po_name or not inv_name:
        return score

    if po_name == inv_name:
        score += 20.0
    elif len(po_name) >= 4 and po_name in inv_name:
        score += 8.0
    elif len(inv_name) >= 4 and inv_name in po_name:
        score += 8.0

    po_tokens = _tokenize_name(po_name)
    inv_tokens = _tokenize_name(inv_name)
    if po_tokens and inv_tokens:
        overlap = len(po_tokens & inv_tokens)
        union = len(po_tokens | inv_tokens)
        if union > 0:
            score += (overlap / union) * 12.0
    return score


def _normalize_ocr_line(raw: dict) -> dict:
    qty = float(raw.get("qty") or 1.0)
    unit_price = float(raw.get("harga_satuan") if raw.get("harga_satuan") is not None else (raw.get("unit_price") or 0.0))
    shipping_fee = float(raw.get("ongkir") if raw.get("ongkir") is not None else (raw.get("shipping_fee") or 0.0))
    tax = float(raw.get("tax") if raw.get("tax") is not None else (raw.get("pajak") or 0.0))
    other_fee = float(raw.get("biaya_lainnya") if raw.get("biaya_lainnya") is not None else (raw.get("other_fee") or 0.0))
    discount = float(raw.get("diskon") if raw.get("diskon") is not None else (raw.get("discount") or 0.0))
    total_raw = raw.get("total_harga") if raw.get("total_harga") is not None else raw.get("total_price")
    total_price = float(total_raw) if total_raw is not None and float(total_raw) > 0 else max(
        0.0, (qty * unit_price) + shipping_fee + tax + other_fee - discount
    )
    if unit_price <= 0 and qty > 0 and total_price > 0:
        net_line = max(0.0, total_price - shipping_fee - tax - other_fee + discount)
        unit_price = round(net_line / qty, 2)

    return {
        "item_name": str(raw.get("barang") or raw.get("item_name") or "Barang").strip(),
        "qty": qty if qty > 0 else 1.0,
        "unit": str(raw.get("satuan") or raw.get("unit") or "Pcs").strip() or "Pcs",
        "category": str(raw.get("kategori") or raw.get("category") or "Bahan Kue").strip() or "Bahan Kue",
        "unit_price": unit_price,
        "shipping_fee": shipping_fee,
        "tax": tax,
        "other_fee": other_fee,
        "discount": discount,
        "total_price": total_price,
        "supplier_name": str(raw.get("toko_supplier") or raw.get("supplier") or "-").strip() or "-",
        "expense_date": str(raw.get("tanggal") or raw.get("expense_date") or date.today().isoformat())[:10],
        "pay_method": str(raw.get("metode_bayar") or raw.get("pay_method") or "Transfer").strip() or "Transfer",
        "pay_status": str(raw.get("status_pembayaran") or raw.get("pay_status") or "Lunas").strip() or "Lunas",
        "due_date": str(raw.get("jatuh_tempo") or raw.get("due_date") or "-").strip() or "-",
        "invoice_number": str(raw.get("no_invoice") or raw.get("invoice_number") or "-").strip() or "-",
        "notes": str(raw.get("keterangan") or raw.get("notes") or "-").strip() or "-",
        "master_item_id": raw.get("master_item_id"),
        "packaging_id": raw.get("packaging_id"),
        "retail_qty": raw.get("retail_qty"),
        "retail_unit": raw.get("retail_unit"),
        "base_qty": raw.get("base_qty"),
        "base_unit": raw.get("base_unit"),
        "base_unit_price": raw.get("base_unit_price"),
        "review_status": raw.get("review_status") or "CONFIRMED",
        "review_warning": raw.get("review_warning"),
        "matched_po_item_id": raw.get("matched_po_item_id"),
        "match_note": raw.get("match_note"),
    }


def _po_item_snapshot(po: PurchaseRequestItem) -> dict:
    req_num = po.request.request_number if getattr(po, "request", None) and po.request else f"REQ-{po.request_id}"
    return {
        "po_item_id": po.id,
        "request_id": po.request_id,
        "request_number": req_num,
        "item_name": po.item_name,
        "master_item_id": po.master_item_id,
        "qty": float(po.qty or 1),
        "unit": po.unit or "Pcs",
        "category": po.category or "Bahan Kue",
        "estimated_price": float(po.estimated_price) if po.estimated_price is not None else None,
        "supplier_id": po.supplier_id,
        "supplier_name": po.supplier_name or "-",
        "order_status": po.order_status or "PENDING",
        "invoice_status": getattr(po, "invoice_status", "PENDING") or "PENDING",
        "receiving_status": po.receiving_status or "PENDING",
        "qty_received": float(po.qty_received) if po.qty_received is not None else None,
        "notes": po.notes or "-",
    }


def reconcile_invoice_against_po_items(
    po_items: list[PurchaseRequestItem],
    extracted_items: list[dict],
    *,
    is_pdf_manual: bool = False,
) -> dict:
    """
    Sandingkan item hasil OCR invoice dengan item PO terpilih.
    Jika `is_pdf_manual=True`, pre-fill dari daftar PO agar Purchasing dapat melengkapi
    harga dan status bayar sambil melihat pratinjau PDF tanpa OCR.
    """
    if is_pdf_manual:
        matched_rows = []
        est_total = 0.0
        first_sup = "-"
        for po in po_items:
            snap = _po_item_snapshot(po)
            est_p = float(po.estimated_price or 0)
            q = float(po.qty or 1)
            est_total += est_p * q
            if first_sup == "-" and po.supplier_name and po.supplier_name != "-":
                first_sup = po.supplier_name
            matched_rows.append({
                "po_item": snap,
                "sync_status": "MANUAL_PDF",
                "match_note": "Lampiran PDF tersimpan. Lengkapi nominal sesuai dokumen.",
                "qty_diff": 0.0,
                "price_diff_pct": None,
                "warehouse_qty_diff": (float(po.qty_received) - q) if po.qty_received is not None else None,
                "invoice_line": {
                    "item_name": po.item_name,
                    "qty": q,
                    "unit": po.unit or "Pcs",
                    "category": po.category or "Bahan Kue",
                    "unit_price": est_p,
                    "shipping_fee": 0.0,
                    "tax": 0.0,
                    "other_fee": 0.0,
                    "discount": 0.0,
                    "total_price": round(est_p * q, 2),
                    "notes": "-",
                    "master_item_id": po.master_item_id,
                    "packaging_id": None,
                    "retail_qty": None,
                    "retail_unit": None,
                    "base_qty": None,
                    "base_unit": None,
                    "base_unit_price": None,
                    "review_status": "CONFIRMED",
                    "review_warning": None,
                },
            })
        return {
            "ocr_skipped": True,
            "invoice_meta": {
                "expense_date": date.today().isoformat(),
                "invoice_number": "-",
                "supplier_name": first_sup,
                "pay_method": "Transfer",
                "pay_status": "Lunas",
                "due_date": "-",
                "shipping_fee": 0.0,
                "tax": 0.0,
                "other_fee": 0.0,
                "discount": 0.0,
                "grand_total": round(est_total, 2),
                "po_estimated_total": round(est_total, 2),
            },
            "matched_items": matched_rows,
            "missing_po_items": [],
            "extra_invoice_items": [],
        }

    norm_lines = [_normalize_ocr_line(it) for it in (extracted_items or [])]
    po_by_id = {po.id: po for po in po_items}
    paired_po_ids: set[int] = set()
    paired_line_indices: set[int] = set()
    pairs: list[tuple[PurchaseRequestItem, dict, str | None]] = []

    # 1. Hormati matched_po_item_id dari AI jika valid dan belum dipakai
    for idx, line in enumerate(norm_lines):
        raw_po_id = line.get("matched_po_item_id")
        if raw_po_id is None:
            continue
        try:
            pid = int(raw_po_id)
        except (TypeError, ValueError):
            continue
        if pid in po_by_id and pid not in paired_po_ids:
            paired_po_ids.add(pid)
            paired_line_indices.add(idx)
            pairs.append((po_by_id[pid], line, line.get("match_note")))

    # 2. Fallback deterministik (MasterItem ID + token overlap) untuk sisa item
    candidate_scores: list[tuple[float, int, int]] = []
    for po in po_items:
        if po.id in paired_po_ids:
            continue
        for idx, line in enumerate(norm_lines):
            if idx in paired_line_indices:
                continue
            sc = _score_po_vs_invoice_item(po, line)
            if sc >= 4.0:
                candidate_scores.append((sc, po.id, idx))

    candidate_scores.sort(key=lambda x: x[0], reverse=True)
    for sc, pid, idx in candidate_scores:
        if pid in paired_po_ids or idx in paired_line_indices:
            continue
        paired_po_ids.add(pid)
        paired_line_indices.add(idx)
        note = norm_lines[idx].get("match_note") or (
            "Cocok via Master Item" if sc >= 100.0 else "Cocok via kemiripan nama barang"
        )
        pairs.append((po_by_id[pid], norm_lines[idx], note))

    # Pertahankan urutan asli po_items agar rapi di UI
    pair_map = {po.id: (line, note) for po, line, note in pairs}
    matched_rows: list[dict] = []
    missing_po_items: list[dict] = []

    po_est_total = 0.0
    for po in po_items:
        snap = _po_item_snapshot(po)
        po_qty = float(po.qty or 1)
        po_est = float(po.estimated_price or 0)
        po_est_total += po_est * po_qty

        if po.id not in pair_map:
            missing_po_items.append(snap)
            continue

        line, note = pair_map[po.id]
        inv_qty = float(line["qty"] or 1)
        inv_unit_price = float(line["unit_price"] or 0)
        qty_diff = round(inv_qty - po_qty, 4)

        price_diff_pct: float | None = None
        if po_est > 0 and inv_unit_price > 0:
            price_diff_pct = round(((inv_unit_price - po_est) / po_est) * 100.0, 1)

        if abs(qty_diff) > 0.001:
            sync_status = "QTY_DIFF"
        elif price_diff_pct is not None and abs(price_diff_pct) > 5.0:
            sync_status = "PRICE_DIFF"
        else:
            sync_status = "EXACT"

        wh_diff = None
        if po.qty_received is not None:
            wh_diff = round(float(po.qty_received) - inv_qty, 4)

        matched_rows.append({
            "po_item": snap,
            "sync_status": sync_status,
            "match_note": note,
            "qty_diff": qty_diff,
            "price_diff_pct": price_diff_pct,
            "warehouse_qty_diff": wh_diff,
            "invoice_line": line,
        })

    extra_invoice_items = [
        line for idx, line in enumerate(norm_lines) if idx not in paired_line_indices
    ]

    # Ringkasan metadata invoice dari baris OCR
    def _first_valid(key: str, default: str) -> str:
        for ln in norm_lines:
            v = str(ln.get(key) or "").strip()
            if v and v not in ("-", "None", "null"):
                return v
        return default

    inv_shipping = sum(float(ln.get("shipping_fee") or 0) for ln in norm_lines)
    inv_tax = sum(float(ln.get("tax") or 0) for ln in norm_lines)
    inv_other = sum(float(ln.get("other_fee") or 0) for ln in norm_lines)
    inv_discount = sum(float(ln.get("discount") or 0) for ln in norm_lines)
    inv_grand = sum(float(ln.get("total_price") or 0) for ln in norm_lines)

    default_sup = _first_valid("supplier_name", "-")
    if default_sup == "-":
        for po in po_items:
            if po.supplier_name and po.supplier_name != "-":
                default_sup = po.supplier_name
                break

    return {
        "ocr_skipped": False,
        "invoice_meta": {
            "expense_date": _first_valid("expense_date", date.today().isoformat()),
            "invoice_number": _first_valid("invoice_number", "-"),
            "supplier_name": default_sup,
            "pay_method": _first_valid("pay_method", "Transfer"),
            "pay_status": _first_valid("pay_status", "Lunas"),
            "due_date": _first_valid("due_date", "-"),
            "shipping_fee": round(inv_shipping, 2),
            "tax": round(inv_tax, 2),
            "other_fee": round(inv_other, 2),
            "discount": round(inv_discount, 2),
            "grand_total": round(inv_grand, 2),
            "po_estimated_total": round(po_est_total, 2),
        },
        "matched_items": matched_rows,
        "missing_po_items": missing_po_items,
        "extra_invoice_items": extra_invoice_items,
    }


async def confirm_order_with_invoice(
    db: AsyncSession,
    *,
    invoice_proof_id: int,
    expense_date: date,
    invoice_number: str,
    supplier_id: int | None,
    supplier_name: str,
    pay_method: str,
    pay_status: str,
    due_date: str,
    paid_amount: float,
    dp_type: str | None,
    dp_percent: float | None,
    bank_account_id: int | None,
    notes: str,
    matched_items: list[dict],
    extra_items: list[dict],
    actor: str = "Purchasing",
) -> dict:
    """
    Simpan invoice pembelian dari Purchasing sebagai Expense resmi yang tertaut langsung
    ke PurchaseRequestItem, sekaligus menandai item tersebut ORDERED & INVOICED.
    """
    from app.services.accounting_lock_service import ensure_period_open
    from app.services.expense_service import (
        _resolve_account_for_expense_payment,
        is_dp_status,
        is_paid_status,
        parse_due_date,
        record_expense_log,
    )
    from app.services.master_data_service import normalize_payment_method_name
    from app.services.master_item_service import match_and_normalize_extracted_items
    from app.services.purchase_request_service import (
        _persist_tg_tracking,
        get_purchase_request_by_id,
        sync_purchase_request_lifecycle_status,
    )
    from app.services.supplier_service import get_or_create_supplier_by_name

    proof = await db.get(InvoiceProof, invoice_proof_id)
    if not proof:
        raise ValueError("Lampiran invoice wajib diunggah sebelum menyimpan pesanan.")

    await ensure_period_open(db, expense_date)

    included_matched = [m for m in (matched_items or []) if m.get("include", True)]
    active_extras = [e for e in (extra_items or []) if e.get("action") in ("add_to_po", "expense_only")]
    if not included_matched and not active_extras:
        raise ValueError("Pilih minimal 1 item dari invoice untuk disimpan dan ditandai dipesan.")

    # Muat item PO target
    po_ids = [int(m["po_item_id"]) for m in included_matched]
    po_map: dict[int, PurchaseRequestItem] = {}
    if po_ids:
        res = await db.execute(
            select(PurchaseRequestItem)
            .options(
                selectinload(PurchaseRequestItem.request),
                selectinload(PurchaseRequestItem.supplier),
            )
            .where(PurchaseRequestItem.id.in_(po_ids))
        )
        for it in res.scalars().all():
            po_map[it.id] = it

        for pid in po_ids:
            po_obj = po_map.get(pid)
            if not po_obj:
                raise ValueError(f"Item request belanja #{pid} tidak ditemukan.")
            if po_obj.order_status == "CANCELLED":
                raise ValueError(f"Item '{po_obj.item_name}' sudah dibatalkan.")
            if getattr(po_obj, "invoice_status", "PENDING") == "INVOICED" and po_obj.expense_id:
                raise ValueError(f"Item '{po_obj.item_name}' sudah tertaut dengan invoice sebelumnya.")

    # Resolusi supplier
    clean_sup_name = (supplier_name or "-").strip() or "-"
    resolved_sup_id = supplier_id
    if resolved_sup_id:
        sup_obj = await db.get(Supplier, resolved_sup_id)
        if sup_obj:
            clean_sup_name = sup_obj.name
    elif clean_sup_name not in ("-", "None", ""):
        sup_obj = await get_or_create_supplier_by_name(db, clean_sup_name, auto_create=True)
        if sup_obj:
            resolved_sup_id = sup_obj.id
            clean_sup_name = sup_obj.name
    elif po_map:
        first_po = next(iter(po_map.values()))
        if first_po.supplier_id:
            resolved_sup_id = first_po.supplier_id
        if first_po.supplier_name and first_po.supplier_name != "-":
            clean_sup_name = first_po.supplier_name

    norm_pm = normalize_payment_method_name(pay_method or "Transfer")
    clean_inv_no = (invoice_number or "-").strip() or "-"
    proof_url = f"/api/v1/requests/purchasing/invoice-proofs/{proof.id}"
    proof_name = proof.filename

    # Hitung total baris seluruh item yang akan disimpan
    line_specs: list[dict[str, Any]] = []
    for m in included_matched:
        po_obj = po_map[int(m["po_item_id"])]
        qty_d = Decimal(str(m.get("qty") or po_obj.qty or 1))
        unit_p = Decimal(str(m.get("unit_price") or 0))
        ship_d = Decimal(str(m.get("shipping_fee") or 0))
        tax_d = Decimal(str(m.get("tax") or 0))
        other_d = Decimal(str(m.get("other_fee") or 0))
        disc_d = Decimal(str(m.get("discount") or 0))
        tot_raw = Decimal(str(m.get("total_price") or 0))
        tot_d = tot_raw if tot_raw > 0 else (qty_d * unit_p) + ship_d + tax_d + other_d - disc_d
        if tot_d <= 0:
            raise ValueError(f"Nominal item '{m.get('item_name') or po_obj.item_name}' harus lebih dari Rp 0.")
        if unit_p <= 0 and qty_d > 0:
            net_base = max(Decimal("0"), tot_d - ship_d - tax_d - other_d + disc_d)
            unit_p = (net_base / qty_d).quantize(Decimal("0.01"))
        line_specs.append({
            "kind": "po",
            "po_item": po_obj,
            "request_id": po_obj.request_id,
            "item_name": (m.get("item_name") or po_obj.item_name).strip(),
            "qty": qty_d,
            "unit": (m.get("unit") or po_obj.unit or "Pcs").strip() or "Pcs",
            "category": (m.get("category") or po_obj.category or "Bahan Kue").strip() or "Bahan Kue",
            "unit_price": unit_p,
            "shipping_fee": ship_d,
            "tax": tax_d,
            "other_fee": other_d,
            "discount": disc_d,
            "total_price": tot_d,
            "master_item_id": m.get("master_item_id") or po_obj.master_item_id,
            "packaging_id": m.get("packaging_id"),
            "retail_qty": m.get("retail_qty"),
            "retail_unit": m.get("retail_unit"),
            "base_qty": m.get("base_qty"),
            "base_unit": m.get("base_unit"),
            "base_unit_price": m.get("base_unit_price"),
            "notes": (m.get("notes") or "-").strip() or "-",
        })

    default_req_id = next(iter(po_map.values())).request_id if po_map else None
    for ex in active_extras:
        qty_d = Decimal(str(ex.get("qty") or 1))
        unit_p = Decimal(str(ex.get("unit_price") or 0))
        ship_d = Decimal(str(ex.get("shipping_fee") or 0))
        tax_d = Decimal(str(ex.get("tax") or 0))
        other_d = Decimal(str(ex.get("other_fee") or 0))
        disc_d = Decimal(str(ex.get("discount") or 0))
        tot_raw = Decimal(str(ex.get("total_price") or 0))
        tot_d = tot_raw if tot_raw > 0 else (qty_d * unit_p) + ship_d + tax_d + other_d - disc_d
        if tot_d <= 0:
            raise ValueError(f"Nominal item tambahan '{ex.get('item_name') or 'Item'}' harus lebih dari Rp 0.")
        if unit_p <= 0 and qty_d > 0:
            net_base = max(Decimal("0"), tot_d - ship_d - tax_d - other_d + disc_d)
            unit_p = (net_base / qty_d).quantize(Decimal("0.01"))
        line_specs.append({
            "kind": ex["action"],
            "po_item": None,
            "request_id": ex.get("request_id") or default_req_id,
            "item_name": (ex.get("item_name") or "Item Tambahan").strip(),
            "qty": qty_d,
            "unit": (ex.get("unit") or "Pcs").strip() or "Pcs",
            "category": (ex.get("category") or "Bahan Kue").strip() or "Bahan Kue",
            "unit_price": unit_p,
            "shipping_fee": ship_d,
            "tax": tax_d,
            "other_fee": other_d,
            "discount": disc_d,
            "total_price": tot_d,
            "master_item_id": ex.get("master_item_id"),
            "packaging_id": ex.get("packaging_id"),
            "retail_qty": ex.get("retail_qty"),
            "retail_unit": ex.get("retail_unit"),
            "base_qty": ex.get("base_qty"),
            "base_unit": ex.get("base_unit"),
            "base_unit_price": ex.get("base_unit_price"),
            "notes": (ex.get("notes") or "-").strip() or "-",
        })

    grand_total = sum((sp["total_price"] for sp in line_specs), Decimal("0"))
    raw_ps = (pay_status or "Lunas").strip()
    parsed_due = parse_due_date(due_date)
    norm_due = parsed_due.isoformat() if parsed_due else ((due_date or "-").strip() or "-")

    dp_pct_val: Decimal | None = None
    dp_type_val = dp_type
    total_paid_input = Decimal(str(paid_amount or 0))
    if is_dp_status(raw_ps):
        if dp_type_val == "percent" and dp_percent is not None:
            dp_pct_val = Decimal(str(dp_percent))
            if dp_pct_val <= 0 or dp_pct_val >= 100:
                raise ValueError("Persentase DP harus berada di antara 1% dan 99%.")
            total_paid_input = (grand_total * dp_pct_val / Decimal("100")).quantize(Decimal("0.01"))
        else:
            dp_type_val = "amount"
            if total_paid_input <= 0:
                raise ValueError("Nominal DP awal harus lebih dari Rp 0.")
            if total_paid_input >= grand_total:
                raise ValueError("Nominal DP tidak boleh sama atau melebihi total invoice. Pilih status Lunas.")
            dp_pct_val = (total_paid_input / grand_total * Decimal("100")).quantize(Decimal("0.01"))
        if norm_due in ("", "-"):
            raise ValueError("Tanggal jatuh tempo wajib diisi untuk pembayaran DP / Sebagian.")
        resolved_ps = "DP / Sebagian"
    elif is_paid_status(raw_ps):
        resolved_ps = "Lunas"
        dp_type_val = None
        dp_pct_val = None
    else:
        resolved_ps = "Belum Lunas"
        dp_type_val = None
        dp_pct_val = None
        if norm_due in ("", "-") and norm_pm.upper() != "COD":
            raise ValueError("Tanggal jatuh tempo wajib diisi untuk transaksi Tempo / Belum Lunas.")

    # Normalisasi master item untuk setiap baris jika belum punya master_item_id
    norm_inputs = [
        {
            "item_name": sp["item_name"],
            "category": sp["category"],
            "supplier": clean_sup_name,
            "notes": sp["notes"],
            "qty": float(sp["qty"]),
            "unit": sp["unit"],
            "unit_price": float(sp["unit_price"]),
            "total_price": float(sp["total_price"]),
            "master_item_id": sp["master_item_id"],
            "packaging_id": sp["packaging_id"],
            "retail_qty": sp["retail_qty"],
            "retail_unit": sp["retail_unit"],
            "base_qty": sp["base_qty"],
            "base_unit": sp["base_unit"],
            "base_unit_price": sp["base_unit_price"],
            "pay_method": norm_pm,
            "pay_status": resolved_ps,
        }
        for sp in line_specs
    ]
    await match_and_normalize_extracted_items(
        db, norm_inputs, preserve_explicit_pay_status=True, allow_draft_warning=False
    )

    group_id = f"poinv-{proof.id}-{uuid.uuid4().hex[:8]}" if len(line_specs) >= 2 else None
    now = datetime.utcnow()
    saved_expenses: list[Expense] = []
    updated_items: list[PurchaseRequestItem] = []
    affected_request_ids: set[int] = set()

    # Alokasi DP proporsional bila multi-item
    allocated_dp = Decimal("0")
    for idx, sp in enumerate(line_specs):
        norm = norm_inputs[idx]
        tot_d: Decimal = sp["total_price"]
        if resolved_ps == "Lunas":
            line_paid = tot_d
        elif resolved_ps == "DP / Sebagian":
            if idx == len(line_specs) - 1:
                line_paid = max(Decimal("0"), total_paid_input - allocated_dp)
            else:
                line_paid = (tot_d * total_paid_input / grand_total).quantize(Decimal("0.01"))
                allocated_dp += line_paid
        else:
            line_paid = Decimal("0")

        req_obj = sp["po_item"].request if sp["po_item"] else None
        req_num = req_obj.request_number if req_obj and req_obj.request_number else (
            f"REQ-{sp['request_id']}" if sp["request_id"] else None
        )
        note_parts = []
        if notes and notes.strip() not in ("", "-"):
            note_parts.append(notes.strip())
        if sp["notes"] and sp["notes"] != "-":
            note_parts.append(sp["notes"])
        if req_num:
            note_parts.append(f"PO {req_num}")
        final_notes = " | ".join(dict.fromkeys(note_parts)) or "-"

        po_item = sp["po_item"]
        # Jika item tambahan masuk ke PO, buat PurchaseRequestItem baru dulu
        if sp["kind"] == "add_to_po" and sp["request_id"]:
            po_item = PurchaseRequestItem(
                request_id=int(sp["request_id"]),
                item_name=norm.get("item_name") or sp["item_name"],
                master_item_id=norm.get("master_item_id") or sp["master_item_id"],
                qty=sp["qty"],
                unit=norm.get("unit") or sp["unit"],
                category=norm.get("category") or sp["category"],
                notes=f"[Susulan dari Invoice] {sp['notes'] if sp['notes'] != '-' else ''}".strip(),
                supplier_id=resolved_sup_id,
                supplier_name=clean_sup_name,
                estimated_price=sp["unit_price"],
                order_status="ORDERED",
                ordered_at=now,
                receiving_status="PENDING",
                invoice_status="INVOICED",
                invoiced_qty=sp["qty"],
                actual_unit_price=sp["unit_price"],
                invoice_proof_url=proof_url,
                invoice_proof_name=proof_name,
            )
            db.add(po_item)
            await db.flush()

        exp = Expense(
            expense_date=expense_date,
            supplier=clean_sup_name,
            supplier_id=resolved_sup_id,
            item_name=norm.get("item_name") or sp["item_name"],
            qty=sp["qty"],
            unit=norm.get("unit") or sp["unit"],
            category=norm.get("category") or sp["category"],
            unit_price=sp["unit_price"],
            shipping_fee=sp["shipping_fee"],
            tax=sp["tax"],
            other_fee=sp["other_fee"],
            discount=sp["discount"],
            total_price=tot_d,
            pay_method=norm_pm,
            pay_status=resolved_ps,
            due_date=norm_due,
            paid_amount=line_paid,
            dp_type=dp_type_val,
            dp_percent=dp_pct_val,
            notes=final_notes,
            is_reimbursement=False,
            invoice_number=clean_inv_no,
            invoice_group_id=group_id,
            invoice_proof_url=proof_url,
            invoice_proof_name=proof_name,
            purchase_request_id=po_item.request_id if po_item else sp["request_id"],
            purchase_request_item_id=po_item.id if po_item else None,
            msg_link="Purchasing Invoice (Web)",
            master_item_id=norm.get("master_item_id") or sp["master_item_id"],
            packaging_id=norm.get("packaging_id") if norm.get("packaging_id") is not None else sp["packaging_id"],
            retail_qty=Decimal(str(norm["retail_qty"])) if norm.get("retail_qty") is not None else None,
            retail_unit=norm.get("retail_unit"),
            base_qty=Decimal(str(norm["base_qty"])) if norm.get("base_qty") is not None else None,
            base_unit=norm.get("base_unit"),
            base_unit_price=Decimal(str(norm["base_unit_price"])) if norm.get("base_unit_price") is not None else None,
            review_status="CONFIRMED",
            bank_account_id=bank_account_id,
            sheets_synced=False,
        )
        db.add(exp)
        await db.flush()
        saved_expenses.append(exp)

        if is_dp_status(resolved_ps) and line_paid > 0:
            target_acc = await _resolve_account_for_expense_payment(db, bank_account_id, norm_pm, exp.bank_account_id)
            if exp.bank_account_id is None and target_acc is not None:
                exp.bank_account_id = target_acc
            db.add(
                ExpensePayment(
                    expense_id=exp.id,
                    payment_type="dp",
                    amount=line_paid,
                    dp_percent=dp_pct_val,
                    payment_date=expense_date,
                    pay_method=norm_pm,
                    bank_account_id=target_acc,
                    reference_no=clean_inv_no if clean_inv_no != "-" else None,
                    proof_url=proof_url,
                    proof_name=proof_name,
                    notes="Pembayaran DP awal (Invoice Purchasing)",
                    actor=actor,
                )
            )
        elif is_paid_status(resolved_ps) and norm_pm.upper() == "COD":
            target_acc = await _resolve_account_for_expense_payment(db, bank_account_id, norm_pm, exp.bank_account_id)
            if exp.bank_account_id is None and target_acc is not None:
                exp.bank_account_id = target_acc
            db.add(
                ExpensePayment(
                    expense_id=exp.id,
                    payment_type="settlement",
                    amount=exp.total_price,
                    payment_date=expense_date,
                    pay_method=norm_pm,
                    bank_account_id=target_acc,
                    reference_no=clean_inv_no if clean_inv_no != "-" else None,
                    proof_url=proof_url,
                    proof_name=proof_name,
                    notes="Pelunasan COD (Invoice Purchasing)",
                    actor=actor,
                )
            )

        await record_expense_log(
            db,
            expense_id=exp.id,
            action="CREATE",
            actor=actor,
            details={
                "item_name": exp.item_name,
                "total_price": float(exp.total_price),
                "supplier": exp.supplier,
                "invoice_number": exp.invoice_number,
                "purchase_request_id": exp.purchase_request_id,
                "purchase_request_item_id": exp.purchase_request_item_id,
                "pay_status": exp.pay_status,
            },
        )

        if po_item is not None:
            if po_item.order_status != "ORDERED":
                po_item.order_status = "ORDERED"
                po_item.ordered_at = now
            elif po_item.ordered_at is None:
                po_item.ordered_at = now
            if resolved_sup_id and not po_item.supplier_id:
                po_item.supplier_id = resolved_sup_id
                po_item.supplier_name = clean_sup_name
            po_item.invoice_status = "INVOICED"
            po_item.expense_id = exp.id
            po_item.invoiced_qty = sp["qty"]
            po_item.actual_unit_price = sp["unit_price"]
            po_item.invoice_proof_url = proof_url
            po_item.invoice_proof_name = proof_name
            updated_items.append(po_item)
            affected_request_ids.add(po_item.request_id)

    await db.flush()

    reloaded_reqs: list[PurchaseRequest] = []
    for req_id in sorted(affected_request_ids):
        await sync_purchase_request_lifecycle_status(
            db, req_id, fallback_expense_id=saved_expenses[0].id if saved_expenses else None
        )
        fresh = await get_purchase_request_by_id(db, req_id)
        if fresh:
            reloaded_reqs.append(fresh)

    try:
        from app.services.inventory_service import sync_expense_inventory_effect
        for exp in saved_expenses:
            await sync_expense_inventory_effect(db, exp, actor=actor)
    except Exception as inv_err:
        logger.warning("Gagal menyinkronkan invoice purchasing ke ledger stok: %s", inv_err)

    await db.commit()

    # Sinkronkan notifikasi Telegram Topic
    try:
        from app.services.purchase_request_alert_service import notify_purchasing_ordered
        await notify_purchasing_ordered(
            updated_items,
            supplier_name=clean_sup_name if clean_sup_name != "-" else None,
            actor=actor,
            reqs=reloaded_reqs,
            db=db,
        )
        for req_obj in reloaded_reqs:
            await _persist_tg_tracking(db, req_obj)
    except Exception as alert_err:
        logger.warning("Gagal menyinkronkan notifikasi invoice purchasing ke Telegram: %s", alert_err)

    return {
        "ok": True,
        "updated_items_count": len(updated_items),
        "created_expenses_count": len(saved_expenses),
        "created_expense_ids": [e.id for e in saved_expenses],
        "affected_request_ids": sorted(affected_request_ids),
        "invoice_proof_url": proof_url,
        "invoice_proof_name": proof_name,
    }
