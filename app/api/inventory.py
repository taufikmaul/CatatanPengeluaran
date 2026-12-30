"""
app/api/inventory.py : REST API modul inventory bahan baku, lot FEFO, opname fisik, reorder, dan akuntansi paralel.
"""
from __future__ import annotations

from datetime import date
from typing import Optional

from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, UploadFile, status
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import ensure_telegram_linked_for_request, get_current_actor_info, get_current_role, require_admin_role, require_roles, validate_upload_file
from app.services.staff_activity_notifier import notify_staff_activity
from app.database.connection import get_db
from app.services.accounting_extras_helper import (
    compute_period_accounting_deltas,
    get_inventory_accounting_config,
)
from app.services.inventory_service import (
    create_opening_balance,
    create_reorder_draft_pr,
    export_opname_template_file,
    get_hpp_recipe_vs_actual_report,
    get_item_ledger_detail,
    get_reorder_and_expiry_alerts,
    list_inventory_stock_overview,
    list_material_opname_sessions,
    list_opname_division_templates,
    parse_opname_template_upload,
    reset_opname_division_templates,
    save_opname_division_templates,
    send_daily_inventory_telegram_alert,
    set_inventory_accounting_mode,
    submit_material_opname_session,
    update_item_stock_config,
)

router = APIRouter(prefix="/inventory", tags=["inventory"])

ALL_INVENTORY_ROLES = Depends(require_roles("admin", "manager", "accountant", "admin_input", "warehouse", "purchasing", "staff"))
WAREHOUSE_ADMIN_ROLES = Depends(require_roles("admin", "manager", "admin_input", "warehouse"))
OPNAME_ROLES = Depends(require_roles("admin", "manager", "admin_input", "warehouse", "staff"))
CONFIG_STOCK_ROLES = Depends(require_roles("admin", "manager", "purchasing", "warehouse"))
REORDER_ROLES = Depends(require_roles("admin", "manager", "admin_input", "purchasing", "warehouse"))
ALERT_TRIGGER_ROLES = Depends(require_roles("admin", "manager", "purchasing", "warehouse"))


def _can_view_financial_values(request: Request) -> bool:
    return get_current_role(request) in ("admin", "accountant", "admin_input", "purchasing")


def _mask_overview_financials(data: dict) -> dict:
    summary = dict(data.get("summary") or {})
    summary["total_value"] = 0.0
    items = [
        {**it, "value_total": 0.0, "avg_cost_base": 0.0}
        for it in (data.get("items") or [])
    ]
    return {"summary": summary, "items": items}


def _mask_ledger_financials(data: dict) -> dict:
    item = {**data.get("item", {}), "value_total": 0.0, "avg_cost_base": 0.0}
    movements = [
        {**mv, "unit_cost_base": 0.0, "value_delta": 0.0}
        for mv in (data.get("movements") or [])
    ]
    lots = [
        {**lt, "unit_cost_base": 0.0}
        for lt in (data.get("lots") or [])
    ]
    return {"item": item, "movements": movements, "lots": lots}


def _mask_opname_session(session: dict) -> dict:
    return {
        **session,
        "total_expected_value": 0.0,
        "total_physical_value": 0.0,
        "total_variance_value": 0.0,
        "lines": [
            {**ln, "unit_cost_base": 0.0, "variance_value": 0.0}
            for ln in (session.get("lines") or [])
        ],
    }


class StockConfigUpdate(BaseModel):
    is_stocked: Optional[bool] = None
    min_stock: Optional[float] = Field(None, ge=0)
    clear_min_stock: bool = False


class OpeningBalanceCreate(BaseModel):
    master_item_id: int
    qty: float = Field(..., gt=0)
    unit: Optional[str] = None
    unit_cost: Optional[float] = Field(None, ge=0)
    total_value: Optional[float] = Field(None, ge=0)
    movement_date: Optional[date] = None
    expired_date: Optional[date] = None
    notes: Optional[str] = None


