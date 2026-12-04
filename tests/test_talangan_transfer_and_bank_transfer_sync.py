from __future__ import annotations

import os
import subprocess
import sys
from datetime import date, datetime
from decimal import Decimal
from pathlib import Path

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.bank_account import BankAccount
from app.models.expense import Expense
from app.models.expense_log import ExpenseLog
from app.models.expense_payment import ExpensePayment
from app.services.accounting_service import get_accounting_report
from app.services.bank_account_service import list_bank_accounts
from app.services.cashflow_service import get_daily_cashflow
from app.services.dashboard_auth_service import SESSION_COOKIE_NAME, create_session_token

PNG_1X1 = (
    b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
    b"\x08\x02\x00\x00\x00\x90wS\xde\x00\x00\x00\x0cIDATx\x9cc```\x00\x00"
    b"\x00\x04\x00\x01\xf6\x178U\x00\x00\x00\x00IEND\xaeB`\x82"
)
PDF_MINIMAL = b"%PDF-1.4\n1 0 obj <<>> endobj\ntrailer <<>>\n%%EOF\n"


@pytest.fixture
def admin_cookies():
    token = create_session_token(role="admin")
    return {SESSION_COOKIE_NAME: token}


@pytest.fixture
def admin_input_cookies():
    token = create_session_token(role="admin_input")
    return {SESSION_COOKIE_NAME: token}


@pytest.mark.asyncio
async def test_transfer_proof_upload_and_auth_retrieval(client, admin_cookies):
    # Unauthenticated upload must fail
    unauth_res = await client.post(
        "/api/v1/transfer-proofs",
        files={"file": ("bukti.png", PNG_1X1, "image/png")},
    )
    assert unauth_res.status_code == 401

    client.cookies.update(admin_cookies)

    # Disallowed extension must be rejected cleanly
    bad_res = await client.post(
        "/api/v1/transfer-proofs",
        files={"file": ("malware.exe", b"MZ...", "application/octet-stream")},
    )
    assert bad_res.status_code in (400, 422)

    # Valid PNG upload
    up_png = await client.post(
        "/api/v1/transfer-proofs",
        files={"file": ("struk_bca.png", PNG_1X1, "image/png")},
    )
    assert up_png.status_code == 201
    proof_png = up_png.json()["proof"]
    assert proof_png["url"].startswith("/api/v1/transfer-proofs/")
    assert proof_png["filename"] == "struk_bca.png"

    # Valid PDF upload
    up_pdf = await client.post(
        "/api/v1/transfer-proofs",
        files={"file": ("mutasi_bank.pdf", PDF_MINIMAL, "application/pdf")},
    )
    assert up_pdf.status_code == 201
    proof_pdf = up_pdf.json()["proof"]
    assert proof_pdf["content_type"] == "application/pdf"

    # Retrieve uploaded PNG while authenticated
    get_res = await client.get(proof_png["url"])
    assert get_res.status_code == 200
    assert get_res.content == PNG_1X1
    assert "image/png" in get_res.headers["content-type"]

    # Retrieve unauthenticated should be blocked
    client.cookies.clear()
    unauth_get = await client.get(proof_png["url"])
    assert unauth_get.status_code == 401


