"""
tests/test_master_item_steward.py — Verifikasi 3 kasus simulasi & guardrail
untuk Master Item Data Steward (4-Agent).
"""
from datetime import date
from decimal import Decimal
from unittest.mock import AsyncMock, patch
import pytest
from sqlalchemy import select
from app.agent.steward.matcher_agent import evaluate_incoming_item
from app.agent.steward.orchestrator import (
    approve_proposal,
    reject_proposal,
    run_steward_cycle,
)
from app.models.inventory import MaterialOpnameLine, MaterialOpnameSession
from app.models.master_item import MasterItem
from app.models.master_item_steward import (
    MasterItemCleanupProposal,
    MasterItemDuplicateRejection,
)
from app.services.master_item_service import create_master_item


@pytest.mark.asyncio
async def test_steward_case1_packaging_upgrade_and_approve(db):
    """Kasus 1: target tanpa satuan_resep mewarisi satuan_resep + packaging saat approve."""
    target = await create_master_item(
        db,
        item_name="Susu Carnation",
        category="Bahan Kue",
        satuan_beli="Box",
        satuan_ecer="Pouch",
        aliases="carnation pouch, skm carnation",
    )
    source = await create_master_item(
        db,
        item_name="SKM Carnation 495g",
        category="Bahan Kue",
        satuan_beli="Kaleng",
        satuan_ecer="Kaleng",
        satuan_resep="Gram",
        konversi_resep=495,
    )

    mock_llm_resp = {
        "decisions": [
            {
                "pair_index": 0,
                "target_item_id": target.id,
                "source_item_ids": [source.id],
                "is_duplicate": True,
                "confidence": 0.94,
                "canonical_name": "Susu Carnation",
                "aliases_to_add": ["skm carnation 495g"],
                "reasoning": "Produk SKM Carnation sama, beda ukuran kemasan.",
            }
        ]
    }

    with (
        patch("app.agent.steward.dedup_agent.call_steward_llm_json", new=AsyncMock(return_value=mock_llm_resp)),
        patch("app.agent.steward.orchestrator._notify_owner_telegram", new=AsyncMock()),
    ):
        run = await run_steward_cycle(
            db,
            trigger_source="manual",
            mode="suggest_only",
            min_score=0.5,
            run_backfill=False,
        )

    assert run.status == "completed"
    assert run.proposals_created == 1
    assert run.blocked_count == 0
    # suggest_only tidak boleh menghapus source
    assert await db.get(MasterItem, source.id) is not None

    proposal = await db.scalar(select(MasterItemCleanupProposal))
    assert proposal is not None
    assert proposal.status == "pending_review"
    assert proposal.proposed_payload_json["requires_target_packaging_upgrade"] is True

    approved = await approve_proposal(db, proposal.id, reviewed_by="owner")
    assert approved.status == "approved"
    assert await db.get(MasterItem, source.id) is None

    refreshed_target = await db.get(MasterItem, target.id)
    assert refreshed_target is not None
    assert refreshed_target.satuan_resep == "Gram"
    assert refreshed_target.konversi_resep == 495


@pytest.mark.asyncio
async def test_steward_case2_opname_conflict_blocked_and_notifies_owner(db):
    """Kasus 2: konflik opname memblokir auto_safe, mengisi blocking_reasons, & memicu notif Telegram."""
    target = await create_master_item(
        db,
        item_name="Tepung Terigu Segitiga Biru",
        category="Bahan Kue",
        satuan_beli="Karung",
        satuan_resep="Gram",
        konversi_resep=25000,
    )
    source = await create_master_item(
        db,
        item_name="Terigu Segitiga 1kg",
        category="Bahan Kue",
        satuan_beli="Kg",
        satuan_resep="Gram",
        konversi_resep=1000,
    )
    session = MaterialOpnameSession(opname_date=date(2026, 12, 7), title="Opname #7")
    db.add(session)
    await db.flush()
    db.add_all(
        [
            MaterialOpnameLine(
                session_id=session.id,
                master_item_id=target.id,
                item_name_snapshot=target.item_name,
                category_snapshot=target.category,
                base_unit="Gram",
                input_qty=Decimal("1000"),
                input_unit="Gram",
                expected_qty=Decimal("1000"),
                physical_qty=Decimal("1000"),
                variance_qty=Decimal("0"),
            ),
            MaterialOpnameLine(
                session_id=session.id,
                master_item_id=source.id,
                item_name_snapshot=source.item_name,
                category_snapshot=source.category,
                base_unit="Gram",
                input_qty=Decimal("500"),
                input_unit="Gram",
                expected_qty=Decimal("500"),
                physical_qty=Decimal("500"),
                variance_qty=Decimal("0"),
            ),
        ]
    )
    await db.flush()

    mock_llm_resp = {
        "decisions": [
            {
                "pair_index": 0,
                "target_item_id": target.id,
                "source_item_ids": [source.id],
                "is_duplicate": True,
                "confidence": 0.96,
                "canonical_name": "Tepung Terigu Segitiga Biru",
                "aliases_to_add": ["terigu segitiga 1kg"],
                "reasoning": "Sama-sama tepung terigu segitiga.",
            }
        ]
    }
    notify_mock = AsyncMock()

    with (
        patch("app.agent.steward.dedup_agent.call_steward_llm_json", new=AsyncMock(return_value=mock_llm_resp)),
        patch("app.agent.steward.orchestrator._notify_owner_telegram", new=notify_mock),
    ):
        run = await run_steward_cycle(
            db,
            trigger_source="scheduler",
            mode="auto_safe",
            min_score=0.5,
            run_backfill=False,
        )

    assert run.blocked_count == 1
    assert run.auto_applied_count == 0
    assert await db.get(MasterItem, source.id) is not None
    notify_mock.assert_awaited_once()
    assert "Diblokir" in notify_mock.call_args.args[0]

    proposal = await db.scalar(select(MasterItemCleanupProposal))
    assert proposal is not None
    assert proposal.status == "pending_review"
    assert any(b["type"] == "opname_session_conflict" for b in proposal.blocking_reasons_json)

    # Approve manual juga wajib ditolak selama konflik belum dibereskan
    with pytest.raises(ValueError, match="diblokir"):
        await approve_proposal(db, proposal.id, reviewed_by="owner")


