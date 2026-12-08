"""add storefront opname tables

Revision ID: d9f4a2b8c1e3
Revises: 5774e5aecd9a
Create Date: 2026-12-08 20:55:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'd9f4a2b8c1e3'
down_revision: Union[str, None] = '5774e5aecd9a'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        'storefront_skus',
        sa.Column('id', sa.Integer(), autoincrement=True, nullable=False),
        sa.Column('code', sa.String(length=80), nullable=True),
        sa.Column('name', sa.String(length=255), nullable=False),
        sa.Column('normalized_key', sa.String(length=255), nullable=False),
        sa.Column('category', sa.String(length=100), nullable=False),
        sa.Column('parent_group', sa.String(length=100), nullable=True),
        sa.Column('unit', sa.String(length=30), server_default=sa.text("'pcs'"), nullable=False),
        sa.Column('menu_product_id', sa.Integer(), nullable=True),
        sa.Column('parent_menu_id', sa.Integer(), nullable=True),
        sa.Column('is_seasonal_variant', sa.Boolean(), server_default=sa.text('(false)'), nullable=False),
        sa.Column('default_price', sa.Numeric(precision=15, scale=2), server_default=sa.text('0'), nullable=False),
        sa.Column('is_active', sa.Boolean(), server_default=sa.text('(true)'), nullable=False),
        sa.Column('sort_order', sa.Integer(), server_default=sa.text('0'), nullable=False),
        sa.Column('notes', sa.Text(), nullable=True),
        sa.Column('created_at', sa.DateTime(), server_default=sa.text('(CURRENT_TIMESTAMP)'), nullable=False),
        sa.Column('updated_at', sa.DateTime(), server_default=sa.text('(CURRENT_TIMESTAMP)'), nullable=False),
        sa.ForeignKeyConstraint(['menu_product_id'], ['menu_products.id'], ondelete='SET NULL'),
        sa.ForeignKeyConstraint(['parent_menu_id'], ['menu_products.id'], ondelete='SET NULL'),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('code'),
        sa.UniqueConstraint('name'),
    )
    with op.batch_alter_table('storefront_skus', schema=None) as batch_op:
        batch_op.create_index(batch_op.f('ix_storefront_skus_category'), ['category'], unique=False)
        batch_op.create_index(batch_op.f('ix_storefront_skus_is_active'), ['is_active'], unique=False)
        batch_op.create_index(batch_op.f('ix_storefront_skus_menu_product_id'), ['menu_product_id'], unique=False)
        batch_op.create_index(batch_op.f('ix_storefront_skus_name'), ['name'], unique=True)
        batch_op.create_index(batch_op.f('ix_storefront_skus_normalized_key'), ['normalized_key'], unique=False)
        batch_op.create_index(batch_op.f('ix_storefront_skus_parent_group'), ['parent_group'], unique=False)
        batch_op.create_index(batch_op.f('ix_storefront_skus_parent_menu_id'), ['parent_menu_id'], unique=False)

    op.create_table(
        'storefront_opname_sessions',
        sa.Column('id', sa.Integer(), autoincrement=True, nullable=False),
        sa.Column('opname_date', sa.Date(), nullable=False),
        sa.Column('status', sa.String(length=20), server_default=sa.text("'draft'"), nullable=False),
        sa.Column('is_historical_backfill', sa.Boolean(), server_default=sa.text('(false)'), nullable=False),
        sa.Column('performed_by', sa.String(length=120), nullable=True),
        sa.Column('actor', sa.String(length=100), server_default=sa.text("'system'"), nullable=False),
        sa.Column('submitted_at', sa.DateTime(), nullable=True),
        sa.Column('locked_at', sa.DateTime(), nullable=True),
        sa.Column('telegram_sent_at', sa.DateTime(), nullable=True),
        sa.Column('notes', sa.Text(), nullable=True),
        sa.Column('created_at', sa.DateTime(), server_default=sa.text('(CURRENT_TIMESTAMP)'), nullable=False),
        sa.Column('updated_at', sa.DateTime(), server_default=sa.text('(CURRENT_TIMESTAMP)'), nullable=False),
        sa.PrimaryKeyConstraint('id'),
    )
    with op.batch_alter_table('storefront_opname_sessions', schema=None) as batch_op:
        batch_op.create_index(batch_op.f('ix_storefront_opname_sessions_is_historical_backfill'), ['is_historical_backfill'], unique=False)
        batch_op.create_index(batch_op.f('ix_storefront_opname_sessions_opname_date'), ['opname_date'], unique=True)
        batch_op.create_index(batch_op.f('ix_storefront_opname_sessions_status'), ['status'], unique=False)

    op.create_table(
        'storefront_opname_lines',
        sa.Column('id', sa.Integer(), autoincrement=True, nullable=False),
        sa.Column('session_id', sa.Integer(), nullable=False),
        sa.Column('opname_date', sa.Date(), nullable=False),
        sa.Column('sku_id', sa.Integer(), nullable=False),
        sa.Column('sku_name_snapshot', sa.String(length=255), nullable=False),
        sa.Column('category_snapshot', sa.String(length=100), nullable=False),
        sa.Column('unit_snapshot', sa.String(length=30), server_default=sa.text("'pcs'"), nullable=False),
        sa.Column('opening_qty', sa.Numeric(precision=12, scale=2), server_default=sa.text('0'), nullable=False),
        sa.Column('in_qty', sa.Numeric(precision=12, scale=2), server_default=sa.text('0'), nullable=False),
        sa.Column('in_prefill_qty', sa.Numeric(precision=12, scale=2), server_default=sa.text('0'), nullable=False),
        sa.Column('return_qty', sa.Numeric(precision=12, scale=2), server_default=sa.text('0'), nullable=False),
        sa.Column('return_reason', sa.String(length=120), nullable=True),
        sa.Column('out_qty', sa.Numeric(precision=12, scale=2), server_default=sa.text('0'), nullable=False),
        sa.Column('out_prefill_qty', sa.Numeric(precision=12, scale=2), server_default=sa.text('0'), nullable=False),
        sa.Column('expected_qty', sa.Numeric(precision=12, scale=2), server_default=sa.text('0'), nullable=False),
        sa.Column('closing_physical_qty', sa.Numeric(precision=12, scale=2), nullable=True),
        sa.Column('variance_qty', sa.Numeric(precision=12, scale=2), server_default=sa.text('0'), nullable=False),
        sa.Column('is_counted', sa.Boolean(), server_default=sa.text('(false)'), nullable=False),
        sa.Column('is_anomaly_confirmed', sa.Boolean(), server_default=sa.text('(false)'), nullable=False),
        sa.Column('notes', sa.Text(), nullable=True),
        sa.Column('created_at', sa.DateTime(), server_default=sa.text('(CURRENT_TIMESTAMP)'), nullable=False),
        sa.Column('updated_at', sa.DateTime(), server_default=sa.text('(CURRENT_TIMESTAMP)'), nullable=False),
        sa.ForeignKeyConstraint(['session_id'], ['storefront_opname_sessions.id'], ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['sku_id'], ['storefront_skus.id'], ondelete='RESTRICT'),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('session_id', 'sku_id', name='uq_opname_session_sku'),
    )
    with op.batch_alter_table('storefront_opname_lines', schema=None) as batch_op:
        batch_op.create_index('ix_opname_lines_date_sku', ['opname_date', 'sku_id'], unique=False)
        batch_op.create_index(batch_op.f('ix_storefront_opname_lines_opname_date'), ['opname_date'], unique=False)
        batch_op.create_index(batch_op.f('ix_storefront_opname_lines_session_id'), ['session_id'], unique=False)
        batch_op.create_index(batch_op.f('ix_storefront_opname_lines_sku_id'), ['sku_id'], unique=False)


def downgrade() -> None:
    with op.batch_alter_table('storefront_opname_lines', schema=None) as batch_op:
        batch_op.drop_index(batch_op.f('ix_storefront_opname_lines_sku_id'))
        batch_op.drop_index(batch_op.f('ix_storefront_opname_lines_session_id'))
        batch_op.drop_index(batch_op.f('ix_storefront_opname_lines_opname_date'))
        batch_op.drop_index('ix_opname_lines_date_sku')
    op.drop_table('storefront_opname_lines')

    with op.batch_alter_table('storefront_opname_sessions', schema=None) as batch_op:
        batch_op.drop_index(batch_op.f('ix_storefront_opname_sessions_status'))
        batch_op.drop_index(batch_op.f('ix_storefront_opname_sessions_opname_date'))
        batch_op.drop_index(batch_op.f('ix_storefront_opname_sessions_is_historical_backfill'))
    op.drop_table('storefront_opname_sessions')

    with op.batch_alter_table('storefront_skus', schema=None) as batch_op:
        batch_op.drop_index(batch_op.f('ix_storefront_skus_parent_menu_id'))
        batch_op.drop_index(batch_op.f('ix_storefront_skus_parent_group'))
        batch_op.drop_index(batch_op.f('ix_storefront_skus_normalized_key'))
        batch_op.drop_index(batch_op.f('ix_storefront_skus_name'))
        batch_op.drop_index(batch_op.f('ix_storefront_skus_menu_product_id'))
        batch_op.drop_index(batch_op.f('ix_storefront_skus_is_active'))
        batch_op.drop_index(batch_op.f('ix_storefront_skus_category'))
    op.drop_table('storefront_skus')
