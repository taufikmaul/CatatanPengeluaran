"""
tests/test_accounting_transactions_expansion.py — Regresi lengkap ekspansi transaksi akuntansi SAK EMKM:
Modal/Prive, Pinjaman & Angsuran, Kasbon Karyawan, DP/Piutang/Refund Pelanggan, Prepaid & Amortisasi,
Stock Opname/Waste, Non-Op/Over-Short/Deposit/Pajak/Retur, Jurnal Penyesuaian, Period Lock, & Log Audit.
"""
from decimal import Decimal
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.bank_account import BankAccount
from app.services.dashboard_auth_service import SESSION_COOKIE_NAME, create_session_token


def _assert_neraca_balanced(report: dict, context: str = "") -> None:
    neraca = report["neraca"]
    assets = float(neraca["total_aset"])
    liabilities = float(neraca["subtotal_kewajiban"])
    equity = float(neraca["subtotal_ekuitas"])
    assert abs(assets - (liabilities + equity)) < 1.0, (
        f"Neraca tidak seimbang ({context}): "
        f"Aset={assets}, Kewajiban={liabilities}, Ekuitas={equity}, Diff={assets - (liabilities + equity)}"
    )


def _find_acc_nominal(items: list[dict], code: str) -> float:
    for item in items:
        if item.get("account_code") == code:
            return float(item.get("nominal", 0.0))
    return 0.0


async def _create_two_accounts(db: AsyncSession) -> tuple[BankAccount, BankAccount]:
    bca = BankAccount(
        name="BCA Utama",
        bank_name="BCA",
        account_type="bank",
        account_code="1-1120",
        opening_balance=Decimal("10000000"),
        is_default=True,
        is_active=True,
        sort_order=1,
    )
    kas = BankAccount(
        name="Kas Tunai Toko",
        bank_name="Tunai",
        account_type="cash",
        account_code="1-1110",
        opening_balance=Decimal("2000000"),
        is_default=False,
        is_active=True,
        sort_order=2,
    )
    db.add_all([bca, kas])
    await db.commit()
    await db.refresh(bca)
    await db.refresh(kas)
    return bca, kas


@pytest.mark.asyncio
async def test_modal_prive_rbac_cashflow_and_neraca_balance(
    client, auth_cookies, db: AsyncSession
):
    bca, _kas = await _create_two_accounts(db)
    staff_cookies = {SESSION_COOKIE_NAME: create_session_token(role="admin_input")}

    # 1. admin_input ditolak mencatat modal_setor / prive (403)
    client.cookies.update(staff_cookies)
    denied = await client.post(
        "/api/v1/accounting-entries",
        json={
            "entry_type": "modal_setor",
            "entry_date": "2026-08-01",
            "amount": 50000000,
            "bank_account_id": bca.id,
        },
    )
    assert denied.status_code == 403

    # 2. Owner mencatat Setor Modal 50jt & Prive 5jt pada Aug 2026
    client.cookies.update(auth_cookies)
    res_modal = await client.post(
        "/api/v1/accounting-entries",
        json={
            "entry_type": "modal_setor",
            "entry_date": "2026-08-01",
            "amount": 50000000,
            "bank_account_id": bca.id,
            "counterparty": "Owner Utama",
            "performed_by": "Owner",
        },
    )
    assert res_modal.status_code == 201, res_modal.text

    res_prive = await client.post(
        "/api/v1/accounting-entries",
        json={
            "entry_type": "prive",
            "entry_date": "2026-08-10",
            "amount": 5000000,
            "bank_account_id": bca.id,
            "counterparty": "Owner Utama",
            "performed_by": "Owner",
        },
    )
    assert res_prive.status_code == 201, res_prive.text

    # 3. Verifikasi saldo bank BCA (+45jt dari 10jt -> 55jt)
    acc_res = await client.get("/api/v1/bank-accounts")
    assert acc_res.status_code == 200
    bca_data = next(a for a in acc_res.json()["accounts"] if a["id"] == bca.id)
    assert bca_data["estimated_balance"] == 55000000.0

    # 4. Daily cashflow Aug 2026 sinkron
    cf_res = await client.get(f"/api/v1/reports/cashflow?month=8&year=2026&bank_account_id={bca.id}")
    assert cf_res.status_code == 200
    cf = cf_res.json()
    assert cf["total_cash_in"] == 50000000.0
    assert cf["total_cash_out"] == 5000000.0
    assert cf["saldo_akhir"] == 55000000.0

    # 5. Laporan akuntansi Aug & Sep 2026: Arus Kas Pendanaan + Neraca Seimbang
    rep_aug = (await client.get("/api/v1/reports/accounting?month=8&year=2026")).json()
    assert rep_aug["arus_kas"]["subtotal_pendanaan"] == 45000000.0
    assert len(rep_aug["arus_kas"]["aktivitas_pendanaan"]) >= 2
    assert _find_acc_nominal(rep_aug["neraca"]["ekuitas"], "3-1200") == 50000000.0
    assert _find_acc_nominal(rep_aug["neraca"]["ekuitas"], "3-3000") == -5000000.0
    _assert_neraca_balanced(rep_aug, "Modal & Prive Aug 2026")

    rep_sep = (await client.get("/api/v1/reports/accounting?month=9&year=2026")).json()
    _assert_neraca_balanced(rep_sep, "Modal & Prive carryover Sep 2026")