@pytest.mark.asyncio
async def test_steward_case3_ai_auto_rejection_cached_for_next_run(db):
    """Kasus 3: putusan is_duplicate=false disimpan di blacklist ai_auto sehingga tidak memanggil LLM lagi."""
    a = await create_master_item(
        db,
        item_name="Coklat Bubuk Tulip",
        category="Bahan Kue",
        satuan_beli="Pack",
        satuan_resep="Gram",
        konversi_resep=500,
    )
    b = await create_master_item(
        db,
        item_name="Coklat Batang Tulip",
        category="Bahan Kue",
        satuan_beli="Pcs",
        satuan_resep="Gram",
        konversi_resep=250,
    )

    llm_mock = AsyncMock(
        return_value={
            "decisions": [
                {
                    "pair_index": 0,
                    "target_item_id": a.id,
                    "source_item_ids": [b.id],
                    "is_duplicate": False,
                    "confidence": 0.18,
                    "canonical_name": "Coklat Bubuk Tulip",
                    "reasoning": "Beda jenis: bubuk vs batang.",
                }
            ]
        }
    )

    with (
        patch("app.agent.steward.dedup_agent.call_steward_llm_json", new=llm_mock),
        patch("app.agent.steward.orchestrator._notify_owner_telegram", new=AsyncMock()),
    ):
        run1 = await run_steward_cycle(db, mode="suggest_only", min_score=0.5, run_backfill=False)
        run2 = await run_steward_cycle(db, mode="suggest_only", min_score=0.5, run_backfill=False)

    assert run1.ai_auto_rejected_count == 1
    assert run1.proposals_created == 0
    assert run2.skipped_blacklisted >= 1
    # LLM hanya dipanggil 1x pada run1, TIDAK dipanggil ulang pada run2!
    assert llm_mock.await_count == 1

    rej = await db.scalar(select(MasterItemDuplicateRejection))
    assert rej is not None
    assert rej.source == "ai_auto"


@pytest.mark.asyncio
async def test_steward_admin_reject_and_gatekeeper_deterministic_match(db):
    target = await create_master_item(
        db,
        item_name="Gula Pasir Gulaku",
        category="Bahan Kue",
        satuan_beli="Kg",
        aliases="gulaku kuning, gula pasir 1kg",
    )
    other = await create_master_item(
        db,
        item_name="Gula Halus",
        category="Bahan Kue",
        satuan_beli="Pack",
    )

    # Gatekeeper wajib exact/alias match dulu tanpa memanggil LLM
    llm_mock = AsyncMock()
    with patch("app.agent.steward.matcher_agent.call_steward_llm_json", new=llm_mock):
        obs = await evaluate_incoming_item(db, "gulaku kuning", unit="Kg")
    assert obs.data.action == "matched"
    assert obs.data.master_item_id == target.id
    assert llm_mock.await_count == 0

    # Manual reject menambahkan blacklist permanen source='admin'
    p = MasterItemCleanupProposal(
        proposal_type="merge",
        status="pending_review",
        target_item_id=target.id,
        source_item_ids_json=[other.id],
        proposed_payload_json={},
        impact_summary_json={},
        blocking_reasons_json=[],
        confidence=0.72,
        reasoning="Test reject",
        dedup_signature=f"merge:{min(target.id, other.id)}-{max(target.id, other.id)}",
    )
    db.add(p)
    await db.flush()

    await reject_proposal(db, p.id, reviewed_by="manager", review_note="Beda fungsi")
    rej = await db.scalar(select(MasterItemDuplicateRejection))
    assert rej is not None
    assert rej.source == "admin"
    assert rej.rejected_by == "manager"


