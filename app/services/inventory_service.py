"""
app/services/inventory_service.py : Layanan ledger stok bahan baku, konversi satuan,
penerimaan hybrid, backflush BOM produksi, opname per item, FEFO lot, reorder, dan akuntansi.
"""
from __future__ import annotations

import csv
import io
import json
import logging
import math
import re
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from typing import Any

import openpyxl
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

from fastapi import HTTPException
from sqlalchemy import and_, case, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.config import settings
from app.models.accounting_period_lock import AccountingPeriodLock
from app.models.expense import Expense
from app.models.inventory import (
    InventoryLot,
    InventoryMovement,
    MaterialOpnameLine,
    MaterialOpnameSession,
)
from app.models.inventory_opname import InventoryOpname
from app.models.master_item import MasterItem, MasterItemPackaging
from app.models.menu_product import MenuIngredient, MenuProduct
from app.models.production import BaseCakeStockLedger, ProductionEntry
from app.models.purchase_request import PurchaseRequest, PurchaseRequestItem
from app.models.system_setting import SystemSetting
from app.services.accounting_lock_service import ensure_period_open
from app.services.expense_service import record_expense_log
from app.services.menu_product_service import (
    _canon_unit,
    _convert_unit_factor,
    _parse_isi_paket_segments,
)

logger = logging.getLogger(__name__)

NON_STOCKED_EXPENSE_CATEGORIES = {"tukar cash", "ongkir", "asset", "maintenance"}
OPEN_PR_STATUSES = ("DRAFT", "PENDING", "APPROVED", "PARTIAL_ORDERED", "ORDERED")
DEFAULT_EXPIRY_ALERT_DAYS = 7
OPNAME_TEMPLATES_SETTING_KEY = "inventory_opname_division_templates"

DEFAULT_OPNAME_DIVISION_TEMPLATES: list[dict[str, Any]] = [
    {
        "id": "dapur_baker",
        "name": "Dapur & Baker",
        "default_staff": "Staf Dapur / Baker",
        "schedule_hint": "Mingguan",
        "categories": ["Bahan Kue"],
        "description": "Tepung, mentega, telur, cokelat, gula, dan bahan adonan kue",
    },
    {
        "id": "dekorasi_topper",
        "name": "Dekorasi Kue & Topper",
        "default_staff": "Staf Dekorasi",
        "schedule_hint": "Dua Mingguan",
        "categories": ["Topper & Mainan"],
        "description": "Topper ulang tahun, lilin, ornamen, figurin, dan aksesoris hias kue",
    },
    {
        "id": "barista_minuman",
        "name": "Barista & Minuman",
        "default_staff": "Staf Barista",
        "schedule_hint": "Mingguan",
        "categories": ["Bahan Minuman"],
        "description": "Kopi, susu cair, sirup, bubuk minuman, dan bahan area bar",
    },
    {
        "id": "packing_kasir",
        "name": "Packing & Kasir Toko",
        "default_staff": "Staf Packing / Kasir",
        "schedule_hint": "Mingguan",
        "categories": ["Kemasan"],
        "description": "Box kue, mika, alas kue, pita, kantong belanja, dan stiker kemasan",
    },
    {
        "id": "operasional_kebersihan",
        "name": "Operasional & Kebersihan",
        "default_staff": "Staf Operasional",
        "schedule_hint": "Bulanan",
        "categories": ["Operasional", "Kebersihan", "Kantor"],
        "description": "Sabun, tisu, plastik sampah, alat tulis kantor, dan perlengkapan harian",
    },
    {
        "id": "gudang_semua",
        "name": "Gudang Utama (Semua Bahan)",
        "default_staff": "Staf Gudang",
        "schedule_hint": "Bulanan",
        "categories": [],
        "description": "Seluruh bahan baku dan perlengkapan gudang berstatus stok aktif",
    },
]

_DISPLAY_UNIT_MAP = {
    "gram": "Gram",
    "kg": "Kg",
    "ons": "Ons",
    "ml": "Ml",
    "liter": "Liter",
    "pcs": "Pcs",
    "lembar": "Lembar",
    "sachet": "Sachet",
    "pouch": "Pouch",
    "pack": "Pack",
    "bungkus": "Bungkus",
    "botol": "Botol",
    "kaleng": "Kaleng",
    "lusin": "Lusin",
    "kodi": "Kodi",
    "gross": "Gross",
    "meter": "Meter",
    "cm": "Cm",
    "box": "Box",
    "roll": "Roll",
}


def _utcnow_naive() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


def _to_dec(val: Any, default: str = "0") -> Decimal:
    if val is None or val == "":
        return Decimal(default)
    if isinstance(val, Decimal):
        return val
    try:
        return Decimal(str(val))
    except Exception:
        return Decimal(default)


def _format_unit_name(raw: str | None, fallback: str = "Pcs") -> str:
    clean = (raw or "").strip()
    if not clean:
        return fallback
    canon = _canon_unit(clean)
    return _DISPLAY_UNIT_MAP.get(canon, clean)


def _convert_unit_bi(from_unit: str | None, to_unit: str | None) -> float | None:
    f = _canon_unit(from_unit)
    t = _canon_unit(to_unit)
    if not f or not t:
        return None
    if f == t:
        return 1.0
    direct = _convert_unit_factor(f, t)
    if direct is not None:
        return direct
    inverse = _convert_unit_factor(t, f)
    if inverse is not None and inverse > 0:
        return 1.0 / inverse
    return None


def get_canonical_base_unit(mi: MasterItem) -> str:
    """Tentukan satu satuan dasar kanonik per MasterItem agar saldo ledger konsisten."""
    if getattr(mi, "satuan_resep", None) and str(mi.satuan_resep).strip():
        return _format_unit_name(mi.satuan_resep)

    packagings = list(getattr(mi, "packagings", None) or [])
    active_pkgs = [p for p in packagings if getattr(p, "is_active", True)]
    chosen = next((p for p in active_pkgs if getattr(p, "is_default", False)), None)
    if not chosen and active_pkgs:
        chosen = active_pkgs[0]
    if not chosen and packagings:
        chosen = packagings[0]
    if chosen and getattr(chosen, "base_unit", None):
        return _format_unit_name(chosen.base_unit)

    buy_canon = _canon_unit(getattr(mi, "satuan_beli", None))
    if buy_canon == "kg":
        return "Gram"
    if buy_canon == "liter":
        return "Ml"
    return _format_unit_name(
        getattr(mi, "satuan_ecer", None) or getattr(mi, "satuan_beli", None) or "Pcs"
    )


def convert_qty_to_master_base(
    mi: MasterItem,
    qty: Decimal | float,
    input_unit: str | None,
    packaging_id: int | None = None,
) -> tuple[Decimal | None, str, str | None]:
    """
    Konversi qty dari satuan input ke satuan dasar kanonik MasterItem.
    Mengembalikan (qty_base, base_unit, warning_msg).
    """
    target_unit = get_canonical_base_unit(mi)
    q_dec = _to_dec(qty)
    if q_dec <= 0:
        return Decimal("0"), target_unit, None

    u_clean = (input_unit or "").strip() or target_unit
    packagings = list(getattr(mi, "packagings", None) or [])

    def _convert_pkg(pkg: MasterItemPackaging, as_retail: bool) -> Decimal | None:
        base_q = float(pkg.base_qty or 0.0)
        if base_q <= 0:
            return None
        if as_retail:
            r_q = float(pkg.retail_qty or 1.0)
            if r_q <= 0:
                return None
            raw_b = q_dec * Decimal(str(base_q / r_q))
        else:
            raw_b = q_dec * Decimal(str(base_q))
        factor = _convert_unit_bi(pkg.base_unit, target_unit)
        if factor is None:
            return None
        return (raw_b * Decimal(str(factor))).quantize(Decimal("0.0001"))

    # 1. Kemasan eksplisit dipilih
    if packaging_id is not None:
        pkg = next((p for p in packagings if p.id == packaging_id), None)
        if pkg:
            p_unit_l = (pkg.purchase_unit or "").strip().lower()
            r_unit_l = (pkg.retail_unit or "").strip().lower()
            u_l = u_clean.lower()
            as_retail = bool(r_unit_l and u_l == r_unit_l and r_unit_l != p_unit_l)
            converted = _convert_pkg(pkg, as_retail=as_retail)
            if converted is not None:
                return converted, target_unit, None

    # 2. Konversi fisik langsung (unit sama atau metrik kg/gram, liter/ml, dll.)
    direct_factor = _convert_unit_bi(u_clean, target_unit)
    if direct_factor is not None:
        return (q_dec * Decimal(str(direct_factor))).quantize(Decimal("0.0001")), target_unit, None

    # 3. Cocokkan varian kemasan berdasarkan nama satuan beli atau satuan ecer
    u_l = u_clean.lower()
    ordered_pkgs = sorted(
        packagings,
        key=lambda p: (not bool(getattr(p, "is_active", True)), not bool(getattr(p, "is_default", False)), p.id),
    )
    for pkg in ordered_pkgs:
        if (pkg.purchase_unit or "").strip().lower() == u_l:
            converted = _convert_pkg(pkg, as_retail=False)
            if converted is not None:
                return converted, target_unit, None
    for pkg in ordered_pkgs:
        if (pkg.retail_unit or "").strip().lower() == u_l:
            converted = _convert_pkg(pkg, as_retail=True)
            if converted is not None:
                return converted, target_unit, None

    # 4. Konversi resep legacy pada MasterItem (1 satuan_beli = konversi_resep satuan_resep)
    if getattr(mi, "konversi_resep", None) and float(mi.konversi_resep) > 0:
        beli_clean = (mi.satuan_beli or "").strip()
        if beli_clean and (beli_clean.lower() == u_l or _canon_unit(beli_clean) == _canon_unit(u_clean)):
            raw_b = q_dec * Decimal(str(mi.konversi_resep))
            resep_u = mi.satuan_resep or target_unit
            factor = _convert_unit_bi(resep_u, target_unit)
            if factor is not None:
                return (raw_b * Decimal(str(factor))).quantize(Decimal("0.0001")), target_unit, None

    # 5. Parse deskripsi isi_paket bila satuan input cocok dengan satuan_beli
    beli_clean = (mi.satuan_beli or "").strip()
    if getattr(mi, "isi_paket", None) and beli_clean and beli_clean.lower() == u_l:
        parsed_factor = _parse_isi_paket_segments(mi.isi_paket, _canon_unit(target_unit))
        if parsed_factor is not None and parsed_factor > 0:
            return (q_dec * Decimal(str(parsed_factor))).quantize(Decimal("0.0001")), target_unit, None

    return (
        None,
        target_unit,
        f"Gagal mengonversi satuan '{u_clean}' ke '{target_unit}' untuk '{mi.item_name}'. Konfigurasikan kemasan terlebih dahulu.",
    )


async def get_item_stock_position(
    db: AsyncSession,
    master_item_id: int,
    *,
    as_of_before: date | None = None,
) -> dict[str, Any]:
    """
    Hitung saldo kumulatif (qty_base dan value_delta) beserta harga pokok rata-rata tertimbang.
    Seluruh baris termasuk baris 'reversal' dijumlahkan agar pembalikan bersifat netral dan historis akurat.
    """
    mi = await db.get(MasterItem, master_item_id)
    base_unit = get_canonical_base_unit(mi) if mi else "Pcs"

    conditions = [InventoryMovement.master_item_id == master_item_id]
    if as_of_before is not None:
        conditions.append(InventoryMovement.movement_date < as_of_before)

    agg_res = await db.execute(
        select(
            func.coalesce(func.sum(InventoryMovement.qty_base), 0),
            func.coalesce(func.sum(InventoryMovement.value_delta), 0),
        ).where(and_(*conditions))
    )
    qty_sum_raw, val_sum_raw = agg_res.one()
    cur_qty = _to_dec(qty_sum_raw).quantize(Decimal("0.0001"))
    cur_val = _to_dec(val_sum_raw).quantize(Decimal("0.01"))

    avg_cost = Decimal("0")
    if cur_qty > 0 and cur_val > 0:
        avg_cost = (cur_val / cur_qty).quantize(Decimal("0.0001"))
    else:
        last_cost_res = await db.execute(
            select(InventoryMovement.unit_cost_base)
            .where(
                InventoryMovement.master_item_id == master_item_id,
                InventoryMovement.movement_type.in_(("receipt", "opening_balance", "invoice_price_adj")),
                InventoryMovement.is_reversed.is_(False),
                InventoryMovement.unit_cost_base > 0,
            )
            .order_by(InventoryMovement.movement_date.desc(), InventoryMovement.id.desc())
            .limit(1)
        )
        last_cost = last_cost_res.scalar_one_or_none()
        if last_cost is not None and _to_dec(last_cost) > 0:
            avg_cost = _to_dec(last_cost).quantize(Decimal("0.0001"))
        else:
            exp_cost_res = await db.execute(
                select(Expense.base_unit_price)
                .where(
                    Expense.master_item_id == master_item_id,
                    Expense.review_status == "CONFIRMED",
                    Expense.base_unit_price.is_not(None),
                    Expense.base_unit_price > 0,
                )
                .order_by(Expense.expense_date.desc(), Expense.id.desc())
                .limit(1)
            )
            exp_cost = exp_cost_res.scalar_one_or_none()
            if exp_cost is not None and _to_dec(exp_cost) > 0:
                avg_cost = _to_dec(exp_cost).quantize(Decimal("0.0001"))

    return {
        "master_item_id": master_item_id,
        "base_unit": base_unit,
        "qty_base": cur_qty,
        "value_total": cur_val,
        "avg_cost_base": avg_cost,
    }


