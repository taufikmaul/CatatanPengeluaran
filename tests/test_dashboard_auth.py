"""
tests/test_dashboard_auth.py — Test suite untuk verifikasi PIN Telegram & proteksi anti-brute force dashboard
"""
from datetime import datetime, timedelta
from unittest.mock import AsyncMock, patch
import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from app.config import settings
from app.database.connection import get_db
from app.main import app
from app.models.dashboard_auth import DashboardPin, DashboardAccessLog
from app.models.user import User
from app.services.dashboard_auth_service import (
    create_session_token,
    verify_session_token,
    generate_and_send_pin,
    verify_pin,
    is_ip_locked_out,
    can_request_pin,
    resolve_telegram_recipients,
    SESSION_COOKIE_NAME,
)


@pytest.fixture
async def client(db: AsyncSession):
    async def override_get_db():
        yield db

    app.dependency_overrides[get_db] = override_get_db
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as ac:
        yield ac
    app.dependency_overrides.clear()


class TestSessionToken:
    def test_create_and_verify_valid_token(self):
        token = create_session_token()
        assert verify_session_token(token) is True

    def test_reject_expired_token(self):
        token = create_session_token(expire_hours=-1)
        assert verify_session_token(token) is False

    def test_reject_tampered_payload(self):
        token = create_session_token()
        b64_payload, sig = token.split(".")
        tampered_token = f"eyJzdWIiOiAiaGFja2VyIn0.{sig}"
        assert verify_session_token(tampered_token) is False

    def test_reject_tampered_signature(self):
        token = create_session_token()
        b64_payload, sig = token.split(".")
        fake_sig = "a" * len(sig)
        assert verify_session_token(f"{b64_payload}.{fake_sig}") is False

    def test_reject_invalid_format(self):
        assert verify_session_token("") is False
        assert verify_session_token("invalid-string-without-dot") is False
        assert verify_session_token("a.b.c") is False


class TestRecipientResolution:
    async def test_fallback_to_auth_user_when_no_chat_id_configured(self, db: AsyncSession):
        with patch.object(settings, "dashboard_pin_chat_id", ""), \
             patch.object(settings, "report_chat_id", ""):
            # Belum ada user
            recipients = await resolve_telegram_recipients(db)
            assert recipients == []

            # Tambah user ter-autentikasi
            user = User(telegram_id=987654321, name="Admin", is_auth=True)
            db.add(user)
            await db.flush()

            recipients = await resolve_telegram_recipients(db)
            assert recipients == [(987654321, None)]

    async def test_uses_dashboard_pin_chat_id_first(self, db: AsyncSession):
        with patch.object(settings, "dashboard_pin_chat_id", "-100123456789"), \
             patch.object(settings, "dashboard_pin_thread_id", 123), \
             patch.object(settings, "report_chat_id", "555"):
            recipients = await resolve_telegram_recipients(db)
            assert recipients == [(-100123456789, 123)]


class TestPinGenerationAndTelegram:
    async def test_successful_pin_generation_and_telegram_dispatch(self, db: AsyncSession):
        ip = "192.168.1.50"
        with patch.object(settings, "dashboard_pin_chat_id", "12345678"), \
             patch("app.bot.telegram_client.send_message", new_callable=AsyncMock) as mock_send:
            mock_send.return_value = {"ok": True}

            success, msg = await generate_and_send_pin(db, ip)
            assert success is True
            assert "berhasil dikirim" in msg.lower()
            mock_send.assert_awaited_once()

            # Pastikan PIN tersimpan di DB
            pins = (await db.execute(select(DashboardPin).where(DashboardPin.ip_address == ip))).scalars().all()
            assert len(pins) == 1
            assert pins[0].is_used is False
            assert pins[0].attempts == 0

            # Pastikan log dicatat
            logs = (await db.execute(select(DashboardAccessLog).where(DashboardAccessLog.ip_address == ip))).scalars().all()
            assert any(l.action == "request_pin" for l in logs)

    async def test_cooldown_prevents_rapid_pin_requests(self, db: AsyncSession):
        ip = "192.168.1.51"
        with patch.object(settings, "dashboard_pin_chat_id", "12345678"), \
             patch("app.bot.telegram_client.send_message", new_callable=AsyncMock) as mock_send:
            mock_send.return_value = {"ok": True}

            # Request ke-1: berhasil
            success1, _ = await generate_and_send_pin(db, ip)
            assert success1 is True

            # Request ke-2 langsung: ditolak cooldown
            success2, reason = await generate_and_send_pin(db, ip)
            assert success2 is False
            assert "tunggu" in reason.lower()

    async def test_rate_limit_exceeded_blocks_requests(self, db: AsyncSession):
        ip = "192.168.1.52"
        now = datetime.utcnow()
        # Masukkan 5 request log dalam 10 menit terakhir
        for i in range(5):
            db.add(DashboardAccessLog(
                ip_address=ip,
                action="request_pin",
                created_at=now - timedelta(minutes=10 - i),
            ))
        await db.flush()

        can_req, reason = await can_request_pin(db, ip)
        assert can_req is False
        assert "terlalu banyak" in reason.lower()


