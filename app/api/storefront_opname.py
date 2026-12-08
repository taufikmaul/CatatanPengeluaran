"""
app/api/storefront_opname.py — REST API MVP untuk Opname Etalase Harian Smartphone.
"""
from __future__ import annotations

from datetime import date
from typing import Optional

from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_role, require_roles
from app.api.schemas import StorefrontOpnameSubmit, StorefrontSkuCreate
from app.database.connection import get_db
from app.services.storefront_opname_service import (
    create_storefront_sku,
    get_daily_opname,
    list_opname_history,
    list_storefront_skus,
    send_opname_closing_telegram_notification,
    submit_daily_opname,
    toggle_storefront_sku_active,
)

router = APIRouter(prefix="/opname-etalase", tags=["Storefront Opname"])

_READ_ROLES = ("admin", "admin_input", "staff", "warehouse", "purchasing")
_WRITE_ROLES = ("admin", "admin_input", "staff", "warehouse")
_ADMIN_CATALOG_ROLES = ("admin", "admin_input")


@router.get("/skus", dependencies=[Depends(require_roles(*_READ_ROLES))])
async def api_list_storefront_skus(
    include_inactive: bool = Query(True),
    db: AsyncSession = Depends(get_db),
):
    data = await list_storefront_skus(db, include_inactive=include_inactive)
    await db.commit()
    return {"ok": True, **data}


@router.post("/skus", dependencies=[Depends(require_roles(*_ADMIN_CATALOG_ROLES))])
async def api_create_storefront_sku(
    payload: StorefrontSkuCreate,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    role = get_current_role(request)
    item = await create_storefront_sku(db, payload.model_dump(), actor=f"dashboard:{role}")
    await db.commit()
    return {"ok": True, "item": item}


@router.patch("/skus/{sku_id}/toggle", dependencies=[Depends(require_roles(*_ADMIN_CATALOG_ROLES))])
async def api_toggle_storefront_sku(
    sku_id: int,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    role = get_current_role(request)
    item = await toggle_storefront_sku_active(db, sku_id, actor=f"dashboard:{role}")
    await db.commit()
    return {"ok": True, "item": item}


@router.get("/daily", dependencies=[Depends(require_roles(*_READ_ROLES))])
async def api_get_daily_opname(
    opname_date: Optional[date] = Query(None),
    db: AsyncSession = Depends(get_db),
):
    target_date = opname_date or date.today()
    data = await get_daily_opname(db, target_date)
    await db.commit()
    return {"ok": True, **data}


@router.post("/daily/submit", dependencies=[Depends(require_roles(*_WRITE_ROLES))])
async def api_submit_daily_opname(
    payload: StorefrontOpnameSubmit,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    role = get_current_role(request)
    data = await submit_daily_opname(
        db,
        payload.model_dump(),
        actor=f"dashboard:{role}",
        role=role,
    )
    await db.commit()
    target_date = date.fromisoformat(data["opname_date"])
    telegram_sent = await send_opname_closing_telegram_notification(db, target_date, data)
    return {"ok": True, "telegram_sent": telegram_sent, **data}


@router.get("/history", dependencies=[Depends(require_roles(*_READ_ROLES))])
async def api_list_opname_history(
    start_date: Optional[date] = Query(None),
    end_date: Optional[date] = Query(None),
    only_variance: bool = Query(False),
    only_return: bool = Query(False),
    limit: int = Query(30, ge=1, le=90),
    db: AsyncSession = Depends(get_db),
):
    items = await list_opname_history(
        db,
        start_date=start_date,
        end_date=end_date,
        only_variance=only_variance,
        only_return=only_return,
        limit=limit,
    )
    return {"ok": True, "items": items}