@pytest.mark.asyncio
async def test_talangan_settle_with_transfer_fields_syncs_cashflow_accounting_and_logs(
    client, admin_cookies, db: AsyncSession
):
    client.cookies.update(admin_cookies)

    bca = BankAccount(
        name="BCA Operasional",
        bank_name="BCA",
        account_type="bank",
        account_code="1-1120",
        opening_balance=Decimal("10000000"),
        channel_mappings='["bca"]',
        is_active=True,
        is_default=True,
    )
    mandiri = BankAccount(
        name="Mandiri Bisnis",
        bank_name="Mandiri",
        account_type="bank",
        account_code="1-1120",
        opening_balance=Decimal("5000000"),
        channel_mappings='["mandiri"]',
        is_active=True,
        is_default=False,
    )
    db.add_all([bca, mandiri])
    await db.commit()
    await db.refresh(bca)
    await db.refresh(mandiri)

    # 1. Create Talangan item on Nov 2, 2026
    create_res = await client.post(
        "/api/v1/expenses",
        json={
            "expense_date": "2026-11-02",
            "supplier": "Toko Kemasan Jaya",
            "item_name": "Box Kue Natal",
            "qty": 10,
            "unit": "Pcs",
            "category": "Kemasan",
            "unit_price": 35000,
            "total_price": 350000,
            "pay_method": "Tunai",
            "pay_status": "Lunas",
            "is_reimbursement": True,
            "notes": "Ditalangi Sari terlebih dahulu",
        },
    )
    assert create_res.status_code == 201
    exp_id = create_res.json()["id"]

    # 2. Upload bukti transfer
    up_res = await client.post(
        "/api/v1/transfer-proofs",
        files={"file": ("bukti_talangan.png", PNG_1X1, "image/png")},
    )
    assert up_res.status_code == 201
    proof_url = up_res.json()["proof"]["url"]

    # 3. Settle Talangan with full transfer fields on Nov 5, 2026
    settle_res = await client.post(
        "/api/v1/expenses/reimbursements/settle",
        json={
            "expense_ids": [exp_id],
            "action": "mark_reimbursed",
            "bank_account_id": mandiri.id,
            "reimbursed_at": "2026-11-05T14:30:00",
            "reimbursed_by": "Bapak Owner",
            "pay_method": "Transfer",
            "reference_no": "TRF-TAL-001",
            "to_account": "BCA 889900 a.n. Sari",
            "proof_url": proof_url,
            "proof_name": "bukti_talangan.png",
            "notes": "Diganti via transfer BI-FAST",
            "admin_fee": 2500,
        },
    )
    assert settle_res.status_code == 200
    assert settle_res.json()["updated_count"] == 1

    # 4. Verify Expense detail API fields
    exp_get = await client.get(f"/api/v1/expenses/{exp_id}")
    assert exp_get.status_code == 200
    exp_data = exp_get.json()
    assert exp_data["reimbursed_bank_account_id"] == mandiri.id
    assert exp_data["reimbursed_bank_account_name"] == "Mandiri Bisnis"
    assert exp_data["reimbursed_by"] == "Bapak Owner"
    assert exp_data["reimbursed_method"] == "Transfer"
    assert exp_data["reimbursed_ref"] == "TRF-TAL-001"
    assert exp_data["reimbursed_to_account"] == "BCA 889900 a.n. Sari"
    assert exp_data["reimbursed_proof_url"] == proof_url
    assert exp_data["reimbursed_proof_name"] == "bukti_talangan.png"
    assert exp_data["reimbursed_notes"] == "Diganti via transfer BI-FAST"
    assert exp_data["reimbursed_admin_fee"] == 2500.0
    assert exp_data["reimbursed_at"].startswith("2026-11-05T14:30")

    # 5. Verify synced ExpensePayment row
    ep_res = await db.execute(
        select(ExpensePayment).where(
            ExpensePayment.expense_id == exp_id,
            ExpensePayment.payment_type == "reimbursement",
        )
    )
    ep = ep_res.scalar_one()
    assert ep.payment_date == date(2026, 11, 5)
    assert ep.bank_account_id == mandiri.id
    assert ep.paid_by == "Bapak Owner"
    assert ep.proof_url == proof_url
    assert ep.reference_no == "TRF-TAL-001"

    # 6. Verify Bank Account balances (BCA untouched, Mandiri deducted 352.500)
    accounts = await list_bank_accounts(db)
    bca_after = next(a for a in accounts if a["id"] == bca.id)
    mandiri_after = next(a for a in accounts if a["id"] == mandiri.id)
    assert bca_after["estimated_balance"] == 10000000.0
    assert mandiri_after["total_expenses"] == 352500.0
    assert mandiri_after["estimated_balance"] == 4647500.0

    # 7. Verify Daily Cashflow on Mandiri (cash out strictly on Nov 5, not Nov 2)
    cf_mandiri = await get_daily_cashflow(
        db,
        start_date=date(2026, 11, 1),
        end_date=date(2026, 11, 10),
        bank_account_id=mandiri.id,
    )
    assert cf_mandiri["total_cash_out"] == 352500.0
    assert cf_mandiri["total_reimbursement_out"] == 352500.0
    assert cf_mandiri["saldo_akhir"] == 4647500.0
    day2 = next(r for r in cf_mandiri["daily_rows"] if r["date"] == "2026-11-02")
    day5 = next(r for r in cf_mandiri["daily_rows"] if r["date"] == "2026-11-05")
    assert day2["cash_out"] == 0.0
    assert day5["cash_out"] == 352500.0
    assert day5["reimbursement_out"] == 352500.0
    assert any(
        m["kind"] == "talangan_reimbursement"
        and m["expense_id"] == exp_id
        and m["proof_url"] == proof_url
        and m["actor_name"] == "Bapak Owner"
        for m in cf_mandiri["recent_mutations"]
    )

    # 8. Verify Accounting Report (balanced Neraca + 6-2300 Admin Fee OPEX + Mandiri position)
    rep = await get_accounting_report(db, 2026, 11)
    assert rep["neraca"]["total_aset"] == round(
        rep["neraca"]["subtotal_kewajiban"] + rep["neraca"]["subtotal_ekuitas"], 2
    )
    admin_fee_line = next(
        (item for item in rep["laba_rugi"]["opex_items"] if item["account_code"] == "6-2300"),
        None,
    )
    assert admin_fee_line is not None
    assert admin_fee_line["total"] == 2500.0
    pos_mandiri = next(
        r for r in rep["neraca"]["rekening_positions"] if r["id"] == mandiri.id
    )
    assert pos_mandiri["outgoing_month"] == 352500.0
    assert pos_mandiri["estimated_balance"] == 4647500.0

    # 9. Verify ExpenseLog entry recorded full details
    logs_res = await client.get(f"/api/v1/expenses/{exp_id}/logs")
    assert logs_res.status_code == 200
    logs = logs_res.json()
    reimb_log = next(l for l in logs if "REIMBURSEMENT_SETTLE" in (l["details"] or ""))
    assert "Bapak Owner" in reimb_log["details"]
    assert "TRF-TAL-001" in reimb_log["details"]
    assert proof_url in reimb_log["details"]