def _compute_receipt_value_delta(cur_qty: Decimal, cur_val: Decimal, qty_in: Decimal, unit_cost_in: Decimal) -> Decimal:
    """Hitung tambahan nilai persediaan saat barang masuk, menjaga biaya tetap akurat bila saldo awal sempat defisit."""
    if cur_qty < 0:
        next_qty = cur_qty + qty_in
        if next_qty > 0:
            target_val = (next_qty * unit_cost_in).quantize(Decimal("0.01"))
            return (target_val - cur_val).quantize(Decimal("0.01"))
    return (qty_in * unit_cost_in).quantize(Decimal("0.01"))


async def reverse_movements_by_ref(
    db: AsyncSession,
    *,
    ref_type: str,
    ref_id: int,
    reversal_date: date | None = None,
    actor: str = "system",
    reason: str = "",
) -> list[InventoryMovement]:
    """Balik seluruh mutasi aktif milik satu referensi menggunakan baris 'reversal' serta sinkronisasi lot FEFO."""
    res = await db.execute(
        select(InventoryMovement)
        .where(
            InventoryMovement.ref_type == ref_type,
            InventoryMovement.ref_id == ref_id,
            InventoryMovement.is_reversed.is_(False),
            InventoryMovement.movement_type != "reversal",
        )
        .order_by(InventoryMovement.id.asc())
    )
    originals = list(res.scalars().all())
    if not originals:
        return []

    reversals: list[InventoryMovement] = []
    for orig in originals:
        orig.is_reversed = True
        if orig.lot_id is not None:
            lot = await db.get(InventoryLot, orig.lot_id)
            if lot is not None:
                if orig.qty_base < 0:
                    lot.qty_remaining = (_to_dec(lot.qty_remaining) + abs(_to_dec(orig.qty_base))).quantize(Decimal("0.0001"))
                    lot.is_active = True
                elif orig.qty_base > 0:
                    next_rem = (_to_dec(lot.qty_remaining) - _to_dec(orig.qty_base)).quantize(Decimal("0.0001"))
                    lot.qty_remaining = max(Decimal("0"), next_rem)
                    if lot.qty_remaining <= 0:
                        lot.is_active = False
                    if orig.movement_type == "receipt" and lot.source_ref_type == ref_type and lot.source_ref_id == ref_id:
                        lot.is_active = False

        rev_mv = InventoryMovement(
            master_item_id=orig.master_item_id,
            movement_date=reversal_date or orig.movement_date,
            movement_type="reversal",
            qty_base=-_to_dec(orig.qty_base),
            base_unit=orig.base_unit,
            unit_cost_base=_to_dec(orig.unit_cost_base),
            value_delta=-_to_dec(orig.value_delta),
            lot_id=orig.lot_id,
            ref_type=ref_type,
            ref_id=ref_id,
            reversal_of_id=orig.id,
            reversed_movement_type=orig.movement_type,
            is_reversed=True,
            notes=reason or f"Pembalikan {orig.movement_type} ({ref_type} #{ref_id})",
            actor=actor,
        )
        db.add(rev_mv)
        reversals.append(rev_mv)

    await db.flush()
    return reversals


async def consume_lots_fefo(
    db: AsyncSession,
    *,
    master_item_id: int,
    qty_to_consume: Decimal,
) -> list[tuple[int | None, Decimal]]:
    """
    Alokasikan pemakaian bahan berdasarkan urutan FEFO (expired terdekat dulu, lalu FIFO).
    Sisa yang melebihi stok lot dicatat dengan lot_id=None agar saldo negatif tetap terlacak.
    """
    remaining = _to_dec(qty_to_consume).quantize(Decimal("0.0001"))
    if remaining <= 0:
        return []

    lot_res = await db.execute(
        select(InventoryLot)
        .where(
            InventoryLot.master_item_id == master_item_id,
            InventoryLot.is_active.is_(True),
            InventoryLot.qty_remaining > 0,
        )
        .order_by(
            case((InventoryLot.expired_date.is_(None), 1), else_=0).asc(),
            InventoryLot.expired_date.asc(),
            InventoryLot.received_date.asc(),
            InventoryLot.id.asc(),
        )
    )
    lots = list(lot_res.scalars().all())
    allocations: list[tuple[int | None, Decimal]] = []

    for lot in lots:
        if remaining <= 0:
            break
        avail = _to_dec(lot.qty_remaining).quantize(Decimal("0.0001"))
        if avail <= 0:
            continue
        take = min(avail, remaining).quantize(Decimal("0.0001"))
        lot.qty_remaining = (avail - take).quantize(Decimal("0.0001"))
        if lot.qty_remaining <= 0:
            lot.is_active = False
        allocations.append((lot.id, take))
        remaining = (remaining - take).quantize(Decimal("0.0001"))

    if remaining > 0:
        allocations.append((None, remaining))

    return allocations


async def _resolve_master_item_for_pr_item(
    db: AsyncSession,
    pr_item: PurchaseRequestItem,
) -> MasterItem | None:
    if pr_item.master_item_id:
        res = await db.execute(
            select(MasterItem)
            .options(selectinload(MasterItem.packagings))
            .where(MasterItem.id == pr_item.master_item_id)
        )
        mi = res.scalar_one_or_none()
        if mi:
            return mi
    if pr_item.item_name and pr_item.item_name.strip():
        res = await db.execute(
            select(MasterItem)
            .options(selectinload(MasterItem.packagings))
            .where(func.lower(MasterItem.item_name) == pr_item.item_name.strip().lower())
        )
        mi = res.scalar_one_or_none()
        if mi:
            pr_item.master_item_id = mi.id
            return mi
    return None


async def sync_pr_item_warehouse_receipt(
    db: AsyncSession,
    pr_item: PurchaseRequestItem,
    *,
    actor: str = "Gudang",
) -> dict[str, Any]:
    """Catat stok masuk bahan baku saat bagian Gudang menerima item PurchaseRequestItem."""
    recv_date = pr_item.received_at.date() if pr_item.received_at else date.today()
    await reverse_movements_by_ref(
        db,
        ref_type="pr_item",
        ref_id=pr_item.id,
        reversal_date=recv_date,
        actor=actor,
        reason=f"Pembaruan penerimaan gudang PO item #{pr_item.id}",
    )

    clean_qty = _to_dec(pr_item.qty_received)
    if clean_qty <= 0 or (pr_item.receiving_status or "").upper() == "RUSAK":
        return {"recorded": False, "warning": None}

    mi = await _resolve_master_item_for_pr_item(db, pr_item)
    if not mi or not getattr(mi, "is_stocked", True):
        return {"recorded": False, "warning": None}

    qty_base, base_unit, conv_warn = convert_qty_to_master_base(
        mi, clean_qty, pr_item.unit
    )
    if qty_base is None or qty_base <= 0:
        logger.warning("Konversi stok PR item #%s gagal: %s", pr_item.id, conv_warn)
        return {"recorded": False, "warning": conv_warn}

    pos = await get_item_stock_position(db, mi.id)
    po_unit_price = Decimal("0")
    if pr_item.actual_unit_price is not None and _to_dec(pr_item.actual_unit_price) > 0:
        po_unit_price = _to_dec(pr_item.actual_unit_price)
    elif getattr(pr_item, "expense", None) and _to_dec(pr_item.expense.unit_price) > 0:
        po_unit_price = _to_dec(pr_item.expense.unit_price)
    elif pr_item.estimated_price is not None and _to_dec(pr_item.estimated_price) > 0:
        po_unit_price = _to_dec(pr_item.estimated_price)

    if po_unit_price > 0:
        unit_cost_base = ((clean_qty * po_unit_price) / qty_base).quantize(Decimal("0.0001"))
    else:
        unit_cost_base = pos["avg_cost_base"]

    val_delta = _compute_receipt_value_delta(pos["qty_base"], pos["value_total"], qty_base, unit_cost_base)
    lot = InventoryLot(
        master_item_id=mi.id,
        lot_code=f"PR-{pr_item.request_id}-{pr_item.id}-{recv_date.strftime('%Y%m%d')}",
        received_date=recv_date,
        expired_date=pr_item.expired_date,
        base_unit=base_unit,
        qty_initial=qty_base,
        qty_remaining=qty_base,
        unit_cost_base=unit_cost_base,
        source_ref_type="pr_item",
        source_ref_id=pr_item.id,
        notes=f"Penerimaan PO #{pr_item.request_id} ({float(clean_qty):g} {pr_item.unit})",
        is_active=True,
    )
    db.add(lot)
    await db.flush()

    mv = InventoryMovement(
        master_item_id=mi.id,
        movement_date=recv_date,
        movement_type="receipt",
        qty_base=qty_base,
        base_unit=base_unit,
        unit_cost_base=unit_cost_base,
        value_delta=val_delta,
        lot_id=lot.id,
        ref_type="pr_item",
        ref_id=pr_item.id,
        notes=f"Terima gudang PO item #{pr_item.id}: {float(clean_qty):g} {pr_item.unit}",
        actor=actor,
    )
    db.add(mv)
    await db.flush()

    # Jika invoice sudah tertaut sebelumnya dengan harga aktual berbeda, sesuaikan nilainya.
    if pr_item.expense_id:
        exp_obj = await db.get(Expense, pr_item.expense_id)
        if exp_obj is not None:
            await sync_expense_inventory_effect(db, exp_obj, actor=actor)

    return {"recorded": True, "warning": None, "qty_base": float(qty_base), "base_unit": base_unit}


async def _compute_expense_actual_unit_cost_base(
    mi: MasterItem,
    expense: Expense,
) -> tuple[Decimal | None, Decimal, str, str | None]:
    """Hitung qty dalam satuan dasar kanonik dan harga satuan dasar aktual dari record Expense."""
    target_unit = get_canonical_base_unit(mi)
    exp_qty = _to_dec(expense.qty, "1")
    exp_unit_price = _to_dec(expense.unit_price)
    exp_total = _to_dec(expense.total_price)

    qty_base: Decimal | None = None
    warn: str | None = None
    if expense.base_qty is not None and _to_dec(expense.base_qty) > 0 and expense.base_unit:
        qty_base, target_unit, warn = convert_qty_to_master_base(
            mi, _to_dec(expense.base_qty), expense.base_unit
        )
    if qty_base is None:
        qty_base, target_unit, warn = convert_qty_to_master_base(
            mi, exp_qty, expense.unit, packaging_id=expense.packaging_id
        )

    if qty_base is None or qty_base <= 0:
        return None, Decimal("0"), target_unit, warn

    if exp_unit_price > 0 and exp_qty > 0:
        gross_line = exp_qty * exp_unit_price
    else:
        gross_line = exp_total
    unit_cost_base = (gross_line / qty_base).quantize(Decimal("0.0001"))
    return qty_base, unit_cost_base, target_unit, None


