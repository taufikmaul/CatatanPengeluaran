"""
app/services/inventory_opname_service.py — Layanan Pencatatan Stock Opname Nilai Persediaan & Waste / Spoilage
"""
from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import Any

from fastapi import HTTPException
from sqlalchemy import and_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.inventory_opname import InventoryOpname
from app.models.master_item import MasterItem
from app.services.accounting_lock_service import ensure_period_open
from app.services.expense_service import record_expense_log
from app.utils.transfer_helpers import validate_safe_proof_url


def serialize_inventory_opname(row: InventoryOpname) -> dict[str, Any]:
    return {
        "id": row.id,
        "opname_date": row.opname_date.isoformat() if row.opname_date else None,
        "adjustment_type": row.adjustment_type,
        "item_name": row.item_name,
        "master_item_id": row.master_item_id,
        "master_item_name": row.master_item.item_name if getattr(row, "master_item", None) else None,
        "qty": float(row.qty) if row.qty is not None else None,
        "unit": row.unit or "",
        "amount": float(row.amount or 0),
        "performed_by": row.performed_by or "",
        "proof_url": row.proof_url or "",
        "proof_name": row.proof_name or "",
        "notes": row.notes or "",
        "actor": row.actor or "system",
        "created_at": row.created_at.isoformat() if row.created_at else None,
        "updated_at": row.updated_at.isoformat() if getattr(row, "updated_at", None) else None,
    }


async def list_inventory_opnames(
    db: AsyncSession,
    *,
    adjustment_type: str | None = None,
    start_date: date | None = None,
    end_date: date | None = None,
    limit: int = 200,
) -> list[InventoryOpname]:
    conditions = []
    if adjustment_type and adjustment_type.strip().lower() != "all":
        conditions.append(InventoryOpname.adjustment_type == adjustment_type.strip().lower())
    if start_date:
        conditions.append(InventoryOpname.opname_date >= start_date)
    if end_date:
        conditions.append(InventoryOpname.opname_date <= end_date)
    where_clause = and_(*conditions) if conditions else True
    res = await db.execute(
        select(InventoryOpname)
        .where(where_clause)
        .order_by(InventoryOpname.opname_date.desc(), InventoryOpname.id.desc())
        .limit(limit)
    )
    return list(res.scalars().all())


async def create_inventory_opname(
    db: AsyncSession,
    data: dict[str, Any],
    *,
    actor: str = "system",
) -> InventoryOpname:
    o_raw = data.get("opname_date") or date.today()
    o_date = o_raw if isinstance(o_raw, date) else date.fromisoformat(str(o_raw)[:10])
    await ensure_period_open(db, o_date)

    adj_type = str(data.get("adjustment_type") or "stock_opname").strip().lower()
    if adj_type not in ("stock_opname", "waste_spoilage"):
        raise HTTPException(status_code=400, detail="adjustment_type harus stock_opname atau waste_spoilage.")

    amt = Decimal(str(round(float(data["amount"]), 2)))
    if amt < Decimal("0"):
        raise HTTPException(status_code=400, detail="Nominal nilai stok/waste tidak boleh negatif.")
    if adj_type == "waste_spoilage" and amt <= Decimal("0"):
        raise HTTPException(status_code=400, detail="Nominal kerugian waste/spoilage harus > 0.")

    master_item_id = data.get("master_item_id")
    if master_item_id is not None:
        mi = await db.get(MasterItem, int(master_item_id))
        if not mi:
            raise HTTPException(status_code=404, detail=f"Master item #{master_item_id} tidak ditemukan.")

    safe_proof = validate_safe_proof_url(data.get("proof_url"))
    clean_proof_name = (data.get("proof_name") or "").strip() or None
    if not safe_proof:
        clean_proof_name = None

    row = InventoryOpname(
        opname_date=o_date,
        adjustment_type=adj_type,
        item_name=str(data.get("item_name") or "Stok Bahan Baku").strip(),
        master_item_id=int(master_item_id) if master_item_id is not None else None,
        qty=Decimal(str(data["qty"])) if data.get("qty") is not None else None,
        unit=(data.get("unit") or "").strip() or None,
        amount=amt,
        performed_by=(data.get("performed_by") or "").strip() or None,
        proof_url=safe_proof,
        proof_name=clean_proof_name,
        notes=(data.get("notes") or "").strip() or None,
        actor=actor,
    )
    db.add(row)
    await db.flush()

    await record_expense_log(
        db,
        expense_id=None,
        entity_type="inventory_opname",
        entity_id=row.id,
        action="INVENTORY_OPNAME_CREATE",
        actor=actor,
        details={
            "inventory_opname_id": row.id,
            "adjustment_type": row.adjustment_type,
            "opname_date": row.opname_date.isoformat(),
            "item_name": row.item_name,
            "amount": float(row.amount),
            "performed_by": row.performed_by,
        },
    )
    try:
        from app.services.inventory_service import sync_waste_opname_to_inventory
        await sync_waste_opname_to_inventory(db, row, actor=actor)
    except Exception:
        pass
    await db.flush()
    res = await db.execute(select(InventoryOpname).where(InventoryOpname.id == row.id))
    return res.scalar_one_or_none() or row


async def delete_inventory_opname(
    db: AsyncSession,
    opname_id: int,
    *,
    actor: str = "system",
) -> bool:
    row = await db.get(InventoryOpname, opname_id)
    if not row:
        return False

    await ensure_period_open(db, row.opname_date)

    try:
        from app.services.inventory_service import reverse_movements_by_ref
        await reverse_movements_by_ref(
            db,
            ref_type="inventory_opname",
            ref_id=row.id,
            reversal_date=row.opname_date,
            actor=actor,
            reason=f"Hapus catatan waste/opname #{row.id}",
        )
    except Exception:
        pass

    await record_expense_log(
        db,
        expense_id=None,
        entity_type="inventory_opname",
        entity_id=row.id,
        action="INVENTORY_OPNAME_DELETE",
        actor=actor,
        details={
            "deleted_inventory_opname": {
                "inventory_opname_id": row.id,
                "adjustment_type": row.adjustment_type,
                "opname_date": row.opname_date.isoformat(),
                "item_name": row.item_name,
                "amount": float(row.amount),
            },
            "item_name": row.item_name,
            "amount": float(row.amount),
        },
    )
    await db.delete(row)
    await db.flush()
    return True
