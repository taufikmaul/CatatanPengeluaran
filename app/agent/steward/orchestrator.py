"""
app/agent/steward/orchestrator.py — Agent 1: Master Item Data Steward Orchestrator.
Mengatur siklus batch pembersihan katalog master item, blacklist pasangan (admin + ai_auto),
validasi satuan & konflik opname, auto-merge aman (bila diaktifkan), notifikasi owner/manager,
dan backfill transaksi.
"""
from datetime import datetime
from typing import Any, Literal
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.agent.steward.dedup_agent import evaluate_duplicate_pairs
from app.agent.steward.matcher_agent import run_transaction_backfill
from app.agent.steward.unit_agent import evaluate_unit_compatibility
from app.config import settings
from app.models.master_item import MasterItem, MasterItemPackaging
from app.models.master_item_steward import (
    MasterItemCleanupProposal,
    MasterItemDuplicateRejection,
    MasterItemStewardRun,
)
from app.services.master_item_service import (
    audit_duplicate_master_items,
    merge_master_items,
)

AUTO_MERGE_CONFIDENCE_THRESHOLD = 0.92


def _pair_key(id_a: int, id_b: int) -> tuple[int, int]:
    return (min(int(id_a), int(id_b)), max(int(id_a), int(id_b)))


def _dedup_signature(target_id: int, source_ids: list[int]) -> str:
    sorted_all = sorted({int(target_id), *[int(s) for s in source_ids]})
    return f"merge:{'-'.join(str(i) for i in sorted_all)}"


async def _notify_owner_telegram(message: str) -> None:
    """Kirim notifikasi Telegram ke Owner/Manager bila dikonfigurasi (non-blocking)."""
    chat_id = getattr(settings, "report_chat_id", None)
    if not chat_id:
        return
    try:
        from app.bot.telegram_client import send_message

        await send_message(chat_id, message)
    except Exception:
        pass


async def _load_blacklisted_pairs(db: AsyncSession) -> set[tuple[int, int]]:
    res = await db.execute(
        select(
            MasterItemDuplicateRejection.item_id_a,
            MasterItemDuplicateRejection.item_id_b,
        )
    )
    return {_pair_key(r[0], r[1]) for r in res.all()}


async def _record_rejection(
    db: AsyncSession,
    id_a: int,
    id_b: int,
    *,
    source: Literal["admin", "ai_auto"],
    rejected_by: str,
    reason: str | None = None,
    confidence: float | None = None,
) -> MasterItemDuplicateRejection:
    a, b = _pair_key(id_a, id_b)
    existing = await db.scalar(
        select(MasterItemDuplicateRejection).where(
            MasterItemDuplicateRejection.item_id_a == a,
            MasterItemDuplicateRejection.item_id_b == b,
        )
    )
    if existing:
        # Upgrade ai_auto ke admin bila ditolak manual oleh manusia
        if source == "admin" and existing.source != "admin":
            existing.source = "admin"
            existing.rejected_by = rejected_by
            existing.reason = reason or existing.reason
            if confidence is not None:
                existing.confidence = confidence
        return existing

    row = MasterItemDuplicateRejection(
        item_id_a=a,
        item_id_b=b,
        source=source,
        confidence=confidence,
        reason=reason,
        rejected_by=rejected_by,
    )
    db.add(row)
    await db.flush()
    return row


