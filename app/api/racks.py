"""
app/api/racks.py — REST API Manajemen Rak (Bahan/Kemasan & Display Produk) & Kartu Stok QR Transaksional.
"""
from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, Query, Request, status
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import ensure_telegram_linked_for_request, get_current_actor_info, get_current_role, require_roles
from app.database.connection import get_db
from app.services import rack_service
from app.services.staff_activity_notifier import notify_staff_activity

router = APIRouter(prefix="/racks", tags=["racks"])

RACK_READ_ROLES = Depends(require_roles("admin", "manager", "warehouse", "staff", "purchasing", "accountant"))
RACK_MANAGE_ROLES = Depends(require_roles("admin", "manager", "warehouse"))
RACK_TRANSACT_ROLES = Depends(require_roles("admin", "manager", "warehouse", "staff"))


def _can_view_rack_financials(request: Request) -> bool:
    return get_current_role(request) in ("admin", "accountant", "purchasing")


class RackCreateRequest(BaseModel):
    code: str = Field(..., min_length=1, max_length=50)
    name: str = Field(..., min_length=1, max_length=160)
    rack_type: str = Field("material")
    zone: Optional[str] = None
    fixed_asset_id: Optional[int] = None
    description: Optional[str] = None
    is_active: bool = True


class RackUpdateRequest(BaseModel):
    code: Optional[str] = Field(None, min_length=1, max_length=50)
    name: Optional[str] = Field(None, min_length=1, max_length=160)
    rack_type: Optional[str] = None
    zone: Optional[str] = None
    fixed_asset_id: Optional[int] = None
    description: Optional[str] = None
    is_active: Optional[bool] = None


class RackItemAssignIn(BaseModel):
    master_item_id: Optional[int] = None
    storefront_sku_id: Optional[int] = None
    min_qty: Optional[float] = Field(None, ge=0)
    max_qty: Optional[float] = Field(None, ge=0)
    tracking_mode: Optional[str] = None
    layer_label: Optional[str] = Field(None, max_length=80)
    sort_order: Optional[int] = None


class RackItemsSetRequest(BaseModel):
    items: list[RackItemAssignIn]
    force_remove_nonzero: bool = False


class RackTransactionRequest(BaseModel):
    rack_item_id: int
    action: str
    qty: float = Field(..., ge=0)
    unit: Optional[str] = None
    packaging_id: Optional[int] = None
    target_rack_id: Optional[int] = None
    sync_to_global: bool = False
    notes: Optional[str] = None


@router.get("", dependencies=[RACK_READ_ROLES])
async def api_list_racks(
    rack_type: Optional[str] = Query(None),
    zone: Optional[str] = Query(None),
    search: Optional[str] = Query(None),
    include_inactive: bool = Query(False),
    db: AsyncSession = Depends(get_db),
):
    items = await rack_service.list_racks(
        db,
        rack_type=rack_type,
        zone=zone,
        search=search,
        include_inactive=include_inactive,
    )
    return {"ok": True, "racks": items}


@router.get("/unassigned", dependencies=[RACK_READ_ROLES])
async def api_list_unassigned_materials(
    search: Optional[str] = Query(None),
    db: AsyncSession = Depends(get_db),
):
    items = await rack_service.get_unassigned_materials(db, search=search)
    return {"ok": True, "items": items}


@router.get("/asset-candidates", dependencies=[RACK_READ_ROLES])
async def api_list_asset_rack_candidates(
    search: Optional[str] = Query(None),
    db: AsyncSession = Depends(get_db),
):
    """Daftar aset tetap aktif yang bisa dipilih sebagai lokasi rak/display bahan, kemasan, atau produk."""
    items = await rack_service.list_asset_rack_candidates(db, search=search)
    return {"ok": True, "assets": items}


@router.post("", status_code=status.HTTP_201_CREATED, dependencies=[RACK_MANAGE_ROLES])
async def api_create_rack(
    payload: RackCreateRequest,
    db: AsyncSession = Depends(get_db),
):
    rack = await rack_service.create_rack(db, payload.model_dump())
    await db.commit()
    detail = await rack_service.get_rack_detail(db, rack_id=rack.id, include_financial=False)
    return {"ok": True, **detail}


