"""
app/services/loan_service.py — Layanan Pinjaman Usaha / Leasing & Pembayaran Cicilan (Pokok + Bunga + Admin)
"""
from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.bank_account import BankAccount
from app.models.loan import LoanFacility, LoanInstallment
from app.services.accounting_lock_service import ensure_period_open
from app.services.expense_service import record_expense_log
from app.utils.transfer_helpers import parse_transfer_datetime, validate_safe_proof_url


def serialize_loan_installment(inst: LoanInstallment) -> dict[str, Any]:
    return {
        "id": inst.id,
        "loan_id": inst.loan_id,
        "installment_no": inst.installment_no,
        "payment_date": inst.payment_date.isoformat() if inst.payment_date else None,
        "paid_at": inst.paid_at.isoformat() if inst.paid_at else None,
        "principal_amount": float(inst.principal_amount or 0),
        "interest_amount": float(inst.interest_amount or 0),
        "admin_fee": float(inst.admin_fee or 0),
        "total_paid": round(
            float(inst.principal_amount or 0)
            + float(inst.interest_amount or 0)
            + float(inst.admin_fee or 0),
            2,
        ),
        "bank_account_id": inst.bank_account_id,
        "bank_account_name": inst.bank_account.name if getattr(inst, "bank_account", None) else None,
        "reference_no": inst.reference_no or "",
        "proof_url": inst.proof_url or "",
        "proof_name": inst.proof_name or "",
        "paid_by": inst.paid_by or "",
        "notes": inst.notes or "",
        "actor": inst.actor or "system",
        "created_at": inst.created_at.isoformat() if inst.created_at else None,
    }