@pytest.mark.asyncio
async def test_loans_installments_split_and_overpayment_guard(
    client, auth_cookies, db: AsyncSession
):
    bca, _kas = await _create_two_accounts(db)
    staff_cookies = {SESSION_COOKIE_NAME: create_session_token(role="admin_input")}

    client.cookies.update(staff_cookies)
    denied = await client.post(
        "/api/v1/loans",
        json={
            "loan_name": "KUR BCA",
            "lender_name": "Bank BCA",
            "disbursement_date": "2026-08-02",
            "principal_amount": 24000000,
            "interest_rate_pct": 6.0,
            "tenor_months": 12,
            "bank_account_id": bca.id,
        },
    )
    assert denied.status_code == 403

    client.cookies.update(auth_cookies)
    loan_res = await client.post(
        "/api/v1/loans",
        json={
            "loan_name": "KUR BCA",
            "lender_name": "Bank BCA",
            "loan_type": "bank_loan",
            "disbursement_date": "2026-08-02",
            "principal_amount": 24000000,
            "interest_rate_pct": 6.0,
            "tenor_months": 12,
            "bank_account_id": bca.id,
            "disbursed_by": "Owner",
        },
    )
    assert loan_res.status_code == 201, loan_res.text
    loan_id = loan_res.json()["loan"]["id"]

    # Overpayment guard
    bad_inst = await client.post(
        f"/api/v1/loans/{loan_id}/installments",
        json={
            "payment_date": "2026-08-15",
            "principal_amount": 25000000,
            "interest_amount": 0,
            "admin_fee": 0,
            "bank_account_id": bca.id,
        },
    )
    assert bad_inst.status_code == 400

    # Angsuran valid: Pokok 2jt + Bunga 250rb + Admin 25rb = 2.275.000
    inst_res = await client.post(
        f"/api/v1/loans/{loan_id}/installments",
        json={
            "payment_date": "2026-08-15",
            "principal_amount": 2000000,
            "interest_amount": 250000,
            "admin_fee": 25000,
            "bank_account_id": bca.id,
            "paid_by": "Kasir Admin",
        },
    )
    assert inst_res.status_code == 201, inst_res.text
    assert inst_res.json()["loan"]["remaining_principal"] == 22000000.0

    # Saldo BCA = 10jt + 24jt - 2.275jt = 31.725.000
    bca_data = next(
        a for a in (await client.get("/api/v1/bank-accounts")).json()["accounts"] if a["id"] == bca.id
    )
    assert bca_data["estimated_balance"] == 31725000.0

    rep_aug = (await client.get("/api/v1/reports/accounting?month=8&year=2026")).json()
    assert rep_aug["laba_rugi"]["non_op_expense"] == 275000.0
    assert _find_acc_nominal(rep_aug["neraca"]["kewajiban_lancar"], "2-2100") == 22000000.0
    _assert_neraca_balanced(rep_aug, "Pinjaman + Angsuran Aug 2026")

    rep_sep = (await client.get("/api/v1/reports/accounting?month=9&year=2026")).json()
    _assert_neraca_balanced(rep_sep, "Pinjaman carryover Sep 2026")


