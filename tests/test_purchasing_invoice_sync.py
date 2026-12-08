"""
tests/test_purchasing_invoice_sync.py — Pengujian lengkap sinkronisasi invoice Purchasing,
OCR kontekstual gambar, lampiran PDF, status Tempo/DP, 3-Way Check Gudang, dan RBAC.
"""
from datetime import date
from decimal import Decimal
import io
from unittest.mock import AsyncMock, patch

from PIL import Image
import pytest
from sqlalchemy import select

from app.models.expense import Expense
from app.models.expense_payment import ExpensePayment
from app.models.invoice_proof import InvoiceProof
from app.models.supplier import Supplier
from app.services import purchase_request_service
from app.services.dashboard_auth_service import SESSION_COOKIE_NAME, create_session_token


def _make_test_jpeg_bytes() -> bytes:
    buf = io.BytesIO()
    img = Image.new("RGB", (120, 80), color=(248, 246, 240))
    img.save(buf, format="JPEG")
    return buf.getvalue()


@pytest.mark.asyncio
async def test_scan_image_invoice_reconciliation_and_proof_retrieval(client, auth_cookies, db):
    client.cookies.update(auth_cookies)

    sup = Supplier(name="Toko Bahan Makmur", phone="08123456", is_active=True)
    db.add(sup)
    await db.commit()
    await db.refresh(sup)

    req = await purchase_request_service.create_purchase_request(
        db,
        title="Belanja Bahan Roti",
        items=[
            {"item_name": "Tepung Cakra", "qty": 5, "unit": "Sak", "estimated_price": 120000},
            {"item_name": "Ragi Instant", "qty": 2, "unit": "Pack", "estimated_price": 30000},
        ],
    )
    await purchase_request_service.approve_purchase_request(db, req.id, reviewer_name="Owner")
    for it in req.items:
        await purchase_request_service.update_item_supplier(
            db, it.id, supplier_id=sup.id, supplier_name=sup.name
        )

    po_item_tepung = req.items[0]
    po_item_ragi = req.items[1]

    fake_ai_result = {
        "items": [
            {
                "tanggal": "2026-12-08",
                "barang": "TPG CAKRA KEMBAR 25KG",
                "qty": 4,
                "satuan": "Sak",
                "kategori": "Bahan Kue",
                "harga_satuan": 125000,
                "ongkir": 15000,
                "tax": 0,
                "biaya_lainnya": 0,
                "diskon": 0,
                "total_harga": 515000,
                "toko_supplier": "Toko Bahan Makmur",
                "metode_bayar": "Transfer",
                "status_pembayaran": "Belum Lunas",
                "jatuh_tempo": "2026-12-22",
                "no_invoice": "INV-2026-991",
                "matched_po_item_id": po_item_tepung.id,
                "match_note": "Cocok dengan Tepung Cakra",
            },
            {
                "tanggal": "2026-12-08",
                "barang": "Plastik Packing",
                "qty": 1,
                "satuan": "Pack",
                "kategori": "Kemasan",
                "harga_satuan": 10000,
                "ongkir": 0,
                "tax": 0,
                "biaya_lainnya": 0,
                "diskon": 0,
                "total_harga": 10000,
                "toko_supplier": "Toko Bahan Makmur",
                "metode_bayar": "Transfer",
                "status_pembayaran": "Belum Lunas",
                "jatuh_tempo": "2026-12-22",
                "no_invoice": "INV-2026-991",
                "matched_po_item_id": None,
            },
        ]
    }

    with patch("app.services.ai_service.call_ai_invoice_for_po", AsyncMock(return_value=fake_ai_result)):
        res = await client.post(
            "/api/v1/requests/purchasing/scan-invoice",
            data={
                "item_ids": f"{po_item_tepung.id},{po_item_ragi.id}",
                "supplier_name": sup.name,
            },
            files={"file": ("nota_makmur.jpg", _make_test_jpeg_bytes(), "image/jpeg")},
        )

    assert res.status_code == 200
    body = res.json()
    assert body["ok"] is True
    assert body["ocr_ok"] is True
    assert body["ocr_skipped"] is False
    assert body["invoice_meta"]["invoice_number"] == "INV-2026-991"
    assert body["invoice_meta"]["pay_status"] == "Belum Lunas"
    assert body["invoice_meta"]["due_date"] == "2026-12-22"

    assert len(body["matched_items"]) == 1
    assert body["matched_items"][0]["po_item"]["po_item_id"] == po_item_tepung.id
    assert body["matched_items"][0]["sync_status"] == "QTY_DIFF"
    assert body["matched_items"][0]["qty_diff"] == -1.0

    assert len(body["missing_po_items"]) == 1
    assert body["missing_po_items"][0]["po_item_id"] == po_item_ragi.id

    assert len(body["extra_invoice_items"]) == 1
    assert body["extra_invoice_items"][0]["item_name"] == "Plastik Packing"

    # Pastikan file proof tersimpan dan bisa diambil via endpoint
    proof_url = body["proof"]["url"]
    get_proof = await client.get(proof_url.replace("/api/v1", "/api/v1"))
    assert get_proof.status_code == 200
    assert get_proof.headers["content-type"].startswith("image/")


