"""
app/services/prepaid_service.py — Layanan Beban Dibayar Dimuka (Prepaid) & Amortisasi Bulanan Idempoten
"""
from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy import and_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.bank_account import BankAccount
from app.models.prepaid_expense import PrepaidAmortization, PrepaidExpense
from app.services.accounting_lock_service import ensure_period_open
from app.services.expense_service import record_expense_log
from app.utils.transfer_helpers import validate_safe_proof_url


def _month_index(y: int, m: int) -> int:
    return y * 12 + m


def _last_day_of_month(y: int, m: int) -> date:
    if m == 12:
        next_first = date(y + 1, 1, 1)
    else:
        next_first = date(y, m + 1, 1)
    from datetime import timedelta
    return next_first - timedelta(days=1)


def serialize_prepaid_amortization(a: PrepaidAmortization) -> dict[str, Any]:
    return {
        "id": a.id,
        "prepaid_id": a.prepaid_id,
        "period_year": a.period_year,
        "period_month": a.period_month,
        "period_label": f"{a.period_year:04d}-{a.period_month:02d}",
        "amortization_date": a.amortization_date.isoformat() if a.amortization_date else None,
        "amount": float(a.amount or 0),
        "notes": a.notes or "",
        "actor": a.actor or "system",
        "created_at": a.created_at.isoformat() if a.created_at else None,
    }


def serialize_prepaid(p: PrepaidExpense) -> dict[str, Any]:
    total = float(p.total_amount or 0)
    amortizations = list(getattr(p, "amortizations", None) or [])
    amortized_total = round(sum(float(a.amount or 0) for a in amortizations), 2)
    remaining = max(0.0, round(total - amortized_total, 2))
    dur = max(1, int(p.duration_months or 1))
    return {
        "id": p.id,
        "name": p.name,
        "category": p.category,
        "vendor_name": p.vendor_name or "",
        "payment_date": p.payment_date.isoformat() if p.payment_date else None,
        "start_month": p.start_month.isoformat() if p.start_month else None,
        "duration_months": dur,
        "total_amount": total,
        "monthly_estimate": round(total / dur, 2),
        "amortized_total": amortized_total,
        "remaining_unamortized": remaining,
        "bank_account_id": p.bank_account_id,
        "bank_account_name": p.bank_account.name if getattr(p, "bank_account", None) else None,
        "status": p.status,
        "reference_no": p.reference_no or "",
        "proof_url": p.proof_url or "",
        "proof_name": p.proof_name or "",
        "paid_by": p.paid_by or "",
        "notes": p.notes or "",
        "actor": p.actor or "system",
        "amortizations": [serialize_prepaid_amortization(a) for a in amortizations],
        "created_at": p.created_at.isoformat() if p.created_at else None,
        "updated_at": p.updated_at.isoformat() if getattr(p, "updated_at", None) else None,
    }


async def _resolve_bank_account(db: AsyncSession, bank_account_id: int | None) -> tuple[int | None, str | None]:
    if bank_account_id is not None:
        acc = await db.get(BankAccount, int(bank_account_id))
        if not acc:
            raise HTTPException(status_code=404, detail=f"Rekening #{bank_account_id} tidak ditemukan.")
        return acc.id, acc.name
    res = await db.execute(
        select(BankAccount)
        .where(BankAccount.is_active == True)  # noqa: E712
        .order_by(BankAccount.is_default.desc(), BankAccount.sort_order.asc(), BankAccount.id.asc())
        .limit(1)
    )
    acc = res.scalar_one_or_none()
    return (acc.id, acc.name) if acc else (None, None)


async def list_prepaid_expenses(
    db: AsyncSession,
    *,
    status_filter: str | None = None,
    limit: int = 100,
) -> list[PrepaidExpense]:
    stmt = select(PrepaidExpense)
    if status_filter and status_filter.strip().lower() != "all":
        stmt = stmt.where(PrepaidExpense.status == status_filter.strip().lower())
    stmt = stmt.order_by(PrepaidExpense.payment_date.desc(), PrepaidExpense.id.desc()).limit(limit)
    res = await db.execute(stmt)
    return list(res.scalars().all())


async def get_prepaid_by_id(db: AsyncSession, prepaid_id: int) -> PrepaidExpense | None:
    res = await db.execute(select(PrepaidExpense).where(PrepaidExpense.id == prepaid_id))
    return res.scalar_one_or_none()


