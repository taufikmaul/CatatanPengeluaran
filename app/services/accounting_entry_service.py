"""
app/services/accounting_entry_service.py — Layanan Transaksi Akuntansi Non-Rutin
(Modal Setor, Prive, Pendapatan/Beban Non-Op, Selisih Kasir, Uang Jaminan/Deposit, Pajak, Retur Pembelian)
"""
from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy import and_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.accounting_entry import AccountingEntry
from app.models.bank_account import BankAccount
from app.models.expense import Expense
from app.services.accounting_lock_service import ensure_period_open
from app.services.expense_service import record_expense_log
from app.utils.transfer_helpers import parse_transfer_datetime, validate_safe_proof_url

ENTRY_TYPE_META: dict[str, dict[str, Any]] = {
    "modal_setor": {
        "label": "Setor Modal Pemilik",
        "default_direction": "in",
        "allowed_directions": ("in",),
        "default_code": "3-1200",
        "admin_only": True,
    },
    "prive": {
        "label": "Prive / Penarikan Pemilik",
        "default_direction": "out",
        "allowed_directions": ("out",),
        "default_code": "3-3000",
        "admin_only": True,
    },
    "pendapatan_lain": {
        "label": "Pendapatan Non-Operasional",
        "default_direction": "in",
        "allowed_directions": ("in",),
        "default_code": "4-2000",
        "admin_only": False,
    },
    "beban_lain": {
        "label": "Beban Non-Operasional",
        "default_direction": "out",
        "allowed_directions": ("out",),
        "default_code": "6-1000",
        "admin_only": False,
    },
    "cash_over_short": {
        "label": "Selisih Kasir (Cash Over/Short)",
        "default_direction": "out",
        "allowed_directions": ("in", "out"),
        "default_code": "6-1100",
        "admin_only": False,
    },
    "security_deposit": {
        "label": "Uang Jaminan / Deposit Disetor",
        "default_direction": "out",
        "allowed_directions": ("out",),
        "default_code": "1-2300",
        "admin_only": False,
    },
    "deposit_refund": {
        "label": "Pengembalian Uang Jaminan",
        "default_direction": "in",
        "allowed_directions": ("in",),
        "default_code": "1-2300",
        "admin_only": False,
    },
    "tax_accrual": {
        "label": "Pencatatan Pajak Terutang",
        "default_direction": "none",
        "allowed_directions": ("none",),
        "default_code": "2-1400",
        "admin_only": True,
    },
    "tax_payment": {
        "label": "Pembayaran / Setor Pajak",
        "default_direction": "out",
        "allowed_directions": ("out",),
        "default_code": "2-1400",
        "admin_only": True,
    },
    "purchase_return": {
        "label": "Retur Pembelian Supplier",
        "default_direction": "in",
        "allowed_directions": ("in", "none"),
        "default_code": "5-1990",
        "admin_only": False,
    },
}


def resolve_entry_direction_and_code(
    entry_type: str,
    requested_direction: str | None = None,
    requested_code: str | None = None,
) -> tuple[str, str]:
    meta = ENTRY_TYPE_META.get(entry_type)
    if not meta:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Jenis transaksi '{entry_type}' tidak dikenal.",
        )

    direction = (requested_direction or meta["default_direction"]).strip().lower()
    if direction not in meta["allowed_directions"]:
        allowed = ", ".join(meta["allowed_directions"])
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Arah transaksi '{direction}' tidak valid untuk {entry_type} (diizinkan: {allowed}).",
        )

    code = (requested_code or "").strip()
    if not code:
        if entry_type == "cash_over_short":
            code = "4-2100" if direction == "in" else "6-1100"
        else:
            code = meta["default_code"]
    return direction, code


def is_admin_only_entry_type(entry_type: str) -> bool:
    return bool(ENTRY_TYPE_META.get(entry_type, {}).get("admin_only", False))


