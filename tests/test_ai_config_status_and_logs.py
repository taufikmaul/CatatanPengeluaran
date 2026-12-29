"""
tests/test_ai_config_status_and_logs.py — Pengujian status konfigurasi AI,
uji koneksi provider (Sumopod & OpenRouter), dan log error penggunaan runtime.
"""
from __future__ import annotations

import json
from datetime import date
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.api.ai_chat import get_chat_session_factory
from app.config import settings
from app.database.connection import get_db
from app.main import app
from app.models.ai_error_log import AiErrorLog
from app.models.bank_account import BankAccount
from app.models.incoming_transaction import IncomingTransaction
from app.services import ai_chat_service, ai_config_test_service
from app.services.ai_analysis_service import clear_analysis_cache, generate_ai_analysis
from app.services.ai_error_log_service import ai_error_db_context
from app.services.ai_service import call_ai_image, call_ai_text
from app.services.dashboard_auth_service import SESSION_COOKIE_NAME, create_session_token
from app.services.incoming_account_ai_service import preview_ai_account_mappings


@pytest.fixture
def preserve_ai_settings():
    snapshot = {
        "sumopod_api_key": settings.sumopod_api_key,
        "sumopod_url": settings.sumopod_url,
        "sumopod_model": settings.sumopod_model,
        "ai_analysis_api_key": settings.ai_analysis_api_key,
        "ai_analysis_url": settings.ai_analysis_url,
        "ai_analysis_model": settings.ai_analysis_model,
        "ai_chat_default_provider": settings.ai_chat_default_provider,
    }
    yield
    for k, v in snapshot.items():
        setattr(settings, k, v)


class _FakeHttpClient:
    def __init__(self, post_fn=None, stream_fn=None):
        self._post_fn = post_fn
        self._stream_fn = stream_fn

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        return False

    async def post(self, url: str, json=None, headers=None):
        return await self._post_fn(url, json, headers)

    def stream(self, method: str, url: str, json=None, headers=None):
        return self._stream_fn(method, url, json, headers)


@pytest.mark.asyncio
async def test_get_config_reports_provider_status_accurately(client, auth_cookies, preserve_ai_settings):
    client.cookies.update(auth_cookies)

    # 1. Placeholder / kosong harus dianggap belum terkonfigurasi
    settings.sumopod_api_key = "sk-your-sumopod-key-here"
    settings.sumopod_url = "https://ai.sumopod.com/v1/chat/completions"
    settings.sumopod_model = "seed-2-0-mini"
    settings.ai_analysis_api_key = "sk-or-your-openrouter-key-here"
    settings.ai_analysis_url = "https://openrouter.ai/api/v1/chat/completions"
    settings.ai_analysis_model = "openai/gpt-4o-mini"

    res_unconfigured = await client.get("/api/v1/config")
    assert res_unconfigured.status_code == 200
    cfg0 = res_unconfigured.json()
    assert cfg0["sumopod_api_key_configured"] is False
    assert cfg0["sumopod_configured"] is False
    assert cfg0["ai_key_masked"] == "Belum diatur"
    assert cfg0["sumopod_missing_fields"] == ["API Key"]
    assert cfg0["ai_analysis_api_key_configured"] is False
    assert cfg0["openrouter_configured"] is False
    assert cfg0["ai_analysis_key_masked"] == "Belum diatur"
    assert cfg0["openrouter_missing_fields"] == ["API Key"]
    assert cfg0["ai_error_summary"]["sumopod"]["error_count"] == 0
    assert cfg0["ai_error_summary"]["openrouter"]["error_count"] == 0

    # 2. Key valid tetapi URL tidak valid / model kosong -> Belum lengkap
    settings.sumopod_api_key = "sk-sumopod-real-1234567890"
    settings.sumopod_model = ""
    settings.ai_analysis_api_key = "sk-or-v1-real-1234567890"
    settings.ai_analysis_url = "invalid-url"

    cfg1 = (await client.get("/api/v1/config")).json()
    assert cfg1["sumopod_api_key_configured"] is True
    assert cfg1["sumopod_configured"] is False
    assert cfg1["sumopod_missing_fields"] == ["Model"]
    assert cfg1["ai_analysis_api_key_configured"] is True
    assert cfg1["openrouter_configured"] is False
    assert cfg1["openrouter_missing_fields"] == ["Endpoint URL"]

    # 3. Lengkap semua
    settings.sumopod_model = "seed-2-0-mini"
    settings.ai_analysis_url = "https://openrouter.ai/api/v1/chat/completions"
    cfg2 = (await client.get("/api/v1/config")).json()
    assert cfg2["sumopod_configured"] is True
    assert cfg2["sumopod_missing_fields"] == []
    assert cfg2["openrouter_configured"] is True
    assert cfg2["openrouter_missing_fields"] == []


