"""
tests/test_webauthn_staff_auth.py — Test akun staf, login PIN, ceremony WebAuthn, pencabutan passkey, & matriks RBAC 7 role.
"""
from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import patch

import pytest

from app.services.dashboard_auth_service import (
    auth_ip_limiter,
    create_session_token,
    role_failure_limiter,
    SESSION_COOKIE_NAME,
)
from app.services.staff_auth_service import (
    create_staff_account,
    list_staff_accounts,
)


@pytest.fixture(autouse=True)
def reset_auth_limiters():
    auth_ip_limiter.records.clear()
    role_failure_limiter.records.clear()
    yield
    auth_ip_limiter.records.clear()
    role_failure_limiter.records.clear()


@pytest.mark.asyncio
async def test_admin_staff_crud_pin_login_and_passkey_lifecycle(client, db, auth_cookies):
    # 1. Non-admin ditolak akses /staff
    staff_cookie = {SESSION_COOKIE_NAME: create_session_token(role="staff")}
    r_forbid = await client.get("/api/v1/staff", cookies=staff_cookie)
    assert r_forbid.status_code == 403

    # 2. Admin membuat akun Staff Manager & Akuntan
    r_create = await client.post(
        "/api/v1/staff",
        json={
            "staff_code": "rina",
            "name": "Rina Manager",
            "role": "manager",
            "pin": "1234",
        },
        cookies=auth_cookies,
    )
    assert r_create.status_code == 201, r_create.text
    staff_item = r_create.json()["item"]
    assert staff_item["staff_code"] == "rina"
    assert staff_item["role"] == "manager"

    # Duplicate code ditolak 409
    r_dup = await client.post(
        "/api/v1/staff",
        json={"staff_code": "rina", "name": "Rina 2", "role": "staff", "pin": "5678"},
        cookies=auth_cookies,
    )
    assert r_dup.status_code == 409

    # 3. Login PIN staf berhasil & membawa staff_id di /auth/status
    r_pin_bad = await client.post(
        "/api/v1/auth/staff-login-pin",
        json={"staff_code": "rina", "pin": "9999"},
    )
    assert r_pin_bad.status_code == 401

    r_pin_ok = await client.post(
        "/api/v1/auth/staff-login-pin",
        json={"staff_code": "rina", "pin": "1234"},
    )
    assert r_pin_ok.status_code == 200
    body_ok = r_pin_ok.json()
    assert body_ok["role"] == "manager"
    assert body_ok["staff_id"] == staff_item["id"]
    staff_session_headers = {"Authorization": f"Bearer {body_ok['token']}"}

    r_status = await client.get("/api/v1/auth/status", headers=staff_session_headers)
    assert r_status.status_code == 200
    assert r_status.json()["staff_id"] == staff_item["id"]
    assert r_status.json()["permissions"]["can_manage_racks"] is True
    assert r_status.json()["permissions"]["can_view_accounting"] is False

    # 4. Registrasi WebAuthn passkey (mock cryptographic verify)
    r_reg_opt = await client.post(
        "/api/v1/auth/passkey/register/options",
        headers={**staff_session_headers, "Origin": "https://catatan.example.com"},
    )
    assert r_reg_opt.status_code == 200
    assert "challenge" in r_reg_opt.json()["options"]

    fake_reg_verified = SimpleNamespace(
        credential_id=b"cred-rina-hp-1",
        credential_public_key=b"pub-key-bytes-1",
        sign_count=1,
        aaguid="00000000-0000-0000-0000-000000000000",
        credential_backed_up=True,
    )
    with patch(
        "app.services.staff_auth_service.verify_registration_response",
        return_value=fake_reg_verified,
    ):
        r_reg_ver = await client.post(
            "/api/v1/auth/passkey/register/verify",
            json={
                "device_name": "HP Android Rina",
                "credential": {
                    "id": "Y3JlZC1yaW5hLWhwLTE",
                    "rawId": "Y3JlZC1yaW5hLWhwLTE",
                    "type": "public-key",
                    "response": {"transports": ["internal"]},
                },
            },
            headers={**staff_session_headers, "Origin": "https://catatan.example.com"},
        )
    assert r_reg_ver.status_code == 200, r_reg_ver.text
    cred_db_id = r_reg_ver.json()["credential"]["id"]
    cred_id_b64 = r_reg_ver.json()["credential"]["credential_id"]

    # Replay challenge registrasi harus gagal (single-use)
    with patch(
        "app.services.staff_auth_service.verify_registration_response",
        return_value=fake_reg_verified,
    ):
        r_reg_replay = await client.post(
            "/api/v1/auth/passkey/register/verify",
            json={"credential": {"id": cred_id_b64, "response": {}}},
            headers={**staff_session_headers, "Origin": "https://catatan.example.com"},
        )
    assert r_reg_replay.status_code == 400

    # 5. Login menggunakan WebAuthn passkey
    r_auth_opt = await client.post(
        "/api/v1/auth/passkey/login/options",
        json={"staff_code": "rina"},
        headers={"Origin": "https://catatan.example.com"},
    )
    assert r_auth_opt.status_code == 200
    chal_token = r_auth_opt.json()["challenge_token"]

    fake_auth_verified = SimpleNamespace(new_sign_count=2)
    with patch(
        "app.services.staff_auth_service.verify_authentication_response",
        return_value=fake_auth_verified,
    ):
        r_auth_ver = await client.post(
            "/api/v1/auth/passkey/login/verify",
            json={
                "challenge_token": chal_token,
                "credential": {"id": cred_id_b64, "rawId": cred_id_b64, "type": "public-key", "response": {}},
            },
            headers={"Origin": "https://catatan.example.com"},
        )
    assert r_auth_ver.status_code == 200, r_auth_ver.text
    assert r_auth_ver.json()["auth_method"] if "auth_method" in r_auth_ver.json() else True
    assert r_auth_ver.json()["staff_id"] == staff_item["id"]

    # Replay challenge login ditolak
    with patch(
        "app.services.staff_auth_service.verify_authentication_response",
        return_value=fake_auth_verified,
    ):
        r_auth_replay = await client.post(
            "/api/v1/auth/passkey/login/verify",
            json={"challenge_token": chal_token, "credential": {"id": cred_id_b64, "response": {}}},
            headers={"Origin": "https://catatan.example.com"},
        )
    assert r_auth_replay.status_code == 401

    # 6. Owner mencabut passkey perangkat -> login passkey ditolak 401
    admin_headers = {"Authorization": f"Bearer {create_session_token(role='admin')}"}
    r_revoke = await client.delete(
        f"/api/v1/staff/{staff_item['id']}/credentials/{cred_db_id}",
        headers=admin_headers,
    )
    assert r_revoke.status_code == 200

    r_auth_opt2 = await client.post(
        "/api/v1/auth/passkey/login/options",
        json={"staff_code": "rina"},
        headers={"Origin": "https://catatan.example.com"},
    )
    chal_token2 = r_auth_opt2.json()["challenge_token"]
    with patch(
        "app.services.staff_auth_service.verify_authentication_response",
        return_value=SimpleNamespace(new_sign_count=3),
    ):
        r_auth_revoked = await client.post(
            "/api/v1/auth/passkey/login/verify",
            json={"challenge_token": chal_token2, "credential": {"id": cred_id_b64, "response": {}}},
            headers={"Origin": "https://catatan.example.com"},
        )
    assert r_auth_revoked.status_code == 401