@pytest.mark.asyncio
async def test_employee_loans_kasbon_cash_and_payroll_deduction(
    client, auth_cookies, db: AsyncSession
):
    bca, _kas = await _create_two_accounts(db)
    client.cookies.update(auth_cookies)

    # 1. Cairkan kasbon Rp 1.500.000 pada 2026-08-03
    kasbon_res = await client.post(
        "/api/v1/employee-loans",
        json={
            "employee_name": "Budi Baker",
            "loan_date": "2026-08-03",
            "due_date": "2026-09-05",
            "amount": 1500000,
            "bank_account_id": bca.id,
            "disbursed_by": "Owner",
        },
    )
    assert kasbon_res.status_code == 201, kasbon_res.text
    kasbon_id = kasbon_res.json()["loan"]["id"]

    # 2. Catat slip gaji Rp 3.000.000 pada 2026-08-25 & potong kasbon Rp 500.000
    gaji_res = await client.post(
        "/api/v1/expenses",
        json={
            "expense_date": "2026-08-25",
            "supplier": "Karyawan Toko",
            "item_name": "Gaji Budi Agustus",
            "qty": 1,
            "category": "Gaji Karyawan",
            "unit_price": 3000000,
            "total_price": 3000000,
            "pay_method": "Transfer",
            "pay_status": "Lunas",
            "bank_account_id": bca.id,
        },
    )
    assert gaji_res.status_code == 201, gaji_res.text
    gaji_id = gaji_res.json()["id"]

    p1 = await client.post(
        f"/api/v1/employee-loans/{kasbon_id}/payments",
        json={
            "payment_date": "2026-08-25",
            "amount": 500000,
            "payment_method": "payroll_deduction",
            "expense_id": gaji_id,
            "received_by": "HR / Finance",
        },
    )
    assert p1.status_code == 201, p1.text
    assert p1.json()["loan"]["status"] == "partial"
    assert p1.json()["loan"]["remaining_amount"] == 1000000.0

    # 3. Lunasi sisa Rp 1.000.000 via cash_transfer pada 2026-09-02
    p2 = await client.post(
        f"/api/v1/employee-loans/{kasbon_id}/payments",
        json={
            "payment_date": "2026-09-02",
            "amount": 1000000,
            "payment_method": "cash_transfer",
            "bank_account_id": bca.id,
            "received_by": "Kasir",
        },
    )
    assert p2.status_code == 201, p2.text
    assert p2.json()["loan"]["status"] == "paid"
    assert p2.json()["loan"]["remaining_amount"] == 0.0

    rep_aug = (await client.get("/api/v1/reports/accounting?month=8&year=2026")).json()
    assert _find_acc_nominal(rep_aug["neraca"]["aset_lancar"], "1-1250") == 1000000.0
    _assert_neraca_balanced(rep_aug, "Kasbon partial Aug 2026")

    rep_sep = (await client.get("/api/v1/reports/accounting?month=9&year=2026")).json()
    assert _find_acc_nominal(rep_sep["neraca"]["aset_lancar"], "1-1250") == 0.0
    _assert_neraca_balanced(rep_sep, "Kasbon lunas Sep 2026")


