"""
app/api/storefront_opname.py — REST API MVP untuk Opname Etalase Harian Smartphone.
"""
from __future__ import annotations

from datetime import date
from typing import Optional

from fastapi import APIRouter, Depends, File, Form, Query, Request, Response, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import ensure_telegram_linked_for_request, get_current_actor_info, get_current_role, require_roles, validate_upload_file
from app.services.staff_activity_notifier import notify_staff_activity
from app.api.schemas import StorefrontOpnameSubmit, StorefrontSkuCreate
from app.database.connection import get_db
from app.services.google_sheet_fetch import fetch_google_sheet_as_xlsx
from app.services.storefront_opname_import_service import import_storefront_opname_bytes
from app.services.storefront_opname_service import (
    create_storefront_sku,
    export_storefront_opname_dashboard_csv,
    get_daily_opname,
    get_storefront_opname_dashboard,
    list_opname_history,
    list_storefront_skus,
    send_opname_closing_telegram_notification,
    submit_daily_opname,
    toggle_storefront_sku_active,
)

router = APIRouter(prefix="/opname-etalase", tags=["Storefront Opname"])

_READ_ROLES = ("admin", "manager", "admin_input", "staff", "warehouse", "purchasing")
_WRITE_ROLES = ("admin", "manager", "admin_input", "staff", "warehouse")
_ADMIN_CATALOG_ROLES = ("admin", "manager", "admin_input")


@router.get("/skus", dependencies=[Depends(require_roles(*_READ_ROLES))])
async def api_list_storefront_skus(
    include_inactive: bool = Query(True),
    db: AsyncSession = Depends(get_db),
):
    data = await list_storefront_skus(db, include_inactive=include_inactive)
    await db.commit()
    return {"ok": True, **data}


