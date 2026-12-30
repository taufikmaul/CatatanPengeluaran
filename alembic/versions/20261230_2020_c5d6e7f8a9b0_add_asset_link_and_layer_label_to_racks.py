"""add asset link and optional layer placement to storage racks

Revision ID: c5d6e7f8a9b0
Revises: b4c5d6e7f8a9
Create Date: 2026-12-30 20:20:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "c5d6e7f8a9b0"
down_revision: Union[str, None] = "b4c5d6e7f8a9"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table("storage_racks") as batch_op:
        batch_op.add_column(sa.Column("fixed_asset_id", sa.Integer(), nullable=True))
        batch_op.create_foreign_key(
            "fk_storage_racks_fixed_asset_id",
            "fixed_assets",
            ["fixed_asset_id"],
            ["id"],
            ondelete="SET NULL",
        )
        batch_op.create_index("ix_storage_racks_fixed_asset_id", ["fixed_asset_id"], unique=False)

    with op.batch_alter_table("storage_rack_items") as batch_op:
        batch_op.add_column(sa.Column("layer_label", sa.String(length=80), nullable=True))
        batch_op.create_index("ix_storage_rack_items_layer_label", ["layer_label"], unique=False)


def downgrade() -> None:
    with op.batch_alter_table("storage_rack_items") as batch_op:
        batch_op.drop_index("ix_storage_rack_items_layer_label")
        batch_op.drop_column("layer_label")

    with op.batch_alter_table("storage_racks") as batch_op:
        batch_op.drop_index("ix_storage_racks_fixed_asset_id")
        batch_op.drop_constraint("fk_storage_racks_fixed_asset_id", type_="foreignkey")
        batch_op.drop_column("fixed_asset_id")