@pytest.mark.asyncio
async def test_test_ai_provider_endpoint_success_and_error_logging(
    client, auth_cookies, db: AsyncSession, monkeypatch, preserve_ai_settings
):
    client.cookies.update(auth_cookies)

    # 1. Provider tidak dikenal -> 400
    bad_prov = await client.post("/api/v1/config/test-ai-provider", json={"provider": "unknown"})
    assert bad_prov.status_code == 400

    # 2. Key belum diatur -> ok=False config_error tanpa spam ai_error_logs
    settings.ai_analysis_api_key = ""
    missing_res = await client.post("/api/v1/config/test-ai-provider", json={"provider": "openrouter"})
    assert missing_res.status_code == 200
    missing_data = missing_res.json()
    assert missing_data["ok"] is False
    assert missing_data["error_type"] == "config_error"
    assert (await db.execute(select(AiErrorLog))).scalars().all() == []

    # 3. Uji koneksi berhasil dengan override form input (sebelum disimpan)
    captured: list[dict] = []

    async def fake_ok_post(url, json_body, headers):
        captured.append({"url": url, "json": json_body, "headers": headers})
        return SimpleNamespace(
            status_code=200,
            text='{"choices":[{"message":{"content":"OK"}}]}',
            json=lambda: {"choices": [{"message": {"content": "OK"}}]},
        )

    monkeypatch.setattr(
        ai_config_test_service,
        "create_test_http_client",
        lambda: _FakeHttpClient(post_fn=fake_ok_post),
    )

    ok_res = await client.post(
        "/api/v1/config/test-ai-provider",
        json={
            "provider": "openrouter",
            "api_key": "sk-or-v1-override-secret-key",
            "url": "https://openrouter.ai/api/v1/chat/completions",
            "model": "google/gemini-2.5-flash",
        },
    )
    assert ok_res.status_code == 200
    ok_data = ok_res.json()
    assert ok_data["ok"] is True
    assert ok_data["provider"] == "openrouter"
    assert ok_data["model"] == "google/gemini-2.5-flash"
    assert ok_data["reply_preview"] == "OK"
    assert isinstance(ok_data["latency_ms"], int)
    assert captured[0]["headers"]["Authorization"] == "Bearer sk-or-v1-override-secret-key"

    # 4. Uji koneksi gagal (HTTP 401 dengan token bocor di pesan) -> tercatat & key disensor
    settings.sumopod_api_key = "sk-sumopod-secret-999888"
    settings.sumopod_url = "https://ai.sumopod.com/v1/chat/completions"
    settings.sumopod_model = "seed-2-0-mini"

    async def fake_401_post(url, json_body, headers):
        err_body = '{"error":{"message":"Invalid key Bearer sk-sumopod-secret-999888"}}'
        return SimpleNamespace(
            status_code=401,
            text=err_body,
            json=lambda: json.loads(err_body),
        )

    monkeypatch.setattr(
        ai_config_test_service,
        "create_test_http_client",
        lambda: _FakeHttpClient(post_fn=fake_401_post),
    )

    fail_res = await client.post("/api/v1/config/test-ai-provider", json={"provider": "sumopod"})
    assert fail_res.status_code == 200
    fail_data = fail_res.json()
    assert fail_data["ok"] is False
    assert fail_data["status_code"] == 401
    assert fail_data["error_type"] == "http_error"
    assert "sk-sumopod-secret-999888" not in json.dumps(fail_data)

    logs = (await db.execute(select(AiErrorLog))).scalars().all()
    assert len(logs) == 1
    assert logs[0].provider == "sumopod"
    assert logs[0].operation == "config_test"
    assert logs[0].status_code == 401
    assert "sk-sumopod-secret-999888" not in logs[0].error_message
    assert "sk-sumopod-secret-999888" not in (logs[0].details or "")