async def sync_expense_inventory_effect(
    db: AsyncSession,
    expense: Expense,
    *,
    actor: str = "system",
) -> dict[str, Any]:
    """
    Sinkronkan Expense CONFIRMED ke ledger bahan baku dengan mode hybrid:
    - Jika tertaut ke PurchaseRequestItem yang sudah diterima gudang: buat penyesuaian selisih nilai saja.
    - Jika pembelian langsung (tanpa PR item): catat stok masuk baru beserta lot.
    """
    await reverse_movements_by_ref(
        db,
        ref_type="expense",
        ref_id=expense.id,
        reversal_date=expense.expense_date or date.today(),
        actor=actor,
        reason=f"Pembaruan pengeluaran #{expense.id}",
    )

    cat_l = (expense.category or "").strip().lower()
    if cat_l in NON_STOCKED_EXPENSE_CATEGORIES:
        return {"recorded": False, "mode": "skipped_category"}
    if (expense.review_status or "CONFIRMED").upper() != "CONFIRMED":
        return {"recorded": False, "mode": "skipped_unconfirmed"}
    if not expense.master_item_id:
        return {"recorded": False, "mode": "skipped_unmapped"}

    mi_res = await db.execute(
        select(MasterItem)
        .options(selectinload(MasterItem.packagings))
        .where(MasterItem.id == expense.master_item_id)
    )
    mi = mi_res.scalar_one_or_none()
    if not mi or not getattr(mi, "is_stocked", True):
        return {"recorded": False, "mode": "skipped_non_stocked"}

    qty_base, unit_cost_base, base_unit, conv_warn = await _compute_expense_actual_unit_cost_base(
        mi, expense
    )
    if qty_base is None or qty_base <= 0:
        logger.warning("Konversi stok Expense #%s gagal: %s", expense.id, conv_warn)
        return {"recorded": False, "mode": "conversion_warning", "warning": conv_warn}

    # Mode hybrid: cek apakah Expense ini merupakan faktur untuk PR item
    if expense.purchase_request_item_id is not None:
        receipt_res = await db.execute(
            select(InventoryMovement)
            .where(
                InventoryMovement.ref_type == "pr_item",
                InventoryMovement.ref_id == expense.purchase_request_item_id,
                InventoryMovement.movement_type == "receipt",
                InventoryMovement.is_reversed.is_(False),
            )
            .order_by(InventoryMovement.id.desc())
            .limit(1)
        )
        receipt_mv = receipt_res.scalar_one_or_none()
        if receipt_mv is None:
            # Barang fisik belum diterima gudang; qty baru akan masuk saat receive_warehouse_item.
            return {"recorded": False, "mode": "waiting_warehouse_receipt"}

        if receipt_mv.lot_id is not None:
            lot = await db.get(InventoryLot, receipt_mv.lot_id)
            if lot is not None:
                lot.unit_cost_base = unit_cost_base

        target_val = (_to_dec(receipt_mv.qty_base) * unit_cost_base).quantize(Decimal("0.01"))
        diff_val = (target_val - _to_dec(receipt_mv.value_delta)).quantize(Decimal("0.01"))
        if abs(diff_val) < Decimal("0.01"):
            return {"recorded": False, "mode": "hybrid_no_price_diff"}

        adj_mv = InventoryMovement(
            master_item_id=mi.id,
            movement_date=expense.expense_date or receipt_mv.movement_date,
            movement_type="invoice_price_adj",
            qty_base=Decimal("0"),
            base_unit=receipt_mv.base_unit,
            unit_cost_base=unit_cost_base,
            value_delta=diff_val,
            lot_id=receipt_mv.lot_id,
            ref_type="expense",
            ref_id=expense.id,
            notes=f"Penyesuaian harga faktur {expense.invoice_number or '-'} untuk PO item #{expense.purchase_request_item_id}",
            actor=actor,
        )
        db.add(adj_mv)
        await db.flush()
        return {"recorded": True, "mode": "hybrid_price_adj", "value_delta": float(diff_val)}

    # Pembelian langsung tanpa PO
    pos = await get_item_stock_position(db, mi.id)
    val_delta = _compute_receipt_value_delta(pos["qty_base"], pos["value_total"], qty_base, unit_cost_base)
    exp_date = expense.expense_date or date.today()
    lot = InventoryLot(
        master_item_id=mi.id,
        lot_code=f"EXP-{expense.id}-{exp_date.strftime('%Y%m%d')}",
        received_date=exp_date,
        expired_date=None,
        base_unit=base_unit,
        qty_initial=qty_base,
        qty_remaining=qty_base,
        unit_cost_base=unit_cost_base,
        source_ref_type="expense",
        source_ref_id=expense.id,
        notes=f"Belanja langsung {expense.supplier or '-'} ({float(expense.qty):g} {expense.unit})",
        is_active=True,
    )
    db.add(lot)
    await db.flush()

    mv = InventoryMovement(
        master_item_id=mi.id,
        movement_date=exp_date,
        movement_type="receipt",
        qty_base=qty_base,
        base_unit=base_unit,
        unit_cost_base=unit_cost_base,
        value_delta=val_delta,
        lot_id=lot.id,
        ref_type="expense",
        ref_id=expense.id,
        notes=f"Belanja langsung: {expense.item_name} ({float(expense.qty):g} {expense.unit})",
        actor=actor,
    )
    db.add(mv)
    await db.flush()
    return {"recorded": True, "mode": "direct_receipt", "qty_base": float(qty_base), "base_unit": base_unit}


async def create_opening_balance(
    db: AsyncSession,
    *,
    master_item_id: int,
    qty: float,
    unit: str | None = None,
    unit_cost: float | None = None,
    total_value: float | None = None,
    movement_date: date | None = None,
    expired_date: date | None = None,
    notes: str | None = None,
    actor: str = "system",
) -> dict[str, Any]:
    """Catat saldo awal bahan baku (atau penyesuaian stok masuk manual) pada tanggal tertentu."""
    m_date = movement_date or date.today()
    await ensure_period_open(db, m_date)

    res = await db.execute(
        select(MasterItem)
        .options(selectinload(MasterItem.packagings))
        .where(MasterItem.id == master_item_id)
    )
    mi = res.scalar_one_or_none()
    if not mi:
        raise HTTPException(status_code=404, detail=f"Master item #{master_item_id} tidak ditemukan.")
    if not getattr(mi, "is_stocked", True):
        raise HTTPException(status_code=400, detail=f"Item '{mi.item_name}' bertanda non-stok.")

    q_in = _to_dec(qty)
    if q_in <= 0:
        raise HTTPException(status_code=400, detail="Qty saldo awal harus lebih dari 0.")

    qty_base, base_unit, warn = convert_qty_to_master_base(mi, q_in, unit)
    if qty_base is None or qty_base <= 0:
        raise HTTPException(status_code=400, detail=warn or "Gagal mengonversi satuan.")

    pos = await get_item_stock_position(db, mi.id)
    if total_value is not None and _to_dec(total_value) > 0:
        unit_cost_base = (_to_dec(total_value) / qty_base).quantize(Decimal("0.0001"))
    elif unit_cost is not None and _to_dec(unit_cost) > 0:
        # unit_cost diasumsikan dalam satuan input jika unit diisi dan berbeda dari base_unit
        unit_cost_base = ((q_in * _to_dec(unit_cost)) / qty_base).quantize(Decimal("0.0001"))
    else:
        unit_cost_base = pos["avg_cost_base"]

    val_delta = _compute_receipt_value_delta(pos["qty_base"], pos["value_total"], qty_base, unit_cost_base)
    lot = InventoryLot(
        master_item_id=mi.id,
        lot_code=f"OPEN-{mi.id}-{m_date.strftime('%Y%m%d')}",
        received_date=m_date,
        expired_date=expired_date,
        base_unit=base_unit,
        qty_initial=qty_base,
        qty_remaining=qty_base,
        unit_cost_base=unit_cost_base,
        source_ref_type="opening_balance",
        source_ref_id=mi.id,
        notes=(notes or "").strip() or "Saldo awal bahan baku",
        is_active=True,
    )
    db.add(lot)
    await db.flush()

    mv = InventoryMovement(
        master_item_id=mi.id,
        movement_date=m_date,
        movement_type="opening_balance",
        qty_base=qty_base,
        base_unit=base_unit,
        unit_cost_base=unit_cost_base,
        value_delta=val_delta,
        lot_id=lot.id,
        ref_type="opening_balance",
        ref_id=lot.id,
        notes=(notes or "").strip() or f"Saldo awal ({float(q_in):g} {unit or base_unit})",
        actor=actor,
    )
    db.add(mv)
    await db.flush()

    await record_expense_log(
        db,
        expense_id=None,
        entity_type="inventory_movement",
        entity_id=mv.id,
        action="INVENTORY_OPENING_BALANCE",
        actor=actor,
        details={
            "master_item_id": mi.id,
            "item_name": mi.item_name,
            "qty_base": float(qty_base),
            "base_unit": base_unit,
            "value_delta": float(val_delta),
        },
    )
    return {
        "movement_id": mv.id,
        "lot_id": lot.id,
        "master_item_id": mi.id,
        "item_name": mi.item_name,
        "qty_base": float(qty_base),
        "base_unit": base_unit,
        "unit_cost_base": float(unit_cost_base),
        "value_delta": float(val_delta),
    }


async def update_item_stock_config(
    db: AsyncSession,
    master_item_id: int,
    *,
    is_stocked: bool | None = None,
    min_stock: float | None = None,
    clear_min_stock: bool = False,
) -> MasterItem:
    mi = await db.get(MasterItem, master_item_id)
    if not mi:
        raise HTTPException(status_code=404, detail=f"Master item #{master_item_id} tidak ditemukan.")
    if is_stocked is not None:
        mi.is_stocked = bool(is_stocked)
    if clear_min_stock:
        mi.min_stock = None
    elif min_stock is not None:
        mi.min_stock = Decimal(str(round(float(min_stock), 4))) if min_stock > 0 else None
    await db.flush()
    return mi


# Step 3: BOM Backflush Konsumsi Produksi dan Waste Reject

async def _get_cake_stock_menu_ids(db: AsyncSession, menus_by_id: dict[int, MenuProduct]) -> set[int]:
    """Kumpulkan ID menu Cake Stock yang dikelola lewat BaseCakeStockLedger agar tidak dikonsumsi ganda."""
    ids = {
        m.id
        for m in menus_by_id.values()
        if (m.category or "").strip().lower() == "cake stock"
    }
    res = await db.execute(
        select(BaseCakeStockLedger.base_menu_product_id)
        .where(BaseCakeStockLedger.ledger_type.in_(("production_in", "opening_balance")))
        .distinct()
    )
    for row_id in res.scalars().all():
        if row_id is not None:
            ids.add(int(row_id))
    return ids


def explode_menu_bom_to_materials(
    *,
    menu: MenuProduct,
    qty_good: Decimal,
    qty_reject: Decimal,
    menus_by_id: dict[int, MenuProduct],
    masters_by_id: dict[int, MasterItem],
    cake_stock_menu_ids: set[int],
    visiting: set[int] | None = None,
) -> tuple[dict[int, dict[str, Decimal]], list[str]]:
    """
    Turunkan BOM MenuProduct menjadi kebutuhan bahan mentah per master_item_id dalam satuan dasar kanonik.
    - Lewati sub-menu Cake Stock karena bahan bakunya sudah dikonsumsi saat baking cake_stock.
    - Kemasan (cost_group='packaging') dihitung per 1 unit jadi (good), bukan dibagi batch_yield_qty.
    - Menangani rekursi sub-resep non-Cake-Stock dan mencegah siklus tak hingga.
    """
    seen = visiting or set()
    if menu.id in seen:
        return {}, [f"Siklus resep terdeteksi pada '{menu.name}'"]
    next_visiting = seen | {menu.id}

    batch_yield_qty = max(0.0001, float(getattr(menu, "batch_yield_qty", 1.0) or 1.0))
    waste_loss_pct = min(99.0, max(0.0, float(getattr(menu, "waste_loss_pct", 0.0) or 0.0)))
    net_yield_qty = Decimal(str(max(0.0001, batch_yield_qty * (1.0 - waste_loss_pct / 100.0))))

    materials: dict[int, dict[str, Decimal]] = {}
    warnings: list[str] = []

    def _add_mat(mid: int, g_qty: Decimal, r_qty: Decimal) -> None:
        bucket = materials.setdefault(mid, {"good_qty": Decimal("0"), "reject_qty": Decimal("0")})
        bucket["good_qty"] += g_qty
        bucket["reject_qty"] += r_qty

    for ing in (menu.ingredients or []):
        waste_pct = min(99.0, max(0.0, float(getattr(ing, "waste_pct", 0.0) or 0.0)))
        raw_ing_qty = float(ing.qty or 0.0)
        if raw_ing_qty <= 0:
            continue
        eff_ing_qty = Decimal(str(raw_ing_qty / (1.0 - waste_pct / 100.0))) if waste_pct > 0 else Decimal(str(raw_ing_qty))
        cost_group = (getattr(ing, "cost_group", None) or "ingredient").strip().lower()

        if ing.sub_menu_id is not None:
            sub = menus_by_id.get(int(ing.sub_menu_id))
            if not sub:
                continue
            # Anti-hitung-ganda: Cake Stock sudah dikonsumsi saat stream cake_stock diproduksi.
            if sub.id in cake_stock_menu_ids and sub.item_type == "prepared":
                continue

            sub_yield = Decimal(str(ing.yield_factor if (ing.yield_factor and ing.yield_factor > 0) else 1.0))
            sub_units_per_batch = eff_ing_qty / sub_yield
            if cost_group == "packaging":
                sub_good = qty_good * sub_units_per_batch
                sub_reject = Decimal("0")
            else:
                sub_good = (qty_good / net_yield_qty) * sub_units_per_batch
                sub_reject = (qty_reject / net_yield_qty) * sub_units_per_batch

            sub_mats, sub_warns = explode_menu_bom_to_materials(
                menu=sub,
                qty_good=sub_good,
                qty_reject=sub_reject,
                menus_by_id=menus_by_id,
                masters_by_id=masters_by_id,
                cake_stock_menu_ids=cake_stock_menu_ids,
                visiting=next_visiting,
            )
            for mid, vals in sub_mats.items():
                _add_mat(mid, vals["good_qty"], vals["reject_qty"])
            warnings.extend(sub_warns)
            continue

        if ing.master_item_id is None:
            continue
        mi = masters_by_id.get(int(ing.master_item_id))
        if not mi or not getattr(mi, "is_stocked", True):
            continue

        # ing.qty sudah dinyatakan dalam ing.unit; jangan dibagi yield_factor kecuali fallback beli.
        base_per_row, _, conv_warn = convert_qty_to_master_base(mi, eff_ing_qty, ing.unit)
        if base_per_row is None and ing.yield_factor and ing.yield_factor > 0:
            buy_equiv = eff_ing_qty / Decimal(str(ing.yield_factor))
            base_per_row, _, _ = convert_qty_to_master_base(mi, buy_equiv, mi.satuan_beli)
        if base_per_row is None or base_per_row <= 0:
            warnings.append(conv_warn or f"Konversi resep gagal untuk '{mi.item_name}' ({ing.unit})")
            continue

        if cost_group == "packaging":
            g_qty = qty_good * base_per_row
            r_qty = Decimal("0")
        else:
            g_qty = (qty_good / net_yield_qty) * base_per_row
            r_qty = (qty_reject / net_yield_qty) * base_per_row

        _add_mat(mi.id, g_qty, r_qty)

    return materials, warnings