class MaterialOpnameLineIn(BaseModel):
    master_item_id: int
    physical_qty: float = Field(..., ge=0)
    unit: Optional[str] = None
    packaging_id: Optional[int] = None
    is_anomaly_confirmed: bool = False
    notes: Optional[str] = None


class MaterialOpnameSessionCreate(BaseModel):
    opname_date: Optional[date] = None
    title: Optional[str] = "Opname Bahan Baku"
    category_filter: Optional[str] = None
    performed_by: Optional[str] = None
    notes: Optional[str] = None
    sync_to_accounting_opname: bool = False
    lines: list[MaterialOpnameLineIn]


class ReorderDraftRequest(BaseModel):
    master_item_ids: Optional[list[int]] = None
    as_of_date: Optional[date] = None


class NotifyTelegramAlertsRequest(BaseModel):
    today_date: Optional[date] = None
    force: bool = False


class AccountingModeRequest(BaseModel):
    mode: str
    cutover_date: Optional[date] = None


class OpnameDivisionTemplateIn(BaseModel):
    id: Optional[str] = None
    name: str
    default_staff: str = ""
    schedule_hint: str = "Mingguan"
    categories: list[str] = Field(default_factory=list)
    description: str = ""


class OpnameTemplatesUpdatePayload(BaseModel):
    templates: list[OpnameDivisionTemplateIn]


@router.get("/summary", dependencies=[ALL_INVENTORY_ROLES])
async def api_inventory_summary(request: Request, db: AsyncSession = Depends(get_db)):
    overview = await list_inventory_stock_overview(db, only_stocked=True)
    if not _can_view_financial_values(request):
        overview = _mask_overview_financials(overview)
    acc_cfg = await get_inventory_accounting_config(db)
    return {
        "ok": True,
        "summary": overview["summary"],
        "accounting_mode": acc_cfg["mode"],
        "cutover_date": acc_cfg["cutover_date"],
        "can_view_financial": _can_view_financial_values(request),
    }


@router.get("/items", dependencies=[ALL_INVENTORY_ROLES])
async def api_inventory_items(
    request: Request,
    search: Optional[str] = Query(None),
    category: Optional[str] = Query(None),
    only_stocked: bool = Query(True),
    only_low_stock: bool = Query(False),
    status_filter: Optional[str] = Query(None),
    db: AsyncSession = Depends(get_db),
):
    overview = await list_inventory_stock_overview(
        db,
        search=search,
        category=category,
        only_stocked=only_stocked,
        only_low_stock=only_low_stock,
    )
    items = overview["items"]
    if status_filter == "low_stock":
        items = [it for it in items if it["is_low_stock"]]
    elif status_filter == "deficit":
        items = [it for it in items if it["is_deficit"]]
    elif status_filter == "expiring":
        items = [it for it in items if it["is_expiring_soon"]]
    overview["items"] = items

    can_view_fin = _can_view_financial_values(request)
    if not can_view_fin:
        overview = _mask_overview_financials(overview)
    return {
        "ok": True,
        "can_view_financial": can_view_fin,
        **overview,
    }


@router.get("/items/{master_item_id}/ledger", dependencies=[ALL_INVENTORY_ROLES])
async def api_inventory_item_ledger(
    master_item_id: int,
    request: Request,
    limit: int = Query(100, ge=1, le=500),
    db: AsyncSession = Depends(get_db),
):
    detail = await get_item_ledger_detail(db, master_item_id, limit=limit)
    can_view_fin = _can_view_financial_values(request)
    if not can_view_fin:
        detail = _mask_ledger_financials(detail)
    return {
        "ok": True,
        "can_view_financial": can_view_fin,
        **detail,
    }


@router.put("/items/{master_item_id}/stock-config", dependencies=[CONFIG_STOCK_ROLES])
async def api_update_item_stock_config(
    master_item_id: int,
    payload: StockConfigUpdate,
    db: AsyncSession = Depends(get_db),
):
    mi = await update_item_stock_config(
        db,
        master_item_id,
        is_stocked=payload.is_stocked,
        min_stock=payload.min_stock,
        clear_min_stock=payload.clear_min_stock,
    )
    await db.commit()
    return {
        "ok": True,
        "master_item_id": mi.id,
        "is_stocked": bool(mi.is_stocked),
        "min_stock": float(mi.min_stock) if mi.min_stock is not None else None,
    }


