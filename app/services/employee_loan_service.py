"""
app/services/employee_loan_service.py — Layanan Kasbon Karyawan & Pelunasan (Kas/Transfer atau Potong Gaji)
"""
from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.bank_account import BankAccount
from app.models.employee_loan import EmployeeLoan, EmployeeLoanPayment
from app.models.expense import Expense
from app.services.accounting_lock_service import ensure_period_open
from app.services.expense_service import record_expense_log
from app.utils.transfer_helpers import parse_transfer_datetime, validate_safe_proof_url


def serialize_employee_loan_payment(p: EmployeeLoanPayment) -> dict[str, Any]:
    return {
        "id": p.id,
        "employee_loan_id": p.employee_loan_id,
        "payment_date": p.payment_date.isoformat() if p.payment_date else None,
        "paid_at": p.paid_at.isoformat() if p.paid_at else None,
        "amount": float(p.amount or 0),
        "payment_method": p.payment_method,
        "bank_account_id": p.bank_account_id,
        "bank_account_name": p.bank_account.name if getattr(p, "bank_account", None) else None,
        "expense_id": p.expense_id,
        "reference_no": p.reference_no or "",
        "proof_url": p.proof_url or "",
        "proof_name": p.proof_name or "",
        "received_by": p.received_by or "",
        "notes": p.notes or "",
        "actor": p.actor or "system",
        "created_at": p.created_at.isoformat() if p.created_at else None,
    }


def serialize_employee_loan(loan: EmployeeLoan) -> dict[str, Any]:
    amt = float(loan.amount or 0)
    paid = float(loan.paid_amount or 0)
    payments = list(getattr(loan, "payments", None) or [])
    return {
        "id": loan.id,
        "employee_name": loan.employee_name,
        "loan_date": loan.loan_date.isoformat() if loan.loan_date else None,
        "disbursed_at": loan.disbursed_at.isoformat() if loan.disbursed_at else None,
        "due_date": loan.due_date.isoformat() if loan.due_date else None,
        "amount": amt,
        "paid_amount": paid,
        "remaining_amount": max(0.0, round(amt - paid, 2)),
        "bank_account_id": loan.bank_account_id,
        "bank_account_name": loan.bank_account.name if getattr(loan, "bank_account", None) else None,
        "status": loan.status,
        "disbursed_by": loan.disbursed_by or "",
        "reference_no": loan.reference_no or "",
        "proof_url": loan.proof_url or "",
        "proof_name": loan.proof_name or "",
        "notes": loan.notes or "",
        "actor": loan.actor or "system",
        "payments": [serialize_employee_loan_payment(p) for p in payments],
        "created_at": loan.created_at.isoformat() if loan.created_at else None,
        "updated_at": loan.updated_at.isoformat() if getattr(loan, "updated_at", None) else None,
    }


async def _resolve_bank_account(
    db: AsyncSession,
    bank_account_id: int | None,
    fallback_id: int | None = None,
) -> tuple[int | None, str | None]:
    target_id = bank_account_id if bank_account_id is not None else fallback_id
    if target_id is not None:
        acc = await db.get(BankAccount, int(target_id))
        if not acc:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Rekening #{target_id} tidak ditemukan.",
            )
        return acc.id, acc.name
    res = await db.execute(
        select(BankAccount)
        .where(BankAccount.is_active == True)  # noqa: E712
        .order_by(BankAccount.is_default.desc(), BankAccount.sort_order.asc(), BankAccount.id.asc())
        .limit(1)
    )
    acc = res.scalar_one_or_none()
    return (acc.id, acc.name) if acc else (None, None)


async def list_employee_loans(
    db: AsyncSession,
    *,
    status_filter: str | None = None,
    employee_name: str | None = None,
    limit: int = 200,
) -> list[EmployeeLoan]:
    stmt = select(EmployeeLoan)
    if status_filter and status_filter.strip().lower() != "all":
        stmt = stmt.where(EmployeeLoan.status == status_filter.strip().lower())
    if employee_name and employee_name.strip():
        stmt = stmt.where(EmployeeLoan.employee_name.ilike(f"%{employee_name.strip()}%"))
    stmt = stmt.order_by(EmployeeLoan.loan_date.desc(), EmployeeLoan.id.desc()).limit(limit)
    res = await db.execute(stmt)
    return list(res.scalars().all())


async def get_employee_loan_by_id(db: AsyncSession, loan_id: int) -> EmployeeLoan | None:
    res = await db.execute(select(EmployeeLoan).where(EmployeeLoan.id == loan_id))
    return res.scalar_one_or_none()


