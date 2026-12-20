"""
app/api/master_item_steward.py — REST API untuk Master Item Data Steward (4-Agent).
"""
import asyncio
from datetime import datetime
from typing import Literal
from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.agent.steward.matcher_agent import evaluate_incoming_item
from app.agent.steward.orchestrator import (
    approve_proposal,
    recheck_proposal,
    reject_proposal,
    run_steward_cycle,
)
from app.api.deps import require_admin_role, require_auth
from app.database.connection import AsyncSessionLocal, get_db
from app.models.master_item import MasterItem
from app.models.master_item_steward import (
    MasterItemCleanupProposal,
    MasterItemDuplicateRejection,
    MasterItemStewardRun,
)

router = APIRouter(
    prefix="/master-items/steward",
    tags=["Master Item Steward"],
    dependencies=[Depends(require_auth)],
)


class StewardRunRequest(BaseModel):
    mode: Literal["dry_run", "suggest_only", "auto_safe"] = "suggest_only"
    min_score: float = Field(default=0.65, ge=0.3, le=1.0)
    max_pairs: int = Field(default=50, ge=1, le=150)
    run_backfill: bool = True
    notify_owner: bool = True


class ProposalReviewRequest(BaseModel):
    review_note: str | None = None


class GatekeeperCheckRequest(BaseModel):
    raw_name: str
    unit: str | None = None
    supplier: str | None = None
    use_llm_fallback: bool = True


def _serialize_run(r: MasterItemStewardRun) -> dict:
    return {
        "id": r.id,
        "trigger_source": r.trigger_source,
        "mode": r.mode,
        "status": r.status,
        "candidates_scanned": r.candidates_scanned,
        "skipped_blacklisted": r.skipped_blacklisted,
        "ai_auto_rejected_count": r.ai_auto_rejected_count,
        "proposals_created": r.proposals_created,
        "blocked_count": r.blocked_count,
        "auto_applied_count": r.auto_applied_count,
        "tx_synced_count": r.tx_synced_count,
        "error_message": r.error_message,
        "started_at": r.started_at.isoformat() if r.started_at else None,
        "finished_at": r.finished_at.isoformat() if r.finished_at else None,
    }


def _serialize_proposal(p: MasterItemCleanupProposal) -> dict:
    blocking = p.blocking_reasons_json or []
    return {
        "id": p.id,
        "proposal_type": p.proposal_type,
        "status": p.status,
        "is_blocked": len(blocking) > 0,
        "target_item_id": p.target_item_id,
        "source_item_ids": p.source_item_ids_json or [],
        "proposed_payload": p.proposed_payload_json or {},
        "impact_summary": p.impact_summary_json or {},
        "blocking_reasons": blocking,
        "confidence": p.confidence,
        "reasoning": p.reasoning,
        "dedup_signature": p.dedup_signature,
        "run_id": p.run_id,
        "reviewed_by": p.reviewed_by,
        "reviewed_at": p.reviewed_at.isoformat() if p.reviewed_at else None,
        "review_note": p.review_note,
        "error_message": p.error_message,
        "created_at": p.created_at.isoformat() if p.created_at else None,
        "updated_at": p.updated_at.isoformat() if p.updated_at else None,
    }


_active_steward_tasks: set[asyncio.Task] = set()


async def _execute_steward_run_bg(run_id: int, body: StewardRunRequest) -> None:
    """Jalankan siklus steward di background agar request HTTP tidak terkena Cloudflare 524."""
    async with AsyncSessionLocal() as bg_db:
        try:
            await run_steward_cycle(
                bg_db,
                trigger_source="api",
                mode=body.mode,
                min_score=body.min_score,
                max_pairs=body.max_pairs,
                run_backfill=body.run_backfill,
                notify_owner=body.notify_owner,
                existing_run_id=run_id,
            )
            await bg_db.commit()
        except Exception as exc:
            await bg_db.rollback()
            run_row = await bg_db.get(MasterItemStewardRun, run_id)
            if run_row:
                run_row.status = "failed"
                run_row.error_message = str(exc)
                run_row.finished_at = datetime.utcnow()
                await bg_db.commit()


@router.post(
    "/run",
    status_code=status.HTTP_202_ACCEPTED,
    dependencies=[Depends(require_admin_role)],
)
async def trigger_steward_run(
    body: StewardRunRequest,
    db: AsyncSession = Depends(get_db),
):
    # Cegah dua run bersamaan jika masih ada yang berjalan
    running_existing = await db.scalar(
        select(MasterItemStewardRun)
        .where(MasterItemStewardRun.status == "running")
        .order_by(desc(MasterItemStewardRun.id))
        .limit(1)
    )
    if running_existing:
        return {"ok": True, "queued": False, "already_running": True, "run": _serialize_run(running_existing)}

    run = MasterItemStewardRun(
        trigger_source="api",
        mode=body.mode,
        status="running",
        started_at=datetime.utcnow(),
    )
    db.add(run)
    await db.commit()
    await db.refresh(run)

    task = asyncio.create_task(_execute_steward_run_bg(run.id, body))
    _active_steward_tasks.add(task)
    task.add_done_callback(_active_steward_tasks.discard)

    return {"ok": True, "queued": True, "already_running": False, "run": _serialize_run(run)}


