"""
app/api/accounting_entries.py — REST API Transaksi Akuntansi Non-Rutin
(Modal, Prive, Non-Op, Selisih Kasir, Uang Jaminan/Deposit, Pajak, Retur Pembelian)
"""
from datetime import date
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import ensure_telegram_linked_for_request, get_current_actor_info, get_current_role, require_admin_role, require_roles
from app.services.staff_activity_notifier import notify_staff_activity
from app.api.schemas import AccountingEntryCreate, AccountingEntryUpdate
from app.database.connection import get_db
from app.models.accounting_entry import AccountingEntry
from app.services.accounting_entry_service import (
    create_accounting_entry,
    delete_accounting_entry,
    is_admin_only_entry_type,
    list_accounting_entries,
    serialize_accounting_entry,
    update_accounting_entry,
)

router = APIRouter(
    prefix="/accounting-entries",
    tags=["accounting-entries"],
    dependencies=[Depends(require_roles("admin", "accountant", "admin_input"))],
)


def _assert_entry_permission(role: str, entry_type: str) -> None:
    if is_admin_only_entry_type(entry_type) and role not in ("admin", "accountant"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Transaksi '{entry_type}' hanya dapat dicatat atau diubah oleh Owner / Super Admin.",
        )


@router.get("")
async def api_list_accounting_entries(
    entry_type: Optional[str] = Query(None),
    start_date: Optional[date] = Query(None),
    end_date: Optional[date] = Query(None),
    bank_account_id: Optional[int] = Query(None),
    limit: int = Query(200, ge=1, le=500),
    db: AsyncSession = Depends(get_db),
):
    rows = await list_accounting_entries(
        db,
        entry_type=entry_type,
        start_date=start_date,
        end_date=end_date,
        bank_account_id=bank_account_id,
        limit=limit,
    )
    return {"ok": True, "entries": [serialize_accounting_entry(r) for r in rows]}


@router.post("", status_code=status.HTTP_201_CREATED)
async def api_create_accounting_entry(
    payload: AccountingEntryCreate,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    await ensure_telegram_linked_for_request(db, request)
    actor_info = get_current_actor_info(request)
    role = actor_info["role"]
    _assert_entry_permission(role, payload.entry_type)
    entry = await create_accounting_entry(
        db,
        payload.model_dump(),
        actor=actor_info["actor"],
    )
    await db.commit()
    res = await db.execute(select(AccountingEntry).where(AccountingEntry.id == entry.id))
    fresh = res.scalar_one_or_none() or entry
    await notify_staff_activity(
        db,
        actor_info=actor_info,
        title="Input Transaksi Akuntansi",
        lines=[
            f"📑 *Tipe:* {entry.entry_type}",
            f"💰 *Nominal:* Rp {float(entry.amount or 0):,.0f}".replace(",", "."),
            f"📝 *Keterangan:* {entry.description or '-'}",
        ],
        channel="report",
    )
    return {"ok": True, "entry": serialize_accounting_entry(fresh)}


@router.put("/{entry_id}")
async def api_update_accounting_entry(
    entry_id: int,
    payload: AccountingEntryUpdate,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    role = get_current_role(request)
    existing = await db.get(AccountingEntry, entry_id)
    if not existing:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Transaksi akuntansi tidak ditemukan.")
    _assert_entry_permission(role, existing.entry_type)
    if payload.entry_type:
        _assert_entry_permission(role, payload.entry_type)

    updated = await update_accounting_entry(
        db,
        entry_id,
        payload.model_dump(exclude_unset=True),
        actor=f"dashboard:{role}",
    )
    await db.commit()
    res = await db.execute(select(AccountingEntry).where(AccountingEntry.id == updated.id))
    fresh = res.scalar_one_or_none() or updated
    return {"ok": True, "entry": serialize_accounting_entry(fresh)}


@router.delete("/{entry_id}", dependencies=[Depends(require_admin_role)])
async def api_delete_accounting_entry(
    entry_id: int,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    role = get_current_role(request)
    deleted = await delete_accounting_entry(db, entry_id, actor=f"dashboard:{role}")
    if not deleted:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Transaksi akuntansi tidak ditemukan.")
    await db.commit()
    return {"ok": True}
