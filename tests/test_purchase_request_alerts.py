"""
tests/test_purchase_request_alerts.py — Unit test untuk notifikasi Telegram Request Belanja & Konfigurasi Role
"""
from datetime import date, datetime
from decimal import Decimal
from unittest.mock import AsyncMock, patch
import pytest
from httpx import AsyncClient, ASGITransport

from app.config import settings
from app.main import app
from app.models.purchase_request import PurchaseRequest, PurchaseRequestItem
from app.services import purchase_request_alert_service as alert_svc
from app.services.purchase_request_service import (
    create_purchase_request,
    mark_items_as_ordered,
    receive_warehouse_item,
)


@pytest.mark.asyncio
async def test_get_target_chat_and_thread():
    with patch.object(settings, "request_belanja_chat_id", "-100999888"), \
         patch.object(settings, "request_belanja_thread_id", 88):
        chat_id, thread_id = alert_svc.get_target_chat_and_thread()
        assert chat_id == -100999888
        assert thread_id == 88

    # Fallback ke report chat & thread jika request belanja kosong
    with patch.object(settings, "request_belanja_chat_id", None), \
         patch.object(settings, "request_belanja_thread_id", None), \
         patch.object(settings, "report_chat_id", "-100123456"), \
         patch.object(settings, "report_thread_id", 7):
        chat_id, thread_id = alert_svc.get_target_chat_and_thread()
        assert chat_id == -100123456
        assert thread_id == 7


@pytest.mark.asyncio
async def test_notify_new_purchase_request():
    mock_send = AsyncMock(return_value={"ok": True, "result": {"message_id": 11}})
    with patch("app.bot.telegram_client.send_message", mock_send), \
         patch.object(settings, "admin_telegram_ids", ""), \
         patch.object(settings, "dashboard_pin_chat_id", ""), \
         patch.object(settings, "request_belanja_chat_id", "-100123456"), \
         patch.object(settings, "request_belanja_thread_id", 42):

        req = PurchaseRequest(
            id=10,
            request_number="REQ-20261101-010",
            title="Belanja Bahan Cake",
            requester_name="Budi",
            urgency="URGENT",
            notes="Untuk pesanan wedding cake",
            request_date=date(2026, 11, 1),
            items=[
                PurchaseRequestItem(
                    id=1,
                    item_name="Tepung Terigu",
                    qty=Decimal("5"),
                    unit="Sak",
                    estimated_price=Decimal("150000"),
                    supplier_name="Toko Bahan",
                )
            ],
        )

        await alert_svc.notify_new_purchase_request(req)

        assert mock_send.called
        kwargs = mock_send.call_args.kwargs
        assert kwargs["chat_id"] == -100123456
        assert kwargs["thread_id"] == 42
        text = kwargs["text"]
        assert "BUTUH APPROVAL OWNER" in text
        assert "REQ-20261101-010" in text
        assert "Budi" in text
        assert "URGENT" in text
        assert "Tepung Terigu" in text
        assert "750.000" in text  # 5 * 150.000
        kb_data = [btn.get("callback_data") for row in kwargs["reply_markup"]["inline_keyboard"] for btn in row]
        assert f"req_app:{req.id}" in kb_data
        assert f"req_rej:{req.id}" in kb_data

    # Bila ADMIN_TELEGRAM_IDS terkonfigurasi -> terkirim langsung ke Telegram Owner dulu
    mock_send_owner = AsyncMock(return_value={"ok": True, "result": {"message_id": 22}})
    with patch("app.bot.telegram_client.send_message", mock_send_owner), \
         patch.object(settings, "admin_telegram_ids", "777001, 777002"), \
         patch.object(settings, "request_belanja_chat_id", "-100123456"), \
         patch.object(settings, "request_belanja_thread_id", 42):

        refs = await alert_svc.notify_new_purchase_request(req)
        assert mock_send_owner.call_count == 2
        sent_chats = {c.kwargs["chat_id"] for c in mock_send_owner.call_args_list}
        assert sent_chats == {777001, 777002}
        assert len(refs) == 2


@pytest.mark.asyncio
async def test_notify_purchasing_ordered():
    mock_send = AsyncMock(return_value={"ok": True})
    with patch("app.bot.telegram_client.send_message", mock_send), \
         patch.object(settings, "request_belanja_chat_id", "-100123456"), \
         patch.object(settings, "request_belanja_thread_id", 42):

        item = PurchaseRequestItem(
            id=5,
            request_id=10,
            item_name="Mentega Wijsman",
            qty=Decimal("2"),
            unit="Kaleng",
            supplier_name="CV Sumber Pangan",
        )

        await alert_svc.notify_purchasing_ordered([item], supplier_name="CV Sumber Pangan", actor="Dewi Purchasing")

        assert mock_send.called
        kwargs = mock_send.call_args.kwargs
        text = kwargs["text"]
        assert "DIPESAN" in text
        assert "Dewi Purchasing" in text
        assert "CV Sumber Pangan" in text
        assert "Mentega Wijsman" in text


