"""add transfer proofs, talangan transfer details, bank transfer audit fields, and log entity columns

Revision ID: 7f8e9d0c1b2a
Revises: 6203bc677064
Create Date: 2026-12-03 18:45:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = '7f8e9d0c1b2a'
down_revision: Union[str, None] = '6203bc677064'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        'transfer_proofs',
        sa.Column('id', sa.Integer(), autoincrement=True, nullable=False),
        sa.Column('filename', sa.String(length=255), nullable=False),
        sa.Column('content_type', sa.String(length=100), nullable=False),
        sa.Column('file_size', sa.Integer(), nullable=False),
        sa.Column('data', sa.LargeBinary(), nullable=False),
        sa.Column('uploaded_by', sa.String(length=120), nullable=True),
        sa.Column('created_at', sa.DateTime(), nullable=False),
        sa.PrimaryKeyConstraint('id'),
    )

    with op.batch_alter_table('expenses', schema=None) as batch_op:
        batch_op.add_column(sa.Column('reimbursed_bank_account_id', sa.Integer(), nullable=True))
        batch_op.add_column(sa.Column('reimbursed_by', sa.String(length=120), nullable=True))
        batch_op.add_column(sa.Column('reimbursed_method', sa.String(length=50), nullable=True))
        batch_op.add_column(sa.Column('reimbursed_ref', sa.String(length=120), nullable=True))
        batch_op.add_column(sa.Column('reimbursed_to_account', sa.String(length=160), nullable=True))
        batch_op.add_column(sa.Column('reimbursed_proof_url', sa.Text(), nullable=True))
        batch_op.add_column(sa.Column('reimbursed_proof_name', sa.String(length=255), nullable=True))
        batch_op.add_column(sa.Column('reimbursed_notes', sa.Text(), nullable=True))
        batch_op.add_column(
            sa.Column(
                'reimbursed_admin_fee',
                sa.Numeric(precision=15, scale=2),
                server_default=sa.text('0'),
                nullable=False,
            )
        )
        batch_op.create_index(
            batch_op.f('ix_expenses_reimbursed_bank_account_id'),
            ['reimbursed_bank_account_id'],
            unique=False,
        )
        batch_op.create_foreign_key(
            'fk_expenses_reimbursed_bank_account_id',
            'bank_accounts',
            ['reimbursed_bank_account_id'],
            ['id'],
            ondelete='SET NULL',
        )

    with op.batch_alter_table('expense_payments', schema=None) as batch_op:
        batch_op.add_column(sa.Column('proof_url', sa.Text(), nullable=True))
        batch_op.add_column(sa.Column('proof_name', sa.String(length=255), nullable=True))
        batch_op.add_column(sa.Column('paid_by', sa.String(length=120), nullable=True))

    with op.batch_alter_table('bank_transfers', schema=None) as batch_op:
        batch_op.add_column(sa.Column('transferred_at', sa.DateTime(), nullable=True))
        batch_op.add_column(sa.Column('transferred_by', sa.String(length=120), nullable=True))
        batch_op.add_column(sa.Column('proof_url', sa.Text(), nullable=True))
        batch_op.add_column(sa.Column('proof_name', sa.String(length=255), nullable=True))
        batch_op.add_column(
            sa.Column(
                'actor',
                sa.String(length=100),
                server_default=sa.text("'system'"),
                nullable=False,
            )
        )
        batch_op.add_column(
            sa.Column(
                'updated_at',
                sa.DateTime(),
                server_default=sa.func.now(),
                nullable=False,
            )
        )

    with op.batch_alter_table('expense_logs', schema=None) as batch_op:
        batch_op.add_column(
            sa.Column(
                'entity_type',
                sa.String(length=40),
                server_default=sa.text("'expense'"),
                nullable=False,
            )
        )
        batch_op.add_column(sa.Column('entity_id', sa.Integer(), nullable=True))
        batch_op.create_index(batch_op.f('ix_expense_logs_entity_type'), ['entity_type'], unique=False)
        batch_op.create_index(batch_op.f('ix_expense_logs_entity_id'), ['entity_id'], unique=False)

    # Backfill data lama agar tetap konsisten
    op.execute(
        sa.text(
            "UPDATE expenses "
            "SET reimbursed_bank_account_id = bank_account_id "
            "WHERE reimbursed_at IS NOT NULL "
            "AND reimbursed_bank_account_id IS NULL "
            "AND bank_account_id IS NOT NULL"
        )
    )
    op.execute(
        sa.text(
            "UPDATE expense_logs "
            "SET entity_id = expense_id "
            "WHERE entity_id IS NULL AND expense_id IS NOT NULL"
        )
    )


def downgrade() -> None:
    with op.batch_alter_table('expense_logs', schema=None) as batch_op:
        batch_op.drop_index(batch_op.f('ix_expense_logs_entity_id'))
        batch_op.drop_index(batch_op.f('ix_expense_logs_entity_type'))
        batch_op.drop_column('entity_id')
        batch_op.drop_column('entity_type')

    with op.batch_alter_table('bank_transfers', schema=None) as batch_op:
        batch_op.drop_column('updated_at')
        batch_op.drop_column('actor')
        batch_op.drop_column('proof_name')
        batch_op.drop_column('proof_url')
        batch_op.drop_column('transferred_by')
        batch_op.drop_column('transferred_at')

    with op.batch_alter_table('expense_payments', schema=None) as batch_op:
        batch_op.drop_column('paid_by')
        batch_op.drop_column('proof_name')
        batch_op.drop_column('proof_url')

    with op.batch_alter_table('expenses', schema=None) as batch_op:
        batch_op.drop_constraint('fk_expenses_reimbursed_bank_account_id', type_='foreignkey')
        batch_op.drop_index(batch_op.f('ix_expenses_reimbursed_bank_account_id'))
        batch_op.drop_column('reimbursed_admin_fee')
        batch_op.drop_column('reimbursed_notes')
        batch_op.drop_column('reimbursed_proof_name')
        batch_op.drop_column('reimbursed_proof_url')
        batch_op.drop_column('reimbursed_to_account')
        batch_op.drop_column('reimbursed_ref')
        batch_op.drop_column('reimbursed_method')
        batch_op.drop_column('reimbursed_by')
        batch_op.drop_column('reimbursed_bank_account_id')

    op.drop_table('transfer_proofs')
