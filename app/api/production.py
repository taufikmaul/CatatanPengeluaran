"""
app/api/production.py - REST API untuk Catatan Produksi, Saldo Cake Stock, Mapping Custom, & Dashboard.
"""
from __future__ import annotations

from datetime import date
from typing import Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, UploadFile, status
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import ensure_telegram_linked_for_request, get_current_actor_info, get_current_role, require_roles, validate_upload_file
from app.services.staff_activity_notifier import notify_staff_activity
from app.database.connection import get_db
from app.services.google_sheet_fetch import fetch_google_sheet_as_xlsx
from app.services.production_ai_service import (
    extract_production_from_text,
    match_and_validate_production_items,
)
from app.services.production_catalog_service import (
    delete_custom_mapping,
    list_custom_mappings,
    list_production_catalog,
    sync_production_catalog,
    upsert_custom_mapping,
)
from app.services.production_excel_import_service import import_production_excel_bytes
from app.models.production import ProductionEntry
from app.services.production_service import (
    adjust_base_cake_stock,
    create_production_batch,
    delete_production_entry,
    export_production_dashboard_csv,
    get_base_cake_stock_status,
    get_production_dashboard,
    get_yesterday_pattern,
    list_production_batches,
    list_production_entries,
    update_production_entry,
)

router = APIRouter(prefix="/production", tags=["Production"])

_READ_ROLES = ("admin", "manager", "admin_input", "staff", "warehouse", "purchasing")
_WRITE_ROLES = ("admin", "manager", "admin_input", "staff", "warehouse")
_ADMIN_CATALOG_ROLES = ("admin", "admin_input")


class ProductionEntryInput(BaseModel):
    stream_type: str = Field(..., pattern="^(cake_stock|cake_ready|custom|batch_pastry)$")
    menu_product_id: Optional[int] = None
    product_name_snapshot: Optional[str] = Field(None, max_length=255)
    category_snapshot: Optional[str] = Field(None, max_length=100)
    flavor: Optional[str] = Field(None, max_length=100)
    size_label: Optional[str] = Field(None, max_length=60)
    qty_good: float = Field(0.0, ge=0)
    qty_reject: float = Field(0.0, ge=0)
    reject_reason: Optional[str] = Field(None, max_length=100)
    notes: Optional[str] = None


class ProductionBatchCreate(BaseModel):
    production_date: Optional[date] = None
    source_channel: str = Field("web_quick", max_length=30)
    performed_by: Optional[str] = Field(None, max_length=120)
    raw_input_text: Optional[str] = None
    notes: Optional[str] = None
    entries: list[ProductionEntryInput] = Field(..., min_length=1)


class ProductionEntryUpdate(BaseModel):
    production_date: Optional[date] = None
    stream_type: Optional[str] = Field(None, pattern="^(cake_stock|cake_ready|custom|batch_pastry)$")
    menu_product_id: Optional[int] = None
    product_name_snapshot: Optional[str] = Field(None, max_length=255)
    category_snapshot: Optional[str] = Field(None, max_length=100)
    flavor: Optional[str] = Field(None, max_length=100)
    size_label: Optional[str] = Field(None, max_length=60)
    qty_good: Optional[float] = Field(None, ge=0)
    qty_reject: Optional[float] = Field(None, ge=0)
    reject_reason: Optional[str] = Field(None, max_length=100)
    notes: Optional[str] = None


class ParseProductionTextRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=4000)


class BaseCakeAdjustRequest(BaseModel):
    base_menu_product_id: int
    ledger_type: str = Field("stock_adjustment", pattern="^(opening_balance|stock_adjustment)$")
    movement_date: Optional[date] = None
    delta_qty: Optional[float] = None
    target_physical_qty: Optional[float] = None
    notes: str = Field(..., min_length=2, max_length=500)


class CustomMappingUpsertRequest(BaseModel):
    custom_flavor: str = Field(..., min_length=1, max_length=100)
    size_label: str = Field(..., min_length=1, max_length=60)
    base_menu_product_id: int
    qty_per_unit: float = Field(1.0, gt=0)
    is_active: bool = True


