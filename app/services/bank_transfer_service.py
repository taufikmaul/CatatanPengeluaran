"""
app/services/bank_transfer_service.py — Layanan CRUD Transfer Antar Rekening & Sinkronisasi Log Audit
"""
from __future__ import annotations

from datetime import date, datetime
from typing import Any
from fastapi import HTTPException, status
from sqlalchemy import and_, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.bank_account import BankAccount
from app.models.bank_transfer import BankTransfer
from app.models.expense_log import ExpenseLog
from app.services.accounting_lock_service import ensure_period_open
from app.services.expense_service import record_expense_log
from app.utils.transfer_helpers import parse_transfer_datetime, validate_safe_proof_url


def serialize_bank_transfer(t: BankTransfer) -> dict[str, Any]:
    return {
        "id": t.id,
        "transfer_date": t.transfer_date.isoformat() if t.transfer_date else None,
        "transferred_at": t.transferred_at.isoformat() if t.transferred_at else None,
        "from_account_id": t.from_account_id,
        "from_account_name": t.from_account.name if t.from_account else None,
        "to_account_id": t.to_account_id,
        "to_account_name": t.to_account.name if t.to_account else None,
        "amount": float(t.amount or 0.0),
        "admin_fee": float(t.admin_fee or 0.0),
        "transfer_type": t.transfer_type,
        "reference_no": t.reference_no or "",
        "transferred_by": t.transferred_by or "",
        "proof_url": t.proof_url or "",
        "proof_name": t.proof_name or "",
        "notes": t.notes or "",
        "actor": t.actor or "system",
        "created_at": t.created_at.isoformat() if t.created_at else None,
        "updated_at": t.updated_at.isoformat() if getattr(t, "updated_at", None) else None,
    }


def _build_transfer_snapshot(
    tr: BankTransfer,
    from_name: str | None,
    to_name: str | None,
) -> dict[str, Any]:
    return {
        "transfer_id": tr.id,
        "transfer_type": tr.transfer_type,
        "from_account_id": tr.from_account_id,
        "from_account_name": from_name or f"Rekening #{tr.from_account_id}",
        "to_account_id": tr.to_account_id,
        "to_account_name": to_name or f"Rekening #{tr.to_account_id}",
        "amount": float(tr.amount or 0.0),
        "admin_fee": float(tr.admin_fee or 0.0),
        "transfer_date": tr.transfer_date.isoformat() if tr.transfer_date else None,
        "transferred_at": tr.transferred_at.isoformat() if tr.transferred_at else None,
        "transferred_by": tr.transferred_by or None,
        "reference_no": tr.reference_no or None,
        "proof_url": tr.proof_url or None,
        "proof_name": tr.proof_name or None,
        "notes": tr.notes or None,
    }


async def list_bank_transfers(
    db: AsyncSession,
    *,
    start_date: date | None = None,
    end_date: date | None = None,
    account_id: int | None = None,
    limit: int = 200,
) -> list[BankTransfer]:
    conditions = []
    if start_date:
        conditions.append(BankTransfer.transfer_date >= start_date)
    if end_date:
        conditions.append(BankTransfer.transfer_date <= end_date)
    if account_id is not None:
        conditions.append(
            or_(
                BankTransfer.from_account_id == account_id,
                BankTransfer.to_account_id == account_id,
            )
        )
    where_clause = and_(*conditions) if conditions else True
    res = await db.execute(
        select(BankTransfer)
        .where(where_clause)
        .order_by(BankTransfer.transfer_date.desc(), BankTransfer.id.desc())
        .limit(limit)
    )
    return list(res.scalars().all())


async def create_bank_transfer(
    db: AsyncSession,
    data: dict[str, Any],
    actor: str = "system",
) -> BankTransfer:
    from_id = int(data["from_account_id"])
    to_id = int(data["to_account_id"])
    if from_id == to_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Rekening asal dan rekening tujuan tidak boleh sama.",
        )

    src = await db.get(BankAccount, from_id)
    dst = await db.get(BankAccount, to_id)
    if not src or not dst:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Rekening asal atau tujuan tidak ditemukan.",
        )

    raw_dt = data.get("transferred_at")
    raw_date = data.get("transfer_date")
    if raw_dt is not None and str(raw_dt).strip() != "":
        transferred_dt = parse_transfer_datetime(raw_dt)
        t_date = transferred_dt.date()
    elif raw_date is not None:
        t_date = raw_date if isinstance(raw_date, date) else date.fromisoformat(str(raw_date)[:10])
        transferred_dt = parse_transfer_datetime(None, fallback_date=t_date)
    else:
        transferred_dt = parse_transfer_datetime(None)
        t_date = transferred_dt.date()

    await ensure_period_open(db, t_date)

    safe_proof_url = validate_safe_proof_url(data.get("proof_url"))
    clean_proof_name = (data.get("proof_name") or "").strip() or None
    if not safe_proof_url:
        clean_proof_name = None

    tr = BankTransfer(
        transfer_date=t_date,
        transferred_at=transferred_dt,
        from_account_id=from_id,
        to_account_id=to_id,
        amount=float(data["amount"]),
        admin_fee=float(data.get("admin_fee") or 0.0),
        transfer_type=data.get("transfer_type") or "antar_rekening",
        reference_no=(data.get("reference_no") or "").strip() or None,
        transferred_by=(data.get("transferred_by") or "").strip() or None,
        proof_url=safe_proof_url,
        proof_name=clean_proof_name,
        notes=(data.get("notes") or "").strip() or None,
        actor=actor,
    )
    db.add(tr)
    await db.flush()

    await record_expense_log(
        db,
        expense_id=None,
        entity_type="bank_transfer",
        entity_id=tr.id,
        action="TRANSFER_CREATE",
        actor=actor,
        details=_build_transfer_snapshot(tr, src.name, dst.name),
    )
    await db.flush()
    await db.refresh(tr)
    return tr


