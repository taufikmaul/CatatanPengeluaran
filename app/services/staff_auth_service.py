"""
app/services/staff_auth_service.py — Layanan Manajemen Akun Staf, PIN Fallback, dan WebAuthn Passkey (Sidik Jari / FaceID).
"""
from __future__ import annotations

import hashlib
import hmac
import json
import secrets
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import urlparse

from fastapi import HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from webauthn import (
    generate_authentication_options,
    generate_registration_options,
    options_to_json,
    verify_authentication_response,
    verify_registration_response,
)
from webauthn.helpers import base64url_to_bytes, bytes_to_base64url
from webauthn.helpers.structs import (
    AuthenticatorSelectionCriteria,
    PublicKeyCredentialDescriptor,
    ResidentKeyRequirement,
    UserVerificationRequirement,
)

from app.config import settings
from app.models.dashboard_auth import DashboardAccessLog
from app.models.staff_auth import StaffAccount, WebAuthnChallenge, WebAuthnCredential
from app.services.dashboard_auth_service import (
    apply_progressive_delay,
    auth_ip_limiter,
    get_client_ip,
    get_failed_attempt_count,
    is_ip_locked_out,
    send_brute_force_security_alert,
)

VALID_STAFF_ROLES = {
    "admin",
    "manager",
    "accountant",
    "admin_input",
    "purchasing",
    "warehouse",
    "staff",
}
_CHALLENGE_TTL_SECONDS = 300
_PBKDF2_ITERATIONS = 120_000


def _utcnow_naive() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


def normalize_staff_code(raw: str) -> str:
    cleaned = (raw or "").strip().lower()
    if not cleaned:
        raise HTTPException(status_code=400, detail="Kode staf wajib diisi.")
    return cleaned


def validate_staff_role(role: str) -> str:
    norm = (role or "").strip().lower()
    if norm not in VALID_STAFF_ROLES:
        raise HTTPException(
            status_code=400,
            detail=f"Role '{role}' tidak valid. Pilihan: {', '.join(sorted(VALID_STAFF_ROLES))}.",
        )
    return norm


def hash_staff_pin(pin: str, salt: str | None = None) -> tuple[str, str]:
    clean = (pin or "").strip()
    if len(clean) < 4 or len(clean) > 32:
        raise HTTPException(status_code=400, detail="PIN staf minimal 4 karakter dan maksimal 32 karakter.")
    use_salt = salt or secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac(
        "sha256",
        clean.encode("utf-8"),
        use_salt.encode("utf-8"),
        _PBKDF2_ITERATIONS,
    ).hex()
    return digest, use_salt


def verify_staff_pin_hash(pin: str, expected_hash: str, salt: str) -> bool:
    clean = (pin or "").strip()
    if not clean or not expected_hash or not salt:
        return False
    computed = hashlib.pbkdf2_hmac(
        "sha256",
        clean.encode("utf-8"),
        salt.encode("utf-8"),
        _PBKDF2_ITERATIONS,
    ).hex()
    return hmac.compare_digest(computed, expected_hash)


def serialize_credential(cred: WebAuthnCredential) -> dict[str, Any]:
    return {
        "id": cred.id,
        "credential_id": cred.credential_id,
        "device_name": cred.device_name,
        "transports": json.loads(cred.transports) if cred.transports else [],
        "is_backed_up": bool(cred.is_backed_up),
        "created_at": cred.created_at.isoformat() if cred.created_at else None,
        "last_used_at": cred.last_used_at.isoformat() if cred.last_used_at else None,
        "revoked_at": cred.revoked_at.isoformat() if cred.revoked_at else None,
        "is_active": cred.revoked_at is None,
    }


