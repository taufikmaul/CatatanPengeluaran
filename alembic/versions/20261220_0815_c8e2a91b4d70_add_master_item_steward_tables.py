"""add master item steward tables

Revision ID: c8e2a91b4d70
Revises: f4e5d6c7b8a9
Create Date: 2026-12-20 08:15:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "c8e2a91b4d70"
down_revision: Union[str, None] = "f4e5d6c7b8a9"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "master_item_steward_runs",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("trigger_source", sa.String(length=32), server_default=sa.text("'scheduler'"), nullable=False),
        sa.Column("mode", sa.String(length=32), server_default=sa.text("'suggest_only'"), nullable=False),
        sa.Column("status", sa.String(length=32), server_default=sa.text("'running'"), nullable=False),
        sa.Column("candidates_scanned", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("skipped_blacklisted", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("ai_auto_rejected_count", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("proposals_created", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("blocked_count", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("auto_applied_count", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("tx_synced_count", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("error_message", sa.Text(), nullable=True),
        sa.Column("started_at", sa.DateTime(), nullable=False),
        sa.Column("finished_at", sa.DateTime(), nullable=True),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "ix_master_item_steward_runs_status",
        "master_item_steward_runs",
        ["status"],
        unique=False,
    )

    op.create_table(
        "master_item_cleanup_proposals",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("proposal_type", sa.String(length=32), server_default=sa.text("'merge'"), nullable=False),
        sa.Column("status", sa.String(length=32), server_default=sa.text("'pending_review'"), nullable=False),
        sa.Column("target_item_id", sa.Integer(), nullable=True),
        sa.Column("source_item_ids_json", sa.JSON(), nullable=False),
        sa.Column("proposed_payload_json", sa.JSON(), nullable=False),
        sa.Column("impact_summary_json", sa.JSON(), nullable=False),
        sa.Column("blocking_reasons_json", sa.JSON(), nullable=False),
        sa.Column("confidence", sa.Float(), server_default=sa.text("0.0"), nullable=False),
        sa.Column("reasoning", sa.Text(), server_default=sa.text("''"), nullable=False),
        sa.Column("dedup_signature", sa.String(length=255), nullable=False),
        sa.Column("run_id", sa.Integer(), nullable=True),
        sa.Column("reviewed_by", sa.String(length=100), nullable=True),
        sa.Column("reviewed_at", sa.DateTime(), nullable=True),
        sa.Column("review_note", sa.Text(), nullable=True),
        sa.Column("error_message", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["run_id"],
            ["master_item_steward_runs.id"],
            name="fk_mi_cleanup_proposals_run_id",
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["target_item_id"],
            ["master_items.id"],
            name="fk_mi_cleanup_proposals_target_item_id",
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("dedup_signature", name="uq_mi_cleanup_proposals_dedup_signature"),
    )
    op.create_index(
        "ix_master_item_cleanup_proposals_proposal_type",
        "master_item_cleanup_proposals",
        ["proposal_type"],
        unique=False,
    )
    op.create_index(
        "ix_master_item_cleanup_proposals_status",
        "master_item_cleanup_proposals",
        ["status"],
        unique=False,
    )
    op.create_index(
        "ix_master_item_cleanup_proposals_target_item_id",
        "master_item_cleanup_proposals",
        ["target_item_id"],
        unique=False,
    )
    op.create_index(
        "ix_master_item_cleanup_proposals_run_id",
        "master_item_cleanup_proposals",
        ["run_id"],
        unique=False,
    )
    op.create_index(
        "ix_mi_steward_proposals_status_conf",
        "master_item_cleanup_proposals",
        ["status", "confidence"],
        unique=False,
    )

    op.create_table(
        "master_item_duplicate_rejections",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("item_id_a", sa.Integer(), nullable=False),
        sa.Column("item_id_b", sa.Integer(), nullable=False),
        sa.Column("source", sa.String(length=20), server_default=sa.text("'admin'"), nullable=False),
        sa.Column("confidence", sa.Float(), nullable=True),
        sa.Column("reason", sa.Text(), nullable=True),
        sa.Column("rejected_by", sa.String(length=100), server_default=sa.text("'admin'"), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(
            ["item_id_a"],
            ["master_items.id"],
            name="fk_mi_dup_rejections_item_a",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["item_id_b"],
            ["master_items.id"],
            name="fk_mi_dup_rejections_item_b",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("item_id_a", "item_id_b", name="uq_mi_dup_rejection_pair"),
    )
    op.create_index(
        "ix_master_item_duplicate_rejections_item_id_a",
        "master_item_duplicate_rejections",
        ["item_id_a"],
        unique=False,
    )
    op.create_index(
        "ix_master_item_duplicate_rejections_item_id_b",
        "master_item_duplicate_rejections",
        ["item_id_b"],
        unique=False,
    )
    op.create_index(
        "ix_master_item_duplicate_rejections_source",
        "master_item_duplicate_rejections",
        ["source"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index("ix_master_item_duplicate_rejections_source", table_name="master_item_duplicate_rejections")
    op.drop_index("ix_master_item_duplicate_rejections_item_id_b", table_name="master_item_duplicate_rejections")
    op.drop_index("ix_master_item_duplicate_rejections_item_id_a", table_name="master_item_duplicate_rejections")
    op.drop_table("master_item_duplicate_rejections")

    op.drop_index("ix_mi_steward_proposals_status_conf", table_name="master_item_cleanup_proposals")
    op.drop_index("ix_master_item_cleanup_proposals_run_id", table_name="master_item_cleanup_proposals")
    op.drop_index("ix_master_item_cleanup_proposals_target_item_id", table_name="master_item_cleanup_proposals")
    op.drop_index("ix_master_item_cleanup_proposals_status", table_name="master_item_cleanup_proposals")
    op.drop_index("ix_master_item_cleanup_proposals_proposal_type", table_name="master_item_cleanup_proposals")
    op.drop_table("master_item_cleanup_proposals")

    op.drop_index("ix_master_item_steward_runs_status", table_name="master_item_steward_runs")
    op.drop_table("master_item_steward_runs")