async def create_employee_loan(
    db: AsyncSession,
    data: dict[str, Any],
    *,
    actor: str = "system",
) -> EmployeeLoan:
    raw_dt = data.get("disbursed_at")
    raw_date = data.get("loan_date")
    if raw_dt is not None and str(raw_dt).strip() != "":
        dt_val = parse_transfer_datetime(raw_dt)
        l_date = dt_val.date()
    elif raw_date is not None:
        l_date = raw_date if isinstance(raw_date, date) else date.fromisoformat(str(raw_date)[:10])
        dt_val = parse_transfer_datetime(None, fallback_date=l_date)
    else:
        dt_val = parse_transfer_datetime(None)
        l_date = dt_val.date()

    await ensure_period_open(db, l_date)

    amt = Decimal(str(round(float(data["amount"]), 2)))
    if amt <= 0:
        raise HTTPException(status_code=400, detail="Nominal kasbon harus lebih besar dari 0.")

    due_val = data.get("due_date")
    parsed_due: date | None = None
    if due_val:
        parsed_due = due_val if isinstance(due_val, date) else date.fromisoformat(str(due_val)[:10])

    acc_id, acc_name = await _resolve_bank_account(db, data.get("bank_account_id"))
    safe_proof = validate_safe_proof_url(data.get("proof_url"))
    clean_proof_name = (data.get("proof_name") or "").strip() or None
    if not safe_proof:
        clean_proof_name = None

    loan = EmployeeLoan(
        employee_name=str(data["employee_name"]).strip(),
        loan_date=l_date,
        disbursed_at=dt_val,
        due_date=parsed_due,
        amount=amt,
        paid_amount=Decimal("0"),
        bank_account_id=acc_id,
        status="active",
        disbursed_by=(data.get("disbursed_by") or "").strip() or None,
        reference_no=(data.get("reference_no") or "").strip() or None,
        proof_url=safe_proof,
        proof_name=clean_proof_name,
        notes=(data.get("notes") or "").strip() or None,
        actor=actor,
    )
    db.add(loan)
    await db.flush()

    await record_expense_log(
        db,
        expense_id=None,
        entity_type="employee_loan",
        entity_id=loan.id,
        action="EMPLOYEE_LOAN_CREATE",
        actor=actor,
        details={
            "employee_loan_id": loan.id,
            "employee_name": loan.employee_name,
            "loan_date": loan.loan_date.isoformat(),
            "amount": float(loan.amount),
            "bank_account_id": acc_id,
            "bank_account_name": acc_name,
            "disbursed_by": loan.disbursed_by,
            "reference_no": loan.reference_no,
            "proof_url": loan.proof_url,
        },
    )
    await db.flush()
    return await get_employee_loan_by_id(db, loan.id) or loan


async def record_employee_loan_payment(
    db: AsyncSession,
    loan_id: int,
    data: dict[str, Any],
    *,
    actor: str = "system",
) -> tuple[EmployeeLoan, EmployeeLoanPayment]:
    loan = await get_employee_loan_by_id(db, loan_id)
    if not loan:
        raise HTTPException(status_code=404, detail="Data kasbon karyawan tidak ditemukan.")

    raw_dt = data.get("paid_at")
    raw_date = data.get("payment_date")
    if raw_dt is not None and str(raw_dt).strip() != "":
        dt_val = parse_transfer_datetime(raw_dt)
        p_date = dt_val.date()
    elif raw_date is not None:
        p_date = raw_date if isinstance(raw_date, date) else date.fromisoformat(str(raw_date)[:10])
        dt_val = parse_transfer_datetime(None, fallback_date=p_date)
    else:
        dt_val = parse_transfer_datetime(None)
        p_date = dt_val.date()

    await ensure_period_open(db, p_date)

    pay_amt = Decimal(str(round(float(data["amount"]), 2)))
    rem = Decimal(str(round(float(loan.amount or 0) - float(loan.paid_amount or 0), 2)))
    if rem <= Decimal("0"):
        raise HTTPException(status_code=400, detail="Kasbon karyawan ini sudah lunas.")
    if pay_amt <= Decimal("0"):
        raise HTTPException(status_code=400, detail="Nominal pembayaran harus lebih besar dari 0.")
    if pay_amt > rem + Decimal("0.01"):
        raise HTTPException(
            status_code=400,
            detail=f"Pembayaran (Rp {float(pay_amt):,.0f}) melebihi sisa kasbon (Rp {float(rem):,.0f}).",
        )

    method = str(data.get("payment_method") or "cash_transfer").strip().lower()
    exp_id = int(data["expense_id"]) if data.get("expense_id") is not None else None
    acc_id: int | None = None
    acc_name: str | None = None

    if method == "cash_transfer":
        acc_id, acc_name = await _resolve_bank_account(db, data.get("bank_account_id"), loan.bank_account_id)
    elif method == "payroll_deduction":
        if exp_id is not None:
            exp = await db.get(Expense, exp_id)
            if not exp:
                raise HTTPException(status_code=404, detail=f"Transaksi gaji #{exp_id} tidak ditemukan.")
    else:
        raise HTTPException(status_code=400, detail="Metode pelunasan harus cash_transfer atau payroll_deduction.")

    safe_proof = validate_safe_proof_url(data.get("proof_url"))
    clean_proof_name = (data.get("proof_name") or "").strip() or None
    if not safe_proof:
        clean_proof_name = None

    payment = EmployeeLoanPayment(
        employee_loan_id=loan.id,
        payment_date=p_date,
        paid_at=dt_val,
        amount=pay_amt,
        payment_method=method,
        bank_account_id=acc_id,
        expense_id=exp_id,
        reference_no=(data.get("reference_no") or "").strip() or None,
        proof_url=safe_proof,
        proof_name=clean_proof_name,
        received_by=(data.get("received_by") or "").strip() or None,
        notes=(data.get("notes") or "").strip() or None,
        actor=actor,
    )
    db.add(payment)

    new_paid = min(
        Decimal(str(loan.amount)),
        Decimal(str(round(float(loan.paid_amount or 0) + float(pay_amt), 2))),
    )
    loan.paid_amount = new_paid
    loan.status = "paid" if (Decimal(str(loan.amount)) - new_paid) <= Decimal("0.01") else "partial"
    loan.updated_at = datetime.utcnow()
    await db.flush()

    await record_expense_log(
        db,
        expense_id=exp_id,
        entity_type="employee_loan",
        entity_id=loan.id,
        action="EMPLOYEE_LOAN_PAYMENT",
        actor=actor,
        details={
            "employee_loan_id": loan.id,
            "employee_name": loan.employee_name,
            "payment_id": payment.id,
            "payment_date": payment.payment_date.isoformat(),
            "payment_method": method,
            "amount": float(payment.amount),
            "bank_account_id": acc_id,
            "bank_account_name": acc_name,
            "expense_id": exp_id,
            "new_status": loan.status,
            "reference_no": payment.reference_no,
            "proof_url": payment.proof_url,
        },
    )
    await db.flush()
    fresh_loan = await get_employee_loan_by_id(db, loan.id) or loan
    return fresh_loan, payment