def serialize_staff_account(staff: StaffAccount) -> dict[str, Any]:
    active_creds = [c for c in (staff.credentials or []) if c.revoked_at is None]
    return {
        "id": staff.id,
        "staff_code": staff.staff_code,
        "name": staff.name,
        "role": staff.role,
        "is_active": bool(staff.is_active),
        "auth_source": staff.auth_source,
        "external_ref": staff.external_ref,
        "telegram_id": staff.telegram_id,
        "telegram_username": staff.telegram_username,
        "telegram_connected": staff.telegram_id is not None,
        "telegram_linked_at": staff.telegram_linked_at.isoformat() if staff.telegram_linked_at else None,
        "passkey_count": len(active_creds),
        "credentials": [serialize_credential(c) for c in (staff.credentials or [])],
        "last_login_at": staff.last_login_at.isoformat() if staff.last_login_at else None,
        "created_at": staff.created_at.isoformat() if staff.created_at else None,
    }


def _resolve_rp_and_origins(request: Request) -> tuple[str, list[str]]:
    origin_hdr = (request.headers.get("origin") or "").strip()
    host_hdr = (request.headers.get("x-forwarded-host") or request.headers.get("host") or "").strip()
    proto_hdr = (request.headers.get("x-forwarded-proto") or request.url.scheme or "http").split(",")[0].strip().lower()

    configured_rp = (getattr(settings, "webauthn_rp_id", "") or "").strip()
    if configured_rp:
        rp_id = configured_rp
    elif origin_hdr:
        rp_id = (urlparse(origin_hdr).hostname or "localhost").lower()
    elif host_hdr:
        rp_id = host_hdr.split(":")[0].lower()
    else:
        rp_id = "localhost"

    raw_allowed = (getattr(settings, "webauthn_allowed_origins", "") or "").strip()
    if raw_allowed:
        origins = [o.strip().rstrip("/") for o in raw_allowed.split(",") if o.strip()]
        return rp_id, origins

    origins: list[str] = []
    if origin_hdr:
        parsed = urlparse(origin_hdr)
        hostname = (parsed.hostname or "").lower()
        is_loopback = hostname in ("localhost", "127.0.0.1", "::1")
        if parsed.scheme == "https" or is_loopback:
            origins.append(origin_hdr.rstrip("/"))
    if host_hdr:
        hostname = host_hdr.split(":")[0].lower()
        is_loopback = hostname in ("localhost", "127.0.0.1", "::1")
        if proto_hdr == "https" or is_loopback:
            candidate = f"{proto_hdr}://{host_hdr}".rstrip("/")
            if candidate not in origins:
                origins.append(candidate)

    if not origins:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="WebAuthn memerlukan koneksi HTTPS atau localhost dengan Origin tepercaya.",
        )
    return rp_id, origins


async def list_staff_accounts(db: AsyncSession, include_inactive: bool = True) -> list[dict[str, Any]]:
    stmt = select(StaffAccount).order_by(StaffAccount.is_active.desc(), StaffAccount.name.asc())
    if not include_inactive:
        stmt = stmt.where(StaffAccount.is_active == True)  # noqa: E712
    res = await db.execute(stmt)
    return [serialize_staff_account(s) for s in res.scalars().all()]


async def list_staff_directory_for_login(db: AsyncSession) -> list[dict[str, Any]]:
    """Daftar ringkas staf aktif untuk pilihan login cepat (tanpa data sensitif)."""
    res = await db.execute(
        select(StaffAccount)
        .where(StaffAccount.is_active == True)  # noqa: E712
        .order_by(StaffAccount.name.asc())
    )
    items: list[dict[str, Any]] = []
    for s in res.scalars().all():
        has_passkey = any(c.revoked_at is None for c in (s.credentials or []))
        items.append(
            {
                "id": s.id,
                "staff_code": s.staff_code,
                "name": s.name,
                "role": s.role,
                "has_passkey": has_passkey,
            }
        )
    return items


async def create_staff_account(
    db: AsyncSession,
    *,
    staff_code: str,
    name: str,
    role: str,
    pin: str,
    is_active: bool = True,
    external_ref: str | None = None,
) -> StaffAccount:
    code = normalize_staff_code(staff_code)
    clean_name = (name or "").strip()
    if not clean_name:
        raise HTTPException(status_code=400, detail="Nama staf wajib diisi.")
    norm_role = validate_staff_role(role)

    existing = await db.execute(select(StaffAccount).where(StaffAccount.staff_code == code))
    if existing.scalar_one_or_none():
        raise HTTPException(status_code=409, detail=f"Kode staf '{code}' sudah digunakan.")

    pin_hash, pin_salt = hash_staff_pin(pin)
    staff = StaffAccount(
        staff_code=code,
        name=clean_name,
        role=norm_role,
        pin_hash=pin_hash,
        pin_salt=pin_salt,
        is_active=is_active,
        auth_source="local",
        external_ref=(external_ref or "").strip() or None,
    )
    db.add(staff)
    await db.flush()
    await db.refresh(staff)
    return staff


