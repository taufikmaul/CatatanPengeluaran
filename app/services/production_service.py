"""
app/services/production_service.py - Service inti Catatan Produksi, Auto-Deduct Cake Stock,
Pemantauan Reject, Komparasi POS, dan Estimasi Pemakaian Bahan Baku Teoritis.
"""
from __future__ import annotations

import csv
import io
from collections import defaultdict
from datetime import date, datetime, timedelta
from decimal import Decimal
from typing import Any

from fastapi import HTTPException
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.models.expense import Expense
from app.models.incoming_transaction import IncomingTransaction, IncomingTransactionItem
from app.models.menu_product import MenuIngredient, MenuProduct
from app.models.production import (
    BaseCakeStockLedger,
    CustomCakeBaseMapping,
    ProductionBatch,
    ProductionEntry,
)
from app.services.expense_service import record_expense_log
from app.services.general_reports_service import resolve_period, safe_pct
from app.services.menu_product_service import (
    build_master_price_history_map,
    load_all_menus_graph,
    resolve_all_menu_financials,
)
from app.services.production_catalog_service import (
    normalize_size_label,
    normalize_token,
)

VALID_STREAMS = {"cake_stock", "cake_ready", "custom", "batch_pastry"}
VALID_SOURCE_CHANNELS = {
    "telegram_text",
    "telegram_voice",
    "telegram_photo",
    "web_quick",
    "web_smart_paste",
    "excel_import",
}
VALID_LEDGER_TYPES = {
    "production_in",
    "consumption",
    "opening_balance",
    "stock_adjustment",
    "reversal",
}
LEGACY_CUSTOM_SIZE = "Legacy (Tanpa Ukuran)"
LOW_STOCK_THRESHOLD = Decimal("5")


def _to_dec(val: Any, default: str = "0") -> Decimal:
    if val is None or val == "":
        return Decimal(default)
    return Decimal(str(val))


def _coerce_date(val: Any) -> date:
    if isinstance(val, date) and not isinstance(val, datetime):
        return val
    if isinstance(val, datetime):
        return val.date()
    return date.fromisoformat(str(val)[:10])