async def delete_employee_loan_payment(
    db: AsyncSession,
    loan_id: int,
    payment_id: int,
    *,
    actor: str = "system",
) -> EmployeeLoan:
    loan = await get_employee_loan_by_id(db, loan_id)
    if not loan:
        raise HTTPException(status_code=404, detail="Data kasbon karyawan tidak ditemukan.")
    payment = await db.get(EmployeeLoanPayment, payment_id)
    if not payment or payment.employee_loan_id != loan_id:
        raise HTTPException(status_code=404, detail="Riwayat pembayaran kasbon tidak ditemukan.")

    await ensure_period_open(db, payment.payment_date)

    await record_expense_log(
        db,
        expense_id=payment.expense_id,
        entity_type="employee_loan",
        entity_id=loan.id,
        action="EMPLOYEE_LOAN_PAYMENT_DELETE",
        actor=actor,
        details={
            "employee_loan_id": loan.id,
            "employee_name": loan.employee_name,
            "payment_id": payment.id,
            "payment_date": payment.payment_date.isoformat(),
            "amount": float(payment.amount),
            "payment_method": payment.payment_method,
        },
    )
    await db.delete(payment)
    await db.flush()

    rem_res = await db.execute(
        select(EmployeeLoanPayment).where(EmployeeLoanPayment.employee_loan_id == loan_id)
    )
    remaining_payments = list(rem_res.scalars().all())
    new_paid = Decimal(str(round(sum(float(p.amount or 0) for p in remaining_payments), 2)))
    loan.paid_amount = new_paid
    if new_paid <= Decimal("0"):
        loan.status = "active"
    elif (Decimal(str(loan.amount)) - new_paid) <= Decimal("0.01"):
        loan.status = "paid"
    else:
        loan.status = "partial"
    loan.updated_at = datetime.utcnow()
    await db.flush()
    return await get_employee_loan_by_id(db, loan.id) or loan


async def delete_employee_loan(
    db: AsyncSession,
    loan_id: int,
    *,
    actor: str = "system",
) -> bool:
    loan = await get_employee_loan_by_id(db, loan_id)
    if not loan:
        return False

    await ensure_period_open(db, loan.loan_date)
    for p in list(getattr(loan, "payments", None) or []):
        await ensure_period_open(db, p.payment_date)

    await record_expense_log(
        db,
        expense_id=None,
        entity_type="employee_loan",
        entity_id=loan.id,
        action="EMPLOYEE_LOAN_DELETE",
        actor=actor,
        details={
            "deleted_employee_loan": {
                "employee_loan_id": loan.id,
                "employee_name": loan.employee_name,
                "loan_date": loan.loan_date.isoformat(),
                "amount": float(loan.amount),
                "paid_amount": float(loan.paid_amount),
            },
            "employee_name": loan.employee_name,
            "amount": float(loan.amount),
        },
    )
    await db.delete(loan)
    await db.flush()
    return True
