"""
app/api/journal_adjustments.py — REST API Jurnal Penyesuaian Manual Seimbang (Debit == Kredit)
"""
from datetime import date
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_role, require_admin_role, require_roles
from app.api.schemas import JournalAdjustmentCreate
from app.database.connection import get_db
from app.services.journal_adjustment_service import (
    create_journal_adjustment,
    list_journal_adjustments,
    serialize_journal_adjustment,
    void_or_delete_journal_adjustment,
)

router = APIRouter(
    prefix="/journal-adjustments",
    tags=["journal-adjustments"],
    dependencies=[Depends(require_roles("admin", "accountant"))],
)


@router.get("")
async def api_list_journal_adjustments(
    start_date: Optional[date] = Query(None),
    end_date: Optional[date] = Query(None),
    status_filter: Optional[str] = Query(None, alias="status"),
    limit: int = Query(100, ge=1, le=500),
    db: AsyncSession = Depends(get_db),
):
    rows = await list_journal_adjustments(
        db,
        start_date=start_date,
        end_date=end_date,
        status_filter=status_filter,
        limit=limit,
    )
    return {"ok": True, "journals": [serialize_journal_adjustment(r) for r in rows]}


@router.post("", status_code=status.HTTP_201_CREATED)
async def api_create_journal_adjustment(
    payload: JournalAdjustmentCreate,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    actor = f"dashboard:{get_current_role(request)}"
    journal = await create_journal_adjustment(db, payload.model_dump(), actor=actor)
    await db.commit()
    return {"ok": True, "journal": serialize_journal_adjustment(journal)}


@router.delete("/{journal_id}", dependencies=[Depends(require_admin_role)])
async def api_delete_journal_adjustment(
    journal_id: int,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    actor = f"dashboard:{get_current_role(request)}"
    deleted = await void_or_delete_journal_adjustment(db, journal_id, actor=actor)
    if not deleted:
        raise HTTPException(status_code=404, detail="Jurnal penyesuaian tidak ditemukan.")
    await db.commit()
    return {"ok": True}