async def update_bank_transfer(
    db: AsyncSession,
    transfer_id: int,
    updates: dict[str, Any],
    actor: str = "system",
) -> BankTransfer:
    tr = await db.get(BankTransfer, transfer_id)
    if not tr:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Data transfer tidak ditemukan.",
        )

    await ensure_period_open(db, tr.transfer_date)

    old_src = await db.get(BankAccount, tr.from_account_id)
    old_dst = await db.get(BankAccount, tr.to_account_id)
    old_snap = _build_transfer_snapshot(
        tr,
        old_src.name if old_src else None,
        old_dst.name if old_dst else None,
    )

    new_from_id = int(updates["from_account_id"]) if updates.get("from_account_id") is not None else tr.from_account_id
    new_to_id = int(updates["to_account_id"]) if updates.get("to_account_id") is not None else tr.to_account_id
    if new_from_id == new_to_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Rekening asal dan rekening tujuan tidak boleh sama.",
        )

    new_src = await db.get(BankAccount, new_from_id)
    new_dst = await db.get(BankAccount, new_to_id)
    if not new_src or not new_dst:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Rekening asal atau tujuan tidak ditemukan.",
        )

    tr.from_account_id = new_from_id
    tr.to_account_id = new_to_id

    if "transferred_at" in updates and updates["transferred_at"] is not None:
        dt_val = parse_transfer_datetime(updates["transferred_at"])
        tr.transferred_at = dt_val
        tr.transfer_date = dt_val.date()
    elif "transfer_date" in updates and updates["transfer_date"] is not None:
        d_val = updates["transfer_date"]
        t_date = d_val if isinstance(d_val, date) else date.fromisoformat(str(d_val)[:10])
        tr.transfer_date = t_date
        if tr.transferred_at is not None:
            tr.transferred_at = datetime.combine(t_date, tr.transferred_at.time())
        else:
            tr.transferred_at = parse_transfer_datetime(None, fallback_date=t_date)

    await ensure_period_open(db, tr.transfer_date)

    if "amount" in updates and updates["amount"] is not None:
        tr.amount = float(updates["amount"])
    if "admin_fee" in updates and updates["admin_fee"] is not None:
        tr.admin_fee = float(updates["admin_fee"])
    if "transfer_type" in updates and updates["transfer_type"] is not None:
        tr.transfer_type = str(updates["transfer_type"])
    if "reference_no" in updates:
        tr.reference_no = (updates["reference_no"] or "").strip() or None
    if "transferred_by" in updates:
        tr.transferred_by = (updates["transferred_by"] or "").strip() or None
    if "proof_url" in updates:
        safe_url = validate_safe_proof_url(updates["proof_url"])
        tr.proof_url = safe_url
        if not safe_url:
            tr.proof_name = None
    if "proof_name" in updates:
        tr.proof_name = (updates["proof_name"] or "").strip() or None if tr.proof_url else None
    if "notes" in updates:
        tr.notes = (updates["notes"] or "").strip() or None

    tr.updated_at = datetime.utcnow()

    new_snap = _build_transfer_snapshot(tr, new_src.name, new_dst.name)
    changes: dict[str, dict[str, Any]] = {}
    compare_fields = [
        ("from_account_name", "from_account"),
        ("to_account_name", "to_account"),
        ("transferred_at", "transferred_at"),
        ("transfer_date", "transfer_date"),
        ("transfer_type", "transfer_type"),
        ("amount", "amount"),
        ("admin_fee", "admin_fee"),
        ("reference_no", "reference_no"),
        ("transferred_by", "transferred_by"),
        ("proof_url", "proof_url"),
        ("notes", "notes"),
    ]
    for snap_key, diff_key in compare_fields:
        ov = old_snap.get(snap_key)
        nv = new_snap.get(snap_key)
        if str(ov or "") != str(nv or ""):
            changes[diff_key] = {"old": ov, "new": nv}

    if changes:
        await record_expense_log(
            db,
            expense_id=None,
            entity_type="bank_transfer",
            entity_id=tr.id,
            action="TRANSFER_UPDATE",
            actor=actor,
            details={
                **new_snap,
                "changes": changes,
            },
        )

    await db.flush()
    await db.refresh(tr)
    return tr


async def delete_bank_transfer(
    db: AsyncSession,
    transfer_id: int,
    actor: str = "system",
) -> bool:
    tr = await db.get(BankTransfer, transfer_id)
    if not tr:
        return False

    await ensure_period_open(db, tr.transfer_date)

    src = await db.get(BankAccount, tr.from_account_id)
    dst = await db.get(BankAccount, tr.to_account_id)
    snapshot = _build_transfer_snapshot(
        tr,
        src.name if src else None,
        dst.name if dst else None,
    )

    await record_expense_log(
        db,
        expense_id=None,
        entity_type="bank_transfer",
        entity_id=tr.id,
        action="TRANSFER_DELETE",
        actor=actor,
        details={"deleted_transfer": snapshot},
    )

    await db.delete(tr)
    await db.flush()
    return True


async def get_bank_transfer_logs(
    db: AsyncSession,
    transfer_id: int | None = None,
    limit: int = 100,
) -> list[ExpenseLog]:
    stmt = select(ExpenseLog).where(ExpenseLog.entity_type == "bank_transfer")
    if transfer_id is not None:
        stmt = stmt.where(ExpenseLog.entity_id == transfer_id)
    stmt = stmt.order_by(ExpenseLog.created_at.desc(), ExpenseLog.id.desc()).limit(limit)
    res = await db.execute(stmt)
    return list(res.scalars().all())