async def update_staff_account(
    db: AsyncSession,
    staff_id: int,
    *,
    name: str | None = None,
    role: str | None = None,
    is_active: bool | None = None,
    external_ref: str | None = None,
) -> StaffAccount:
    staff = await db.get(StaffAccount, staff_id)
    if not staff:
        raise HTTPException(status_code=404, detail="Akun staf tidak ditemukan.")
    if name is not None:
        clean_name = name.strip()
        if not clean_name:
            raise HTTPException(status_code=400, detail="Nama staf tidak boleh kosong.")
        staff.name = clean_name
    if role is not None:
        staff.role = validate_staff_role(role)
    if is_active is not None:
        staff.is_active = bool(is_active)
    if external_ref is not None:
        staff.external_ref = external_ref.strip() or None
    await db.flush()
    await db.refresh(staff)
    return staff


async def reset_staff_pin(db: AsyncSession, staff_id: int, new_pin: str) -> StaffAccount:
    staff = await db.get(StaffAccount, staff_id)
    if not staff:
        raise HTTPException(status_code=404, detail="Akun staf tidak ditemukan.")
    pin_hash, pin_salt = hash_staff_pin(new_pin)
    staff.pin_hash = pin_hash
    staff.pin_salt = pin_salt
    await db.flush()
    await db.refresh(staff)
    return staff


async def revoke_staff_credential(
    db: AsyncSession,
    *,
    staff_id: int,
    credential_db_id: int | None = None,
    revoke_all: bool = False,
) -> int:
    staff = await db.get(StaffAccount, staff_id)
    if not staff:
        raise HTTPException(status_code=404, detail="Akun staf tidak ditemukan.")
    now = _utcnow_naive()
    revoked = 0
    for cred in staff.credentials or []:
        if cred.revoked_at is not None:
            continue
        if revoke_all or (credential_db_id is not None and cred.id == credential_db_id):
            cred.revoked_at = now
            revoked += 1
    if not revoke_all and credential_db_id is not None and revoked == 0:
        raise HTTPException(status_code=404, detail="Kredensial passkey aktif tidak ditemukan.")
    await db.flush()
    return revoked


