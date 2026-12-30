"""
app/api/employee_loans.py — REST API Kasbon / Piutang Karyawan
"""
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_role, require_admin_role, require_roles
from app.api.schemas import EmployeeLoanCreate, EmployeeLoanPaymentCreate
from app.database.connection import get_db
from app.services.employee_loan_service import (
    create_employee_loan,
    delete_employee_loan,
    delete_employee_loan_payment,
    list_employee_loans,
    record_employee_loan_payment,
    serialize_employee_loan,
    serialize_employee_loan_payment,
)

router = APIRouter(
    prefix="/employee-loans",
    tags=["employee-loans"],
    dependencies=[Depends(require_roles("admin", "accountant", "admin_input"))],
)


@router.get("")
async def api_list_employee_loans(
    status_filter: Optional[str] = Query(None, alias="status"),
    employee_name: Optional[str] = Query(None),
    limit: int = Query(200, ge=1, le=500),
    db: AsyncSession = Depends(get_db),
):
    rows = await list_employee_loans(
        db,
        status_filter=status_filter,
        employee_name=employee_name,
        limit=limit,
    )
    return {"ok": True, "loans": [serialize_employee_loan(r) for r in rows]}


@router.post("", status_code=status.HTTP_201_CREATED)
async def api_create_employee_loan(
    payload: EmployeeLoanCreate,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    actor = f"dashboard:{get_current_role(request)}"
    loan = await create_employee_loan(db, payload.model_dump(), actor=actor)
    await db.commit()
    return {"ok": True, "loan": serialize_employee_loan(loan)}


@router.post("/{loan_id}/payments", status_code=status.HTTP_201_CREATED)
async def api_add_employee_loan_payment(
    loan_id: int,
    payload: EmployeeLoanPaymentCreate,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    actor = f"dashboard:{get_current_role(request)}"
    loan, payment = await record_employee_loan_payment(
        db, loan_id, payload.model_dump(), actor=actor
    )
    await db.commit()
    return {
        "ok": True,
        "loan": serialize_employee_loan(loan),
        "payment": serialize_employee_loan_payment(payment),
    }


@router.delete("/{loan_id}/payments/{payment_id}", dependencies=[Depends(require_admin_role)])
async def api_delete_employee_loan_payment(
    loan_id: int,
    payment_id: int,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    actor = f"dashboard:{get_current_role(request)}"
    loan = await delete_employee_loan_payment(db, loan_id, payment_id, actor=actor)
    await db.commit()
    return {"ok": True, "loan": serialize_employee_loan(loan)}


@router.delete("/{loan_id}", dependencies=[Depends(require_admin_role)])
async def api_delete_employee_loan(
    loan_id: int,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    actor = f"dashboard:{get_current_role(request)}"
    deleted = await delete_employee_loan(db, loan_id, actor=actor)
    if not deleted:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Kasbon tidak ditemukan.")
    await db.commit()
    return {"ok": True}