@router.put("/{rack_id}", dependencies=[RACK_MANAGE_ROLES])
async def api_update_rack(
    rack_id: int,
    payload: RackUpdateRequest,
    db: AsyncSession = Depends(get_db),
):
    await rack_service.update_rack(db, rack_id, payload.model_dump(exclude_unset=True))
    await db.commit()
    detail = await rack_service.get_rack_detail(db, rack_id=rack_id, include_financial=False)
    return {"ok": True, **detail}


@router.put("/{rack_id}/items", dependencies=[RACK_MANAGE_ROLES])
async def api_set_rack_items(
    rack_id: int,
    payload: RackItemsSetRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    await rack_service.set_rack_items(
        db,
        rack_id,
        [it.model_dump() for it in payload.items],
        force_remove_nonzero=payload.force_remove_nonzero,
    )
    await db.commit()
    detail = await rack_service.get_rack_detail(
        db, rack_id=rack_id, include_financial=_can_view_rack_financials(request)
    )
    return {"ok": True, **detail}


@router.get("/label/{qr_token}", dependencies=[RACK_READ_ROLES])
async def api_get_rack_by_qr(
    qr_token: str,
    request: Request,
    limit: int = Query(40, ge=1, le=200),
    db: AsyncSession = Depends(get_db),
):
    """Endpoint scan QR Rak (wajib login). Menyembunyikan nilai Rupiah untuk staf/manager/gudang."""
    detail = await rack_service.get_rack_detail(
        db,
        qr_token=qr_token,
        include_financial=_can_view_rack_financials(request),
        movement_limit=limit,
    )
    return {"ok": True, **detail}


@router.get("/{rack_id}", dependencies=[RACK_READ_ROLES])
async def api_get_rack_detail(
    rack_id: int,
    request: Request,
    limit: int = Query(40, ge=1, le=200),
    db: AsyncSession = Depends(get_db),
):
    detail = await rack_service.get_rack_detail(
        db,
        rack_id=rack_id,
        include_financial=_can_view_rack_financials(request),
        movement_limit=limit,
    )
    return {"ok": True, **detail}


@router.post("/{rack_id}/transactions", status_code=status.HTTP_201_CREATED, dependencies=[RACK_TRANSACT_ROLES])
async def api_create_rack_transaction(
    rack_id: int,
    payload: RackTransactionRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    await ensure_telegram_linked_for_request(db, request)
    actor_info = get_current_actor_info(request)
    tx_res = await rack_service.execute_rack_transaction(
        db,
        rack_id=rack_id,
        rack_item_id=payload.rack_item_id,
        action=payload.action,
        qty=payload.qty,
        unit=payload.unit,
        packaging_id=payload.packaging_id,
        target_rack_id=payload.target_rack_id,
        sync_to_global=payload.sync_to_global,
        notes=payload.notes,
        actor_info=actor_info,
    )
    await db.commit()
    detail = await rack_service.get_rack_detail(
        db,
        rack_id=rack_id,
        include_financial=_can_view_rack_financials(request),
    )
    rack_info = detail.get("rack") or {}
    item_info = next((it for it in (detail.get("items") or []) if it["id"] == payload.rack_item_id), {})
    await notify_staff_activity(
        db,
        actor_info=actor_info,
        title=f"Kartu Stok Rak [{rack_info.get('code', rack_id)}]",
        lines=[
            f"📦 *Rak:* {rack_info.get('name', '-')}",
            f"🔖 *Aksi:* {payload.action.upper()} · {item_info.get('item_name', '-')}",
            f"🔢 *Qty Input:* {payload.qty:g} {payload.unit or item_info.get('base_unit', '')}",
            f"📊 *Sisa di Rak:* {tx_res.get('balance_after_base', 0):g} {item_info.get('base_unit', '')}",
            *(["📝 *Catatan:* " + payload.notes] if payload.notes else []),
        ],
        channel="report",
    )
    return {"ok": True, "transaction": tx_res, **detail}
