"""
app/services/accounting_extras_helper.py — Kalkulasi Terpusat Transaksi Akuntansi Lanjutan
Menghitung dampak akrual & posisi Neraca/Laba Rugi/Retained Earnings/Arus Kas Pendanaan secara konsisten
sehingga persamaan Aset == Kewajiban + Ekuitas selalu seimbang lintas periode.
"""
from __future__ import annotations

import json
from datetime import date, timedelta
from typing import Any

from sqlalchemy import and_, exists, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.accounting_entry import AccountingEntry
from app.models.employee_loan import EmployeeLoan, EmployeeLoanPayment
from app.models.incoming_payment import IncomingPayment
from app.models.incoming_transaction import IncomingTransaction
from app.models.inventory import InventoryMovement
from app.models.inventory_opname import InventoryOpname
from app.models.journal_adjustment import JournalAdjustment, JournalAdjustmentLine
from app.models.loan import LoanFacility, LoanInstallment
from app.models.prepaid_expense import PrepaidAmortization, PrepaidExpense
from app.models.system_setting import SystemSetting


async def get_manual_inventory_position_as_of(db: AsyncSession, cutoff_date: date) -> float:
    """
    Nilai persediaan bahan baku manual (< cutoff_date):
    Mengambil nilai fisik `stock_opname` terakhir sebelum cutoff_date,
    dikurangi `waste_spoilage` yang terjadi setelah tanggal opname tsb hingga < cutoff_date.
    """
    last_op_res = await db.execute(
        select(InventoryOpname)
        .where(
            and_(
                InventoryOpname.adjustment_type == "stock_opname",
                InventoryOpname.opname_date < cutoff_date,
            )
        )
        .order_by(InventoryOpname.opname_date.desc(), InventoryOpname.id.desc())
        .limit(1)
    )
    last_op = last_op_res.scalar_one_or_none()
    if not last_op:
        return 0.0

    base_val = float(last_op.amount or 0.0)
    waste_after_res = await db.execute(
        select(func.coalesce(func.sum(InventoryOpname.amount), 0.0)).where(
            and_(
                InventoryOpname.adjustment_type == "waste_spoilage",
                InventoryOpname.opname_date > last_op.opname_date,
                InventoryOpname.opname_date < cutoff_date,
            )
        )
    )
    waste_after = float(waste_after_res.scalar() or 0.0)
    return max(0.0, round(base_val - waste_after, 2))


async def get_ledger_inventory_position_as_of(db: AsyncSession, cutoff_date: date) -> float:
    """Nilai persediaan bahan baku berbasis ledger mutasi inventory (< cutoff_date)."""
    res = await db.execute(
        select(func.coalesce(func.sum(InventoryMovement.value_delta), 0.0)).where(
            InventoryMovement.movement_date < cutoff_date
        )
    )
    val = float(res.scalar() or 0.0)
    return max(0.0, round(val, 2))


async def get_inventory_accounting_config(db: AsyncSession) -> dict[str, Any]:
    """Ambil konfigurasi mode persediaan akuntansi ('parallel' atau 'ledger') beserta snapshot periode terkunci."""
    mode_row = await db.get(SystemSetting, "inventory_accounting_mode")
    cut_row = await db.get(SystemSetting, "inventory_accounting_cutover_date")
    snap_row = await db.get(SystemSetting, "inventory_locked_period_snapshots")

    mode_val = (mode_row.value or "parallel").strip().lower() if mode_row else "parallel"
    if mode_val not in ("parallel", "ledger"):
        mode_val = "parallel"

    cutover_str = (cut_row.value or "").strip() if cut_row else ""
    snapshots: dict[str, float] = {}
    if snap_row and snap_row.value:
        try:
            parsed = json.loads(snap_row.value)
            if isinstance(parsed, dict):
                snapshots = {str(k): float(v) for k, v in parsed.items()}
        except Exception:
            snapshots = {}

    return {
        "mode": mode_val,
        "cutover_date": cutover_str or None,
        "locked_snapshots": snapshots,
    }