@pytest.mark.asyncio
async def test_incoming_dp_receivable_delivery_date_aging_and_refund(
    client, auth_cookies, db: AsyncSession
):
    bca, _kas = await _create_two_accounts(db)
    client.cookies.update(auth_cookies)

    # 1. PO DP Rp 600rb dari total 2jt; delivery_date masa depan (Sep 2026) -> Unearned 2-1300
    po_res = await client.post(
        "/api/v1/incoming-transactions",
        json={
            "transaction_date": "2026-08-05",
            "receipt_no": "PO-DP-01",
            "order_type": "Cakeflow",
            "payment_method": "BCA Transfer",
            "bank_account_id": bca.id,
            "customer_name": "Ibu Sari",
            "gross_sales": 2000000,
            "discount_amount": 0,
            "platform_fee": 0,
            "paid_amount": 600000,
            "due_date": "2026-08-20",
            "delivery_date": "2026-09-05",
            "status": "dp",
        },
    )
    assert po_res.status_code == 201, po_res.text
    po_id = po_res.json()["transaction"]["id"]

    # 2. Piutang tempo barang sudah diserahkan (1jt) jatuh tempo lewat 2026-08-01
    ar_res = await client.post(
        "/api/v1/incoming-transactions",
        json={
            "transaction_date": "2026-08-10",
            "receipt_no": "INV-AR-01",
            "order_type": "WhatsApp",
            "payment_method": "BCA Transfer",
            "bank_account_id": bca.id,
            "customer_name": "Cafe Mitra",
            "gross_sales": 1000000,
            "discount_amount": 0,
            "platform_fee": 0,
            "paid_amount": 0,
            "due_date": "2026-08-01",
            "status": "receivable",
        },
    )
    assert ar_res.status_code == 201, ar_res.text

    # 3. Partial refund DP Rp 100rb pada Aug 2026 (sisa DP dipegang jadi 500rb, sisa tagihan PO 1.5jt)
    ref_res = await client.post(
        f"/api/v1/incoming-transactions/{po_id}/payments",
        json={
            "payment_type": "refund",
            "amount": 100000,
            "payment_date": "2026-08-12",
            "bank_account_id": bca.id,
            "received_by": "Kasir",
        },
    )
    assert ref_res.status_code == 201, ref_res.text
    assert ref_res.json()["transaction"]["paid_amount"] == 500000.0

    # 4. Aging Piutang mencakup kedua order terbuka
    aging_res = await client.get("/api/v1/incoming-transactions/receivables/aging?as_of_date=2026-08-25")
    assert aging_res.status_code == 200, aging_res.text
    aging = aging_res.json()
    assert aging["count"] == 2
    assert aging["total_receivable"] == 2500000.0
    assert aging["total_customer_dp"] == 500000.0

    # 5. Aug 2026: Pendapatan diakui = 1jt (INV-AR-01 saja), PO masih unearned 500rb di 2-1300
    rep_aug = (await client.get("/api/v1/reports/accounting?month=8&year=2026")).json()
    assert rep_aug["laba_rugi"]["revenue_net"] == 1000000.0
    assert _find_acc_nominal(rep_aug["neraca"]["aset_lancar"], "1-1210") == 1000000.0
    assert _find_acc_nominal(rep_aug["neraca"]["kewajiban_lancar"], "2-1300") == 500000.0
    _assert_neraca_balanced(rep_aug, "DP Pre-Order + Piutang Aug 2026")

    # 6. Pelunasan PO di Sep 2026 (Rp 1.500.000) -> PO flip ke "paid", revenue Sep mengakui 2jt PO!
    settle_res = await client.post(
        f"/api/v1/incoming-transactions/{po_id}/payments",
        json={
            "payment_type": "settlement",
            "amount": 1500000,
            "payment_date": "2026-09-05",
            "bank_account_id": bca.id,
        },
    )
    assert settle_res.status_code == 201, settle_res.text
    assert settle_res.json()["transaction"]["status"] == "paid"

    rep_sep = (await client.get("/api/v1/reports/accounting?month=9&year=2026")).json()
    assert rep_sep["laba_rugi"]["revenue_net"] == 2000000.0
    assert _find_acc_nominal(rep_sep["neraca"]["kewajiban_lancar"], "2-1300") == 0.0
    _assert_neraca_balanced(rep_sep, "DP PO selesai Sep 2026")


