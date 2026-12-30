"""
app/api/accounting_locks.py — REST API Kunci Periode Akuntansi (Period Lock / Tutup Buku)
"""
from datetime import date
from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_role, require_admin_role, require_auth, require_roles
from app.api.schemas import AccountingPeriodLockPayload
from app.database.connection import get_db
from app.services.accounting_lock_service import (
    is_period_locked,
    list_period_locks,
    lock_period,
    unlock_period,
)

router = APIRouter(
    prefix="/accounting/period-locks",
    tags=["accounting-locks"],
    dependencies=[Depends(require_auth)],
)


@router.get("")
async def api_list_period_locks(db: AsyncSession = Depends(get_db)):
    locks = await list_period_locks(db)
    return {"ok": True, "locks": locks}


@router.get("/check")
async def api_check_period_lock(
    target_date: date | None = Query(None),
    year: int | None = Query(None, ge=2020, le=2100),
    month: int | None = Query(None, ge=1, le=12),
    db: AsyncSession = Depends(get_db),
):
    if year is not None and month is not None:
        y, m = year, month
    elif target_date is not None:
        y, m = target_date.year, target_date.month
    else:
        today = date.today()
        y, m = today.year, today.month
    locked = await is_period_locked(db, y, m)
    return {
        "ok": True,
        "period_year": y,
        "period_month": m,
        "is_locked": locked,
    }


@router.post("/lock", dependencies=[Depends(require_roles("admin", "accountant"))])
async def api_lock_period(
    payload: AccountingPeriodLockPayload,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    actor = f"dashboard:{get_current_role(request)}"
    lock = await lock_period(
        db,
        payload.period_year,
        payload.period_month,
        actor=actor,
        notes=payload.notes,
    )
    await db.commit()
    return {"ok": True, "lock": lock}


@router.post("/unlock", dependencies=[Depends(require_admin_role)])
async def api_unlock_period(
    payload: AccountingPeriodLockPayload,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    actor = f"dashboard:{get_current_role(request)}"
    lock = await unlock_period(
        db,
        payload.period_year,
        payload.period_month,
        actor=actor,
        notes=payload.notes,
    )
    await db.commit()
    return {"ok": True, "lock": lock}
