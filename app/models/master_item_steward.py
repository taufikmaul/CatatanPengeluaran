"""
app/models/master_item_steward.py — Model Antrean Review, Blacklist Pasangan, dan Audit Run
untuk Master Item Data Steward (4-Agent Continuous Cleanup).
"""
from datetime import datetime
from sqlalchemy import (
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    JSON,
    String,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship
from app.database.connection import Base


class MasterItemStewardRun(Base):
    """Riwayat setiap siklus eksekusi Master Item Steward."""

    __tablename__ = "master_item_steward_runs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    trigger_source: Mapped[str] = mapped_column(
        String(32), nullable=False, default="scheduler", server_default=text("'scheduler'")
    )  # scheduler | manual | api
    mode: Mapped[str] = mapped_column(
        String(32), nullable=False, default="suggest_only", server_default=text("'suggest_only'")
    )  # dry_run | suggest_only | auto_safe
    status: Mapped[str] = mapped_column(
        String(32), nullable=False, default="running", server_default=text("'running'"), index=True
    )  # running | completed | failed
    candidates_scanned: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    skipped_blacklisted: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    ai_auto_rejected_count: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    proposals_created: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    blocked_count: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    auto_applied_count: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    tx_synced_count: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    started_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, nullable=False)
    finished_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)

    proposals: Mapped[list["MasterItemCleanupProposal"]] = relationship(
        "MasterItemCleanupProposal",
        back_populates="run",
    )


class MasterItemCleanupProposal(Base):
    """Antrean proposal pembersihan data master item (merge / normalisasi satuan / tx match)."""

    __tablename__ = "master_item_cleanup_proposals"
    __table_args__ = (
        Index("ix_mi_steward_proposals_status_conf", "status", "confidence"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    proposal_type: Mapped[str] = mapped_column(
        String(32), nullable=False, default="merge", server_default=text("'merge'"), index=True
    )  # merge | unit_normalize | tx_match
    status: Mapped[str] = mapped_column(
        String(32), nullable=False, default="pending_review", server_default=text("'pending_review'"), index=True
    )  # pending_review | approved | auto_applied | rejected | failed | superseded
    target_item_id: Mapped[int | None] = mapped_column(
        Integer,
        ForeignKey("master_items.id", name="fk_mi_cleanup_proposals_target_item_id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    source_item_ids_json: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    proposed_payload_json: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    impact_summary_json: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    blocking_reasons_json: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    confidence: Mapped[float] = mapped_column(Float, nullable=False, default=0.0, server_default=text("0.0"))
    reasoning: Mapped[str] = mapped_column(Text, nullable=False, default="", server_default=text("''"))
    dedup_signature: Mapped[str] = mapped_column(String(255), nullable=False, unique=True, index=True)
    run_id: Mapped[int | None] = mapped_column(
        Integer,
        ForeignKey("master_item_steward_runs.id", name="fk_mi_cleanup_proposals_run_id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    reviewed_by: Mapped[str | None] = mapped_column(String(100), nullable=True)
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    review_note: Mapped[str | None] = mapped_column(Text, nullable=True)
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime, default=datetime.utcnow, onupdate=datetime.utcnow, nullable=False
    )

    run: Mapped["MasterItemStewardRun | None"] = relationship(
        "MasterItemStewardRun",
        back_populates="proposals",
    )


class MasterItemDuplicateRejection(Base):
    """Blacklist pasangan item yang dinyatakan bukan duplikat (oleh admin atau cache ai_auto)."""

    __tablename__ = "master_item_duplicate_rejections"
    __table_args__ = (
        UniqueConstraint("item_id_a", "item_id_b", name="uq_mi_dup_rejection_pair"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    item_id_a: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("master_items.id", name="fk_mi_dup_rejections_item_a", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    item_id_b: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("master_items.id", name="fk_mi_dup_rejections_item_b", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    source: Mapped[str] = mapped_column(
        String(20), nullable=False, default="admin", server_default=text("'admin'"), index=True
    )  # admin | ai_auto
    confidence: Mapped[float | None] = mapped_column(Float, nullable=True)
    reason: Mapped[str | None] = mapped_column(Text, nullable=True)
    rejected_by: Mapped[str] = mapped_column(
        String(100), nullable=False, default="admin", server_default=text("'admin'")
    )
    created_at: Mapped[datetime] = mapped_column(DateTime, default=datetime.utcnow, nullable=False)