@pytest.mark.asyncio
async def test_scan_pdf_invoice_skips_ocr_and_prefills_po(client, auth_cookies, db):
    client.cookies.update(auth_cookies)

    req = await purchase_request_service.create_purchase_request(
        db,
        title="Belanja Faktur PDF",
        items=[{"item_name": "Gula Halus", "qty": 3, "unit": "Kg", "estimated_price": 20000}],
    )
    await purchase_request_service.approve_purchase_request(db, req.id, reviewer_name="Owner")
    po_item = req.items[0]

    mock_ai = AsyncMock()
    pdf_bytes = b"%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF"
    with patch("app.services.ai_service.call_ai_invoice_for_po", mock_ai):
        res = await client.post(
            "/api/v1/requests/purchasing/scan-invoice",
            data={"item_ids": str(po_item.id)},
            files={"file": ("faktur_supplier.pdf", pdf_bytes, "application/pdf")},
        )

    assert res.status_code == 200
    body = res.json()
    assert not mock_ai.called
    assert body["ocr_skipped"] is True
    assert body["proof"]["is_pdf"] is True
    assert len(body["matched_items"]) == 1
    assert body["matched_items"][0]["sync_status"] == "MANUAL_PDF"

    proof_fetch = await client.get(body["proof"]["url"])
    assert proof_fetch.status_code == 200
    assert proof_fetch.headers["content-type"] == "application/pdf"
    assert proof_fetch.content == pdf_bytes