class TestPinVerificationAndAntiBruteForce:
    async def test_successful_verification(self, db: AsyncSession):
        ip = "192.168.1.60"
        with patch.object(settings, "dashboard_pin_chat_id", "12345678"), \
             patch("app.bot.telegram_client.send_message", new_callable=AsyncMock) as mock_send:
            mock_send.return_value = {"ok": True}

            await generate_and_send_pin(db, ip)
            # Ambil PIN yang dikirim ke telegram_client.send_message
            sent_text = mock_send.call_args.kwargs["text"]
            # Extract PIN dari sent_text: 👉 *`XXXXXX`* 👈
            import re
            match = re.search(r"`(\d{6})`", sent_text)
            assert match is not None
            pin = match.group(1)

            # Verifikasi
            ok, msg = await verify_pin(db, ip, pin)
            assert ok is True
            assert msg == "Verifikasi berhasil."

            # Pastikan PIN di DB sudah ditandai used
            pin_record = (await db.execute(select(DashboardPin).where(DashboardPin.ip_address == ip))).scalars().first()
            assert pin_record.is_used is True

            # Re-verifikasi dengan PIN yang sama harus gagal karena sudah hangus
            ok2, msg2 = await verify_pin(db, ip, pin)
            assert ok2 is False
            assert "tidak valid" in msg2.lower()

    async def test_wrong_pin_decrements_attempts(self, db: AsyncSession):
        ip = "192.168.1.61"
        with patch.object(settings, "dashboard_pin_chat_id", "12345678"), \
             patch("app.bot.telegram_client.send_message", new_callable=AsyncMock) as mock_send:
            mock_send.return_value = {"ok": True}
            await generate_and_send_pin(db, ip)

            # Percobaan salah 1
            ok1, msg1 = await verify_pin(db, ip, "000000")
            assert ok1 is False
            assert "sisa kesempatan" in msg1.lower()

            # Percobaan salah 2
            ok2, msg2 = await verify_pin(db, ip, "111111")
            assert ok2 is False
            assert "sisa kesempatan" in msg2.lower()

            # Percobaan salah 3 -> batas percobaan habis, pin hangus
            ok3, msg3 = await verify_pin(db, ip, "222222")
            assert ok3 is False
            assert "batas percobaan habis" in msg3.lower()

            # Percobaan ke 4 -> pin sudah hangus
            ok4, msg4 = await verify_pin(db, ip, "333333")
            assert ok4 is False
            assert "tidak valid" in msg4.lower()

    async def test_expired_pin_rejected(self, db: AsyncSession):
        ip = "192.168.1.62"
        now = datetime.utcnow()
        # Buat pin yang sudah kedaluwarsa 10 menit lalu
        db.add(DashboardPin(
            pin_hash="abc",
            salt="def",
            ip_address=ip,
            attempts=0,
            max_attempts=3,
            is_used=False,
            created_at=now - timedelta(minutes=15),
            expires_at=now - timedelta(minutes=10),
        ))
        await db.flush()

        ok, msg = await verify_pin(db, ip, "123456")
        assert ok is False
        assert "kedaluwarsa" in msg.lower() or "tidak valid" in msg.lower()

    async def test_ip_lockout_after_consecutive_failed_verifications(self, db: AsyncSession):
        ip = "192.168.1.63"
        now = datetime.utcnow()

        # Simulasi 5 kegagalan berturut-turut dari IP ini
        for i in range(5):
            db.add(DashboardAccessLog(
                ip_address=ip,
                action="verify_failed",
                created_at=now - timedelta(minutes=5 - i),
            ))
        await db.flush()

        locked, remaining = await is_ip_locked_out(db, ip)
        assert locked is True
        assert remaining > 0

        # Percobaan request PIN harus ditolak karena lockout
        can_req, reason = await can_request_pin(db, ip)
        assert can_req is False
        assert "diblokir" in reason.lower()

        # Percobaan verifikasi PIN juga harus ditolak langsung
        ok, v_reason = await verify_pin(db, ip, "123456")
        assert ok is False
        assert "diblokir" in v_reason.lower()


class TestDashboardEndpoints:
    async def test_legacy_dashboard_redirects_to_app(self, client):
        response = await client.get("/dashboard", follow_redirects=False)
        assert response.status_code == 307
        assert response.headers["location"] == "/app"

    async def test_api_auth_request_and_verify_pin_flow(self, client, db):
        with patch.object(settings, "dashboard_pin_chat_id", "12345678"), \
             patch("app.bot.telegram_client.send_message", new_callable=AsyncMock) as mock_send:
            mock_send.return_value = {"ok": True}

            # 1. Request PIN via API
            response = await client.post("/api/v1/auth/request-pin")
            assert response.status_code == 200
            assert response.json()["ok"] is True

            # 2. Extract PIN sent to Telegram
            sent_text = mock_send.call_args.kwargs["text"]
            import re
            pin = re.search(r"`(\d{6})`", sent_text).group(1)

            # 3. Verify valid PIN via API
            verify_res = await client.post("/api/v1/auth/verify-pin", json={"pin": pin})
            assert verify_res.status_code == 200
            assert verify_res.json()["ok"] is True
            assert SESSION_COOKIE_NAME in verify_res.cookies

            # 4. Check status with cookie
            status_res = await client.get("/api/v1/auth/status")
            assert status_res.status_code == 200
            assert status_res.json()["authenticated"] is True

            # 5. Logout clears auth
            logout_res = await client.post("/api/v1/auth/logout")
            assert logout_res.status_code == 200
            assert logout_res.json()["ok"] is True

            client.cookies.delete(SESSION_COOKIE_NAME)
            status_after = await client.get("/api/v1/auth/status")
            assert status_after.status_code == 200
            assert status_after.json()["authenticated"] is False


