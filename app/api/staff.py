"""
app/api/staff.py — REST API Manajemen Akun Staf, Reset PIN & Pencabutan Passkey (Khusus Owner/Admin).
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, Query, status
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import require_admin_role
from app.database.connection import get_db
from app.services import staff_auth_service

router = APIRouter(prefix="/staff", tags=["staff"])


class StaffAccountCreate(BaseModel):
    staff_code: str = Field(..., min_length=2, max_length=50)
    name: str = Field(..., min_length=1, max_length=120)
    role: str = Field("staff")
    pin: str = Field(..., min_length=4, max_length=32)
    is_active: bool = True
    external_ref: str | None = None


class StaffAccountUpdate(BaseModel):
    name: str | None = Field(None, min_length=1, max_length=120)
    role: str | None = None
    is_active: bool | None = None
    external_ref: str | None = None


class StaffPinResetRequest(BaseModel):
    pin: str = Field(..., min_length=4, max_length=32)


@router.get("", dependencies=[Depends(require_admin_role)])
async def api_list_staff_accounts(
    include_inactive: bool = Query(True),
    db: AsyncSession = Depends(get_db),
):
    items = await staff_auth_service.list_staff_accounts(db, include_inactive=include_inactive)
    return {"ok": True, "items": items}


@router.post("", status_code=status.HTTP_201_CREATED, dependencies=[Depends(require_admin_role)])
async def api_create_staff_account(
    payload: StaffAccountCreate,
    db: AsyncSession = Depends(get_db),
):
    staff = await staff_auth_service.create_staff_account(
        db,
        staff_code=payload.staff_code,
        name=payload.name,
        role=payload.role,
        pin=payload.pin,
        is_active=payload.is_active,
        external_ref=payload.external_ref,
    )
    await db.commit()
    return {"ok": True, "item": staff_auth_service.serialize_staff_account(staff)}


@router.put("/{staff_id}", dependencies=[Depends(require_admin_role)])
async def api_update_staff_account(
    staff_id: int,
    payload: StaffAccountUpdate,
    db: AsyncSession = Depends(get_db),
):
    staff = await staff_auth_service.update_staff_account(
        db,
        staff_id,
        name=payload.name,
        role=payload.role,
        is_active=payload.is_active,
        external_ref=payload.external_ref,
    )
    await db.commit()
    return {"ok": True, "item": staff_auth_service.serialize_staff_account(staff)}


@router.post("/{staff_id}/reset-pin", dependencies=[Depends(require_admin_role)])
async def api_reset_staff_pin(
    staff_id: int,
    payload: StaffPinResetRequest,
    db: AsyncSession = Depends(get_db),
):
    staff = await staff_auth_service.reset_staff_pin(db, staff_id, payload.pin)
    await db.commit()
    return {"ok": True, "item": staff_auth_service.serialize_staff_account(staff)}


@router.delete("/{staff_id}/credentials/{credential_id}", dependencies=[Depends(require_admin_role)])
async def api_revoke_staff_credential(
    staff_id: int,
    credential_id: int,
    db: AsyncSession = Depends(get_db),
):
    revoked = await staff_auth_service.revoke_staff_credential(
        db, staff_id=staff_id, credential_db_id=credential_id
    )
    await db.commit()
    return {"ok": True, "revoked_count": revoked}


@router.post("/{staff_id}/revoke-all-passkeys", dependencies=[Depends(require_admin_role)])
async def api_revoke_all_staff_passkeys(
    staff_id: int,
    db: AsyncSession = Depends(get_db),
):
    revoked = await staff_auth_service.revoke_staff_credential(
        db, staff_id=staff_id, revoke_all=True
    )
    await db.commit()
    return {"ok": True, "revoked_count": revoked}


@router.post("/{staff_id}/telegram-link", dependencies=[Depends(require_admin_role)])
async def api_generate_staff_telegram_link(
    staff_id: int,
    db: AsyncSession = Depends(get_db),
):
    data = await staff_auth_service.generate_staff_telegram_link(db, staff_id)
    await db.commit()
    return {"ok": True, **data}


@router.delete("/{staff_id}/telegram-link", dependencies=[Depends(require_admin_role)])
async def api_unlink_staff_telegram(
    staff_id: int,
    db: AsyncSession = Depends(get_db),
):
    staff = await staff_auth_service.unlink_staff_telegram(db, staff_id)
    await db.commit()
    return {"ok": True, "item": staff_auth_service.serialize_staff_account(staff)}
