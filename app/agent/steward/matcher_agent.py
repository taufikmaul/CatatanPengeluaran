"""
app/agent/steward/matcher_agent.py — Agent 4: Transaction Matcher & Gatekeeper Agent.
1. Real-time: memvalidasi item baru yang akan masuk (exact/alias/fuzzy deterministik dulu,
   LLM fallback hanya bila miss).
2. Batch: membungkus sync_changed_expenses_delta() untuk backfill transaksi lama.
"""
import json
from sqlalchemy.ext.asyncio import AsyncSession
from app.agent.steward.llm import call_steward_llm_json
from app.agent.steward.schemas import AgentObservation, MatchGateResult
from app.services.expense_service import sync_changed_expenses_delta
from app.services.master_item_service import (
    append_original_name_to_notes,
    find_best_master_match,
    list_master_items,
    _normalize_str,
)

GATEKEEPER_SYSTEM_PROMPT = (
    "Anda adalah Transaction Gatekeeper untuk katalog bahan baku bakery/F&B. "
    "Cocokkan nama barang baru dari struk/input ke salah satu kandidat master_items jika memang "
    "produk yang sama. Jika tidak yakin atau produk berbeda jenis, jangan dipaksakan.\n\n"
    "WAJIB keluarkan HANYA JSON valid:\n"
    '{"action": "matched" | "new_item_draft" | "needs_review", '
    '"master_item_id": <int atau null>, "confidence": 0.0-1.0, "reasoning": "..."}'
)


async def evaluate_incoming_item(
    db: AsyncSession,
    raw_name: str,
    unit: str | None = None,
    supplier: str | None = None,
    use_llm_fallback: bool = True,
) -> AgentObservation[MatchGateResult]:
    """Cocokkan 1 item baru yang akan masuk ke MasterItem yang sudah rapi."""
    clean_raw = (raw_name or "").strip()
    if not clean_raw:
        return AgentObservation(
            status="warning",
            summary="Nama item kosong.",
            data=MatchGateResult(
                action="needs_review",
                raw_name="",
                confidence=0.0,
                reasoning="Nama item masuk kosong.",
            ),
        )

    master_items = await list_master_items(db)
    matched_item = find_best_master_match(clean_raw, master_items, threshold=0.78)
    if matched_item is not None:
        notes_append = append_original_name_to_notes(clean_raw, matched_item.item_name, "")
        res = MatchGateResult(
            action="matched",
            master_item_id=matched_item.id,
            confidence=0.95,
            raw_name=clean_raw,
            canonical_name=matched_item.item_name,
            notes_append=notes_append or None,
            reasoning="Deterministic exact/alias/fuzzy match via find_best_master_match.",
        )
        return AgentObservation(
            status="success",
            summary=f"'{clean_raw}' cocok ke #{matched_item.id} '{matched_item.item_name}'.",
            data=res,
        )

    if not use_llm_fallback or not master_items:
        res = MatchGateResult(
            action="new_item_draft",
            master_item_id=None,
            confidence=0.0,
            raw_name=clean_raw,
            canonical_name=clean_raw,
            reasoning="Tidak ada exact/alias match dengan skor tinggi.",
        )
        return AgentObservation(
            status="warning",
            summary=f"'{clean_raw}' perlu verifikasi atau dibuat sebagai draf item baru.",
            data=res,
        )

    # Pilih top-10 kandidat berdasarkan irisan token agar prompt ringkas
    raw_tokens = set(_normalize_str(clean_raw).split())
    scored_candidates = []
    for mi in master_items:
        mi_tokens = set(_normalize_str(f"{mi.item_name} {mi.aliases or ''}").split())
        overlap = len(raw_tokens & mi_tokens)
        if overlap > 0 or (matched_item and mi.id == matched_item.id):
            scored_candidates.append((overlap, mi))
    scored_candidates.sort(key=lambda x: x[0], reverse=True)
    top_candidates = [mi for _, mi in scored_candidates[:10]] or master_items[:10]

    cand_payload = [
        {
            "id": mi.id,
            "name": mi.item_name,
            "category": mi.category,
            "satuan_beli": mi.satuan_beli,
            "aliases": mi.aliases,
        }
        for mi in top_candidates
    ]
    user_content = json.dumps(
        {
            "raw_item": {"name": clean_raw, "unit": unit, "supplier": supplier},
            "candidates": cand_payload,
        },
        ensure_ascii=False,
    )
    resp = await call_steward_llm_json(
        [
            {"role": "system", "content": GATEKEEPER_SYSTEM_PROMPT},
            {"role": "user", "content": user_content},
        ],
        operation="steward_gatekeeper",
    )
    if "error" in resp:
        return AgentObservation(
            status="warning",
            summary=f"Fallback LLM gagal untuk '{clean_raw}', diarahkan ke review.",
            data=MatchGateResult(
                action="needs_review",
                raw_name=clean_raw,
                confidence=0.0,
                reasoning=str(resp["error"]),
            ),
        )

    action = str(resp.get("action") or "needs_review")
    if action not in ("matched", "new_item_draft", "needs_review"):
        action = "needs_review"
    cand_map = {mi.id: mi for mi in top_candidates}
    chosen_id = resp.get("master_item_id")
    chosen_mi = None
    if chosen_id is not None:
        try:
            chosen_mi = cand_map.get(int(chosen_id))
        except (TypeError, ValueError):
            chosen_mi = None
    if action == "matched" and chosen_mi is None:
        action = "needs_review"

    try:
        conf = max(0.0, min(1.0, float(resp.get("confidence", 0.0))))
    except (TypeError, ValueError):
        conf = 0.0

    notes_append = (
        append_original_name_to_notes(clean_raw, chosen_mi.item_name, "")
        if chosen_mi
        else None
    )
    res = MatchGateResult(
        action=action,  # type: ignore[arg-type]
        master_item_id=chosen_mi.id if chosen_mi else None,
        confidence=conf,
        raw_name=clean_raw,
        canonical_name=chosen_mi.item_name if chosen_mi else clean_raw,
        notes_append=notes_append or None,
        reasoning=str(resp.get("reasoning") or ""),
    )
    return AgentObservation(
        status="success" if action == "matched" else "warning",
        summary=f"Gatekeeper: '{clean_raw}' -> {action}"
        + (f" (#{chosen_mi.id} '{chosen_mi.item_name}')" if chosen_mi else ""),
        data=res,
    )


async def run_transaction_backfill(
    db: AsyncSession,
    limit: int = 250,
    actor: str = "agent:steward_matcher",
) -> AgentObservation[dict]:
    """Jalankan delta sync transaksi ke Master Item yang sudah rapi."""
    res = await sync_changed_expenses_delta(db, limit=limit, actor=actor)
    synced = int(res.get("synced_count", 0))
    return AgentObservation(
        status="success",
        summary=f"Backfill transaksi selesai ({synced} transaksi tersinkron).",
        data=res,
    )