@pytest.mark.asyncio
async def test_prepaid_expenses_and_idempotent_monthly_amortization(
    client, auth_cookies, db: AsyncSession
):
    bca, _kas = await _create_two_accounts(db)
    client.cookies.update(auth_cookies)

    prep_res = await client.post(
        "/api/v1/prepaid-expenses",
        json={
            "name": "Sewa Ruko 1 Tahun",
            "category": "Sewa",
            "vendor_name": "Pemilik Ruko",
            "payment_date": "2026-08-01",
            "start_month": "2026-08-01",
            "duration_months": 12,
            "total_amount": 12000000,
            "bank_account_id": bca.id,
        },
    )
    assert prep_res.status_code == 201, prep_res.text

    # Run 1 -> generate 1 record (1jt)
    run1 = await client.post("/api/v1/prepaid-expenses/amortize?year=2026&month=8")
    assert run1.status_code == 200, run1.text
    assert run1.json()["generated_count"] == 1
    assert run1.json()["amortizations"][0]["amount"] == 1000000.0

    # Run 2 -> idempoten (0 generated)
    run2 = await client.post("/api/v1/prepaid-expenses/amortize?year=2026&month=8")
    assert run2.status_code == 200
    assert run2.json()["generated_count"] == 0

    rep_aug = (await client.get("/api/v1/reports/accounting?month=8&year=2026")).json()
    assert _find_acc_nominal(rep_aug["neraca"]["aset_lancar"], "1-1400") == 11000000.0
    assert rep_aug["laba_rugi"]["subtotal_opex"] == 1000000.0
    _assert_neraca_balanced(rep_aug, "Prepaid & Amortisasi Aug 2026")

    # Amortisasi Sep 2026
    run_sep = await client.post("/api/v1/prepaid-expenses/amortize?year=2026&month=9")
    assert run_sep.status_code == 200
    assert run_sep.json()["generated_count"] == 1

    rep_sep = (await client.get("/api/v1/reports/accounting?month=9&year=2026")).json()
    assert _find_acc_nominal(rep_sep["neraca"]["aset_lancar"], "1-1400") == 10000000.0
    _assert_neraca_balanced(rep_sep, "Prepaid & Amortisasi Sep 2026")


@pytest.mark.asyncio
async def test_inventory_opname_and_waste_spoilage(
    client, auth_cookies, db: AsyncSession
):
    bca, _kas = await _create_two_accounts(db)
    client.cookies.update(auth_cookies)

    exp_res = await client.post(
        "/api/v1/expenses",
        json={
            "expense_date": "2026-08-12",
            "supplier": "Distributor Tepung",
            "item_name": "Tepung Segitiga 20 Zak",
            "qty": 20,
            "category": "Bahan Baku",
            "unit_price": 250000,
            "total_price": 5000000,
            "pay_method": "Transfer",
            "pay_status": "Lunas",
            "bank_account_id": bca.id,
        },
    )
    assert exp_res.status_code == 201

    waste_res = await client.post(
        "/api/v1/inventory-adjustments",
        json={
            "opname_date": "2026-08-28",
            "adjustment_type": "waste_spoilage",
            "item_name": "Adonan Rusak / Basi",
            "amount": 300000,
            "performed_by": "Kepala Produksi",
        },
    )
    assert waste_res.status_code == 201, waste_res.text

    opname_res = await client.post(
        "/api/v1/inventory-adjustments",
        json={
            "opname_date": "2026-08-31",
            "adjustment_type": "stock_opname",
            "item_name": "Total Persediaan Akhir Agustus",
            "amount": 1200000,
            "performed_by": "Gudang",
        },
    )
    assert opname_res.status_code == 201, opname_res.text

    rep_aug = (await client.get("/api/v1/reports/accounting?month=8&year=2026")).json()
    assert _find_acc_nominal(rep_aug["neraca"]["aset_lancar"], "1-1300") == 1200000.0
    _assert_neraca_balanced(rep_aug, "Stock Opname & Waste Aug 2026")

    rep_sep = (await client.get("/api/v1/reports/accounting?month=9&year=2026")).json()
    _assert_neraca_balanced(rep_sep, "Stock Opname carryover Sep 2026")