class ProductionGoogleSheetImportRequest(BaseModel):
    sheet_url: str = Field(..., min_length=10, max_length=500)
    dry_run: bool = True
    year: Optional[int] = Field(None, ge=2000, le=2100)
    month: Optional[int] = Field(None, ge=1, le=12)


@router.get("/catalog", dependencies=[Depends(require_roles(*_READ_ROLES))])
async def api_get_production_catalog(db: AsyncSession = Depends(get_db)):
    data = await list_production_catalog(db)
    return {"ok": True, **data}


@router.post("/catalog/sync", dependencies=[Depends(require_roles(*_ADMIN_CATALOG_ROLES))])
async def api_sync_production_catalog(
    attach_missing_base: bool = Query(True),
    db: AsyncSession = Depends(get_db),
):
    result = await sync_production_catalog(db, attach_missing_base=attach_missing_base)
    await db.commit()
    return {"ok": True, **result}


@router.get("/custom-mappings", dependencies=[Depends(require_roles(*_READ_ROLES))])
async def api_list_custom_mappings(
    active_only: bool = Query(False),
    db: AsyncSession = Depends(get_db),
):
    items = await list_custom_mappings(db, active_only=active_only)
    return {"ok": True, "items": items}


@router.post("/custom-mappings", dependencies=[Depends(require_roles(*_ADMIN_CATALOG_ROLES))])
async def api_create_custom_mapping(
    payload: CustomMappingUpsertRequest,
    db: AsyncSession = Depends(get_db),
):
    try:
        item = await upsert_custom_mapping(db, **payload.model_dump())
        await db.commit()
        return {"ok": True, "item": item}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.put("/custom-mappings/{mapping_id}", dependencies=[Depends(require_roles(*_ADMIN_CATALOG_ROLES))])
async def api_update_custom_mapping(
    mapping_id: int,
    payload: CustomMappingUpsertRequest,
    db: AsyncSession = Depends(get_db),
):
    try:
        item = await upsert_custom_mapping(db, mapping_id=mapping_id, **payload.model_dump())
        await db.commit()
        return {"ok": True, "item": item}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.delete("/custom-mappings/{mapping_id}", dependencies=[Depends(require_roles(*_ADMIN_CATALOG_ROLES))])