@pytest.mark.asyncio
async def test_confirm_multi_request_tempo_invoice_and_missing_item_stays_pending(client, auth_cookies, db):
    client.cookies.update(auth_cookies)

    sup = Supplier(name="CV Jaya Abadi", is_active=True)
    db.add(sup)
    await db.commit()
    await db.refresh(sup)

    req1 = await purchase_request_service.create_purchase_request(
        db,
        title="Request 1",
        items=[{"item_name": "Butter Anchor", "qty": 5, "unit": "Pcs", "estimated_price": 45000}],
    )
    req2 = await purchase_request_service.create_purchase_request(
        db,
        title="Request 2",
        items=[
            {"item_name": "Keju Cheddar", "qty": 3, "unit": "Box", "estimated_price": 50000},
            {"item_name": "Susu UHT", "qty": 10, "unit": "Liter", "estimated_price": 18000},
        ],
    )
    await purchase_request_service.approve_purchase_request(db, req1.id, reviewer_name="Owner")
    await purchase_request_service.approve_purchase_request(db, req2.id, reviewer_name="Owner")

    it1 = req1.items[0]
    it2 = req2.items[0]
    it3 = req2.items[1]
    for it in (it1, it2, it3):
        await purchase_request_service.update_item_supplier(
            db, it.id, supplier_id=sup.id, supplier_name=sup.name
        )

    proof = InvoiceProof(
        filename="inv_jaya.jpg",
        content_type="image/jpeg",
        file_size=len(_make_test_jpeg_bytes()),
        data=_make_test_jpeg_bytes(),
        uploaded_by="dashboard:purchasing",
    )
    db.add(proof)
    await db.commit()
    await db.refresh(proof)

    confirm_res = await client.post(
        "/api/v1/requests/purchasing/confirm-order-with-invoice",
        json={
            "invoice_proof_id": proof.id,
            "expense_date": date.today().isoformat(),
            "invoice_number": "INV-JAYA-777",
            "supplier_id": sup.id,
            "supplier_name": sup.name,
            "pay_method": "Transfer",
            "pay_status": "Belum Lunas",
            "due_date": "2026-12-30",
            "paid_amount": 0,
            "notes": "Order mingguan",
            "matched_items": [
                {
                    "po_item_id": it1.id,
                    "include": True,
                    "item_name": "Butter Anchor",
                    "qty": 5,
                    "unit": "Pcs",
                    "category": "Bahan Kue",
                    "unit_price": 46000,
                    "total_price": 230000,
                },
                {
                    "po_item_id": it2.id,
                    "include": True,
                    "item_name": "Keju Cheddar",
                    "qty": 3,
                    "unit": "Box",
                    "category": "Bahan Kue",
                    "unit_price": 52000,
                    "total_price": 156000,
                },
                {
                    "po_item_id": it3.id,
                    "include": False,
                    "item_name": "Susu UHT",
                    "qty": 10,
                    "unit": "Liter",
                    "category": "Bahan Kue",
                    "unit_price": 18000,
                    "total_price": 180000,
                },
            ],
            "extra_items": [],
        },
    )
    assert confirm_res.status_code == 200
    cdata = confirm_res.json()
    assert cdata["updated_items_count"] == 2
    assert cdata["created_expenses_count"] == 2

    # Verifikasi Expense berbagi invoice_group_id, berstatus Tempo, dan tertaut ke REQ-...
    exp_rows = (
        await db.execute(select(Expense).where(Expense.id.in_(cdata["created_expense_ids"])))
    ).scalars().all()
    assert len(exp_rows) == 2
    assert exp_rows[0].invoice_group_id is not None
    assert exp_rows[0].invoice_group_id == exp_rows[1].invoice_group_id
    assert all(e.pay_status == "Belum Lunas" and e.due_date == "2026-12-30" for e in exp_rows)
    assert {e.purchase_request_id for e in exp_rows} == {req1.id, req2.id}

    # Item ke-3 yang tidak dicentang tetap PENDING & belum INVOICED
    fresh_req2 = await purchase_request_service.get_purchase_request_by_id(db, req2.id)
    fresh_it3 = next(i for i in fresh_req2.items if i.id == it3.id)
    assert fresh_it3.order_status == "PENDING"
    assert fresh_it3.invoice_status == "PENDING"
    assert fresh_req2.status == "PARTIAL_ORDERED"

    # Cek masuk unpaid summary
    unpaid_res = await client.get("/api/v1/expenses/unpaid/summary")
    assert unpaid_res.status_code == 200
    assert unpaid_res.json()["total_unpaid_nominal"] >= 386000