@pytest.mark.asyncio
async def test_notify_warehouse_received():
    mock_send = AsyncMock(return_value={"ok": True})
    with patch("app.bot.telegram_client.send_message", mock_send), \
         patch.object(settings, "request_belanja_chat_id", "-100123456"), \
         patch.object(settings, "request_belanja_thread_id", 42):

        item = PurchaseRequestItem(
            id=5,
            request_id=10,
            item_name="Mentega Wijsman",
            qty=Decimal("2"),
            qty_received=Decimal("2"),
            unit="Kaleng",
            receiving_status="SESUAI",
            expired_date=date(2027, 5, 20),
            receiving_notes="Kaleng mulus dan segel utuh",
            supplier_name="CV Sumber Pangan",
        )

        await alert_svc.notify_warehouse_received(item, actor="Agus Gudang")

        assert mock_send.called
        kwargs = mock_send.call_args.kwargs
        text = kwargs["text"]
        assert "CEK BARANG GUDANG" in text
        assert "Agus Gudang" in text
        assert "Mentega Wijsman" in text
        assert "SESUAI" in text
        assert "20/05/2027" in text
        assert "Kaleng mulus dan segel utuh" in text


@pytest.mark.asyncio
async def test_alert_failure_does_not_raise():
    # Menguji jika Telegram melempar exception, service tidak crash
    mock_send = AsyncMock(side_effect=Exception("Telegram connection timed out"))
    with patch("app.bot.telegram_client.send_message", mock_send), \
         patch.object(settings, "request_belanja_chat_id", "-100123456"):

        req = PurchaseRequest(
            id=1,
            request_number="REQ-1",
            title="Test",
            requester_name="Staff",
            items=[],
        )
        # Should catch and not raise
        await alert_svc.notify_new_purchase_request(req)


@pytest.mark.asyncio
async def test_purchase_request_service_integration_triggers_alerts(db):
    mock_new_req = AsyncMock()
    mock_ordered = AsyncMock()
    mock_received = AsyncMock()

    with patch("app.services.purchase_request_alert_service.notify_new_purchase_request", mock_new_req), \
         patch("app.services.purchase_request_alert_service.notify_purchasing_ordered", mock_ordered), \
         patch("app.services.purchase_request_alert_service.notify_warehouse_received", mock_received):

        # 1. Staf create request
        req = await create_purchase_request(
            db=db,
            title="Test Belanja Alert",
            requester_name="Staf Dapur",
            items=[{"item_name": "Gula Pasir", "qty": 10, "unit": "Kg", "estimated_price": 17000}],
        )
        assert mock_new_req.called

        # 2. Purchasing mark as ordered
        item_id = req.items[0].id
        await mark_items_as_ordered(db, [item_id], actor="Purchasing")
        assert mock_ordered.called

        # 3. Warehouse receive item
        await receive_warehouse_item(
            db,
            item_id=item_id,
            qty_received=10,
            expired_date=date(2027, 1, 1),
            received_by="Gudang",
            receiving_notes="Kondisi bagus",
        )
        assert mock_received.called


@pytest.mark.asyncio
async def test_system_config_role_passwords_and_telegram_topic(client, auth_cookies):
    client.cookies.update(auth_cookies)

    # Test update system config through API
    update_data = {
        "purchasing_password": "new_purchasing_pw",
        "warehouse_password": "new_warehouse_pw",
        "staff_password": "new_staff_pw",
        "request_belanja_thread_id": 99,
        "request_belanja_chat_id": "-100888777",
    }
    res = await client.put("/api/v1/config", json=update_data)
    assert res.status_code == 200
    data = res.json()
    assert data.get("ok") is True

    # Verify settings updated in runtime
    assert settings.purchasing_password == "new_purchasing_pw"
    assert settings.warehouse_password == "new_warehouse_pw"
    assert settings.staff_password == "new_staff_pw"
    assert settings.request_belanja_thread_id == 99
    assert settings.request_belanja_chat_id == "-100888777"

    # Verify get system config (secrets tidak dikembalikan dalam bentuk plaintext)
    get_res = await client.get("/api/v1/config")
    assert get_res.status_code == 200
    get_data = get_res.json()
    assert "purchasing_password" not in get_data
    assert "warehouse_password" not in get_data
    assert "staff_password" not in get_data
    assert get_data["purchasing_password_configured"] is True
    assert get_data["warehouse_password_configured"] is True
    assert get_data["staff_password_configured"] is True
    assert get_data["request_belanja_thread_id"] == 99
    assert get_data["request_belanja_chat_id"] == "-100888777"


