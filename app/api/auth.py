"""
app/api/auth.py — REST API Authentication Endpoints
"""
from typing import Any
import secrets
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession
from app.database.connection import get_db
from app.config import settings
from app.api.deps import get_authenticated_identity, require_auth
from app.services import staff_auth_service
from app.services.dashboard_auth_service import (
    get_authenticated_role,
    get_client_ip,
    generate_and_send_pin,
    verify_pin,
    verify_admin_input_password,
    verify_role_password,
    verify_sso_jwt,
    resolve_sso_role,
    create_session_token,
    SESSION_COOKIE_NAME,
    CSRF_COOKIE_NAME,
)
from app.api.schemas import (
    AuthStatusResponse,
    AuthPermissions,
    PinVerifyRequest,
    AdminInputLoginRequest,
    RoleLoginRequest,
    SsoExchangeRequest,
)

router = APIRouter(prefix="/auth", tags=["auth"])

ROLE_LABELS: dict[str, str] = {
    "admin": "Owner / Super Admin",
    "manager": "Staff Manager",
    "accountant": "Akuntan",
    "admin_input": "Admin Akuntan",
    "purchasing": "Bagian Purchasing",
    "warehouse": "Bagian Gudang",
    "staff": "Staf Dapur / Staff Biasa",
}


def get_role_permissions(role: str) -> AuthPermissions:
    if role == "admin":
        return AuthPermissions(
            can_edit=True,
            can_delete=True,
            can_view_charts=True,
            can_manage_config=True,
            can_manage_requests=True,
            can_approve_requests=True,
            can_order_purchasing=True,
            can_receive_warehouse=True,
            can_settle_talangan=True,
            can_access_warehouse=True,
            can_view_accounting=True,
            can_manage_racks=True,
            can_manage_staff=True,
            can_view_stock_card=True,
            can_view_storefront_opname=True,
            can_view_suppliers=True,
            can_view_production=True,
            can_view_assets=True,
        )
    elif role == "manager":
        return AuthPermissions(
            can_edit=False,
            can_delete=False,
            can_view_charts=False,
            can_manage_config=False,
            can_manage_requests=True,
            can_approve_requests=False,
            can_order_purchasing=False,
            can_receive_warehouse=True,
            can_settle_talangan=False,
            can_access_warehouse=True,
            can_view_accounting=False,
            can_manage_racks=True,
            can_manage_staff=False,
            can_view_stock_card=True,
            can_view_storefront_opname=True,
            can_view_suppliers=False,
            can_view_production=True,
            can_view_assets=True,
        )
    elif role == "accountant":
        return AuthPermissions(
            can_edit=True,
            can_delete=False,
            can_view_charts=True,
            can_manage_config=False,
            can_manage_requests=False,
            can_approve_requests=False,
            can_order_purchasing=False,
            can_receive_warehouse=False,
            can_settle_talangan=True,
            can_access_warehouse=False,
            can_view_accounting=True,
            can_manage_racks=False,
            can_manage_staff=False,
            can_view_stock_card=False,
            can_view_storefront_opname=False,
            can_view_suppliers=True,
            can_view_production=False,
            can_view_assets=True,
        )
    elif role == "purchasing":
        return AuthPermissions(
            can_edit=True,
            can_delete=False,
            can_view_charts=False,
            can_manage_config=False,
            can_manage_requests=True,
            can_approve_requests=False,
            can_order_purchasing=True,
            can_receive_warehouse=False,
            can_settle_talangan=False,
            can_access_warehouse=True,
            can_view_accounting=False,
            can_manage_racks=False,
            can_manage_staff=False,
            can_view_stock_card=True,
            can_view_storefront_opname=False,
            can_view_suppliers=True,
            can_view_production=False,
            can_view_assets=True,
        )
    elif role == "warehouse":
        return AuthPermissions(
            can_edit=False,
            can_delete=False,
            can_view_charts=False,
            can_manage_config=False,
            can_manage_requests=True,
            can_approve_requests=False,
            can_order_purchasing=False,
            can_receive_warehouse=True,
            can_settle_talangan=False,
            can_access_warehouse=True,
            can_view_accounting=False,
            can_manage_racks=True,
            can_manage_staff=False,
            can_view_stock_card=True,
            can_view_storefront_opname=True,
            can_view_suppliers=False,
            can_view_production=True,
            can_view_assets=True,
        )
    elif role == "staff":
        return AuthPermissions(
            can_edit=False,
            can_delete=False,
            can_view_charts=False,
            can_manage_config=False,
            can_manage_requests=True,
            can_approve_requests=False,
            can_order_purchasing=False,
            can_receive_warehouse=True,
            can_settle_talangan=False,
            can_access_warehouse=False,
            can_view_accounting=False,
            can_manage_racks=False,
            can_manage_staff=False,
            can_view_stock_card=True,
            can_view_storefront_opname=True,
            can_view_suppliers=False,
            can_view_production=True,
            can_view_assets=True,
        )
    else:  # admin_input (Admin Akuntan)
        return AuthPermissions(
            can_edit=True,
            can_delete=False,
            can_view_charts=False,
            can_manage_config=False,
            can_manage_requests=True,
            can_approve_requests=False,
            can_order_purchasing=False,
            can_receive_warehouse=False,
            can_settle_talangan=False,
            can_access_warehouse=False,
            can_view_accounting=False,
            can_manage_racks=False,
            can_manage_staff=False,
            can_view_stock_card=False,
            can_view_storefront_opname=False,
            can_view_suppliers=True,
            can_view_production=False,
            can_view_assets=True,
        )