@pytest.mark.asyncio
async def test_talangan_batch_admin_fee_and_edit_details_and_unmark(
    client, admin_cookies, db: AsyncSession
):
    client.cookies.update(admin_cookies)

    bca = BankAccount(
        name="BCA Utama",
        bank_name="BCA",
        account_type="bank",
        account_code="1-1120",
        opening_balance=Decimal("10000000"),
        is_active=True,
        is_default=True,
    )
    mandiri = BankAccount(
        name="Mandiri Kedua",
        bank_name="Mandiri",
        account_type="bank",
        account_code="1-1120",
        opening_balance=Decimal("5000000"),
        is_active=True,
    )
    e1 = Expense(
        expense_date=date(2026, 11, 1),
        item_name="Talangan Item 1",
        total_price=Decimal("100000"),
        pay_status="Lunas",
        is_reimbursement=True,
    )
    e2 = Expense(
        expense_date=date(2026, 11, 1),
        item_name="Talangan Item 2",
        total_price=Decimal("150000"),
        pay_status="Lunas",
        is_reimbursement=True,
    )
    db.add_all([bca, mandiri, e1, e2])
    await db.commit()
    await db.refresh(bca)
    await db.refresh(mandiri)
    await db.refresh(e1)
    await db.refresh(e2)

    # Batch settle on Nov 3 with Rp 6.500 admin fee -> fee must apply ONCE
    res = await client.post(
        "/api/v1/expenses/reimbursements/settle",
        json={
            "expense_ids": [e1.id, e2.id],
            "action": "mark_reimbursed",
            "bank_account_id": bca.id,
            "reimbursed_at": "2026-11-03T10:00:00",
            "reimbursed_by": "Owner A",
            "admin_fee": 6500,
        },
    )
    assert res.status_code == 200
    await db.refresh(e1)
    await db.refresh(e2)
    assert float(e1.reimbursed_admin_fee) == 6500.0
    assert float(e2.reimbursed_admin_fee) == 0.0

    accounts = await list_bank_accounts(db)
    assert next(a for a in accounts if a["id"] == bca.id)["estimated_balance"] == 9743500.0

    # Edit transfer details: switch bank from BCA to Mandiri, move to Nov 8, remove admin_fee
    edit_res = await client.put(
        "/api/v1/expenses/reimbursements/details",
        json={
            "expense_ids": [e1.id, e2.id],
            "bank_account_id": mandiri.id,
            "reimbursed_at": "2026-11-08T16:15:00",
            "reimbursed_by": "Owner B",
            "pay_method": "Transfer",
            "reference_no": "REV-002",
            "admin_fee": 0,
        },
    )
    assert edit_res.status_code == 200

    accounts_edited = await list_bank_accounts(db)
    assert next(a for a in accounts_edited if a["id"] == bca.id)["estimated_balance"] == 10000000.0
    assert next(a for a in accounts_edited if a["id"] == mandiri.id)["estimated_balance"] == 4750000.0

    cf_mandiri = await get_daily_cashflow(
        db,
        start_date=date(2026, 11, 1),
        end_date=date(2026, 11, 10),
        bank_account_id=mandiri.id,
    )
    assert next(r for r in cf_mandiri["daily_rows"] if r["date"] == "2026-11-03")["cash_out"] == 0.0
    assert next(r for r in cf_mandiri["daily_rows"] if r["date"] == "2026-11-08")["cash_out"] == 250000.0

    # Unmark reimbursement -> clears fields, deletes ExpensePayment, restores Mandiri balance
    unmark_res = await client.post(
        "/api/v1/expenses/reimbursements/settle",
        json={"expense_ids": [e1.id, e2.id], "action": "unmark"},
    )
    assert unmark_res.status_code == 200

    accounts_unmarked = await list_bank_accounts(db)
    assert next(a for a in accounts_unmarked if a["id"] == mandiri.id)["estimated_balance"] == 5000000.0

    logs_e1 = (await client.get(f"/api/v1/expenses/{e1.id}/logs")).json()
    joined = " ".join(l["details"] or "" for l in logs_e1)
    assert "REIMBURSEMENT_SETTLE" in joined
    assert "REIMBURSEMENT_UPDATE" in joined
    assert "REIMBURSEMENT_UNMARK" in joined


