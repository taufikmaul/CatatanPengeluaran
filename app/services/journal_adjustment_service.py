"""
app/services/journal_adjustment_service.py — Layanan Jurnal Penyesuaian Manual Seimbang (Debit == Kredit)
"""
from __future__ import annotations

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Any

from fastapi import HTTPException
from sqlalchemy import and_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.bank_account import BankAccount
from app.models.journal_adjustment import JournalAdjustment, JournalAdjustmentLine
from app.services.accounting_lock_service import ensure_period_open
from app.services.expense_service import record_expense_log

ALLOWED_GROUPS = {"ASET", "KEWAJIBAN", "EKUITAS", "PENDAPATAN", "HPP", "OPEX", "NON_OP"}


def serialize_journal_adjustment(j: JournalAdjustment) -> dict[str, Any]:
    lines = list(getattr(j, "lines", None) or [])
    total_debit = round(sum(float(l.debit or 0) for l in lines), 2)
    total_credit = round(sum(float(l.credit or 0) for l in lines), 2)
    return {
        "id": j.id,
        "journal_date": j.journal_date.isoformat() if j.journal_date else None,
        "journal_no": j.journal_no,
        "description": j.description,
        "status": j.status,
        "created_by": j.created_by or "",
        "notes": j.notes or "",
        "actor": j.actor or "system",
        "total_debit": total_debit,
        "total_credit": total_credit,
        "lines": [
            {
                "id": l.id,
                "account_code": l.account_code,
                "account_name": l.account_name,
                "account_group": l.account_group,
                "bank_account_id": l.bank_account_id,
                "debit": float(l.debit or 0),
                "credit": float(l.credit or 0),
                "memo": l.memo or "",
            }
            for l in lines
        ],
        "created_at": j.created_at.isoformat() if j.created_at else None,
        "updated_at": j.updated_at.isoformat() if getattr(j, "updated_at", None) else None,
    }


async def list_journal_adjustments(
    db: AsyncSession,
    *,
    start_date: date | None = None,
    end_date: date | None = None,
    status_filter: str | None = None,
    limit: int = 100,
) -> list[JournalAdjustment]:
    conditions = []
    if start_date:
        conditions.append(JournalAdjustment.journal_date >= start_date)
    if end_date:
        conditions.append(JournalAdjustment.journal_date <= end_date)
    if status_filter and status_filter.strip().lower() != "all":
        conditions.append(JournalAdjustment.status == status_filter.strip().lower())
    where_clause = and_(*conditions) if conditions else True
    res = await db.execute(
        select(JournalAdjustment)
        .where(where_clause)
        .order_by(JournalAdjustment.journal_date.desc(), JournalAdjustment.id.desc())
        .limit(limit)
    )
    return list(res.scalars().all())