def _is_secure_request(request: Request) -> bool:
    if request.url.scheme == "https":
        return True
    proto = request.headers.get("x-forwarded-proto", "").lower()
    return proto == "https"


def _set_session_cookies(response: Response, request: Request, token: str) -> None:
    secure = _is_secure_request(request)
    samesite = getattr(settings, "cookie_samesite", "strict") or "strict"
    max_age = settings.dashboard_session_expire_hours * 3600
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=token,
        max_age=max_age,
        httponly=True,
        samesite=samesite,
        secure=secure,
        path="/",
    )
    response.set_cookie(
        key=CSRF_COOKIE_NAME,
        value=secrets.token_urlsafe(24),
        max_age=max_age,
        httponly=False,
        samesite=samesite,
        secure=secure,
        path="/",
    )


@router.get("/status", response_model=AuthStatusResponse)
async def get_auth_status(
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db),
):
    identity = get_authenticated_identity(request)
    is_auth = identity is not None
    role = identity["role"] if identity else None
    staff_id = identity.get("staff_id") if identity else None
    staff_name = identity.get("staff_name") if identity else None
    auth_method = identity.get("auth_method") if identity else None
    user_label = staff_name or (ROLE_LABELS.get(role, "User") if role else None)
    permissions = get_role_permissions(role) if is_auth and role else None
    tg_status = await staff_auth_service.get_staff_telegram_status(db, staff_id) if is_auth else {
        "telegram_connected": True,
        "telegram_username": None,
    }

    if is_auth and request.cookies.get(SESSION_COOKIE_NAME) and not request.cookies.get(CSRF_COOKIE_NAME):
        secure = _is_secure_request(request)
        samesite = getattr(settings, "cookie_samesite", "lax") or "lax"
        response.set_cookie(
            key=CSRF_COOKIE_NAME,
            value=secrets.token_urlsafe(24),
            max_age=settings.dashboard_session_expire_hours * 3600,
            httponly=False,
            samesite=samesite,
            secure=secure,
            path="/",
        )

    return AuthStatusResponse(
        authenticated=is_auth,
        user=user_label,
        role=role,
        staff_id=staff_id,
        staff_name=staff_name,
        auth_method=auth_method,
        telegram_connected=bool(tg_status.get("telegram_connected", True)),
        telegram_username=tg_status.get("telegram_username"),
        require_telegram_link=bool(getattr(settings, "require_staff_telegram_link", True)),
        permissions=permissions,
    )


