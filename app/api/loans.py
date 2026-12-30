"""
app/api/loans.py — REST API Fasilitas Pinjaman Usaha / Leasing & Cicilan
"""
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_role, require_admin_role, require_roles
from app.api.schemas import LoanFacilityCreate, LoanInstallmentCreate
from app.database.connection import get_db
from app.services.loan_service import (
    create_loan,
    delete_loan,
    delete_loan_installment,
    list_loans,
    record_loan_installment,
    serialize_loan,
    serialize_loan_installment,
)

router = APIRouter(
    prefix="/loans",
    tags=["loans"],
    dependencies=[Depends(require_roles("admin", "accountant", "admin_input"))],
)


@router.get("")
async def api_list_loans(
    status_filter: Optional[str] = Query(None, alias="status"),
    limit: int = Query(100, ge=1, le=500),
    db: AsyncSession = Depends(get_db),
):
    rows = await list_loans(db, status_filter=status_filter, limit=limit)
    return {"ok": True, "loans": [serialize_loan(r) for r in rows]}


@router.post("", status_code=status.HTTP_201_CREATED, dependencies=[Depends(require_admin_role)])
async def api_create_loan(
    payload: LoanFacilityCreate,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    actor = f"dashboard:{get_current_role(request)}"
    loan = await create_loan(db, payload.model_dump(), actor=actor)
    await db.commit()
    return {"ok": True, "loan": serialize_loan(loan)}


@router.post("/{loan_id}/installments", status_code=status.HTTP_201_CREATED)
async def api_add_loan_installment(
    loan_id: int,
    payload: LoanInstallmentCreate,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    actor = f"dashboard:{get_current_role(request)}"
    loan, inst = await record_loan_installment(db, loan_id, payload.model_dump(), actor=actor)
    await db.commit()
    return {
        "ok": True,
        "loan": serialize_loan(loan),
        "installment": serialize_loan_installment(inst),
    }


@router.delete("/{loan_id}/installments/{installment_id}", dependencies=[Depends(require_admin_role)])
async def api_delete_loan_installment(
    loan_id: int,
    installment_id: int,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    actor = f"dashboard:{get_current_role(request)}"
    loan = await delete_loan_installment(db, loan_id, installment_id, actor=actor)
    await db.commit()
    return {"ok": True, "loan": serialize_loan(loan)}


@router.delete("/{loan_id}", dependencies=[Depends(require_admin_role)])
async def api_delete_loan(
    loan_id: int,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    actor = f"dashboard:{get_current_role(request)}"
    deleted = await delete_loan(db, loan_id, actor=actor)
    if not deleted:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Pinjaman tidak ditemukan.")
    await db.commit()
    return {"ok": True}
