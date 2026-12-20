"""
app/agent/steward/dedup_agent.py — Agent 2: Deduplication & Alias Agent.
Mengevaluasi pasangan kandidat duplikat dari audit_duplicate_master_items()
secara semantik menggunakan LLM dalam batch kecil (10-15 pasangan per call).
"""
import json
from typing import Any
from app.agent.steward.llm import call_steward_llm_json
from app.agent.steward.schemas import AgentObservation, DedupDecision

SYSTEM_PROMPT = (
    "Anda adalah Deduplication & Alias Specialist untuk katalog bahan baku bakery/F&B. "
    "Tugas Anda menilai apakah pasangan item bahan baku adalah PRODUK YANG SAMA "
    "(hanya berbeda penulisan, typo, singkatan, atau ukuran/kemasan), atau BERBEDA.\n\n"
    "ATURAN KERAS:\n"
    "- DILARANG menggabungkan jenis/varian bahan berbeda fungsi di resep! Contoh TIDAK SAMA:\n"
    "  * Tepung Terigu vs Tepung Maizena vs Tepung Tapioka\n"
    "  * Coklat Bubuk vs Coklat Batang vs Coklat Compound\n"
    "  * Gula Pasir vs Gula Halus vs Gula Aren\n"
    "  * Mentega/Butter vs Margarin\n"
    "  * Susu Cair/UHT vs Susu Kental Manis (SKM) vs Susu Bubuk\n"
    "- Item yang sama beda ukuran/kemasan BOLEH digabung (contoh: 'SKM Carnation 495g' dan 'Susu Carnation').\n"
    "- Pilih target_item_id pada item dengan nama paling bersih/umum dan/atau transaksi paling banyak.\n"
    "- WAJIB keluarkan HANYA JSON valid dengan format:\n"
    '{"decisions": [{"pair_index": 0, "target_item_id": 1, "source_item_ids": [2], '
    '"is_duplicate": true, "confidence": 0.94, "canonical_name": "Susu Carnation", '
    '"aliases_to_add": ["skm carnation 495g"], "reasoning": "..."}]}'
)


def _chunk_list(items: list[dict[str, Any]], chunk_size: int) -> list[list[dict[str, Any]]]:
    return [items[i : i + chunk_size] for i in range(0, len(items), chunk_size)]


def _normalize_decision(raw: dict[str, Any], pair: dict[str, Any]) -> DedupDecision | None:
    item_a = pair.get("item_a") or {}
    item_b = pair.get("item_b") or {}
    id_a = int(item_a.get("id", 0))
    id_b = int(item_b.get("id", 0))
    if not id_a or not id_b or id_a == id_b:
        return None

    allowed_ids = {id_a, id_b}
    try:
        target_id = int(raw.get("target_item_id") or id_a)
    except (TypeError, ValueError):
        target_id = id_a
    if target_id not in allowed_ids:
        target_id = id_a

    source_ids = [i for i in allowed_ids if i != target_id]
    is_dup = bool(raw.get("is_duplicate", False))
    try:
        conf = max(0.0, min(1.0, float(raw.get("confidence", 0.0))))
    except (TypeError, ValueError):
        conf = 0.0

    target_obj = item_a if target_id == id_a else item_b
    source_obj = item_b if target_id == id_a else item_a
    canonical_name = str(raw.get("canonical_name") or target_obj.get("item_name") or "").strip()
    if not canonical_name:
        canonical_name = str(target_obj.get("item_name") or "")

    raw_aliases = raw.get("aliases_to_add") or []
    aliases_to_add = [
        str(a).strip() for a in raw_aliases if isinstance(a, str) and str(a).strip()
    ]
    if is_dup and not aliases_to_add and source_obj.get("item_name"):
        s_name = str(source_obj["item_name"]).strip()
        if s_name.lower() != canonical_name.lower():
            aliases_to_add = [s_name]

    reasoning = str(raw.get("reasoning") or "").strip()

    return DedupDecision(
        target_item_id=target_id,
        source_item_ids=source_ids,
        is_duplicate=is_dup,
        confidence=conf,
        canonical_name=canonical_name,
        aliases_to_add=aliases_to_add,
        reasoning=reasoning,
    )


async def evaluate_duplicate_pairs(
    pairs: list[dict[str, Any]],
    batch_size: int = 12,
) -> AgentObservation[list[DedupDecision]]:
    """Evaluasi daftar pasangan kandidat duplikat menggunakan LLM secara batch."""
    if not pairs:
        return AgentObservation(
            status="success",
            summary="Tidak ada pasangan kandidat baru untuk dievaluasi.",
            data=[],
        )

    decisions: list[DedupDecision] = []
    errors: list[str] = []

    for chunk in _chunk_list(pairs, max(1, batch_size)):
        compact_payload = []
        for idx, p in enumerate(chunk):
            a = p.get("item_a") or {}
            b = p.get("item_b") or {}
            compact_payload.append(
                {
                    "pair_index": idx,
                    "similarity_score": round(float(p.get("similarity_score", p.get("score", 0.0))), 3),
                    "item_a": {
                        "id": a.get("id"),
                        "name": a.get("item_name"),
                        "category": a.get("category"),
                        "satuan_beli": a.get("satuan_beli"),
                        "satuan_resep": a.get("satuan_resep"),
                        "aliases": a.get("aliases"),
                        "tx_count": a.get("tx_count", 0),
                    },
                    "item_b": {
                        "id": b.get("id"),
                        "name": b.get("item_name"),
                        "category": b.get("category"),
                        "satuan_beli": b.get("satuan_beli"),
                        "satuan_resep": b.get("satuan_resep"),
                        "aliases": b.get("aliases"),
                        "tx_count": b.get("tx_count", 0),
                    },
                }
            )

        messages = [
            {"role": "system", "content": SYSTEM_PROMPT},
            {
                "role": "user",
                "content": (
                    "Evaluasi pasangan bahan baku berikut:\n"
                    f"{json.dumps(compact_payload, ensure_ascii=False)}"
                ),
            },
        ]
        resp = await call_steward_llm_json(messages, operation="steward_dedup")
        if "error" in resp:
            errors.append(str(resp["error"]))
            continue

        raw_decisions = resp.get("decisions")
        if not isinstance(raw_decisions, list):
            errors.append("Respons LLM tidak memiliki key 'decisions' berupa list.")
            continue

        by_idx: dict[int, dict[str, Any]] = {}
        for d in raw_decisions:
            if isinstance(d, dict) and "pair_index" in d:
                try:
                    by_idx[int(d["pair_index"])] = d
                except (TypeError, ValueError):
                    continue

        for idx, pair in enumerate(chunk):
            raw_d = by_idx.get(idx)
            if not raw_d:
                continue
            norm = _normalize_decision(raw_d, pair)
            if norm is not None:
                decisions.append(norm)

    if errors and not decisions:
        return AgentObservation(
            status="error",
            summary=f"Gagal mengevaluasi {len(pairs)} pasangan duplikat: {errors[0]}",
            data=[],
            next_actions=["Periksa konfigurasi Sumopod API key/URL dan ai_error_logs."],
        )

    dup_count = sum(1 for d in decisions if d.is_duplicate)
    status = "warning" if errors else "success"
    summary = (
        f"Evaluasi {len(decisions)}/{len(pairs)} pasangan selesai "
        f"({dup_count} duplikat, {len(decisions) - dup_count} bukan duplikat)."
    )
    if errors:
        summary += f" Terdapat {len(errors)} batch gagal."
    return AgentObservation(status=status, summary=summary, data=decisions)