@pytest.mark.asyncio
async def test_notify_approval_and_rejection():
    sent: list[dict] = []
    edited: list[dict] = []

    async def fake_send(chat_id, text, thread_id=None, reply_markup=None, parse_mode="Markdown"):
        sent.append({"chat_id": chat_id, "thread_id": thread_id, "text": text, "reply_markup": reply_markup})
        return {"ok": True, "result": {"message_id": 500 + len(sent)}}

    async def fake_edit(chat_id, message_id, text, reply_markup=None, parse_mode="Markdown"):
        edited.append({"chat_id": chat_id, "message_id": message_id, "text": text, "reply_markup": reply_markup})
        return {"ok": True}

    with patch("app.bot.telegram_client.send_message", fake_send), \
         patch("app.bot.telegram_client.edit_message", fake_edit), \
         patch.object(settings, "admin_telegram_ids", "999001"), \
         patch.object(settings, "request_belanja_chat_id", "-100123456"), \
         patch.object(settings, "request_belanja_thread_id", 42):

        req = PurchaseRequest(
            id=15,
            request_number="REQ-20261117-015",
            title="Belanja Harian",
            requester_name="Sari",
            urgency="URGENT",
            status="APPROVED",
            reviewer_name="Owner",
            reject_reason="Stok di gudang masih cukup",
            items=[
                PurchaseRequestItem(
                    id=21,
                    item_name="Coklat Bubuk",
                    qty=Decimal("3"),
                    unit="Kg",
                )
            ],
        )

        await alert_svc.notify_purchase_request_approved(req, actor="Owner")
        assert len(sent) == 1
        assert sent[0]["chat_id"] == -100123456
        assert sent[0]["thread_id"] == 42
        approved_text = sent[0]["text"]
        assert "REQ-20261117-015" in approved_text
        assert "Owner" in approved_text
        assert "Coklat Bubuk" in approved_text

        req_rej = PurchaseRequest(
            id=16,
            request_number="REQ-20261117-016",
            title="Belanja Harian Tolak",
            requester_name="Sari",
            status="REJECTED",
            reject_reason="Stok di gudang masih cukup",
            items=[
                PurchaseRequestItem(
                    id=22,
                    item_name="Coklat Bubuk",
                    qty=Decimal("3"),
                    unit="Kg",
                )
            ],
        )
        await alert_svc.notify_purchase_request_rejected(req_rej, actor="Owner")
        assert sent[-1]["chat_id"] == 999001
        rejected_text = sent[-1]["text"]
        assert "DITOLAK" in rejected_text
        assert "Stok di gudang masih cukup" in rejected_text


@pytest.mark.asyncio
async def test_notify_purchasing_and_fulfill_activities():
    sent: list[dict] = []
    edited: list[dict] = []

    async def fake_send(chat_id, text, thread_id=None, reply_markup=None, parse_mode="Markdown"):
        sent.append({"chat_id": chat_id, "thread_id": thread_id, "text": text})
        return {"ok": True, "result": {"message_id": 700 + len(sent)}}

    async def fake_edit(chat_id, message_id, text, reply_markup=None, parse_mode="Markdown"):
        edited.append({"chat_id": chat_id, "message_id": message_id, "text": text})
        return {"ok": True}

    with patch("app.bot.telegram_client.send_message", fake_send), \
         patch("app.bot.telegram_client.edit_message", fake_edit), \
         patch.object(settings, "request_belanja_chat_id", "-100123456"), \
         patch.object(settings, "request_belanja_thread_id", 42):

        req = PurchaseRequest(
            id=18,
            request_number="REQ-20261117-018",
            title="Belanja Dapur",
            requester_name="Rina",
            status="APPROVED",
            topic_tg_chat_id=-100123456,
            topic_tg_thread_id=42,
            topic_tg_message_id=701,
            items=[
                PurchaseRequestItem(
                    id=31,
                    request_id=18,
                    item_name="Keju Cheddar",
                    qty=Decimal("4"),
                    unit="Block",
                    supplier_name="Toko Bahan Kue Jaya",
                    estimated_price=Decimal("45000"),
                )
            ],
        )
        item = req.items[0]
        item.request = req

        await alert_svc.notify_purchasing_supplier_assigned(item, actor="Dewi Purchasing")
        assert "Supplier diset" in edited[-1]["text"]
        assert "Toko Bahan Kue Jaya" in edited[-1]["text"]

        await alert_svc.notify_purchasing_item_updated(item, actor="Dewi Purchasing")
        assert "Item dikoreksi" in edited[-1]["text"]

        await alert_svc.notify_purchasing_item_added(item, actor="Dewi Purchasing")
        assert "Tambahan barang susulan" in edited[-1]["text"]

        item.order_status = "CANCELLED"
        item.notes = "[DIBATALKAN: Kosong]"
        await alert_svc.notify_purchasing_item_cancelled(item, reason="Kosong", actor="Dewi Purchasing")
        assert "Dibatalkan" in edited[-1]["text"]
        assert "Kosong" in edited[-1]["text"]

        req.status = "FULFILLED"
        await alert_svc.notify_purchase_request_fulfilled(req, actor="Purchasing", source_note="Selesai")
        assert "SELESAI" in edited[-1]["text"]
        assert "REQ-20261117-018" in edited[-1]["text"]