class TestAdminInputAccessAndRestrictions:
    """Test suite khusus untuk hak akses dan pembatasan peran Admin Input."""

    async def test_admin_input_login_wrong_password_rejected(self, client):
        response = await client.post(
            "/api/v1/auth/login-admin-input",
            json={"password": "wrong_password_123"},
        )
        assert response.status_code == 400
        assert response.json()["ok"] is False

    async def test_admin_input_login_success_and_permissions(self, client):
        with patch.object(settings, "admin_input_password", "input123"):
            response = await client.post(
                "/api/v1/auth/login-admin-input",
                json={"password": "input123"},
            )
            assert response.status_code == 200
            data = response.json()
            assert data["ok"] is True
            assert data["role"] == "admin_input"
            assert SESSION_COOKIE_NAME in response.cookies

            # Cek endpoint /status
            status_res = await client.get("/api/v1/auth/status")
            assert status_res.status_code == 200
            s_data = status_res.json()
            assert s_data["authenticated"] is True
            assert s_data["role"] == "admin_input"
            assert s_data["permissions"]["can_edit"] is True
            assert s_data["permissions"]["can_delete"] is False
            assert s_data["permissions"]["can_view_charts"] is False
            assert s_data["permissions"]["can_manage_config"] is False

    async def test_admin_input_can_create_and_correct_expense_but_cannot_delete(self, client, db):
        with patch.object(settings, "admin_input_password", "input123"):
            # 1. Login sebagai Admin Input
            login_res = await client.post(
                "/api/v1/auth/login-admin-input",
                json={"password": "input123"},
            )
            assert login_res.status_code == 200
            token = login_res.json()["token"]

            headers = {"Authorization": f"Bearer {token}"}

            # 2. Bisa membuat transaksi pengeluaran baru
            create_res = await client.post(
                "/api/v1/expenses",
                json={
                    "expense_date": "2026-10-23",
                    "item_name": "Tepung Terigu Segitiga",
                    "qty": 5,
                    "unit_price": 12000,
                    "total_price": 60000,
                    "category": "Bahan Baku",
                    "supplier": "Toko Bahan Kue Berkah",
                },
                headers=headers,
            )
            assert create_res.status_code == 201
            expense_id = create_res.json()["id"]

            # 3. BISA melakukan koreksi transaksi (PUT /expenses/{id})
            update_res = await client.put(
                f"/api/v1/expenses/{expense_id}",
                json={
                    "qty": 6,
                    "total_price": 72000,
                    "notes": "Koreksi jumlah sak tepung oleh admin input",
                },
                headers=headers,
            )
            assert update_res.status_code == 200
            assert update_res.json()["qty"] == 6.0
            assert update_res.json()["total_price"] == 72000.0

            # 4. TIDAK BISA menghapus transaksi (DELETE /expenses/{id} dilarang / 403 Forbidden)
            delete_res = await client.delete(
                f"/api/v1/expenses/{expense_id}",
                headers=headers,
            )
            assert delete_res.status_code == 403
            assert "Akses ditolak" in delete_res.json()["detail"] or "Owner" in delete_res.json()["detail"]

            # 5. TIDAK BISA mengakses konfigurasi sistem (GET /config -> 403 Forbidden)
            config_res = await client.get("/api/v1/config", headers=headers)
            assert config_res.status_code == 403

            # 6. Verifikasi bahwa Owner (admin) BISA menghapus transaksi yang sama
            owner_token = create_session_token(role="admin")
            owner_headers = {"Authorization": f"Bearer {owner_token}"}
            owner_del_res = await client.delete(
                f"/api/v1/expenses/{expense_id}",
                headers=owner_headers,
            )
            assert owner_del_res.status_code == 200
            assert owner_del_res.json()["ok"] is True