@pytest.mark.asyncio
async def test_update_expense_reimbursed_fields_and_rbac_guard(
    client, admin_cookies, admin_input_cookies, db: AsyncSession
):
    bank = BankAccount(
        name="BCA Kas",
        bank_name="BCA",
        account_type="bank",
        opening_balance=Decimal("2000000"),
        is_active=True,
        is_default=True,
    )
    exp = Expense(
        expense_date=date(2026, 11, 2),
        item_name="Gas Melon Talangan",
        total_price=Decimal("120000"),
        pay_status="Lunas",
        is_reimbursement=True,
    )
    db.add_all([bank, exp])
    await db.commit()
    await db.refresh(bank)
    await db.refresh(exp)

    # admin_input must get 403 on update details & reimbursed_* PUT
    client.cookies.update(admin_input_cookies)
    forbidden_details = await client.put(
        "/api/v1/expenses/reimbursements/details",
        json={"expense_ids": [exp.id], "reimbursed_by": "Kasir"},
    )
    assert forbidden_details.status_code == 403

    forbidden_put = await client.put(
        f"/api/v1/expenses/{exp.id}",
        json={"reimbursed_by": "Kasir"},
    )
    assert forbidden_put.status_code == 403

    # Admin PUT updates reimbursed_* and syncs ExpensePayment
    client.cookies.update(admin_cookies)
    ok_put = await client.put(
        f"/api/v1/expenses/{exp.id}",
        json={
            "reimbursed_at": "2026-11-06T09:45:00",
            "reimbursed_bank_account_id": bank.id,
            "reimbursed_by": "Owner Put",
            "reimbursed_admin_fee": 1500,
        },
    )
    assert ok_put.status_code == 200
    body = ok_put.json()
    assert body["reimbursed_by"] == "Owner Put"
    assert body["reimbursed_bank_account_id"] == bank.id

    ep_res = await db.execute(
        select(ExpensePayment).where(
            ExpensePayment.expense_id == exp.id,
            ExpensePayment.payment_type == "reimbursement",
        )
    )
    ep = ep_res.scalar_one()
    assert ep.payment_date == date(2026, 11, 6)
    assert ep.bank_account_id == bank.id