def week_of_month(d: date) -> int:
    """Hitung nomor minggu (1..6) mengikuti formula kalender Senin-Minggu di workbook produksi."""
    first_day = date(d.year, d.month, 1)
    first_weekday = first_day.weekday()  # Monday=0 .. Sunday=6
    return ((d.day + first_weekday - 1) // 7) + 1


def serialize_production_entry(entry: ProductionEntry) -> dict[str, Any]:
    menu = getattr(entry, "menu_product", None)
    qty_good = float(entry.qty_good or 0)
    qty_reject = float(entry.qty_reject or 0)
    return {
        "id": entry.id,
        "batch_id": entry.batch_id,
        "production_date": entry.production_date.isoformat() if entry.production_date else None,
        "stream_type": entry.stream_type,
        "menu_product_id": entry.menu_product_id,
        "menu_product_name": menu.name if menu else None,
        "product_name_snapshot": entry.product_name_snapshot,
        "category_snapshot": entry.category_snapshot,
        "flavor": entry.flavor,
        "size_label": entry.size_label,
        "qty_good": qty_good,
        "qty_reject": qty_reject,
        "qty_total": round(qty_good + qty_reject, 2),
        "reject_reason": entry.reject_reason,
        "notes": entry.notes,
        "is_stock_deficit": bool(entry.is_stock_deficit),
        "created_at": entry.created_at.isoformat() if entry.created_at else None,
        "updated_at": entry.updated_at.isoformat() if entry.updated_at else None,
    }


def serialize_production_batch(batch: ProductionBatch) -> dict[str, Any]:
    entries = list(getattr(batch, "entries", []) or [])
    total_good = sum(float(e.qty_good or 0) for e in entries)
    total_reject = sum(float(e.qty_reject or 0) for e in entries)
    return {
        "id": batch.id,
        "production_date": batch.production_date.isoformat() if batch.production_date else None,
        "source_channel": batch.source_channel,
        "performed_by": batch.performed_by,
        "actor": batch.actor,
        "msg_link": batch.msg_link,
        "is_historical_backfill": bool(batch.is_historical_backfill),
        "raw_input_text": batch.raw_input_text,
        "notes": batch.notes,
        "entry_count": len(entries),
        "total_good": round(total_good, 2),
        "total_reject": round(total_reject, 2),
        "has_deficit": any(bool(e.is_stock_deficit) for e in entries),
        "created_at": batch.created_at.isoformat() if batch.created_at else None,
        "updated_at": batch.updated_at.isoformat() if batch.updated_at else None,
        "entries": [serialize_production_entry(e) for e in entries],
    }


async def _get_base_stock_balances(
    db: AsyncSession,
    menu_ids: set[int] | None = None,
) -> dict[int, Decimal]:
    stmt = select(
        BaseCakeStockLedger.base_menu_product_id,
        func.coalesce(func.sum(BaseCakeStockLedger.delta_qty), 0),
    ).group_by(BaseCakeStockLedger.base_menu_product_id)
    if menu_ids:
        stmt = stmt.where(BaseCakeStockLedger.base_menu_product_id.in_(list(menu_ids)))
    res = await db.execute(stmt)
    return {int(mid): _to_dec(total) for mid, total in res.all() if mid is not None}


async def _load_custom_mapping_lookup(
    db: AsyncSession,
) -> dict[tuple[str, str], CustomCakeBaseMapping]:
    res = await db.execute(
        select(CustomCakeBaseMapping).where(CustomCakeBaseMapping.is_active.is_(True))
    )
    return {
        (normalize_token(r.custom_flavor), normalize_token(normalize_size_label(r.size_label) or r.size_label)): r
        for r in res.scalars().all()
    }


async def _load_menus_with_ingredients(db: AsyncSession) -> dict[int, MenuProduct]:
    res = await db.execute(
        select(MenuProduct).options(selectinload(MenuProduct.ingredients))
    )
    return {m.id: m for m in res.scalars().all()}


def _compute_ledger_plan_for_entry(
    *,
    stream_type: str,
    menu_product_id: int | None,
    flavor: str | None,
    size_label: str | None,
    qty_good: Decimal,
    qty_reject: Decimal,
    is_historical_backfill: bool,
    menus_by_id: dict[int, MenuProduct],
    custom_map: dict[tuple[str, str], CustomCakeBaseMapping],
) -> tuple[list[dict[str, Any]], list[str]]:
    """Tentukan mutasi BaseCakeStockLedger untuk satu baris entry produksi."""
    if is_historical_backfill:
        return [], []

    movements: list[dict[str, Any]] = []
    warnings: list[str] = []
    total_processed = qty_good + qty_reject

    if stream_type == "cake_stock":
        if menu_product_id and qty_good > 0:
            movements.append(
                {
                    "base_menu_product_id": menu_product_id,
                    "ledger_type": "production_in",
                    "delta_qty": qty_good,
                }
            )
        elif not menu_product_id:
            warnings.append("unmapped_cake_stock")
        return movements, warnings

    if stream_type in ("cake_ready", "batch_pastry"):
        if not menu_product_id:
            if stream_type == "cake_ready":
                warnings.append("unmapped_cake_ready")
            return movements, warnings

        menu = menus_by_id.get(menu_product_id)
        if not menu:
            warnings.append("menu_not_found")
            return movements, warnings

        sub_ings = [ing for ing in (menu.ingredients or []) if ing.sub_menu_id is not None]
        if not sub_ings:
            if stream_type == "cake_ready":
                warnings.append("missing_base_mapping")
            return movements, warnings

        for ing in sub_ings:
            sub_menu = menus_by_id.get(int(ing.sub_menu_id))
            if not sub_menu or sub_menu.item_type != "prepared":
                continue
            consume_qty = (total_processed * _to_dec(ing.qty, "1")).quantize(Decimal("0.01"))
            if consume_qty > 0:
                movements.append(
                    {
                        "base_menu_product_id": sub_menu.id,
                        "ledger_type": "consumption",
                        "delta_qty": -consume_qty,
                    }
                )
        return movements, warnings

    if stream_type == "custom":
        if not size_label or size_label == LEGACY_CUSTOM_SIZE:
            warnings.append("missing_custom_size")
            return movements, warnings
        norm_size = normalize_size_label(size_label) or size_label
        mapping = custom_map.get((normalize_token(flavor), normalize_token(norm_size)))
        if not mapping:
            warnings.append("missing_custom_base_mapping")
            return movements, warnings

        consume_qty = (total_processed * _to_dec(mapping.qty_per_unit, "1")).quantize(
            Decimal("0.01")
        )
        if consume_qty > 0:
            movements.append(
                {
                    "base_menu_product_id": mapping.base_menu_product_id,
                    "ledger_type": "consumption",
                    "delta_qty": -consume_qty,
                }
            )
        return movements, warnings

    return movements, warnings


def _validate_entry_payload(
    item: dict[str, Any],
    *,
    is_historical_backfill: bool,
) -> tuple[str, Decimal, Decimal, str | None, str | None]:
    stream_type = str(item.get("stream_type") or "").strip().lower()
    if stream_type not in VALID_STREAMS:
        raise HTTPException(
            status_code=400,
            detail=f"stream_type '{stream_type}' tidak valid. Pilih: {sorted(VALID_STREAMS)}.",
        )

    qty_good = _to_dec(item.get("qty_good"), "0")
    qty_reject = _to_dec(item.get("qty_reject"), "0")
    if qty_good < 0 or qty_reject < 0:
        raise HTTPException(status_code=400, detail="qty_good dan qty_reject tidak boleh negatif.")
    if qty_good + qty_reject <= 0:
        raise HTTPException(
            status_code=400,
            detail="Minimal salah satu qty_good atau qty_reject harus lebih dari 0.",
        )

    flavor = (item.get("flavor") or "").strip() or None
    raw_size = (item.get("size_label") or "").strip() or None
    if raw_size and raw_size != LEGACY_CUSTOM_SIZE:
        size_label = normalize_size_label(raw_size)
    else:
        size_label = raw_size

    if stream_type == "custom" and not is_historical_backfill:
        if not flavor or not size_label:
            raise HTTPException(
                status_code=400,
                detail="Produksi Custom wajib menyertakan rasa (flavor) dan ukuran loyang (size_label).",
            )

    return stream_type, qty_good, qty_reject, flavor, size_label


async def create_production_batch(
    db: AsyncSession,
    payload: dict[str, Any],
    *,
    actor: str = "system",
) -> dict[str, Any]:
    """Simpan satu batch produksi beserta seluruh baris entry dan mutasi Cake Stock atomik."""
    raw_entries = payload.get("entries") or []
    if not raw_entries:
        raise HTTPException(status_code=400, detail="Minimal satu baris produksi wajib diisi.")

    prod_date = _coerce_date(payload.get("production_date") or date.today())
    source_channel = str(payload.get("source_channel") or "web_quick").strip().lower()
    if source_channel not in VALID_SOURCE_CHANNELS:
        source_channel = "web_quick"
    is_historical_backfill = bool(payload.get("is_historical_backfill", False))

    menus_by_id = await _load_menus_with_ingredients(db)
    menus_by_name = {normalize_token(m.name): m for m in menus_by_id.values()}
    from app.models.storefront_opname import StorefrontSku

    sku_rows = (
        await db.execute(
            select(StorefrontSku).where(StorefrontSku.menu_product_id.is_not(None))
        )
    ).scalars().all()
    menu_by_sku_key: dict[str, MenuProduct] = {}
    for s in sku_rows:
        m_linked = menus_by_id.get(int(s.menu_product_id)) if s.menu_product_id else None
        if m_linked:
            menu_by_sku_key.setdefault(normalize_token(s.name), m_linked)
            if s.code:
                menu_by_sku_key.setdefault(normalize_token(s.code), m_linked)

    custom_map = await _load_custom_mapping_lookup(db)
    running_balances = await _get_base_stock_balances(db)

    batch = ProductionBatch(
        production_date=prod_date,
        source_channel=source_channel,
        performed_by=(payload.get("performed_by") or "").strip() or None,
        actor=actor,
        msg_link=(payload.get("msg_link") or "").strip() or None,
        is_historical_backfill=is_historical_backfill,
        raw_input_text=(payload.get("raw_input_text") or "").strip() or None,
        notes=(payload.get("notes") or "").strip() or None,
    )
    db.add(batch)
    await db.flush()

    deficit_items: list[dict[str, Any]] = []
    material_deficits: list[dict[str, Any]] = []
    warning_items: list[dict[str, Any]] = []

    for item in raw_entries:
        stream_type, qty_good, qty_reject, flavor, size_label = _validate_entry_payload(
            item, is_historical_backfill=is_historical_backfill
        )

        menu_id = item.get("menu_product_id")
        menu_obj = menus_by_id.get(int(menu_id)) if menu_id is not None else None
        product_name = (item.get("product_name_snapshot") or item.get("product_name") or "").strip()
        if not menu_obj and product_name:
            norm_p = normalize_token(product_name)
            menu_obj = menus_by_name.get(norm_p) or menu_by_sku_key.get(norm_p)

        if menu_obj:
            menu_id = menu_obj.id
            if not product_name:
                product_name = menu_obj.name
            flavor = flavor or menu_obj.base_flavor
            size_label = size_label or menu_obj.cake_size
            category_snap = (
                (item.get("category_snapshot") or item.get("category") or "").strip()
                or menu_obj.category
            )
        else:
            menu_id = None
            if not product_name:
                if stream_type == "custom":
                    product_name = f"Custom - {flavor} ({size_label})"
                else:
                    raise HTTPException(status_code=400, detail="Nama produk wajib diisi.")
            category_snap = (
                (item.get("category_snapshot") or item.get("category") or "").strip()
                or ("Custom" if stream_type == "custom" else None)
            )

        movements, entry_warnings = _compute_ledger_plan_for_entry(
            stream_type=stream_type,
            menu_product_id=menu_id,
            flavor=flavor,
            size_label=size_label,
            qty_good=qty_good,
            qty_reject=qty_reject,
            is_historical_backfill=is_historical_backfill,
            menus_by_id=menus_by_id,
            custom_map=custom_map,
        )

        entry = ProductionEntry(
            batch_id=batch.id,
            production_date=prod_date,
            stream_type=stream_type,
            menu_product_id=menu_id,
            product_name_snapshot=product_name,
            category_snapshot=category_snap,
            flavor=flavor,
            size_label=size_label,
            qty_good=qty_good,
            qty_reject=qty_reject,
            reject_reason=(item.get("reject_reason") or "").strip() or None,
            notes=(item.get("notes") or "").strip() or None,
            is_stock_deficit=False,
        )
        db.add(entry)
        await db.flush()

        for mv in movements:
            base_id = int(mv["base_menu_product_id"])
            delta = _to_dec(mv["delta_qty"])
            next_bal = running_balances.get(base_id, Decimal("0")) + delta
            running_balances[base_id] = next_bal
            if next_bal < 0:
                entry.is_stock_deficit = True
                base_menu = menus_by_id.get(base_id)
                deficit_items.append(
                    {
                        "entry_id": entry.id,
                        "product_name": product_name,
                        "base_menu_product_id": base_id,
                        "base_menu_name": base_menu.name if base_menu else f"Base #{base_id}",
                        "projected_balance": float(next_bal),
                    }
                )

            db.add(
                BaseCakeStockLedger(
                    base_menu_product_id=base_id,
                    production_entry_id=entry.id,
                    movement_date=prod_date,
                    ledger_type=mv["ledger_type"],
                    delta_qty=delta,
                    notes=f"{stream_type}: {product_name}",
                    actor=actor,
                )
            )

        if not is_historical_backfill:
            from app.services.inventory_service import sync_production_entry_consumption
            mat_res = await sync_production_entry_consumption(
                db,
                entry,
                is_historical_backfill=is_historical_backfill,
                menus_by_id=menus_by_id,
                actor=actor,
            )
            if mat_res.get("material_deficits"):
                material_deficits.extend(mat_res["material_deficits"])
            if mat_res.get("warnings"):
                entry_warnings.extend(mat_res["warnings"])

        if entry_warnings:
            warning_items.append(
                {
                    "entry_id": entry.id,
                    "product_name": product_name,
                    "warnings": entry_warnings,
                }
            )

    await db.flush()
    if not is_historical_backfill:
        from app.services.storefront_opname_service import sync_opname_in_qty_from_production

        await sync_opname_in_qty_from_production(db, prod_date)

    await record_expense_log(
        db,
        expense_id=None,
        entity_type="production_batch",
        entity_id=batch.id,
        action="PRODUCTION_CREATE",
        actor=actor,
        details={
            "batch_id": batch.id,
            "production_date": prod_date.isoformat(),
            "source_channel": source_channel,
            "entry_count": len(raw_entries),
            "deficit_count": len(deficit_items),
        },
    )
    await db.flush()

    res = await db.execute(
        select(ProductionBatch)
        .options(selectinload(ProductionBatch.entries).selectinload(ProductionEntry.menu_product))
        .where(ProductionBatch.id == batch.id)
        .execution_options(populate_existing=True)
    )
    loaded_batch = res.scalar_one()
    return {
        "batch": serialize_production_batch(loaded_batch),
        "deficit_items": deficit_items,
        "material_deficits": material_deficits,
        "warnings": warning_items,
    }


async def update_production_entry(
    db: AsyncSession,
    entry_id: int,
    payload: dict[str, Any],
    *,
    actor: str = "system",
) -> dict[str, Any]:
    """Update baris produksi dan hitung ulang mutasi BaseCakeStockLedger secara atomik."""
    res = await db.execute(
        select(ProductionEntry)
        .options(
            selectinload(ProductionEntry.batch),
            selectinload(ProductionEntry.menu_product),
        )
        .where(ProductionEntry.id == entry_id)
    )
    entry = res.scalar_one_or_none()
    if not entry:
        raise HTTPException(status_code=404, detail="Catatan produksi tidak ditemukan.")

    batch = entry.batch
    is_historical_backfill = bool(batch.is_historical_backfill) if batch else False

    before_snapshot = serialize_production_entry(entry)
    old_prod_date = entry.production_date

    candidate = {
        "stream_type": payload.get("stream_type", entry.stream_type),
        "qty_good": payload.get("qty_good", entry.qty_good),
        "qty_reject": payload.get("qty_reject", entry.qty_reject),
        "flavor": payload.get("flavor", entry.flavor),
        "size_label": payload.get("size_label", entry.size_label),
    }
    stream_type, qty_good, qty_reject, flavor, size_label = _validate_entry_payload(
        candidate, is_historical_backfill=is_historical_backfill
    )

    if "production_date" in payload and payload["production_date"] is not None:
        entry.production_date = _coerce_date(payload["production_date"])
    if "menu_product_id" in payload:
        entry.menu_product_id = payload["menu_product_id"]
    if "product_name_snapshot" in payload and payload["product_name_snapshot"]:
        entry.product_name_snapshot = str(payload["product_name_snapshot"]).strip()
    if "category_snapshot" in payload:
        entry.category_snapshot = (payload["category_snapshot"] or "").strip() or None
    if "reject_reason" in payload:
        entry.reject_reason = (payload["reject_reason"] or "").strip() or None
    if "notes" in payload:
        entry.notes = (payload["notes"] or "").strip() or None

    entry.stream_type = stream_type
    entry.qty_good = qty_good
    entry.qty_reject = qty_reject
    entry.flavor = flavor
    entry.size_label = size_label

    # Bersihkan ledger lama entry ini, lalu hitung saldo & buat ledger baru dalam transaksi yang sama
    await db.execute(
        delete(BaseCakeStockLedger).where(
            BaseCakeStockLedger.production_entry_id == entry.id
        )
    )
    await db.flush()

    menus_by_id = await _load_menus_with_ingredients(db)
    custom_map = await _load_custom_mapping_lookup(db)
    running_balances = await _get_base_stock_balances(db)

    movements, warnings = _compute_ledger_plan_for_entry(
        stream_type=entry.stream_type,
        menu_product_id=entry.menu_product_id,
        flavor=entry.flavor,
        size_label=entry.size_label,
        qty_good=qty_good,
        qty_reject=qty_reject,
        is_historical_backfill=is_historical_backfill,
        menus_by_id=menus_by_id,
        custom_map=custom_map,
    )

    entry.is_stock_deficit = False
    deficit_items: list[dict[str, Any]] = []
    for mv in movements:
        base_id = int(mv["base_menu_product_id"])
        delta = _to_dec(mv["delta_qty"])
        next_bal = running_balances.get(base_id, Decimal("0")) + delta
        running_balances[base_id] = next_bal
        if next_bal < 0:
            entry.is_stock_deficit = True
            base_menu = menus_by_id.get(base_id)
            deficit_items.append(
                {
                    "entry_id": entry.id,
                    "base_menu_product_id": base_id,
                    "base_menu_name": base_menu.name if base_menu else f"Base #{base_id}",
                    "projected_balance": float(next_bal),
                }
            )
        db.add(
            BaseCakeStockLedger(
                base_menu_product_id=base_id,
                production_entry_id=entry.id,
                movement_date=entry.production_date,
                ledger_type=mv["ledger_type"],
                delta_qty=delta,
                notes=f"Update {entry.stream_type}: {entry.product_name_snapshot}",
                actor=actor,
            )
        )

    await db.flush()
    from app.services.inventory_service import sync_production_entry_consumption
    mat_res = await sync_production_entry_consumption(
        db,
        entry,
        is_historical_backfill=is_historical_backfill,
        menus_by_id=menus_by_id,
        actor=actor,
    )
    if mat_res.get("warnings"):
        warnings.extend(mat_res["warnings"])

    await record_expense_log(
        db,
        expense_id=None,
        entity_type="production_entry",
        entity_id=entry.id,
        action="PRODUCTION_UPDATE",
        actor=actor,
        details={
            "before": before_snapshot,
            "after": serialize_production_entry(entry),
        },
    )
    await db.flush()
    if not is_historical_backfill:
        from app.services.storefront_opname_service import sync_opname_in_qty_from_production

        await sync_opname_in_qty_from_production(db, entry.production_date)
        if old_prod_date != entry.production_date:
            await sync_opname_in_qty_from_production(db, old_prod_date)

    return {
        "entry": serialize_production_entry(entry),
        "deficit_items": deficit_items,
        "material_deficits": mat_res.get("material_deficits", []),
        "warnings": warnings,
    }


async def delete_production_entry(
    db: AsyncSession,
    entry_id: int,
    *,
    actor: str = "system",
) -> bool:
    """Hapus baris produksi (otomatis menghapus mutasi ledger via cascade) dengan audit trail."""
    res = await db.execute(
        select(ProductionEntry)
        .options(selectinload(ProductionEntry.batch))
        .where(ProductionEntry.id == entry_id)
    )
    entry = res.scalar_one_or_none()
    if not entry:
        return False

    snap = serialize_production_entry(entry)
    batch_id = entry.batch_id
    prod_date = entry.production_date
    is_historical_backfill = bool(entry.batch.is_historical_backfill) if entry.batch else False

    await record_expense_log(
        db,
        expense_id=None,
        entity_type="production_entry",
        entity_id=entry.id,
        action="PRODUCTION_DELETE",
        actor=actor,
        details={"deleted_entry": snap},
    )
    from app.services.inventory_service import reverse_movements_by_ref
    await reverse_movements_by_ref(
        db,
        ref_type="production_entry",
        ref_id=entry.id,
        reversal_date=entry.production_date,
        actor=actor,
        reason=f"Hapus produksi #{entry.id}",
    )
    await db.delete(entry)
    await db.flush()

    rem_res = await db.execute(
        select(func.count(ProductionEntry.id)).where(ProductionEntry.batch_id == batch_id)
    )
    if (rem_res.scalar() or 0) == 0:
        batch = await db.get(ProductionBatch, batch_id)
        if batch:
            await db.delete(batch)
            await db.flush()

    if not is_historical_backfill:
        from app.services.storefront_opname_service import sync_opname_in_qty_from_production

        await sync_opname_in_qty_from_production(db, prod_date)

    return True


async def list_production_entries(
    db: AsyncSession,
    *,
    start_date: date | None = None,
    end_date: date | None = None,
    stream_type: str | None = None,
    search: str | None = None,
    only_reject: bool = False,
    limit: int = 300,
) -> list[dict[str, Any]]:
    stmt = (
        select(ProductionEntry)
        .options(selectinload(ProductionEntry.menu_product), selectinload(ProductionEntry.batch))
        .order_by(ProductionEntry.production_date.desc(), ProductionEntry.id.desc())
        .limit(max(1, min(limit, 1000)))
    )
    if start_date:
        stmt = stmt.where(ProductionEntry.production_date >= start_date)
    if end_date:
        stmt = stmt.where(ProductionEntry.production_date <= end_date)
    if stream_type and stream_type != "all":
        stmt = stmt.where(ProductionEntry.stream_type == stream_type)
    if only_reject:
        stmt = stmt.where(ProductionEntry.qty_reject > 0)
    if search and search.strip():
        q = f"%{search.strip()}%"
        stmt = stmt.where(
            ProductionEntry.product_name_snapshot.ilike(q)
            | ProductionEntry.flavor.ilike(q)
            | ProductionEntry.category_snapshot.ilike(q)
        )

    res = await db.execute(stmt)
    rows = []
    for entry in res.scalars().all():
        item = serialize_production_entry(entry)
        batch = getattr(entry, "batch", None)
        item["source_channel"] = batch.source_channel if batch else None
        item["performed_by"] = batch.performed_by if batch else None
        item["actor"] = batch.actor if batch else None
        item["msg_link"] = batch.msg_link if batch else None
        item["is_historical_backfill"] = bool(batch.is_historical_backfill) if batch else False
        rows.append(item)
    return rows


async def list_production_batches(
    db: AsyncSession,
    *,
    start_date: date | None = None,
    end_date: date | None = None,
    limit: int = 100,
) -> list[dict[str, Any]]:
    stmt = (
        select(ProductionBatch)
        .options(selectinload(ProductionBatch.entries).selectinload(ProductionEntry.menu_product))
        .order_by(ProductionBatch.production_date.desc(), ProductionBatch.id.desc())
        .limit(max(1, min(limit, 300)))
    )
    if start_date:
        stmt = stmt.where(ProductionBatch.production_date >= start_date)
    if end_date:
        stmt = stmt.where(ProductionBatch.production_date <= end_date)
    res = await db.execute(stmt)
    return [serialize_production_batch(b) for b in res.scalars().all()]


async def get_yesterday_pattern(
    db: AsyncSession,
    target_date: date | None = None,
) -> dict[str, Any]:
    """Ambil pola produksi dari tanggal produksi terakhir sebelum target_date."""
    ref_date = target_date or date.today()
    latest_date_res = await db.execute(
        select(func.max(ProductionEntry.production_date)).where(
            ProductionEntry.production_date < ref_date
        )
    )
    prev_date = latest_date_res.scalar_one_or_none()
    if not prev_date:
        return {"source_date": None, "entries": []}

    entries_res = await db.execute(
        select(ProductionEntry)
        .where(ProductionEntry.production_date == prev_date)
        .order_by(ProductionEntry.stream_type.asc(), ProductionEntry.id.asc())
    )
    grouped: dict[tuple[str, int | None, str, str | None, str | None], dict[str, Any]] = {}
    for e in entries_res.scalars().all():
        key = (
            e.stream_type,
            e.menu_product_id,
            e.product_name_snapshot,
            e.flavor,
            e.size_label,
        )
        if key not in grouped:
            grouped[key] = {
                "stream_type": e.stream_type,
                "menu_product_id": e.menu_product_id,
                "product_name_snapshot": e.product_name_snapshot,
                "category_snapshot": e.category_snapshot,
                "flavor": e.flavor,
                "size_label": e.size_label,
                "qty_good": 0.0,
                "qty_reject": 0.0,
            }
        grouped[key]["qty_good"] += float(e.qty_good or 0)

    return {
        "source_date": prev_date.isoformat(),
        "entries": list(grouped.values()),
    }


async def get_base_cake_stock_status(
    db: AsyncSession,
    *,
    flavor_filter: str | None = None,
    status_filter: str | None = None,
) -> dict[str, Any]:
    """Hitung saldo live Cake Stock per rasa & ukuran dari tabel base_cake_stock_ledger."""
    menu_stmt = (
        select(MenuProduct)
        .where(MenuProduct.item_type == "prepared", MenuProduct.is_active.is_(True))
        .order_by(MenuProduct.base_flavor.asc(), MenuProduct.name.asc())
    )
    if flavor_filter and flavor_filter != "all":
        menu_stmt = menu_stmt.where(MenuProduct.base_flavor.ilike(flavor_filter))
    menus = (await db.execute(menu_stmt)).scalars().all()

    ledger_res = await db.execute(
        select(
            BaseCakeStockLedger.base_menu_product_id,
            BaseCakeStockLedger.ledger_type,
            func.coalesce(func.sum(BaseCakeStockLedger.delta_qty), 0),
        ).group_by(BaseCakeStockLedger.base_menu_product_id, BaseCakeStockLedger.ledger_type)
    )
    agg: dict[int, dict[str, Decimal]] = defaultdict(lambda: defaultdict(Decimal))
    for mid, ltype, total in ledger_res.all():
        if mid is not None:
            agg[int(mid)][str(ltype)] += _to_dec(total)

    items: list[dict[str, Any]] = []
    deficit_count = 0
    low_count = 0
    total_available = Decimal("0")

    for m in menus:
        buckets = agg.get(m.id, {})
        opening = buckets.get("opening_balance", Decimal("0"))
        produced = buckets.get("production_in", Decimal("0"))
        consumed = abs(buckets.get("consumption", Decimal("0")))
        adjustment = buckets.get("stock_adjustment", Decimal("0")) + buckets.get(
            "reversal", Decimal("0")
        )
        current_stock = sum(buckets.values(), Decimal("0"))

        if current_stock < 0:
            stock_status = "deficit"
            deficit_count += 1
        elif current_stock <= LOW_STOCK_THRESHOLD:
            stock_status = "low"
            low_count += 1
        else:
            stock_status = "ok"

        total_available += current_stock
        if status_filter and status_filter != "all" and stock_status != status_filter:
            continue

        items.append(
            {
                "base_menu_product_id": m.id,
                "name": m.name,
                "category": m.category,
                "base_flavor": m.base_flavor or m.product_group or "Lainnya",
                "cake_size": m.cake_size or "-",
                "unit": m.unit,
                "opening_qty": float(opening),
                "produced_qty": float(produced),
                "consumed_qty": float(consumed),
                "adjustment_qty": float(adjustment),
                "current_stock": float(current_stock),
                "status": stock_status,
            }
        )

    return {
        "summary": {
            "total_skus": len(menus),
            "deficit_count": deficit_count,
            "low_count": low_count,
            "total_available_qty": float(total_available),
        },
        "items": items,
    }


async def adjust_base_cake_stock(
    db: AsyncSession,
    *,
    base_menu_product_id: int,
    ledger_type: str,
    notes: str,
    movement_date: date | None = None,
    delta_qty: float | None = None,
    target_physical_qty: float | None = None,
    actor: str = "system",
) -> dict[str, Any]:
    """Catat saldo awal atau koreksi stok fisik Cake Stock dengan alasan wajib."""
    if ledger_type not in ("opening_balance", "stock_adjustment"):
        raise HTTPException(
            status_code=400,
            detail="ledger_type harus opening_balance atau stock_adjustment.",
        )
    clean_notes = (notes or "").strip()
    if not clean_notes:
        raise HTTPException(status_code=400, detail="Alasan penyesuaian stok wajib diisi.")

    menu = await db.get(MenuProduct, base_menu_product_id)
    if not menu or menu.item_type != "prepared":
        raise HTTPException(status_code=404, detail="Item base cake (prepared) tidak ditemukan.")

    balances = await _get_base_stock_balances(db, {base_menu_product_id})
    current_bal = balances.get(base_menu_product_id, Decimal("0"))

    if target_physical_qty is not None:
        target_dec = Decimal(str(target_physical_qty))
        computed_delta = (target_dec - current_bal).quantize(Decimal("0.01"))
    elif delta_qty is not None:
        computed_delta = Decimal(str(delta_qty)).quantize(Decimal("0.01"))
    else:
        raise HTTPException(
            status_code=400,
            detail="Isi target_physical_qty atau delta_qty untuk menyesuaikan stok.",
        )

    m_date = movement_date or date.today()
    row = BaseCakeStockLedger(
        base_menu_product_id=base_menu_product_id,
        production_entry_id=None,
        movement_date=m_date,
        ledger_type=ledger_type,
        delta_qty=computed_delta,
        notes=clean_notes,
        actor=actor,
    )
    db.add(row)
    await db.flush()

    await record_expense_log(
        db,
        expense_id=None,
        entity_type="base_cake_stock_ledger",
        entity_id=row.id,
        action="BASE_CAKE_ADJUST",
        actor=actor,
        details={
            "base_menu_product_id": base_menu_product_id,
            "base_menu_name": menu.name,
            "ledger_type": ledger_type,
            "previous_balance": float(current_bal),
            "delta_qty": float(computed_delta),
            "new_balance": float(current_bal + computed_delta),
            "notes": clean_notes,
        },
    )
    await db.flush()

    return {
        "ledger_id": row.id,
        "base_menu_product_id": base_menu_product_id,
        "base_menu_name": menu.name,
        "previous_balance": float(current_bal),
        "delta_qty": float(computed_delta),
        "new_balance": float(current_bal + computed_delta),
        "movement_date": m_date.isoformat(),
    }


async def get_production_dashboard(
    db: AsyncSession,
    *,
    year: int | None = None,
    month: int | None = None,
    month_end: int | None = None,
    start_date: date | None = None,
    end_date: date | None = None,
    stream_type: str | None = None,
    include_financials: bool = True,
) -> dict[str, Any]:
    """
    Dashboard Produksi terpadu: agregasi mingguan/bulanan pengganti Excel,
    analitik reject & rugi HPP, komparasi Produksi vs POS, dan konsumsi bahan teoritis.
    """
    s_date, e_date, period_label = await resolve_period(
        year=year,
        month=month,
        month_end=month_end,
        start_date=start_date,
        end_date=end_date,
    )

    stmt = (
        select(ProductionEntry)
        .options(selectinload(ProductionEntry.menu_product))
        .where(
            ProductionEntry.production_date >= s_date,
            ProductionEntry.production_date <= e_date,
        )
        .order_by(ProductionEntry.production_date.asc(), ProductionEntry.id.asc())
    )
    if stream_type and stream_type != "all":
        stmt = stmt.where(ProductionEntry.stream_type == stream_type)
    entries = (await db.execute(stmt)).scalars().all()

    menus_by_id = await load_all_menus_graph(db)
    price_history_map = await build_master_price_history_map(db) if include_financials else {}
    resolved_fin = (
        resolve_all_menu_financials(menus_by_id, price_history_map)
        if include_financials and menus_by_id
        else {}
    )

    total_good = 0.0
    total_reject = 0.0
    total_reject_hpp_loss = 0.0
    deficit_count = 0
    active_days: set[date] = set()

    # Agregasi per stream, produk, dan minggu (W1..W6)
    stream_totals: dict[str, dict[str, float]] = defaultdict(lambda: {"good": 0.0, "reject": 0.0})
    product_agg: dict[tuple[str, str], dict[str, Any]] = {}
    weekly_ready_custom_flavor: dict[str, dict[int, float]] = defaultdict(lambda: defaultdict(float))
    weekly_ready_type: dict[str, dict[int, float]] = defaultdict(lambda: defaultdict(float))
    weekly_cake_stock_flavor: dict[str, dict[int, float]] = defaultdict(lambda: defaultdict(float))
    weekly_batch_cat: dict[str, dict[int, float]] = defaultdict(lambda: defaultdict(float))
    reject_by_reason: dict[str, dict[str, Any]] = defaultdict(
        lambda: {"reason": "", "qty_reject": 0.0, "hpp_loss": 0.0, "count": 0}
    )

    # Estimasi pemakaian bahan baku teoritis (direct MasterItem per production_entry,
    # menghindari double count saat cake_stock dan cake_ready dicatat di periode sama)
    material_usage: dict[int, dict[str, Any]] = {}

    for e in entries:
        q_good = float(e.qty_good or 0)
        q_reject = float(e.qty_reject or 0)
        q_proc = q_good + q_reject
        w = week_of_month(e.production_date)

        active_days.add(e.production_date)
        total_good += q_good
        total_reject += q_reject
        if e.is_stock_deficit:
            deficit_count += 1

        stream_totals[e.stream_type]["good"] += q_good
        stream_totals[e.stream_type]["reject"] += q_reject

        unit_hpp = 0.0
        if include_financials and e.menu_product_id and e.menu_product_id in resolved_fin:
            unit_hpp = float(resolved_fin[e.menu_product_id].get("effective_hpp") or 0.0)
        reject_loss = round(q_reject * unit_hpp, 2) if include_financials else 0.0
        total_reject_hpp_loss += reject_loss

        p_key = (e.stream_type, e.product_name_snapshot)
        if p_key not in product_agg:
            product_agg[p_key] = {
                "stream_type": e.stream_type,
                "menu_product_id": e.menu_product_id,
                "product_name": e.product_name_snapshot,
                "category": e.category_snapshot or "-",
                "flavor": e.flavor or "-",
                "size_label": e.size_label or "-",
                "qty_good": 0.0,
                "qty_reject": 0.0,
                "unit_hpp": unit_hpp if include_financials else None,
                "reject_loss_amount": 0.0 if include_financials else None,
                "weeks": {wk: 0.0 for wk in range(1, 7)},
            }
        product_agg[p_key]["qty_good"] += q_good
        product_agg[p_key]["qty_reject"] += q_reject
        product_agg[p_key]["weeks"][w] += q_good
        if include_financials:
            product_agg[p_key]["reject_loss_amount"] += reject_loss

        if e.stream_type in ("cake_ready", "custom"):
            flav = e.flavor or "Lainnya"
            weekly_ready_custom_flavor[flav][w] += q_good
        if e.stream_type == "cake_ready":
            ctype = (e.menu_product.product_group if e.menu_product else None) or (
                e.product_name_snapshot.split(" - ")[0].strip()
                if " - " in e.product_name_snapshot
                else "Lainnya"
            )
            weekly_ready_type[ctype][w] += q_good
        elif e.stream_type == "cake_stock":
            flav = e.flavor or e.category_snapshot or "Lainnya"
            weekly_cake_stock_flavor[flav][w] += q_good
        elif e.stream_type == "batch_pastry":
            cat = e.category_snapshot or "Lainnya"
            weekly_batch_cat[cat][w] += q_good

        if q_reject > 0:
            reason = (e.reject_reason or "Tidak disebutkan").strip()
            reject_by_reason[reason]["reason"] = reason
            reject_by_reason[reason]["qty_reject"] += q_reject
            reject_by_reason[reason]["count"] += 1
            if include_financials:
                reject_by_reason[reason]["hpp_loss"] += reject_loss

        if e.menu_product_id and e.menu_product_id in menus_by_id:
            m_obj = menus_by_id[e.menu_product_id]
            for ing in m_obj.ingredients or []:
                if ing.master_item_id is None:
                    continue
                mid = int(ing.master_item_id)
                y_factor = float(ing.yield_factor or 1.0) or 1.0
                waste_mult = 1.0 + (float(ing.waste_pct or 0.0) / 100.0)
                used_qty = q_proc * (float(ing.qty or 0.0) / y_factor) * waste_mult
                if mid not in material_usage:
                    mi = ing.master_item
                    material_usage[mid] = {
                        "master_item_id": mid,
                        "item_name": mi.item_name if mi else ing.ingredient_name,
                        "category": mi.category if mi else "-",
                        "recipe_unit": ing.unit or (mi.satuan_resep if mi else None) or "Gram",
                        "theoretical_qty": 0.0,
                        "actual_purchased_qty": 0.0,
                        "actual_purchased_spend": 0.0 if include_financials else None,
                    }
                material_usage[mid]["theoretical_qty"] += used_qty

    # Tambahkan pembanding pembelian aktual MasterItem di periode sama
    if material_usage:
        exp_res = await db.execute(
            select(Expense).where(
                Expense.expense_date >= s_date,
                Expense.expense_date <= e_date,
                Expense.master_item_id.in_(list(material_usage.keys())),
            )
        )
        for exp in exp_res.scalars().all():
            mid = int(exp.master_item_id)
            if mid not in material_usage:
                continue
            if getattr(exp, "base_qty", None) is not None:
                conv_qty = float(exp.base_qty)
            else:
                conv_qty = float(exp.qty or 0.0)
                exp_mi = getattr(exp, "master_item", None)
                if exp_mi and getattr(exp_mi, "konversi_resep", None):
                    conv_qty = conv_qty * float(exp_mi.konversi_resep)
            material_usage[mid]["actual_purchased_qty"] += conv_qty
            if include_financials:
                material_usage[mid]["actual_purchased_spend"] += float(exp.total_price or 0.0)

    # Komparasi Produksi vs Penjualan POS (IncomingTransactionItem)
    pos_res = await db.execute(
        select(
            IncomingTransactionItem.product_name,
            func.coalesce(func.sum(IncomingTransactionItem.qty), 0),
            func.coalesce(func.sum(IncomingTransactionItem.gross_amount - IncomingTransactionItem.discount_amount), 0),
        )
        .join(IncomingTransaction, IncomingTransaction.id == IncomingTransactionItem.transaction_id)
        .where(
            IncomingTransaction.transaction_date >= s_date,
            IncomingTransaction.transaction_date <= e_date,
            IncomingTransaction.status.in_(["paid", "dp", "receivable"]),
        )
        .group_by(IncomingTransactionItem.product_name)
    )
    pos_by_norm: dict[str, dict[str, Any]] = {}
    for pname, q_sold, net_rev in pos_res.all():
        norm = normalize_token(pname)
        if not norm:
            continue
        pos_by_norm[norm] = {
            "product_name": pname,
            "qty_sold": float(q_sold or 0.0),
            "net_sales": float(net_rev or 0.0),
        }

    prod_sellable_by_norm: dict[str, dict[str, Any]] = {}
    for pdata in product_agg.values():
        if pdata["stream_type"] == "cake_stock":
            continue
        norm = normalize_token(pdata["product_name"])
        if norm not in prod_sellable_by_norm:
            prod_sellable_by_norm[norm] = {
                "product_name": pdata["product_name"],
                "stream_type": pdata["stream_type"],
                "qty_produced_good": 0.0,
            }
        prod_sellable_by_norm[norm]["qty_produced_good"] += pdata["qty_good"]

    pos_comparison: list[dict[str, Any]] = []
    seen_pos_norms: set[str] = set()
    for norm, pinfo in prod_sellable_by_norm.items():
        pos_match = pos_by_norm.get(norm)
        qty_sold = pos_match["qty_sold"] if pos_match else 0.0
        if pos_match:
            seen_pos_norms.add(norm)
        qty_good = pinfo["qty_produced_good"]
        pos_comparison.append(
            {
                "product_name": pinfo["product_name"],
                "stream_type": pinfo["stream_type"],
                "qty_produced_good": round(qty_good, 2),
                "qty_sold_pos": round(qty_sold, 2),
                "variance_qty": round(qty_good - qty_sold, 2),
                "net_sales_pos": round(pos_match["net_sales"], 2) if (pos_match and include_financials) else (0.0 if include_financials else None),
                "match_status": "matched" if pos_match else "no_pos_sales",
            }
        )
    unmatched_pos_items = [
        {
            "product_name": v["product_name"],
            "qty_sold_pos": round(v["qty_sold"], 2),
            "net_sales_pos": round(v["net_sales"], 2) if include_financials else None,
        }
        for norm, v in pos_by_norm.items()
        if norm not in seen_pos_norms
    ]

    def _fmt_weekly(src: dict[str, dict[int, float]]) -> list[dict[str, Any]]:
        rows = []
        for label, wk_map in src.items():
            total = sum(wk_map.values())
            rows.append(
                {
                    "label": label,
                    "w1": round(wk_map.get(1, 0.0), 2),
                    "w2": round(wk_map.get(2, 0.0), 2),
                    "w3": round(wk_map.get(3, 0.0), 2),
                    "w4": round(wk_map.get(4, 0.0), 2),
                    "w5": round(wk_map.get(5, 0.0) + wk_map.get(6, 0.0), 2),
                    "total": round(total, 2),
                }
            )
        return sorted(rows, key=lambda r: r["total"], reverse=True)

    by_product_list = []
    for item in product_agg.values():
        tot_proc = item["qty_good"] + item["qty_reject"]
        by_product_list.append(
            {
                **item,
                "qty_good": round(item["qty_good"], 2),
                "qty_reject": round(item["qty_reject"], 2),
                "reject_rate_pct": safe_pct(item["qty_reject"], tot_proc) or 0.0,
                "reject_loss_amount": round(item["reject_loss_amount"], 2) if include_financials else None,
            }
        )
    by_product_list.sort(key=lambda r: r["qty_good"], reverse=True)

    total_processed = total_good + total_reject
    return {
        "period": {
            "start_date": s_date.isoformat(),
            "end_date": e_date.isoformat(),
            "label": period_label,
        },
        "include_financials": include_financials,
        "summary": {
            "total_good": round(total_good, 2),
            "total_reject": round(total_reject, 2),
            "total_processed": round(total_processed, 2),
            "reject_rate_pct": safe_pct(total_reject, total_processed) or 0.0,
            "estimated_reject_hpp_loss": round(total_reject_hpp_loss, 2) if include_financials else None,
            "deficit_entry_count": deficit_count,
            "active_production_days": len(active_days),
            "by_stream": {
                k: {"good": round(v["good"], 2), "reject": round(v["reject"], 2)}
                for k, v in stream_totals.items()
            },
        },
        "weekly_tables": {
            "cake_ready_plus_custom_by_flavor": _fmt_weekly(weekly_ready_custom_flavor),
            "cake_ready_by_type": _fmt_weekly(weekly_ready_type),
            "cake_stock_by_flavor": _fmt_weekly(weekly_cake_stock_flavor),
            "batch_pastry_by_category": _fmt_weekly(weekly_batch_cat),
        },
        "by_product": by_product_list,
        "reject_analytics": {
            "total_reject": round(total_reject, 2),
            "reject_rate_pct": safe_pct(total_reject, total_processed) or 0.0,
            "estimated_hpp_loss": round(total_reject_hpp_loss, 2) if include_financials else None,
            "by_reason": sorted(
                [
                    {
                        "reason": v["reason"],
                        "qty_reject": round(v["qty_reject"], 2),
                        "count": v["count"],
                        "hpp_loss": round(v["hpp_loss"], 2) if include_financials else None,
                    }
                    for v in reject_by_reason.values()
                ],
                key=lambda x: x["qty_reject"],
                reverse=True,
            ),
        },
        "pos_comparison": sorted(
            pos_comparison,
            key=lambda x: abs(x["variance_qty"]),
            reverse=True,
        ),
        "unmatched_pos_items": sorted(
            unmatched_pos_items,
            key=lambda x: x["qty_sold_pos"],
            reverse=True,
        ),
        "theoretical_materials": sorted(
            [
                {
                    **m,
                    "theoretical_qty": round(m["theoretical_qty"], 2),
                    "actual_purchased_qty": round(m["actual_purchased_qty"], 2),
                    "actual_purchased_spend": round(m["actual_purchased_spend"], 2)
                    if include_financials
                    else None,
                }
                for m in material_usage.values()
            ],
            key=lambda x: x["theoretical_qty"],
            reverse=True,
        ),
    }


def export_production_dashboard_csv(report: dict[str, Any]) -> str:
    """Bangun CSV UTF-8 untuk ringkasan produksi per produk."""
    buf = io.StringIO()
    buf.write("\ufeff")
    writer = csv.writer(buf)
    writer.writerow(
        [
            "Periode",
            "Stream",
            "Kategori",
            "Produk",
            "Rasa",
            "Ukuran",
            "Qty Layak Jual",
            "Qty Reject",
            "Reject Rate (%)",
            "W1",
            "W2",
            "W3",
            "W4",
            "W5+",
        ]
    )
    period_label = report.get("period", {}).get("label", "")
    for row in report.get("by_product", []):
        wks = row.get("weeks", {})
        w5_plus = float(wks.get(5, 0) or 0) + float(wks.get(6, 0) or 0)
        writer.writerow(
            [
                period_label,
                row.get("stream_type"),
                row.get("category"),
                row.get("product_name"),
                row.get("flavor"),
                row.get("size_label"),
                row.get("qty_good"),
                row.get("qty_reject"),
                row.get("reject_rate_pct"),
                wks.get(1, 0),
                wks.get(2, 0),
                wks.get(3, 0),
                wks.get(4, 0),
                round(w5_plus, 2),
            ]
        )
    return buf.getvalue()