async def sync_production_entry_consumption(
    db: AsyncSession,
    entry: ProductionEntry,
    *,
    is_historical_backfill: bool,
    menus_by_id: dict[int, MenuProduct],
    masters_by_id: dict[int, MasterItem] | None = None,
    cake_stock_menu_ids: set[int] | None = None,
    actor: str = "system",
) -> dict[str, Any]:
    """
    Hitung dan catat mutasi konsumsi bahan baku & waste reject untuk satu baris ProductionEntry.
    """
    await reverse_movements_by_ref(
        db,
        ref_type="production_entry",
        ref_id=entry.id,
        reversal_date=entry.production_date,
        actor=actor,
        reason=f"Pembaruan produksi #{entry.id}",
    )

    if is_historical_backfill or not entry.menu_product_id:
        return {"warnings": [], "material_deficits": []}

    menu = menus_by_id.get(int(entry.menu_product_id))
    if not menu or not (menu.ingredients or []):
        return {"warnings": [], "material_deficits": []}

    if masters_by_id is None:
        m_res = await db.execute(select(MasterItem).options(selectinload(MasterItem.packagings)))
        masters_by_id = {m.id: m for m in m_res.scalars().all()}
    if cake_stock_menu_ids is None:
        cake_stock_menu_ids = await _get_cake_stock_menu_ids(db, menus_by_id)

    qty_good = _to_dec(entry.qty_good)
    qty_reject = _to_dec(entry.qty_reject)
    if qty_good <= 0 and qty_reject <= 0:
        return {"warnings": [], "material_deficits": []}

    materials, warnings = explode_menu_bom_to_materials(
        menu=menu,
        qty_good=qty_good,
        qty_reject=qty_reject,
        menus_by_id=menus_by_id,
        masters_by_id=masters_by_id,
        cake_stock_menu_ids=cake_stock_menu_ids,
    )

    material_deficits: list[dict[str, Any]] = []
    for mid, amounts in materials.items():
        mi = masters_by_id.get(mid)
        if not mi:
            continue
        pos = await get_item_stock_position(db, mid)
        avg_cost = pos["avg_cost_base"]
        base_unit = pos["base_unit"]
        running_qty = pos["qty_base"]

        for mv_type, raw_qty in (
            ("production_consumption", amounts["good_qty"].quantize(Decimal("0.0001"))),
            ("waste", amounts["reject_qty"].quantize(Decimal("0.0001"))),
        ):
            if raw_qty <= 0:
                continue
            slices = await consume_lots_fefo(db, master_item_id=mid, qty_to_consume=raw_qty)
            for lot_id, slice_qty in slices:
                if slice_qty <= 0:
                    continue
                val_delta = -((slice_qty * avg_cost).quantize(Decimal("0.01")))
                running_qty = (running_qty - slice_qty).quantize(Decimal("0.0001"))
                note_prefix = "Konsumsi produksi" if mv_type == "production_consumption" else "Waste reject produksi"
                reason_suffix = f" ({entry.reject_reason})" if (mv_type == "waste" and entry.reject_reason) else ""
                db.add(
                    InventoryMovement(
                        master_item_id=mid,
                        movement_date=entry.production_date,
                        movement_type=mv_type,
                        qty_base=-slice_qty,
                        base_unit=base_unit,
                        unit_cost_base=avg_cost,
                        value_delta=val_delta,
                        lot_id=lot_id,
                        ref_type="production_entry",
                        ref_id=entry.id,
                        notes=f"{note_prefix}: {entry.product_name_snapshot}{reason_suffix}",
                        actor=actor,
                    )
                )

        if running_qty < 0:
            material_deficits.append(
                {
                    "entry_id": entry.id,
                    "master_item_id": mid,
                    "item_name": mi.item_name,
                    "base_unit": base_unit,
                    "projected_balance": float(running_qty),
                }
            )

    await db.flush()
    return {"warnings": warnings, "material_deficits": material_deficits}


async def get_hpp_recipe_vs_actual_report(
    db: AsyncSession,
    *,
    start_date: date,
    end_date: date,
) -> dict[str, Any]:
    """Bandingkan biaya bahan baku teoritis dari resep (BOM) vs konsumsi & waste aktual di ledger."""
    menus_res = await db.execute(
        select(MenuProduct).options(
            selectinload(MenuProduct.ingredients).selectinload(MenuIngredient.master_item)
        )
    )
    menus_by_id = {m.id: m for m in menus_res.scalars().all()}

    masters_res = await db.execute(select(MasterItem).options(selectinload(MasterItem.packagings)))
    masters_by_id = {m.id: m for m in masters_res.scalars().all()}
    cake_stock_menu_ids = await _get_cake_stock_menu_ids(db, menus_by_id)

    # Ambil biaya rata-rata referensi per master item
    cost_map: dict[int, Decimal] = {}
    for mid in masters_by_id:
        pos = await get_item_stock_position(db, mid)
        cost_map[mid] = pos["avg_cost_base"]

    entries_res = await db.execute(
        select(ProductionEntry)
        .options(selectinload(ProductionEntry.batch))
        .join(ProductionEntry.batch)
        .where(
            ProductionEntry.production_date >= start_date,
            ProductionEntry.production_date < end_date,
            ProductionEntry.menu_product_id.is_not(None),
        )
    )
    entries = list(entries_res.scalars().all())

    theoretical_by_item: dict[int, dict[str, Decimal]] = {}
    for entry in entries:
        if getattr(entry, "batch", None) and entry.batch.is_historical_backfill:
            continue
        menu = menus_by_id.get(int(entry.menu_product_id))
        if not menu:
            continue
        mats, _ = explode_menu_bom_to_materials(
            menu=menu,
            qty_good=_to_dec(entry.qty_good),
            qty_reject=_to_dec(entry.qty_reject),
            menus_by_id=menus_by_id,
            masters_by_id=masters_by_id,
            cake_stock_menu_ids=cake_stock_menu_ids,
        )
        for mid, vals in mats.items():
            b = theoretical_by_item.setdefault(
                mid,
                {"good_qty": Decimal("0"), "reject_qty": Decimal("0"), "cost": Decimal("0")},
            )
            tot_q = vals["good_qty"] + vals["reject_qty"]
            b["good_qty"] += vals["good_qty"]
            b["reject_qty"] += vals["reject_qty"]
            b["cost"] += (tot_q * cost_map.get(mid, Decimal("0"))).quantize(Decimal("0.01"))

    mv_res = await db.execute(
        select(
            InventoryMovement.master_item_id,
            InventoryMovement.movement_type,
            func.coalesce(func.sum(InventoryMovement.qty_base), 0),
            func.coalesce(func.sum(InventoryMovement.value_delta), 0),
        )
        .where(
            InventoryMovement.movement_date >= start_date,
            InventoryMovement.movement_date < end_date,
            InventoryMovement.is_reversed.is_(False),
            InventoryMovement.movement_type.in_(("production_consumption", "waste", "opname_adjustment")),
        )
        .group_by(InventoryMovement.master_item_id, InventoryMovement.movement_type)
    )

    actual_by_item: dict[int, dict[str, Decimal]] = {}
    for mid, mtype, q_sum, v_sum in mv_res.all():
        b = actual_by_item.setdefault(
            int(mid),
            {
                "prod_qty": Decimal("0"),
                "prod_cost": Decimal("0"),
                "waste_qty": Decimal("0"),
                "waste_cost": Decimal("0"),
                "opname_qty": Decimal("0"),
                "opname_cost": Decimal("0"),
            },
        )
        q_dec = -_to_dec(q_sum)
        v_dec = -_to_dec(v_sum)
        if mtype == "production_consumption":
            b["prod_qty"] += q_dec
            b["prod_cost"] += v_dec
        elif mtype == "waste":
            b["waste_qty"] += q_dec
            b["waste_cost"] += v_dec
        elif mtype == "opname_adjustment":
            b["opname_qty"] += q_dec
            b["opname_cost"] += v_dec

    all_mids = sorted(set(theoretical_by_item.keys()) | set(actual_by_item.keys()))
    rows: list[dict[str, Any]] = []
    tot_theo = Decimal("0")
    tot_prod_act = Decimal("0")
    tot_waste_act = Decimal("0")
    tot_opname_act = Decimal("0")

    for mid in all_mids:
        mi = masters_by_id.get(mid)
        if not mi:
            continue
        th = theoretical_by_item.get(mid, {"good_qty": Decimal("0"), "reject_qty": Decimal("0"), "cost": Decimal("0")})
        ac = actual_by_item.get(
            mid,
            {
                "prod_qty": Decimal("0"),
                "prod_cost": Decimal("0"),
                "waste_qty": Decimal("0"),
                "waste_cost": Decimal("0"),
                "opname_qty": Decimal("0"),
                "opname_cost": Decimal("0"),
            },
        )
        act_total_cost = (ac["prod_cost"] + ac["waste_cost"] + ac["opname_cost"]).quantize(Decimal("0.01"))
        variance_cost = (act_total_cost - th["cost"]).quantize(Decimal("0.01"))
        tot_theo += th["cost"]
        tot_prod_act += ac["prod_cost"]
        tot_waste_act += ac["waste_cost"]
        tot_opname_act += ac["opname_cost"]
        rows.append(
            {
                "master_item_id": mid,
                "item_name": mi.item_name,
                "base_unit": get_canonical_base_unit(mi),
                "theoretical_qty": float((th["good_qty"] + th["reject_qty"]).quantize(Decimal("0.0001"))),
                "theoretical_cost": float(th["cost"]),
                "actual_production_qty": float(ac["prod_qty"].quantize(Decimal("0.0001"))),
                "actual_production_cost": float(ac["prod_cost"].quantize(Decimal("0.01"))),
                "waste_qty": float(ac["waste_qty"].quantize(Decimal("0.0001"))),
                "waste_cost": float(ac["waste_cost"].quantize(Decimal("0.01"))),
                "opname_shrinkage_qty": float(ac["opname_qty"].quantize(Decimal("0.0001"))),
                "opname_shrinkage_cost": float(ac["opname_cost"].quantize(Decimal("0.01"))),
                "actual_total_cost": float(act_total_cost),
                "variance_cost": float(variance_cost),
            }
        )

    tot_actual_all = (tot_prod_act + tot_waste_act + tot_opname_act).quantize(Decimal("0.01"))
    return {
        "start_date": start_date.isoformat(),
        "end_date": end_date.isoformat(),
        "totals": {
            "theoretical_cost": float(tot_theo.quantize(Decimal("0.01"))),
            "actual_production_cost": float(tot_prod_act.quantize(Decimal("0.01"))),
            "waste_cost": float(tot_waste_act.quantize(Decimal("0.01"))),
            "opname_shrinkage_cost": float(tot_opname_act.quantize(Decimal("0.01"))),
            "actual_total_cost": float(tot_actual_all),
            "variance_cost": float((tot_actual_all - tot_theo).quantize(Decimal("0.01"))),
        },
        "items": sorted(rows, key=lambda r: abs(r["variance_cost"]), reverse=True),
    }


# Step 4: Opname Fisik Bahan Per Item dan Tautan Waste Opname

def is_material_extreme_variance(
    expected_qty: Decimal,
    physical_qty: Decimal,
    variance_qty: Decimal,
    variance_value: Decimal,
) -> bool:
    """Deteksi selisih ekstrem sebelum submit opname bahan untuk mencegah salah ketik angka."""
    if expected_qty > 0:
        rel_diff = abs(variance_qty) / expected_qty
        if rel_diff >= Decimal("0.5") or physical_qty >= expected_qty * Decimal("5"):
            return True
    elif physical_qty > 0 and abs(variance_value) >= Decimal("5000000"):
        return True
    return False


async def sync_waste_opname_to_inventory(
    db: AsyncSession,
    row: InventoryOpname,
    *,
    actor: str = "system",
) -> None:
    """Catat mutasi waste ke ledger bila InventoryOpname waste_spoilage menyertakan master_item_id dan qty."""
    await reverse_movements_by_ref(
        db,
        ref_type="inventory_opname",
        ref_id=row.id,
        reversal_date=row.opname_date,
        actor=actor,
        reason=f"Pembaruan/hapus waste opname #{row.id}",
    )
    if (row.adjustment_type or "").lower() != "waste_spoilage":
        return
    if not row.master_item_id or row.qty is None or _to_dec(row.qty) <= 0:
        return

    res = await db.execute(
        select(MasterItem)
        .options(selectinload(MasterItem.packagings))
        .where(MasterItem.id == row.master_item_id)
    )
    mi = res.scalar_one_or_none()
    if not mi or not getattr(mi, "is_stocked", True):
        return

    qty_base, base_unit, _ = convert_qty_to_master_base(mi, _to_dec(row.qty), row.unit)
    if qty_base is None or qty_base <= 0:
        return

    amt = _to_dec(row.amount)
    unit_cost = (amt / qty_base).quantize(Decimal("0.0001")) if amt > 0 else Decimal("0")
    slices = await consume_lots_fefo(db, master_item_id=mi.id, qty_to_consume=qty_base)
    allocated_val = Decimal("0")
    for idx, (lot_id, slice_qty) in enumerate(slices):
        if idx == len(slices) - 1:
            slice_val = -(amt - allocated_val).quantize(Decimal("0.01"))
        else:
            part = (amt * slice_qty / qty_base).quantize(Decimal("0.01"))
            allocated_val += part
            slice_val = -part
        db.add(
            InventoryMovement(
                master_item_id=mi.id,
                movement_date=row.opname_date,
                movement_type="waste",
                qty_base=-slice_qty,
                base_unit=base_unit,
                unit_cost_base=unit_cost,
                value_delta=slice_val,
                lot_id=lot_id,
                ref_type="inventory_opname",
                ref_id=row.id,
                notes=f"Waste/Spoilage: {row.item_name}",
                actor=actor,
            )
        )
    await db.flush()