@pytest.mark.asyncio
async def test_full_purchase_request_lifecycle_alerts_via_api(client, auth_cookies, db):
    from app.models.supplier import Supplier
    from app.bot import callbacks as cb_mod

    client.cookies.update(auth_cookies)
    sup = Supplier(name="Toko Supplier Resmi", is_active=True)
    db.add(sup)
    await db.commit()
    await db.refresh(sup)

    sent_messages: list[dict] = []
    edited_messages: list[dict] = []

    async def fake_send_message(chat_id, text, thread_id=None, reply_markup=None, parse_mode="Markdown"):
        msg_id = 1000 + len(sent_messages) + 1
        sent_messages.append({
            "message_id": msg_id,
            "chat_id": chat_id,
            "thread_id": thread_id,
            "text": text,
            "reply_markup": reply_markup,
        })
        return {"ok": True, "result": {"message_id": msg_id}}

    async def fake_edit_message(chat_id, message_id, text, reply_markup=None, parse_mode="Markdown"):
        edited_messages.append({
            "chat_id": chat_id,
            "message_id": message_id,
            "text": text,
            "reply_markup": reply_markup,
        })
        return {"ok": True}

    async def fake_answer(cb_id, text=""):
        return None

    with patch("app.bot.telegram_client.send_message", fake_send_message), \
         patch("app.bot.telegram_client.edit_message", fake_edit_message), \
         patch.object(cb_mod.tg, "answer_callback_query", fake_answer), \
         patch.object(settings, "admin_telegram_ids", "999888"), \
         patch.object(settings, "request_belanja_chat_id", "-100123456"), \
         patch.object(settings, "request_belanja_thread_id", 4947), \
         patch.object(settings, "dashboard_url", "https://dash.example.com/app"):

        # 1. Pengajuan belanja -> masuk ke Telegram Owner untuk approval (BELUM ke Topic)
        create_res = await client.post(
            "/api/v1/requests",
            json={
                "title": "Belanja Mingguan",
                "urgency": "URGENT",
                "requester_name": "Chef Budi",
                "items": [
                    {"item_name": "Tepung Terigu", "qty": 5, "unit": "Kg", "estimated_price": 15000}
                ],
            },
        )
        assert create_res.status_code == 201
        req_id = create_res.json()["id"]
        item_id = create_res.json()["items"][0]["id"]

        assert len(sent_messages) == 1
        assert sent_messages[0]["chat_id"] == 999888
        assert sent_messages[0]["thread_id"] is None
        owner_msg_id = sent_messages[0]["message_id"]
        owner_kb = sent_messages[0]["reply_markup"]["inline_keyboard"]
        owner_urls = [b.get("url") for row in owner_kb for b in row if b.get("url")]
        assert any(f"request_id={req_id}" in u for u in owner_urls)

        # 2. Edit pengajuan saat PENDING -> update pesan Owner in-place
        patch_res = await client.patch(
            f"/api/v1/requests/{req_id}",
            json={"notes": "Untuk produksi weekend"},
        )
        assert patch_res.status_code == 200
        assert edited_messages[-1]["chat_id"] == 999888
        assert edited_messages[-1]["message_id"] == owner_msg_id
        assert "Untuk produksi weekend" in edited_messages[-1]["text"]

        # 3. Approval belanja -> update pesan Owner jadi Disetujui + kirim pesan ke Topic Khusus Request Belanja
        app_res = await client.post(f"/api/v1/requests/{req_id}/approve")
        assert app_res.status_code == 200
        assert len(sent_messages) == 2
        topic_msg = sent_messages[1]
        assert topic_msg["chat_id"] == -100123456
        assert topic_msg["thread_id"] == 4947
        topic_msg_id = topic_msg["message_id"]
        assert "Tepung Terigu" in topic_msg["text"]
        topic_urls = [b.get("url") for row in topic_msg["reply_markup"]["inline_keyboard"] for b in row if b.get("url")]
        topic_cbs = [b.get("callback_data") for row in topic_msg["reply_markup"]["inline_keyboard"] for b in row if b.get("callback_data")]
        assert any(f"/purchasing?request_id={req_id}" in u for u in topic_urls)
        assert f"req_ord:{req_id}" in topic_cbs

        # 4. Purchasing: assign supplier, koreksi item, tambah susulan (batch), cancel item -> seluruhnya EDIT pesan Topic yang sama
        assign_res = await client.post(
            f"/api/v1/requests/purchasing/items/{item_id}/assign-supplier",
            json={"supplier_id": sup.id, "supplier_name": sup.name},
        )
        assert assign_res.status_code == 200
        assert edited_messages[-1]["chat_id"] == -100123456
        assert edited_messages[-1]["message_id"] == topic_msg_id
        assert "Toko Supplier Resmi" in edited_messages[-1]["text"]

        upd_item_res = await client.patch(
            f"/api/v1/requests/purchasing/items/{item_id}",
            json={"qty": 6},
        )
        assert upd_item_res.status_code == 200
        assert edited_messages[-1]["message_id"] == topic_msg_id
        assert "6 Kg" in edited_messages[-1]["text"]

        batch_add_res = await client.post(
            "/api/v1/requests/purchasing/items/batch",
            json={
                "request_id": req_id,
                "supplier_id": sup.id,
                "items": [
                    {"item_name": "Gula Halus", "qty": 2, "unit": "Kg"},
                    {"item_name": "Butter Anchor", "qty": 3, "unit": "Pcs"},
                ],
            },
        )
        assert batch_add_res.status_code == 201
        assert len(batch_add_res.json()) == 2
        added_item_id = batch_add_res.json()[0]["id"]
        second_added_id = batch_add_res.json()[1]["id"]
        assert edited_messages[-1]["message_id"] == topic_msg_id
        assert "Gula Halus" in edited_messages[-1]["text"]
        assert "Butter Anchor" in edited_messages[-1]["text"]
        assert "[Susulan]" in edited_messages[-1]["text"]

        cancel_res = await client.post(
            f"/api/v1/requests/purchasing/items/{added_item_id}/cancel",
            json={"reason": "Stok supplier habis"},
        )
        assert cancel_res.status_code == 200
        assert edited_messages[-1]["message_id"] == topic_msg_id
        assert "Dibatalkan" in edited_messages[-1]["text"]

        # 5. Mark ordered -> pesan Topic diupdate muncul keterangan DIPESAN & button Cek Barang ke /gudang
        order_res = await client.post(
            "/api/v1/requests/purchasing/mark-ordered",
            json={"item_ids": [item_id]},
        )
        assert order_res.status_code == 200
        ordered_edit = edited_messages[-1]
        assert ordered_edit["message_id"] == topic_msg_id
        assert "DIPESAN" in ordered_edit["text"]
        ordered_urls = [b.get("url") for row in ordered_edit["reply_markup"]["inline_keyboard"] for b in row if b.get("url")]
        assert any(f"/gudang?request_id={req_id}" in u for u in ordered_urls)

        # 6. Action dari tombol Topic Telegram (`req_ord:`) untuk sisa item (Butter Anchor) -> ikut terupdate DIPESAN
        await cb_mod.handle_callback_query(
            {
                "id": "cb-topic-ord",
                "from": {"id": 555666, "first_name": "Purchasing"},
                "message": {"message_id": topic_msg_id, "message_thread_id": 4947, "chat": {"id": -100123456}},
                "data": f"req_ord:{req_id}",
            },
            db,
        )
        assert edited_messages[-1]["message_id"] == topic_msg_id
        assert "SUDAH DIPESAN" in edited_messages[-1]["text"]

        # 7. Gudang cek barang & fulfill -> pesan Topic diupdate dengan hasil cek & final Selesai
        recv_res = await client.post(
            f"/api/v1/requests/warehouse/items/{item_id}/receive",
            json={"qty_received": 6, "received_by": "Agus Gudang", "receiving_notes": "Aman"},
        )
        assert recv_res.status_code == 200
        assert edited_messages[-1]["message_id"] == topic_msg_id
        assert "Sesuai (6 Kg)" in edited_messages[-1]["text"]
        assert "Agus Gudang" in edited_messages[-1]["text"]

        recv_res2 = await client.post(
            f"/api/v1/requests/warehouse/items/{second_added_id}/receive",
            json={"qty_received": 2, "received_by": "Agus Gudang", "receiving_notes": "Kurang 1"},
        )
        assert recv_res2.status_code == 200
        assert edited_messages[-1]["message_id"] == topic_msg_id
        assert "Kurang (2/3 Pcs)" in edited_messages[-1]["text"]

        from app.models.expense import Expense
        inv_exp = Expense(
            expense_date=date.today(),
            supplier="Toko Supplier Resmi",
            item_name="Tepung Terigu",
            qty=Decimal("6"),
            unit="Kg",
            category="Bahan Kue",
            unit_price=Decimal("15000"),
            total_price=Decimal("90000"),
            pay_method="Transfer",
            pay_status="Lunas",
            invoice_number="INV-LIFE-01",
        )
        db.add(inv_exp)
        await db.commit()
        await db.refresh(inv_exp)

        fulfill_res = await client.post(f"/api/v1/requests/{req_id}/fulfill?expense_id={inv_exp.id}")
        assert fulfill_res.status_code == 200
        assert edited_messages[-1]["message_id"] == topic_msg_id
        assert "SELESAI / TERPENUHI" in edited_messages[-1]["text"]

        # Tidak ada spam pesan baru di Topic selama seluruh siklus (hanya 1 owner notif + 1 topic post)
        assert len(sent_messages) == 2