@pytest.mark.asyncio
async def test_steward_api_approve_and_reject_endpoints(db):
    """Pastikan endpoint HTTP approve/reject tidak error AttributeError pada require_auth (bool)."""
    from httpx import ASGITransport, AsyncClient
    from app.database.connection import get_db
    from app.main import app
    from app.services.dashboard_auth_service import SESSION_COOKIE_NAME, create_session_token

    target = await create_master_item(db, item_name="Kresek PE Bening 30 Kantong", category="Kemasan", satuan_beli="Pcs")
    src_approve = await create_master_item(db, item_name="kresek PE Bening 30", category="Kemasan", satuan_beli="Pcs")
    src_reject = await create_master_item(db, item_name="Kresek PE Hitam 30", category="Kemasan", satuan_beli="Pcs")

    p_app = MasterItemCleanupProposal(
        proposal_type="merge",
        status="pending_review",
        target_item_id=target.id,
        source_item_ids_json=[src_approve.id],
        proposed_payload_json={"canonical_name": target.item_name},
        impact_summary_json={},
        blocking_reasons_json=[],
        confidence=0.95,
        reasoning="Test API approve",
        dedup_signature=f"merge:{min(target.id, src_approve.id)}-{max(target.id, src_approve.id)}",
    )
    p_rej = MasterItemCleanupProposal(
        proposal_type="merge",
        status="pending_review",
        target_item_id=target.id,
        source_item_ids_json=[src_reject.id],
        proposed_payload_json={"canonical_name": target.item_name},
        impact_summary_json={},
        blocking_reasons_json=[],
        confidence=0.75,
        reasoning="Test API reject",
        dedup_signature=f"merge:{min(target.id, src_reject.id)}-{max(target.id, src_reject.id)}",
    )
    db.add_all([p_app, p_rej])
    await db.flush()

    async def override_get_db():
        yield db

    app.dependency_overrides[get_db] = override_get_db
    try:
        token = create_session_token()
        cookies = {SESSION_COOKIE_NAME: token}
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test", cookies=cookies) as ac:
            r1 = await ac.post(f"/api/v1/master-items/steward/proposals/{p_app.id}/approve", json={})
            assert r1.status_code == 200, r1.text
            assert r1.json()["proposal"]["status"] == "approved"
            assert r1.json()["proposal"]["reviewed_by"] == "admin"

            r2 = await ac.post(
                f"/api/v1/master-items/steward/proposals/{p_rej.id}/reject",
                json={"review_note": "Beda warna"},
            )
            assert r2.status_code == 200, r2.text
            assert r2.json()["proposal"]["status"] == "rejected"
            assert r2.json()["proposal"]["reviewed_by"] == "admin"
    finally:
        app.dependency_overrides.clear()


@pytest.mark.asyncio
async def test_steward_recheck_clears_unit_conflict_after_fix(db):
    """Setelah satuan_resep item diperbaiki, recheck_proposal membersihkan blocking_reasons."""
    from app.agent.steward.orchestrator import recheck_proposal

    target = await create_master_item(
        db,
        item_name="OATSIDE",
        category="Bahan Kue",
        satuan_beli="Liter",
        satuan_resep="ml",
        konversi_resep=1000,
    )
    source = await create_master_item(
        db,
        item_name="OATSIDE BARISTA BLEND 1L",
        category="Bahan Kue",
        satuan_beli="Pcs",
        satuan_resep="Pcs",
        konversi_resep=1,
    )
    p = MasterItemCleanupProposal(
        proposal_type="merge",
        status="pending_review",
        target_item_id=target.id,
        source_item_ids_json=[source.id],
        proposed_payload_json={"canonical_name": target.item_name},
        impact_summary_json={},
        blocking_reasons_json=[{"type": "unit_incompatible", "message": "Pcs vs ml"}],
        confidence=0.98,
        reasoning="Produk sama",
        dedup_signature=f"merge:{min(target.id, source.id)}-{max(target.id, source.id)}",
    )
    db.add(p)
    await db.flush()

    # Masih konflik sebelum diperbaiki
    still_blocked = await recheck_proposal(db, p.id)
    assert any(b["type"] == "unit_incompatible" for b in still_blocked.blocking_reasons_json)

    # Perbaiki satuan_resep source (termasuk packagings bila sudah termaterialisasi)
    source.satuan_resep = "ml"
    source.konversi_resep = 1000
    for pkg in source.packagings:
        pkg.base_unit = "ml"
        pkg.base_qty = 1000
    await db.flush()

    unblocked = await recheck_proposal(db, p.id)
    assert unblocked.blocking_reasons_json == []