async def get_inventory_position_as_of(db: AsyncSession, cutoff_date: date) -> float:
    """
    Nilai persediaan bahan baku (< cutoff_date) sesuai mode akuntansi aktif:
    - parallel (default): tetap memakai nilai Stock Opname manual.
    - ledger: membaca saldo ledger, sambil membekukan periode terkunci & periode sebelum cutover.
    """
    manual_val = await get_manual_inventory_position_as_of(db, cutoff_date)
    cfg = await get_inventory_accounting_config(db)
    if cfg["mode"] != "ledger":
        return manual_val

    period_end_day = cutoff_date - timedelta(days=1)
    period_key = f"{period_end_day.year:04d}-{period_end_day.month:02d}"
    if period_key in cfg["locked_snapshots"]:
        return round(float(cfg["locked_snapshots"][period_key]), 2)

    if cfg["cutover_date"]:
        try:
            cut_d = date.fromisoformat(cfg["cutover_date"][:10])
            if period_end_day < cut_d:
                return manual_val
        except Exception:
            pass

    return await get_ledger_inventory_position_as_of(db, cutoff_date)


async def _get_incoming_ar_dp_state(db: AsyncSession, cutoff_date: date) -> dict[str, float]:
    """
    Hitung posisi Piutang Usaha (1-1210), Uang Muka Pelanggan (2-1300),
    dan Pendapatan Bersih Kumulatif (< cutoff_date) berbasis tanggal pengakuan pendapatan
    `rev_date = COALESCE(delivery_date, transaction_date)`.
    """
    tx_res = await db.execute(
        select(IncomingTransaction).where(
            IncomingTransaction.status.in_(["paid", "dp", "receivable"])
        )
    )
    all_tx = list(tx_res.scalars().all())
    if not all_tx:
        return {
            "accounts_receivable": 0.0,
            "customer_dp_liability": 0.0,
            "cum_recognized_revenue": 0.0,
        }

    ip_res = await db.execute(select(IncomingPayment))
    all_ip = list(ip_res.scalars().all())
    tx_has_pos_ever: set[int] = set()
    tx_pos_before: dict[int, float] = {}
    tx_refund_before: dict[int, float] = {}
    for p in all_ip:
        if p.payment_type != "refund":
            tx_has_pos_ever.add(p.incoming_transaction_id)
            if p.payment_date < cutoff_date:
                tx_pos_before[p.incoming_transaction_id] = (
                    tx_pos_before.get(p.incoming_transaction_id, 0.0) + float(p.amount or 0.0)
                )
        else:
            if p.payment_date < cutoff_date:
                tx_refund_before[p.incoming_transaction_id] = (
                    tx_refund_before.get(p.incoming_transaction_id, 0.0) + float(p.amount or 0.0)
                )

    accounts_receivable = 0.0
    customer_dp_liability = 0.0
    cum_recognized_revenue = 0.0

    for tx in all_tx:
        has_pos = tx.id in tx_has_pos_ever
        pos_before = tx_pos_before.get(tx.id, 0.0)
        ref_before = tx_refund_before.get(tx.id, 0.0)
        net_rec = float(tx.net_received or 0.0)

        if has_pos:
            cash_before = pos_before - ref_before
        elif tx.status == "paid" and tx.transaction_date < cutoff_date:
            cash_before = net_rec - ref_before
        else:
            cash_before = 0.0

        rev_date = tx.delivery_date or tx.transaction_date
        if rev_date < cutoff_date:
            effective_net = net_rec if has_pos else max(0.0, net_rec - ref_before)
            cum_recognized_revenue += effective_net
            rem_ar = max(0.0, round(effective_net - cash_before, 2))
            accounts_receivable += rem_ar
        elif cash_before > 0:
            customer_dp_liability += cash_before

    return {
        "accounts_receivable": round(accounts_receivable, 2),
        "customer_dp_liability": round(customer_dp_liability, 2),
        "cum_recognized_revenue": round(cum_recognized_revenue, 2),
    }