@pytest.mark.asyncio
async def test_bank_transfer_crud_syncs_cashflow_balances_accounting_and_audit_logs(
    client, admin_cookies, db: AsyncSession
):
    client.cookies.update(admin_cookies)

    kasir = BankAccount(
        name="Kas Tunai Kasir",
        bank_name="Kasir",
        account_type="cash",
        account_code="1-1110",
        opening_balance=Decimal("4000000"),
        is_active=True,
    )
    bca = BankAccount(
        name="BCA Pusat",
        bank_name="BCA",
        account_type="bank",
        account_code="1-1120",
        opening_balance=Decimal("8000000"),
        is_active=True,
        is_default=True,
    )
    db.add_all([kasir, bca])
    await db.commit()
    await db.refresh(kasir)
    await db.refresh(bca)

    # Upload proof
    up_res = await client.post(
        "/api/v1/transfer-proofs",
        files={"file": ("bukti_setor.png", PNG_1X1, "image/png")},
    )
    assert up_res.status_code == 201
    proof_url = up_res.json()["proof"]["url"]

    # 1. Create bank transfer (Nov 10, 2026)
    create_res = await client.post(
        "/api/v1/bank-transfers",
        json={
            "transfer_date": "2026-11-10",
            "transferred_at": "2026-11-10T09:15:00",
            "from_account_id": kasir.id,
            "to_account_id": bca.id,
            "amount": 1500000,
            "admin_fee": 6500,
            "transfer_type": "setor_tunai",
            "reference_no": "TRF-INT-88",
            "transferred_by": "Finance Ani",
            "proof_url": proof_url,
            "proof_name": "bukti_setor.png",
            "notes": "Setoran harian shift pagi",
        },
    )
    assert create_res.status_code == 201
    tr = create_res.json()["transfer"]
    tr_id = tr["id"]
    assert tr["transferred_by"] == "Finance Ani"
    assert tr["proof_url"] == proof_url
    assert tr["transferred_at"].startswith("2026-11-10T09:15")

    # Verify account balances
    accounts = await list_bank_accounts(db)
    assert next(a for a in accounts if a["id"] == kasir.id)["estimated_balance"] == 2493500.0
    assert next(a for a in accounts if a["id"] == bca.id)["estimated_balance"] == 9500000.0

    # Verify Daily Cashflow per-account & global
    cf_kasir = await get_daily_cashflow(
        db, start_date=date(2026, 11, 1), end_date=date(2026, 11, 15), bank_account_id=kasir.id
    )
    assert cf_kasir["total_transfer_out"] == 1506500.0
    assert cf_kasir["saldo_akhir"] == 2493500.0

    cf_bca = await get_daily_cashflow(
        db, start_date=date(2026, 11, 1), end_date=date(2026, 11, 15), bank_account_id=bca.id
    )
    assert cf_bca["total_transfer_in"] == 1500000.0
    assert cf_bca["saldo_akhir"] == 9500000.0

    cf_all = await get_daily_cashflow(
        db, start_date=date(2026, 11, 1), end_date=date(2026, 11, 15)
    )
    assert cf_all["total_transfer_admin_fee"] == 6500.0
    assert cf_all["saldo_akhir"] == 11993500.0
    assert any(
        m["kind"] == "bank_transfer" and m["id"] == tr_id and m["actor_name"] == "Finance Ani"
        for m in cf_all["recent_mutations"]
    )

    # Verify Accounting Report balance & Biaya Admin Bank 6-2300
    rep = await get_accounting_report(db, 2026, 11)
    assert rep["neraca"]["total_aset"] == round(
        rep["neraca"]["subtotal_kewajiban"] + rep["neraca"]["subtotal_ekuitas"], 2
    )
    admin_fee_line = next(
        i for i in rep["laba_rugi"]["opex_items"] if i["account_code"] == "6-2300"
    )
    assert admin_fee_line["total"] == 6500.0

    # Verify Audit Logs (transfer logs & unified recent logs with expense_id=None)
    tr_logs_res = await client.get(f"/api/v1/bank-transfers/{tr_id}/logs")
    assert tr_logs_res.status_code == 200
    tr_logs = tr_logs_res.json()
    assert len(tr_logs) == 1
    assert tr_logs[0]["action"] == "TRANSFER_CREATE"
    assert tr_logs[0]["entity_type"] == "bank_transfer"
    assert tr_logs[0]["entity_id"] == tr_id
    assert tr_logs[0]["expense_id"] is None

    # 2. Update transfer amount to 2.000.000 & transferred_by to "Owner Budi"
    upd_res = await client.put(
        f"/api/v1/bank-transfers/{tr_id}",
        json={
            "amount": 2000000,
            "transferred_by": "Owner Budi",
            "transfer_date": "2026-11-12",
            "transferred_at": "2026-11-12T11:00:00",
        },
    )
    assert upd_res.status_code == 200
    assert upd_res.json()["transfer"]["amount"] == 2000000.0

    accounts_after_upd = await list_bank_accounts(db)
    assert next(a for a in accounts_after_upd if a["id"] == kasir.id)["estimated_balance"] == 1993500.0
    assert next(a for a in accounts_after_upd if a["id"] == bca.id)["estimated_balance"] == 10000000.0

    # Verify TRANSFER_UPDATE log & unified recent logs
    all_recent = (await client.get("/api/v1/expenses/logs/recent?limit=50")).json()
    actions = [l["action"] for l in all_recent]
    assert "TRANSFER_CREATE" in actions
    assert "TRANSFER_UPDATE" in actions

    # Export logs CSV includes transfer logs cleanly, both ALL and filtered by TRANSFER
    csv_res = await client.get("/api/v1/expenses/logs/export")
    assert csv_res.status_code == 200
    assert "TRANSFER_UPDATE" in csv_res.text

    csv_tr_res = await client.get("/api/v1/expenses/logs/export?action=TRANSFER")
    assert csv_tr_res.status_code == 200
    assert "TRANSFER_CREATE" in csv_tr_res.text
    assert "TRANSFER_UPDATE" in csv_tr_res.text

    # 3. Delete bank transfer -> restores balances & logs TRANSFER_DELETE
    del_res = await client.delete(f"/api/v1/bank-transfers/{tr_id}")
    assert del_res.status_code == 200

    accounts_after_del = await list_bank_accounts(db)
    assert next(a for a in accounts_after_del if a["id"] == kasir.id)["estimated_balance"] == 4000000.0
    assert next(a for a in accounts_after_del if a["id"] == bca.id)["estimated_balance"] == 8000000.0

    transfer_logs_all = (await client.get("/api/v1/bank-transfers/logs")).json()
    assert any(l["action"] == "TRANSFER_DELETE" and l["entity_id"] == tr_id for l in transfer_logs_all)