def serialize_accounting_entry(entry: AccountingEntry) -> dict[str, Any]:
    return {
        "id": entry.id,
        "entry_type": entry.entry_type,
        "entry_label": ENTRY_TYPE_META.get(entry.entry_type, {}).get("label", entry.entry_type),
        "direction": entry.direction,
        "entry_date": entry.entry_date.isoformat() if entry.entry_date else None,
        "transacted_at": entry.transacted_at.isoformat() if entry.transacted_at else None,
        "bank_account_id": entry.bank_account_id,
        "bank_account_name": entry.bank_account.name if getattr(entry, "bank_account", None) else None,
        "expense_id": entry.expense_id,
        "amount": float(entry.amount or 0),
        "account_code": entry.account_code,
        "counterparty": entry.counterparty or "",
        "reference_no": entry.reference_no or "",
        "proof_url": entry.proof_url or "",
        "proof_name": entry.proof_name or "",
        "performed_by": entry.performed_by or "",
        "notes": entry.notes or "",
        "actor": entry.actor or "system",
        "created_at": entry.created_at.isoformat() if entry.created_at else None,
        "updated_at": entry.updated_at.isoformat() if getattr(entry, "updated_at", None) else None,
    }


def _build_entry_snapshot(entry: AccountingEntry, acc_name: str | None) -> dict[str, Any]:
    return {
        "entry_id": entry.id,
        "entry_type": entry.entry_type,
        "direction": entry.direction,
        "entry_date": entry.entry_date.isoformat() if entry.entry_date else None,
        "transacted_at": entry.transacted_at.isoformat() if entry.transacted_at else None,
        "bank_account_id": entry.bank_account_id,
        "bank_account_name": acc_name,
        "expense_id": entry.expense_id,
        "amount": float(entry.amount or 0),
        "account_code": entry.account_code,
        "counterparty": entry.counterparty,
        "reference_no": entry.reference_no,
        "proof_url": entry.proof_url,
        "proof_name": entry.proof_name,
        "performed_by": entry.performed_by,
        "notes": entry.notes,
    }


async def _validate_account_and_expense(
    db: AsyncSession,
    *,
    direction: str,
    bank_account_id: int | None,
    expense_id: int | None,
) -> tuple[int | None, str | None]:
    resolved_acc_id = bank_account_id
    acc_name: str | None = None

    if resolved_acc_id is not None:
        acc = await db.get(BankAccount, int(resolved_acc_id))
        if not acc:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Rekening #{resolved_acc_id} tidak ditemukan.",
            )
        resolved_acc_id = acc.id
        acc_name = acc.name
    elif direction in ("in", "out"):
        res = await db.execute(
            select(BankAccount)
            .where(BankAccount.is_active == True)  # noqa: E712
            .order_by(BankAccount.is_default.desc(), BankAccount.sort_order.asc(), BankAccount.id.asc())
            .limit(1)
        )
        default_acc = res.scalar_one_or_none()
        if default_acc:
            resolved_acc_id = default_acc.id
            acc_name = default_acc.name

    if expense_id is not None:
        exp = await db.get(Expense, int(expense_id))
        if not exp:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Transaksi pengeluaran #{expense_id} tidak ditemukan.",
            )

    return resolved_acc_id, acc_name


async def list_accounting_entries(
    db: AsyncSession,
    *,
    entry_type: str | None = None,
    start_date: date | None = None,
    end_date: date | None = None,
    bank_account_id: int | None = None,
    limit: int = 200,
) -> list[AccountingEntry]:
    conditions = []
    if entry_type and entry_type.strip().upper() != "ALL":
        conditions.append(AccountingEntry.entry_type == entry_type.strip().lower())
    if start_date:
        conditions.append(AccountingEntry.entry_date >= start_date)
    if end_date:
        conditions.append(AccountingEntry.entry_date <= end_date)
    if bank_account_id is not None:
        conditions.append(AccountingEntry.bank_account_id == bank_account_id)

    where_clause = and_(*conditions) if conditions else True
    res = await db.execute(
        select(AccountingEntry)
        .where(where_clause)
        .order_by(AccountingEntry.entry_date.desc(), AccountingEntry.id.desc())
        .limit(limit)
    )
    return list(res.scalars().all())


