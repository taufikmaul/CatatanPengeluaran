"""
tests/test_telegram_client.py — Unit test untuk telegram client & fallback entity parser
"""
import pytest
from unittest.mock import AsyncMock, patch, MagicMock
from app.bot import telegram_client as tg


@pytest.mark.asyncio
async def test_send_message_normal_success():
    mock_res = MagicMock()
    mock_res.json.return_value = {"ok": True, "result": {"message_id": 101}}

    with patch("httpx.AsyncClient.post", new_callable=AsyncMock) as mock_post:
        mock_post.return_value = mock_res
        res = await tg.send_message(12345, "Hello World")
        assert res["ok"] is True
        assert res["result"]["message_id"] == 101
        assert mock_post.call_count == 1
        payload = mock_post.call_args[1]["json"]
        assert payload["parse_mode"] == "Markdown"


@pytest.mark.asyncio
async def test_send_message_markdown_entity_error_fallback():
    # Simulasi pertama gagal karena parse entities, panggilan kedua tanpa parse_mode sukses
    error_res = MagicMock()
    error_res.json.return_value = {
        "ok": False,
        "error_code": 400,
        "description": "Bad Request: can't parse entities: Can't find end of the entity starting with character '_'",
    }
    success_res = MagicMock()
    success_res.json.return_value = {"ok": True, "result": {"message_id": 102}}

    with patch("httpx.AsyncClient.post", new_callable=AsyncMock) as mock_post:
        mock_post.side_effect = [error_res, success_res]
        res = await tg.send_message(12345, "Toko_Bdg error _test")
        assert res["ok"] is True
        assert res["result"]["message_id"] == 102
        assert mock_post.call_count == 2
        # Cek bahwa call kedua tidak menyertakan parse_mode
        second_payload = mock_post.call_args_list[1][1]["json"]
        assert "parse_mode" not in second_payload


@pytest.mark.asyncio
async def test_edit_message_markdown_entity_error_fallback():
    error_res = MagicMock()
    error_res.json.return_value = {
        "ok": False,
        "error_code": 400,
        "description": "Bad Request: can't parse entities",
    }
    success_res = MagicMock()
    success_res.json.return_value = {"ok": True, "result": {"message_id": 202}}

    with patch("httpx.AsyncClient.post", new_callable=AsyncMock) as mock_post:
        mock_post.side_effect = [error_res, success_res]
        res = await tg.edit_message(12345, 202, "Toko_Bdg error _test")
        assert res["ok"] is True
        assert res["result"]["message_id"] == 202
        assert mock_post.call_count == 2
        second_payload = mock_post.call_args_list[1][1]["json"]
        assert "parse_mode" not in second_payload


@pytest.mark.asyncio
async def test_edit_message_not_modified_no_fallback():
    not_modified_res = MagicMock()
    not_modified_res.json.return_value = {
        "ok": False,
        "error_code": 400,
        "description": "Bad Request: message is not modified: specified new message content and reply markup are exactly the same",
    }

    with patch("httpx.AsyncClient.post", new_callable=AsyncMock) as mock_post:
        mock_post.return_value = not_modified_res
        res = await tg.edit_message(12345, 202, "Same text")
        assert res["ok"] is False
        assert mock_post.call_count == 1