async def create_prepaid_expense(
    db: AsyncSession,
    data: dict[str, Any],
    *,
    actor: str = "system",
) -> PrepaidExpense:
    p_date_raw = data.get("payment_date") or date.today()
    p_date = p_date_raw if isinstance(p_date_raw, date) else date.fromisoformat(str(p_date_raw)[:10])
    s_raw = data["start_month"]
    s_date_parsed = s_raw if isinstance(s_raw, date) else date.fromisoformat(str(s_raw)[:10])
    start_month = date(s_date_parsed.year, s_date_parsed.month, 1)

    await ensure_period_open(db, p_date)

    dur = int(data["duration_months"])
    if dur < 1:
        raise HTTPException(status_code=400, detail="Durasi manfaat minimal 1 bulan.")
    total_amt = Decimal(str(round(float(data["total_amount"]), 2)))
    if total_amt <= Decimal("0"):
        raise HTTPException(status_code=400, detail="Nominal beban dibayar dimuka harus > 0.")

    acc_id, acc_name = await _resolve_bank_account(db, data.get("bank_account_id"))
    safe_proof = validate_safe_proof_url(data.get("proof_url"))
    clean_proof_name = (data.get("proof_name") or "").strip() or None
    if not safe_proof:
        clean_proof_name = None

    prepaid = PrepaidExpense(
        name=str(data["name"]).strip(),
        category=str(data.get("category") or "Sewa").strip(),
        vendor_name=(data.get("vendor_name") or "").strip() or None,
        payment_date=p_date,
        start_month=start_month,
        duration_months=dur,
        total_amount=total_amt,
        bank_account_id=acc_id,
        status="active",
        reference_no=(data.get("reference_no") or "").strip() or None,
        proof_url=safe_proof,
        proof_name=clean_proof_name,
        paid_by=(data.get("paid_by") or "").strip() or None,
        notes=(data.get("notes") or "").strip() or None,
        actor=actor,
    )
    db.add(prepaid)
    await db.flush()

    await record_expense_log(
        db,
        expense_id=None,
        entity_type="prepaid",
        entity_id=prepaid.id,
        action="PREPAID_CREATE",
        actor=actor,
        details={
            "prepaid_id": prepaid.id,
            "name": prepaid.name,
            "category": prepaid.category,
            "payment_date": prepaid.payment_date.isoformat(),
            "start_month": prepaid.start_month.isoformat(),
            "duration_months": dur,
            "total_amount": float(prepaid.total_amount),
            "bank_account_id": acc_id,
            "bank_account_name": acc_name,
            "reference_no": prepaid.reference_no,
            "proof_url": prepaid.proof_url,
        },
    )
    await db.flush()
    return await get_prepaid_by_id(db, prepaid.id) or prepaid


async def generate_prepaid_amortizations_for_period(
    db: AsyncSession,
    period_year: int,
    period_month: int,
    *,
    prepaid_id: int | None = None,
    actor: str = "system",
) -> list[dict[str, Any]]:
    """
    Generate baris amortisasi bulanan secara idempoten untuk seluruh kontrak Prepaid aktif
    yang masa manfaatnya mencakup (period_year, period_month).
    """
    y, m = int(period_year), int(period_month)
    await ensure_period_open(db, period_year=y, period_month=m)
    target_idx = _month_index(y, m)
    amort_date = _last_day_of_month(y, m)

    stmt = select(PrepaidExpense).where(PrepaidExpense.status.in_(["active", "completed"]))
    if prepaid_id is not None:
        stmt = stmt.where(PrepaidExpense.id == prepaid_id)
    res = await db.execute(stmt)
    contracts = list(res.scalars().all())

    created_records: list[dict[str, Any]] = []
    for p in contracts:
        start_idx = _month_index(p.start_month.year, p.start_month.month)
        end_idx = start_idx + int(p.duration_months) - 1
        if not (start_idx <= target_idx <= end_idx):
            continue

        # Cek apakah sudah diamortisasi pada periode ini (idempoten)
        existing_res = await db.execute(
            select(PrepaidAmortization).where(
                and_(
                    PrepaidAmortization.prepaid_id == p.id,
                    PrepaidAmortization.period_year == y,
                    PrepaidAmortization.period_month == m,
                )
            )
        )
        if existing_res.scalar_one_or_none() is not None:
            continue

        all_existing_res = await db.execute(
            select(PrepaidAmortization).where(PrepaidAmortization.prepaid_id == p.id)
        )
        prior_amorts = list(all_existing_res.scalars().all())
        already_amortized = round(sum(float(a.amount or 0) for a in prior_amorts), 2)
        total_val = float(p.total_amount or 0)
        remaining = max(0.0, round(total_val - already_amortized, 2))
        if remaining <= 0.01:
            p.status = "completed"
            continue

        if target_idx == end_idx:
            amt_val = remaining
        else:
            amt_val = min(remaining, round(total_val / int(p.duration_months), 2))

        amort = PrepaidAmortization(
            prepaid_id=p.id,
            period_year=y,
            period_month=m,
            amortization_date=amort_date,
            amount=Decimal(str(amt_val)),
            notes=f"Amortisasi {p.name} ({m:02d}/{y})",
            actor=actor,
        )
        db.add(amort)

        new_remaining = round(remaining - amt_val, 2)
        p.status = "completed" if new_remaining <= 0.01 else "active"
        p.updated_at = datetime.utcnow()
        await db.flush()

        await record_expense_log(
            db,
            expense_id=None,
            entity_type="prepaid",
            entity_id=p.id,
            action="PREPAID_AMORTIZATION",
            actor=actor,
            details={
                "prepaid_id": p.id,
                "name": p.name,
                "category": p.category,
                "period_year": y,
                "period_month": m,
                "amount": amt_val,
                "remaining_unamortized": max(0.0, new_remaining),
            },
        )
        created_records.append(serialize_prepaid_amortization(amort))

    await db.flush()
    return created_records


async def delete_prepaid_expense(
    db: AsyncSession,
    prepaid_id: int,
    *,
    actor: str = "system",
) -> bool:
    p = await get_prepaid_by_id(db, prepaid_id)
    if not p:
        return False

    await ensure_period_open(db, p.payment_date)
    for a in list(getattr(p, "amortizations", None) or []):
        await ensure_period_open(db, a.amortization_date)

    await record_expense_log(
        db,
        expense_id=None,
        entity_type="prepaid",
        entity_id=p.id,
        action="PREPAID_DELETE",
        actor=actor,
        details={
            "deleted_prepaid": {
                "prepaid_id": p.id,
                "name": p.name,
                "category": p.category,
                "payment_date": p.payment_date.isoformat(),
                "total_amount": float(p.total_amount),
            },
            "name": p.name,
            "total_amount": float(p.total_amount),
        },
    )
    await db.delete(p)
    await db.flush()
    return True