@router.post("/opening-balance", status_code=status.HTTP_201_CREATED, dependencies=[WAREHOUSE_ADMIN_ROLES])
async def api_create_opening_balance(
    payload: OpeningBalanceCreate,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    actor = f"dashboard:{get_current_role(request)}"
    res = await create_opening_balance(
        db,
        master_item_id=payload.master_item_id,
        qty=payload.qty,
        unit=payload.unit,
        unit_cost=payload.unit_cost,
        total_value=payload.total_value,
        movement_date=payload.movement_date,
        expired_date=payload.expired_date,
        notes=payload.notes,
        actor=actor,
    )
    await db.commit()
    if not _can_view_financial_values(request):
        res = {**res, "unit_cost_base": 0.0, "value_delta": 0.0}
    return {"ok": True, **res}


@router.get("/opname-templates", dependencies=[ALL_INVENTORY_ROLES])
async def api_list_opname_division_templates(db: AsyncSession = Depends(get_db)):
    templates = await list_opname_division_templates(db)
    return {"ok": True, "templates": templates}


@router.put("/opname-templates", dependencies=[CONFIG_STOCK_ROLES])
async def api_update_opname_division_templates(
    payload: OpnameTemplatesUpdatePayload,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    actor = f"dashboard:{get_current_role(request)}"
    templates = await save_opname_division_templates(
        db,
        [t.model_dump() for t in payload.templates],
        actor=actor,
    )
    await db.commit()
    return {"ok": True, "templates": templates}


@router.post("/opname-templates/reset", dependencies=[CONFIG_STOCK_ROLES])
async def api_reset_opname_division_templates(
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    actor = f"dashboard:{get_current_role(request)}"
    templates = await reset_opname_division_templates(db, actor=actor)
    await db.commit()
    return {"ok": True, "templates": templates}


@router.get("/opname-templates/export", dependencies=[OPNAME_ROLES])
async def api_export_opname_division_template(
    template_id: str = Query("gudang_semua"),
    format: str = Query("xlsx"),
    blind_mode: bool = Query(True),
    opname_date: Optional[date] = Query(None),
    staff_name: Optional[str] = Query(None),
    db: AsyncSession = Depends(get_db),
):
    file_bytes, media_type, filename = await export_opname_template_file(
        db,
        template_id=template_id,
        fmt=format,
        blind_mode=blind_mode,
        opname_date=opname_date,
        staff_name=staff_name,
    )
    return Response(
        content=file_bytes,
        media_type=media_type,
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.post("/opname-templates/import-parse", dependencies=[OPNAME_ROLES])
async def api_parse_opname_template_upload(
    file: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
):
    content = await file.read()
    validate_upload_file(content, file.filename, (".xlsx", ".csv"), file.content_type)
    parsed = await parse_opname_template_upload(
        db,
        content=content,
        filename=file.filename or "opname.xlsx",
    )
    return {"ok": True, **parsed}


@router.get("/opname-sessions", dependencies=[OPNAME_ROLES])
async def api_list_material_opname_sessions(
    request: Request,
    limit: int = Query(50, ge=1, le=200),
    db: AsyncSession = Depends(get_db),
):
    sessions = await list_material_opname_sessions(db, limit=limit)
    can_view_fin = _can_view_financial_values(request)
    if not can_view_fin:
        sessions = [_mask_opname_session(s) for s in sessions]
    return {"ok": True, "can_view_financial": can_view_fin, "sessions": sessions}


@router.post("/opname-sessions", status_code=status.HTTP_201_CREATED, dependencies=[OPNAME_ROLES])
async def api_create_material_opname_session(
    payload: MaterialOpnameSessionCreate,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    await ensure_telegram_linked_for_request(db, request)
    actor_info = get_current_actor_info(request)
    role = actor_info["role"]
    if payload.sync_to_accounting_opname and role != "admin":
        raise HTTPException(
            status_code=403,
            detail="Sinkronisasi ke Stock Opname Akuntansi hanya dapat dilakukan oleh Owner/Admin.",
        )
    session = await submit_material_opname_session(db, payload.model_dump(), actor=actor_info["actor"])
    await db.commit()
    await notify_staff_activity(
        db,
        actor_info=actor_info,
        title="Opname Bahan Baku",
        lines=[
            f"📋 *Sesi:* {payload.title or 'Opname Bahan Baku'}",
            f"📦 *Jumlah Item:* {len(payload.lines or [])} item",
        ],
        channel="report",
    )
    if not _can_view_financial_values(request):
        session = _mask_opname_session(session)
    return {"ok": True, "session": session}


@router.get("/alerts", dependencies=[ALL_INVENTORY_ROLES])
async def api_inventory_alerts(
    as_of_date: Optional[date] = Query(None),
    expiry_days_ahead: int = Query(7, ge=0, le=90),
    db: AsyncSession = Depends(get_db),
):
    alerts = await get_reorder_and_expiry_alerts(
        db, as_of_date=as_of_date, expiry_days_ahead=expiry_days_ahead
    )
    return {"ok": True, **alerts}


@router.post("/reorder-draft", dependencies=[REORDER_ROLES])
async def api_create_reorder_draft(
    payload: ReorderDraftRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    actor = f"Inventory ({get_current_role(request)})"
    req = await create_reorder_draft_pr(
        db,
        master_item_ids=payload.master_item_ids,
        as_of_date=payload.as_of_date,
        actor=actor,
    )
    await db.commit()
    return {
        "ok": True,
        "created": req is not None,
        "request_id": req.id if req else None,
        "request_number": req.request_number if req else None,
    }


@router.post("/alerts/notify-telegram", dependencies=[ALERT_TRIGGER_ROLES])
async def api_notify_inventory_alerts_telegram(
    payload: NotifyTelegramAlertsRequest,
    db: AsyncSession = Depends(get_db),
):
    res = await send_daily_inventory_telegram_alert(
        db, today_date=payload.today_date, force=payload.force
    )
    await db.commit()
    return {"ok": True, **res}


@router.get("/hpp-comparison", dependencies=[Depends(require_roles("admin", "accountant"))])
async def api_inventory_hpp_comparison(
    month: Optional[int] = Query(None, ge=1, le=12),
    year: Optional[int] = Query(None, ge=2020, le=2100),
    start_date: Optional[date] = Query(None),
    end_date: Optional[date] = Query(None),
    db: AsyncSession = Depends(get_db),
):
    today = date.today()
    if start_date and end_date:
        s_date, e_date = start_date, end_date
        if e_date <= s_date:
            raise HTTPException(status_code=400, detail="end_date harus setelah start_date.")
    else:
        m = month or today.month
        y = year or today.year
        s_date = date(y, m, 1)
        e_date = date(y + (1 if m == 12 else 0), 1 if m == 12 else m + 1, 1)

    report = await get_hpp_recipe_vs_actual_report(db, start_date=s_date, end_date=e_date)
    ext = await compute_period_accounting_deltas(db, s_date, e_date)
    return {
        "ok": True,
        **report,
        "inventory_parallel": ext.get("inventory_parallel"),
    }


@router.get("/accounting-mode", dependencies=[Depends(require_admin_role)])
async def api_get_inventory_accounting_mode(db: AsyncSession = Depends(get_db)):
    cfg = await get_inventory_accounting_config(db)
    return {"ok": True, **cfg}


@router.post("/accounting-mode", dependencies=[Depends(require_admin_role)])
async def api_set_inventory_accounting_mode(
    payload: AccountingModeRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    actor = f"dashboard:{get_current_role(request)}"
    cfg = await set_inventory_accounting_mode(
        db, mode=payload.mode, cutover_date=payload.cutover_date, actor=actor
    )
    await db.commit()
    return {"ok": True, **cfg}