async def create_accounting_entry(
    db: AsyncSession,
    data: dict[str, Any],
    *,
    actor: str = "system",
) -> AccountingEntry:
    entry_type = str(data["entry_type"]).strip().lower()
    direction, code = resolve_entry_direction_and_code(
        entry_type,
        data.get("direction"),
        data.get("account_code"),
    )

    raw_dt = data.get("transacted_at")
    raw_date = data.get("entry_date")
    if raw_dt is not None and str(raw_dt).strip() != "":
        dt_val = parse_transfer_datetime(raw_dt)
        e_date = dt_val.date()
    elif raw_date is not None:
        e_date = raw_date if isinstance(raw_date, date) else date.fromisoformat(str(raw_date)[:10])
        dt_val = parse_transfer_datetime(None, fallback_date=e_date)
    else:
        dt_val = parse_transfer_datetime(None)
        e_date = dt_val.date()

    await ensure_period_open(db, e_date)

    amt = Decimal(str(round(float(data["amount"]), 2)))
    if amt <= 0:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Nominal transaksi harus lebih besar dari 0.",
        )

    safe_proof = validate_safe_proof_url(data.get("proof_url"))
    clean_proof_name = (data.get("proof_name") or "").strip() or None
    if not safe_proof:
        clean_proof_name = None

    exp_id = int(data["expense_id"]) if data.get("expense_id") is not None else None
    raw_acc_id = int(data["bank_account_id"]) if data.get("bank_account_id") is not None else None
    resolved_acc_id, acc_name = await _validate_account_and_expense(
        db, direction=direction, bank_account_id=raw_acc_id, expense_id=exp_id
    )

    entry = AccountingEntry(
        entry_type=entry_type,
        direction=direction,
        entry_date=e_date,
        transacted_at=dt_val,
        bank_account_id=resolved_acc_id if direction in ("in", "out") else None,
        expense_id=exp_id,
        amount=amt,
        account_code=code,
        counterparty=(data.get("counterparty") or "").strip() or None,
        reference_no=(data.get("reference_no") or "").strip() or None,
        proof_url=safe_proof,
        proof_name=clean_proof_name,
        performed_by=(data.get("performed_by") or "").strip() or None,
        notes=(data.get("notes") or "").strip() or None,
        actor=actor,
    )
    db.add(entry)
    await db.flush()

    await record_expense_log(
        db,
        expense_id=None,
        entity_type="accounting_entry",
        entity_id=entry.id,
        action="ACCOUNTING_ENTRY_CREATE",
        actor=actor,
        details=_build_entry_snapshot(entry, acc_name if entry.bank_account_id else None),
    )
    await db.flush()
    await db.refresh(entry)
    return entry


