"""add estimated price to master items

Revision ID: e94f2a71c308
Revises: c8e2a91b4d70
Create Date: 2026-12-30 16:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "e94f2a71c308"
down_revision: Union[str, None] = "c8e2a91b4d70"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table("master_items") as batch_op:
        batch_op.add_column(
            sa.Column("estimated_price", sa.Numeric(precision=15, scale=2), nullable=True)
        )


def downgrade() -> None:
    with op.batch_alter_table("master_items") as batch_op:
        batch_op.drop_column("estimated_price")
