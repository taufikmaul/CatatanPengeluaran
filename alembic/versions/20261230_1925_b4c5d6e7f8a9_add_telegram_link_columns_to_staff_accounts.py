"""add telegram link columns to staff_accounts

Revision ID: b4c5d6e7f8a9
Revises: f9a8b7c6d5e4
Create Date: 2026-12-30 19:25:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "b4c5d6e7f8a9"
down_revision: Union[str, None] = "f9a8b7c6d5e4"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table("staff_accounts") as batch_op:
        batch_op.add_column(sa.Column("telegram_id", sa.BigInteger(), nullable=True))
        batch_op.add_column(sa.Column("telegram_username", sa.String(length=100), nullable=True))
        batch_op.add_column(sa.Column("telegram_link_token", sa.String(length=64), nullable=True))
        batch_op.add_column(sa.Column("telegram_link_expires_at", sa.DateTime(), nullable=True))
        batch_op.add_column(sa.Column("telegram_linked_at", sa.DateTime(), nullable=True))
        batch_op.create_index("ix_staff_accounts_telegram_id", ["telegram_id"], unique=True)
        batch_op.create_index("ix_staff_accounts_telegram_link_token", ["telegram_link_token"], unique=True)


def downgrade() -> None:
    with op.batch_alter_table("staff_accounts") as batch_op:
        batch_op.drop_index("ix_staff_accounts_telegram_link_token")
        batch_op.drop_index("ix_staff_accounts_telegram_id")
        batch_op.drop_column("telegram_linked_at")
        batch_op.drop_column("telegram_link_expires_at")
        batch_op.drop_column("telegram_link_token")
        batch_op.drop_column("telegram_username")
        batch_op.drop_column("telegram_id")