@router.post("/request-pin")
async def api_request_pin(
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    ip = get_client_ip(request)
    success, reason = await generate_and_send_pin(db, ip)
    if success:
        return {"ok": True, "message": reason}

    status_code = 429 if ("tunggu" in reason.lower() or "terlalu banyak" in reason.lower() or "diblokir" in reason.lower()) else 400
    return JSONResponse({"ok": False, "error": reason}, status_code=status_code)


@router.post("/verify-pin")
async def api_verify_pin(
    request: Request,
    payload: PinVerifyRequest,
    response: Response,
    db: AsyncSession = Depends(get_db),
):
    ip = get_client_ip(request)
    success, reason = await verify_pin(db, ip, payload.pin.strip())

    if success:
        token = create_session_token(role="admin")
        _set_session_cookies(response, request, token)
        return {
            "ok": True,
            "token": token,
            "role": "admin",
            "user": "Owner / Super Admin",
            "message": "Autentikasi berhasil",
        }

    status_code = (
        429
        if any(
            k in reason.lower()
            for k in ("diblokir", "terlalu banyak", "ditangguhkan", "batas percobaan habis", "tunggu")
        )
        else 400
    )
    return JSONResponse({"ok": False, "error": reason}, status_code=status_code)


@router.post("/login-admin-input")
async def api_login_admin_input(
    request: Request,
    payload: AdminInputLoginRequest,
    response: Response,
    db: AsyncSession = Depends(get_db),
):
    """Login khusus untuk staf Admin Input tanpa perlu verifikasi PIN Telegram."""
    ip = get_client_ip(request)
    success, reason = await verify_admin_input_password(db, ip, payload.password)

    if success:
        token = create_session_token(role="admin_input")
        _set_session_cookies(response, request, token)
        return {
            "ok": True,
            "token": token,
            "role": "admin_input",
            "user": "Admin Input",
            "message": "Login Admin Input berhasil",
        }

    status_code = (
        429
        if any(
            k in reason.lower()
            for k in ("diblokir", "terlalu banyak", "ditangguhkan", "batas percobaan habis", "tunggu")
        )
        else 400
    )
    return JSONResponse({"ok": False, "error": reason}, status_code=status_code)


@router.post("/login-role")
async def api_login_role(
    request: Request,
    payload: RoleLoginRequest,
    response: Response,
    db: AsyncSession = Depends(get_db),
):
    """
    Login masing-masing bagian (Staf Dapur, Purchasing, Gudang, Admin Input)
    menggunakan password / PIN khusus divisi masing-masing.
    """
    ip = get_client_ip(request)
    success, reason, norm_role = await verify_role_password(db, ip, payload.role, payload.password)

    if success:
        token = create_session_token(role=norm_role)
        _set_session_cookies(response, request, token)
        return {
            "ok": True,
            "token": token,
            "role": norm_role,
            "user": ROLE_LABELS.get(norm_role, norm_role),
            "message": reason,
        }

    status_code = (
        429
        if any(
            k in reason.lower()
            for k in ("diblokir", "terlalu banyak", "ditangguhkan", "batas percobaan habis", "tunggu")
        )
        else 400
    )
    return JSONResponse({"ok": False, "error": reason}, status_code=status_code)


@router.post("/sso-exchange")
async def api_sso_exchange(
    request: Request,
    payload: SsoExchangeRequest,
    response: Response,
):
    """Tukarkan token SSO JWT dari HCTeams Hub menjadi cookie sesi HttpOnly."""
    sso_data = verify_sso_jwt(payload.token.strip())
    if not sso_data:
        return JSONResponse(
            {"ok": False, "error": "Token SSO tidak valid atau sudah kedaluwarsa."},
            status_code=401,
        )

    role = resolve_sso_role(sso_data)
    session_token = create_session_token(role=role)
    _set_session_cookies(response, request, session_token)
    return {
        "ok": True,
        "role": role,
        "user": ROLE_LABELS.get(role, role),
    }


class StaffPinLoginRequest(BaseModel):
    staff_code: str = Field(..., min_length=1, max_length=50)
    pin: str = Field(..., min_length=1, max_length=32)


class PasskeyRegisterVerifyRequest(BaseModel):
    credential: dict[str, Any]
    device_name: str | None = None


class PasskeyLoginOptionsRequest(BaseModel):
    staff_code: str | None = None


class PasskeyLoginVerifyRequest(BaseModel):
    challenge_token: str
    credential: dict[str, Any]


@router.get("/staff-directory")
async def api_staff_directory_for_login(db: AsyncSession = Depends(get_db)):
    """Daftar nama & kode staf aktif untuk pemilih akun di layar login (tanpa data sensitif)."""
    items = await staff_auth_service.list_staff_directory_for_login(db)
    return {"ok": True, "items": items}


@router.post("/staff-login-pin")
async def api_staff_login_pin(
    request: Request,
    payload: StaffPinLoginRequest,
    response: Response,
    db: AsyncSession = Depends(get_db),
):
    ok, reason, staff = await staff_auth_service.authenticate_staff_pin(
        db,
        request,
        staff_code=payload.staff_code,
        pin=payload.pin,
    )
    await db.commit()
    if ok and staff:
        token = create_session_token(
            role=staff.role,
            staff_id=staff.id,
            staff_name=staff.name,
            auth_method="staff_pin",
        )
        _set_session_cookies(response, request, token)
        return {
            "ok": True,
            "token": token,
            "role": staff.role,
            "staff_id": staff.id,
            "staff_name": staff.name,
            "user": staff.name,
            "message": reason,
        }

    status_code = (
        429
        if any(k in reason.lower() for k in ("diblokir", "terlalu banyak", "tunggu"))
        else 401
    )
    return JSONResponse({"ok": False, "error": reason}, status_code=status_code)


@router.post("/passkey/register/options", dependencies=[Depends(require_auth)])
async def api_passkey_register_options(
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    identity = get_authenticated_identity(request)
    staff_id = identity.get("staff_id") if identity else None
    if not staff_id:
        raise HTTPException(
            status_code=400,
            detail="Pendaftaran sidik jari hanya untuk akun staf individual. Silakan login menggunakan akun staf terlebih dahulu.",
        )
    options = await staff_auth_service.begin_passkey_registration(
        db, request, staff_id=int(staff_id)
    )
    await db.commit()
    return {"ok": True, "options": options}


@router.post("/passkey/register/verify", dependencies=[Depends(require_auth)])
async def api_passkey_register_verify(
    request: Request,
    payload: PasskeyRegisterVerifyRequest,
    db: AsyncSession = Depends(get_db),
):
    identity = get_authenticated_identity(request)
    staff_id = identity.get("staff_id") if identity else None
    if not staff_id:
        raise HTTPException(
            status_code=400,
            detail="Pendaftaran sidik jari hanya untuk akun staf individual.",
        )
    cred = await staff_auth_service.finish_passkey_registration(
        db,
        request,
        staff_id=int(staff_id),
        credential_payload=payload.credential,
        device_name=payload.device_name,
    )
    await db.commit()
    return {"ok": True, "credential": staff_auth_service.serialize_credential(cred)}


@router.post("/passkey/login/options")
async def api_passkey_login_options(
    request: Request,
    payload: PasskeyLoginOptionsRequest | None = None,
    db: AsyncSession = Depends(get_db),
):
    res = await staff_auth_service.begin_passkey_authentication(
        db,
        request,
        staff_code=payload.staff_code if payload else None,
    )
    await db.commit()
    return {"ok": True, **res}


@router.post("/passkey/login/verify")
async def api_passkey_login_verify(
    request: Request,
    payload: PasskeyLoginVerifyRequest,
    response: Response,
    db: AsyncSession = Depends(get_db),
):
    staff = await staff_auth_service.finish_passkey_authentication(
        db,
        request,
        challenge_token=payload.challenge_token,
        credential_payload=payload.credential,
    )
    await db.commit()
    token = create_session_token(
        role=staff.role,
        staff_id=staff.id,
        staff_name=staff.name,
        auth_method="passkey",
    )
    _set_session_cookies(response, request, token)
    return {
        "ok": True,
        "token": token,
        "role": staff.role,
        "staff_id": staff.id,
        "staff_name": staff.name,
        "user": staff.name,
        "message": f"Login sidik jari berhasil ({staff.name}).",
    }


@router.get("/passkey/my-credentials", dependencies=[Depends(require_auth)])
async def api_my_passkeys(
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    identity = get_authenticated_identity(request)
    staff_id = identity.get("staff_id") if identity else None
    if not staff_id:
        return {"ok": True, "items": []}
    from app.models.staff_auth import StaffAccount

    staff = await db.get(StaffAccount, int(staff_id))
    if not staff:
        return {"ok": True, "items": []}
    items = [
        staff_auth_service.serialize_credential(c)
        for c in (staff.credentials or [])
        if c.revoked_at is None
    ]
    return {"ok": True, "items": items}


@router.delete("/passkey/my-credentials/{credential_id}", dependencies=[Depends(require_auth)])
async def api_revoke_my_passkey(
    credential_id: int,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    identity = get_authenticated_identity(request)
    staff_id = identity.get("staff_id") if identity else None
    if not staff_id:
        raise HTTPException(status_code=403, detail="Hanya akun staf individual yang dapat mencabut passkey miliknya.")
    revoked = await staff_auth_service.revoke_staff_credential(
        db, staff_id=int(staff_id), credential_db_id=credential_id
    )
    await db.commit()
    return {"ok": True, "revoked_count": revoked}


@router.post("/telegram/link-token", dependencies=[Depends(require_auth)])
async def api_my_telegram_link_token(
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    identity = get_authenticated_identity(request)
    staff_id = identity.get("staff_id") if identity else None
    if not staff_id:
        raise HTTPException(
            status_code=400,
            detail="Penautan Bot Telegram hanya untuk akun staf individual.",
        )
    data = await staff_auth_service.generate_staff_telegram_link(db, int(staff_id))
    await db.commit()
    return {"ok": True, **data}


@router.post("/logout")
async def api_logout(response: Response):
    response.delete_cookie(key=SESSION_COOKIE_NAME, path="/")
    response.delete_cookie(key=CSRF_COOKIE_NAME, path="/")
    return {"ok": True, "message": "Berhasil logout"}