class TestSsoAndCandidateAuth:
    @staticmethod
    def _create_sso_jwt(role: str, exp_offset: int = 3600) -> str:
        import base64
        import hashlib
        import hmac
        import json
        import time

        secret = getattr(settings, "auth_secret", "change-me-use-a-long-random-string-min-32-chars")
        header = {"alg": "HS256", "typ": "JWT"}
        payload = {
            "sub": "42",
            "username": "sso_user",
            "role": role,
            "exp": int(time.time()) + exp_offset,
        }
        h_b64 = base64.urlsafe_b64encode(json.dumps(header).encode()).decode().rstrip("=")
        p_b64 = base64.urlsafe_b64encode(json.dumps(payload).encode()).decode().rstrip("=")
        signing_input = f"{h_b64}.{p_b64}".encode()
        sig = hmac.new(secret.encode(), signing_input, hashlib.sha256).digest()
        sig_b64 = base64.urlsafe_b64encode(sig).decode().rstrip("=")
        return f"{h_b64}.{p_b64}.{sig_b64}"

    async def test_sso_owner_authenticated_as_admin(self, client: AsyncClient):
        token = self._create_sso_jwt(role="owner")
        res = await client.get("/api/v1/auth/status", headers={"Authorization": f"Bearer {token}"})
        assert res.status_code == 200
        data = res.json()
        assert data["authenticated"] is True
        assert data["role"] == "admin"
        assert data["permissions"]["can_delete"] is True

    async def test_sso_staff_authenticated_as_staff(self, client: AsyncClient):
        token = self._create_sso_jwt(role="staff")
        res = await client.get("/api/v1/auth/status", headers={"Authorization": f"Bearer {token}"})
        assert res.status_code == 200
        data = res.json()
        assert data["authenticated"] is True
        assert data["role"] == "staff"
        assert data["permissions"]["can_delete"] is False
        assert data["permissions"]["can_edit"] is False

    async def test_sso_admin_input_authenticated_as_admin_input(self, client: AsyncClient):
        token = self._create_sso_jwt(role="admin_input")
        res = await client.get("/api/v1/auth/status", headers={"Authorization": f"Bearer {token}"})
        assert res.status_code == 200
        data = res.json()
        assert data["authenticated"] is True
        assert data["role"] == "admin_input"
        assert data["permissions"]["can_edit"] is True
        assert data["permissions"]["can_delete"] is False

    async def test_sso_rejects_hardcoded_secrets_and_missing_exp(self, client: AsyncClient):
        import base64
        import hashlib
        import hmac
        import json
        import time

        def _sign(header: dict, payload: dict, secret: str) -> str:
            h_b64 = base64.urlsafe_b64encode(json.dumps(header).encode()).decode().rstrip("=")
            p_b64 = base64.urlsafe_b64encode(json.dumps(payload).encode()).decode().rstrip("=")
            sig = hmac.new(secret.encode(), f"{h_b64}.{p_b64}".encode(), hashlib.sha256).digest()
            s_b64 = base64.urlsafe_b64encode(sig).decode().rstrip("=")
            return f"{h_b64}.{p_b64}.{s_b64}"

        # 1. Hardcoded legacy secrets must never authenticate
        for leaked_secret in (
            "90585c0050b1bd25cbd8e8960b1d0b40234a084eae2030bf3712bb2c5e93808d",
            "change-me-use-a-long-random-string-min-32-chars",
        ):
            forged = _sign(
                {"alg": "HS256", "typ": "JWT"},
                {"sub": "1", "role": "owner", "exp": int(time.time()) + 3600},
                leaked_secret,
            )
            res = await client.get("/api/v1/auth/status", headers={"Authorization": f"Bearer {forged}"})
            assert res.status_code == 200
            assert res.json()["authenticated"] is False

        # 2. Missing exp must be rejected even with valid auth_secret
        no_exp = _sign(
            {"alg": "HS256", "typ": "JWT"},
            {"sub": "1", "role": "owner"},
            settings.auth_secret,
        )
        res_no_exp = await client.get("/api/v1/auth/status", headers={"Authorization": f"Bearer {no_exp}"})
        assert res_no_exp.json()["authenticated"] is False

        # 3. alg != HS256 must be rejected
        wrong_alg = _sign(
            {"alg": "none", "typ": "JWT"},
            {"sub": "1", "role": "owner", "exp": int(time.time()) + 3600},
            settings.auth_secret,
        )
        res_alg = await client.get("/api/v1/auth/status", headers={"Authorization": f"Bearer {wrong_alg}"})
        assert res_alg.json()["authenticated"] is False

    async def test_sso_exchange_sets_httponly_cookie_and_csrf(self, client: AsyncClient):
        token = self._create_sso_jwt(role="owner")
        res = await client.post("/api/v1/auth/sso-exchange", json={"token": token})
        assert res.status_code == 200
        assert res.json()["role"] == "admin"
        assert SESSION_COOKIE_NAME in res.cookies
        assert "catpen_csrf" in res.cookies

        # Cookie-based mutation without X-CSRF-Token must be blocked (403) when catpen_csrf is present
        res_no_csrf = await client.post("/api/v1/budgets/copy", json={"target_year": 2026, "target_month": 11})
        assert res_no_csrf.status_code == 403

        # With matching X-CSRF-Token header, CSRF check passes (404 means endpoint ran, not 403)
        csrf_val = res.cookies.get("catpen_csrf")
        res_with_csrf = await client.post(
            "/api/v1/budgets/copy",
            json={"target_year": 2026, "target_month": 11},
            headers={"X-CSRF-Token": csrf_val},
        )
        assert res_with_csrf.status_code != 403

    async def test_stale_bearer_header_falls_back_to_valid_cookie(self, client: AsyncClient):
        # Cookie sesi valid
        valid_cookie_token = create_session_token(role="admin")
        # Header Bearer berisi token usang / rusak
        stale_header = {"Authorization": "Bearer invalid.or.expired.jwt.token"}

        client.cookies.set(SESSION_COOKIE_NAME, valid_cookie_token)
        res = await client.get("/api/v1/auth/status", headers=stale_header)
        assert res.status_code == 200
        data = res.json()
        assert data["authenticated"] is True
        assert data["role"] == "admin"

    async def test_root_browser_redirects_to_app_with_query_params(self, client: AsyncClient):
        res = await client.get("/?token=sso_sample_token_123", headers={"Accept": "text/html"}, follow_redirects=False)
        assert res.status_code == 307
        assert res.headers["location"] == "/app?token=sso_sample_token_123"

    async def test_root_json_api_returns_app_info(self, client: AsyncClient):
        res = await client.get("/", headers={"Accept": "application/json"})
        assert res.status_code == 200
        assert res.json()["app"] == "CatatanPengeluaran v2.0"