@pytest.mark.asyncio
async def test_telegram_callbacks_refresh_reject_and_fulfill(client, auth_cookies, db):
    from app.bot import callbacks as cb_mod

    client.cookies.update(auth_cookies)
    sent_messages: list[dict] = []
    edited_messages: list[dict] = []
    answers: list[str] = []

    async def fake_send_message(chat_id, text, thread_id=None, reply_markup=None, parse_mode="Markdown"):
        msg_id = 2000 + len(sent_messages) + 1
        sent_messages.append({"message_id": msg_id, "chat_id": chat_id, "thread_id": thread_id, "text": text, "reply_markup": reply_markup})
        return {"ok": True, "result": {"message_id": msg_id}}

    async def fake_edit_message(chat_id, message_id, text, reply_markup=None, parse_mode="Markdown"):
        edited_messages.append({"chat_id": chat_id, "message_id": message_id, "text": text, "reply_markup": reply_markup})
        return {"ok": True}

    async def fake_answer(cb_id, text=""):
        answers.append(text)
        return None

    with patch("app.bot.telegram_client.send_message", fake_send_message), \
         patch("app.bot.telegram_client.edit_message", fake_edit_message), \
         patch.object(cb_mod.tg, "answer_callback_query", fake_answer), \
         patch.object(settings, "admin_telegram_ids", "999888"), \
         patch.object(settings, "request_belanja_chat_id", "-100123456"), \
         patch.object(settings, "request_belanja_thread_id", 4947), \
         patch.object(settings, "dashboard_url", "https://dash.example.com/app"):

        # 1. Request A: Owner approve via callback -> updates owner msg + posts to topic, then refresh & fulfill callbacks
        res_a = await client.post(
            "/api/v1/requests",
            json={
                "title": "Restock Krim",
                "requester_name": "Sari",
                "items": [{"item_name": "Whipping Cream", "qty": 2, "unit": "Liter"}],
            },
        )
        assert res_a.status_code == 201
        req_a_id = res_a.json()["id"]
        owner_msg_a_id = sent_messages[0]["message_id"]

        await cb_mod.handle_callback_query(
            {
                "id": "cb-app-a",
                "from": {"id": 999888, "first_name": "OwnerKu"},
                "message": {"message_id": owner_msg_a_id, "chat": {"id": 999888}},
                "data": f"req_app:{req_a_id}",
            },
            db,
        )
        assert len(sent_messages) == 2
        topic_msg_a_id = sent_messages[1]["message_id"]
        assert "Disetujui" in edited_messages[-1]["text"] or "Whipping Cream" in edited_messages[-1]["text"]

        # Refresh status callback on Topic message edits the SAME topic message
        await cb_mod.handle_callback_query(
            {
                "id": "cb-ref-a",
                "from": {"id": 111222, "first_name": "Staf"},
                "message": {"message_id": topic_msg_a_id, "message_thread_id": 4947, "chat": {"id": -100123456}},
                "data": f"req_ref:{req_a_id}",
            },
            db,
        )
        assert edited_messages[-1]["message_id"] == topic_msg_a_id

        # Fulfill callback tanpa invoice ditolak dengan peringatan, lalu setelah tertaut expense berhasil
        await cb_mod.handle_callback_query(
            {
                "id": "cb-ful-a-blocked",
                "from": {"id": 111222, "first_name": "Purchasing"},
                "message": {"message_id": topic_msg_a_id, "message_thread_id": 4947, "chat": {"id": -100123456}},
                "data": f"req_ful:{req_a_id}",
            },
            db,
        )
        assert "masih ada item tanpa invoice" in sent_messages[-1]["text"]

        from app.models.expense import Expense
        from app.services.purchase_request_service import get_purchase_request_by_id
        req_a_obj = await get_purchase_request_by_id(db, req_a_id)
        exp_a = Expense(
            expense_date=date.today(),
            supplier="Toko Krim",
            item_name="Whipping Cream",
            qty=Decimal("2"),
            unit="Liter",
            category="Bahan Kue",
            unit_price=Decimal("60000"),
            total_price=Decimal("120000"),
            pay_method="Transfer",
            pay_status="Lunas",
            invoice_number="INV-CB-01",
            purchase_request_id=req_a_id,
            purchase_request_item_id=req_a_obj.items[0].id,
        )
        db.add(exp_a)
        await db.flush()
        req_a_obj.items[0].expense_id = exp_a.id
        req_a_obj.items[0].invoice_status = "INVOICED"
        await db.commit()

        await cb_mod.handle_callback_query(
            {
                "id": "cb-ful-a",
                "from": {"id": 111222, "first_name": "Purchasing"},
                "message": {"message_id": topic_msg_a_id, "message_thread_id": 4947, "chat": {"id": -100123456}},
                "data": f"req_ful:{req_a_id}",
            },
            db,
        )
        assert edited_messages[-1]["message_id"] == topic_msg_a_id
        assert "SELESAI" in edited_messages[-1]["text"]

        # 2. Request B: Owner reject via callback -> updates Owner message and does NOT post to Topic
        sent_before_b = len(sent_messages)
        res_b = await client.post(
            "/api/v1/requests",
            json={
                "title": "Beli Mixer Cadangan",
                "requester_name": "Budi",
                "items": [{"item_name": "Mixer", "qty": 1, "unit": "Unit"}],
            },
        )
        assert res_b.status_code == 201
        req_b_id = res_b.json()["id"]
        owner_msg_b_id = sent_messages[-1]["message_id"]
        assert len(sent_messages) == sent_before_b + 1

        await cb_mod.handle_callback_query(
            {
                "id": "cb-rej-b",
                "from": {"id": 999888, "first_name": "OwnerKu"},
                "message": {"message_id": owner_msg_b_id, "chat": {"id": 999888}},
                "data": f"req_rej:{req_b_id}",
            },
            db,
        )
        # No new topic message was sent for rejected request
        assert len(sent_messages) == sent_before_b + 1
        assert "DITOLAK" in edited_messages[-1]["text"]