async def create_journal_adjustment(
    db: AsyncSession,
    data: dict[str, Any],
    *,
    actor: str = "system",
) -> JournalAdjustment:
    j_raw = data.get("journal_date") or date.today()
    j_date = j_raw if isinstance(j_raw, date) else date.fromisoformat(str(j_raw)[:10])
    await ensure_period_open(db, j_date)

    raw_lines = data.get("lines") or []
    if len(raw_lines) < 2:
        raise HTTPException(status_code=400, detail="Jurnal penyesuaian minimal memiliki 2 baris (Debit & Kredit).")

    total_debit = Decimal("0")
    total_credit = Decimal("0")
    prepared_lines: list[JournalAdjustmentLine] = []

    for idx, ln in enumerate(raw_lines, start=1):
        grp = str(ln["account_group"]).strip().upper()
        if grp not in ALLOWED_GROUPS:
            raise HTTPException(status_code=400, detail=f"Baris {idx}: account_group '{grp}' tidak valid.")
        debit_val = Decimal(str(round(max(0.0, float(ln.get("debit") or 0)), 2)))
        credit_val = Decimal(str(round(max(0.0, float(ln.get("credit") or 0)), 2)))
        if debit_val == 0 and credit_val == 0:
            raise HTTPException(status_code=400, detail=f"Baris {idx}: Debit atau Kredit harus lebih besar dari 0.")
        if debit_val > 0 and credit_val > 0:
            raise HTTPException(status_code=400, detail=f"Baris {idx}: Satu baris tidak boleh mengisi Debit dan Kredit sekaligus.")

        bank_acc_id = ln.get("bank_account_id")
        if bank_acc_id is not None:
            acc = await db.get(BankAccount, int(bank_acc_id))
            if not acc:
                raise HTTPException(status_code=404, detail=f"Baris {idx}: Rekening #{bank_acc_id} tidak ditemukan.")

        total_debit += debit_val
        total_credit += credit_val
        prepared_lines.append(
            JournalAdjustmentLine(
                account_code=str(ln["account_code"]).strip(),
                account_name=str(ln["account_name"]).strip(),
                account_group=grp,
                bank_account_id=int(bank_acc_id) if bank_acc_id is not None else None,
                debit=debit_val,
                credit=credit_val,
                memo=(ln.get("memo") or "").strip() or None,
            )
        )

    if abs(total_debit - total_credit) > Decimal("0.01"):
        raise HTTPException(
            status_code=400,
            detail=(
                f"Jurnal tidak seimbang: Total Debit (Rp {float(total_debit):,.2f}) "
                f"!= Total Kredit (Rp {float(total_credit):,.2f})."
            ),
        )

    j_no = (data.get("journal_no") or "").strip() or f"JRN-{j_date.strftime('%Y%m%d')}-{uuid.uuid4().hex[:6].upper()}"
    dup_res = await db.execute(select(JournalAdjustment).where(JournalAdjustment.journal_no == j_no))
    if dup_res.scalar_one_or_none():
        raise HTTPException(status_code=400, detail=f"Nomor jurnal '{j_no}' sudah digunakan.")

    journal = JournalAdjustment(
        journal_date=j_date,
        journal_no=j_no,
        description=str(data["description"]).strip(),
        status="posted",
        created_by=(data.get("created_by") or "").strip() or None,
        notes=(data.get("notes") or "").strip() or None,
        actor=actor,
        lines=prepared_lines,
    )
    db.add(journal)
    await db.flush()

    await record_expense_log(
        db,
        expense_id=None,
        entity_type="journal_adjustment",
        entity_id=journal.id,
        action="JOURNAL_CREATE",
        actor=actor,
        details={
            "journal_id": journal.id,
            "journal_no": journal.journal_no,
            "journal_date": journal.journal_date.isoformat(),
            "description": journal.description,
            "amount": float(total_debit),
            "lines": [
                {
                    "account_code": l.account_code,
                    "account_name": l.account_name,
                    "account_group": l.account_group,
                    "debit": float(l.debit),
                    "credit": float(l.credit),
                }
                for l in prepared_lines
            ],
        },
    )
    await db.flush()
    res = await db.execute(select(JournalAdjustment).where(JournalAdjustment.id == journal.id))
    return res.scalar_one_or_none() or journal


async def void_or_delete_journal_adjustment(
    db: AsyncSession,
    journal_id: int,
    *,
    actor: str = "system",
) -> bool:
    res = await db.execute(select(JournalAdjustment).where(JournalAdjustment.id == journal_id))
    journal = res.scalar_one_or_none()
    if not journal:
        return False

    await ensure_period_open(db, journal.journal_date)

    total_debit = round(sum(float(l.debit or 0) for l in (journal.lines or [])), 2)
    await record_expense_log(
        db,
        expense_id=None,
        entity_type="journal_adjustment",
        entity_id=journal.id,
        action="JOURNAL_DELETE",
        actor=actor,
        details={
            "journal_id": journal.id,
            "journal_no": journal.journal_no,
            "journal_date": journal.journal_date.isoformat(),
            "description": journal.description,
            "amount": total_debit,
        },
    )
    await db.delete(journal)
    await db.flush()
    return True