class TestRoleBasedAuth:
    async def test_staff_login_success_and_permissions(self, client: AsyncClient):
        res = await client.post(
            "/api/v1/auth/login-role",
            json={"role": "staff", "password": settings.staff_password or "staf123"},
        )
        assert res.status_code == 200
        data = res.json()
        assert data["ok"] is True
        assert data["role"] == "staff"
        assert "Staf Dapur" in data["user"]
        assert "token" in data

        # Check status endpoint with cookie
        status_res = await client.get("/api/v1/auth/status")
        assert status_res.status_code == 200
        st = status_res.json()
        assert st["authenticated"] is True
        assert st["role"] == "staff"
        assert st["permissions"]["can_edit"] is False
        assert st["permissions"]["can_delete"] is False
        assert st["permissions"]["can_manage_requests"] is True
        assert st["permissions"]["can_approve_requests"] is False
        assert st["permissions"]["can_order_purchasing"] is False
        assert st["permissions"]["can_receive_warehouse"] is False

    async def test_purchasing_login_success_and_permissions(self, client: AsyncClient):
        res = await client.post(
            "/api/v1/auth/login-role",
            json={"role": "purchasing", "password": settings.purchasing_password or "purchasing123"},
        )
        assert res.status_code == 200
        data = res.json()
        assert data["ok"] is True
        assert data["role"] == "purchasing"
        assert "Purchasing" in data["user"]

        status_res = await client.get("/api/v1/auth/status")
        assert status_res.status_code == 200
        st = status_res.json()
        assert st["role"] == "purchasing"
        assert st["permissions"]["can_order_purchasing"] is True
        assert st["permissions"]["can_receive_warehouse"] is False

    async def test_warehouse_login_success_and_permissions(self, client: AsyncClient):
        res = await client.post(
            "/api/v1/auth/login-role",
            json={"role": "warehouse", "password": settings.warehouse_password or "gudang123"},
        )
        assert res.status_code == 200
        data = res.json()
        assert data["ok"] is True
        assert data["role"] == "warehouse"
        assert "Gudang" in data["user"]

        status_res = await client.get("/api/v1/auth/status")
        assert status_res.status_code == 200
        st = status_res.json()
        assert st["role"] == "warehouse"
        assert st["permissions"]["can_receive_warehouse"] is True
        assert st["permissions"]["can_order_purchasing"] is False

    async def test_wrong_role_password_returns_400(self, client: AsyncClient):
        res = await client.post(
            "/api/v1/auth/login-role",
            json={"role": "warehouse", "password": "wrongpassword!"},
        )
        assert res.status_code == 400
        data = res.json()
        assert data["ok"] is False
        assert "salah" in data["error"].lower()
        assert "sisa kesempatan" in data["error"].lower()

    async def test_role_lockout_after_max_attempts_and_triggers_alert(self, client: AsyncClient, db: AsyncSession):
        ip = "192.168.10.99"
        headers = {"X-Real-IP": ip}

        mock_alert = AsyncMock()
        with patch("app.services.dashboard_auth_service.send_brute_force_security_alert", mock_alert):
            # Lakukan 4 percobaan salah berturut-turut
            for i in range(4):
                res = await client.post(
                    "/api/v1/auth/login-role",
                    json={"role": "purchasing", "password": f"wrong_{i}"},
                    headers=headers,
                )
                assert res.status_code == 400
                data = res.json()
                assert "sisa kesempatan" in data["error"].lower()

            # Percobaan ke-5 -> Harus terkunci (Lockout 429) & panggil security alert
            res5 = await client.post(
                "/api/v1/auth/login-role",
                json={"role": "purchasing", "password": "wrong_final"},
                headers=headers,
            )
            assert res5.status_code == 429
            data5 = res5.json()
            assert "diblokir" in data5["error"].lower() or "batas percobaan" in data5["error"].lower()
            assert mock_alert.called

            # Percobaan ke-6 -> Langsung 429 tanpa coba password
            res6 = await client.post(
                "/api/v1/auth/login-role",
                json={"role": "purchasing", "password": "anypassword"},
                headers=headers,
            )
            assert res6.status_code == 429
            assert "diblokir" in res6.json()["error"].lower()

    async def test_fast_in_memory_rate_limiter_stops_burst(self, client: AsyncClient):
        ip = "192.168.20.88"
        headers = {"X-Real-IP": ip}

        # Kirim 10 request cepat (batas in-memory limiter)
        for _ in range(10):
            await client.post(
                "/api/v1/auth/login-role",
                json={"role": "staff", "password": "wrong"},
                headers=headers,
            )

        # Request ke-11 harus diblokir oleh fast rate limiter (429)
        res_burst = await client.post(
            "/api/v1/auth/login-role",
            json={"role": "staff", "password": "wrong"},
            headers=headers,
        )
        assert res_burst.status_code == 429
        assert "terlalu banyak" in res_burst.json()["error"].lower()

    def test_get_client_ip_prioritizes_trusted_proxy_headers(self):
        from app.services.dashboard_auth_service import get_client_ip
        from starlette.requests import Request

        # 1. CF-Connecting-IP
        req1 = Request({"type": "http", "headers": [(b"cf-connecting-ip", b"1.1.1.1"), (b"x-real-ip", b"2.2.2.2")]})
        assert get_client_ip(req1) == "1.1.1.1"

        # 2. X-Real-IP
        req2 = Request({"type": "http", "headers": [(b"x-real-ip", b"2.2.2.2"), (b"x-forwarded-for", b"3.3.3.3")]})
        assert get_client_ip(req2) == "2.2.2.2"

        # 3. X-Forwarded-For fallback
        req3 = Request({"type": "http", "headers": [(b"x-forwarded-for", b"3.3.3.3, 4.4.4.4")]})
        assert get_client_ip(req3) == "3.3.3.3"