@pytest.mark.asyncio
async def test_hermes_send_duplicate_warning_escapes_underscores(db):
    from datetime import date
    from decimal import Decimal
    from app.agent.hermes import HermesAgent
    from app.models.expense import Expense
    from app.models.user import User

    user = User(telegram_id=99999, name="User_Tester", is_auth=True)
    db.add(user)
    await db.flush()

    exp = Expense(
        expense_date=date(2026, 10, 25),
        supplier="Boxlab_Bdg",
        item_name="Box_Jendela_Mika",
        qty=Decimal("1"),
        unit="Pcs",
        category="Kemasan",
        unit_price=Decimal("152455"),
        total_price=Decimal("152455"),
        user_id=user.id,
    )
    db.add(exp)
    await db.flush()

    agent = HermesAgent(db, user_id=user.id, chat_id=12345, thread_id=None)

    items = [{
        "barang": "Box_Jendela_Mika",
        "qty": 1,
        "satuan": "Pcs",
        "harga_satuan": 152455,
        "total_harga": 152455,
        "toko_supplier": "Boxlab_Bdg",
    }]
    matches = [{
        "new_item": items[0],
        "existing_expense": exp,
    }]

    with patch("app.bot.telegram_client.edit_message", new_callable=AsyncMock) as mock_edit:
        await agent._send_duplicate_warning(
            msg_id=123,
            items=items,
            msg_link="Private Chat",
            duplicate_matches=matches,
        )

        assert mock_edit.call_count == 1
        args, kwargs = mock_edit.call_args
        sent_text = args[2]
        # Pastikan underscore dalam nama toko dan barang diescape
        assert "Boxlab\\_Bdg" in sent_text
        assert "Box\\_Jendela\\_Mika" in sent_text
        assert "User\\_Tester" in sent_text
        # Cek footer tidak memiliki nested ** di dalam _..._
        assert "**Tetap Simpan**" not in sent_text
        assert "*Tetap Simpan*" in sent_text


@pytest.mark.asyncio
async def test_dynamic_token_lookup_in_telegram_client(monkeypatch):
    """Pastikan perubahan settings.telegram_token saat runtime langsung dipakai oleh telegram_client."""
    from app.config import settings

    monkeypatch.setattr(settings, "telegram_token", "999999:NEW_RUNTIME_TOKEN")
    mock_res = MagicMock()
    mock_res.json.return_value = {"ok": True, "result": True}

    with patch("httpx.AsyncClient.post", new_callable=AsyncMock) as mock_post:
        mock_post.return_value = mock_res
        await tg.set_webhook("https://yuk-damel.web.id/webhook")
        called_url = mock_post.call_args[0][0]
        assert "999999:NEW_RUNTIME_TOKEN" in called_url


@pytest.mark.asyncio
async def test_send_message_button_url_error_strips_url_buttons_and_retries():
    url_err_res = MagicMock()
    url_err_res.json.return_value = {
        "ok": False,
        "error_code": 400,
        "description": "Bad Request: inline keyboard button URL 'http://localhost:8000/app' is invalid",
    }
    ok_res = MagicMock()
    ok_res.json.return_value = {"ok": True, "result": {"message_id": 505}}

    markup = {
        "inline_keyboard": [
            [{"text": "🔍 Detail Web", "url": "http://localhost:8000/app/purchasing?request_id=1"}],
            [{"text": "🛍️ Tandai Dipesan", "callback_data": "req_ord:1"}],
        ]
    }
    with patch("httpx.AsyncClient.post", new_callable=AsyncMock) as mock_post:
        mock_post.side_effect = [url_err_res, ok_res]
        res = await tg.send_message(
            -100123456, "Daftar belanja disetujui", thread_id=42, reply_markup=markup
        )
        assert res["ok"] is True
        assert res["result"]["message_id"] == 505
        assert mock_post.call_count == 2
        retry_payload = mock_post.call_args_list[1].kwargs["json"]
        assert retry_payload["reply_markup"] == {
            "inline_keyboard": [[{"text": "🛍️ Tandai Dipesan", "callback_data": "req_ord:1"}]]
        }


@pytest.mark.asyncio
async def test_edit_message_retries_on_429_rate_limit():
    rate_limit_res = MagicMock()
    rate_limit_res.json.return_value = {
        "ok": False,
        "error_code": 429,
        "description": "Too Many Requests: retry after 1",
        "parameters": {"retry_after": 1},
    }
    ok_res = MagicMock()
    ok_res.json.return_value = {"ok": True, "result": {"message_id": 777}}

    with (
        patch("httpx.AsyncClient.post", new_callable=AsyncMock) as mock_post,
        patch("app.bot.telegram_client.asyncio.sleep", new_callable=AsyncMock) as mock_sleep,
    ):
        mock_post.side_effect = [rate_limit_res, ok_res]
        res = await tg.edit_message(-100123456, 777, "✅ Berhasil Disimpan!")
        assert res["ok"] is True
        assert mock_post.call_count == 2
        mock_sleep.assert_awaited_once_with(1.0)