@pytest.mark.asyncio
async def test_approve_autodiscovers_supergroup_from_expense_and_exposes_purchasing_telegram_links(
    client, auth_cookies, db, monkeypatch
):
    """
    Saat Chat ID Grup Request Belanja kosong ('sama dengan Grup Toko') dan REPORT_CHAT_ID
    berisi DM pribadi (>0), approve harus auto-discover supergroup (<0) dari riwayat Expense
    dan mengirim ke Topic Request Belanja + mengekspos link t.me/c/... di API Purchasing & Stats.
    """
    from app.models.expense import Expense

    client.cookies.update(auth_cookies)

    exp = Expense(
        expense_date=date.today(),
        supplier="Toko Bahan",
        item_name="Mentega Uji",
        qty=Decimal("1"),
        unit="Pcs",
        category="Bahan Kue",
        unit_price=Decimal("10000"),
        total_price=Decimal("10000"),
        msg_link="https://t.me/c/3586832862/7/3499",
    )
    db.add(exp)
    await db.commit()

    sent_messages = []

    async def fake_send_message(chat_id, text, thread_id=None, reply_markup=None, parse_mode="Markdown"):
        msg_id = 5100 + len(sent_messages) + 1
        sent_messages.append({
            "message_id": msg_id,
            "chat_id": chat_id,
            "thread_id": thread_id,
            "text": text,
            "reply_markup": reply_markup,
        })
        return {"ok": True, "result": {"message_id": msg_id}}

    monkeypatch.setattr(alert_svc, "_last_seen_supergroup_chat_id", None)
    monkeypatch.setattr("app.bot.telegram_client.send_message", fake_send_message)
    monkeypatch.setattr(
        "app.bot.telegram_client.edit_message",
        AsyncMock(return_value={"ok": True}),
    )

    with patch.object(settings, "request_belanja_chat_id", ""), \
         patch.object(settings, "request_belanja_thread_id", 4947), \
         patch.object(settings, "report_chat_id", "115334079"), \
         patch.object(settings, "dashboard_pin_chat_id", "999888777"), \
         patch.object(settings, "admin_telegram_ids", "999888777"), \
         patch.object(settings, "produksi_chat_id", ""), \
         patch.object(settings, "dashboard_url", "https://yuk-damel.web.id/app"):

        create_res = await client.post(
            "/api/v1/requests",
            json={
                "title": "Restock Vanila",
                "requester_name": "Rina",
                "items": [{"item_name": "Vanila Paste", "qty": 3, "unit": "Botol"}],
            },
        )
        assert create_res.status_code == 201
        req_id = create_res.json()["id"]

        # Submit notif -> Owner DM; belum masuk Topic
        assert len(sent_messages) == 1
        assert sent_messages[0]["chat_id"] == 999888777

        # Approve -> langsung masuk Supergroup Topic -1003586832862 thread 4947 (bukan DM!)
        app_res = await client.post(f"/api/v1/requests/{req_id}/approve")
        assert app_res.status_code == 200
        app_data = app_res.json()
        assert len(sent_messages) == 2
        assert sent_messages[1]["chat_id"] == -1003586832862
        assert sent_messages[1]["thread_id"] == 4947

        expected_msg_link = f"https://t.me/c/3586832862/4947/{sent_messages[1]['message_id']}"
        assert app_data["telegram_msg_link"] == expected_msg_link

        # /purchasing/orders & /stats mengekspos link Telegram untuk Web Purchasing
        ord_res = await client.get("/api/v1/requests/purchasing/orders")
        assert ord_res.status_code == 200
        all_items = [it for grp in ord_res.json() for it in grp["items"]]
        matched = [it for it in all_items if it["request_id"] == req_id]
        assert len(matched) == 1
        assert matched[0]["telegram_msg_link"] == expected_msg_link

        stats_res = await client.get("/api/v1/requests/stats")
        assert stats_res.status_code == 200
        assert stats_res.json()["telegram_topic_url"] == "https://t.me/c/3586832862/4947"