@pytest.mark.asyncio
async def test_runtime_errors_are_logged_across_sumopod_and_openrouter_services(
    db: AsyncSession, engine, monkeypatch, preserve_ai_settings
):
    settings.sumopod_api_key = "sk-sumopod-runtime-key"
    settings.sumopod_url = "https://ai.sumopod.com/v1/chat/completions"
    settings.sumopod_model = "seed-2-0-mini"
    settings.ai_analysis_api_key = "sk-or-v1-runtime-key"
    settings.ai_analysis_url = "https://openrouter.ai/api/v1/chat/completions"
    settings.ai_analysis_model = "openai/gpt-4o-mini"

    # 1. Sumopod error saat call_ai_text (HTTP 502)
    mock_502 = MagicMock()
    mock_502.status_code = 502
    mock_502.text = "Bad Gateway from upstream"
    mock_502.json.side_effect = ValueError("not json")

    with patch("httpx.AsyncClient.post", new_callable=AsyncMock, return_value=mock_502):
        with ai_error_db_context(db):
            res_text = await call_ai_text("beli tepung 50rb")
    assert res_text["error"] is True

    # 2. Sumopod error saat call_ai_image (timeout)
    with patch("httpx.AsyncClient.post", new_callable=AsyncMock, side_effect=httpx.ReadTimeout("timeout")):
        with ai_error_db_context(db):
            res_img = await call_ai_image("ZmFrZQ==", "struk")
    assert res_img["error"] is True

    # 3. OpenRouter error saat generate_ai_analysis (HTTP 429, tetap fallback sukses)
    clear_analysis_cache()
    mock_429 = MagicMock()
    mock_429.status_code = 429
    mock_429.text = "Rate limit exceeded"
    with patch("httpx.AsyncClient.post", new_callable=AsyncMock, return_value=mock_429):
        analysis = await generate_ai_analysis(db, 2026, 12, force_refresh=True)
    assert analysis["ok"] is True

    # 4. OpenRouter error saat preview_ai_account_mappings (fallback ke rules)
    acc = BankAccount(name="Kas Tunai", bank_name="Kas", account_type="cash", is_active=True, is_default=True)
    db.add(acc)
    await db.flush()
    db.add(
        IncomingTransaction(
            source_type="pos",
            receipt_no="TEST-001",
            transaction_date=date(2026, 12, 6),
            order_type="Take Away",
            payment_method="Cash",
            bank_account_id=None,
            gross_sales=50000,
            discount_amount=0,
            net_sales=50000,
            net_received=50000,
            status="paid",
        )
    )
    await db.flush()

    mock_500 = MagicMock()
    mock_500.status_code = 500
    mock_500.text = "OpenRouter internal error"
    with patch("httpx.AsyncClient.post", new_callable=AsyncMock, return_value=mock_500):
        mapping_res = await preview_ai_account_mappings(db, True, scope="unmapped")
    assert mapping_res["engine"] == "rules_fallback"

    # 5. OpenRouter error saat stream_chat_response (HTTP 402)
    await db.commit()
    test_session_factory = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)

    async def override_get_db():
        yield db

    app.dependency_overrides[get_db] = override_get_db
    app.dependency_overrides[get_chat_session_factory] = lambda: test_session_factory

    class _FailStreamResp:
        status_code = 402

        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        async def aread(self):
            return b'{"error":"Insufficient credits"}'

    class _FailStreamClient:
        async def __aenter__(self):
            return self

        async def __aexit__(self, exc_type, exc, tb):
            return False

        def stream(self, method, url, json=None, headers=None):
            return _FailStreamResp()

    monkeypatch.setattr(ai_chat_service, "create_http_client", lambda: _FailStreamClient())

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        ac.cookies.set(SESSION_COOKIE_NAME, create_session_token(role="admin"))
        sess_res = await ac.post(
            "/api/v1/ai-chat/sessions",
            json={"provider": "openrouter", "model_id": "openai/gpt-4o-mini"},
        )
        sess_id = sess_res.json()["session"]["id"]
        stream_res = await ac.post(
            f"/api/v1/ai-chat/sessions/{sess_id}/messages/stream",
            json={"content": "Ringkas pengeluaran", "provider": "openrouter", "model_id": "openai/gpt-4o-mini"},
        )
        assert stream_res.status_code == 200
        assert "HTTP 402" in stream_res.text

        # Cek endpoint GET & DELETE /api/v1/config/ai-errors
        all_err_res = await ac.get("/api/v1/config/ai-errors")
        assert all_err_res.status_code == 200
        all_data = all_err_res.json()
        # Sumopod: extract_text, extract_image, ai_analysis (utama)
        assert all_data["summary"]["sumopod"]["error_count"] == 3
        # OpenRouter: ai_analysis (fallback), incoming_account_mapping, ai_chat
        assert all_data["summary"]["openrouter"]["error_count"] == 3
        assert {item["operation"] for item in all_data["logs"]} == {
            "extract_text",
            "extract_image",
            "ai_analysis",
            "incoming_account_mapping",
            "ai_chat",
        }
        assert all(item["created_at"].endswith("Z") for item in all_data["logs"])

        # Filter khusus sumopod
        sumopod_err_res = await ac.get("/api/v1/config/ai-errors?provider=sumopod")
        assert sumopod_err_res.status_code == 200
        assert len(sumopod_err_res.json()["logs"]) == 3

        # Hapus log sumopod saja -> log openrouter tetap utuh
        del_sumopod = await ac.delete("/api/v1/config/ai-errors?provider=sumopod")
        assert del_sumopod.status_code == 200
        assert del_sumopod.json()["deleted_count"] == 3

        after_del = (await ac.get("/api/v1/config/ai-errors")).json()
        assert after_del["summary"]["sumopod"]["error_count"] == 0
        assert after_del["summary"]["openrouter"]["error_count"] == 3

        # RBAC check: non-admin ditolak
        ac.cookies.set(SESSION_COOKIE_NAME, create_session_token(role="admin_input"))
        rbac_res = await ac.get("/api/v1/config/ai-errors")
        assert rbac_res.status_code == 403

    app.dependency_overrides.clear()