async def compute_cumulative_state_as_of(
    db: AsyncSession,
    cutoff_date: date,
) -> dict[str, float]:
    """Hitung state kumulatif seluruh pos akuntansi lanjutan strictly before (<) cutoff_date."""
    inv_val = await get_inventory_position_as_of(db, cutoff_date)
    ar_dp = await _get_incoming_ar_dp_state(db, cutoff_date)

    # Prepaid asset & amortization
    pe_sum = float((await db.execute(
        select(func.coalesce(func.sum(PrepaidExpense.total_amount), 0.0)).where(
            and_(PrepaidExpense.status != "cancelled", PrepaidExpense.payment_date < cutoff_date)
        )
    )).scalar() or 0.0)
    pa_sum = float((await db.execute(
        select(func.coalesce(func.sum(PrepaidAmortization.amount), 0.0)).where(
            PrepaidAmortization.amortization_date < cutoff_date
        )
    )).scalar() or 0.0)
    prepaid_asset = max(0.0, round(pe_sum - pa_sum, 2))

    # Kasbon karyawan
    el_sum = float((await db.execute(
        select(func.coalesce(func.sum(EmployeeLoan.amount), 0.0)).where(
            EmployeeLoan.loan_date < cutoff_date
        )
    )).scalar() or 0.0)
    elp_sum = float((await db.execute(
        select(func.coalesce(func.sum(EmployeeLoanPayment.amount), 0.0)).where(
            EmployeeLoanPayment.payment_date < cutoff_date
        )
    )).scalar() or 0.0)
    employee_loan_receivable = max(0.0, round(el_sum - elp_sum, 2))

    # Potong gaji kasbon tanpa tautan Expense (langsung menjadi beban gaji periodik)
    elp_unlinked_payroll = float((await db.execute(
        select(func.coalesce(func.sum(EmployeeLoanPayment.amount), 0.0)).where(
            and_(
                EmployeeLoanPayment.payment_date < cutoff_date,
                EmployeeLoanPayment.payment_method == "payroll_deduction",
                EmployeeLoanPayment.expense_id.is_(None),
            )
        )
    )).scalar() or 0.0)

    # Pinjaman usaha & bunga/admin
    lf_sum = float((await db.execute(
        select(func.coalesce(func.sum(LoanFacility.principal_amount), 0.0)).where(
            and_(LoanFacility.status != "cancelled", LoanFacility.disbursement_date < cutoff_date)
        )
    )).scalar() or 0.0)
    li_principal = float((await db.execute(
        select(func.coalesce(func.sum(LoanInstallment.principal_amount), 0.0)).where(
            LoanInstallment.payment_date < cutoff_date
        )
    )).scalar() or 0.0)
    li_interest_fee = float((await db.execute(
        select(func.coalesce(func.sum(LoanInstallment.interest_amount + LoanInstallment.admin_fee), 0.0)).where(
            LoanInstallment.payment_date < cutoff_date
        )
    )).scalar() or 0.0)
    loan_liability = max(0.0, round(lf_sum - li_principal, 2))

    # AccountingEntry kumulatif per jenis
    ae_res = await db.execute(
        select(
            AccountingEntry.entry_type,
            AccountingEntry.direction,
            func.coalesce(func.sum(AccountingEntry.amount), 0.0),
        )
        .where(AccountingEntry.entry_date < cutoff_date)
        .group_by(AccountingEntry.entry_type, AccountingEntry.direction)
    )
    ae_totals: dict[tuple[str, str], float] = {
        (r[0], r[1]): float(r[2] or 0.0) for r in ae_res.fetchall()
    }

    modal_disetor = round(ae_totals.get(("modal_setor", "in"), 0.0), 2)
    prive_drawn = round(ae_totals.get(("prive", "out"), 0.0), 2)
    deposit_paid = ae_totals.get(("security_deposit", "out"), 0.0)
    deposit_ref = ae_totals.get(("deposit_refund", "in"), 0.0)
    security_deposit_asset = round(deposit_paid - deposit_ref, 2)

    tax_accrued = ae_totals.get(("tax_accrual", "none"), 0.0)
    tax_paid = ae_totals.get(("tax_payment", "out"), 0.0)
    tax_liability = max(0.0, round(tax_accrued - tax_paid, 2))
    cum_tax_expense = round(max(tax_accrued, tax_paid), 2)

    purchase_return_cash = ae_totals.get(("purchase_return", "in"), 0.0)
    other_income = (
        ae_totals.get(("pendapatan_lain", "in"), 0.0)
        + ae_totals.get(("cash_over_short", "in"), 0.0)
    )
    other_expense = (
        ae_totals.get(("beban_lain", "out"), 0.0)
        + ae_totals.get(("cash_over_short", "out"), 0.0)
    )

    # Journal Adjustment kumulatif (< cutoff_date)
    jl_res = await db.execute(
        select(JournalAdjustmentLine)
        .join(JournalAdjustment, JournalAdjustmentLine.journal_id == JournalAdjustment.id)
        .where(
            and_(
                JournalAdjustment.status == "posted",
                JournalAdjustment.journal_date < cutoff_date,
            )
        )
    )
    j_asset_non_bank = 0.0
    j_liability = 0.0
    j_equity = 0.0
    j_rev = 0.0
    j_hpp = 0.0
    j_opex = 0.0
    j_non_op = 0.0
    for line in jl_res.scalars().all():
        d_minus_c = float(line.debit or 0) - float(line.credit or 0)
        c_minus_d = -d_minus_c
        grp = line.account_group
        if grp == "ASET" and line.bank_account_id is None:
            j_asset_non_bank += d_minus_c
        elif grp == "KEWAJIBAN":
            j_liability += c_minus_d
        elif grp == "EKUITAS":
            j_equity += c_minus_d
        elif grp == "PENDAPATAN":
            j_rev += c_minus_d
        elif grp == "HPP":
            j_hpp += d_minus_c
        elif grp == "OPEX":
            j_opex += d_minus_c
        elif grp == "NON_OP":
            j_non_op += d_minus_c

    return {
        "inventory_asset": inv_val,
        "prepaid_asset": prepaid_asset,
        "prepaid_amortized_cum": round(pa_sum, 2),
        "employee_loan_receivable": employee_loan_receivable,
        "unlinked_payroll_deduction_cum": round(elp_unlinked_payroll, 2),
        "loan_disbursed_cum": round(lf_sum, 2),
        "loan_principal_paid_cum": round(li_principal, 2),
        "loan_liability": loan_liability,
        "loan_interest_fee_cum": round(li_interest_fee, 2),
        "accounts_receivable": ar_dp["accounts_receivable"],
        "customer_dp_liability": ar_dp["customer_dp_liability"],
        "cum_recognized_revenue": ar_dp["cum_recognized_revenue"],
        "modal_disetor": modal_disetor,
        "prive_drawn": prive_drawn,
        "security_deposit_asset": security_deposit_asset,
        "tax_liability": tax_liability,
        "cum_tax_expense": cum_tax_expense,
        "purchase_return_cash_cum": round(purchase_return_cash, 2),
        "other_income_cum": round(other_income, 2),
        "other_expense_cum": round(other_expense, 2),
        "journal_asset_non_bank": round(j_asset_non_bank, 2),
        "journal_liability": round(j_liability, 2),
        "journal_equity": round(j_equity, 2),
        "journal_rev_cum": round(j_rev, 2),
        "journal_hpp_cum": round(j_hpp, 2),
        "journal_opex_cum": round(j_opex, 2),
        "journal_non_op_cum": round(j_non_op, 2),
    }