@pytest.mark.asyncio
async def test_waiting_invoice_warehouse_no_auto_expense_then_invoice_fulfills(client, db):
    sup = Supplier(name="Toko Susulan", is_active=True)
    db.add(sup)
    await db.commit()
    await db.refresh(sup)

    req = await purchase_request_service.create_purchase_request(
        db,
        title="Order Nota Ikut Barang",
        items=[{"item_name": "Coklat Blok", "qty": 10, "unit": "Kg", "estimated_price": 50000}],
    )
    await purchase_request_service.approve_purchase_request(db, req.id, reviewer_name="Owner")
    po_item = req.items[0]
    await purchase_request_service.update_item_supplier(
        db, po_item.id, supplier_id=sup.id, supplier_name=sup.name, estimated_price=50000
    )

    # 1. Purchasing tandai ORDERED (nota menyusul)
    client.cookies.set(SESSION_COOKIE_NAME, create_session_token(role="purchasing"))
    ord_res = await client.post(
        "/api/v1/requests/purchasing/mark-ordered",
        json={"item_ids": [po_item.id]},
    )
    assert ord_res.status_code == 200

    # Item masih tampil di /purchasing/orders dengan status WAITING_INVOICE
    orders_res = await client.get("/api/v1/requests/purchasing/orders")
    assert orders_res.status_code == 200
    flat_orders = [it for grp in orders_res.json() for it in grp["items"]]
    matched_order = next(it for it in flat_orders if it["id"] == po_item.id)
    assert matched_order["invoice_status"] == "WAITING_INVOICE"

    # 2. Gudang cek fisik datang 8 Kg (kurang dari 10 Kg) -> TIDAK BOLEH buat Expense estimasi
    client.cookies.set(SESSION_COOKIE_NAME, create_session_token(role="warehouse"))
    recv_res = await client.post(
        f"/api/v1/requests/warehouse/items/{po_item.id}/receive",
        json={"qty_received": 8, "received_by": "Staf Gudang", "receiving_notes": "Kurang 2 kg"},
    )
    assert recv_res.status_code == 200
    assert recv_res.json()["receiving_status"] == "KURANG"

    expenses_count = len((await db.execute(select(Expense))).scalars().all())
    assert expenses_count == 0

    # Request baru RECEIVED dan BELUM bisa di-fulfill tanpa invoice
    fresh_req = await purchase_request_service.get_purchase_request_by_id(db, req.id)
    assert fresh_req.status == "RECEIVED"

    client.cookies.set(SESSION_COOKIE_NAME, create_session_token(role="purchasing"))
    bad_fulfill = await client.post(f"/api/v1/requests/{req.id}/fulfill")
    assert bad_fulfill.status_code == 400

    # Role gudang/staff ditolak jika mencoba upload/konfirmasi invoice purchasing
    proof = InvoiceProof(
        filename="nota_susulan.jpg",
        content_type="image/jpeg",
        file_size=len(_make_test_jpeg_bytes()),
        data=_make_test_jpeg_bytes(),
        uploaded_by="dashboard:purchasing",
    )
    db.add(proof)
    await db.commit()
    await db.refresh(proof)

    client.cookies.set(SESSION_COOKIE_NAME, create_session_token(role="warehouse"))
    forbidden_res = await client.post(
        "/api/v1/requests/purchasing/confirm-order-with-invoice",
        json={
            "invoice_proof_id": proof.id,
            "expense_date": date.today().isoformat(),
            "invoice_number": "INV-SUSUL-01",
            "supplier_id": sup.id,
            "supplier_name": sup.name,
            "pay_method": "Transfer",
            "pay_status": "Lunas",
            "due_date": "-",
            "paid_amount": 550000,
            "notes": "-",
            "matched_items": [
                {
                    "po_item_id": po_item.id,
                    "include": True,
                    "item_name": "Coklat Blok",
                    "qty": 10,
                    "unit": "Kg",
                    "category": "Bahan Kue",
                    "unit_price": 55000,
                    "total_price": 550000,
                }
            ],
            "extra_items": [],
        },
    )
    assert forbidden_res.status_code == 403

    # 3. Purchasing unggah & konfirmasi invoice dengan skema DP 50% -> auto-FULFILLED + 3-Way Check variance
    client.cookies.set(SESSION_COOKIE_NAME, create_session_token(role="purchasing"))
    ok_res = await client.post(
        "/api/v1/requests/purchasing/confirm-order-with-invoice",
        json={
            "invoice_proof_id": proof.id,
            "expense_date": date.today().isoformat(),
            "invoice_number": "INV-SUSUL-01",
            "supplier_id": sup.id,
            "supplier_name": sup.name,
            "pay_method": "Transfer",
            "pay_status": "DP / Sebagian",
            "due_date": "2026-12-25",
            "paid_amount": 275000,
            "dp_type": "percent",
            "dp_percent": 50,
            "notes": "DP 50% setelah barang datang",
            "matched_items": [
                {
                    "po_item_id": po_item.id,
                    "include": True,
                    "item_name": "Coklat Blok",
                    "qty": 10,
                    "unit": "Kg",
                    "category": "Bahan Kue",
                    "unit_price": 55000,
                    "total_price": 550000,
                }
            ],
            "extra_items": [],
        },
    )
    assert ok_res.status_code == 200
    exp_id = ok_res.json()["created_expense_ids"][0]

    # Cek Expense & ExpensePayment DP terbuat
    exp_obj = await db.get(Expense, exp_id)
    assert exp_obj is not None
    assert exp_obj.pay_status == "DP / Sebagian"
    assert float(exp_obj.paid_amount) == 275000.0
    pmts = (
        await db.execute(select(ExpensePayment).where(ExpensePayment.expense_id == exp_id))
    ).scalars().all()
    assert len(pmts) == 1
    assert pmts[0].payment_type == "dp"

    # Cek Request menjadi FULFILLED otomatis karena Gudang + Invoice sudah lengkap,
    # serta 3-Way Check menampilkan selisih fisik (8) vs invoice (10) = -2.0
    detail_res = await client.get(f"/api/v1/requests/{req.id}")
    assert detail_res.status_code == 200
    detail_data = detail_res.json()
    assert detail_data["status"] == "FULFILLED"
    assert detail_data["items"][0]["invoice_status"] == "INVOICED"
    assert detail_data["items"][0]["invoice_qty_variance"] == -2.0