@pytest.mark.asyncio
class TestAdminInputRoleRestrictions:
    """Verifikasi batasan akses role Admin Input: tidak bisa settle talangan & tidak bisa akses gudang."""

    async def test_auth_status_permissions_flags(self, client: AsyncClient):
        # 1. Admin Input
        token_input = create_session_token(role="admin_input")
        res_input = await client.get("/api/v1/auth/status", cookies={SESSION_COOKIE_NAME: token_input})
        assert res_input.status_code == 200
        perms_input = res_input.json()["permissions"]
        assert perms_input["can_settle_talangan"] is False
        assert perms_input["can_access_warehouse"] is False
        assert perms_input["can_receive_warehouse"] is False

        # 2. Owner / Admin
        token_admin = create_session_token(role="admin")
        res_admin = await client.get("/api/v1/auth/status", cookies={SESSION_COOKIE_NAME: token_admin})
        assert res_admin.status_code == 200
        perms_admin = res_admin.json()["permissions"]
        assert perms_admin["can_settle_talangan"] is True
        assert perms_admin["can_access_warehouse"] is True
        assert perms_admin["can_receive_warehouse"] is True

        # 3. Warehouse
        token_wh = create_session_token(role="warehouse")
        res_wh = await client.get("/api/v1/auth/status", cookies={SESSION_COOKIE_NAME: token_wh})
        assert res_wh.status_code == 200
        perms_wh = res_wh.json()["permissions"]
        assert perms_wh["can_settle_talangan"] is False
        assert perms_wh["can_access_warehouse"] is True
        assert perms_wh["can_receive_warehouse"] is True

    async def test_admin_input_cannot_settle_talangan(self, client: AsyncClient, db: AsyncSession):
        from app.models.expense import Expense
        from datetime import date

        # Setup expense talangan
        exp = Expense(
            expense_date=date.today(),
            item_name="Talangan Tepung Terigu",
            qty=1,
            unit="Sak",
            total_price=250000,
            is_reimbursement=True,
            pay_method="Tunai",
            pay_status="Lunas",
        )
        db.add(exp)
        await db.commit()
        await db.refresh(exp)

        # Coba settle talangan menggunakan role admin_input -> Harus 403 Forbidden
        token_input = create_session_token(role="admin_input")
        res = await client.post(
            "/api/v1/expenses/reimbursements/settle",
            json={"expense_ids": [exp.id], "action": "mark_reimbursed"},
            cookies={SESSION_COOKIE_NAME: token_input},
        )
        assert res.status_code == 403
        assert "Akses ditolak" in res.json()["detail"]
        assert "talangan" in res.json()["detail"].lower()

        # Update expense langsung dengan parameter reimbursed_at oleh admin_input -> Harus 403
        res_put = await client.put(
            f"/api/v1/expenses/{exp.id}",
            json={"reimbursed_at": "2026-11-01T10:00:00"},
            cookies={SESSION_COOKIE_NAME: token_input},
        )
        assert res_put.status_code == 403
        assert "Akses ditolak" in res_put.json()["detail"]

    async def test_admin_can_settle_talangan(self, client: AsyncClient, db: AsyncSession):
        from app.models.expense import Expense
        from datetime import date

        exp = Expense(
            expense_date=date.today(),
            item_name="Talangan Mentega Wisman",
            qty=2,
            unit="Kaleng",
            total_price=500000,
            is_reimbursement=True,
            pay_method="Tunai",
            pay_status="Lunas",
        )
        db.add(exp)
        await db.commit()
        await db.refresh(exp)

        # Settle talangan menggunakan role admin -> Harus 200 OK
        token_admin = create_session_token(role="admin")
        res = await client.post(
            "/api/v1/expenses/reimbursements/settle",
            json={"expense_ids": [exp.id], "action": "mark_reimbursed"},
            cookies={SESSION_COOKIE_NAME: token_admin},
        )
        assert res.status_code == 200
        assert res.json()["ok"] is True
        assert res.json()["updated_count"] == 1

    async def test_admin_input_cannot_access_warehouse_endpoints(self, client: AsyncClient):
        token_input = create_session_token(role="admin_input")

        # 1. Incoming warehouse list -> 403 Forbidden
        res_incoming = await client.get(
            "/api/v1/requests/warehouse/incoming",
            cookies={SESSION_COOKIE_NAME: token_input},
        )
        assert res_incoming.status_code == 403
        assert "Akses ditolak" in res_incoming.json()["detail"]

        # 2. Receive item -> 403 Forbidden
        res_receive = await client.post(
            "/api/v1/requests/warehouse/items/999/receive",
            json={"qty_received": 5, "received_by": "Staff"},
            cookies={SESSION_COOKIE_NAME: token_input},
        )
        assert res_receive.status_code == 403
        assert "Akses ditolak" in res_receive.json()["detail"]

    async def test_warehouse_and_admin_can_access_warehouse_endpoints(self, client: AsyncClient):
        # 1. Role warehouse -> 200 OK
        token_wh = create_session_token(role="warehouse")
        res_wh = await client.get(
            "/api/v1/requests/warehouse/incoming",
            cookies={SESSION_COOKIE_NAME: token_wh},
        )
        assert res_wh.status_code == 200

        # 2. Role admin -> 200 OK
        token_admin = create_session_token(role="admin")
        res_admin = await client.get(
            "/api/v1/requests/warehouse/incoming",
            cookies={SESSION_COOKIE_NAME: token_admin},
        )
        assert res_admin.status_code == 200