@pytest.mark.asyncio
async def test_export_csv_reimbursement_filter_and_restore_reimbursed_talangan(
    client, admin_cookies, db: AsyncSession
):
    """Verifikasi filter CSV REIMBURSEMENT dan pemulihan talangan terhapus mempertahankan detail transfer & cashflow."""
    client.cookies.update(admin_cookies)

    bca = BankAccount(
        name="BCA Restore Test",
        bank_name="BCA",
        account_type="bank",
        opening_balance=Decimal("5000000"),
        is_active=True,
        is_default=True,
    )
    db.add(bca)
    await db.commit()
    await db.refresh(bca)

    c_res = await client.post(
        "/api/v1/expenses",
        json={
            "expense_date": "2026-11-04",
            "supplier": "Toko Packing",
            "item_name": "Bubble Wrap Talangan",
            "qty": 2,
            "unit": "Roll",
            "category": "Kemasan",
            "unit_price": 75000,
            "total_price": 150000,
            "pay_method": "Tunai",
            "pay_status": "Lunas",
            "is_reimbursement": True,
        },
    )
    assert c_res.status_code == 201
    exp_id = c_res.json()["id"]

    s_res = await client.post(
        "/api/v1/expenses/reimbursements/settle",
        json={
            "expense_ids": [exp_id],
            "action": "mark_reimbursed",
            "bank_account_id": bca.id,
            "reimbursed_at": "2026-11-07T15:20:00",
            "reimbursed_by": "Owner Restore",
            "reference_no": "TRF-RST-99",
            "admin_fee": 2500,
        },
    )
    assert s_res.status_code == 200

    # Filter CSV dengan action=REIMBURSEMENT wajib menghasilkan log reimbursement
    csv_reimb = await client.get("/api/v1/expenses/logs/export?action=REIMBURSEMENT")
    assert csv_reimb.status_code == 200
    assert "Bubble Wrap Talangan" in csv_reimb.text
    assert "Owner Restore" in csv_reimb.text

    # Hapus expense -> saldo bank kembali penuh 5.000.000
    del_res = await client.delete(f"/api/v1/expenses/{exp_id}")
    assert del_res.status_code == 200
    accs_deleted = await list_bank_accounts(db)
    assert next(a for a in accs_deleted if a["id"] == bca.id)["estimated_balance"] == 5000000.0

    # Cari DELETE log id dan restore
    recent_logs = (await client.get("/api/v1/expenses/logs/recent?limit=20")).json()
    del_log = next(
        l for l in recent_logs if l["action"] == "DELETE" and l["expense_id"] == exp_id
    )
    rst_res = await client.post(f"/api/v1/expenses/logs/{del_log['id']}/restore")
    assert rst_res.status_code == 200
    restored = rst_res.json()

    # Metadata transfer & saldo rekening kembali sinkron
    assert restored["reimbursed_bank_account_id"] == bca.id
    assert restored["reimbursed_by"] == "Owner Restore"
    assert restored["reimbursed_ref"] == "TRF-RST-99"
    assert restored["reimbursed_admin_fee"] == 2500.0
    assert restored["reimbursed_at"].startswith("2026-11-07T15:20")

    accs_restored = await list_bank_accounts(db)
    assert next(a for a in accs_restored if a["id"] == bca.id)["estimated_balance"] == 4847500.0

    cf_restored = await get_daily_cashflow(
        db, start_date=date(2026, 11, 1), end_date=date(2026, 11, 10), bank_account_id=bca.id
    )
    assert cf_restored["total_cash_out"] == 152500.0
    assert next(r for r in cf_restored["daily_rows"] if r["date"] == "2026-11-07")["cash_out"] == 152500.0