async def _apply_packaging_upgrades(
    db: AsyncSession,
    target_item_id: int,
    payload: dict[str, Any],
) -> None:
    """Terapkan pewarisan satuan_resep & pembuatan MasterItemPackaging baru secara atomik."""
    target = await db.scalar(select(MasterItem).where(MasterItem.id == target_item_id))
    if not target:
        return

    sug_resep = payload.get("suggested_satuan_resep")
    sug_konv = payload.get("suggested_konversi_resep")
    if sug_resep and sug_konv and (not target.satuan_resep or not target.konversi_resep):
        try:
            konv_val = float(sug_konv)
            if konv_val > 0:
                target.satuan_resep = str(sug_resep)
                target.konversi_resep = konv_val
        except (TypeError, ValueError):
            pass

    existing_labels = {p.label.strip().lower() for p in target.packagings}
    for sp in payload.get("suggested_packagings") or []:
        if not isinstance(sp, dict):
            continue
        label = str(sp.get("label") or "").strip()
        if not label or label.lower() in existing_labels:
            continue
        try:
            base_qty = float(sp.get("base_qty") or 0)
            retail_qty = float(sp.get("retail_qty") or 1.0)
        except (TypeError, ValueError):
            continue
        base_unit = str(sp.get("base_unit") or "").strip()
        purchase_unit = str(sp.get("purchase_unit") or "Pcs").strip() or "Pcs"
        retail_unit = str(sp.get("retail_unit") or purchase_unit).strip() or purchase_unit
        if base_qty <= 0 or not base_unit:
            continue
        db.add(
            MasterItemPackaging(
                master_item_id=target.id,
                label=label,
                purchase_unit=purchase_unit,
                retail_qty=retail_qty if retail_qty > 0 else 1.0,
                retail_unit=retail_unit,
                base_qty=base_qty,
                base_unit=base_unit,
                keywords=str(sp.get("keywords") or ""),
                is_default=(len(target.packagings) == 0 and len(existing_labels) == 0),
                is_active=True,
            )
        )
        existing_labels.add(label.lower())
    await db.flush()