@pytest.mark.asyncio
class TestGranularDivisionRbacAndSecurity:
    """Verifikasi penegakan RBAC per divisi di backend serta proteksi jobs, upload, dan webhook."""

    async def test_jobs_endpoints_require_admin_role(self, client: AsyncClient):
        # Unauthenticated -> 401
        assert (await client.get("/api/v1/jobs")).status_code == 401
        assert (
            await client.post(
                "/api/v1/jobs/merge/master-items",
                json={"target_item_id": 1, "source_item_ids": [2]},
            )
        ).status_code == 401

        # Non-admin roles -> 403
        for role in ("staff", "warehouse", "purchasing", "admin_input"):
            token = create_session_token(role=role)
            res = await client.get("/api/v1/jobs", headers={"Authorization": f"Bearer {token}"})
            assert res.status_code == 403, f"Role {role} seharusnya ditolak di /jobs"

    async def test_staff_and_warehouse_blocked_from_financial_and_admin_endpoints(self, client: AsyncClient):
        for role in ("staff", "warehouse"):
            headers = {"Authorization": f"Bearer {create_session_token(role=role)}"}
            assert (await client.get("/api/v1/reports/monthly", headers=headers)).status_code == 403
            assert (await client.get("/api/v1/reports/accounting", headers=headers)).status_code == 403
            assert (await client.get("/api/v1/reports/ai-analysis", headers=headers)).status_code == 403
            assert (await client.get("/api/v1/expenses", headers=headers)).status_code == 403
            assert (await client.post("/api/v1/expenses", json={"item_name": "X", "total_price": 1000}, headers=headers)).status_code == 403
            assert (await client.get("/api/v1/suppliers", headers=headers)).status_code == 403
            assert (await client.get("/api/v1/incoming-transactions", headers=headers)).status_code == 403
            assert (await client.get("/api/v1/bank-accounts", headers=headers)).status_code == 403
            assert (await client.get("/api/v1/bank-transfers", headers=headers)).status_code == 403
            assert (await client.get("/api/v1/budgets", headers=headers)).status_code == 403
            assert (await client.get("/api/v1/requests/purchasing/orders", headers=headers)).status_code == 403
            assert (await client.post("/api/v1/master-items", json={"item_name": "X", "category": "Bahan Kue"}, headers=headers)).status_code == 403
            assert (await client.delete("/api/v1/master-items/1", headers=headers)).status_code == 403
            assert (await client.post("/api/v1/assets", json={"name": "Oven", "acquisition_cost": 1000000}, headers=headers)).status_code == 403
            assert (await client.post("/api/v1/assets/bulk", json={"items": []}, headers=headers)).status_code == 403
            assert (await client.post("/api/v1/assets/sync-existing", headers=headers)).status_code == 403
            assert (await client.post("/api/v1/assets/reanalyze", headers=headers)).status_code == 403
            assert (await client.post("/api/v1/assets/1/dispose", json={"disposed_at": "2026-11-30", "disposal_type": "rusak"}, headers=headers)).status_code == 403

        wh_headers = {"Authorization": f"Bearer {create_session_token(role='warehouse')}"}
        staff_headers = {"Authorization": f"Bearer {create_session_token(role='staff')}"}

        # Warehouse tetap diblokir dari /menus, sedangkan staff boleh akses /menus (kecuali endpoint khusus Owner)
        assert (await client.get("/api/v1/menus", headers=wh_headers)).status_code == 403
        assert (await client.get("/api/v1/menus", headers=staff_headers)).status_code == 200
        assert (await client.delete("/api/v1/menus/1", headers=staff_headers)).status_code == 403
        assert (await client.post("/api/v1/menus/import-from-pos", headers=staff_headers)).status_code == 403
        assert (await client.post("/api/v1/menus/anonymize-lock", json={"locked": True}, headers=staff_headers)).status_code == 403
        assert (await client.post("/api/v1/menus/share-token", json={"expire_hours": 24}, headers=staff_headers)).status_code == 403

        # Baik warehouse maupun staff boleh baca master-items & assets
        assert (await client.get("/api/v1/master-items", headers=wh_headers)).status_code == 200
        assert (await client.get("/api/v1/master-items", headers=staff_headers)).status_code == 200
        assert (await client.get("/api/v1/assets", headers=wh_headers)).status_code == 200
        assert (await client.get("/api/v1/assets", headers=staff_headers)).status_code == 200

    async def test_staff_catalog_menus_and_assets_access(self, client: AsyncClient, db: AsyncSession):
        from datetime import date
        from decimal import Decimal
        from app.models.fixed_asset import FixedAsset
        from app.models.master_item import MasterItem

        item = MasterItem(
            item_name="Tepung Terigu Protein Sedang",
            category="Bahan Kue",
            satuan_beli="Kg",
            satuan_ecer="Gram",
            satuan_resep="Gram",
            konversi_resep=1000.0,
        )
        asset = FixedAsset(
            asset_code="AST-2026-099",
            qr_token="qr-staff-test-99",
            name="Mixer Spiral 10L",
            asset_group="Mesin & Peralatan Dapur",
            purchase_date=date(2026, 10, 1),
            acquisition_cost=Decimal("5000000"),
            salvage_value=Decimal("500000"),
            useful_life_months=48,
            depreciation_start_date=date(2026, 10, 1),
            depreciation_method="straight_line",
            capitalization_status="capitalized",
            location="Dapur Produksi",
            status="Aktif",
            condition="Baik",
        )
        db.add_all([item, asset])
        await db.commit()
        await db.refresh(item)
        await db.refresh(asset)

        staff_headers = {"Authorization": f"Bearer {create_session_token(role='staff')}"}

        # 1. Master Items: baca OK, ubah ditolak 403
        res_master = await client.get("/api/v1/master-items", headers=staff_headers)
        assert res_master.status_code == 200
        assert any(it["id"] == item.id for it in res_master.json()["data"])
        res_master_put = await client.put(
            f"/api/v1/master-items/{item.id}",
            json={"item_name": "Ubah Nama"},
            headers=staff_headers,
        )
        assert res_master_put.status_code == 403

        # 2. Menus: baca, buat, edit, clone OK; hapus ditolak 403
        res_menu_create = await client.post(
            "/api/v1/menus",
            json={
                "name": "Bolu Pandan Kukus",
                "category": "Kue",
                "unit": "Loyang",
                "selling_price": 75000,
                "hpp_manual": 25000,
                "hpp_mode": "manual",
            },
            headers=staff_headers,
        )
        assert res_menu_create.status_code == 201
        menu_id = res_menu_create.json()["item"]["id"]

        res_menu_list = await client.get("/api/v1/menus", headers=staff_headers)
        assert res_menu_list.status_code == 200
        assert any(m["id"] == menu_id for m in res_menu_list.json()["items"])

        res_menu_put = await client.put(
            f"/api/v1/menus/{menu_id}",
            json={"selling_price": 80000},
            headers=staff_headers,
        )
        assert res_menu_put.status_code == 200
        assert res_menu_put.json()["item"]["selling_price"] == 80000.0

        res_menu_clone = await client.post(
            f"/api/v1/menus/{menu_id}/clone",
            json={"new_name": "Bolu Pandan Kukus Mini", "scale_factor": 0.5},
            headers=staff_headers,
        )
        assert res_menu_clone.status_code == 201

        assert (await client.delete(f"/api/v1/menus/{menu_id}", headers=staff_headers)).status_code == 403

        # 3. Assets: baca daftar & detail non-finansial OK, catat servis OK, ubah master aset ditolak 403
        res_assets = await client.get("/api/v1/assets", headers=staff_headers)
        assert res_assets.status_code == 200
        assert any(a["id"] == asset.id for a in res_assets.json()["items"])

        res_asset_detail = await client.get(f"/api/v1/assets/{asset.id}", headers=staff_headers)
        assert res_asset_detail.status_code == 200
        detail_data = res_asset_detail.json()["asset"]
        assert detail_data["is_public_view"] is True
        assert "acquisition_cost" not in detail_data
        assert "net_book_value" not in detail_data

        res_asset_put = await client.put(
            f"/api/v1/assets/{asset.id}",
            json={"location": "Toko Depan"},
            headers=staff_headers,
        )
        assert res_asset_put.status_code == 403

        res_maint = await client.post(
            f"/api/v1/assets/{asset.id}/maintenances",
            json={
                "maintenance_date": "2026-11-29",
                "maintenance_type": "Servis Rutin",
                "vendor_name": "Teknisi Internal",
                "cost": 0,
                "description": "Pembersihan gear mixer",
                "create_expense": False,
            },
            headers=staff_headers,
        )
        assert res_maint.status_code == 201
        assert res_maint.json()["asset"]["is_public_view"] is True
        assert res_maint.json()["asset"]["maintenance_count"] == 1

    async def test_purchasing_and_admin_input_boundaries(self, client: AsyncClient):
        purch_headers = {"Authorization": f"Bearer {create_session_token(role='purchasing')}"}
        input_headers = {"Authorization": f"Bearer {create_session_token(role='admin_input')}"}

        # Purchasing boleh akses /requests/purchasing/orders, admin_input ditolak 403
        assert (await client.get("/api/v1/requests/purchasing/orders", headers=purch_headers)).status_code == 200
        assert (await client.get("/api/v1/requests/purchasing/orders", headers=input_headers)).status_code == 403

        # Purchasing ditolak dari incoming-transactions, bank-transfers, accounting, ai-analysis, delete master item
        assert (await client.get("/api/v1/incoming-transactions", headers=purch_headers)).status_code == 403
        assert (await client.get("/api/v1/bank-transfers", headers=purch_headers)).status_code == 403
        assert (await client.get("/api/v1/reports/accounting", headers=purch_headers)).status_code == 403
        assert (await client.get("/api/v1/reports/ai-analysis", headers=purch_headers)).status_code == 403
        assert (await client.delete("/api/v1/master-items/1", headers=purch_headers)).status_code == 403
        assert (await client.post("/api/v1/menus/import-from-pos", headers=purch_headers)).status_code == 403

        # Admin input ditolak dari accounting, ai-analysis, import csv, settle unpaid
        assert (await client.get("/api/v1/reports/accounting", headers=input_headers)).status_code == 403
        assert (await client.get("/api/v1/reports/ai-analysis", headers=input_headers)).status_code == 403
        assert (await client.post("/api/v1/expenses/unpaid/settle", json={"expense_ids": [1], "action": "mark_paid"}, headers=input_headers)).status_code == 403

    async def test_ocr_upload_rejects_invalid_extension_and_oversized_file(self, client: AsyncClient):
        headers = {"Authorization": f"Bearer {create_session_token(role='admin')}"}

        # Ekstensi tidak valid (.exe)
        res_bad_ext = await client.post(
            "/api/v1/expenses/ocr",
            files={"file": ("malware.exe", b"MZ1234", "application/octet-stream")},
            headers=headers,
        )
        assert res_bad_ext.status_code == 400

        # Ukuran file melebihi batas max_upload_bytes
        with patch.object(settings, "max_upload_bytes", 10):
            res_big = await client.post(
                "/api/v1/expenses/ocr",
                files={"file": ("nota.jpg", b"0123456789abcdef", "image/jpeg")},
                headers=headers,
            )
            assert res_big.status_code == 413

    async def test_telegram_webhook_secret_and_callback_admin_guard(self, client: AsyncClient, db: AsyncSession, monkeypatch):
        from app.bot import callbacks as cb_mod
        from app.services import purchase_request_service

        # 1. Webhook secret verification
        with patch.object(settings, "telegram_webhook_secret", "super-secret-tg-token"):
            res_missing = await client.post("/webhook", json={"update_id": 1})
            assert res_missing.status_code == 403

            res_wrong = await client.post(
                "/webhook",
                json={"update_id": 1},
                headers={"X-Telegram-Bot-Api-Secret-Token": "wrong"},
            )
            assert res_wrong.status_code == 403

            res_ok = await client.post(
                "/webhook",
                json={"update_id": 1},
                headers={"X-Telegram-Bot-Api-Secret-Token": "super-secret-tg-token"},
            )
            assert res_ok.status_code == 200

        # 2. Non-admin Telegram user tidak boleh approve purchase request via inline callback
        req = await purchase_request_service.create_purchase_request(
            db, title="Tes Approve", items=[{"item_name": "Gula", "qty": 1, "unit": "Kg"}]
        )
        sent_msgs = []

        async def fake_answer(cb_id, text=""):
            return None

        async def fake_send(chat_id, text, thread_id=None, reply_markup=None, parse_mode="Markdown"):
            sent_msgs.append(text)
            return {"ok": True}

        monkeypatch.setattr(cb_mod.tg, "answer_callback_query", fake_answer)
        monkeypatch.setattr(cb_mod.tg, "send_message", fake_send)

        with patch.object(settings, "admin_telegram_ids", "999999"):
            await cb_mod.handle_callback_query(
                {
                    "id": "cb-non-admin-app",
                    "from": {"id": 111111, "first_name": "BukanAdmin"},
                    "message": {"message_id": 10, "chat": {"id": -1001}},
                    "data": f"req_app:{req.id}",
                },
                db,
            )

        fresh_req = await purchase_request_service.get_purchase_request_by_id(db, req.id)
        assert fresh_req.status == "PENDING"
        assert any("ditolak" in m.lower() for m in sent_msgs)


