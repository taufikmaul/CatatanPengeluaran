"""
app/api/inventory_adjustments.py — REST API Pencatatan Stock Opname & Waste / Spoilage
"""
from datetime import date
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_role, require_admin_role, require_roles
from app.api.schemas import InventoryOpnameCreate
from app.database.connection import get_db
from app.services.inventory_opname_service import (
    create_inventory_opname,
    delete_inventory_opname,
    list_inventory_opnames,
    serialize_inventory_opname,
)

router = APIRouter(
    prefix="/inventory-adjustments",
    tags=["inventory-adjustments"],
    dependencies=[Depends(require_roles("admin", "accountant", "admin_input", "warehouse", "manager"))],
)


@router.get("")
async def api_list_inventory_adjustments(
    adjustment_type: Optional[str] = Query(None),
    start_date: Optional[date] = Query(None),
    end_date: Optional[date] = Query(None),
    limit: int = Query(200, ge=1, le=500),
    db: AsyncSession = Depends(get_db),
):
    rows = await list_inventory_opnames(
        db,
        adjustment_type=adjustment_type,
        start_date=start_date,
        end_date=end_date,
        limit=limit,
    )
    return {"ok": True, "adjustments": [serialize_inventory_opname(r) for r in rows]}


@router.post("", status_code=status.HTTP_201_CREATED)
async def api_create_inventory_adjustment(
    payload: InventoryOpnameCreate,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    actor = f"dashboard:{get_current_role(request)}"
    row = await create_inventory_opname(db, payload.model_dump(), actor=actor)
    await db.commit()
    return {"ok": True, "adjustment": serialize_inventory_opname(row)}


@router.delete("/{opname_id}", dependencies=[Depends(require_admin_role)])
async def api_delete_inventory_adjustment(
    opname_id: int,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    actor = f"dashboard:{get_current_role(request)}"
    deleted = await delete_inventory_opname(db, opname_id, actor=actor)
    if not deleted:
        raise HTTPException(status_code=404, detail="Catatan opname/waste tidak ditemukan.")
    await db.commit()
    return {"ok": True}