def serialize_loan(loan: LoanFacility) -> dict[str, Any]:
    principal = float(loan.principal_amount or 0)
    paid_principal = float(loan.paid_principal or 0)
    installments = list(getattr(loan, "installments", None) or [])
    total_interest = round(sum(float(i.interest_amount or 0) for i in installments), 2)
    total_admin = round(sum(float(i.admin_fee or 0) for i in installments), 2)
    return {
        "id": loan.id,
        "loan_name": loan.loan_name,
        "lender_name": loan.lender_name,
        "loan_type": loan.loan_type,
        "disbursement_date": loan.disbursement_date.isoformat() if loan.disbursement_date else None,
        "disbursed_at": loan.disbursed_at.isoformat() if loan.disbursed_at else None,
        "principal_amount": principal,
        "paid_principal": paid_principal,
        "remaining_principal": max(0.0, round(principal - paid_principal, 2)),
        "interest_rate_pct": float(loan.interest_rate_pct or 0),
        "tenor_months": int(loan.tenor_months or 0),
        "total_interest_paid": total_interest,
        "total_admin_fee_paid": total_admin,
        "bank_account_id": loan.bank_account_id,
        "bank_account_name": loan.bank_account.name if getattr(loan, "bank_account", None) else None,
        "status": loan.status,
        "reference_no": loan.reference_no or "",
        "proof_url": loan.proof_url or "",
        "proof_name": loan.proof_name or "",
        "disbursed_by": loan.disbursed_by or "",
        "notes": loan.notes or "",
        "actor": loan.actor or "system",
        "installment_count": len(installments),
        "installments": [serialize_loan_installment(i) for i in installments],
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


async def list_loans(
    db: AsyncSession,
    *,
    status_filter: str | None = None,
    limit: int = 100,
) -> list[LoanFacility]:
    stmt = select(LoanFacility)
    if status_filter and status_filter.strip().lower() != "all":
        stmt = stmt.where(LoanFacility.status == status_filter.strip().lower())
    stmt = stmt.order_by(LoanFacility.disbursement_date.desc(), LoanFacility.id.desc()).limit(limit)
    res = await db.execute(stmt)
    return list(res.scalars().all())


async def get_loan_by_id(db: AsyncSession, loan_id: int) -> LoanFacility | None:
    res = await db.execute(select(LoanFacility).where(LoanFacility.id == loan_id))
    return res.scalar_one_or_none()


async def create_loan(
    db: AsyncSession,
    data: dict[str, Any],
    *,
    actor: str = "system",
) -> LoanFacility:
    raw_dt = data.get("disbursed_at")
    raw_date = data.get("disbursement_date")
    if raw_dt is not None and str(raw_dt).strip() != "":
        dt_val = parse_transfer_datetime(raw_dt)
        d_date = dt_val.date()
    elif raw_date is not None:
        d_date = raw_date if isinstance(raw_date, date) else date.fromisoformat(str(raw_date)[:10])
        dt_val = parse_transfer_datetime(None, fallback_date=d_date)
    else:
        dt_val = parse_transfer_datetime(None)
        d_date = dt_val.date()

    await ensure_period_open(db, d_date)

    principal = Decimal(str(round(float(data["principal_amount"]), 2)))
    if principal <= 0:
        raise HTTPException(status_code=400, detail="Pokok pinjaman harus lebih besar dari 0.")

    acc_id, acc_name = await _resolve_bank_account(db, data.get("bank_account_id"))
    safe_proof = validate_safe_proof_url(data.get("proof_url"))
    clean_proof_name = (data.get("proof_name") or "").strip() or None
    if not safe_proof:
        clean_proof_name = None

    loan = LoanFacility(
        loan_name=str(data["loan_name"]).strip(),
        lender_name=str(data["lender_name"]).strip(),
        loan_type=str(data.get("loan_type") or "bank_loan").strip(),
        disbursement_date=d_date,
        disbursed_at=dt_val,
        principal_amount=principal,
        paid_principal=Decimal("0"),
        interest_rate_pct=Decimal(str(round(float(data.get("interest_rate_pct") or 0), 2))),
        tenor_months=int(data.get("tenor_months") or 12),
        bank_account_id=acc_id,
        status="active",
        reference_no=(data.get("reference_no") or "").strip() or None,
        proof_url=safe_proof,
        proof_name=clean_proof_name,
        disbursed_by=(data.get("disbursed_by") or "").strip() or None,
        notes=(data.get("notes") or "").strip() or None,
        actor=actor,
    )
    db.add(loan)
    await db.flush()

    await record_expense_log(
        db,
        expense_id=None,
        entity_type="loan",
        entity_id=loan.id,
        action="LOAN_CREATE",
        actor=actor,
        details={
            "loan_id": loan.id,
            "loan_name": loan.loan_name,
            "lender_name": loan.lender_name,
            "loan_type": loan.loan_type,
            "disbursement_date": loan.disbursement_date.isoformat(),
            "principal_amount": float(loan.principal_amount),
            "bank_account_id": acc_id,
            "bank_account_name": acc_name,
            "reference_no": loan.reference_no,
            "proof_url": loan.proof_url,
        },
    )
    await db.flush()
    return await get_loan_by_id(db, loan.id) or loan


async def record_loan_installment(
    db: AsyncSession,
    loan_id: int,
    data: dict[str, Any],
    *,
    actor: str = "system",
) -> tuple[LoanFacility, LoanInstallment]:
    loan = await get_loan_by_id(db, loan_id)
    if not loan:
        raise HTTPException(status_code=404, detail="Fasilitas pinjaman tidak ditemukan.")
    if loan.status == "cancelled":
        raise HTTPException(status_code=400, detail="Pinjaman berstatus dibatalkan tidak bisa dicicil.")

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

    principal_pay = Decimal(str(round(float(data["principal_amount"]), 2)))
    interest_pay = Decimal(str(round(max(0.0, float(data.get("interest_amount") or 0)), 2)))
    admin_fee = Decimal(str(round(max(0.0, float(data.get("admin_fee") or 0)), 2)))

    rem = Decimal(str(round(float(loan.principal_amount or 0) - float(loan.paid_principal or 0), 2)))
    if rem <= Decimal("0"):
        raise HTTPException(status_code=400, detail="Pinjaman ini sudah lunas seluruhnya.")
    if principal_pay <= Decimal("0"):
        raise HTTPException(status_code=400, detail="Pokok cicilan harus lebih besar dari 0.")
    if principal_pay > rem + Decimal("0.01"):
        raise HTTPException(
            status_code=400,
            detail=f"Pokok cicilan (Rp {float(principal_pay):,.0f}) melebihi sisa pokok pinjaman (Rp {float(rem):,.0f}).",
        )

    existing_res = await db.execute(
        select(LoanInstallment).where(LoanInstallment.loan_id == loan_id)
    )
    existing_count = len(list(existing_res.scalars().all()))
    inst_no = int(data.get("installment_no") or (existing_count + 1))

    acc_id, acc_name = await _resolve_bank_account(db, data.get("bank_account_id"), loan.bank_account_id)
    safe_proof = validate_safe_proof_url(data.get("proof_url"))
    clean_proof_name = (data.get("proof_name") or "").strip() or None
    if not safe_proof:
        clean_proof_name = None

    inst = LoanInstallment(
        loan_id=loan.id,
        installment_no=inst_no,
        payment_date=p_date,
        paid_at=dt_val,
        principal_amount=principal_pay,
        interest_amount=interest_pay,
        admin_fee=admin_fee,
        bank_account_id=acc_id,
        reference_no=(data.get("reference_no") or "").strip() or None,
        proof_url=safe_proof,
        proof_name=clean_proof_name,
        paid_by=(data.get("paid_by") or "").strip() or None,
        notes=(data.get("notes") or "").strip() or None,
        actor=actor,
    )
    db.add(inst)

    new_paid = min(
        Decimal(str(loan.principal_amount)),
        Decimal(str(round(float(loan.paid_principal or 0) + float(principal_pay), 2))),
    )
    loan.paid_principal = new_paid
    loan.status = "paid_off" if (Decimal(str(loan.principal_amount)) - new_paid) <= Decimal("0.01") else "active"
    loan.updated_at = datetime.utcnow()
    await db.flush()

    await record_expense_log(
        db,
        expense_id=None,
        entity_type="loan",
        entity_id=loan.id,
        action="LOAN_INSTALLMENT",
        actor=actor,
        details={
            "loan_id": loan.id,
            "loan_name": loan.loan_name,
            "installment_id": inst.id,
            "installment_no": inst.installment_no,
            "payment_date": inst.payment_date.isoformat(),
            "principal_amount": float(inst.principal_amount),
            "interest_amount": float(inst.interest_amount),
            "admin_fee": float(inst.admin_fee),
            "amount": float(inst.principal_amount + inst.interest_amount + inst.admin_fee),
            "bank_account_id": acc_id,
            "bank_account_name": acc_name,
            "reference_no": inst.reference_no,
            "proof_url": inst.proof_url,
            "paid_by": inst.paid_by,
        },
    )
    await db.flush()
    fresh_loan = await get_loan_by_id(db, loan.id) or loan
    return fresh_loan, inst


async def delete_loan_installment(
    db: AsyncSession,
    loan_id: int,
    installment_id: int,
    *,
    actor: str = "system",
) -> LoanFacility:
    loan = await get_loan_by_id(db, loan_id)
    if not loan:
        raise HTTPException(status_code=404, detail="Fasilitas pinjaman tidak ditemukan.")
    inst = await db.get(LoanInstallment, installment_id)
    if not inst or inst.loan_id != loan_id:
        raise HTTPException(status_code=404, detail="Cicilan pinjaman tidak ditemukan.")

    await ensure_period_open(db, inst.payment_date)

    await record_expense_log(
        db,
        expense_id=None,
        entity_type="loan",
        entity_id=loan.id,
        action="LOAN_INSTALLMENT_DELETE",
        actor=actor,
        details={
            "loan_id": loan.id,
            "loan_name": loan.loan_name,
            "installment_id": inst.id,
            "installment_no": inst.installment_no,
            "payment_date": inst.payment_date.isoformat(),
            "principal_amount": float(inst.principal_amount),
            "interest_amount": float(inst.interest_amount),
            "admin_fee": float(inst.admin_fee),
        },
    )
    await db.delete(inst)
    await db.flush()

    rem_res = await db.execute(
        select(LoanInstallment).where(LoanInstallment.loan_id == loan_id)
    )
    remaining_insts = list(rem_res.scalars().all())
    new_paid = Decimal(str(round(sum(float(i.principal_amount or 0) for i in remaining_insts), 2)))
    loan.paid_principal = new_paid
    loan.status = "paid_off" if (Decimal(str(loan.principal_amount)) - new_paid) <= Decimal("0.01") else "active"
    loan.updated_at = datetime.utcnow()
    await db.flush()
    return await get_loan_by_id(db, loan.id) or loan


async def delete_loan(
    db: AsyncSession,
    loan_id: int,
    *,
    actor: str = "system",
) -> bool:
    loan = await get_loan_by_id(db, loan_id)
    if not loan:
        return False

    await ensure_period_open(db, loan.disbursement_date)
    for inst in list(getattr(loan, "installments", None) or []):
        await ensure_period_open(db, inst.payment_date)

    await record_expense_log(
        db,
        expense_id=None,
        entity_type="loan",
        entity_id=loan.id,
        action="LOAN_DELETE",
        actor=actor,
        details={
            "deleted_loan": {
                "loan_id": loan.id,
                "loan_name": loan.loan_name,
                "lender_name": loan.lender_name,
                "disbursement_date": loan.disbursement_date.isoformat(),
                "principal_amount": float(loan.principal_amount),
                "paid_principal": float(loan.paid_principal),
            },
            "loan_name": loan.loan_name,
            "amount": float(loan.principal_amount),
        },
    )
    await db.delete(loan)
    await db.flush()
    return True