@pytest.mark.asyncio
async def test_edit_message_handles_chained_markdown_and_url_fallbacks():
    md_err = MagicMock()
    md_err.json.return_value = {
        "ok": False,
        "error_code": 400,
        "description": "Bad Request: can't parse entities",
    }
    url_err = MagicMock()
    url_err.json.return_value = {
        "ok": False,
        "error_code": 400,
        "description": "Bad Request: inline keyboard button URL invalid",
    }
    ok_res = MagicMock()
    ok_res.json.return_value = {"ok": True, "result": {"message_id": 888}}

    markup = {
        "inline_keyboard": [
            [{"text": "🔗 Lihat Transaksi", "url": "http://localhost:8000/app/transactions?expense_id=1"}],
            [{"text": "🗑️ Batal Simpan", "callback_data": "undo_save:1"}],
        ]
    }
    with patch("httpx.AsyncClient.post", new_callable=AsyncMock) as mock_post:
        mock_post.side_effect = [md_err, url_err, ok_res]
        res = await tg.edit_message(-100123456, 888, "Toko_Test *rusak", reply_markup=markup)
        assert res["ok"] is True
        assert mock_post.call_count == 3
        final_payload = mock_post.call_args_list[2].kwargs["json"]
        assert "parse_mode" not in final_payload
        assert final_payload["reply_markup"] == {
            "inline_keyboard": [[{"text": "🗑️ Batal Simpan", "callback_data": "undo_save:1"}]]
        }


@pytest.mark.asyncio
async def test_edit_message_truncates_oversized_text():
    ok_res = MagicMock()
    ok_res.json.return_value = {"ok": True, "result": {"message_id": 900}}
    huge_text = "A" * 5000

    with patch("httpx.AsyncClient.post", new_callable=AsyncMock) as mock_post:
        mock_post.return_value = ok_res
        res = await tg.edit_message(-100123456, 900, huge_text)
        assert res["ok"] is True
        sent_payload = mock_post.call_args.kwargs["json"]
        assert len(sent_payload["text"]) <= 4096
        assert "parse_mode" not in sent_payload


@pytest.mark.asyncio
async def test_edit_message_retries_on_transient_timeout():
    import httpx

    ok_res = MagicMock()
    ok_res.json.return_value = {"ok": True, "result": {"message_id": 901}}

    with (
        patch("httpx.AsyncClient.post", new_callable=AsyncMock) as mock_post,
        patch("app.bot.telegram_client.asyncio.sleep", new_callable=AsyncMock) as mock_sleep,
    ):
        mock_post.side_effect = [httpx.ReadTimeout("timed out"), ok_res]
        res = await tg.edit_message(-100123456, 901, "Saved")
        assert res["ok"] is True
        assert mock_post.call_count == 2
        mock_sleep.assert_awaited_once()


@pytest.mark.asyncio
async def test_update_progress_skips_when_msg_id_missing():
    with patch("httpx.AsyncClient.post", new_callable=AsyncMock) as mock_post:
        res = await tg.update_progress(-100123456, None, 2, "Menganalisis")
        assert res is None
        assert mock_post.call_count == 0


@pytest.mark.asyncio
async def test_get_file_base64_retries_on_transient_error():
    import base64
    import httpx

    meta_res = MagicMock()
    meta_res.json.return_value = {"ok": True, "result": {"file_path": "photos/struk.jpg"}}
    bin_res = MagicMock()
    bin_res.status_code = 200
    bin_res.content = b"fake-jpeg-bytes"

    with (
        patch("httpx.AsyncClient.get", new_callable=AsyncMock) as mock_get,
        patch("app.bot.telegram_client.asyncio.sleep", new_callable=AsyncMock) as mock_sleep,
    ):
        mock_get.side_effect = [httpx.ConnectError("glitch"), meta_res, bin_res]
        encoded = await tg.get_file_base64("file-abc")
        assert encoded == base64.b64encode(b"fake-jpeg-bytes").decode("utf-8")
        assert mock_get.call_count == 3
        mock_sleep.assert_awaited_once()