@router.post("/skus", dependencies=[Depends(require_roles(*_ADMIN_CATALOG_ROLES))])
async def api_create_storefront_sku(
    payload: StorefrontSkuCreate,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    role = get_current_role(request)
    item = await create_storefront_sku(db, payload.model_dump(), actor=f"dashboard:{role}")
    await db.commit()
    return {"ok": True, "item": item}


@router.patch("/skus/{sku_id}/toggle", dependencies=[Depends(require_roles(*_ADMIN_CATALOG_ROLES))])
async def api_toggle_storefront_sku(
    sku_id: int,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    role = get_current_role(request)
    item = await toggle_storefront_sku_active(db, sku_id, actor=f"dashboard:{role}")
    await db.commit()
    return {"ok": True, "item": item}


@router.get("/daily", dependencies=[Depends(require_roles(*_READ_ROLES))])
async def api_get_daily_opname(
    opname_date: Optional[date] = Query(None),
    db: AsyncSession = Depends(get_db),
):
    target_date = opname_date or date.today()
    data = await get_daily_opname(db, target_date)
    await db.commit()
    return {"ok": True, **data}


@router.post("/daily/submit", dependencies=[Depends(require_roles(*_WRITE_ROLES))])
async def api_submit_daily_opname(
    payload: StorefrontOpnameSubmit,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    await ensure_telegram_linked_for_request(db, request)
    actor_info = get_current_actor_info(request)
    role = actor_info["role"]
    data = await submit_daily_opname(
        db,
        payload.model_dump(),
        actor=actor_info["actor"],
        role=role,
    )
    await db.commit()
    target_date = date.fromisoformat(data["opname_date"])
    telegram_sent = await send_opname_closing_telegram_notification(db, target_date, data)
    await notify_staff_activity(
        db,
        actor_info=actor_info,
        title="Opname Etalase Harian",
        lines=[
            f"📅 *Tanggal:* {data['opname_date']}",
            f"🧁 *SKU Diisi:* {len(payload.lines or [])} item",
        ],
        channel="opname",
        send_group=False,
    )
    return {"ok": True, "telegram_sent": telegram_sent, **data}


@router.get("/history", dependencies=[Depends(require_roles(*_READ_ROLES))])
async def api_list_opname_history(
    start_date: Optional[date] = Query(None),
    end_date: Optional[date] = Query(None),
    only_variance: bool = Query(False),
    only_return: bool = Query(False),
    limit: int = Query(30, ge=1, le=90),
    db: AsyncSession = Depends(get_db),
):
    items = await list_opname_history(
        db,
        start_date=start_date,
        end_date=end_date,
        only_variance=only_variance,
        only_return=only_return,
        limit=limit,
    )
    return {"ok": True, "items": items}


@router.get("/dashboard", dependencies=[Depends(require_roles(*_READ_ROLES))])
async def api_get_storefront_opname_dashboard(
    request: Request,
    year: Optional[int] = Query(None, ge=2000, le=2100),
    month: Optional[int] = Query(None, ge=1, le=12),
    month_end: Optional[int] = Query(None, ge=1, le=12),
    start_date: Optional[date] = Query(None),
    end_date: Optional[date] = Query(None),
    category: Optional[str] = Query(None, max_length=100),
    include_draft: bool = Query(False),
    db: AsyncSession = Depends(get_db),
):
    role = get_current_role(request)
    include_financials = role in ("admin", "admin_input", "purchasing")
    data = await get_storefront_opname_dashboard(
        db,
        year=year,
        month=month,
        month_end=month_end,
        start_date=start_date,
        end_date=end_date,
        category=category,
        include_draft=include_draft,
        include_financials=include_financials,
    )
    return {"ok": True, **data}


@router.get("/dashboard/export", dependencies=[Depends(require_roles(*_READ_ROLES))])
async def api_export_storefront_opname_dashboard(
    request: Request,
    year: Optional[int] = Query(None, ge=2000, le=2100),
    month: Optional[int] = Query(None, ge=1, le=12),
    month_end: Optional[int] = Query(None, ge=1, le=12),
    start_date: Optional[date] = Query(None),
    end_date: Optional[date] = Query(None),
    category: Optional[str] = Query(None, max_length=100),
    include_draft: bool = Query(False),
    db: AsyncSession = Depends(get_db),
):
    role = get_current_role(request)
    include_financials = role in ("admin", "admin_input", "purchasing")
    report = await get_storefront_opname_dashboard(
        db,
        year=year,
        month=month,
        month_end=month_end,
        start_date=start_date,
        end_date=end_date,
        category=category,
        include_draft=include_draft,
        include_financials=include_financials,
    )
    csv_text = export_storefront_opname_dashboard_csv(report)
    filename = f"rekap-opname-etalase-{report['period']['start_date']}_{report['period']['end_date']}.csv"
    return Response(
        content=csv_text.encode("utf-8"),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


class StorefrontOpnameGoogleSheetImportRequest(BaseModel):
    sheet_url: str = Field(..., min_length=10, max_length=500)
    dry_run: bool = True
    months: Optional[list[str]] = None
    overwrite_existing: bool = False


def _parse_months_csv(raw_months: Optional[str]) -> Optional[list[str]]:
    if not raw_months:
        return None
    parts = [p.strip() for p in raw_months.split(",") if p.strip()]
    return parts or None


@router.post("/import/excel", dependencies=[Depends(require_roles(*_ADMIN_CATALOG_ROLES))])
async def api_import_opname_excel(
    request: Request,
    file: UploadFile = File(...),
    dry_run: bool = Form(True),
    months: Optional[str] = Form(None),
    overwrite_existing: bool = Form(False),
    db: AsyncSession = Depends(get_db),
):
    content = await file.read()
    validate_upload_file(content, file.filename, (".xlsx",), file.content_type)
    role = get_current_role(request)
    res = await import_storefront_opname_bytes(
        db,
        content,
        source_name=file.filename or "opname.xlsx",
        dry_run=dry_run,
        months=_parse_months_csv(months),
        overwrite_existing=overwrite_existing,
        create_missing_skus=True,
        actor=f"dashboard:{role}:opname_excel_import",
    )
    if not dry_run:
        await db.commit()
    return {"ok": True, **res}


@router.post("/import/google-sheet", dependencies=[Depends(require_roles(*_ADMIN_CATALOG_ROLES))])
async def api_import_opname_google_sheet(
    payload: StorefrontOpnameGoogleSheetImportRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    sheet_id, content = await fetch_google_sheet_as_xlsx(payload.sheet_url)
    role = get_current_role(request)
    res = await import_storefront_opname_bytes(
        db,
        content,
        source_name=f"Google Sheet ({sheet_id})",
        dry_run=payload.dry_run,
        months=payload.months,
        overwrite_existing=payload.overwrite_existing,
        create_missing_skus=True,
        actor=f"dashboard:{role}:opname_gsheet_import",
    )
    if not payload.dry_run:
        await db.commit()
    return {"ok": True, "sheet_id": sheet_id, **res}