def serialize_material_opname_session(session: MaterialOpnameSession) -> dict[str, Any]:
    return {
        "id": session.id,
        "opname_date": session.opname_date.isoformat() if session.opname_date else None,
        "title": session.title,
        "category_filter": session.category_filter,
        "status": session.status,
        "performed_by": session.performed_by or "",
        "actor": session.actor,
        "notes": session.notes or "",
        "inventory_opname_id": session.inventory_opname_id,
        "total_expected_value": float(session.total_expected_value or 0),
        "total_physical_value": float(session.total_physical_value or 0),
        "total_variance_value": float(session.total_variance_value or 0),
        "submitted_at": session.submitted_at.isoformat() if session.submitted_at else None,
        "line_count": len(session.lines or []),
        "lines": [
            {
                "id": ln.id,
                "master_item_id": ln.master_item_id,
                "item_name": ln.item_name_snapshot,
                "category": ln.category_snapshot,
                "base_unit": ln.base_unit,
                "input_qty": float(ln.input_qty),
                "input_unit": ln.input_unit,
                "expected_qty": float(ln.expected_qty),
                "physical_qty": float(ln.physical_qty),
                "variance_qty": float(ln.variance_qty),
                "unit_cost_base": float(ln.unit_cost_base),
                "variance_value": float(ln.variance_value),
                "is_anomaly": bool(ln.is_anomaly),
                "is_anomaly_confirmed": bool(ln.is_anomaly_confirmed),
                "notes": ln.notes or "",
            }
            for ln in (session.lines or [])
        ],
    }


async def list_material_opname_sessions(
    db: AsyncSession,
    *,
    limit: int = 50,
) -> list[dict[str, Any]]:
    res = await db.execute(
        select(MaterialOpnameSession)
        .options(selectinload(MaterialOpnameSession.lines))
        .order_by(MaterialOpnameSession.opname_date.desc(), MaterialOpnameSession.id.desc())
        .limit(limit)
    )
    return [serialize_material_opname_session(s) for s in res.scalars().all()]


async def submit_material_opname_session(
    db: AsyncSession,
    payload: dict[str, Any],
    *,
    actor: str = "system",
) -> dict[str, Any]:
    """Simpan sesi stock opname bahan baku per item dan terapkan koreksi selisih ke ledger."""
    o_raw = payload.get("opname_date") or date.today()
    o_date = o_raw if isinstance(o_raw, date) else date.fromisoformat(str(o_raw)[:10])
    await ensure_period_open(db, o_date)

    raw_lines = payload.get("lines") or []
    if not raw_lines:
        raise HTTPException(status_code=400, detail="Minimal satu baris bahan opname wajib diisi.")

    seen_ids: set[int] = set()
    prepared_lines: list[dict[str, Any]] = []
    unconfirmed_anomalies: list[str] = []

    for row in raw_lines:
        mid = int(row["master_item_id"])
        if mid in seen_ids:
            raise HTTPException(status_code=400, detail=f"Item #{mid} muncul lebih dari satu kali dalam satu sesi.")
        seen_ids.add(mid)

        mi_res = await db.execute(
            select(MasterItem).options(selectinload(MasterItem.packagings)).where(MasterItem.id == mid)
        )
        mi = mi_res.scalar_one_or_none()
        if not mi:
            raise HTTPException(status_code=404, detail=f"Master item #{mid} tidak ditemukan.")

        raw_phys = _to_dec(row.get("physical_qty"))
        if raw_phys < 0:
            raise HTTPException(status_code=400, detail=f"Qty fisik untuk '{mi.item_name}' tidak boleh negatif.")

        pos = await get_item_stock_position(db, mid)
        base_unit = pos["base_unit"]
        input_unit = (row.get("unit") or base_unit).strip() or base_unit
        if raw_phys == 0:
            phys_base = Decimal("0")
        else:
            phys_base, base_unit, warn = convert_qty_to_master_base(
                mi, raw_phys, input_unit, packaging_id=row.get("packaging_id")
            )
            if phys_base is None:
                raise HTTPException(status_code=400, detail=warn or f"Gagal konversi satuan '{input_unit}'.")

        expected_qty = pos["qty_base"]
        avg_cost = pos["avg_cost_base"]
        variance_qty = (phys_base - expected_qty).quantize(Decimal("0.0001"))
        variance_val = (variance_qty * avg_cost).quantize(Decimal("0.01"))
        is_anom = is_material_extreme_variance(expected_qty, phys_base, variance_qty, variance_val)
        anom_confirmed = bool(row.get("is_anomaly_confirmed", False))
        if is_anom and not anom_confirmed:
            unconfirmed_anomalies.append(mi.item_name)

        prepared_lines.append(
            {
                "mi": mi,
                "base_unit": base_unit,
                "input_qty": raw_phys,
                "input_unit": input_unit,
                "expected_qty": expected_qty,
                "expected_val": pos["value_total"],
                "physical_qty": phys_base,
                "physical_val": (phys_base * avg_cost).quantize(Decimal("0.01")),
                "variance_qty": variance_qty,
                "unit_cost_base": avg_cost,
                "variance_value": variance_val,
                "is_anomaly": is_anom,
                "is_anomaly_confirmed": anom_confirmed,
                "notes": (row.get("notes") or "").strip() or None,
            }
        )

    if unconfirmed_anomalies:
        raise HTTPException(
            status_code=400,
            detail=f"Selisih ekstrem belum dikonfirmasi untuk: {', '.join(unconfirmed_anomalies)}.",
        )

    tot_exp_val = sum((item["expected_val"] for item in prepared_lines), Decimal("0")).quantize(Decimal("0.01"))
    tot_phys_val = sum((item["physical_val"] for item in prepared_lines), Decimal("0")).quantize(Decimal("0.01"))
    tot_var_val = sum((item["variance_value"] for item in prepared_lines), Decimal("0")).quantize(Decimal("0.01"))

    session = MaterialOpnameSession(
        opname_date=o_date,
        title=(payload.get("title") or "Opname Bahan Baku").strip() or "Opname Bahan Baku",
        category_filter=(payload.get("category_filter") or "").strip() or None,
        status="submitted",
        performed_by=(payload.get("performed_by") or "").strip() or None,
        actor=actor,
        notes=(payload.get("notes") or "").strip() or None,
        total_expected_value=tot_exp_val,
        total_physical_value=tot_phys_val,
        total_variance_value=tot_var_val,
        submitted_at=_utcnow_naive(),
    )
    db.add(session)
    await db.flush()

    for item in prepared_lines:
        mi: MasterItem = item["mi"]
        ln = MaterialOpnameLine(
            session_id=session.id,
            master_item_id=mi.id,
            item_name_snapshot=mi.item_name,
            category_snapshot=mi.category,
            base_unit=item["base_unit"],
            input_qty=item["input_qty"],
            input_unit=item["input_unit"],
            expected_qty=item["expected_qty"],
            physical_qty=item["physical_qty"],
            variance_qty=item["variance_qty"],
            unit_cost_base=item["unit_cost_base"],
            variance_value=item["variance_value"],
            is_anomaly=item["is_anomaly"],
            is_anomaly_confirmed=item["is_anomaly_confirmed"],
            notes=item["notes"],
        )
        db.add(ln)
        await db.flush()

        var_qty = item["variance_qty"]
        avg_cost = item["unit_cost_base"]
        if abs(var_qty) <= Decimal("0.0001"):
            continue

        if var_qty < 0:
            shrink_qty = abs(var_qty)
            slices = await consume_lots_fefo(db, master_item_id=mi.id, qty_to_consume=shrink_qty)
            for lot_id, slice_qty in slices:
                slice_val = -((slice_qty * avg_cost).quantize(Decimal("0.01")))
                db.add(
                    InventoryMovement(
                        master_item_id=mi.id,
                        movement_date=o_date,
                        movement_type="opname_adjustment",
                        qty_base=-slice_qty,
                        base_unit=item["base_unit"],
                        unit_cost_base=avg_cost,
                        value_delta=slice_val,
                        lot_id=lot_id,
                        ref_type="material_opname_line",
                        ref_id=ln.id,
                        notes=f"Selisih kurang opname #{session.id} ({mi.item_name})",
                        actor=actor,
                    )
                )
        else:
            gain_lot = InventoryLot(
                master_item_id=mi.id,
                lot_code=f"OPN-{session.id}-{mi.id}",
                received_date=o_date,
                expired_date=None,
                base_unit=item["base_unit"],
                qty_initial=var_qty,
                qty_remaining=var_qty,
                unit_cost_base=avg_cost,
                source_ref_type="opname_gain",
                source_ref_id=ln.id,
                notes=f"Selisih lebih opname #{session.id}",
                is_active=True,
            )
            db.add(gain_lot)
            await db.flush()
            db.add(
                InventoryMovement(
                    master_item_id=mi.id,
                    movement_date=o_date,
                    movement_type="opname_adjustment",
                    qty_base=var_qty,
                    base_unit=item["base_unit"],
                    unit_cost_base=avg_cost,
                    value_delta=item["variance_value"],
                    lot_id=gain_lot.id,
                    ref_type="material_opname_line",
                    ref_id=ln.id,
                    notes=f"Selisih lebih opname #{session.id} ({mi.item_name})",
                    actor=actor,
                )
            )

    await db.flush()

    if payload.get("sync_to_accounting_opname"):
        all_ledger_val_res = await db.execute(
            select(func.coalesce(func.sum(InventoryMovement.value_delta), 0)).where(
                InventoryMovement.movement_date <= o_date
            )
        )
        total_all_val = max(Decimal("0"), _to_dec(all_ledger_val_res.scalar())).quantize(Decimal("0.01"))
        inv_op = InventoryOpname(
            opname_date=o_date,
            adjustment_type="stock_opname",
            item_name=f"Opname Bahan Per Item #{session.id}",
            amount=total_all_val,
            performed_by=session.performed_by,
            notes=f"Sinkron otomatis dari sesi opname bahan #{session.id}",
            actor=actor,
        )
        db.add(inv_op)
        await db.flush()
        session.inventory_opname_id = inv_op.id

    await record_expense_log(
        db,
        expense_id=None,
        entity_type="material_opname",
        entity_id=session.id,
        action="MATERIAL_OPNAME_SUBMIT",
        actor=actor,
        details={
            "opname_date": o_date.isoformat(),
            "line_count": len(prepared_lines),
            "total_variance_value": float(tot_var_val),
        },
    )
    await db.flush()

    loaded_res = await db.execute(
        select(MaterialOpnameSession)
        .options(selectinload(MaterialOpnameSession.lines))
        .where(MaterialOpnameSession.id == session.id)
        .execution_options(populate_existing=True)
    )
    return serialize_material_opname_session(loaded_res.scalar_one())


# Step 5: Reorder Stok Minimum, Lot Kedaluwarsa, dan Alert Telegram

def _estimate_base_per_buy_unit(mi: MasterItem) -> float:
    qty_one, _, _ = convert_qty_to_master_base(mi, Decimal("1"), mi.satuan_beli)
    if qty_one is not None and qty_one > 0:
        return float(qty_one)
    return 1.0