@pytest.mark.asyncio
async def test_build_web_url_skips_localhost_and_allows_https():
    with patch.object(settings, "dashboard_url", ""), \
         patch.object(settings, "webhook_url", ""):
        assert alert_svc.build_purchase_request_web_url("purchasing", 12) == ""

    with patch.object(settings, "dashboard_url", "https://yuk-damel.web.id/app"):
        assert (
            alert_svc.build_purchase_request_web_url("purchasing", 12)
            == "https://yuk-damel.web.id/app/purchasing?request_id=12"
        )


@pytest.mark.asyncio
async def test_edit_or_send_topic_message_resends_when_edit_not_found(db, monkeypatch):
    req = PurchaseRequest(
        id=91,
        request_number="REQ-91",
        title="Beli Cokelat",
        requester_name="Sari",
        status="APPROVED",
        topic_tg_chat_id=-1003586832862,
        topic_tg_thread_id=4947,
        topic_tg_message_id=777,
        items=[],
    )
    monkeypatch.setattr(alert_svc, "_last_seen_supergroup_chat_id", None)
    mock_edit = AsyncMock(
        return_value={
            "ok": False,
            "error_code": 400,
            "description": "Bad Request: message to edit not found",
        }
    )
    mock_send = AsyncMock(return_value={"ok": True, "result": {"message_id": 888}})
    with patch("app.bot.telegram_client.edit_message", mock_edit), \
         patch("app.bot.telegram_client.send_message", mock_send), \
         patch.object(settings, "request_belanja_chat_id", "-1003586832862"), \
         patch.object(settings, "request_belanja_thread_id", 4947):
        res = await alert_svc.sync_purchase_request_topic_message(
            req, event_note="Test re-send", actor="Owner", db=db
        )
        assert mock_edit.called
        assert mock_send.called
        assert res == (-1003586832862, 4947, 888)
        assert req.topic_tg_message_id == 888