@pytest.mark.asyncio
async def test_auto_match_prefers_explicit_request_number_and_avoids_premature_fulfill(db):
    req_old = await purchase_request_service.create_purchase_request(
        db,
        title="Request Lama",
        items=[{"item_name": "Gula Pasir", "qty": 5, "unit": "Kg"}],
    )
    req_target = await purchase_request_service.create_purchase_request(
        db,
        title="Request Target",
        items=[
            {"item_name": "Gula Pasir", "qty": 4, "unit": "Kg"},
            {"item_name": "Telur Ayam", "qty": 2, "unit": "Tray"},
        ],
    )
    await purchase_request_service.approve_purchase_request(db, req_old.id, reviewer_name="Owner")
    await purchase_request_service.approve_purchase_request(db, req_target.id, reviewer_name="Owner")

    exp = Expense(
        expense_date=date.today(),
        supplier="Toko Sembako",
        item_name="Gula Pasir",
        qty=Decimal("4"),
        unit="Kg",
        unit_price=Decimal("17000"),
        total_price=Decimal("68000"),
        pay_status="Lunas",
        notes=f"Belanja {req_target.request_number}",
    )
    db.add(exp)
    await db.commit()
    await db.refresh(exp)

    matched = await purchase_request_service.auto_match_and_fulfill(db, exp)
    assert [r.id for r in matched] == [req_target.id]

    fresh_old = await purchase_request_service.get_purchase_request_by_id(db, req_old.id)
    fresh_target = await purchase_request_service.get_purchase_request_by_id(db, req_target.id)
    assert fresh_old.items[0].expense_id is None
    assert fresh_target.items[0].expense_id == exp.id
    # Item kedua (Telur Ayam) belum berinvoice -> header BELUM menjadi FULFILLED
    assert fresh_target.status != "FULFILLED"