async def get_reorder_and_expiry_alerts(
    db: AsyncSession,
    *,
    as_of_date: date | None = None,
    expiry_days_ahead: int = DEFAULT_EXPIRY_ALERT_DAYS,
) -> dict[str, Any]:
    target_date = as_of_date or date.today()
    cutoff_exp = target_date + timedelta(days=max(0, int(expiry_days_ahead)))

    masters_res = await db.execute(
        select(MasterItem)
        .options(selectinload(MasterItem.packagings))
        .where(MasterItem.is_stocked.is_(True))
        .order_by(MasterItem.item_name.asc())
    )
    masters = list(masters_res.scalars().all())

    bal_res = await db.execute(
        select(
            InventoryMovement.master_item_id,
            func.coalesce(func.sum(InventoryMovement.qty_base), 0),
        ).group_by(InventoryMovement.master_item_id)
    )
    bal_map = {int(mid): _to_dec(q) for mid, q in bal_res.all()}

    open_pr_res = await db.execute(
        select(PurchaseRequestItem.master_item_id)
        .join(PurchaseRequest, PurchaseRequestItem.request_id == PurchaseRequest.id)
        .where(
            PurchaseRequestItem.master_item_id.is_not(None),
            PurchaseRequestItem.order_status != "CANCELLED",
            PurchaseRequest.status.in_(OPEN_PR_STATUSES),
        )
        .distinct()
    )
    open_pr_mids = {int(mid) for mid in open_pr_res.scalars().all() if mid is not None}

    low_stock_items: list[dict[str, Any]] = []
    for mi in masters:
        if mi.min_stock is None or _to_dec(mi.min_stock) <= 0:
            continue
        min_s = _to_dec(mi.min_stock)
        cur_q = bal_map.get(mi.id, Decimal("0"))
        if cur_q < min_s:
            deficit_base = (min_s - cur_q).quantize(Decimal("0.0001"))
            per_buy = _estimate_base_per_buy_unit(mi)
            suggested_order_qty = max(1, int(math.ceil(float(deficit_base) / max(0.0001, per_buy))))
            low_stock_items.append(
                {
                    "master_item_id": mi.id,
                    "item_name": mi.item_name,
                    "category": mi.category,
                    "base_unit": get_canonical_base_unit(mi),
                    "current_qty": float(cur_q),
                    "min_stock": float(min_s),
                    "deficit_qty": float(deficit_base),
                    "suggested_order_qty": suggested_order_qty,
                    "order_unit": mi.satuan_beli or "Pcs",
                    "default_supplier": mi.default_supplier or "-",
                    "has_open_pr": mi.id in open_pr_mids,
                }
            )

    lot_res = await db.execute(
        select(InventoryLot)
        .options(selectinload(InventoryLot.master_item))
        .where(
            InventoryLot.is_active.is_(True),
            InventoryLot.qty_remaining > 0,
            InventoryLot.expired_date.is_not(None),
            InventoryLot.expired_date <= cutoff_exp,
        )
        .order_by(InventoryLot.expired_date.asc(), InventoryLot.received_date.asc(), InventoryLot.id.asc())
    )
    expiring_lots: list[dict[str, Any]] = []
    for lot in lot_res.scalars().all():
        if not lot.expired_date:
            continue
        days_left = (lot.expired_date - target_date).days
        expiring_lots.append(
            {
                "lot_id": lot.id,
                "lot_code": lot.lot_code,
                "master_item_id": lot.master_item_id,
                "item_name": lot.master_item.item_name if lot.master_item else f"Item #{lot.master_item_id}",
                "qty_remaining": float(lot.qty_remaining),
                "base_unit": lot.base_unit,
                "received_date": lot.received_date.isoformat(),
                "expired_date": lot.expired_date.isoformat(),
                "days_left": days_left,
                "status": "expired" if days_left < 0 else "expiring_soon",
            }
        )

    return {
        "as_of_date": target_date.isoformat(),
        "expiry_days_ahead": expiry_days_ahead,
        "low_stock_items": low_stock_items,
        "expiring_lots": expiring_lots,
    }


async def create_reorder_draft_pr(
    db: AsyncSession,
    *,
    master_item_ids: list[int] | None = None,
    as_of_date: date | None = None,
    actor: str = "Sistem Inventory",
) -> PurchaseRequest | None:
    """Buat satu draf PurchaseRequest berisi item di bawah stok minimum yang belum memiliki PR terbuka."""
    from app.services.purchase_request_service import create_purchase_request

    target_date = as_of_date or date.today()
    alerts = await get_reorder_and_expiry_alerts(db, as_of_date=target_date)
    allowed = set(master_item_ids) if master_item_ids else None

    eligible = [
        it
        for it in alerts["low_stock_items"]
        if not it["has_open_pr"] and (allowed is None or it["master_item_id"] in allowed)
    ]
    if not eligible:
        return None

    pr_items = [
        {
            "item_name": it["item_name"],
            "master_item_id": it["master_item_id"],
            "qty": it["suggested_order_qty"],
            "unit": it["order_unit"],
            "category": it["category"],
            "notes": f"Reorder otomatis: stok {it['current_qty']:g} < min {it['min_stock']:g} {it['base_unit']}",
        }
        for it in eligible
    ]

    req = await create_purchase_request(
        db,
        title=f"Draf Reorder Stok Minimum ({target_date.isoformat()})",
        requester_name=actor,
        request_date=target_date,
        urgency="NORMAL",
        notes="Dibuat otomatis dari pemantauan stok minimum bahan baku.",
        items=pr_items,
        status="DRAFT",
    )
    return req


async def send_daily_inventory_telegram_alert(
    db: AsyncSession,
    *,
    today_date: date | None = None,
    force: bool = False,
) -> dict[str, Any]:
    """Kirim ringkasan stok menipis dan bahan mendekati kedaluwarsa ke Telegram maksimal 1x per hari."""
    from app.bot import telegram_client as tg

    target_date = today_date or date.today()
    date_key = target_date.isoformat()

    setting_row = await db.get(SystemSetting, "inventory_alert_last_sent_date")
    if not force and setting_row and (setting_row.value or "").strip() == date_key:
        return {"sent": False, "reason": "already_sent_today", "date": date_key}

    alerts = await get_reorder_and_expiry_alerts(db, as_of_date=target_date)
    low_items = alerts["low_stock_items"]
    exp_lots = alerts["expiring_lots"]
    if not low_items and not exp_lots:
        return {"sent": False, "reason": "no_alerts", "date": date_key}

    chat_id = (
        getattr(settings, "request_belanja_chat_id", None)
        or getattr(settings, "report_chat_id", None)
    )
    thread_id = (
        getattr(settings, "request_belanja_thread_id", None)
        if getattr(settings, "request_belanja_chat_id", None)
        else getattr(settings, "report_thread_id", None)
    )
    if not chat_id:
        return {"sent": False, "reason": "no_chat_configured", "date": date_key}

    lines = [f"Peringatan Inventory Bahan ({date_key})", ""]
    if low_items:
        lines.append(f"Stok di bawah batas minimum ({len(low_items)} item):")
        for it in low_items[:15]:
            lines.append(
                f"- {it['item_name']}: {it['current_qty']:g}/{it['min_stock']:g} {it['base_unit']} (saran beli {it['suggested_order_qty']} {it['order_unit']})"
            )
        lines.append("")
    if exp_lots:
        lines.append(f"Lot mendekati/lewat kedaluwarsa ({len(exp_lots)} lot):")
        for lt in exp_lots[:15]:
            status_txt = "SUDAH EXP" if lt["days_left"] < 0 else f"H-{lt['days_left']}"
            lines.append(
                f"- {lt['item_name']} ({lt['lot_code']}): {lt['qty_remaining']:g} {lt['base_unit']} · Exp {lt['expired_date']} ({status_txt})"
            )

    msg = "\n".join(lines).strip()
    await tg.send_message(chat_id, msg, thread_id, parse_mode=None)

    now = _utcnow_naive()
    if setting_row:
        setting_row.value = date_key
        setting_row.updated_at = now
    else:
        db.add(SystemSetting(key="inventory_alert_last_sent_date", value=date_key, created_at=now, updated_at=now))
    await db.flush()
    return {
        "sent": True,
        "date": date_key,
        "low_stock_count": len(low_items),
        "expiring_lot_count": len(exp_lots),
    }


# Step 2/4/6 Queries dan Accounting Mode Cutover

async def list_inventory_stock_overview(
    db: AsyncSession,
    *,
    search: str | None = None,
    category: str | None = None,
    only_stocked: bool = True,
    only_low_stock: bool = False,
) -> dict[str, Any]:
    stmt = select(MasterItem).options(selectinload(MasterItem.packagings)).order_by(MasterItem.item_name.asc())
    if only_stocked:
        stmt = stmt.where(MasterItem.is_stocked.is_(True))
    if category and category.strip().lower() not in ("", "all"):
        stmt = stmt.where(func.lower(MasterItem.category) == category.strip().lower())

    all_masters = list((await db.execute(stmt)).scalars().all())
    all_mids = [m.id for m in all_masters]

    lot_codes_map: dict[int, list[str]] = {}
    if all_mids:
        lot_code_res = await db.execute(
            select(InventoryLot.master_item_id, InventoryLot.lot_code)
            .where(
                InventoryLot.master_item_id.in_(all_mids),
                InventoryLot.is_active.is_(True),
                InventoryLot.qty_remaining > 0,
            )
            .order_by(InventoryLot.expired_date.asc().nulls_last(), InventoryLot.received_date.asc(), InventoryLot.id.asc())
        )
        for mid, l_code in lot_code_res.all():
            codes = lot_codes_map.setdefault(int(mid), [])
            if l_code and len(codes) < 10 and l_code not in codes:
                codes.append(str(l_code))

    tokens = [t for t in (search or "").strip().lower().split() if t]
    if tokens:
        masters: list[MasterItem] = []
        for mi in all_masters:
            sup_clean = "" if (mi.default_supplier or "").strip() in ("", "-") else (mi.default_supplier or "").strip()
            pkg_tokens = [
                f"{p.label or ''} {p.purchase_unit or ''} {p.retail_unit or ''} {p.keywords or ''}"
                for p in (mi.packagings or [])
                if p.is_active
            ]
            haystack = " ".join(
                [
                    f"#{mi.id}",
                    str(mi.id),
                    mi.item_name or "",
                    mi.aliases or "",
                    mi.category or "",
                    sup_clean,
                    mi.satuan_beli or "",
                    mi.satuan_ecer or "",
                    get_canonical_base_unit(mi),
                    *pkg_tokens,
                    *lot_codes_map.get(mi.id, []),
                ]
            ).lower()
            if all(tok in haystack for tok in tokens):
                masters.append(mi)
    else:
        masters = all_masters

    mids = [m.id for m in masters]

    agg_map: dict[int, tuple[Decimal, Decimal]] = {}
    last_cost_map: dict[int, Decimal] = {}
    exp_cost_map: dict[int, Decimal] = {}
    lot_count_map: dict[int, int] = {}
    nearest_exp_map: dict[int, date] = {}
    last_mv_map: dict[int, date] = {}

    if mids:
        agg_res = await db.execute(
            select(
                InventoryMovement.master_item_id,
                func.coalesce(func.sum(InventoryMovement.qty_base), 0),
                func.coalesce(func.sum(InventoryMovement.value_delta), 0),
                func.max(InventoryMovement.movement_date),
            )
            .where(InventoryMovement.master_item_id.in_(mids))
            .group_by(InventoryMovement.master_item_id)
        )
        for mid, q_s, v_s, max_d in agg_res.all():
            agg_map[int(mid)] = (_to_dec(q_s).quantize(Decimal("0.0001")), _to_dec(v_s).quantize(Decimal("0.01")))
            if max_d:
                last_mv_map[int(mid)] = max_d

        lc_res = await db.execute(
            select(InventoryMovement.master_item_id, InventoryMovement.unit_cost_base)
            .where(
                InventoryMovement.master_item_id.in_(mids),
                InventoryMovement.movement_type.in_(("receipt", "opening_balance", "invoice_price_adj")),
                InventoryMovement.is_reversed.is_(False),
                InventoryMovement.unit_cost_base > 0,
            )
            .order_by(InventoryMovement.movement_date.desc(), InventoryMovement.id.desc())
        )
        for mid, u_cost in lc_res.all():
            if int(mid) not in last_cost_map:
                last_cost_map[int(mid)] = _to_dec(u_cost).quantize(Decimal("0.0001"))

        ec_res = await db.execute(
            select(Expense.master_item_id, Expense.base_unit_price)
            .where(
                Expense.master_item_id.in_(mids),
                Expense.review_status == "CONFIRMED",
                Expense.base_unit_price.is_not(None),
                Expense.base_unit_price > 0,
            )
            .order_by(Expense.expense_date.desc(), Expense.id.desc())
        )
        for mid, b_price in ec_res.all():
            if int(mid) not in exp_cost_map:
                exp_cost_map[int(mid)] = _to_dec(b_price).quantize(Decimal("0.0001"))

        lot_res = await db.execute(
            select(
                InventoryLot.master_item_id,
                func.count(InventoryLot.id),
                func.min(InventoryLot.expired_date),
            )
            .where(
                InventoryLot.master_item_id.in_(mids),
                InventoryLot.is_active.is_(True),
                InventoryLot.qty_remaining > 0,
            )
            .group_by(InventoryLot.master_item_id)
        )
        for mid, cnt, min_exp in lot_res.all():
            lot_count_map[int(mid)] = int(cnt or 0)
            if min_exp:
                nearest_exp_map[int(mid)] = min_exp

    items: list[dict[str, Any]] = []
    total_value = Decimal("0")
    low_count = 0
    deficit_count = 0
    expiring_count = 0
    soon_cutoff = date.today() + timedelta(days=DEFAULT_EXPIRY_ALERT_DAYS)

    for mi in masters:
        q_bal, v_bal = agg_map.get(mi.id, (Decimal("0"), Decimal("0")))
        if q_bal > 0 and v_bal > 0:
            avg_cost = (v_bal / q_bal).quantize(Decimal("0.0001"))
        else:
            avg_cost = last_cost_map.get(mi.id) or exp_cost_map.get(mi.id) or Decimal("0")

        min_s = _to_dec(mi.min_stock) if mi.min_stock is not None else None
        is_low = bool(min_s is not None and min_s > 0 and q_bal < min_s)
        is_def = q_bal < 0
        nearest_exp = nearest_exp_map.get(mi.id)
        is_exp_soon = bool(nearest_exp is not None and nearest_exp <= soon_cutoff)

        if is_low:
            low_count += 1
        if is_def:
            deficit_count += 1
        if is_exp_soon:
            expiring_count += 1
        if v_bal > 0:
            total_value += v_bal

        if only_low_stock and not is_low:
            continue

        sup_clean = "" if (mi.default_supplier or "").strip() in ("", "-") else (mi.default_supplier or "").strip()
        pkg_summary = ", ".join(p.label for p in (mi.packagings or []) if p.is_active and p.label)

        items.append(
            {
                "master_item_id": mi.id,
                "item_name": mi.item_name,
                "category": mi.category,
                "aliases": (mi.aliases or "").strip(),
                "default_supplier": sup_clean,
                "packaging_summary": pkg_summary,
                "active_lot_codes": lot_codes_map.get(mi.id, []),
                "is_stocked": bool(getattr(mi, "is_stocked", True)),
                "base_unit": get_canonical_base_unit(mi),
                "satuan_beli": mi.satuan_beli,
                "qty_base": float(q_bal),
                "value_total": float(v_bal),
                "avg_cost_base": float(avg_cost),
                "min_stock": float(min_s) if min_s is not None else None,
                "is_low_stock": is_low,
                "is_deficit": is_def,
                "active_lot_count": lot_count_map.get(mi.id, 0),
                "nearest_expired_date": nearest_exp.isoformat() if nearest_exp else None,
                "is_expiring_soon": is_exp_soon,
                "last_movement_date": last_mv_map[mi.id].isoformat() if mi.id in last_mv_map else None,
            }
        )

    return {
        "summary": {
            "tracked_items": len(masters),
            "total_value": float(total_value.quantize(Decimal("0.01"))),
            "low_stock_count": low_count,
            "deficit_count": deficit_count,
            "expiring_soon_count": expiring_count,
        },
        "items": items,
    }