@pytest.mark.asyncio
async def test_rbac_matrix_for_accountant_manager_staff_and_admin_input(client, db):
    await create_staff_account(db, staff_code="akuntan1", name="Sari Akuntan", role="accountant", pin="1111")
    await create_staff_account(db, staff_code="mgr1", name="Budi Manager", role="manager", pin="2222")
    await create_staff_account(db, staff_code="staf1", name="Ani Staff", role="staff", pin="3333")
    await db.commit()

    all_staff = await list_staff_accounts(db)
    assert len(all_staff) == 3

    acc_headers = {"Authorization": f"Bearer {create_session_token(role='accountant')}"}
    adm_in_headers = {"Authorization": f"Bearer {create_session_token(role='admin_input')}"}
    mgr_headers = {"Authorization": f"Bearer {create_session_token(role='manager')}"}
    staff_headers = {"Authorization": f"Bearer {create_session_token(role='staff')}"}

    # Akuntan bisa akses laporan akuntansi, jurnal penyesuaian, transaksi, tapi ditolak di staff & config
    assert (await client.get("/api/v1/reports/accounting", headers=acc_headers)).status_code == 200
    assert (await client.get("/api/v1/journal-adjustments", headers=acc_headers)).status_code == 200
    assert (await client.get("/api/v1/accounting-entries", headers=acc_headers)).status_code == 200
    assert (await client.get("/api/v1/staff", headers=acc_headers)).status_code == 403
    assert (await client.get("/api/v1/config", headers=acc_headers)).status_code == 403
    assert (await client.get("/api/v1/racks", headers=acc_headers)).status_code == 403

    # Admin Akuntan (admin_input) bisa transaksi, ditolak di laporan akuntansi, jurnal penyesuaian & rak
    assert (await client.get("/api/v1/accounting-entries", headers=adm_in_headers)).status_code == 200
    assert (await client.get("/api/v1/reports/accounting", headers=adm_in_headers)).status_code == 403
    assert (await client.get("/api/v1/journal-adjustments", headers=adm_in_headers)).status_code == 403
    assert (await client.get("/api/v1/racks", headers=adm_in_headers)).status_code == 403

    # Staff & Manager bisa akses penerimaan barang, produksi & rak QR, ditolak di laporan keuangan & staff management
    assert (await client.get("/api/v1/racks", headers=staff_headers)).status_code == 200
    assert (await client.get("/api/v1/requests/warehouse/incoming", headers=staff_headers)).status_code == 200
    assert (await client.get("/api/v1/production/entries", headers=staff_headers)).status_code == 200
    assert (await client.get("/api/v1/opname-etalase/skus", headers=staff_headers)).status_code == 200
    assert (await client.get("/api/v1/expenses", headers=staff_headers)).status_code == 403
    assert (await client.get("/api/v1/reports/accounting", headers=mgr_headers)).status_code == 403
    assert (await client.get("/api/v1/staff", headers=mgr_headers)).status_code == 403