@pytest.mark.asyncio
async def test_non_op_entries_over_short_deposit_tax_and_purchase_return(
    client, auth_cookies, db: AsyncSession
):
    bca, kas = await _create_two_accounts(db)
    client.cookies.update(auth_cookies)

    entries = [
        {"entry_type": "pendapatan_lain", "entry_date": "2026-08-18", "amount": 400000, "bank_account_id": bca.id},
        {"entry_type": "beban_lain", "entry_date": "2026-08-18", "amount": 150000, "bank_account_id": bca.id},
        {"entry_type": "cash_over_short", "direction": "out", "entry_date": "2026-08-18", "amount": 50000, "bank_account_id": kas.id},
        {"entry_type": "cash_over_short", "direction": "in", "entry_date": "2026-08-19", "amount": 20000, "bank_account_id": kas.id},
        {"entry_type": "security_deposit", "entry_date": "2026-08-18", "amount": 2000000, "bank_account_id": bca.id},
        {"entry_type": "deposit_refund", "entry_date": "2026-08-25", "amount": 500000, "bank_account_id": bca.id},
        {"entry_type": "tax_accrual", "entry_date": "2026-08-18", "amount": 750000},
        {"entry_type": "tax_payment", "entry_date": "2026-08-26", "amount": 300000, "bank_account_id": bca.id},
        {"entry_type": "purchase_return", "direction": "in", "entry_date": "2026-08-20", "amount": 250000, "bank_account_id": bca.id},
    ]
    for payload in entries:
        r = await client.post("/api/v1/accounting-entries", json=payload)
        assert r.status_code == 201, f"Failed entry {payload['entry_type']}: {r.text}"

    rep_aug = (await client.get("/api/v1/reports/accounting?month=8&year=2026")).json()
    assert _find_acc_nominal(rep_aug["neraca"]["aset_lancar"], "1-2300") == 1500000.0
    assert _find_acc_nominal(rep_aug["neraca"]["kewajiban_lancar"], "2-1400") == 450000.0
    _assert_neraca_balanced(rep_aug, "Non-Op/Deposit/Tax/Return Aug 2026")

    rep_sep = (await client.get("/api/v1/reports/accounting?month=9&year=2026")).json()
    _assert_neraca_balanced(rep_sep, "Non-Op carryover Sep 2026")