async def api_delete_custom_mapping(
    mapping_id: int,
    db: AsyncSession = Depends(get_db),
):
    deleted = await delete_custom_mapping(db, mapping_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Mapping custom cake tidak ditemukan.")
    await db.commit()
    return {"ok": True}


@router.get("/batches", dependencies=[Depends(require_roles(*_READ_ROLES))])
async def api_list_production_batches(
    start_date: Optional[date] = Query(None),
    end_date: Optional[date] = Query(None),
    limit: int = Query(100, ge=1, le=300),
    db: AsyncSession = Depends(get_db),
):
    items = await list_production_batches(
        db, start_date=start_date, end_date=end_date, limit=limit
    )
    return {"ok": True, "items": items}


@router.post("/batches", status_code=status.HTTP_201_CREATED, dependencies=[Depends(require_roles(*_WRITE_ROLES))])
async def api_create_production_batch(
    payload: ProductionBatchCreate,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    await ensure_telegram_linked_for_request(db, request)
    actor_info = get_current_actor_info(request)
    role = actor_info["role"]
    res = await create_production_batch(
        db,
        payload.model_dump(),
        actor=actor_info["actor"],
    )
    await db.commit()
    item_summary = ", ".join(
        f"{it.product_name} (+{it.qty_good:g}{f', waste {it.qty_reject:g}' if it.qty_reject else ''})"
        for it in (payload.entries or [])[:5]
    )
    await notify_staff_activity(
        db,
        actor_info=actor_info,
        title="Catatan Produksi",
        lines=[
            f"📅 *Tanggal:* {payload.production_date}",
            f"🎂 *Item ({len(payload.entries or [])}):* {item_summary or '-'}",
        ],
        channel="produksi",
    )
    return {"ok": True, **res}


@router.get("/entries", dependencies=[Depends(require_roles(*_READ_ROLES))])
async def api_list_production_entries(
    start_date: Optional[date] = Query(None),
    end_date: Optional[date] = Query(None),
    stream_type: Optional[str] = Query(None),
    search: Optional[str] = Query(None),
    only_reject: bool = Query(False),
    limit: int = Query(300, ge=1, le=1000),
    db: AsyncSession = Depends(get_db),
):
    items = await list_production_entries(
        db,
        start_date=start_date,
        end_date=end_date,
        stream_type=stream_type,
        search=search,
        only_reject=only_reject,
        limit=limit,
    )
    return {"ok": True, "items": items}


@router.put("/entries/{entry_id}", dependencies=[Depends(require_roles(*_WRITE_ROLES))])
async def api_update_production_entry(
    entry_id: int,
    payload: ProductionEntryUpdate,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    await ensure_telegram_linked_for_request(db, request)
    actor_info = get_current_actor_info(request)
    role = actor_info["role"]
    if role in ("staff", "warehouse"):
        existing = await db.get(ProductionEntry, entry_id)
        if not existing:
            raise HTTPException(status_code=404, detail="Catatan produksi tidak ditemukan.")
        if existing.production_date != date.today():
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Staf dapur/gudang hanya dapat mengubah catatan produksi hari berjalan.",
            )
    res = await update_production_entry(
        db,
        entry_id,
        payload.model_dump(exclude_unset=True),
        actor=actor_info["actor"],
    )
    await db.commit()
    await notify_staff_activity(
        db,
        actor_info=actor_info,
        title="Update Produksi",
        lines=[f"🎂 *Entry ID:* #{entry_id}"],
        channel="produksi",
    )
    return {"ok": True, **res}


@router.delete("/entries/{entry_id}", dependencies=[Depends(require_roles(*_WRITE_ROLES))])
async def api_delete_production_entry(
    entry_id: int,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    role = get_current_role(request)
    if role in ("staff", "warehouse"):
        existing = await db.get(ProductionEntry, entry_id)
        if not existing:
            raise HTTPException(status_code=404, detail="Baris produksi tidak ditemukan.")
        if existing.production_date != date.today():
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Staf dapur/gudang hanya dapat menghapus catatan produksi hari berjalan.",
            )
    ok = await delete_production_entry(db, entry_id, actor=f"dashboard:{role}")
    if not ok:
        raise HTTPException(status_code=404, detail="Baris produksi tidak ditemukan.")
    await db.commit()
    return {"ok": True}


@router.get("/yesterday-pattern", dependencies=[Depends(require_roles(*_READ_ROLES))])
async def api_get_yesterday_pattern(
    target_date: Optional[date] = Query(None),
    db: AsyncSession = Depends(get_db),
):
    data = await get_yesterday_pattern(db, target_date=target_date)
    return {"ok": True, **data}


@router.post("/parse-text", dependencies=[Depends(require_roles(*_WRITE_ROLES))])
async def api_parse_production_text(
    payload: ParseProductionTextRequest,
    db: AsyncSession = Depends(get_db),
):
    extracted = await extract_production_from_text(payload.text)
    if extracted.get("error"):
        raise HTTPException(
            status_code=422,
            detail=extracted.get("message") or "Gagal memproses teks produksi.",
        )
    validation = await match_and_validate_production_items(db, extracted.get("items") or [])
    return {
        "ok": True,
        "production_date": extracted.get("production_date"),
        "notes": extracted.get("notes"),
        **validation,
    }


@router.get("/base-stock", dependencies=[Depends(require_roles(*_READ_ROLES))])
async def api_get_base_stock(
    flavor: Optional[str] = Query(None),
    status_filter: Optional[str] = Query(None, alias="status"),
    db: AsyncSession = Depends(get_db),
):
    data = await get_base_cake_stock_status(
        db, flavor_filter=flavor, status_filter=status_filter
    )
    return {"ok": True, **data}


@router.post("/base-stock/adjust", dependencies=[Depends(require_roles(*_WRITE_ROLES))])
async def api_adjust_base_stock(
    payload: BaseCakeAdjustRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    await ensure_telegram_linked_for_request(db, request)
    actor_info = get_current_actor_info(request)
    res = await adjust_base_cake_stock(
        db,
        base_menu_product_id=payload.base_menu_product_id,
        ledger_type=payload.ledger_type,
        movement_date=payload.movement_date,
        delta_qty=payload.delta_qty,
        target_physical_qty=payload.target_physical_qty,
        notes=payload.notes,
        actor=actor_info["actor"],
    )
    await db.commit()
    await notify_staff_activity(
        db,
        actor_info=actor_info,
        title="Penyesuaian Stock Prepared",
        lines=[
            f"🍰 *Menu ID:* #{payload.base_menu_product_id}",
            f"🔄 *Tipe:* {payload.ledger_type}",
            *(["📝 *Catatan:* " + payload.notes] if payload.notes else []),
        ],
        channel="produksi",
    )
    return {"ok": True, **res}


@router.get("/dashboard", dependencies=[Depends(require_roles(*_READ_ROLES))])
async def api_get_production_dashboard(
    request: Request,
    year: Optional[int] = Query(None, ge=2000, le=2100),
    month: Optional[int] = Query(None, ge=1, le=12),
    month_end: Optional[int] = Query(None, ge=1, le=12),
    start_date: Optional[date] = Query(None),
    end_date: Optional[date] = Query(None),
    stream_type: Optional[str] = Query(None),
    db: AsyncSession = Depends(get_db),
):
    role = get_current_role(request)
    include_financials = role in ("admin", "admin_input", "purchasing")
    data = await get_production_dashboard(
        db,
        year=year,
        month=month,
        month_end=month_end,
        start_date=start_date,
        end_date=end_date,
        stream_type=stream_type,
        include_financials=include_financials,
    )
    return {"ok": True, **data}


@router.get("/dashboard/export", dependencies=[Depends(require_roles(*_READ_ROLES))])
async def api_export_production_dashboard(
    request: Request,
    year: Optional[int] = Query(None, ge=2000, le=2100),
    month: Optional[int] = Query(None, ge=1, le=12),
    month_end: Optional[int] = Query(None, ge=1, le=12),
    start_date: Optional[date] = Query(None),
    end_date: Optional[date] = Query(None),
    stream_type: Optional[str] = Query(None),
    db: AsyncSession = Depends(get_db),
):
    role = get_current_role(request)
    include_financials = role in ("admin", "admin_input", "purchasing")
    report = await get_production_dashboard(
        db,
        year=year,
        month=month,
        month_end=month_end,
        start_date=start_date,
        end_date=end_date,
        stream_type=stream_type,
        include_financials=include_financials,
    )
    csv_text = export_production_dashboard_csv(report)
    filename = f"laporan-produksi-{report['period']['start_date']}_{report['period']['end_date']}.csv"
    return Response(
        content=csv_text.encode("utf-8"),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.post("/import/excel", dependencies=[Depends(require_roles(*_ADMIN_CATALOG_ROLES))])
async def api_import_production_excel(
    request: Request,
    file: UploadFile = File(...),
    dry_run: bool = Form(True),
    year: Optional[int] = Form(None),
    month: Optional[int] = Form(None),
    db: AsyncSession = Depends(get_db),
):
    content = await file.read()
    validate_upload_file(content, file.filename, (".xlsx",), file.content_type)
    role = get_current_role(request)
    res = await import_production_excel_bytes(
        db,
        content,
        source_name=file.filename or "produksi.xlsx",
        dry_run=dry_run,
        year=year,
        month=month,
        actor=f"dashboard:{role}:excel_import",
    )
    if not dry_run:
        await db.commit()
    return {"ok": True, **res}


@router.post("/import/google-sheet", dependencies=[Depends(require_roles(*_ADMIN_CATALOG_ROLES))])
async def api_import_production_google_sheet(
    payload: ProductionGoogleSheetImportRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    sheet_id, content = await fetch_google_sheet_as_xlsx(payload.sheet_url)
    role = get_current_role(request)
    res = await import_production_excel_bytes(
        db,
        content,
        source_name=f"Google Sheet ({sheet_id})",
        dry_run=payload.dry_run,
        year=payload.year,
        month=payload.month,
        actor=f"dashboard:{role}:gsheet_import",
    )
    if not payload.dry_run:
        await db.commit()
    return {"ok": True, "sheet_id": sheet_id, **res}