async def get_item_ledger_detail(
    db: AsyncSession,
    master_item_id: int,
    *,
    limit: int = 100,
) -> dict[str, Any]:
    res = await db.execute(
        select(MasterItem).options(selectinload(MasterItem.packagings)).where(MasterItem.id == master_item_id)
    )
    mi = res.scalar_one_or_none()
    if not mi:
        raise HTTPException(status_code=404, detail=f"Master item #{master_item_id} tidak ditemukan.")

    pos = await get_item_stock_position(db, master_item_id)
    mv_res = await db.execute(
        select(InventoryMovement)
        .where(InventoryMovement.master_item_id == master_item_id)
        .order_by(InventoryMovement.movement_date.desc(), InventoryMovement.id.desc())
        .limit(limit)
    )
    lots_res = await db.execute(
        select(InventoryLot)
        .where(InventoryLot.master_item_id == master_item_id, InventoryLot.is_active.is_(True), InventoryLot.qty_remaining > 0)
        .order_by(
            case((InventoryLot.expired_date.is_(None), 1), else_=0).asc(),
            InventoryLot.expired_date.asc(),
            InventoryLot.received_date.asc(),
            InventoryLot.id.asc(),
        )
    )

    return {
        "item": {
            "master_item_id": mi.id,
            "item_name": mi.item_name,
            "category": mi.category,
            "base_unit": pos["base_unit"],
            "qty_base": float(pos["qty_base"]),
            "value_total": float(pos["value_total"]),
            "avg_cost_base": float(pos["avg_cost_base"]),
            "min_stock": float(mi.min_stock) if mi.min_stock is not None else None,
            "is_stocked": bool(getattr(mi, "is_stocked", True)),
        },
        "movements": [
            {
                "id": m.id,
                "movement_date": m.movement_date.isoformat(),
                "movement_type": m.movement_type,
                "qty_base": float(m.qty_base),
                "base_unit": m.base_unit,
                "unit_cost_base": float(m.unit_cost_base),
                "value_delta": float(m.value_delta),
                "lot_id": m.lot_id,
                "ref_type": m.ref_type,
                "ref_id": m.ref_id,
                "is_reversed": bool(m.is_reversed),
                "notes": m.notes or "",
                "actor": m.actor,
                "created_at": m.created_at.isoformat() if m.created_at else None,
            }
            for m in mv_res.scalars().all()
        ],
        "lots": [
            {
                "id": lt.id,
                "lot_code": lt.lot_code,
                "received_date": lt.received_date.isoformat(),
                "expired_date": lt.expired_date.isoformat() if lt.expired_date else None,
                "qty_initial": float(lt.qty_initial),
                "qty_remaining": float(lt.qty_remaining),
                "base_unit": lt.base_unit,
                "unit_cost_base": float(lt.unit_cost_base),
                "source_ref_type": lt.source_ref_type,
                "source_ref_id": lt.source_ref_id,
            }
            for lt in lots_res.scalars().all()
        ],
    }


async def set_inventory_accounting_mode(
    db: AsyncSession,
    *,
    mode: str,
    cutover_date: date | None = None,
    actor: str = "admin",
) -> dict[str, Any]:
    """Atur mode akuntansi persediaan ('parallel' atau 'ledger') sambil membekukan snapshot periode terkunci."""
    from app.services.accounting_extras_helper import (
        get_inventory_accounting_config,
        get_inventory_position_as_of,
    )

    clean_mode = (mode or "parallel").strip().lower()
    if clean_mode not in ("parallel", "ledger"):
        raise HTTPException(status_code=400, detail="Mode akuntansi persediaan harus 'parallel' atau 'ledger'.")

    cur_cfg = await get_inventory_accounting_config(db)
    snapshots = dict(cur_cfg.get("locked_snapshots") or {})

    if clean_mode == "ledger":
        locks_res = await db.execute(
            select(AccountingPeriodLock).where(AccountingPeriodLock.is_locked.is_(True))
        )
        for lk in locks_res.scalars().all():
            p_key = f"{lk.period_year:04d}-{lk.period_month:02d}"
            if p_key not in snapshots:
                next_m = date(
                    lk.period_year + (1 if lk.period_month == 12 else 0),
                    1 if lk.period_month == 12 else lk.period_month + 1,
                    1,
                )
                snapshots[p_key] = await get_inventory_position_as_of(db, next_m)

    now = _utcnow_naive()
    updates = {
        "inventory_accounting_mode": clean_mode,
        "inventory_accounting_cutover_date": cutover_date.isoformat() if cutover_date else (cur_cfg.get("cutover_date") or ""),
        "inventory_locked_period_snapshots": json.dumps(snapshots),
    }
    for k, v in updates.items():
        row = await db.get(SystemSetting, k)
        if row:
            row.value = v
            row.updated_at = now
        else:
            db.add(SystemSetting(key=k, value=v, created_at=now, updated_at=now))

    await record_expense_log(
        db,
        expense_id=None,
        entity_type="system_setting",
        entity_id=None,
        action="INVENTORY_ACCOUNTING_MODE",
        actor=actor,
        details={"mode": clean_mode, "cutover_date": updates["inventory_accounting_cutover_date"], "locked_snapshots": snapshots},
    )
    await db.flush()
    return await get_inventory_accounting_config(db)


def _slugify_template_id(raw: str, index: int) -> str:
    cleaned = re.sub(r"[^a-z0-9_]+", "_", (raw or "").strip().lower()).strip("_")
    return cleaned[:48] if cleaned else f"divisi_{index + 1}"


def _sanitize_excel_sheet_title(raw: str, used: set[str]) -> str:
    cleaned = re.sub(r"[:\\/?*\[\]]", "-", (raw or "Divisi").strip())
    cleaned = re.sub(r"\s+", " ", cleaned).strip() or "Divisi"
    base = cleaned[:28].rstrip()
    candidate = base
    suffix = 2
    while candidate.lower() in used:
        tag = f"-{suffix}"
        candidate = f"{base[: 31 - len(tag)].rstrip()}{tag}"
        suffix += 1
    used.add(candidate.lower())
    return candidate


def _normalize_template_entry(raw: dict[str, Any], index: int, seen_ids: set[str]) -> dict[str, Any]:
    name = str(raw.get("name") or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail=f"Nama divisi template baris ke-{index + 1} wajib diisi.")
    base_id = _slugify_template_id(str(raw.get("id") or name), index)
    tid = base_id
    seq = 2
    while tid in seen_ids:
        tid = f"{base_id[:42]}_{seq}"
        seq += 1
    seen_ids.add(tid)

    raw_cats = raw.get("categories") or []
    cats: list[str] = []
    seen_cats: set[str] = set()
    for c in raw_cats:
        cs = str(c or "").strip()
        if cs and cs.lower() not in seen_cats:
            seen_cats.add(cs.lower())
            cats.append(cs)

    return {
        "id": tid,
        "name": name[:80],
        "default_staff": (str(raw.get("default_staff") or "").strip() or f"Staf {name}")[:80],
        "schedule_hint": (str(raw.get("schedule_hint") or "").strip() or "Mingguan")[:40],
        "categories": cats,
        "description": str(raw.get("description") or "").strip()[:240],
    }


async def list_opname_division_templates(db: AsyncSession) -> list[dict[str, Any]]:
    """Ambil daftar template opname per divisi beserta jumlah bahan aktif pada tiap divisi."""
    raw_templates = DEFAULT_OPNAME_DIVISION_TEMPLATES
    setting_row = await db.get(SystemSetting, OPNAME_TEMPLATES_SETTING_KEY)
    if setting_row and (setting_row.value or "").strip():
        try:
            parsed = json.loads(setting_row.value)
            if isinstance(parsed, list) and parsed:
                raw_templates = parsed
        except Exception:
            logger.warning("Gagal membaca JSON template opname divisi, memakai default.")

    cat_counts_res = await db.execute(
        select(func.lower(MasterItem.category), func.count(MasterItem.id))
        .where(MasterItem.is_stocked.is_(True))
        .group_by(func.lower(MasterItem.category))
    )
    cat_counts: dict[str, int] = {
        str(cat or "").strip().lower(): int(cnt or 0) for cat, cnt in cat_counts_res.all()
    }
    total_stocked = sum(cat_counts.values())

    seen_ids: set[str] = set()
    result: list[dict[str, Any]] = []
    for idx, entry in enumerate(raw_templates):
        if not isinstance(entry, dict) or not str(entry.get("name") or "").strip():
            continue
        norm = _normalize_template_entry(entry, idx, seen_ids)
        cats = norm["categories"]
        if not cats:
            item_count = total_stocked
        else:
            item_count = sum(cat_counts.get(c.lower(), 0) for c in cats)
        result.append(
            {
                **norm,
                "item_count": item_count,
                "is_all_stocked": len(cats) == 0,
            }
        )
    return result


async def save_opname_division_templates(
    db: AsyncSession,
    templates: list[dict[str, Any]],
    *,
    actor: str = "admin",
) -> list[dict[str, Any]]:
    """Simpan konfigurasi template opname per divisi ke system_settings."""
    if not templates:
        raise HTTPException(status_code=400, detail="Minimal satu template divisi harus tersedia.")

    seen_ids: set[str] = set()
    normalized = [
        _normalize_template_entry(dict(entry), idx, seen_ids)
        for idx, entry in enumerate(templates)
    ]

    now = _utcnow_naive()
    serialized = json.dumps(normalized, ensure_ascii=False)
    row = await db.get(SystemSetting, OPNAME_TEMPLATES_SETTING_KEY)
    if row:
        row.value = serialized
        row.updated_at = now
    else:
        db.add(SystemSetting(key=OPNAME_TEMPLATES_SETTING_KEY, value=serialized, created_at=now, updated_at=now))

    await record_expense_log(
        db,
        expense_id=None,
        entity_type="system_setting",
        entity_id=None,
        action="OPNAME_TEMPLATES_UPDATE",
        actor=actor,
        details={"template_count": len(normalized), "ids": [t["id"] for t in normalized]},
    )
    await db.flush()
    return await list_opname_division_templates(db)


async def reset_opname_division_templates(
    db: AsyncSession,
    *,
    actor: str = "admin",
) -> list[dict[str, Any]]:
    """Kembalikan daftar template opname divisi ke preset bawaan."""
    return await save_opname_division_templates(db, DEFAULT_OPNAME_DIVISION_TEMPLATES, actor=actor)