def test_alembic_upgrade_and_downgrade_roundtrip_on_temp_sqlite(tmp_path: Path):
    """Verifikasi migrasi Alembic baru dapat upgrade & downgrade bersih di SQLite."""
    db_file = tmp_path / "alembic_roundtrip.db"
    db_url = f"sqlite+aiosqlite:///{db_file}"
    env = os.environ.copy()
    env["DATABASE_URL"] = db_url
    env.setdefault("TELEGRAM_TOKEN", "123456:TEST-TOKEN")
    env.setdefault("SUMOPOD_API_KEY", "sk-test-key")
    env.setdefault("BOT_PASSWORD", "test-password")

    alembic_exe = str(Path(sys.executable).parent / "alembic")
    repo_root = Path(__file__).resolve().parent.parent

    up1 = subprocess.run(
        [alembic_exe, "-x", f"db_url={db_url}", "upgrade", "head"],
        cwd=repo_root,
        env=env,
        capture_output=True,
        text=True,
    )
    assert up1.returncode == 0, f"Alembic upgrade head failed:\n{up1.stdout}\n{up1.stderr}"

    down = subprocess.run(
        [alembic_exe, "-x", f"db_url={db_url}", "downgrade", "6203bc677064"],
        cwd=repo_root,
        env=env,
        capture_output=True,
        text=True,
    )
    assert down.returncode == 0, f"Alembic downgrade failed:\n{down.stdout}\n{down.stderr}"

    up2 = subprocess.run(
        [alembic_exe, "-x", f"db_url={db_url}", "upgrade", "head"],
        cwd=repo_root,
        env=env,
        capture_output=True,
        text=True,
    )
    assert up2.returncode == 0, f"Alembic re-upgrade head failed:\n{up2.stdout}\n{up2.stderr}"
