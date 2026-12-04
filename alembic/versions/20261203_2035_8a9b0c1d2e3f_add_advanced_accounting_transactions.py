"""add advanced accounting transaction tables and incoming payment ar columns

Revision ID: 8a9b0c1d2e3f
Revises: 7f8e9d0c1b2a
Create Date: 2026-12-03 20:35:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = '8a9b0c1d2e3f'
down_revision: Union[str, None] = '7f8e9d0c1b2a'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        'accounting_entries',
        sa.Column('id', sa.Integer(), autoincrement=True, nullable=False),
        sa.Column('entry_type', sa.String(length=40), nullable=False),
        sa.Column('direction', sa.String(length=10), server_default=sa.text("'in'"), nullable=False),
        sa.Column('entry_date', sa.Date(), nullable=False),
        sa.Column('transacted_at', sa.DateTime(), nullable=True),
        sa.Column('bank_account_id', sa.Integer(), nullable=True),
        sa.Column('expense_id', sa.Integer(), nullable=True),
        sa.Column('amount', sa.Numeric(precision=15, scale=2), nullable=False),
        sa.Column('account_code', sa.String(length=20), nullable=True),
        sa.Column('counterparty', sa.String(length=160), nullable=True),
        sa.Column('reference_no', sa.String(length=120), nullable=True),
        sa.Column('proof_url', sa.Text(), nullable=True),
        sa.Column('proof_name', sa.String(length=255), nullable=True),
        sa.Column('performed_by', sa.String(length=120), nullable=True),
        sa.Column('notes', sa.Text(), nullable=True),
        sa.Column('actor', sa.String(length=100), server_default=sa.text("'system'"), nullable=False),
        sa.Column('created_at', sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.Column('updated_at', sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.ForeignKeyConstraint(['bank_account_id'], ['bank_accounts.id'], ondelete='SET NULL'),
        sa.ForeignKeyConstraint(['expense_id'], ['expenses.id'], ondelete='SET NULL'),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index('ix_accounting_entries_entry_type', 'accounting_entries', ['entry_type'], unique=False)
    op.create_index('ix_accounting_entries_entry_date', 'accounting_entries', ['entry_date'], unique=False)
    op.create_index('ix_accounting_entries_bank_account_id', 'accounting_entries', ['bank_account_id'], unique=False)
    op.create_index('ix_accounting_entries_expense_id', 'accounting_entries', ['expense_id'], unique=False)
    op.create_index('ix_accounting_entries_type_date', 'accounting_entries', ['entry_type', 'entry_date'], unique=False)

    op.create_table(
        'loan_facilities',
        sa.Column('id', sa.Integer(), autoincrement=True, nullable=False),
        sa.Column('loan_name', sa.String(length=160), nullable=False),
        sa.Column('lender_name', sa.String(length=160), nullable=False),
        sa.Column('loan_type', sa.String(length=40), server_default=sa.text("'bank_loan'"), nullable=False),
        sa.Column('disbursement_date', sa.Date(), nullable=False),
        sa.Column('disbursed_at', sa.DateTime(), nullable=True),
        sa.Column('principal_amount', sa.Numeric(precision=15, scale=2), nullable=False),
        sa.Column('paid_principal', sa.Numeric(precision=15, scale=2), server_default=sa.text('0'), nullable=False),
        sa.Column('interest_rate_pct', sa.Numeric(precision=6, scale=2), server_default=sa.text('0'), nullable=False),
        sa.Column('tenor_months', sa.Integer(), server_default=sa.text('12'), nullable=False),
        sa.Column('bank_account_id', sa.Integer(), nullable=True),
        sa.Column('status', sa.String(length=30), server_default=sa.text("'active'"), nullable=False),
        sa.Column('reference_no', sa.String(length=120), nullable=True),
        sa.Column('proof_url', sa.Text(), nullable=True),
        sa.Column('proof_name', sa.String(length=255), nullable=True),
        sa.Column('disbursed_by', sa.String(length=120), nullable=True),
        sa.Column('notes', sa.Text(), nullable=True),
        sa.Column('actor', sa.String(length=100), server_default=sa.text("'system'"), nullable=False),
        sa.Column('created_at', sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.Column('updated_at', sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.ForeignKeyConstraint(['bank_account_id'], ['bank_accounts.id'], ondelete='SET NULL'),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index('ix_loan_facilities_disbursement_date', 'loan_facilities', ['disbursement_date'], unique=False)
    op.create_index('ix_loan_facilities_bank_account_id', 'loan_facilities', ['bank_account_id'], unique=False)
    op.create_index('ix_loan_facilities_status', 'loan_facilities', ['status'], unique=False)

    op.create_table(
        'loan_installments',
        sa.Column('id', sa.Integer(), autoincrement=True, nullable=False),
        sa.Column('loan_id', sa.Integer(), nullable=False),
        sa.Column('installment_no', sa.Integer(), server_default=sa.text('1'), nullable=False),
        sa.Column('payment_date', sa.Date(), nullable=False),
        sa.Column('paid_at', sa.DateTime(), nullable=True),
        sa.Column('principal_amount', sa.Numeric(precision=15, scale=2), nullable=False),
        sa.Column('interest_amount', sa.Numeric(precision=15, scale=2), server_default=sa.text('0'), nullable=False),
        sa.Column('admin_fee', sa.Numeric(precision=15, scale=2), server_default=sa.text('0'), nullable=False),
        sa.Column('bank_account_id', sa.Integer(), nullable=True),
        sa.Column('reference_no', sa.String(length=120), nullable=True),
        sa.Column('proof_url', sa.Text(), nullable=True),
        sa.Column('proof_name', sa.String(length=255), nullable=True),
        sa.Column('paid_by', sa.String(length=120), nullable=True),
        sa.Column('notes', sa.Text(), nullable=True),
        sa.Column('actor', sa.String(length=100), server_default=sa.text("'system'"), nullable=False),
        sa.Column('created_at', sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.ForeignKeyConstraint(['loan_id'], ['loan_facilities.id'], ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['bank_account_id'], ['bank_accounts.id'], ondelete='SET NULL'),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index('ix_loan_installments_loan_id', 'loan_installments', ['loan_id'], unique=False)
    op.create_index('ix_loan_installments_payment_date', 'loan_installments', ['payment_date'], unique=False)
    op.create_index('ix_loan_installments_bank_account_id', 'loan_installments', ['bank_account_id'], unique=False)

    op.create_table(
        'employee_loans',
        sa.Column('id', sa.Integer(), autoincrement=True, nullable=False),
        sa.Column('employee_name', sa.String(length=120), nullable=False),
        sa.Column('loan_date', sa.Date(), nullable=False),
        sa.Column('disbursed_at', sa.DateTime(), nullable=True),
        sa.Column('due_date', sa.Date(), nullable=True),
        sa.Column('amount', sa.Numeric(precision=15, scale=2), nullable=False),
        sa.Column('paid_amount', sa.Numeric(precision=15, scale=2), server_default=sa.text('0'), nullable=False),
        sa.Column('bank_account_id', sa.Integer(), nullable=True),
        sa.Column('status', sa.String(length=30), server_default=sa.text("'active'"), nullable=False),
        sa.Column('disbursed_by', sa.String(length=120), nullable=True),
        sa.Column('reference_no', sa.String(length=120), nullable=True),
        sa.Column('proof_url', sa.Text(), nullable=True),
        sa.Column('proof_name', sa.String(length=255), nullable=True),
        sa.Column('notes', sa.Text(), nullable=True),
        sa.Column('actor', sa.String(length=100), server_default=sa.text("'system'"), nullable=False),
        sa.Column('created_at', sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.Column('updated_at', sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.ForeignKeyConstraint(['bank_account_id'], ['bank_accounts.id'], ondelete='SET NULL'),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index('ix_employee_loans_employee_name', 'employee_loans', ['employee_name'], unique=False)
    op.create_index('ix_employee_loans_loan_date', 'employee_loans', ['loan_date'], unique=False)
    op.create_index('ix_employee_loans_bank_account_id', 'employee_loans', ['bank_account_id'], unique=False)
    op.create_index('ix_employee_loans_status', 'employee_loans', ['status'], unique=False)

    op.create_table(
        'employee_loan_payments',
        sa.Column('id', sa.Integer(), autoincrement=True, nullable=False),
        sa.Column('employee_loan_id', sa.Integer(), nullable=False),
        sa.Column('payment_date', sa.Date(), nullable=False),
        sa.Column('paid_at', sa.DateTime(), nullable=True),
        sa.Column('amount', sa.Numeric(precision=15, scale=2), nullable=False),
        sa.Column('payment_method', sa.String(length=40), server_default=sa.text("'cash_transfer'"), nullable=False),
        sa.Column('bank_account_id', sa.Integer(), nullable=True),
        sa.Column('expense_id', sa.Integer(), nullable=True),
        sa.Column('reference_no', sa.String(length=120), nullable=True),
        sa.Column('proof_url', sa.Text(), nullable=True),
        sa.Column('proof_name', sa.String(length=255), nullable=True),
        sa.Column('received_by', sa.String(length=120), nullable=True),
        sa.Column('notes', sa.Text(), nullable=True),
        sa.Column('actor', sa.String(length=100), server_default=sa.text("'system'"), nullable=False),
        sa.Column('created_at', sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.ForeignKeyConstraint(['employee_loan_id'], ['employee_loans.id'], ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['bank_account_id'], ['bank_accounts.id'], ondelete='SET NULL'),
        sa.ForeignKeyConstraint(['expense_id'], ['expenses.id'], ondelete='SET NULL'),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index('ix_employee_loan_payments_employee_loan_id', 'employee_loan_payments', ['employee_loan_id'], unique=False)
    op.create_index('ix_employee_loan_payments_payment_date', 'employee_loan_payments', ['payment_date'], unique=False)
    op.create_index('ix_employee_loan_payments_bank_account_id', 'employee_loan_payments', ['bank_account_id'], unique=False)
    op.create_index('ix_employee_loan_payments_expense_id', 'employee_loan_payments', ['expense_id'], unique=False)

    with op.batch_alter_table('incoming_transactions', schema=None) as batch_op:
        batch_op.add_column(
            sa.Column('paid_amount', sa.Float(), server_default=sa.text('0'), nullable=False)
        )
        batch_op.add_column(sa.Column('due_date', sa.Date(), nullable=True))
        batch_op.add_column(sa.Column('customer_phone', sa.String(length=50), nullable=True))
        batch_op.add_column(sa.Column('delivery_date', sa.Date(), nullable=True))

    op.execute(
        sa.text(
            "UPDATE incoming_transactions "
            "SET paid_amount = COALESCE(net_received, 0) "
            "WHERE status = 'paid' AND paid_amount = 0"
        )
    )

    op.create_table(
        'incoming_payments',
        sa.Column('id', sa.Integer(), autoincrement=True, nullable=False),
        sa.Column('incoming_transaction_id', sa.Integer(), nullable=False),
        sa.Column('payment_type', sa.String(length=30), server_default=sa.text("'dp'"), nullable=False),
        sa.Column('amount', sa.Numeric(precision=15, scale=2), nullable=False),
        sa.Column('payment_date', sa.Date(), nullable=False),
        sa.Column('paid_at', sa.DateTime(), nullable=True),
        sa.Column('pay_method', sa.String(length=60), server_default=sa.text("'Transfer'"), nullable=False),
        sa.Column('bank_account_id', sa.Integer(), nullable=True),
        sa.Column('reference_no', sa.String(length=120), nullable=True),
        sa.Column('proof_url', sa.Text(), nullable=True),
        sa.Column('proof_name', sa.String(length=255), nullable=True),
        sa.Column('received_by', sa.String(length=120), nullable=True),
        sa.Column('notes', sa.Text(), nullable=True),
        sa.Column('actor', sa.String(length=100), server_default=sa.text("'system'"), nullable=False),
        sa.Column('created_at', sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.ForeignKeyConstraint(['incoming_transaction_id'], ['incoming_transactions.id'], ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['bank_account_id'], ['bank_accounts.id'], ondelete='SET NULL'),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index('ix_incoming_payments_incoming_transaction_id', 'incoming_payments', ['incoming_transaction_id'], unique=False)
    op.create_index('ix_incoming_payments_payment_date', 'incoming_payments', ['payment_date'], unique=False)
    op.create_index('ix_incoming_payments_bank_account_id', 'incoming_payments', ['bank_account_id'], unique=False)

    op.create_table(
        'prepaid_expenses',
        sa.Column('id', sa.Integer(), autoincrement=True, nullable=False),
        sa.Column('name', sa.String(length=200), nullable=False),
        sa.Column('category', sa.String(length=100), server_default=sa.text("'Sewa'"), nullable=False),
        sa.Column('vendor_name', sa.String(length=160), nullable=True),
        sa.Column('payment_date', sa.Date(), nullable=False),
        sa.Column('start_month', sa.Date(), nullable=False),
        sa.Column('duration_months', sa.Integer(), nullable=False),
        sa.Column('total_amount', sa.Numeric(precision=15, scale=2), nullable=False),
        sa.Column('bank_account_id', sa.Integer(), nullable=True),
        sa.Column('status', sa.String(length=30), server_default=sa.text("'active'"), nullable=False),
        sa.Column('reference_no', sa.String(length=120), nullable=True),
        sa.Column('proof_url', sa.Text(), nullable=True),
        sa.Column('proof_name', sa.String(length=255), nullable=True),
        sa.Column('paid_by', sa.String(length=120), nullable=True),
        sa.Column('notes', sa.Text(), nullable=True),
        sa.Column('actor', sa.String(length=100), server_default=sa.text("'system'"), nullable=False),
        sa.Column('created_at', sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.Column('updated_at', sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.ForeignKeyConstraint(['bank_account_id'], ['bank_accounts.id'], ondelete='SET NULL'),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index('ix_prepaid_expenses_payment_date', 'prepaid_expenses', ['payment_date'], unique=False)
    op.create_index('ix_prepaid_expenses_start_month', 'prepaid_expenses', ['start_month'], unique=False)
    op.create_index('ix_prepaid_expenses_bank_account_id', 'prepaid_expenses', ['bank_account_id'], unique=False)
    op.create_index('ix_prepaid_expenses_status', 'prepaid_expenses', ['status'], unique=False)

    op.create_table(
        'prepaid_amortizations',
        sa.Column('id', sa.Integer(), autoincrement=True, nullable=False),
        sa.Column('prepaid_id', sa.Integer(), nullable=False),
        sa.Column('period_year', sa.Integer(), nullable=False),
        sa.Column('period_month', sa.Integer(), nullable=False),
        sa.Column('amortization_date', sa.Date(), nullable=False),
        sa.Column('amount', sa.Numeric(precision=15, scale=2), nullable=False),
        sa.Column('notes', sa.Text(), nullable=True),
        sa.Column('actor', sa.String(length=100), server_default=sa.text("'system'"), nullable=False),
        sa.Column('created_at', sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.ForeignKeyConstraint(['prepaid_id'], ['prepaid_expenses.id'], ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('prepaid_id', 'period_year', 'period_month', name='uq_prepaid_amortization_period'),
    )
    op.create_index('ix_prepaid_amortizations_prepaid_id', 'prepaid_amortizations', ['prepaid_id'], unique=False)
    op.create_index('ix_prepaid_amortizations_amortization_date', 'prepaid_amortizations', ['amortization_date'], unique=False)

    op.create_table(
        'inventory_opnames',
        sa.Column('id', sa.Integer(), autoincrement=True, nullable=False),
        sa.Column('opname_date', sa.Date(), nullable=False),
        sa.Column('adjustment_type', sa.String(length=30), server_default=sa.text("'stock_opname'"), nullable=False),
        sa.Column('item_name', sa.String(length=200), server_default=sa.text("'Stok Bahan Baku'"), nullable=False),
        sa.Column('master_item_id', sa.Integer(), nullable=True),
        sa.Column('qty', sa.Numeric(precision=14, scale=4), nullable=True),
        sa.Column('unit', sa.String(length=50), nullable=True),
        sa.Column('amount', sa.Numeric(precision=15, scale=2), nullable=False),
        sa.Column('performed_by', sa.String(length=120), nullable=True),
        sa.Column('proof_url', sa.Text(), nullable=True),
        sa.Column('proof_name', sa.String(length=255), nullable=True),
        sa.Column('notes', sa.Text(), nullable=True),
        sa.Column('actor', sa.String(length=100), server_default=sa.text("'system'"), nullable=False),
        sa.Column('created_at', sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.Column('updated_at', sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.ForeignKeyConstraint(['master_item_id'], ['master_items.id'], ondelete='SET NULL'),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index('ix_inventory_opnames_opname_date', 'inventory_opnames', ['opname_date'], unique=False)
    op.create_index('ix_inventory_opnames_adjustment_type', 'inventory_opnames', ['adjustment_type'], unique=False)
    op.create_index('ix_inventory_opnames_master_item_id', 'inventory_opnames', ['master_item_id'], unique=False)
    op.create_index('ix_inventory_opnames_type_date', 'inventory_opnames', ['adjustment_type', 'opname_date'], unique=False)

    op.create_table(
        'journal_adjustments',
        sa.Column('id', sa.Integer(), autoincrement=True, nullable=False),
        sa.Column('journal_date', sa.Date(), nullable=False),
        sa.Column('journal_no', sa.String(length=60), nullable=False),
        sa.Column('description', sa.String(length=255), nullable=False),
        sa.Column('status', sa.String(length=30), server_default=sa.text("'posted'"), nullable=False),
        sa.Column('created_by', sa.String(length=120), nullable=True),
        sa.Column('notes', sa.Text(), nullable=True),
        sa.Column('actor', sa.String(length=100), server_default=sa.text("'system'"), nullable=False),
        sa.Column('created_at', sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.Column('updated_at', sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('journal_no'),
    )
    op.create_index('ix_journal_adjustments_journal_date', 'journal_adjustments', ['journal_date'], unique=False)
    op.create_index('ix_journal_adjustments_journal_no', 'journal_adjustments', ['journal_no'], unique=True)
    op.create_index('ix_journal_adjustments_status', 'journal_adjustments', ['status'], unique=False)

    op.create_table(
        'journal_adjustment_lines',
        sa.Column('id', sa.Integer(), autoincrement=True, nullable=False),
        sa.Column('journal_id', sa.Integer(), nullable=False),
        sa.Column('account_code', sa.String(length=20), nullable=False),
        sa.Column('account_name', sa.String(length=120), nullable=False),
        sa.Column('account_group', sa.String(length=40), nullable=False),
        sa.Column('bank_account_id', sa.Integer(), nullable=True),
        sa.Column('debit', sa.Numeric(precision=15, scale=2), server_default=sa.text('0'), nullable=False),
        sa.Column('credit', sa.Numeric(precision=15, scale=2), server_default=sa.text('0'), nullable=False),
        sa.Column('memo', sa.String(length=255), nullable=True),
        sa.ForeignKeyConstraint(['journal_id'], ['journal_adjustments.id'], ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['bank_account_id'], ['bank_accounts.id'], ondelete='SET NULL'),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index('ix_journal_adjustment_lines_journal_id', 'journal_adjustment_lines', ['journal_id'], unique=False)
    op.create_index('ix_journal_adjustment_lines_bank_account_id', 'journal_adjustment_lines', ['bank_account_id'], unique=False)

    op.create_table(
        'accounting_period_locks',
        sa.Column('id', sa.Integer(), autoincrement=True, nullable=False),
        sa.Column('period_year', sa.Integer(), nullable=False),
        sa.Column('period_month', sa.Integer(), nullable=False),
        sa.Column('is_locked', sa.Boolean(), server_default=sa.text('true'), nullable=False),
        sa.Column('locked_at', sa.DateTime(), nullable=True),
        sa.Column('locked_by', sa.String(length=120), nullable=True),
        sa.Column('unlocked_at', sa.DateTime(), nullable=True),
        sa.Column('unlocked_by', sa.String(length=120), nullable=True),
        sa.Column('notes', sa.Text(), nullable=True),
        sa.Column('updated_at', sa.DateTime(), server_default=sa.func.now(), nullable=False),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('period_year', 'period_month', name='uq_accounting_period_lock_ym'),
    )
    op.create_index('ix_accounting_period_locks_period_year', 'accounting_period_locks', ['period_year'], unique=False)
    op.create_index('ix_accounting_period_locks_period_month', 'accounting_period_locks', ['period_month'], unique=False)


def downgrade() -> None:
    op.drop_index('ix_accounting_period_locks_period_month', table_name='accounting_period_locks')
    op.drop_index('ix_accounting_period_locks_period_year', table_name='accounting_period_locks')
    op.drop_table('accounting_period_locks')

    op.drop_index('ix_journal_adjustment_lines_bank_account_id', table_name='journal_adjustment_lines')
    op.drop_index('ix_journal_adjustment_lines_journal_id', table_name='journal_adjustment_lines')
    op.drop_table('journal_adjustment_lines')

    op.drop_index('ix_journal_adjustments_status', table_name='journal_adjustments')
    op.drop_index('ix_journal_adjustments_journal_no', table_name='journal_adjustments')
    op.drop_index('ix_journal_adjustments_journal_date', table_name='journal_adjustments')
    op.drop_table('journal_adjustments')

    op.drop_index('ix_inventory_opnames_type_date', table_name='inventory_opnames')
    op.drop_index('ix_inventory_opnames_master_item_id', table_name='inventory_opnames')
    op.drop_index('ix_inventory_opnames_adjustment_type', table_name='inventory_opnames')
    op.drop_index('ix_inventory_opnames_opname_date', table_name='inventory_opnames')
    op.drop_table('inventory_opnames')

    op.drop_index('ix_prepaid_amortizations_amortization_date', table_name='prepaid_amortizations')
    op.drop_index('ix_prepaid_amortizations_prepaid_id', table_name='prepaid_amortizations')
    op.drop_table('prepaid_amortizations')

    op.drop_index('ix_prepaid_expenses_status', table_name='prepaid_expenses')
    op.drop_index('ix_prepaid_expenses_bank_account_id', table_name='prepaid_expenses')
    op.drop_index('ix_prepaid_expenses_start_month', table_name='prepaid_expenses')
    op.drop_index('ix_prepaid_expenses_payment_date', table_name='prepaid_expenses')
    op.drop_table('prepaid_expenses')

    op.drop_index('ix_incoming_payments_bank_account_id', table_name='incoming_payments')
    op.drop_index('ix_incoming_payments_payment_date', table_name='incoming_payments')
    op.drop_index('ix_incoming_payments_incoming_transaction_id', table_name='incoming_payments')
    op.drop_table('incoming_payments')

    with op.batch_alter_table('incoming_transactions', schema=None) as batch_op:
        batch_op.drop_column('delivery_date')
        batch_op.drop_column('customer_phone')
        batch_op.drop_column('due_date')
        batch_op.drop_column('paid_amount')

    op.drop_index('ix_employee_loan_payments_expense_id', table_name='employee_loan_payments')
    op.drop_index('ix_employee_loan_payments_bank_account_id', table_name='employee_loan_payments')
    op.drop_index('ix_employee_loan_payments_payment_date', table_name='employee_loan_payments')
    op.drop_index('ix_employee_loan_payments_employee_loan_id', table_name='employee_loan_payments')
    op.drop_table('employee_loan_payments')

    op.drop_index('ix_employee_loans_status', table_name='employee_loans')
    op.drop_index('ix_employee_loans_bank_account_id', table_name='employee_loans')
    op.drop_index('ix_employee_loans_loan_date', table_name='employee_loans')
    op.drop_index('ix_employee_loans_employee_name', table_name='employee_loans')
    op.drop_table('employee_loans')

    op.drop_index('ix_loan_installments_bank_account_id', table_name='loan_installments')
    op.drop_index('ix_loan_installments_payment_date', table_name='loan_installments')
    op.drop_index('ix_loan_installments_loan_id', table_name='loan_installments')
    op.drop_table('loan_installments')

    op.drop_index('ix_loan_facilities_status', table_name='loan_facilities')
    op.drop_index('ix_loan_facilities_bank_account_id', table_name='loan_facilities')
    op.drop_index('ix_loan_facilities_disbursement_date', table_name='loan_facilities')
    op.drop_table('loan_facilities')

    op.drop_index('ix_accounting_entries_type_date', table_name='accounting_entries')
    op.drop_index('ix_accounting_entries_expense_id', table_name='accounting_entries')
    op.drop_index('ix_accounting_entries_bank_account_id', table_name='accounting_entries')
    op.drop_index('ix_accounting_entries_entry_date', table_name='accounting_entries')
    op.drop_index('ix_accounting_entries_entry_type', table_name='accounting_entries')
    op.drop_table('accounting_entries')