@pytest.mark.asyncio
async def test_journal_adjustment_balance_validation_and_posting(
    client, auth_cookies, db: AsyncSession
):
    await _create_two_accounts(db)
    client.cookies.update(auth_cookies)

    bad_j = await client.post(
        "/api/v1/journal-adjustments",
        json={
            "journal_date": "2026-08-31",
            "description": "Jurnal Tidak Seimbang",
            "lines": [
                {
                    "account_code": "6-1100",
                    "account_name": "Beban Penyesuaian",
                    "account_group": "OPEX",
                    "debit": 100000,
                    "credit": 0,
                },
                {
                    "account_code": "2-1900",
                    "account_name": "Akrual Utang",
                    "account_group": "KEWAJIBAN",
                    "debit": 0,
                    "credit": 50000,
                },
            ],
        },
    )
    assert bad_j.status_code == 400

    good_j = await client.post(
        "/api/v1/journal-adjustments",
        json={
            "journal_date": "2026-08-31",
            "description": "Akrual Listrik Akhir Bulan",
            "lines": [
                {
                    "account_code": "6-1100",
                    "account_name": "Beban Listrik",
                    "account_group": "OPEX",
                    "debit": 800000,
                    "credit": 0,
                },
                {
                    "account_code": "2-1900",
                    "account_name": "Utang Beban Listrik",
                    "account_group": "KEWAJIBAN",
                    "debit": 0,
                    "credit": 800000,
                },
            ],
        },
    )
    assert good_j.status_code == 201, good_j.text

    rep_aug = (await client.get("/api/v1/reports/accounting?month=8&year=2026")).json()
    assert rep_aug["laba_rugi"]["subtotal_opex"] == 800000.0
    assert _find_acc_nominal(rep_aug["neraca"]["kewajiban_lancar"], "2-9900") == 800000.0
    _assert_neraca_balanced(rep_aug, "Journal Adjustment Aug 2026")

    rep_sep = (await client.get("/api/v1/reports/accounting?month=9&year=2026")).json()
    _assert_neraca_balanced(rep_sep, "Journal Adjustment carryover Sep 2026")


@pytest.mark.asyncio
async def test_period_lock_rbac_and_write_blocks_across_modules(
    client, auth_cookies, db: AsyncSession
):
    bca, kas = await _create_two_accounts(db)
    staff_cookies = {SESSION_COOKIE_NAME: create_session_token(role="admin_input")}

    # 1. Non-admin tidak boleh mengunci periode
    client.cookies.update(staff_cookies)
    denied = await client.post(
        "/api/v1/accounting/period-locks/lock",
        json={"period_year": 2026, "period_month": 8, "notes": "Coba kunci"},
    )
    assert denied.status_code == 403

    # 2. Admin mengunci Agustus 2026
    client.cookies.update(auth_cookies)
    lock_res = await client.post(
        "/api/v1/accounting/period-locks/lock",
        json={"period_year": 2026, "period_month": 8, "notes": "Tutup buku Agustus"},
    )
    assert lock_res.status_code == 200, lock_res.text
    assert lock_res.json()["lock"]["is_locked"] is True

    # 3. Semua modul menolak write tanggal di 2026-08 dengan HTTP 409 Conflict
    blocked_calls = [
        (
            "/api/v1/expenses",
            {
                "expense_date": "2026-08-15",
                "supplier": "Toko",
                "item_name": "Gula",
                "qty": 1,
                "category": "Bahan Kue",
                "unit_price": 20000,
                "total_price": 20000,
                "pay_method": "Tunai",
                "pay_status": "Lunas",
                "bank_account_id": kas.id,
            },
        ),
        (
            "/api/v1/bank-transfers",
            {
                "transfer_date": "2026-08-15",
                "from_account_id": kas.id,
                "to_account_id": bca.id,
                "amount": 100000,
                "transfer_type": "setor_tunai",
            },
        ),
        (
            "/api/v1/incoming-transactions",
            {
                "transaction_date": "2026-08-15",
                "order_type": "Take Away",
                "payment_method": "Tunai",
                "gross_sales": 50000,
                "discount_amount": 0,
                "platform_fee": 0,
                "status": "paid",
            },
        ),
        (
            "/api/v1/accounting-entries",
            {
                "entry_type": "pendapatan_lain",
                "entry_date": "2026-08-15",
                "amount": 50000,
                "bank_account_id": bca.id,
            },
        ),
        (
            "/api/v1/loans",
            {
                "loan_name": "Test",
                "lender_name": "Bank",
                "disbursement_date": "2026-08-15",
                "principal_amount": 1000000,
                "bank_account_id": bca.id,
            },
        ),
        (
            "/api/v1/employee-loans",
            {
                "employee_name": "Andi",
                "loan_date": "2026-08-15",
                "amount": 200000,
                "bank_account_id": kas.id,
            },
        ),
        (
            "/api/v1/prepaid-expenses",
            {
                "name": "Asuransi",
                "payment_date": "2026-08-15",
                "start_month": "2026-08-01",
                "duration_months": 6,
                "total_amount": 600000,
                "bank_account_id": bca.id,
            },
        ),
        (
            "/api/v1/inventory-adjustments",
            {
                "opname_date": "2026-08-15",
                "adjustment_type": "waste_spoilage",
                "item_name": "Susu Basi",
                "amount": 50000,
            },
        ),
        (
            "/api/v1/journal-adjustments",
            {
                "journal_date": "2026-08-15",
                "description": "Test",
                "lines": [
                    {"account_code": "6-1100", "account_name": "A", "account_group": "OPEX", "debit": 10000, "credit": 0},
                    {"account_code": "2-1900", "account_name": "B", "account_group": "KEWAJIBAN", "debit": 0, "credit": 10000},
                ],
            },
        ),
    ]
    for url, body in blocked_calls:
        res = await client.post(url, json=body)
        assert res.status_code == 409, f"{url} expected 409 when period locked, got {res.status_code}: {res.text}"

    # 4. Bulan Sep 2026 tetap terbuka
    sep_res = await client.post(
        "/api/v1/accounting-entries",
        json={
            "entry_type": "pendapatan_lain",
            "entry_date": "2026-09-01",
            "amount": 75000,
            "bank_account_id": bca.id,
        },
    )
    assert sep_res.status_code == 201

    # 5. Unlock Agustus 2026 mengizinkan write lagi
    unlock_res = await client.post(
        "/api/v1/accounting/period-locks/unlock",
        json={"period_year": 2026, "period_month": 8, "notes": "Koreksi darurat"},
    )
    assert unlock_res.status_code == 200
    assert unlock_res.json()["lock"]["is_locked"] is False

    aug_after = await client.post(
        "/api/v1/accounting-entries",
        json={
            "entry_type": "pendapatan_lain",
            "entry_date": "2026-08-15",
            "amount": 50000,
            "bank_account_id": bca.id,
        },
    )
    assert aug_after.status_code == 201


