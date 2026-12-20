"""
app/agent/steward/schemas.py — Kontrak Pydantic v2 deterministik antar-agent
untuk Master Item Data Steward.
"""
from typing import Any, Generic, Literal, TypeVar
from pydantic import BaseModel, Field

T = TypeVar("T")


class AgentObservation(BaseModel, Generic[T]):
    """Observation contract standar (sesuai AGENTS.md)."""

    status: Literal["success", "warning", "error"]
    summary: str
    data: T
    next_actions: list[str] = Field(default_factory=list)


class SuggestedPackaging(BaseModel):
    label: str
    purchase_unit: str
    retail_qty: float = 1.0
    retail_unit: str
    base_qty: float
    base_unit: str
    keywords: str = ""


class DedupDecision(BaseModel):
    target_item_id: int
    source_item_ids: list[int]
    is_duplicate: bool
    confidence: float = Field(ge=0.0, le=1.0)
    canonical_name: str
    aliases_to_add: list[str] = Field(default_factory=list)
    reasoning: str = ""


class UnitCompatibilityResult(BaseModel):
    compatible: bool
    base_unit: str | None = None
    requires_target_packaging_upgrade: bool = False
    warnings: list[str] = Field(default_factory=list)
    suggested_satuan_beli: str | None = None
    suggested_satuan_resep: str | None = None
    suggested_konversi_resep: float | None = None
    suggested_packagings: list[SuggestedPackaging] = Field(default_factory=list)


class MatchGateResult(BaseModel):
    action: Literal["matched", "new_item_draft", "needs_review"]
    master_item_id: int | None = None
    packaging_id: int | None = None
    confidence: float = Field(ge=0.0, le=1.0, default=0.0)
    raw_name: str
    canonical_name: str | None = None
    notes_append: str | None = None
    reasoning: str = ""
    extra: dict[str, Any] = Field(default_factory=dict)
