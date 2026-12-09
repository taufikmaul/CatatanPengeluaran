"""add material inventory module

Revision ID: f4e5d6c7b8a9
Revises: 382aa746f691
Create Date: 2026-12-09 07:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = 'f4e5d6c7b8a9'
down_revision: Union[str, None] = '382aa746f691'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        'inventory_lots',
        sa.Column('id', sa.Integer(), autoincrement=True, nullable=False),
        sa.Column('master_item_id', sa.Integer(), nullable=False),
        sa.Column('lot_code', sa.String(length=80), nullable=False),
        sa.Column('received_date', sa.Date(), nullable=False),
        sa.Column('expired_date', sa.Date(), nullable=True),
        sa.Column('base_unit', sa.String(length=50), nullable=False),
        sa.Column('qty_initial', sa.Numeric(precision=16, scale=4), nullable=False),
        sa.Column('qty_remaining', sa.Numeric(precision=16, scale=4), nullable=False),
        sa.Column('unit_cost_base', sa.Numeric(precision=15, scale=4), server_default=sa.text('0'), nullable=False),
        sa.Column('source_ref_type', sa.String(length=40), nullable=False),
        sa.Column('source_ref_id', sa.Integer(), nullable=True),
        sa.Column('notes', sa.Text(), nullable=True),
        sa.Column('is_active', sa.Boolean(), server_default=sa.text('true'), nullable=False),
        sa.Column('created_at', sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.Column('updated_at', sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.ForeignKeyConstraint(['master_item_id'], ['master_items.id'], name='fk_inventory_lots_master_item_id', ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index(op.f('ix_inventory_lots_master_item_id'), 'inventory_lots', ['master_item_id'], unique=False)
    op.create_index(op.f('ix_inventory_lots_lot_code'), 'inventory_lots', ['lot_code'], unique=False)
    op.create_index(op.f('ix_inventory_lots_received_date'), 'inventory_lots', ['received_date'], unique=False)
    op.create_index(op.f('ix_inventory_lots_expired_date'), 'inventory_lots', ['expired_date'], unique=False)
    op.create_index(op.f('ix_inventory_lots_source_ref_id'), 'inventory_lots', ['source_ref_id'], unique=False)
    op.create_index(op.f('ix_inventory_lots_is_active'), 'inventory_lots', ['is_active'], unique=False)

    op.create_table(
        'inventory_movements',
        sa.Column('id', sa.Integer(), autoincrement=True, nullable=False),
        sa.Column('master_item_id', sa.Integer(), nullable=False),
        sa.Column('movement_date', sa.Date(), nullable=False),
        sa.Column('movement_type', sa.String(length=40), nullable=False),
        sa.Column('qty_base', sa.Numeric(precision=16, scale=4), nullable=False),
        sa.Column('base_unit', sa.String(length=50), nullable=False),
        sa.Column('unit_cost_base', sa.Numeric(precision=15, scale=4), server_default=sa.text('0'), nullable=False),
        sa.Column('value_delta', sa.Numeric(precision=15, scale=2), server_default=sa.text('0'), nullable=False),
        sa.Column('lot_id', sa.Integer(), nullable=True),
        sa.Column('ref_type', sa.String(length=40), nullable=False),
        sa.Column('ref_id', sa.Integer(), nullable=True),
        sa.Column('reversal_of_id', sa.Integer(), nullable=True),
        sa.Column('reversed_movement_type', sa.String(length=40), nullable=True),
        sa.Column('is_reversed', sa.Boolean(), server_default=sa.text('false'), nullable=False),
        sa.Column('conversion_warning', sa.Text(), nullable=True),
        sa.Column('notes', sa.Text(), nullable=True),
        sa.Column('actor', sa.String(length=100), server_default=sa.text("'system'"), nullable=False),
        sa.Column('created_at', sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.ForeignKeyConstraint(['master_item_id'], ['master_items.id'], name='fk_inventory_movements_master_item_id', ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['lot_id'], ['inventory_lots.id'], name='fk_inventory_movements_lot_id', ondelete='SET NULL'),
        sa.ForeignKeyConstraint(['reversal_of_id'], ['inventory_movements.id'], name='fk_inventory_movements_reversal_of_id', ondelete='SET NULL'),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index(op.f('ix_inventory_movements_master_item_id'), 'inventory_movements', ['master_item_id'], unique=False)
    op.create_index(op.f('ix_inventory_movements_movement_date'), 'inventory_movements', ['movement_date'], unique=False)
    op.create_index(op.f('ix_inventory_movements_movement_type'), 'inventory_movements', ['movement_type'], unique=False)
    op.create_index(op.f('ix_inventory_movements_lot_id'), 'inventory_movements', ['lot_id'], unique=False)
    op.create_index(op.f('ix_inventory_movements_ref_type'), 'inventory_movements', ['ref_type'], unique=False)
    op.create_index(op.f('ix_inventory_movements_ref_id'), 'inventory_movements', ['ref_id'], unique=False)
    op.create_index(op.f('ix_inventory_movements_reversal_of_id'), 'inventory_movements', ['reversal_of_id'], unique=False)
    op.create_index(op.f('ix_inventory_movements_is_reversed'), 'inventory_movements', ['is_reversed'], unique=False)
    op.create_index('ix_inv_movements_item_date', 'inventory_movements', ['master_item_id', 'movement_date'], unique=False)
    op.create_index('ix_inv_movements_ref', 'inventory_movements', ['ref_type', 'ref_id'], unique=False)

    op.create_table(
        'material_opname_sessions',
        sa.Column('id', sa.Integer(), autoincrement=True, nullable=False),
        sa.Column('opname_date', sa.Date(), nullable=False),
        sa.Column('title', sa.String(length=160), server_default=sa.text("'Opname Bahan Baku'"), nullable=False),
        sa.Column('category_filter', sa.String(length=100), nullable=True),
        sa.Column('status', sa.String(length=20), server_default=sa.text("'submitted'"), nullable=False),
        sa.Column('performed_by', sa.String(length=120), nullable=True),
        sa.Column('actor', sa.String(length=100), server_default=sa.text("'system'"), nullable=False),
        sa.Column('notes', sa.Text(), nullable=True),
        sa.Column('inventory_opname_id', sa.Integer(), nullable=True),
        sa.Column('total_expected_value', sa.Numeric(precision=15, scale=2), server_default=sa.text('0'), nullable=False),
        sa.Column('total_physical_value', sa.Numeric(precision=15, scale=2), server_default=sa.text('0'), nullable=False),
        sa.Column('total_variance_value', sa.Numeric(precision=15, scale=2), server_default=sa.text('0'), nullable=False),
        sa.Column('submitted_at', sa.DateTime(), nullable=True),
        sa.Column('created_at', sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.Column('updated_at', sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.ForeignKeyConstraint(['inventory_opname_id'], ['inventory_opnames.id'], name='fk_mat_opname_sessions_inv_opname_id', ondelete='SET NULL'),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index(op.f('ix_material_opname_sessions_opname_date'), 'material_opname_sessions', ['opname_date'], unique=False)
    op.create_index(op.f('ix_material_opname_sessions_status'), 'material_opname_sessions', ['status'], unique=False)
    op.create_index(op.f('ix_material_opname_sessions_inventory_opname_id'), 'material_opname_sessions', ['inventory_opname_id'], unique=False)

    op.create_table(
        'material_opname_lines',
        sa.Column('id', sa.Integer(), autoincrement=True, nullable=False),
        sa.Column('session_id', sa.Integer(), nullable=False),
        sa.Column('master_item_id', sa.Integer(), nullable=False),
        sa.Column('item_name_snapshot', sa.String(length=255), nullable=False),
        sa.Column('category_snapshot', sa.String(length=100), nullable=False),
        sa.Column('base_unit', sa.String(length=50), nullable=False),
        sa.Column('input_qty', sa.Numeric(precision=16, scale=4), nullable=False),
        sa.Column('input_unit', sa.String(length=50), nullable=False),
        sa.Column('expected_qty', sa.Numeric(precision=16, scale=4), nullable=False),
        sa.Column('physical_qty', sa.Numeric(precision=16, scale=4), nullable=False),
        sa.Column('variance_qty', sa.Numeric(precision=16, scale=4), nullable=False),
        sa.Column('unit_cost_base', sa.Numeric(precision=15, scale=4), server_default=sa.text('0'), nullable=False),
        sa.Column('variance_value', sa.Numeric(precision=15, scale=2), server_default=sa.text('0'), nullable=False),
        sa.Column('is_anomaly', sa.Boolean(), server_default=sa.text('false'), nullable=False),
        sa.Column('is_anomaly_confirmed', sa.Boolean(), server_default=sa.text('false'), nullable=False),
        sa.Column('notes', sa.Text(), nullable=True),
        sa.ForeignKeyConstraint(['master_item_id'], ['master_items.id'], name='fk_mat_opname_lines_master_item_id', ondelete='RESTRICT'),
        sa.ForeignKeyConstraint(['session_id'], ['material_opname_sessions.id'], name='fk_mat_opname_lines_session_id', ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('session_id', 'master_item_id', name='uq_material_opname_session_item'),
    )
    op.create_index(op.f('ix_material_opname_lines_session_id'), 'material_opname_lines', ['session_id'], unique=False)
    op.create_index(op.f('ix_material_opname_lines_master_item_id'), 'material_opname_lines', ['master_item_id'], unique=False)

    with op.batch_alter_table('master_items', schema=None) as batch_op:
        batch_op.add_column(sa.Column('is_stocked', sa.Boolean(), server_default=sa.text('true'), nullable=False))
        batch_op.add_column(sa.Column('min_stock', sa.Numeric(precision=14, scale=4), nullable=True))
        batch_op.create_index(batch_op.f('ix_master_items_is_stocked'), ['is_stocked'], unique=False)

    with op.batch_alter_table('incoming_transaction_items', schema=None) as batch_op:
        batch_op.add_column(sa.Column('menu_product_id', sa.Integer(), nullable=True))
        batch_op.create_index(batch_op.f('ix_incoming_transaction_items_menu_product_id'), ['menu_product_id'], unique=False)
        batch_op.create_foreign_key(
            'fk_incoming_tx_items_menu_product_id',
            'menu_products',
            ['menu_product_id'],
            ['id'],
            ondelete='SET NULL',
        )

    op.execute(
        "UPDATE master_items SET is_stocked = FALSE "
        "WHERE LOWER(TRIM(category)) IN ('gaji', 'sewa', 'listrik & air', 'marketing', 'maintenance', 'asset', 'ongkir', 'tukar cash', 'pajak')"
    )
    op.execute(
        "UPDATE incoming_transaction_items "
        "SET menu_product_id = ("
        "  SELECT id FROM menu_products "
        "  WHERE LOWER(TRIM(menu_products.name)) = LOWER(TRIM(incoming_transaction_items.product_name)) "
        "  LIMIT 1"
        ") "
        "WHERE menu_product_id IS NULL AND product_name IS NOT NULL"
    )


def downgrade() -> None:
    with op.batch_alter_table('incoming_transaction_items', schema=None) as batch_op:
        batch_op.drop_constraint('fk_incoming_tx_items_menu_product_id', type_='foreignkey')
        batch_op.drop_index(batch_op.f('ix_incoming_transaction_items_menu_product_id'))
        batch_op.drop_column('menu_product_id')

    with op.batch_alter_table('master_items', schema=None) as batch_op:
        batch_op.drop_index(batch_op.f('ix_master_items_is_stocked'))
        batch_op.drop_column('min_stock')
        batch_op.drop_column('is_stocked')

    op.drop_index(op.f('ix_material_opname_lines_master_item_id'), table_name='material_opname_lines')
    op.drop_index(op.f('ix_material_opname_lines_session_id'), table_name='material_opname_lines')
    op.drop_table('material_opname_lines')

    op.drop_index(op.f('ix_material_opname_sessions_inventory_opname_id'), table_name='material_opname_sessions')
    op.drop_index(op.f('ix_material_opname_sessions_status'), table_name='material_opname_sessions')
    op.drop_index(op.f('ix_material_opname_sessions_opname_date'), table_name='material_opname_sessions')
    op.drop_table('material_opname_sessions')

    op.drop_index('ix_inv_movements_ref', table_name='inventory_movements')
    op.drop_index('ix_inv_movements_item_date', table_name='inventory_movements')
    op.drop_index(op.f('ix_inventory_movements_is_reversed'), table_name='inventory_movements')
    op.drop_index(op.f('ix_inventory_movements_reversal_of_id'), table_name='inventory_movements')
    op.drop_index(op.f('ix_inventory_movements_ref_id'), table_name='inventory_movements')
    op.drop_index(op.f('ix_inventory_movements_ref_type'), table_name='inventory_movements')
    op.drop_index(op.f('ix_inventory_movements_lot_id'), table_name='inventory_movements')
    op.drop_index(op.f('ix_inventory_movements_movement_type'), table_name='inventory_movements')
    op.drop_index(op.f('ix_inventory_movements_movement_date'), table_name='inventory_movements')
    op.drop_index(op.f('ix_inventory_movements_master_item_id'), table_name='inventory_movements')
    op.drop_table('inventory_movements')

    op.drop_index(op.f('ix_inventory_lots_is_active'), table_name='inventory_lots')
    op.drop_index(op.f('ix_inventory_lots_source_ref_id'), table_name='inventory_lots')
    op.drop_index(op.f('ix_inventory_lots_expired_date'), table_name='inventory_lots')
    op.drop_index(op.f('ix_inventory_lots_received_date'), table_name='inventory_lots')
    op.drop_index(op.f('ix_inventory_lots_lot_code'), table_name='inventory_lots')
    op.drop_index(op.f('ix_inventory_lots_master_item_id'), table_name='inventory_lots')
    op.drop_table('inventory_lots')