@pytest.mark.asyncio
async def test_unified_audit_log_entity_filter_and_csv_export(
    client, auth_cookies, db: AsyncSession
):
    bca, _kas = await _create_two_accounts(db)
    client.cookies.update(auth_cookies)

    await client.post(
        "/api/v1/accounting-entries",
        json={
            "entry_type": "pendapatan_lain",
            "entry_date": "2026-08-05",
            "amount": 120000,
            "bank_account_id": bca.id,
            "notes": "Bunga bank Agustus",
        },
    )
    await client.post(
        "/api/v1/loans",
        json={
            "loan_name": "Kredit Mixer",
            "lender_name": "BCA Leasing",
            "disbursement_date": "2026-08-06",
            "principal_amount": 5000000,
            "bank_account_id": bca.id,
        },
    )
    await client.post(
        "/api/v1/accounting/period-locks/lock",
        json={"period_year": 2026, "period_month": 8, "notes": "Lock uji audit"},
    )

    logs_loan = await client.get("/api/v1/expenses/logs/recent?entity_type=loan")
    assert logs_loan.status_code == 200
    loan_rows = logs_loan.json()
    assert len(loan_rows) >= 1
    assert all(row["entity_type"] == "loan" for row in loan_rows)

    csv_res = await client.get("/api/v1/expenses/logs/export?entity_type=accounting_entry")
    assert csv_res.status_code == 200
    assert "accounting_entry" in csv_res.text
    assert "LOAN_CREATE" not in csv_res.text
