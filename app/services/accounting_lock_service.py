"""
app/services/accounting_lock_service.py — Layanan Kunci Periode Akuntansi (Period Lock / Tutup Buku)
"""
from __future__ import annotations

from datetime import date, datetime
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy import and_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.accounting_period_lock import AccountingPeriodLock


def _extract_year_month(target_date: date | datetime | str | None) -> tuple[int, int] | None:
    if target_date is None:
        return None
    if isinstance(target_date, datetime):
        return target_date.year, target_date.month
    if isinstance(target_date, date):
        return target_date.year, target_date.month
    raw = str(target_date).strip()
    if len(raw) >= 10:
        try:
            d = date.fromisoformat(raw[:10])
            return d.year, d.month
        except ValueError:
            return None
    return None


def serialize_period_lock(lock: AccountingPeriodLock) -> dict[str, Any]:
    return {
        "id": lock.id,
        "period_year": lock.period_year,
        "period_month": lock.period_month,
        "period_label": f"{lock.period_year:04d}-{lock.period_month:02d}",
        "is_locked": bool(lock.is_locked),
        "locked_at": lock.locked_at.isoformat() if lock.locked_at else None,
        "locked_by": lock.locked_by,
        "unlocked_at": lock.unlocked_at.isoformat() if lock.unlocked_at else None,
        "unlocked_by": lock.unlocked_by,
        "notes": lock.notes,
        "updated_at": lock.updated_at.isoformat() if lock.updated_at else None,
    }


async def is_period_locked(
    db: AsyncSession,
    period_year: int,
    period_month: int,
) -> bool:
    res = await db.execute(
        select(AccountingPeriodLock.is_locked).where(
            and_(
                AccountingPeriodLock.period_year == int(period_year),
                AccountingPeriodLock.period_month == int(period_month),
            )
        )
    )
    row = res.scalar_one_or_none()
    return bool(row)


async def ensure_period_open(
    db: AsyncSession,
    target_date: date | datetime | str | None = None,
    *,
    period_year: int | None = None,
    period_month: int | None = None,
) -> None:
    """
    Pastikan periode akuntansi (year, month) belum dikunci sebelum menulis/mengubah/menghapus transaksi.
    Menolak dengan HTTP 409 Conflict jika periode sedang terkunci.
    """
    if period_year is not None and period_month is not None:
        y, m = int(period_year), int(period_month)
    else:
        ym = _extract_year_month(target_date)
        if ym is None:
            return
        y, m = ym

    if await is_period_locked(db, y, m):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                f"Periode {m:02d}/{y} sudah dikunci (Tutup Buku). "
                "Buka kunci periode terlebih dahulu oleh Owner/Admin atau catat Jurnal Penyesuaian pada periode terbuka."
            ),
        )


async def list_period_locks(db: AsyncSession) -> list[dict[str, Any]]:
    res = await db.execute(
        select(AccountingPeriodLock).order_by(
            AccountingPeriodLock.period_year.desc(),
            AccountingPeriodLock.period_month.desc(),
        )
    )
    return [serialize_period_lock(row) for row in res.scalars().all()]


async def lock_period(
    db: AsyncSession,
    period_year: int,
    period_month: int,
    *,
    actor: str = "dashboard:admin",
    notes: str | None = None,
) -> dict[str, Any]:
    from app.services.expense_service import record_expense_log

    y, m = int(period_year), int(period_month)
    res = await db.execute(
        select(AccountingPeriodLock).where(
            and_(
                AccountingPeriodLock.period_year == y,
                AccountingPeriodLock.period_month == m,
            )
        )
    )
    lock = res.scalar_one_or_none()
    now = datetime.utcnow()
    clean_notes = (notes or "").strip() or None

    if lock is None:
        lock = AccountingPeriodLock(
            period_year=y,
            period_month=m,
            is_locked=True,
            locked_at=now,
            locked_by=actor,
            notes=clean_notes,
        )
        db.add(lock)
        await db.flush()
    else:
        lock.is_locked = True
        lock.locked_at = now
        lock.locked_by = actor
        if clean_notes is not None:
            lock.notes = clean_notes
        lock.updated_at = now
        await db.flush()

    await record_expense_log(
        db,
        expense_id=None,
        entity_type="period_lock",
        entity_id=lock.id,
        action="PERIOD_LOCK",
        actor=actor,
        details={
            "period_year": y,
            "period_month": m,
            "period_label": f"{y:04d}-{m:02d}",
            "notes": lock.notes,
        },
    )
    await db.flush()
    return serialize_period_lock(lock)


async def unlock_period(
    db: AsyncSession,
    period_year: int,
    period_month: int,
    *,
    actor: str = "dashboard:admin",
    notes: str | None = None,
) -> dict[str, Any]:
    from app.services.expense_service import record_expense_log

    y, m = int(period_year), int(period_month)
    res = await db.execute(
        select(AccountingPeriodLock).where(
            and_(
                AccountingPeriodLock.period_year == y,
                AccountingPeriodLock.period_month == m,
            )
        )
    )
    lock = res.scalar_one_or_none()
    now = datetime.utcnow()
    clean_notes = (notes or "").strip() or None

    if lock is None:
        lock = AccountingPeriodLock(
            period_year=y,
            period_month=m,
            is_locked=False,
            unlocked_at=now,
            unlocked_by=actor,
            notes=clean_notes,
        )
        db.add(lock)
        await db.flush()
    else:
        lock.is_locked = False
        lock.unlocked_at = now
        lock.unlocked_by = actor
        if clean_notes is not None:
            lock.notes = clean_notes
        lock.updated_at = now
        await db.flush()

    await record_expense_log(
        db,
        expense_id=None,
        entity_type="period_lock",
        entity_id=lock.id,
        action="PERIOD_UNLOCK",
        actor=actor,
        details={
            "period_year": y,
            "period_month": m,
            "period_label": f"{y:04d}-{m:02d}",
            "notes": lock.notes,
        },
    )
    await db.flush()
    return serialize_period_lock(lock)