async def run_steward_cycle(
    db: AsyncSession,
    *,
    trigger_source: Literal["scheduler", "manual", "api"] = "scheduler",
    mode: Literal["dry_run", "suggest_only", "auto_safe"] = "suggest_only",
    min_score: float = 0.65,
    max_pairs: int = 50,
    run_backfill: bool = True,
    notify_owner: bool = True,
    existing_run_id: int | None = None,
) -> MasterItemStewardRun:
    """Jalankan 1 siklus lengkap Master Item Steward (4 Agent)."""
    if existing_run_id is not None:
        run = await db.get(MasterItemStewardRun, existing_run_id)
        if run is None:
            run = MasterItemStewardRun(
                trigger_source=trigger_source,
                mode=mode,
                status="running",
                started_at=datetime.utcnow(),
            )
            db.add(run)
            await db.flush()
    else:
        run = MasterItemStewardRun(
            trigger_source=trigger_source,
            mode=mode,
            status="running",
            started_at=datetime.utcnow(),
        )
        db.add(run)
        await db.flush()

    blocked_alerts: list[str] = []

    try:
        audit_res = await audit_duplicate_master_items(
            db,
            min_score=min_score,
            limit=max(1, max_pairs * 2),
        )
        raw_pairs: list[dict[str, Any]] = list(audit_res.get("pairs") or [])
        run.candidates_scanned = len(raw_pairs)

        blacklisted = await _load_blacklisted_pairs(db)
        existing_sig_res = await db.execute(
            select(MasterItemCleanupProposal.dedup_signature).where(
                MasterItemCleanupProposal.status.in_(["pending_review", "approved", "auto_applied"])
            )
        )
        existing_sigs = {r[0] for r in existing_sig_res.all()}

        pairs_to_eval: list[dict[str, Any]] = []
        skipped_blacklisted = 0
        for p in raw_pairs:
            a = p.get("item_a") or {}
            b = p.get("item_b") or {}
            if not a.get("id") or not b.get("id"):
                continue
            pk = _pair_key(a["id"], b["id"])
            if pk in blacklisted:
                skipped_blacklisted += 1
                continue
            sig = _dedup_signature(int(a["id"]), [int(b["id"])])
            if sig in existing_sigs:
                skipped_blacklisted += 1
                continue
            pairs_to_eval.append(p)
            if len(pairs_to_eval) >= max_pairs:
                break

        run.skipped_blacklisted = skipped_blacklisted

        dedup_obs = await evaluate_duplicate_pairs(pairs_to_eval)
        if dedup_obs.status == "error" and pairs_to_eval:
            run.status = "failed"
            run.error_message = dedup_obs.summary
            run.finished_at = datetime.utcnow()
            await db.flush()
            return run

        for dec in dedup_obs.data:
            if not dec.source_item_ids:
                continue

            if not dec.is_duplicate:
                # Cache putusan AI agar pasangan yang sama tidak dibayar ulang ke LLM tiap malam
                if mode != "dry_run":
                    for sid in dec.source_item_ids:
                        await _record_rejection(
                            db,
                            dec.target_item_id,
                            sid,
                            source="ai_auto",
                            rejected_by="agent:steward_dedup",
                            reason=dec.reasoning,
                            confidence=dec.confidence,
                        )
                run.ai_auto_rejected_count += 1
                continue

            target = await db.scalar(select(MasterItem).where(MasterItem.id == dec.target_item_id))
            sources_res = await db.execute(
                select(MasterItem).where(MasterItem.id.in_(dec.source_item_ids))
            )
            sources = list(sources_res.scalars().all())
            if not target or not sources:
                continue

            sig = _dedup_signature(target.id, [s.id for s in sources])
            if sig in existing_sigs:
                continue

            unit_obs = evaluate_unit_compatibility(target, sources)
            unit_res = unit_obs.data

            dry_res = await merge_master_items(
                db,
                target_item_id=target.id,
                source_item_ids=[s.id for s in sources],
                custom_name=dec.canonical_name,
                dry_run=True,
                actor="agent:steward_orchestrator",
            )

            blocking_reasons: list[dict[str, Any]] = list(dry_res.get("blocking_reasons") or [])
            if not unit_res.compatible:
                if not any(br.get("type") == "unit_incompatible" for br in blocking_reasons):
                    blocking_reasons.append(
                        {
                            "type": "unit_incompatible",
                            "message": "; ".join(unit_res.warnings) or "Satuan resep tidak kompatibel.",
                        }
                    )

            proposed_payload = {
                "target_item_name": target.item_name,
                "source_item_names": [s.item_name for s in sources],
                "canonical_name": dec.canonical_name,
                "aliases_to_add": dec.aliases_to_add,
                "unit_compatible": unit_res.compatible,
                "base_unit": unit_res.base_unit,
                "requires_target_packaging_upgrade": unit_res.requires_target_packaging_upgrade,
                "unit_warnings": unit_res.warnings,
                "suggested_satuan_resep": unit_res.suggested_satuan_resep,
                "suggested_konversi_resep": unit_res.suggested_konversi_resep,
                "suggested_packagings": [p.model_dump() for p in unit_res.suggested_packagings],
            }

            if mode == "dry_run":
                run.proposals_created += 1
                if blocking_reasons:
                    run.blocked_count += 1
                continue

            proposal = MasterItemCleanupProposal(
                proposal_type="merge",
                status="pending_review",
                target_item_id=target.id,
                source_item_ids_json=[s.id for s in sources],
                proposed_payload_json=proposed_payload,
                impact_summary_json=dry_res.get("impact") or {},
                blocking_reasons_json=blocking_reasons,
                confidence=dec.confidence,
                reasoning=dec.reasoning,
                dedup_signature=sig,
                run_id=run.id,
            )
            db.add(proposal)
            await db.flush()
            existing_sigs.add(sig)
            run.proposals_created += 1

            if blocking_reasons:
                run.blocked_count += 1
                reason_txt = "; ".join(str(b.get("message") or b.get("type")) for b in blocking_reasons)
                blocked_alerts.append(
                    f"• `{', '.join(s.item_name for s in sources)}` → `{target.item_name}`: {reason_txt}"
                )
            elif (
                mode == "auto_safe"
                and dec.confidence >= AUTO_MERGE_CONFIDENCE_THRESHOLD
                and unit_res.compatible
            ):
                try:
                    await _apply_packaging_upgrades(db, target.id, proposed_payload)
                    await merge_master_items(
                        db,
                        target_item_id=target.id,
                        source_item_ids=[s.id for s in sources],
                        custom_name=dec.canonical_name,
                        merge_aliases=True,
                        update_expenses=True,
                        dry_run=False,
                        actor="agent:steward_auto_safe",
                    )
                    proposal.status = "auto_applied"
                    proposal.reviewed_by = "agent:steward_auto_safe"
                    proposal.reviewed_at = datetime.utcnow()
                    run.auto_applied_count += 1
                except Exception as exc:
                    proposal.error_message = str(exc)
                    proposal.blocking_reasons_json = [
                        {"type": "execution_error", "message": str(exc)}
                    ]
                    run.blocked_count += 1
                    blocked_alerts.append(f"• `{target.item_name}`: gagal auto-merge ({exc})")

        if run_backfill and mode != "dry_run" and run.auto_applied_count > 0:
            backfill_obs = await run_transaction_backfill(db, limit=250)
            run.tx_synced_count = int(backfill_obs.data.get("synced_count", 0))

        run.status = "completed"
        run.finished_at = datetime.utcnow()
        await db.flush()

        if notify_owner and mode != "dry_run" and (blocked_alerts or run.proposals_created > 0):
            lines = [
                "🧹 *MASTER ITEM STEWARD — LAPORAN SIKLUS*",
                f"Mode: `{mode}` | Kandidat: {run.candidates_scanned} | Proposal Baru: {run.proposals_created}",
                f"Auto-merged: {run.auto_applied_count} | Diblokir: {run.blocked_count} | AI Reject Cache: {run.ai_auto_rejected_count}",
            ]
            if blocked_alerts:
                lines.append("\n⚠️ *Diblokir — Perlu Review Owner/Manager:*")
                lines.extend(blocked_alerts[:10])
            await _notify_owner_telegram("\n".join(lines))

        return run
    except Exception as exc:
        run.status = "failed"
        run.error_message = str(exc)
        run.finished_at = datetime.utcnow()
        await db.flush()
        return run


