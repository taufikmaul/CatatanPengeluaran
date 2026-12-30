"""
app/api/prepaid_expenses.py — REST API Beban Dibayar Dimuka (Prepaid) & Amortisasi
"""
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_role, require_admin_role, require_roles
from app.api.schemas import PrepaidExpenseCreate
from app.database.connection import get_db
from app.services.prepaid_service import (
    create_prepaid_expense,
    delete_prepaid_expense,
    generate_prepaid_amortizations_for_period,
    list_prepaid_expenses,
    serialize_prepaid,
)

router = APIRouter(
    prefix="/prepaid-expenses",
    tags=["prepaid-expenses"],
    dependencies=[Depends(require_roles("admin", "accountant", "admin_input"))],
)


@router.get("")
async def api_list_prepaid_expenses(
    status_filter: Optional[str] = Query(None, alias="status"),
    limit: int = Query(100, ge=1, le=500),
    db: AsyncSession = Depends(get_db),
):
    rows = await list_prepaid_expenses(db, status_filter=status_filter, limit=limit)
    return {"ok": True, "prepaid_expenses": [serialize_prepaid(r) for r in rows]}


@router.post("", status_code=status.HTTP_201_CREATED)
async def api_create_prepaid_expense(
    payload: PrepaidExpenseCreate,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    actor = f"dashboard:{get_current_role(request)}"
    prepaid = await create_prepaid_expense(db, payload.model_dump(), actor=actor)
    await db.commit()
    return {"ok": True, "prepaid": serialize_prepaid(prepaid)}


@router.post("/amortize", dependencies=[Depends(require_roles("admin", "accountant"))])
async def api_generate_prepaid_amortization(
    request: Request,
    year: int = Query(..., ge=2020, le=2100),
    month: int = Query(..., ge=1, le=12),
    prepaid_id: Optional[int] = Query(None),
    db: AsyncSession = Depends(get_db),
):
    """Jalankan amortisasi bulanan secara idempoten untuk periode (year, month)."""
    actor = f"dashboard:{get_current_role(request)}"
    created = await generate_prepaid_amortizations_for_period(
        db,
        period_year=year,
        period_month=month,
        prepaid_id=prepaid_id,
        actor=actor,
    )
    await db.commit()
    return {
        "ok": True,
        "generated_count": len(created),
        "amortizations": created,
    }


@router.delete("/{prepaid_id}", dependencies=[Depends(require_admin_role)])
async def api_delete_prepaid_expense(
    prepaid_id: int,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    actor = f"dashboard:{get_current_role(request)}"
    deleted = await delete_prepaid_expense(db, prepaid_id, actor=actor)
    if not deleted:
        raise HTTPException(status_code=404, detail="Beban dibayar dimuka tidak ditemukan.")
    await db.commit()
    return {"ok": True}