async def update_accounting_entry(
    db: AsyncSession,
    entry_id: int,
    updates: dict[str, Any],
    *,
    actor: str = "system",
) -> AccountingEntry:
    entry = await db.get(AccountingEntry, entry_id)
    if not entry:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Transaksi akuntansi tidak ditemukan.",
        )

    await ensure_period_open(db, entry.entry_date)
    old_acc = await db.get(BankAccount, entry.bank_account_id) if entry.bank_account_id else None
    old_snap = _build_entry_snapshot(entry, old_acc.name if old_acc else None)

    new_type = str(updates["entry_type"]).strip().lower() if updates.get("entry_type") else entry.entry_type
    req_dir = updates["direction"] if "direction" in updates and updates["direction"] is not None else entry.direction
    req_code = updates["account_code"] if "account_code" in updates else entry.account_code
    new_dir, new_code = resolve_entry_direction_and_code(new_type, req_dir, req_code)

    if "transacted_at" in updates and updates["transacted_at"] is not None:
        dt_val = parse_transfer_datetime(updates["transacted_at"])
        entry.transacted_at = dt_val
        entry.entry_date = dt_val.date()
    elif "entry_date" in updates and updates["entry_date"] is not None:
        d_val = updates["entry_date"]
        e_date = d_val if isinstance(d_val, date) else date.fromisoformat(str(d_val)[:10])
        entry.entry_date = e_date
        if entry.transacted_at is not None:
            entry.transacted_at = datetime.combine(e_date, entry.transacted_at.time())
        else:
            entry.transacted_at = parse_transfer_datetime(None, fallback_date=e_date)

    await ensure_period_open(db, entry.entry_date)

    if "amount" in updates and updates["amount"] is not None:
        amt = Decimal(str(round(float(updates["amount"]), 2)))
        if amt <= 0:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Nominal transaksi harus lebih besar dari 0.",
            )
        entry.amount = amt

    raw_acc = updates["bank_account_id"] if "bank_account_id" in updates else entry.bank_account_id
    raw_exp = updates["expense_id"] if "expense_id" in updates else entry.expense_id
    resolved_acc_id, acc_name = await _validate_account_and_expense(
        db,
        direction=new_dir,
        bank_account_id=int(raw_acc) if raw_acc is not None else None,
        expense_id=int(raw_exp) if raw_exp is not None else None,
    )

    entry.entry_type = new_type
    entry.direction = new_dir
    entry.account_code = new_code
    entry.bank_account_id = resolved_acc_id if new_dir in ("in", "out") else None
    entry.expense_id = int(raw_exp) if raw_exp is not None else None

    for str_field in ("counterparty", "reference_no", "performed_by", "notes"):
        if str_field in updates:
            setattr(entry, str_field, (updates[str_field] or "").strip() or None)

    if "proof_url" in updates:
        safe_url = validate_safe_proof_url(updates["proof_url"])
        entry.proof_url = safe_url
        if not safe_url:
            entry.proof_name = None
    if "proof_name" in updates:
        entry.proof_name = (updates["proof_name"] or "").strip() or None if entry.proof_url else None

    entry.updated_at = datetime.utcnow()
    await db.flush()

    new_snap = _build_entry_snapshot(entry, acc_name if entry.bank_account_id else None)
    changes: dict[str, dict[str, Any]] = {}
    for k in (
        "entry_type", "direction", "entry_date", "amount",
        "bank_account_name", "account_code", "counterparty",
        "reference_no", "proof_url", "performed_by", "notes",
    ):
        if str(old_snap.get(k) or "") != str(new_snap.get(k) or ""):
            changes[k] = {"old": old_snap.get(k), "new": new_snap.get(k)}

    if changes:
        await record_expense_log(
            db,
            expense_id=None,
            entity_type="accounting_entry",
            entity_id=entry.id,
            action="ACCOUNTING_ENTRY_UPDATE",
            actor=actor,
            details={**new_snap, "changes": changes},
        )
    await db.flush()
    await db.refresh(entry)
    return entry


async def delete_accounting_entry(
    db: AsyncSession,
    entry_id: int,
    *,
    actor: str = "system",
) -> bool:
    entry = await db.get(AccountingEntry, entry_id)
    if not entry:
        return False

    await ensure_period_open(db, entry.entry_date)
    acc = await db.get(BankAccount, entry.bank_account_id) if entry.bank_account_id else None
    snapshot = _build_entry_snapshot(entry, acc.name if acc else None)

    await record_expense_log(
        db,
        expense_id=None,
        entity_type="accounting_entry",
        entity_id=entry.id,
        action="ACCOUNTING_ENTRY_DELETE",
        actor=actor,
        details={"deleted_entry": snapshot},
    )
    await db.delete(entry)
    await db.flush()
    return True