async def approve_proposal(
    db: AsyncSession,
    proposal_id: int,
    *,
    reviewed_by: str = "admin",
    review_note: str | None = None,
) -> MasterItemCleanupProposal:
    """Setujui & eksekusi proposal merge secara atomik (menolak bila masih ada blocking_reasons)."""
    proposal = await db.scalar(
        select(MasterItemCleanupProposal).where(MasterItemCleanupProposal.id == proposal_id)
    )
    if not proposal:
        raise ValueError("Proposal tidak ditemukan.")
    if proposal.status != "pending_review":
        raise ValueError(f"Proposal #{proposal.id} sudah berstatus '{proposal.status}'.")
    if proposal.blocking_reasons_json:
        reasons = "; ".join(
            str(b.get("message") or b.get("type")) for b in proposal.blocking_reasons_json
        )
        raise ValueError(f"Proposal diblokir dan belum bisa di-approve: {reasons}")
    if not proposal.target_item_id or not proposal.source_item_ids_json:
        raise ValueError("Data target/source proposal tidak lengkap.")

    payload = proposal.proposed_payload_json or {}
    await _apply_packaging_upgrades(db, proposal.target_item_id, payload)

    merge_res = await merge_master_items(
        db,
        target_item_id=proposal.target_item_id,
        source_item_ids=[int(i) for i in proposal.source_item_ids_json],
        custom_name=payload.get("canonical_name"),
        merge_aliases=True,
        update_expenses=True,
        dry_run=False,
        actor=f"steward_approved:{reviewed_by}",
    )

    proposal.status = "approved"
    proposal.reviewed_by = reviewed_by
    proposal.reviewed_at = datetime.utcnow()
    proposal.review_note = review_note
    proposal.impact_summary_json = {
        **(proposal.impact_summary_json or {}),
        "executed_result": {
            "expenses_reassigned_count": merge_res.get("expenses_reassigned_count", 0),
            "inventory_lots_reassigned": merge_res.get("inventory_lots_reassigned", 0),
            "inventory_movements_reassigned": merge_res.get("inventory_movements_reassigned", 0),
            "material_opname_lines_reassigned": merge_res.get("material_opname_lines_reassigned", 0),
        },
    }
    await db.flush()
    return proposal