async def authenticate_staff_pin(
    db: AsyncSession,
    request: Request,
    *,
    staff_code: str,
    pin: str,
) -> tuple[bool, str, StaffAccount | None]:
    ip = get_client_ip(request)
    is_limited, retry_after = auth_ip_limiter.is_rate_limited(ip)
    if is_limited:
        return False, f"Terlalu banyak percobaan login. Harap tunggu {retry_after} detik.", None

    locked, remaining = await is_ip_locked_out(db, ip)
    if locked:
        rem_min = max(1, (remaining + 59) // 60)
        return False, f"Akses diblokir sementara karena terlalu banyak percobaan salah. Silakan coba {rem_min} menit lagi.", None

    now = _utcnow_naive()
    code = (staff_code or "").strip().lower()
    clean_pin = (pin or "").strip()

    res = await db.execute(select(StaffAccount).where(StaffAccount.staff_code == code))
    staff = res.scalar_one_or_none()

    # Anti-enumeration: tetap jalankan verifikasi dummy jika akun tidak ditemukan
    dummy_hash, dummy_salt = (
        "0" * 64,
        "0" * 32,
    )
    if staff and staff.is_active:
        ok = verify_staff_pin_hash(clean_pin, staff.pin_hash, staff.pin_salt)
    else:
        verify_staff_pin_hash(clean_pin or "0000", dummy_hash, dummy_salt)
        ok = False

    if ok and staff:
        staff.last_login_at = now
        db.add(
            DashboardAccessLog(
                ip_address=ip,
                action="verify_success",
                details=f"Staff PIN login: {staff.staff_code} ({staff.role})",
                created_at=now,
            )
        )
        await db.flush()
        auth_ip_limiter.reset(ip)
        return True, f"Selamat datang, {staff.name}.", staff

    db.add(
        DashboardAccessLog(
            ip_address=ip,
            action="verify_failed",
            details=f"Staff PIN login failed for code={code or '-'}",
            created_at=now,
        )
    )
    await db.flush()
    failed_count, _ = await get_failed_attempt_count(db, ip)
    await apply_progressive_delay(failed_count)

    if failed_count >= settings.dashboard_lockout_attempts:
        import asyncio
        asyncio.create_task(
            send_brute_force_security_alert(
                ip=ip,
                target=f"Login Staf ({code or 'unknown'})",
                attempts=failed_count,
                lockout_minutes=settings.dashboard_lockout_minutes,
            )
        )
        return False, f"Kode staf atau PIN salah. Batas percobaan habis ({settings.dashboard_lockout_attempts}x). Akses diblokir {settings.dashboard_lockout_minutes} menit.", None

    return False, "Kode staf atau PIN salah.", None


async def begin_passkey_registration(
    db: AsyncSession,
    request: Request,
    *,
    staff_id: int,
) -> dict[str, Any]:
    staff = await db.get(StaffAccount, staff_id)
    if not staff or not staff.is_active:
        raise HTTPException(status_code=403, detail="Akun staf tidak aktif atau tidak ditemukan.")

    rp_id, _ = _resolve_rp_and_origins(request)
    rp_name = (getattr(settings, "webauthn_rp_name", "") or "Catatan Kerja").strip()

    exclude_creds = [
        PublicKeyCredentialDescriptor(id=base64url_to_bytes(c.credential_id))
        for c in (staff.credentials or [])
        if c.revoked_at is None
    ]
    challenge_bytes = secrets.token_bytes(32)
    options = generate_registration_options(
        rp_id=rp_id,
        rp_name=rp_name,
        user_id=str(staff.id).encode("utf-8"),
        user_name=staff.staff_code,
        user_display_name=staff.name,
        challenge=challenge_bytes,
        exclude_credentials=exclude_creds or None,
        authenticator_selection=AuthenticatorSelectionCriteria(
            resident_key=ResidentKeyRequirement.PREFERRED,
            user_verification=UserVerificationRequirement.REQUIRED,
        ),
    )

    now = _utcnow_naive()
    challenge_b64 = bytes_to_base64url(challenge_bytes)
    db.add(
        WebAuthnChallenge(
            challenge=challenge_b64,
            ceremony="registration",
            staff_account_id=staff.id,
            expires_at=now + timedelta(seconds=_CHALLENGE_TTL_SECONDS),
            ip_address=get_client_ip(request),
            created_at=now,
        )
    )
    await db.flush()
    return json.loads(options_to_json(options))


async def finish_passkey_registration(
    db: AsyncSession,
    request: Request,
    *,
    staff_id: int,
    credential_payload: dict[str, Any],
    device_name: str | None = None,
) -> WebAuthnCredential:
    staff = await db.get(StaffAccount, staff_id)
    if not staff or not staff.is_active:
        raise HTTPException(status_code=403, detail="Akun staf tidak aktif.")

    rp_id, allowed_origins = _resolve_rp_and_origins(request)
    now = _utcnow_naive()

    # Ambil challenge terbaru milik staf untuk registrasi yang belum dipakai
    res = await db.execute(
        select(WebAuthnChallenge)
        .where(
            WebAuthnChallenge.staff_account_id == staff.id,
            WebAuthnChallenge.ceremony == "registration",
            WebAuthnChallenge.used_at.is_(None),
            WebAuthnChallenge.expires_at > now,
        )
        .order_by(WebAuthnChallenge.id.desc())
        .limit(1)
    )
    chal = res.scalar_one_or_none()
    if not chal:
        raise HTTPException(status_code=400, detail="Challenge registrasi passkey kedaluwarsa atau tidak ditemukan.")

    try:
        verified = verify_registration_response(
            credential=credential_payload,
            expected_challenge=base64url_to_bytes(chal.challenge),
            expected_rp_id=rp_id,
            expected_origin=allowed_origins,
            require_user_verification=True,
        )
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Verifikasi passkey gagal: {exc}")

    chal.used_at = now
    cred_id_b64 = bytes_to_base64url(verified.credential_id)
    pub_key_b64 = bytes_to_base64url(verified.credential_public_key)
    transports_raw = credential_payload.get("response", {}).get("transports") or credential_payload.get("transports") or []

    existing = await db.execute(
        select(WebAuthnCredential).where(WebAuthnCredential.credential_id == cred_id_b64)
    )
    if existing.scalar_one_or_none():
        raise HTTPException(status_code=409, detail="Perangkat passkey ini sudah terdaftar.")

    cred = WebAuthnCredential(
        staff_account_id=staff.id,
        credential_id=cred_id_b64,
        public_key=pub_key_b64,
        sign_count=int(verified.sign_count or 0),
        transports=json.dumps(transports_raw) if transports_raw else None,
        device_name=(device_name or "").strip() or "Sidik Jari / FaceID",
        aaguid=str(verified.aaguid) if getattr(verified, "aaguid", None) else None,
        is_backed_up=bool(getattr(verified, "credential_backed_up", False)),
        created_at=now,
    )
    db.add(cred)
    db.add(
        DashboardAccessLog(
            ip_address=get_client_ip(request),
            action="passkey_registered",
            details=f"Passkey registered for {staff.staff_code}",
            created_at=now,
        )
    )
    await db.flush()
    await db.refresh(cred)
    return cred


async def begin_passkey_authentication(
    db: AsyncSession,
    request: Request,
    *,
    staff_code: str | None = None,
) -> dict[str, Any]:
    ip = get_client_ip(request)
    is_limited, retry_after = auth_ip_limiter.is_rate_limited(ip)
    if is_limited:
        raise HTTPException(status_code=429, detail=f"Terlalu banyak permintaan login. Harap tunggu {retry_after} detik.")
    locked, remaining = await is_ip_locked_out(db, ip)
    if locked:
        rem_min = max(1, (remaining + 59) // 60)
        raise HTTPException(status_code=429, detail=f"Akses diblokir sementara. Coba lagi {rem_min} menit lagi.")

    rp_id, _ = _resolve_rp_and_origins(request)
    staff: StaffAccount | None = None
    allow_creds: list[PublicKeyCredentialDescriptor] | None = None

    if staff_code and staff_code.strip():
        code = staff_code.strip().lower()
        res = await db.execute(select(StaffAccount).where(StaffAccount.staff_code == code))
        staff = res.scalar_one_or_none()
        if staff and staff.is_active:
            active = [
                PublicKeyCredentialDescriptor(id=base64url_to_bytes(c.credential_id))
                for c in (staff.credentials or [])
                if c.revoked_at is None
            ]
            allow_creds = active or None

    challenge_bytes = secrets.token_bytes(32)
    options = generate_authentication_options(
        rp_id=rp_id,
        challenge=challenge_bytes,
        allow_credentials=allow_creds,
        user_verification=UserVerificationRequirement.REQUIRED,
    )

    now = _utcnow_naive()
    challenge_b64 = bytes_to_base64url(challenge_bytes)
    db.add(
        WebAuthnChallenge(
            challenge=challenge_b64,
            ceremony="authentication",
            staff_account_id=staff.id if staff else None,
            expires_at=now + timedelta(seconds=_CHALLENGE_TTL_SECONDS),
            ip_address=ip,
            created_at=now,
        )
    )
    await db.flush()
    payload = json.loads(options_to_json(options))
    return {"options": payload, "challenge_token": challenge_b64}


async def finish_passkey_authentication(
    db: AsyncSession,
    request: Request,
    *,
    challenge_token: str,
    credential_payload: dict[str, Any],
) -> StaffAccount:
    ip = get_client_ip(request)
    locked, remaining = await is_ip_locked_out(db, ip)
    if locked:
        rem_min = max(1, (remaining + 59) // 60)
        raise HTTPException(status_code=429, detail=f"Akses diblokir sementara. Coba lagi {rem_min} menit lagi.")

    rp_id, allowed_origins = _resolve_rp_and_origins(request)
    now = _utcnow_naive()

    chal_res = await db.execute(
        select(WebAuthnChallenge)
        .where(
            WebAuthnChallenge.challenge == challenge_token,
            WebAuthnChallenge.ceremony == "authentication",
            WebAuthnChallenge.used_at.is_(None),
            WebAuthnChallenge.expires_at > now,
        )
        .limit(1)
    )
    chal = chal_res.scalar_one_or_none()
    if not chal:
        raise HTTPException(status_code=401, detail="Sesi sidik jari kedaluwarsa. Silakan ulangi login.")

    raw_cred_id = credential_payload.get("id") or credential_payload.get("rawId") or ""
    cred_res = await db.execute(
        select(WebAuthnCredential).where(WebAuthnCredential.credential_id == raw_cred_id)
    )
    cred = cred_res.scalar_one_or_none()
    if not cred or cred.revoked_at is not None:
        db.add(
            DashboardAccessLog(
                ip_address=ip,
                action="verify_failed",
                details="WebAuthn unknown or revoked credential",
                created_at=now,
            )
        )
        await db.flush()
        raise HTTPException(status_code=401, detail="Passkey tidak dikenali atau sudah dicabut oleh Owner.")

    staff = await db.get(StaffAccount, cred.staff_account_id)
    if not staff or not staff.is_active:
        raise HTTPException(status_code=401, detail="Akun staf tidak aktif.")

    if chal.staff_account_id is not None and chal.staff_account_id != staff.id:
        raise HTTPException(status_code=401, detail="Kredensial tidak cocok dengan akun staf yang dipilih.")

    try:
        verified = verify_authentication_response(
            credential=credential_payload,
            expected_challenge=base64url_to_bytes(chal.challenge),
            expected_rp_id=rp_id,
            expected_origin=allowed_origins,
            credential_public_key=base64url_to_bytes(cred.public_key),
            credential_current_sign_count=int(cred.sign_count or 0),
            require_user_verification=True,
        )
    except Exception:
        db.add(
            DashboardAccessLog(
                ip_address=ip,
                action="verify_failed",
                details=f"WebAuthn verify failed for {staff.staff_code}",
                created_at=now,
            )
        )
        await db.flush()
        failed_count, _ = await get_failed_attempt_count(db, ip)
        await apply_progressive_delay(failed_count)
        raise HTTPException(status_code=401, detail="Verifikasi sidik jari gagal. Silakan coba lagi.")

    chal.used_at = now
    cred.sign_count = int(verified.new_sign_count or 0)
    cred.last_used_at = now
    staff.last_login_at = now
    db.add(
        DashboardAccessLog(
            ip_address=ip,
            action="verify_success",
            details=f"WebAuthn passkey login: {staff.staff_code} ({staff.role})",
            created_at=now,
        )
    )
    await db.flush()
    auth_ip_limiter.reset(ip)
    return staff


_TELEGRAM_LINK_TTL_HOURS = 24


async def generate_staff_telegram_link(db: AsyncSession, staff_id: int) -> dict[str, Any]:
    """Hasilkan token tautan satu kali pakai (TTL 24 jam) untuk menyambungkan akun staf ke Bot Telegram."""
    from app.bot import telegram_client as tg

    staff = await db.get(StaffAccount, staff_id)
    if not staff or not staff.is_active:
        raise HTTPException(status_code=404, detail="Akun staf tidak ditemukan atau nonaktif.")

    token = secrets.token_urlsafe(18)
    now = _utcnow_naive()
    expires_at = now + timedelta(hours=_TELEGRAM_LINK_TTL_HOURS)
    staff.telegram_link_token = token
    staff.telegram_link_expires_at = expires_at
    await db.flush()

    bot_username = await tg.get_bot_username()
    deep_link = f"https://t.me/{bot_username}?start=link_{token}" if bot_username else None
    return {
        "staff_id": staff.id,
        "staff_name": staff.name,
        "token": token,
        "command": f"/start link_{token}",
        "deep_link": deep_link,
        "bot_username": bot_username,
        "expires_at": expires_at.isoformat(),
    }


async def unlink_staff_telegram(db: AsyncSession, staff_id: int) -> StaffAccount:
    staff = await db.get(StaffAccount, staff_id)
    if not staff:
        raise HTTPException(status_code=404, detail="Akun staf tidak ditemukan.")
    staff.telegram_id = None
    staff.telegram_username = None
    staff.telegram_linked_at = None
    staff.telegram_link_token = None
    staff.telegram_link_expires_at = None
    await db.flush()
    await db.refresh(staff)
    return staff


async def complete_staff_telegram_link(
    db: AsyncSession,
    *,
    token: str,
    telegram_id: int,
    telegram_username: str | None = None,
    telegram_display_name: str | None = None,
) -> tuple[bool, str, StaffAccount | None]:
    """Selesaikan penautan akun staf dari pesan /start link_<token> atau /link <token> di Telegram."""
    from app.utils.auth import authenticate_user

    clean_token = (token or "").strip()
    if not clean_token:
        return False, "Token tautan Telegram kosong.", None

    now = _utcnow_naive()
    res = await db.execute(
        select(StaffAccount).where(StaffAccount.telegram_link_token == clean_token)
    )
    staff = res.scalar_one_or_none()
    if not staff:
        return False, "Link koneksi tidak valid atau sudah pernah digunakan.", None
    if not staff.is_active:
        return False, "Akun staf Anda berstatus nonaktif. Hubungi Owner.", None
    if staff.telegram_link_expires_at and staff.telegram_link_expires_at < now:
        return False, "Link koneksi sudah kedaluwarsa. Minta link baru dari aplikasi/Owner.", None

    other_res = await db.execute(
        select(StaffAccount).where(
            StaffAccount.telegram_id == telegram_id,
            StaffAccount.id != staff.id,
        )
    )
    other = other_res.scalar_one_or_none()
    if other:
        return (
            False,
            f"Telegram ini sudah tertaut ke akun staf *{other.name}* (`{other.staff_code}`). Minta Owner memutus tautan lama terlebih dahulu.",
            None,
        )

    clean_uname = (telegram_username or "").strip().lstrip("@") or None
    staff.telegram_id = int(telegram_id)
    staff.telegram_username = clean_uname
    staff.telegram_linked_at = now
    staff.telegram_link_token = None
    staff.telegram_link_expires_at = None
    await authenticate_user(db, int(telegram_id), telegram_display_name or staff.name)
    await db.flush()
    return True, f"Akun *{staff.name}* (`{staff.staff_code}`) berhasil terhubung ke Bot Telegram!", staff


async def get_staff_telegram_status(db: AsyncSession, staff_id: int | None) -> dict[str, Any]:
    if not staff_id:
        return {
            "telegram_connected": True,
            "telegram_username": None,
            "telegram_id": None,
        }
    staff = await db.get(StaffAccount, int(staff_id))
    if not staff:
        return {
            "telegram_connected": False,
            "telegram_username": None,
            "telegram_id": None,
        }
    return {
        "telegram_connected": staff.telegram_id is not None,
        "telegram_username": staff.telegram_username,
        "telegram_id": staff.telegram_id,
    }


async def ensure_staff_telegram_connected(db: AsyncSession, staff_id: int | None) -> StaffAccount | None:
    """Pastikan akun staf personal sudah terhubung ke Telegram sebelum melakukan input operasional."""
    if not staff_id:
        return None
    staff = await db.get(StaffAccount, int(staff_id))
    if not staff or not staff.is_active:
        raise HTTPException(status_code=403, detail="Akun staf tidak aktif atau tidak ditemukan.")
    if getattr(settings, "require_staff_telegram_link", True) and staff.telegram_id is None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Akun Anda wajib terhubung ke Bot Telegram terlebih dahulu sebelum mencatat transaksi.",
        )
    return staff