async def compute_period_accounting_deltas(
    db: AsyncSession,
    start_date: date,
    end_date: date,
) -> dict[str, Any]:
    """
    Hitung komponen periode [start_date, end_date) sebagai selisih deterministik
    antara state kumulatif end_date dan start_date, ditambah rincian arus kas pendanaan periode berjalan.
    """
    c_start = await compute_cumulative_state_as_of(db, start_date)
    c_end = await compute_cumulative_state_as_of(db, end_date)

    # Waste spesifik dalam periode (untuk breakdown Laba Rugi)
    waste_in_period = float((await db.execute(
        select(func.coalesce(func.sum(InventoryOpname.amount), 0.0)).where(
            and_(
                InventoryOpname.adjustment_type == "waste_spoilage",
                InventoryOpname.opname_date >= start_date,
                InventoryOpname.opname_date < end_date,
            )
        )
    )).scalar() or 0.0)

    # Refund penjualan dalam periode [start_date, end_date)
    refunds_in_period = float((await db.execute(
        select(func.coalesce(func.sum(IncomingPayment.amount), 0.0))
        .join(IncomingTransaction, IncomingPayment.incoming_transaction_id == IncomingTransaction.id)
        .where(
            and_(
                IncomingPayment.payment_type == "refund",
                IncomingPayment.payment_date >= start_date,
                IncomingPayment.payment_date < end_date,
                IncomingTransaction.status.notin_(["void", "cancelled"]),
            )
        )
    )).scalar() or 0.0)

    # Kas masuk dari piutang / DP dalam periode
    inc_cash_from_payments = float((await db.execute(
        select(func.coalesce(func.sum(IncomingPayment.amount), 0.0))
        .join(IncomingTransaction, IncomingPayment.incoming_transaction_id == IncomingTransaction.id)
        .where(
            and_(
                IncomingPayment.payment_type != "refund",
                IncomingPayment.payment_date >= start_date,
                IncomingPayment.payment_date < end_date,
                IncomingTransaction.status.notin_(["void", "cancelled"]),
            )
        )
    )).scalar() or 0.0)

    # Prepaid disbursement dalam periode (untuk Arus Kas Operasi)
    prepaid_cash_out = float((await db.execute(
        select(func.coalesce(func.sum(PrepaidExpense.total_amount), 0.0)).where(
            and_(
                PrepaidExpense.status != "cancelled",
                PrepaidExpense.payment_date >= start_date,
                PrepaidExpense.payment_date < end_date,
            )
        )
    )).scalar() or 0.0)

    # Kasbon bersih keluar dalam periode
    kasbon_out = float((await db.execute(
        select(func.coalesce(func.sum(EmployeeLoan.amount), 0.0)).where(
            and_(EmployeeLoan.loan_date >= start_date, EmployeeLoan.loan_date < end_date)
        )
    )).scalar() or 0.0)
    kasbon_in = float((await db.execute(
        select(func.coalesce(func.sum(EmployeeLoanPayment.amount), 0.0)).where(
            and_(
                EmployeeLoanPayment.payment_date >= start_date,
                EmployeeLoanPayment.payment_date < end_date,
                EmployeeLoanPayment.payment_method == "cash_transfer",
            )
        )
    )).scalar() or 0.0)
    kasbon_payroll_offset = float((await db.execute(
        select(func.coalesce(func.sum(EmployeeLoanPayment.amount), 0.0)).where(
            and_(
                EmployeeLoanPayment.payment_date >= start_date,
                EmployeeLoanPayment.payment_date < end_date,
                EmployeeLoanPayment.payment_method == "payroll_deduction",
                EmployeeLoanPayment.expense_id.is_not(None),
            )
        )
    )).scalar() or 0.0)

    # Tax payment cash out & deposit cash movement
    tax_cash_out = float((await db.execute(
        select(func.coalesce(func.sum(AccountingEntry.amount), 0.0)).where(
            and_(
                AccountingEntry.entry_type == "tax_payment",
                AccountingEntry.entry_date >= start_date,
                AccountingEntry.entry_date < end_date,
            )
        )
    )).scalar() or 0.0)
    deposit_cash_out = float((await db.execute(
        select(func.coalesce(func.sum(AccountingEntry.amount), 0.0)).where(
            and_(
                AccountingEntry.entry_type == "security_deposit",
                AccountingEntry.entry_date >= start_date,
                AccountingEntry.entry_date < end_date,
            )
        )
    )).scalar() or 0.0)
    deposit_cash_in = float((await db.execute(
        select(func.coalesce(func.sum(AccountingEntry.amount), 0.0)).where(
            and_(
                AccountingEntry.entry_type == "deposit_refund",
                AccountingEntry.entry_date >= start_date,
                AccountingEntry.entry_date < end_date,
            )
        )
    )).scalar() or 0.0)

    modal_in_period = round(c_end["modal_disetor"] - c_start["modal_disetor"], 2)
    prive_out_period = round(c_end["prive_drawn"] - c_start["prive_drawn"], 2)
    loan_in_period = round(c_end["loan_disbursed_cum"] - c_start["loan_disbursed_cum"], 2)
    loan_principal_out_period = round(c_end["loan_principal_paid_cum"] - c_start["loan_principal_paid_cum"], 2)

    inv_cfg = await get_inventory_accounting_config(db)
    manual_start = await get_manual_inventory_position_as_of(db, start_date)
    manual_end = await get_manual_inventory_position_as_of(db, end_date)
    ledger_start = await get_ledger_inventory_position_as_of(db, start_date)
    ledger_end = await get_ledger_inventory_position_as_of(db, end_date)

    ledger_waste_res = await db.execute(
        select(func.coalesce(func.sum(InventoryMovement.value_delta), 0.0)).where(
            and_(
                InventoryMovement.movement_type == "waste",
                InventoryMovement.is_reversed.is_(False),
                InventoryMovement.ref_type != "inventory_opname",
                InventoryMovement.movement_date >= start_date,
                InventoryMovement.movement_date < end_date,
            )
        )
    )
    ledger_waste_period = round(abs(float(ledger_waste_res.scalar() or 0.0)), 2)

    effective_waste = waste_in_period
    is_ledger_active_for_period = False
    if inv_cfg["mode"] == "ledger":
        period_end_day = end_date - timedelta(days=1)
        period_key = f"{period_end_day.year:04d}-{period_end_day.month:02d}"
        is_locked_snap = period_key in inv_cfg["locked_snapshots"]
        is_pre_cutover = False
        if inv_cfg["cutover_date"]:
            try:
                is_pre_cutover = period_end_day < date.fromisoformat(inv_cfg["cutover_date"][:10])
            except Exception:
                is_pre_cutover = False
        if not is_locked_snap and not is_pre_cutover:
            is_ledger_active_for_period = True
            effective_waste = round(waste_in_period + ledger_waste_period, 2)

    inv_hpp_delta = round(c_start["inventory_asset"] - c_end["inventory_asset"], 2)
    waste_expense_recognized = 0.0
    inv_stock_adjustment = inv_hpp_delta
    if is_ledger_active_for_period:
        if effective_waste > 0:
            waste_expense_recognized = round(effective_waste, 2)
            inv_stock_adjustment = round(inv_hpp_delta - waste_expense_recognized, 2)
    elif waste_in_period > 0 and inv_hpp_delta > 0:
        waste_expense_recognized = min(waste_in_period, inv_hpp_delta)
        inv_stock_adjustment = round(inv_hpp_delta - waste_expense_recognized, 2)

    inventory_parallel = {
        "mode": inv_cfg["mode"],
        "cutover_date": inv_cfg["cutover_date"],
        "manual_start": manual_start,
        "manual_end": manual_end,
        "ledger_start": ledger_start,
        "ledger_end": ledger_end,
        "variance_end": round(ledger_end - manual_end, 2),
        "ledger_waste_period": ledger_waste_period,
    }

    return {
        "c_start": c_start,
        "c_end": c_end,
        # Laba Rugi deltas
        "recognized_revenue_period": round(c_end["cum_recognized_revenue"] - c_start["cum_recognized_revenue"], 2),
        "refunds_in_period": round(refunds_in_period, 2),
        "purchase_return_period": round(c_end["purchase_return_cash_cum"] - c_start["purchase_return_cash_cum"], 2),
        "inv_hpp_delta": inv_hpp_delta,
        "waste_expense_recognized": round(waste_expense_recognized, 2),
        "inv_stock_adjustment": inv_stock_adjustment,
        "prepaid_amortization_period": round(c_end["prepaid_amortized_cum"] - c_start["prepaid_amortized_cum"], 2),
        "unlinked_payroll_deduction_period": round(c_end["unlinked_payroll_deduction_cum"] - c_start["unlinked_payroll_deduction_cum"], 2),
        "loan_interest_fee_period": round(c_end["loan_interest_fee_cum"] - c_start["loan_interest_fee_cum"], 2),
        "other_income_period": round(c_end["other_income_cum"] - c_start["other_income_cum"], 2),
        "other_expense_period": round(c_end["other_expense_cum"] - c_start["other_expense_cum"], 2),
        "tax_expense_period": round(c_end["cum_tax_expense"] - c_start["cum_tax_expense"], 2),
        "journal_rev_period": round(c_end["journal_rev_cum"] - c_start["journal_rev_cum"], 2),
        "journal_hpp_period": round(c_end["journal_hpp_cum"] - c_start["journal_hpp_cum"], 2),
        "journal_opex_period": round(c_end["journal_opex_cum"] - c_start["journal_opex_cum"], 2),
        "journal_non_op_period": round(c_end["journal_non_op_cum"] - c_start["journal_non_op_cum"], 2),
        # Cashflow Financing (Pendanaan) & Additional Operating/Investing Cash
        "modal_in_period": modal_in_period,
        "prive_out_period": prive_out_period,
        "loan_in_period": loan_in_period,
        "loan_principal_out_period": loan_principal_out_period,
        "inc_cash_from_payments": round(inc_cash_from_payments, 2),
        "prepaid_cash_out": round(prepaid_cash_out, 2),
        "kasbon_out": round(kasbon_out, 2),
        "kasbon_in": round(kasbon_in, 2),
        "kasbon_payroll_offset": round(kasbon_payroll_offset, 2),
        "tax_cash_out": round(tax_cash_out, 2),
        "deposit_cash_out": round(deposit_cash_out, 2),
        "deposit_cash_in": round(deposit_cash_in, 2),
        "inventory_parallel": inventory_parallel,
    }