async def reject_proposal(
    db: AsyncSession,
    proposal_id: int,
    *,
    reviewed_by: str = "admin",
    review_note: str | None = None,
) -> MasterItemCleanupProposal:
    """Tolak proposal dan masukkan pasangan ke blacklist permanen (source='admin')."""
    proposal = await db.scalar(
        select(MasterItemCleanupProposal).where(MasterItemCleanupProposal.id == proposal_id)
    )
    if not proposal:
        raise ValueError("Proposal tidak ditemukan.")
    if proposal.status != "pending_review":
        raise ValueError(f"Proposal #{proposal.id} sudah berstatus '{proposal.status}'.")

    if proposal.target_item_id and proposal.source_item_ids_json:
        for sid in proposal.source_item_ids_json:
            await _record_rejection(
                db,
                int(proposal.target_item_id),
                int(sid),
                source="admin",
                rejected_by=reviewed_by,
                reason=review_note or "Ditolak manual oleh admin.",
                confidence=proposal.confidence,
            )

    proposal.status = "rejected"
    proposal.reviewed_by = reviewed_by
    proposal.reviewed_at = datetime.utcnow()
    proposal.review_note = review_note
    await db.flush()
    return proposal


async def recheck_proposal(
    db: AsyncSession,
    proposal_id: int,
) -> MasterItemCleanupProposal:
    """Evaluasi ulang blocking_reasons & dampak FK setelah admin memperbaiki data item."""
    proposal = await db.scalar(
        select(MasterItemCleanupProposal).where(MasterItemCleanupProposal.id == proposal_id)
    )
    if not proposal:
        raise ValueError("Proposal tidak ditemukan.")
    if proposal.status != "pending_review":
        raise ValueError(f"Proposal #{proposal.id} sudah berstatus '{proposal.status}'.")
    if not proposal.target_item_id or not proposal.source_item_ids_json:
        raise ValueError("Data target/source proposal tidak lengkap.")

    target = await db.scalar(select(MasterItem).where(MasterItem.id == proposal.target_item_id))
    sources_res = await db.execute(
        select(MasterItem).where(
            MasterItem.id.in_([int(i) for i in proposal.source_item_ids_json])
        )
    )
    sources = list(sources_res.scalars().all())
    if not target or not sources:
        proposal.blocking_reasons_json = [
            {
                "type": "missing_item",
                "message": "Item target atau sumber sudah tidak ditemukan di database.",
            }
        ]
        await db.flush()
        return proposal

    payload = dict(proposal.proposed_payload_json or {})
    unit_obs = evaluate_unit_compatibility(target, sources)
    unit_res = unit_obs.data

    dry_res = await merge_master_items(
        db,
        target_item_id=target.id,
        source_item_ids=[s.id for s in sources],
        custom_name=payload.get("canonical_name") or target.item_name,
        dry_run=True,
        actor="agent:steward_recheck",
    )

    blocking_reasons: list[dict[str, Any]] = list(dry_res.get("blocking_reasons") or [])
    if not unit_res.compatible:
        if not any(br.get("type") == "unit_incompatible" for br in blocking_reasons):
            blocking_reasons.append(
                {
                    "type": "unit_incompatible",
                    "message": "; ".join(unit_res.warnings) or "Satuan resep tidak kompatibel.",
                }
            )

    payload.update(
        {
            "target_item_name": target.item_name,
            "source_item_names": [s.item_name for s in sources],
            "unit_compatible": unit_res.compatible,
            "base_unit": unit_res.base_unit,
            "requires_target_packaging_upgrade": unit_res.requires_target_packaging_upgrade,
            "unit_warnings": unit_res.warnings,
            "suggested_satuan_resep": unit_res.suggested_satuan_resep,
            "suggested_konversi_resep": unit_res.suggested_konversi_resep,
            "suggested_packagings": [p.model_dump() for p in unit_res.suggested_packagings],
        }
    )

    proposal.proposed_payload_json = payload
    proposal.impact_summary_json = dry_res.get("impact") or {}
    proposal.blocking_reasons_json = blocking_reasons
    proposal.error_message = None
    await db.flush()
    return proposal