async def export_opname_template_file(
    db: AsyncSession,
    *,
    template_id: str = "gudang_semua",
    fmt: str = "xlsx",
    blind_mode: bool = True,
    opname_date: date | None = None,
    staff_name: str | None = None,
) -> tuple[bytes, str, str]:
    """Ekspor lembar hitung opname per divisi (.xlsx multi-sheet/single atau .csv UTF-8 BOM)."""
    fmt_clean = (fmt or "xlsx").strip().lower()
    if fmt_clean not in ("xlsx", "csv"):
        raise HTTPException(status_code=400, detail="Format ekspor harus 'xlsx' atau 'csv'.")

    eff_date = opname_date or date.today()
    templates = await list_opname_division_templates(db)
    overview = await list_inventory_stock_overview(db, only_stocked=True)
    all_items = overview["items"]

    sections: list[tuple[dict[str, Any], list[dict[str, Any]]]] = []
    if template_id == "all_divisions":
        specific_templates = [t for t in templates if t.get("categories")]
        assigned_cats: set[str] = set()
        target_templates = specific_templates if specific_templates else templates
        for tpl in target_templates:
            cat_set = {c.lower() for c in (tpl.get("categories") or [])}
            assigned_cats.update(cat_set)
            matched = [
                it for it in all_items if (not cat_set or (it.get("category") or "").strip().lower() in cat_set)
            ]
            sections.append((tpl, matched))
        if specific_templates:
            leftover = [
                it for it in all_items if (it.get("category") or "").strip().lower() not in assigned_cats
            ]
            if leftover:
                sections.append(
                    (
                        {
                            "id": "lainnya",
                            "name": "Kategori Lainnya",
                            "default_staff": "Staf Gudang",
                            "schedule_hint": "Bulanan",
                            "categories": [],
                        },
                        leftover,
                    )
                )
    else:
        tpl = next((t for t in templates if t["id"] == template_id), None)
        if not tpl:
            raise HTTPException(status_code=404, detail=f"Template divisi '{template_id}' tidak ditemukan.")
        cat_set = {c.lower() for c in (tpl.get("categories") or [])}
        matched = [
            it for it in all_items if (not cat_set or (it.get("category") or "").strip().lower() in cat_set)
        ]
        sections.append((tpl, matched))

    headers = [
        "ID Item",
        "Divisi",
        "Kategori",
        "Nama Bahan Baku",
        "Alias",
        "Satuan Hitung",
        "Satuan Beli",
        "Saldo Sistem",
        "Qty Fisik",
        "Catatan Fisik",
    ]
    safe_slug = re.sub(r"[^a-z0-9_-]+", "_", template_id.lower()).strip("_") or "opname"

    if fmt_clean == "csv":
        buf = io.StringIO()
        writer = csv.writer(buf)
        writer.writerow(headers)
        for tpl, matched in sections:
            for it in matched:
                sys_val: Any = "-" if blind_mode else round(float(it["qty_base"]), 4)
                writer.writerow(
                    [
                        it["master_item_id"],
                        tpl["name"],
                        it["category"],
                        it["item_name"],
                        it.get("aliases") or "",
                        it["base_unit"],
                        it["satuan_beli"],
                        sys_val,
                        "",
                        "",
                    ]
                )
        payload_bytes = ("\ufeff" + buf.getvalue()).encode("utf-8")
        filename = f"template_opname_{safe_slug}_{eff_date.isoformat()}.csv"
        return payload_bytes, "text/csv; charset=utf-8", filename

    wb = openpyxl.Workbook()
    default_ws = wb.active
    used_titles: set[str] = set()

    header_fill = PatternFill(start_color="0F6B4E", end_color="0F6B4E", fill_type="solid")
    header_font = Font(name="Calibri", size=11, bold=True, color="FFFFFF")
    title_font = Font(name="Calibri", size=13, bold=True, color="181C24")
    meta_font = Font(name="Calibri", size=10, color="575D6B")
    body_font = Font(name="Calibri", size=10, color="181C24")
    editable_fill = PatternFill(start_color="FFFDF0", end_color="FFFDF0", fill_type="solid")
    thin_side = Side(style="thin", color="D5CFC2")
    cell_border = Border(left=thin_side, right=thin_side, top=thin_side, bottom=thin_side)

    created_sheets = 0
    for tpl, matched in sections:
        ws_title = _sanitize_excel_sheet_title(tpl["name"], used_titles)
        ws = default_ws if created_sheets == 0 else wb.create_sheet(title=ws_title)
        ws.title = ws_title
        created_sheets += 1

        pic_name = (staff_name or "").strip() or tpl.get("default_staff") or "-"
        ws["A1"] = "LEMBAR HITUNG OPNAME STOK BAHAN BAKU - CATATAN KERJA"
        ws["A1"].font = title_font
        ws["A2"] = f"Divisi: {tpl['name']} | Tanggal Opname: {eff_date.isoformat()} | Petugas / Staff: {pic_name}"
        ws["A2"].font = meta_font
        ws["A3"] = (
            "Petunjuk: Isi angka hasil hitung fisik pada kolom 'Qty Fisik'. "
            "Kosongkan baris yang tidak dihitung, atau isi 0 jika stok fisik habis."
        )
        ws["A3"].font = meta_font

        header_row_idx = 5
        for col_idx, col_name in enumerate(headers, start=1):
            c = ws.cell(row=header_row_idx, column=col_idx, value=col_name)
            c.fill = header_fill
            c.font = header_font
            c.border = cell_border
            c.alignment = Alignment(
                horizontal="right" if col_name in ("Saldo Sistem", "Qty Fisik") else "left",
                vertical="center",
            )

        for row_offset, it in enumerate(matched, start=1):
            r_idx = header_row_idx + row_offset
            sys_val_cell: Any = "-" if blind_mode else round(float(it["qty_base"]), 4)
            row_vals = [
                it["master_item_id"],
                tpl["name"],
                it["category"],
                it["item_name"],
                it.get("aliases") or "",
                it["base_unit"],
                it["satuan_beli"],
                sys_val_cell,
                "",
                "",
            ]
            for col_idx, val in enumerate(row_vals, start=1):
                c = ws.cell(row=r_idx, column=col_idx, value=val)
                c.font = body_font
                c.border = cell_border
                if col_idx in (9, 10):
                    c.fill = editable_fill
                if col_idx in (8, 9):
                    c.alignment = Alignment(horizontal="right", vertical="center")
                else:
                    c.alignment = Alignment(horizontal="left", vertical="center")

        ws.freeze_panes = "A6"
        col_widths = [10, 24, 18, 36, 22, 14, 14, 14, 14, 28]
        for idx, width in enumerate(col_widths, start=1):
            ws.column_dimensions[get_column_letter(idx)].width = width

    out = io.BytesIO()
    wb.save(out)
    filename = f"template_opname_{safe_slug}_{eff_date.isoformat()}.xlsx"
    return (
        out.getvalue(),
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        filename,
    )


def _parse_numeric_cell(raw: Any) -> float | None:
    if raw is None:
        return None
    if isinstance(raw, (int, float)):
        if math.isnan(float(raw)):
            return None
        return float(raw)
    txt = str(raw).strip()
    if not txt or txt in ("-", "N/A", "na"):
        return None
    # Tangani format desimal koma Indonesia atau pemisah ribuan
    cleaned = re.sub(r"\s+", "", txt)
    if "," in cleaned and "." in cleaned:
        if cleaned.rfind(",") > cleaned.rfind("."):
            cleaned = cleaned.replace(".", "").replace(",", ".")
        else:
            cleaned = cleaned.replace(",", "")
    elif "," in cleaned:
        parts = cleaned.split(",")
        if len(parts) == 2 and len(parts[1]) <= 4:
            cleaned = cleaned.replace(",", ".")
        else:
            cleaned = cleaned.replace(",", "")
    try:
        return float(cleaned)
    except ValueError:
        return None


async def parse_opname_template_upload(
    db: AsyncSession,
    *,
    content: bytes,
    filename: str,
) -> dict[str, Any]:
    """Parse file Excel (.xlsx) atau CSV hasil opname fisik divisi menjadi daftar baris siap Review & Simpan."""
    clean_name = (filename or "").strip().lower()
    raw_tables: list[tuple[str, list[list[Any]]]] = []

    if clean_name.endswith(".xlsx"):
        try:
            wb = openpyxl.load_workbook(io.BytesIO(content), data_only=True)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"File Excel tidak dapat dibaca: {exc}")
        for ws in wb.worksheets:
            rows = [list(r) for r in ws.iter_rows(values_only=True)]
            if rows:
                raw_tables.append((ws.title, rows))
    elif clean_name.endswith(".csv"):
        try:
            text = content.decode("utf-8-sig")
        except UnicodeDecodeError:
            text = content.decode("latin-1", errors="replace")
        delim = ","
        first_lines = "\n".join(text.splitlines()[:5])
        if ";" in first_lines and first_lines.count(";") >= first_lines.count(","):
            delim = ";"
        reader = csv.reader(io.StringIO(text), delimiter=delim)
        rows = list(reader)
        if rows:
            raw_tables.append(("CSV", rows))
    else:
        raise HTTPException(status_code=400, detail="Format file harus .xlsx atau .csv.")

    all_masters_res = await db.execute(select(MasterItem).options(selectinload(MasterItem.packagings)))
    all_masters = list(all_masters_res.scalars().all())
    by_id: dict[int, MasterItem] = {m.id: m for m in all_masters}
    by_name: dict[str, MasterItem] = {m.item_name.strip().lower(): m for m in all_masters if m.item_name}

    id_aliases = {"id item", "master_item_id", "kode item", "id"}
    name_aliases = {"nama bahan baku", "nama bahan", "item_name", "nama item", "bahan"}
    qty_aliases = {"qty fisik", "fisik", "physical_qty", "jumlah fisik", "hasil hitung"}
    unit_aliases = {"satuan hitung", "satuan", "unit", "satuan dasar"}
    notes_aliases = {"catatan fisik", "catatan", "notes", "keterangan"}

    def _find_col(col_map: dict[str, int], aliases: set[str]) -> int | None:
        for alias in aliases:
            if alias in col_map:
                return col_map[alias]
        return None

    deduped_lines: dict[int, dict[str, Any]] = {}
    skipped_blank_count = 0
    unmatched_rows: list[dict[str, Any]] = []
    errors: list[str] = []
    found_valid_header = False

    for sheet_name, rows in raw_tables:
        header_idx: int | None = None
        col_map: dict[str, int] = {}
        for r_idx, row in enumerate(rows[:20]):
            normalized = {
                str(cell).strip().lower(): c_idx
                for c_idx, cell in enumerate(row)
                if cell is not None and str(cell).strip()
            }
            has_qty = any(a in normalized for a in qty_aliases)
            has_identity = any(a in normalized for a in id_aliases | name_aliases)
            if has_qty and has_identity:
                header_idx = r_idx
                col_map = normalized
                found_valid_header = True
                break

        if header_idx is None:
            continue

        c_id = _find_col(col_map, id_aliases)
        c_name = _find_col(col_map, name_aliases)
        c_qty = _find_col(col_map, qty_aliases)
        c_unit = _find_col(col_map, unit_aliases)
        c_notes = _find_col(col_map, notes_aliases)

        for r_idx, row in enumerate(rows[header_idx + 1 :], start=header_idx + 2):
            def _cell(ci: int | None) -> Any:
                if ci is None or ci >= len(row):
                    return None
                return row[ci]

            raw_id = _cell(c_id)
            raw_name = str(_cell(c_name) or "").strip()
            raw_qty = _cell(c_qty)

            if raw_id is None and not raw_name and (raw_qty is None or str(raw_qty).strip() == ""):
                continue

            if raw_qty is None or str(raw_qty).strip() == "":
                skipped_blank_count += 1
                continue

            qty_val = _parse_numeric_cell(raw_qty)
            if qty_val is None:
                errors.append(f"Sheet '{sheet_name}' baris {r_idx}: Qty Fisik '{raw_qty}' bukan angka valid.")
                continue
            if qty_val < 0:
                errors.append(f"Sheet '{sheet_name}' baris {r_idx}: Qty Fisik tidak boleh negatif ({qty_val}).")
                continue

            mi: MasterItem | None = None
            if raw_id is not None and str(raw_id).strip() != "":
                try:
                    mi = by_id.get(int(float(str(raw_id).strip())))
                except ValueError:
                    mi = None
            if mi is None and raw_name:
                mi = by_name.get(raw_name.lower())

            if mi is None:
                unmatched_rows.append(
                    {
                        "sheet": sheet_name,
                        "row": r_idx,
                        "raw_id": str(raw_id or ""),
                        "item_name": raw_name or "-",
                    }
                )
                continue

            pos = await get_item_stock_position(db, mi.id)
            base_unit = pos["base_unit"]
            raw_unit = str(_cell(c_unit) or "").strip() or base_unit
            if qty_val == 0:
                phys_base = Decimal("0")
            else:
                phys_base, base_unit, warn = convert_qty_to_master_base(mi, qty_val, raw_unit)
                if phys_base is None:
                    errors.append(f"Sheet '{sheet_name}' baris {r_idx} ({mi.item_name}): {warn or 'gagal konversi satuan'}.")
                    continue

            expected_qty = pos["qty_base"]
            avg_cost = pos["avg_cost_base"]
            variance_qty = (phys_base - expected_qty).quantize(Decimal("0.0001"))
            variance_val = (variance_qty * avg_cost).quantize(Decimal("0.01"))
            is_anom = is_material_extreme_variance(expected_qty, phys_base, variance_qty, variance_val)
            notes_val = str(_cell(c_notes) or "").strip()

            deduped_lines[mi.id] = {
                "master_item_id": mi.id,
                "item_name": mi.item_name,
                "category": mi.category,
                "base_unit": base_unit,
                "expected_qty": float(expected_qty),
                "physical_qty": float(phys_base),
                "variance_qty": float(variance_qty),
                "is_anomaly": bool(is_anom),
                "notes": notes_val,
            }

    if not found_valid_header:
        raise HTTPException(
            status_code=400,
            detail="Header kolom 'Nama Bahan Baku' / 'ID Item' dan 'Qty Fisik' tidak ditemukan pada file.",
        )

    parsed_lines = list(deduped_lines.values())
    return {
        "parsed_lines": parsed_lines,
        "matched_count": len(parsed_lines),
        "skipped_blank_count": skipped_blank_count,
        "unmatched_rows": unmatched_rows,
        "errors": errors,
    }