@router.get("/runs")
async def list_steward_runs(
    limit: int = Query(default=20, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
):
    res = await db.execute(
        select(MasterItemStewardRun)
        .order_by(desc(MasterItemStewardRun.id))
        .limit(limit)
    )
    runs = list(res.scalars().all())
    return {"ok": True, "runs": [_serialize_run(r) for r in runs]}


@router.get("/proposals")
async def list_steward_proposals(
    status_filter: str | None = Query(default=None, alias="status"),
    blocked_only: bool = Query(default=False),
    min_confidence: float = Query(default=0.0, ge=0.0, le=1.0),
    limit: int = Query(default=100, ge=1, le=300),
    db: AsyncSession = Depends(get_db),
):
    stmt = select(MasterItemCleanupProposal).where(
        MasterItemCleanupProposal.confidence >= min_confidence
    )
    if status_filter:
        stmt = stmt.where(MasterItemCleanupProposal.status == status_filter)
    stmt = stmt.order_by(
        desc(MasterItemCleanupProposal.created_at),
        desc(MasterItemCleanupProposal.id),
    ).limit(limit)

    res = await db.execute(stmt)
    rows = list(res.scalars().all())
    if blocked_only:
        rows = [r for r in rows if bool(r.blocking_reasons_json)]

    return {
        "ok": True,
        "total": len(rows),
        "proposals": [_serialize_proposal(p) for p in rows],
    }


@router.post("/proposals/{proposal_id}/approve")
async def approve_steward_proposal(
    proposal_id: int,
    body: ProposalReviewRequest = ProposalReviewRequest(),
    reviewer_role: object = Depends(require_admin_role),
    db: AsyncSession = Depends(get_db),
):
    reviewer = reviewer_role.strip() if isinstance(reviewer_role, str) and reviewer_role.strip() else "admin"
    try:
        proposal = await approve_proposal(
            db,
            proposal_id,
            reviewed_by=reviewer,
            review_note=body.review_note,
        )
        await db.commit()
        await db.refresh(proposal)
        return {"ok": True, "proposal": _serialize_proposal(proposal)}
    except ValueError as exc:
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc))


@router.post("/proposals/{proposal_id}/reject")
async def reject_steward_proposal(
    proposal_id: int,
    body: ProposalReviewRequest = ProposalReviewRequest(),
    reviewer_role: object = Depends(require_admin_role),
    db: AsyncSession = Depends(get_db),
):
    reviewer = reviewer_role.strip() if isinstance(reviewer_role, str) and reviewer_role.strip() else "admin"
    try:
        proposal = await reject_proposal(
            db,
            proposal_id,
            reviewed_by=reviewer,
            review_note=body.review_note,
        )
        await db.commit()
        await db.refresh(proposal)
        return {"ok": True, "proposal": _serialize_proposal(proposal)}
    except ValueError as exc:
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc))


@router.post("/proposals/{proposal_id}/recheck")
async def recheck_steward_proposal(
    proposal_id: int,
    _reviewer_role: object = Depends(require_admin_role),
    db: AsyncSession = Depends(get_db),
):
    try:
        proposal = await recheck_proposal(db, proposal_id)
        await db.commit()
        await db.refresh(proposal)
        return {"ok": True, "proposal": _serialize_proposal(proposal)}
    except ValueError as exc:
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc))


@router.get("/rejections")
async def list_steward_rejections(
    source: str | None = Query(default=None),
    limit: int = Query(default=200, ge=1, le=500),
    db: AsyncSession = Depends(get_db),
):
    stmt = select(MasterItemDuplicateRejection)
    if source in ("admin", "ai_auto"):
        stmt = stmt.where(MasterItemDuplicateRejection.source == source)
    stmt = stmt.order_by(desc(MasterItemDuplicateRejection.id)).limit(limit)
    res = await db.execute(stmt)
    rows = list(res.scalars().all())

    item_ids = {r.item_id_a for r in rows} | {r.item_id_b for r in rows}
    name_map: dict[int, str] = {}
    if item_ids:
        mi_res = await db.execute(
            select(MasterItem.id, MasterItem.item_name).where(MasterItem.id.in_(item_ids))
        )
        name_map = {int(i): str(n) for i, n in mi_res.all()}

    return {
        "ok": True,
        "rejections": [
            {
                "id": r.id,
                "item_id_a": r.item_id_a,
                "item_name_a": name_map.get(r.item_id_a, f"#{r.item_id_a}"),
                "item_id_b": r.item_id_b,
                "item_name_b": name_map.get(r.item_id_b, f"#{r.item_id_b}"),
                "source": r.source,
                "confidence": r.confidence,
                "reason": r.reason,
                "rejected_by": r.rejected_by,
                "created_at": r.created_at.isoformat() if r.created_at else None,
            }
            for r in rows
        ],
    }


@router.delete("/rejections/{rejection_id}", dependencies=[Depends(require_admin_role)])
async def delete_steward_rejection(
    rejection_id: int,
    db: AsyncSession = Depends(get_db),
):
    row = await db.get(MasterItemDuplicateRejection, rejection_id)
    if not row:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Blacklist tidak ditemukan.")
    await db.delete(row)
    await db.commit()
    return {"ok": True, "deleted_id": rejection_id}


@router.post("/gatekeeper/check")
async def gatekeeper_check_item(
    body: GatekeeperCheckRequest,
    db: AsyncSession = Depends(get_db),
):
    obs = await evaluate_incoming_item(
        db,
        raw_name=body.raw_name,
        unit=body.unit,
        supplier=body.supplier,
        use_llm_fallback=body.use_llm_fallback,
    )
    return obs.model_dump()
