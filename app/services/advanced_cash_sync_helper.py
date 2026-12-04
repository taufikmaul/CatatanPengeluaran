"""
app/services/advanced_cash_sync_helper.py — Shared Cash Movement Collector untuk Modul Akuntansi Lanjutan.
Menjamin konsistensi antara Estimasi Saldo Rekening, Daily Cashflow, dan Neraca SAK EMKM.
"""
from __future__ import annotations

from datetime import date
from typing import Any, Callable

from sqlalchemy import and_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.accounting_entry import AccountingEntry
from app.models.employee_loan import EmployeeLoan, EmployeeLoanPayment
from app.models.expense import Expense
from app.models.incoming_payment import IncomingPayment
from app.models.incoming_transaction import IncomingTransaction
from app.models.journal_adjustment import JournalAdjustment, JournalAdjustmentLine
from app.models.loan import LoanFacility, LoanInstallment
from app.models.prepaid_expense import PrepaidExpense


async def collect_advanced_cash_events(
    db: AsyncSession,
    *,
    default_acc_id: int | None = None,
    match_account_fn: Callable[[str | None, str | None], int | None] | None = None,
    cutoff_end_excl: date | None = None,
) -> list[dict[str, Any]]:
    """
    Kumpulkan seluruh pergerakan kas dari modul transaksi akuntansi lanjutan:
    - AccountingEntry (modal_setor, prive, pendapatan_lain, beban_lain, cash_over_short,
      security_deposit, deposit_refund, tax_payment, purchase_return)
    - LoanFacility (pencairan pinjaman) & LoanInstallment (pokok + bunga + admin)
    - EmployeeLoan (pencairan kasbon) & EmployeeLoanPayment (cash_transfer / payroll_deduction ber-expense)
    - IncomingPayment (dp / installment / settlement -> in, refund -> out)
    - PrepaidExpense (pembayaran sewa/asuransi dimuka -> out)
    - JournalAdjustmentLine (baris ASET yang terhubung langsung ke bank_account_id)
    """
    events: list[dict[str, Any]] = []

    def _resolve(acc_id: int | None, method: str | None = None, order_type: str | None = None) -> int | None:
        if acc_id is not None:
            return int(acc_id)
        if match_account_fn is not None:
            matched = match_account_fn(method, order_type)
            if matched is not None:
                return int(matched)
        return default_acc_id

    # 1. AccountingEntry (cash in / out only)
    ae_cond = [AccountingEntry.direction.in_(["in", "out"])]
    if cutoff_end_excl is not None:
        ae_cond.append(AccountingEntry.entry_date < cutoff_end_excl)
    ae_res = await db.execute(select(AccountingEntry).where(and_(*ae_cond)))
    for ae in ae_res.scalars().all():
        amt = float(ae.amount or 0)
        if amt <= 0:
            continue
        events.append({
            "date": ae.entry_date,
            "bank_account_id": _resolve(ae.bank_account_id),
            "direction": ae.direction,
            "amount": amt,
            "source": "accounting_entry",
            "entry_type": ae.entry_type,
            "label": f"{ae.entry_type}: {ae.counterparty or ae.notes or '-'}",
        })

    # 2. LoanFacility disbursements
    lf_cond = [LoanFacility.status != "cancelled"]
    if cutoff_end_excl is not None:
        lf_cond.append(LoanFacility.disbursement_date < cutoff_end_excl)
    lf_res = await db.execute(select(LoanFacility).where(and_(*lf_cond)))
    for lf in lf_res.scalars().all():
        amt = float(lf.principal_amount or 0)
        if amt <= 0:
            continue
        events.append({
            "date": lf.disbursement_date,
            "bank_account_id": _resolve(lf.bank_account_id),
            "direction": "in",
            "amount": amt,
            "source": "loan_disbursement",
            "label": f"Pencairan Pinjaman: {lf.loan_name}",
        })

    # 3. LoanInstallment payments (principal + interest + admin_fee)
    li_cond = []
    if cutoff_end_excl is not None:
        li_cond.append(LoanInstallment.payment_date < cutoff_end_excl)
    li_res = await db.execute(
        select(LoanInstallment, LoanFacility.bank_account_id, LoanFacility.loan_name)
        .join(LoanFacility, LoanInstallment.loan_id == LoanFacility.id)
        .where(and_(*li_cond) if li_cond else True)
    )
    for inst, loan_acc_id, loan_name in li_res.fetchall():
        total_pay = round(
            float(inst.principal_amount or 0)
            + float(inst.interest_amount or 0)
            + float(inst.admin_fee or 0),
            2,
        )
        if total_pay <= 0:
            continue
        events.append({
            "date": inst.payment_date,
            "bank_account_id": _resolve(inst.bank_account_id or loan_acc_id),
            "direction": "out",
            "amount": total_pay,
            "principal_amount": float(inst.principal_amount or 0),
            "interest_and_fee": round(float(inst.interest_amount or 0) + float(inst.admin_fee or 0), 2),
            "source": "loan_installment",
            "label": f"Cicilan #{inst.installment_no}: {loan_name}",
        })

    # 4. EmployeeLoan disbursements
    el_cond = []
    if cutoff_end_excl is not None:
        el_cond.append(EmployeeLoan.loan_date < cutoff_end_excl)
    el_res = await db.execute(
        select(EmployeeLoan).where(and_(*el_cond) if el_cond else True)
    )
    for el in el_res.scalars().all():
        amt = float(el.amount or 0)
        if amt <= 0:
            continue
        events.append({
            "date": el.loan_date,
            "bank_account_id": _resolve(el.bank_account_id),
            "direction": "out",
            "amount": amt,
            "source": "employee_loan",
            "label": f"Kasbon: {el.employee_name}",
        })

    # 5. EmployeeLoanPayment repayments
    elp_cond = []
    if cutoff_end_excl is not None:
        elp_cond.append(EmployeeLoanPayment.payment_date < cutoff_end_excl)
    elp_res = await db.execute(
        select(EmployeeLoanPayment, EmployeeLoan.bank_account_id, Expense.bank_account_id, Expense.pay_method)
        .join(EmployeeLoan, EmployeeLoanPayment.employee_loan_id == EmployeeLoan.id)
        .join(Expense, EmployeeLoanPayment.expense_id == Expense.id, isouter=True)
        .where(and_(*elp_cond) if elp_cond else True)
    )
    for p, loan_acc_id, exp_acc_id, exp_pay_method in elp_res.fetchall():
        amt = float(p.amount or 0)
        if amt <= 0:
            continue
        if p.payment_method == "cash_transfer":
            acc = _resolve(p.bank_account_id or loan_acc_id)
            events.append({
                "date": p.payment_date,
                "bank_account_id": acc,
                "direction": "in",
                "amount": amt,
                "source": "employee_loan_payment",
                "label": "Pelunasan Kasbon",
            })
        elif p.payment_method == "payroll_deduction" and p.expense_id is not None:
            # Mengembalikan selisih kas karena Expense Gaji bruto memotong kas penuh
            acc = _resolve(exp_acc_id, exp_pay_method)
            events.append({
                "date": p.payment_date,
                "bank_account_id": acc,
                "direction": "in",
                "amount": amt,
                "source": "employee_loan_payroll_offset",
                "label": "Potong Gaji Kasbon",
            })

    # 6. IncomingPayment (dp / installment / settlement -> in, refund -> out)
    ip_cond = [IncomingTransaction.status.notin_(["void", "cancelled"])]
    if cutoff_end_excl is not None:
        ip_cond.append(IncomingPayment.payment_date < cutoff_end_excl)
    ip_res = await db.execute(
        select(
            IncomingPayment,
            IncomingTransaction.bank_account_id,
            IncomingTransaction.order_type,
        )
        .join(IncomingTransaction, IncomingPayment.incoming_transaction_id == IncomingTransaction.id)
        .where(and_(*ip_cond))
    )
    for ip, tx_acc_id, tx_order_type in ip_res.fetchall():
        amt = float(ip.amount or 0)
        if amt <= 0:
            continue
        acc = _resolve(ip.bank_account_id or tx_acc_id, ip.pay_method, tx_order_type)
        events.append({
            "date": ip.payment_date,
            "bank_account_id": acc,
            "direction": "out" if ip.payment_type == "refund" else "in",
            "amount": amt,
            "source": "incoming_refund" if ip.payment_type == "refund" else "incoming_payment",
            "label": f"{ip.payment_type} penjualan #{ip.incoming_transaction_id}",
        })

    # 7. PrepaidExpense cash disbursement
    pe_cond = [PrepaidExpense.status != "cancelled"]
    if cutoff_end_excl is not None:
        pe_cond.append(PrepaidExpense.payment_date < cutoff_end_excl)
    pe_res = await db.execute(select(PrepaidExpense).where(and_(*pe_cond)))
    for pe in pe_res.scalars().all():
        amt = float(pe.total_amount or 0)
        if amt <= 0:
            continue
        events.append({
            "date": pe.payment_date,
            "bank_account_id": _resolve(pe.bank_account_id),
            "direction": "out",
            "amount": amt,
            "source": "prepaid_expense",
            "label": f"Prepaid: {pe.name}",
        })

    # 8. JournalAdjustmentLine targeting a specific BankAccount
    jl_cond = [
        JournalAdjustment.status == "posted",
        JournalAdjustmentLine.account_group == "ASET",
        JournalAdjustmentLine.bank_account_id.is_not(None),
    ]
    if cutoff_end_excl is not None:
        jl_cond.append(JournalAdjustment.journal_date < cutoff_end_excl)
    jl_res = await db.execute(
        select(JournalAdjustment.journal_date, JournalAdjustmentLine)
        .join(JournalAdjustment, JournalAdjustmentLine.journal_id == JournalAdjustment.id)
        .where(and_(*jl_cond))
    )
    for j_date, line in jl_res.fetchall():
        delta = round(float(line.debit or 0) - float(line.credit or 0), 2)
        if abs(delta) <= 0.001:
            continue
        events.append({
            "date": j_date,
            "bank_account_id": int(line.bank_account_id),
            "direction": "in" if delta > 0 else "out",
            "amount": abs(delta),
            "source": "journal_adjustment",
            "label": line.account_name,
        })

    return events
