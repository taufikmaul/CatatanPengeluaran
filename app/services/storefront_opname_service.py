"""
app/services/storefront_opname_service.py — Layanan katalog SKU etalase dan opname harian smartphone.
"""
from __future__ import annotations

import csv
import io
import re
from collections import defaultdict
from datetime import date, datetime, timezone
from decimal import Decimal
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.models.storefront_opname import (
    StorefrontOpnameLine,
    StorefrontOpnameSession,
    StorefrontSku,
)
from app.services.expense_service import record_expense_log
from app.services.general_reports_service import (
    MONTH_NAMES,
    calc_pct_change,
    get_previous_period,
    resolve_period,
    safe_pct,
)

STOREFRONT_CATEGORIES: tuple[str, ...] = (
    "Dessert Box Mini",
    "Soft Cookies",
    "Cake Ready",
    "Petite Cake",
    "Fudgy Brownie",
    "Baked Cheese Cake",
    "Mille Crepes",
    "Dubai",
)

# Baseline 47 SKU aktif dari tab Des 2026 Google Sheets STOCK PRODUK HISTORYCAKE
DEFAULT_STOREFRONT_SKUS: tuple[dict[str, Any], ...] = (
    # 1. Dessert Box Mini (11)
    {"code": "SF-001", "name": "Banoffe", "category": "Dessert Box Mini", "unit": "pcs", "default_price": 25000},
    {"code": "SF-002", "name": "Belgian Choco", "category": "Dessert Box Mini", "unit": "pcs", "default_price": 25000},
    {"code": "SF-003", "name": "Blackforest", "category": "Dessert Box Mini", "unit": "pcs", "default_price": 25000},
    {"code": "SF-004", "name": "Blueberry Oreo Cheese Cake", "category": "Dessert Box Mini", "unit": "pcs", "default_price": 25000},
    {"code": "SF-005", "name": "Classic Tiramisu", "category": "Dessert Box Mini", "unit": "pcs", "default_price": 25000},
    {"code": "SF-006", "name": "Double Cheese", "category": "Dessert Box Mini", "unit": "pcs", "default_price": 25000},
    {"code": "SF-007", "name": "Durian Choco", "category": "Dessert Box Mini", "unit": "pcs", "default_price": 25000},
    {"code": "SF-008", "name": "Eclair Matcha", "category": "Dessert Box Mini", "unit": "pcs", "default_price": 25000},
    {"code": "SF-009", "name": "Red Velvet", "category": "Dessert Box Mini", "unit": "pcs", "default_price": 25000},
    {"code": "SF-010", "name": "Strawberry Cheese Cake", "category": "Dessert Box Mini", "unit": "pcs", "default_price": 25000},
    {"code": "SF-011", "name": "Tiramisu Choco", "category": "Dessert Box Mini", "unit": "pcs", "default_price": 25000},
    # 2. Soft Cookies (4)
    {"code": "SF-012", "name": "Red Velvet Cookies", "category": "Soft Cookies", "unit": "pcs", "default_price": 22000},
    {"code": "SF-013", "name": "Classic Cookies", "category": "Soft Cookies", "unit": "pcs", "default_price": 22000},
    {"code": "SF-014", "name": "Matcha Cookies", "category": "Soft Cookies", "unit": "pcs", "default_price": 22000},
    {"code": "SF-015", "name": "Double Choco Cookies", "category": "Soft Cookies", "unit": "pcs", "default_price": 22000},
    # 3. Cake Ready (13 varian aktif Des 2026)
    {"code": "SF-016", "name": "Short Mini Cake - Belgian Choco (Short Gold)", "category": "Cake Ready", "parent_group": "Short Mini Cake", "unit": "pcs", "default_price": 110000, "is_seasonal_variant": True},
    {"code": "SF-017", "name": "Short Mini Cake - Red Velvet (Crown Genevieve)", "category": "Cake Ready", "parent_group": "Short Mini Cake", "unit": "pcs", "default_price": 110000, "is_seasonal_variant": True},
    {"code": "SF-018", "name": "Short Mini Cake - Fresh Strawberry Chantily", "category": "Cake Ready", "parent_group": "Short Mini Cake", "unit": "pcs", "default_price": 110000, "is_seasonal_variant": True},
    {"code": "SF-019", "name": "Lunch Box Cake - Tiramisu Choco (Blue Desember)", "category": "Cake Ready", "parent_group": "Lunch Box Cake", "unit": "pcs", "default_price": 90000, "is_seasonal_variant": True},
    {"code": "SF-020", "name": "Lunch Box Cake - Vanilla Cheese (Arunika)", "category": "Cake Ready", "parent_group": "Lunch Box Cake", "unit": "pcs", "default_price": 90000, "is_seasonal_variant": True},
    {"code": "SF-021", "name": "Tall Mini Cake - Mocca Choco Crunchy (Champagne Beige)", "category": "Cake Ready", "parent_group": "Tall Mini Cake", "unit": "pcs", "default_price": 150000, "is_seasonal_variant": True},
    {"code": "SF-022", "name": "Medium Cake - Fresh Choco Chantily (Choco Dream)", "category": "Cake Ready", "parent_group": "Medium Cake", "unit": "pcs", "default_price": 215000, "is_seasonal_variant": True},
    {"code": "SF-023", "name": "Medium Cake - Strawberry Cheese (Pinky Garden)", "category": "Cake Ready", "parent_group": "Medium Cake", "unit": "pcs", "default_price": 215000, "is_seasonal_variant": True},
    {"code": "SF-024", "name": "Bouquet Flower Cake - Tiramisu Choco (Violet Blossom)", "category": "Cake Ready", "parent_group": "Bouquet Flower Cake", "unit": "pcs", "default_price": 150000, "is_seasonal_variant": True},
    {"code": "SF-025", "name": "Bouquet Flower Cake - Red Velvet (Pink Blossom)", "category": "Cake Ready", "parent_group": "Bouquet Flower Cake", "unit": "pcs", "default_price": 150000, "is_seasonal_variant": True},
    {"code": "SF-026", "name": "Bogel Cake - Belgian Choco (Mini Gold)", "category": "Cake Ready", "parent_group": "Bogel Cake", "unit": "pcs", "default_price": 40000, "is_seasonal_variant": True},
    {"code": "SF-027", "name": "Bogel Cake - Vanilla Cheese (Kencana)", "category": "Cake Ready", "parent_group": "Bogel Cake", "unit": "pcs", "default_price": 40000, "is_seasonal_variant": True},
    {"code": "SF-028", "name": "Bogel Cake - Mocha Choco (Desy)", "category": "Cake Ready", "parent_group": "Bogel Cake", "unit": "pcs", "default_price": 40000, "is_seasonal_variant": True},
    # 4. Petite Cake (4)
    {"code": "SF-029", "name": "Choco Berry", "category": "Petite Cake", "parent_group": "Petite Cake", "unit": "pcs", "default_price": 40000},
    {"code": "SF-030", "name": "Strawberry Shortcake", "category": "Petite Cake", "parent_group": "Petite Cake", "unit": "pcs", "default_price": 40000},
    {"code": "SF-031", "name": "Matcha Orange", "category": "Petite Cake", "parent_group": "Petite Cake", "unit": "pcs", "default_price": 40000},
    {"code": "SF-032", "name": "Lychee Rose", "category": "Petite Cake", "parent_group": "Petite Cake", "unit": "pcs", "default_price": 40000},
    # 5. Fudgy Brownie (6)
    {"code": "SF-033", "name": "Fudgy Brownie Dark Choco", "category": "Fudgy Brownie", "unit": "pcs", "default_price": 40000},
    {"code": "SF-034", "name": "Fudgy Brownie Pistachio", "category": "Fudgy Brownie", "unit": "pcs", "default_price": 45000},
    {"code": "SF-035", "name": "Fudgy Brownie Choco Cheese", "category": "Fudgy Brownie", "unit": "pcs", "default_price": 45000},
    {"code": "SF-036", "name": "Fudgy Brownie Personal Dark Choco", "category": "Fudgy Brownie", "unit": "pcs", "default_price": 15000},
    {"code": "SF-037", "name": "Fudgy Brownie Personal Pistachio", "category": "Fudgy Brownie", "unit": "pcs", "default_price": 18000},
    {"code": "SF-038", "name": "Fudgy Brownie Personal Choco Cheese", "category": "Fudgy Brownie", "unit": "pcs", "default_price": 20000},
    # 6. Baked Cheese Cake (2)
    {"code": "SF-039", "name": "Baked Cheese Reguler", "category": "Baked Cheese Cake", "unit": "pcs", "default_price": 110000},
    {"code": "SF-040", "name": "Baked Cheese Personal", "category": "Baked Cheese Cake", "unit": "pcs", "default_price": 35000},
    # 7. Mille Crepes (3, satuan slice)
    {"code": "SF-041", "name": "Mille Crepes - Tiramisu", "category": "Mille Crepes", "unit": "slice", "default_price": 28000},
    {"code": "SF-042", "name": "Mille Crepes - Matcha", "category": "Mille Crepes", "unit": "slice", "default_price": 28000},
    {"code": "SF-043", "name": "Mille Crepes - Strawberry", "category": "Mille Crepes", "unit": "slice", "default_price": 28000},
    # 8. Dubai (4)
    {"code": "SF-044", "name": "Dubai Chewy Regular", "category": "Dubai", "unit": "pcs", "default_price": 37000},
    {"code": "SF-045", "name": "Dubai Chewy Milky", "category": "Dubai", "unit": "pcs", "default_price": 37000},
    {"code": "SF-046", "name": "Dubai Cake", "category": "Dubai", "unit": "pcs", "default_price": 75000},
    {"code": "SF-047", "name": "Dubai Mini", "category": "Dubai", "unit": "pcs", "default_price": 28000},
)


def normalize_sku_key(name: str) -> str:
    """Normalisasi nama SKU untuk pencegahan duplikasi (lowercase + spasi tunggal)."""
    return re.sub(r"\s+", " ", (name or "").strip().lower())


def _to_dec(val: Any, default: str = "0") -> Decimal:
    if val is None or val == "":
        return Decimal(default)
    return Decimal(str(val))


def is_extreme_variance(expected_qty: Decimal, variance_qty: Decimal) -> bool:
    """Deteksi selisih ekstrem (|selisih| >= 5 dan > 30% dari ekspektasi) untuk mencegah typo input."""
    abs_var = abs(variance_qty)
    base = max(expected_qty, Decimal("1"))
    return abs_var >= Decimal("5") and abs_var > (Decimal("0.30") * base)


def serialize_sku(sku: StorefrontSku) -> dict[str, Any]:
    return {
        "id": sku.id,
        "code": sku.code,
        "name": sku.name,
        "category": sku.category,
        "parent_group": sku.parent_group,
        "unit": sku.unit,
        "is_seasonal_variant": bool(sku.is_seasonal_variant),
        "default_price": float(sku.default_price or 0),
        "is_active": bool(sku.is_active),
        "sort_order": sku.sort_order,
        "notes": sku.notes,
    }


async def ensure_default_storefront_skus(db: AsyncSession) -> dict[str, Any]:
    """
    Seed 47 SKU baseline secara idempoten tanpa menimpa SKU yang sudah ada atau dinonaktifkan.
    """
    existing_rows = (
        await db.execute(select(StorefrontSku.code, StorefrontSku.normalized_key))
    ).all()
    existing_codes = {code for code, _ in existing_rows if code}
    existing_keys = {key for _, key in existing_rows if key}

    inserted = 0
    for idx, spec in enumerate(DEFAULT_STOREFRONT_SKUS, start=1):
        code = spec["code"]
        norm_key = normalize_sku_key(spec["name"])
        if code in existing_codes or norm_key in existing_keys:
            continue

        sku = StorefrontSku(
            code=code,
            name=spec["name"],
            normalized_key=norm_key,
            category=spec["category"],
            parent_group=spec.get("parent_group"),
            unit=spec["unit"],
            is_seasonal_variant=bool(spec.get("is_seasonal_variant", False)),
            default_price=_to_dec(spec.get("default_price", 0)),
            is_active=True,
            sort_order=idx,
        )
        db.add(sku)
        existing_codes.add(code)
        existing_keys.add(norm_key)
        inserted += 1

    if inserted > 0:
        await db.flush()

    return {
        "inserted": inserted,
        "total_defaults": len(DEFAULT_STOREFRONT_SKUS),
    }


async def list_storefront_skus(
    db: AsyncSession, *, include_inactive: bool = True
) -> dict[str, Any]:
    """Ambil daftar SKU etalase; auto-seed 47 baseline jika tabel masih kosong."""
    total_cnt = int((await db.execute(select(func.count(StorefrontSku.id)))).scalar() or 0)
    if total_cnt == 0:
        await ensure_default_storefront_skus(db)

    stmt = select(StorefrontSku).order_by(StorefrontSku.sort_order.asc(), StorefrontSku.id.asc())
    if not include_inactive:
        stmt = stmt.where(StorefrontSku.is_active.is_(True))
    rows = (await db.execute(stmt)).scalars().all()
    return {
        "categories": list(STOREFRONT_CATEGORIES),
        "items": [serialize_sku(r) for r in rows],
    }


async def create_storefront_sku(
    db: AsyncSession, payload: dict[str, Any], *, actor: str = "system"
) -> dict[str, Any]:
    """Tambah SKU etalase baru (mis. varian musiman Cake Ready atau produk baru)."""
    name = re.sub(r"\s+", " ", str(payload.get("name") or "").strip())
    if not name:
        raise HTTPException(status_code=400, detail="Nama produk SKU tidak boleh kosong.")
    category = str(payload.get("category") or "").strip()
    if category not in STOREFRONT_CATEGORIES:
        raise HTTPException(
            status_code=400,
            detail=f"Kategori tidak valid. Pilih salah satu: {', '.join(STOREFRONT_CATEGORIES)}.",
        )

    norm_key = normalize_sku_key(name)
    dup = (
        await db.execute(select(StorefrontSku).where(StorefrontSku.normalized_key == norm_key))
    ).scalar_one_or_none()
    if dup:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"SKU '{dup.name}' sudah terdaftar di katalog.",
        )

    max_order = int((await db.execute(select(func.coalesce(func.max(StorefrontSku.sort_order), 0)))).scalar() or 0)
    sku = StorefrontSku(
        code=payload.get("code") or None,
        name=name,
        normalized_key=norm_key,
        category=category,
        parent_group=(payload.get("parent_group") or None),
        unit=str(payload.get("unit") or "pcs").strip() or "pcs",
        is_seasonal_variant=bool(payload.get("is_seasonal_variant", category == "Cake Ready")),
        default_price=_to_dec(payload.get("default_price", 0)),
        is_active=True,
        sort_order=max_order + 1,
        notes=payload.get("notes"),
    )
    db.add(sku)
    await db.flush()
    await record_expense_log(
        db,
        expense_id=None,
        action="STOREFRONT_SKU_CREATE",
        actor=actor,
        entity_type="storefront_sku",
        entity_id=sku.id,
        details={"name": sku.name, "category": sku.category, "unit": sku.unit},
    )
    return serialize_sku(sku)


async def toggle_storefront_sku_active(
    db: AsyncSession, sku_id: int, *, actor: str = "system"
) -> dict[str, Any]:
    """Aktifkan atau arsipkan SKU etalase tanpa menghapus histori opname."""
    sku = await db.get(StorefrontSku, sku_id)
    if not sku:
        raise HTTPException(status_code=404, detail="SKU etalase tidak ditemukan.")
    sku.is_active = not bool(sku.is_active)
    await db.flush()
    await record_expense_log(
        db,
        expense_id=None,
        action="STOREFRONT_SKU_TOGGLE",
        actor=actor,
        entity_type="storefront_sku",
        entity_id=sku.id,
        details={"name": sku.name, "is_active": sku.is_active},
    )
    return serialize_sku(sku)


async def _load_previous_physical_closings(
    db: AsyncSession, target_date: date
) -> dict[int, tuple[Decimal, date]]:
    """
    Ambil closing fisik terakhir per SKU dari sesi submitted/locked sebelum target_date.
    Memastikan carryover selalu berasal dari fisik aktual, bukan sisa teoritis.
    """
    stmt = (
        select(
            StorefrontOpnameLine.sku_id,
            StorefrontOpnameLine.closing_physical_qty,
            StorefrontOpnameSession.opname_date,
        )
        .join(
            StorefrontOpnameSession,
            StorefrontOpnameLine.session_id == StorefrontOpnameSession.id,
        )
        .where(
            StorefrontOpnameSession.opname_date < target_date,
            StorefrontOpnameSession.status.in_(("submitted", "locked")),
            StorefrontOpnameLine.closing_physical_qty.is_not(None),
        )
        .order_by(StorefrontOpnameSession.opname_date.desc(), StorefrontOpnameLine.id.desc())
    )
    rows = (await db.execute(stmt)).all()
    closings: dict[int, tuple[Decimal, date]] = {}
    for sku_id, closing_qty, prev_date in rows:
        if sku_id not in closings and closing_qty is not None:
            closings[sku_id] = (_to_dec(closing_qty), prev_date)
    return closings


def _build_line_payload(
    *,
    sku: StorefrontSku,
    opening_qty: Decimal,
    has_prior_closing: bool,
    prior_closing_date: date | None,
    existing_line: StorefrontOpnameLine | None,
) -> dict[str, Any]:
    in_qty = _to_dec(existing_line.in_qty) if existing_line else Decimal("0")
    return_qty = _to_dec(existing_line.return_qty) if existing_line else Decimal("0")
    out_qty = _to_dec(existing_line.out_qty) if existing_line else Decimal("0")
    closing_qty = (
        _to_dec(existing_line.closing_physical_qty)
        if existing_line and existing_line.closing_physical_qty is not None
        else None
    )
    effective_opening = (
        opening_qty
        if has_prior_closing
        else (_to_dec(existing_line.opening_qty) if existing_line else Decimal("0"))
    )
    expected_qty = effective_opening + in_qty - return_qty - out_qty
    variance_qty = (closing_qty - expected_qty) if closing_qty is not None else Decimal("0")

    return {
        "sku_id": sku.id,
        "code": sku.code,
        "name": sku.name,
        "category": sku.category,
        "parent_group": sku.parent_group,
        "unit": sku.unit,
        "default_price": float(sku.default_price or 0),
        "sort_order": sku.sort_order,
        "opening_qty": float(effective_opening),
        "has_prior_closing": has_prior_closing,
        "prior_closing_date": prior_closing_date.isoformat() if prior_closing_date else None,
        "in_qty": float(in_qty),
        "return_qty": float(return_qty),
        "return_reason": existing_line.return_reason if existing_line else None,
        "out_qty": float(out_qty),
        "expected_qty": float(expected_qty),
        "closing_physical_qty": float(closing_qty) if closing_qty is not None else None,
        "variance_qty": float(variance_qty),
        "is_counted": bool(existing_line.is_counted) if existing_line else (closing_qty is not None),
        "is_anomaly": (
            is_extreme_variance(expected_qty, variance_qty)
            if closing_qty is not None
            else False
        ),
        "is_anomaly_confirmed": bool(existing_line.is_anomaly_confirmed) if existing_line else False,
        "notes": existing_line.notes if existing_line else None,
    }


async def get_daily_opname(db: AsyncSession, opname_date: date) -> dict[str, Any]:
    """
    Muat lembar opname harian untuk tanggal tertentu:
    - Auto-seed 47 SKU jika katalog kosong
    - Hitung opening_qty dari closing fisik terakhir
    - Sertakan status sesi dan flag can_edit_past_check
    """
    sku_res = await list_storefront_skus(db, include_inactive=False)
    active_skus = (
        await db.execute(
            select(StorefrontSku)
            .where(StorefrontSku.is_active.is_(True))
            .order_by(StorefrontSku.sort_order.asc(), StorefrontSku.id.asc())
        )
    ).scalars().all()

    session = (
        await db.execute(
            select(StorefrontOpnameSession).where(StorefrontOpnameSession.opname_date == opname_date)
        )
    ).scalar_one_or_none()

    newer_session = (
        await db.execute(
            select(StorefrontOpnameSession.opname_date)
            .where(
                StorefrontOpnameSession.opname_date > opname_date,
                StorefrontOpnameSession.status.in_(("submitted", "locked")),
            )
            .order_by(StorefrontOpnameSession.opname_date.asc())
            .limit(1)
        )
    ).scalar_one_or_none()

    prior_closings = await _load_previous_physical_closings(db, opname_date)

    lines_by_sku: dict[int, StorefrontOpnameLine] = {}
    if session:
        session_lines = (
            await db.execute(
                select(StorefrontOpnameLine).where(StorefrontOpnameLine.session_id == session.id)
            )
        ).scalars().all()
        lines_by_sku = {ln.sku_id: ln for ln in session_lines}

    merged_lines: list[dict[str, Any]] = []
    seen_sku_ids: set[int] = set()
    for sku in active_skus:
        seen_sku_ids.add(sku.id)
        prior = prior_closings.get(sku.id)
        opening_val = prior[0] if prior else Decimal("0")
        prior_date = prior[1] if prior else None
        merged_lines.append(
            _build_line_payload(
                sku=sku,
                opening_qty=opening_val,
                has_prior_closing=prior is not None,
                prior_closing_date=prior_date,
                existing_line=lines_by_sku.get(sku.id),
            )
        )

    # Sertakan juga SKU yang pernah tersimpan di sesi tersebut walau belakangan dinonaktifkan
    for sku_id, existing_ln in lines_by_sku.items():
        if sku_id in seen_sku_ids:
            continue
        sku_obj = existing_ln.sku or await db.get(StorefrontSku, sku_id)
        if not sku_obj:
            continue
        prior = prior_closings.get(sku_id)
        opening_val = prior[0] if prior else Decimal("0")
        prior_date = prior[1] if prior else None
        merged_lines.append(
            _build_line_payload(
                sku=sku_obj,
                opening_qty=opening_val,
                has_prior_closing=prior is not None,
                prior_closing_date=prior_date,
                existing_line=existing_ln,
            )
        )

    total_items = len(merged_lines)
    counted_items = sum(1 for ln in merged_lines if ln["closing_physical_qty"] is not None)
    total_in = sum(ln["in_qty"] for ln in merged_lines)
    total_return = sum(ln["return_qty"] for ln in merged_lines)
    total_out = sum(ln["out_qty"] for ln in merged_lines)
    total_closing = sum((ln["closing_physical_qty"] or 0.0) for ln in merged_lines)
    total_variance = sum(ln["variance_qty"] for ln in merged_lines)

    return {
        "opname_date": opname_date.isoformat(),
        "session": (
            {
                "id": session.id,
                "status": session.status,
                "performed_by": session.performed_by,
                "actor": session.actor,
                "submitted_at": session.submitted_at.isoformat() if session.submitted_at else None,
                "locked_at": session.locked_at.isoformat() if session.locked_at else None,
                "telegram_sent_at": session.telegram_sent_at.isoformat() if session.telegram_sent_at else None,
                "notes": session.notes,
            }
            if session
            else None
        ),
        "blocked_by_newer_date": newer_session.isoformat() if newer_session else None,
        "categories": sku_res["categories"],
        "summary": {
            "total_items": total_items,
            "counted_items": counted_items,
            "total_in": total_in,
            "total_return": total_return,
            "total_out": total_out,
            "total_closing": total_closing,
            "total_variance": total_variance,
        },
        "lines": merged_lines,
    }


async def submit_daily_opname(
    db: AsyncSession,
    payload: dict[str, Any],
    *,
    actor: str = "system",
    role: str = "admin",
) -> dict[str, Any]:
    """
    Simpan & submit opname harian secara atomik:
    - Carryover opening_qty terkunci pada closing fisik sesi valid terakhir
    - Validasi non-negatif dan guardrail selisih ekstrem (HTTP 422 bila belum dikonfirmasi)
    - Blokir edit jika sudah locked atau sudah ada sesi submitted lebih baru
    """
    raw_date = payload.get("opname_date") or date.today()
    opname_date = raw_date if isinstance(raw_date, date) else date.fromisoformat(str(raw_date))

    if role in ("staff", "warehouse") and opname_date != date.today():
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Staf/Gudang hanya dapat mengisi opname untuk tanggal hari ini.",
        )

    existing_session = (
        await db.execute(
            select(StorefrontOpnameSession).where(StorefrontOpnameSession.opname_date == opname_date)
        )
    ).scalar_one_or_none()

    if existing_session and existing_session.status == "locked":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Sesi opname {opname_date.isoformat()} sudah dikunci dan tidak dapat diubah.",
        )

    if existing_session and existing_session.status == "submitted" and role in ("staff", "warehouse"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Opname hari ini sudah disubmit. Hubungi Admin jika perlu koreksi.",
        )

    newer_date = (
        await db.execute(
            select(StorefrontOpnameSession.opname_date)
            .where(
                StorefrontOpnameSession.opname_date > opname_date,
                StorefrontOpnameSession.status.in_(("submitted", "locked")),
            )
            .order_by(StorefrontOpnameSession.opname_date.asc())
            .limit(1)
        )
    ).scalar_one_or_none()
    if newer_date is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                f"Tidak dapat mengubah opname {opname_date.isoformat()} karena opname tanggal "
                f"berikutnya ({newer_date.isoformat()}) sudah disubmit."
            ),
        )

    raw_lines = payload.get("lines") or []
    if not raw_lines:
        raise HTTPException(status_code=400, detail="Daftar baris opname tidak boleh kosong.")

    # Pastikan katalog tersedia dan muat seluruh SKU yang dirujuk
    await list_storefront_skus(db, include_inactive=True)
    sku_ids = [int(item["sku_id"]) for item in raw_lines]
    if len(set(sku_ids)) != len(sku_ids):
        raise HTTPException(status_code=400, detail="Terdapat SKU duplikat dalam daftar submit opname.")

    sku_rows = (
        await db.execute(select(StorefrontSku).where(StorefrontSku.id.in_(sku_ids)))
    ).scalars().all()
    sku_map = {s.id: s for s in sku_rows}
    missing_skus = [sid for sid in sku_ids if sid not in sku_map]
    if missing_skus:
        raise HTTPException(status_code=400, detail=f"SKU tidak ditemukan: {missing_skus}")

    prior_closings = await _load_previous_physical_closings(db, opname_date)
    anomalies_unconfirmed: list[str] = []
    computed_rows: list[dict[str, Any]] = []

    for item in raw_lines:
        sku_id = int(item["sku_id"])
        sku = sku_map[sku_id]
        if item.get("closing_physical_qty") is None:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=f"Closing fisik untuk '{sku.name}' wajib diisi sebelum submit.",
            )

        in_qty = _to_dec(item.get("in_qty", 0))
        return_qty = _to_dec(item.get("return_qty", 0))
        out_qty = _to_dec(item.get("out_qty", 0))
        closing_qty = _to_dec(item["closing_physical_qty"])

        if min(in_qty, return_qty, out_qty, closing_qty) < 0:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=f"Angka stok untuk '{sku.name}' tidak boleh negatif.",
            )

        prior = prior_closings.get(sku_id)
        if prior is not None:
            opening_qty = prior[0]
        else:
            opening_qty = _to_dec(item.get("opening_qty", 0))
            if opening_qty < 0:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail=f"Saldo awal '{sku.name}' tidak boleh negatif.",
                )

        expected_qty = opening_qty + in_qty - return_qty - out_qty
        variance_qty = closing_qty - expected_qty
        confirmed = bool(item.get("is_anomaly_confirmed", False))
        extreme = is_extreme_variance(expected_qty, variance_qty)

        if extreme and not confirmed:
            sign = "+" if variance_qty > 0 else ""
            anomalies_unconfirmed.append(
                f"{sku.name} (ekspektasi {expected_qty:g}, fisik {closing_qty:g}, selisih {sign}{variance_qty:g})"
            )

        computed_rows.append(
            {
                "sku": sku,
                "opening_qty": opening_qty,
                "in_qty": in_qty,
                "return_qty": return_qty,
                "return_reason": (item.get("return_reason") or "").strip() or None,
                "out_qty": out_qty,
                "expected_qty": expected_qty,
                "closing_qty": closing_qty,
                "variance_qty": variance_qty,
                "is_anomaly_confirmed": confirmed if extreme else False,
                "notes": (item.get("notes") or "").strip() or None,
            }
        )

    if anomalies_unconfirmed:
        preview = "; ".join(anomalies_unconfirmed[:5])
        extra = f" (+{len(anomalies_unconfirmed) - 5} item lain)" if len(anomalies_unconfirmed) > 5 else ""
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Konfirmasi selisih ekstrem diperlukan sebelum submit: {preview}{extra}.",
        )

    now = datetime.now(timezone.utc).replace(tzinfo=None)
    is_update = existing_session is not None
    if existing_session is None:
        session = StorefrontOpnameSession(
            opname_date=opname_date,
            status="submitted",
            performed_by=(payload.get("performed_by") or "").strip() or None,
            actor=actor,
            submitted_at=now,
            notes=(payload.get("notes") or "").strip() or None,
        )
        db.add(session)
        await db.flush()
        existing_lines_map: dict[int, StorefrontOpnameLine] = {}
    else:
        session = existing_session
        session.status = "submitted"
        if payload.get("performed_by"):
            session.performed_by = str(payload["performed_by"]).strip()
        session.actor = actor
        session.submitted_at = now
        if payload.get("notes") is not None:
            session.notes = (payload.get("notes") or "").strip() or None
        existing_rows = (
            await db.execute(
                select(StorefrontOpnameLine).where(StorefrontOpnameLine.session_id == session.id)
            )
        ).scalars().all()
        existing_lines_map = {ln.sku_id: ln for ln in existing_rows}

    for row in computed_rows:
        sku = row["sku"]
        ln = existing_lines_map.get(sku.id)
        if ln is None:
            ln = StorefrontOpnameLine(
                session_id=session.id,
                opname_date=opname_date,
                sku_id=sku.id,
                sku_name_snapshot=sku.name,
                category_snapshot=sku.category,
                unit_snapshot=sku.unit,
            )
            db.add(ln)
        else:
            ln.sku_name_snapshot = sku.name
            ln.category_snapshot = sku.category
            ln.unit_snapshot = sku.unit

        ln.opening_qty = row["opening_qty"]
        ln.in_qty = row["in_qty"]
        ln.return_qty = row["return_qty"]
        ln.return_reason = row["return_reason"]
        ln.out_qty = row["out_qty"]
        ln.expected_qty = row["expected_qty"]
        ln.closing_physical_qty = row["closing_qty"]
        ln.variance_qty = row["variance_qty"]
        ln.is_counted = True
        ln.is_anomaly_confirmed = row["is_anomaly_confirmed"]
        ln.notes = row["notes"]

    await db.flush()

    total_var = sum((r["variance_qty"] for r in computed_rows), Decimal("0"))
    total_ret = sum((r["return_qty"] for r in computed_rows), Decimal("0"))
    await record_expense_log(
        db,
        expense_id=None,
        action="OPNAME_UPDATE" if is_update else "OPNAME_SUBMIT",
        actor=actor,
        entity_type="storefront_opname",
        entity_id=session.id,
        details={
            "opname_date": opname_date.isoformat(),
            "line_count": len(computed_rows),
            "total_return": float(total_ret),
            "total_variance": float(total_var),
            "performed_by": session.performed_by,
        },
    )
    await db.flush()
    return await get_daily_opname(db, opname_date)


async def list_opname_history(
    db: AsyncSession,
    *,
    start_date: date | None = None,
    end_date: date | None = None,
    only_variance: bool = False,
    only_return: bool = False,
    limit: int = 30,
) -> list[dict[str, Any]]:
    """Ambil daftar riwayat opname harian beserta ringkasan item retur dan berselisih."""
    stmt = (
        select(StorefrontOpnameSession)
        .options(selectinload(StorefrontOpnameSession.lines))
        .where(StorefrontOpnameSession.status.in_(("submitted", "locked")))
        .order_by(StorefrontOpnameSession.opname_date.desc())
        .limit(max(1, min(limit, 90)))
    )
    if start_date:
        stmt = stmt.where(StorefrontOpnameSession.opname_date >= start_date)
    if end_date:
        stmt = stmt.where(StorefrontOpnameSession.opname_date <= end_date)

    sessions = (await db.execute(stmt)).scalars().all()
    history: list[dict[str, Any]] = []

    for sess in sessions:
        lines = sess.lines or []
        variance_items = [
            {
                "sku_id": ln.sku_id,
                "name": ln.sku_name_snapshot,
                "category": ln.category_snapshot,
                "unit": ln.unit_snapshot,
                "expected_qty": float(ln.expected_qty or 0),
                "closing_physical_qty": float(ln.closing_physical_qty or 0),
                "variance_qty": float(ln.variance_qty or 0),
                "notes": ln.notes,
            }
            for ln in lines
            if _to_dec(ln.variance_qty) != 0
        ]
        return_items = [
            {
                "sku_id": ln.sku_id,
                "name": ln.sku_name_snapshot,
                "category": ln.category_snapshot,
                "unit": ln.unit_snapshot,
                "return_qty": float(ln.return_qty or 0),
                "return_reason": ln.return_reason,
            }
            for ln in lines
            if _to_dec(ln.return_qty) > 0
        ]

        if only_variance and not variance_items:
            continue
        if only_return and not return_items:
            continue

        history.append(
            {
                "id": sess.id,
                "opname_date": sess.opname_date.isoformat(),
                "status": sess.status,
                "performed_by": sess.performed_by,
                "actor": sess.actor,
                "submitted_at": sess.submitted_at.isoformat() if sess.submitted_at else None,
                "notes": sess.notes,
                "total_items": len(lines),
                "total_in": sum(float(ln.in_qty or 0) for ln in lines),
                "total_return": sum(float(ln.return_qty or 0) for ln in lines),
                "total_out": sum(float(ln.out_qty or 0) for ln in lines),
                "total_closing": sum(float(ln.closing_physical_qty or 0) for ln in lines),
                "total_variance": sum(float(ln.variance_qty or 0) for ln in lines),
                "variance_count": len(variance_items),
                "return_count": len(return_items),
                "variance_items": variance_items,
                "return_items": return_items,
            }
        )

    return history


def _fmt_qty(val: Any) -> str:
    dec = _to_dec(val)
    if dec == dec.to_integral_value():
        return str(int(dec))
    return f"{dec.normalize():f}"


def format_opname_closing_summary_message(daily_data: dict[str, Any]) -> str:
    """Format teks ringkasan closing opname etalase (fokus pada item retur & selisih)."""
    op_date = daily_data.get("opname_date") or "-"
    session = daily_data.get("session") or {}
    summary = daily_data.get("summary") or {}
    lines = daily_data.get("lines") or []

    pic = session.get("performed_by") or session.get("actor") or "Tim Toko"
    counted = int(summary.get("counted_items") or 0)
    total_items = int(summary.get("total_items") or 0)
    tot_in = _fmt_qty(summary.get("total_in") or 0)
    tot_ret = _fmt_qty(summary.get("total_return") or 0)
    tot_out = _fmt_qty(summary.get("total_out") or 0)
    tot_close = _fmt_qty(summary.get("total_closing") or 0)
    tot_var_num = _to_dec(summary.get("total_variance") or 0)
    var_prefix = "+" if tot_var_num > 0 else ""
    tot_var = f"{var_prefix}{_fmt_qty(tot_var_num)}"

    variance_lines = [ln for ln in lines if _to_dec(ln.get("variance_qty")) != 0]
    return_lines = [ln for ln in lines if _to_dec(ln.get("return_qty")) > 0]

    parts: list[str] = [
        f"Rekap Opname Etalase Harian ({op_date})",
        f"Petugas: {pic} | Dicek: {counted}/{total_items} SKU",
        f"Masuk: {tot_in} | Retur: {tot_ret} | Keluar: {tot_out} | Sisa Closing: {tot_close} | Selisih Net: {tot_var}",
    ]

    if variance_lines:
        parts.append("")
        parts.append(f"Item Berselisih ({len(variance_lines)}):")
        for ln in variance_lines[:15]:
            v = _to_dec(ln.get("variance_qty"))
            sign = "+" if v > 0 else ""
            exp_s = _fmt_qty(ln.get("expected_qty"))
            cls_s = _fmt_qty(ln.get("closing_physical_qty"))
            note_part = f" - {ln['notes']}" if ln.get("notes") else ""
            parts.append(f"- {ln['name']}: sisa {exp_s}, fisik {cls_s} (selisih {sign}{_fmt_qty(v)}){note_part}")
        if len(variance_lines) > 15:
            parts.append(f"... +{len(variance_lines) - 15} item lainnya")

    if return_lines:
        parts.append("")
        parts.append(f"Item Retur / Rusak ({len(return_lines)}):")
        for ln in return_lines[:10]:
            reason = f" ({ln['return_reason']})" if ln.get("return_reason") else ""
            parts.append(f"- {ln['name']}: {_fmt_qty(ln.get('return_qty'))} {ln.get('unit', 'pcs')}{reason}")
        if len(return_lines) > 10:
            parts.append(f"... +{len(return_lines) - 10} item lainnya")

    if not variance_lines and not return_lines:
        parts.append("")
        parts.append("Semua stok fisik sesuai ekspektasi (0 selisih, 0 retur).")

    return "\n".join(parts)


async def send_opname_closing_telegram_notification(
    db: AsyncSession,
    opname_date: date,
    daily_data: dict[str, Any],
) -> bool:
    """Kirim ringkasan closing opname etalase ke Telegram jika target chat dikonfigurasi."""
    from app.config import settings
    from app.bot import telegram_client as tg

    chat_id, thread_id = settings.get_opname_target_chat_and_thread()
    if not chat_id:
        return False

    msg = format_opname_closing_summary_message(daily_data)
    base_url = (getattr(settings, "public_dashboard_url", "") or "").rstrip("/")
    reply_markup = (
        {
            "inline_keyboard": [
                [{"text": "Buka Opname Etalase", "url": f"{base_url}/opname-etalase"}]
            ]
        }
        if base_url
        else None
    )

    try:
        res = await tg.send_message(
            chat_id,
            msg,
            thread_id,
            reply_markup=reply_markup,
            parse_mode=None,
        )
        if res is not None:
            session = (
                await db.execute(
                    select(StorefrontOpnameSession).where(
                        StorefrontOpnameSession.opname_date == opname_date
                    )
                )
            ).scalar_one_or_none()
            if session:
                session.telegram_sent_at = datetime.now(timezone.utc).replace(tzinfo=None)
                await db.commit()
            return True
    except Exception as exc:
        print(f"[OPNAME TELEGRAM ERROR] Gagal kirim ringkasan opname {opname_date}: {exc}")
    return False


def _opname_week_bucket(d: date) -> int:
    """Kelompokkan tanggal dalam bulan ke W1..W5 (mengikuti kalender Senin-Minggu W5+)."""
    first_day = date(d.year, d.month, 1)
    wk = ((d.day + first_day.weekday() - 1) // 7) + 1
    return 5 if wk >= 5 else wk


def _blank_weekly_buckets() -> dict[int, float]:
    return {1: 0.0, 2: 0.0, 3: 0.0, 4: 0.0, 5: 0.0}


def _fmt_weekly_buckets(src: dict[int, float]) -> dict[str, float]:
    w1 = round(src.get(1, 0.0), 2)
    w2 = round(src.get(2, 0.0), 2)
    w3 = round(src.get(3, 0.0), 2)
    w4 = round(src.get(4, 0.0), 2)
    w5 = round(src.get(5, 0.0), 2)
    return {
        "w1": w1,
        "w2": w2,
        "w3": w3,
        "w4": w4,
        "w5": w5,
        "total": round(w1 + w2 + w3 + w4 + w5, 2),
    }


def _is_draft_line_populated(
    *,
    is_counted: bool,
    closing_physical_qty: Any,
    in_qty: float,
    return_qty: float,
    out_qty: float,
) -> bool:
    return bool(
        is_counted
        or closing_physical_qty is not None
        or in_qty != 0.0
        or return_qty != 0.0
        or out_qty != 0.0
    )


async def _fetch_period_totals(
    db: AsyncSession,
    *,
    s_date: date,
    e_date: date,
    allowed_statuses: tuple[str, ...],
    category_norm: str | None,
) -> dict[str, Any]:
    """Hitung ringkasan cepat untuk periode pembanding."""
    stmt = (
        select(
            StorefrontOpnameSession.opname_date,
            StorefrontOpnameSession.status,
            StorefrontOpnameLine.category_snapshot,
            StorefrontOpnameLine.in_qty,
            StorefrontOpnameLine.return_qty,
            StorefrontOpnameLine.out_qty,
            StorefrontOpnameLine.variance_qty,
            StorefrontOpnameLine.closing_physical_qty,
            StorefrontOpnameLine.is_counted,
        )
        .join(
            StorefrontOpnameSession,
            StorefrontOpnameLine.session_id == StorefrontOpnameSession.id,
        )
        .where(
            StorefrontOpnameSession.opname_date >= s_date,
            StorefrontOpnameSession.opname_date <= e_date,
            StorefrontOpnameSession.status.in_(allowed_statuses),
        )
    )
    rows = (await db.execute(stmt)).all()
    days: set[date] = set()
    tot_in = 0.0
    tot_ret = 0.0
    tot_out = 0.0
    tot_abs_var = 0.0
    for op_d, st, cat, q_in, q_ret, q_out, q_var, q_close, counted in rows:
        if category_norm and (cat or "").strip().lower() != category_norm:
            continue
        f_in = float(q_in or 0.0)
        f_ret = float(q_ret or 0.0)
        f_out = float(q_out or 0.0)
        if st == "draft" and not _is_draft_line_populated(
            is_counted=bool(counted),
            closing_physical_qty=q_close,
            in_qty=f_in,
            return_qty=f_ret,
            out_qty=f_out,
        ):
            continue
        days.add(op_d)
        tot_in += f_in
        tot_ret += f_ret
        tot_out += f_out
        tot_abs_var += abs(float(q_var or 0.0))

    return {
        "session_days": len(days),
        "total_in": round(tot_in, 2),
        "total_return": round(tot_ret, 2),
        "total_out": round(tot_out, 2),
        "total_abs_variance": round(tot_abs_var, 2),
    }


async def get_storefront_opname_dashboard(
    db: AsyncSession,
    *,
    year: int | None = None,
    month: int | None = None,
    month_end: int | None = None,
    start_date: date | None = None,
    end_date: date | None = None,
    category: str | None = None,
    include_draft: bool = False,
    include_financials: bool = True,
) -> dict[str, Any]:
    """
    Bangun Rekap & Dashboard Opname Etalase Harian:
    - KPI ringkas periode (keluar/terjual, masuk, retur, selisih, akurasi hitung, closing akhir)
    - Pembanding periode sebelumnya (MoM / rentang setara)
    - Seri harian & ringkasan bulanan Jan..Des tahun berjalan
    - Rekap mingguan (W1..W5+) per kategori dan matriks performa per SKU
    - Analitik retur per alasan & daftar hari/SKU berselisih tertinggi
    """
    s_date, e_date, period_label = await resolve_period(
        year=year,
        month=month,
        month_end=month_end,
        start_date=start_date,
        end_date=end_date,
    )
    target_year = year or s_date.year
    category_clean = category.strip() if category and category.strip() != "all" else None
    category_norm = category_clean.lower() if category_clean else None
    allowed_statuses: tuple[str, ...] = (
        ("submitted", "locked", "draft") if include_draft else ("submitted", "locked")
    )

    sku_rows = (await db.execute(select(StorefrontSku))).scalars().all()
    sku_by_id: dict[int, StorefrontSku] = {sku.id: sku for sku in sku_rows}

    sessions_in_period = (
        await db.execute(
            select(StorefrontOpnameSession)
            .where(
                StorefrontOpnameSession.opname_date >= s_date,
                StorefrontOpnameSession.opname_date <= e_date,
            )
            .order_by(StorefrontOpnameSession.opname_date.asc())
        )
    ).scalars().all()

    submitted_days = 0
    locked_days = 0
    draft_dates: list[str] = []
    session_meta: dict[int, StorefrontOpnameSession] = {}
    for sess in sessions_in_period:
        if sess.status == "submitted":
            submitted_days += 1
        elif sess.status == "locked":
            locked_days += 1
        elif sess.status == "draft":
            draft_dates.append(sess.opname_date.isoformat())
        if sess.status in allowed_statuses:
            session_meta[sess.id] = sess

    raw_lines = []
    if session_meta:
        line_stmt = (
            select(
                StorefrontOpnameLine.session_id,
                StorefrontOpnameLine.opname_date,
                StorefrontOpnameLine.sku_id,
                StorefrontOpnameLine.sku_name_snapshot,
                StorefrontOpnameLine.category_snapshot,
                StorefrontOpnameLine.unit_snapshot,
                StorefrontOpnameLine.opening_qty,
                StorefrontOpnameLine.in_qty,
                StorefrontOpnameLine.return_qty,
                StorefrontOpnameLine.return_reason,
                StorefrontOpnameLine.out_qty,
                StorefrontOpnameLine.expected_qty,
                StorefrontOpnameLine.closing_physical_qty,
                StorefrontOpnameLine.variance_qty,
                StorefrontOpnameLine.is_counted,
            )
            .where(StorefrontOpnameLine.session_id.in_(list(session_meta.keys())))
            .order_by(StorefrontOpnameLine.opname_date.asc(), StorefrontOpnameLine.id.asc())
        )
        raw_lines = (await db.execute(line_stmt)).all()

    # Kumpulkan daftar kategori tersedia dari katalog + histori tahun target
    cat_set: set[str] = {sku.category for sku in sku_rows if sku.category}
    for row in raw_lines:
        if row.category_snapshot:
            cat_set.add(row.category_snapshot)
    ordered_cats = [c for c in STOREFRONT_CATEGORIES if c in cat_set]
    extra_cats = sorted(c for c in cat_set if c not in STOREFRONT_CATEGORIES)
    available_categories = ordered_cats + extra_cats

    total_in = 0.0
    total_return = 0.0
    total_out = 0.0
    total_net_variance = 0.0
    total_abs_variance = 0.0
    total_expected = 0.0
    out_value_est = 0.0
    return_value_est = 0.0
    variance_value_est = 0.0

    counted_line_count = 0
    exact_match_line_count = 0
    variance_line_count = 0
    return_line_count = 0

    daily_map: dict[date, dict[str, Any]] = {}
    cat_agg: dict[str, dict[str, Any]] = {}
    sku_agg: dict[int, dict[str, Any]] = {}
    return_reasons_map: dict[str, dict[str, Any]] = {}

    included_session_dates: set[date] = set()
    latest_date_in_data: date | None = None

    for ln in raw_lines:
        cat_label = (ln.category_snapshot or "Lainnya").strip() or "Lainnya"
        if category_norm and cat_label.lower() != category_norm:
            continue

        sess = session_meta[ln.session_id]
        q_open = float(ln.opening_qty or 0.0)
        q_in = float(ln.in_qty or 0.0)
        q_ret = float(ln.return_qty or 0.0)
        q_out = float(ln.out_qty or 0.0)
        q_exp = float(ln.expected_qty or 0.0)
        has_closing = ln.closing_physical_qty is not None
        q_close = float(ln.closing_physical_qty) if has_closing else q_exp
        q_var = float(ln.variance_qty or 0.0)
        is_counted = bool(ln.is_counted or has_closing)

        if sess.status == "draft" and not _is_draft_line_populated(
            is_counted=is_counted,
            closing_physical_qty=ln.closing_physical_qty,
            in_qty=q_in,
            return_qty=q_ret,
            out_qty=q_out,
        ):
            continue

        op_d = ln.opname_date
        included_session_dates.add(op_d)
        if latest_date_in_data is None or op_d > latest_date_in_data:
            latest_date_in_data = op_d

        sku_obj = sku_by_id.get(ln.sku_id)
        unit_price = float(sku_obj.default_price or 0.0) if (sku_obj and include_financials) else 0.0

        total_in += q_in
        total_return += q_ret
        total_out += q_out
        total_net_variance += q_var
        total_abs_variance += abs(q_var)
        total_expected += q_exp
        if include_financials and unit_price > 0:
            out_value_est += q_out * unit_price
            return_value_est += q_ret * unit_price
            variance_value_est += q_var * unit_price

        if is_counted:
            counted_line_count += 1
            if q_var == 0:
                exact_match_line_count += 1
        if q_var != 0:
            variance_line_count += 1
        if q_ret > 0:
            return_line_count += 1
            r_label = (ln.return_reason or "").strip() or "Tanpa keterangan"
            if r_label not in return_reasons_map:
                return_reasons_map[r_label] = {
                    "reason": r_label,
                    "count": 0,
                    "qty_return": 0.0,
                    "value_est": 0.0 if include_financials else None,
                }
            return_reasons_map[r_label]["count"] += 1
            return_reasons_map[r_label]["qty_return"] += q_ret
            if include_financials and unit_price > 0:
                return_reasons_map[r_label]["value_est"] += q_ret * unit_price

        # Harian
        if op_d not in daily_map:
            daily_map[op_d] = {
                "opname_date": op_d.isoformat(),
                "status": sess.status,
                "performed_by": sess.performed_by or sess.actor,
                "line_count": 0,
                "in_qty": 0.0,
                "return_qty": 0.0,
                "out_qty": 0.0,
                "closing_qty": 0.0,
                "expected_qty": 0.0,
                "net_variance_qty": 0.0,
                "abs_variance_qty": 0.0,
                "variance_count": 0,
                "return_count": 0,
                "_issues": [],
            }
        d_bucket = daily_map[op_d]
        d_bucket["line_count"] += 1
        d_bucket["in_qty"] += q_in
        d_bucket["return_qty"] += q_ret
        d_bucket["out_qty"] += q_out
        d_bucket["closing_qty"] += q_close
        d_bucket["expected_qty"] += q_exp
        d_bucket["net_variance_qty"] += q_var
        d_bucket["abs_variance_qty"] += abs(q_var)
        if q_var != 0:
            d_bucket["variance_count"] += 1
            d_bucket["_issues"].append((abs(q_var), f"{ln.sku_name_snapshot} ({'+' if q_var > 0 else ''}{_fmt_qty(q_var)})"))
        if q_ret > 0:
            d_bucket["return_count"] += 1
            d_bucket["_issues"].append((q_ret * 2.0, f"{ln.sku_name_snapshot} (retur {_fmt_qty(q_ret)})"))

        # Kategori & Mingguan
        wk = _opname_week_bucket(op_d)
        if cat_label not in cat_agg:
            cat_agg[cat_label] = {
                "category": cat_label,
                "sku_ids": set(),
                "in_qty": 0.0,
                "return_qty": 0.0,
                "out_qty": 0.0,
                "net_variance_qty": 0.0,
                "abs_variance_qty": 0.0,
                "closing_by_date": defaultdict(float),
                "weekly_out": _blank_weekly_buckets(),
                "weekly_in": _blank_weekly_buckets(),
                "weekly_return": _blank_weekly_buckets(),
                "weekly_variance": _blank_weekly_buckets(),
            }
        cb = cat_agg[cat_label]
        cb["sku_ids"].add(ln.sku_id)
        cb["in_qty"] += q_in
        cb["return_qty"] += q_ret
        cb["out_qty"] += q_out
        cb["net_variance_qty"] += q_var
        cb["abs_variance_qty"] += abs(q_var)
        cb["closing_by_date"][op_d] += q_close
        cb["weekly_out"][wk] += q_out
        cb["weekly_in"][wk] += q_in
        cb["weekly_return"][wk] += q_ret
        cb["weekly_variance"][wk] += q_var

        # Per SKU
        if ln.sku_id not in sku_agg:
            sku_agg[ln.sku_id] = {
                "sku_id": ln.sku_id,
                "name": sku_obj.name if sku_obj else ln.sku_name_snapshot,
                "category": cat_label,
                "unit": ln.unit_snapshot or (sku_obj.unit if sku_obj else "pcs"),
                "is_active": bool(sku_obj.is_active) if sku_obj else True,
                "default_price": round(unit_price, 2) if include_financials else None,
                "days_active": 0,
                "first_date": op_d,
                "opening_start_qty": q_open,
                "last_date": op_d,
                "closing_end_qty": q_close,
                "in_qty": 0.0,
                "return_qty": 0.0,
                "out_qty": 0.0,
                "net_variance_qty": 0.0,
                "abs_variance_qty": 0.0,
                "variance_days": 0,
                "return_days": 0,
                "weeks_out": _blank_weekly_buckets(),
            }
        sb = sku_agg[ln.sku_id]
        sb["days_active"] += 1
        if op_d < sb["first_date"]:
            sb["first_date"] = op_d
            sb["opening_start_qty"] = q_open
        if op_d >= sb["last_date"]:
            sb["last_date"] = op_d
            sb["closing_end_qty"] = q_close
        sb["in_qty"] += q_in
        sb["return_qty"] += q_ret
        sb["out_qty"] += q_out
        sb["net_variance_qty"] += q_var
        sb["abs_variance_qty"] += abs(q_var)
        if q_var != 0:
            sb["variance_days"] += 1
        if q_ret > 0:
            sb["return_days"] += 1
        sb["weeks_out"][wk] += q_out

    # Seri bulanan Jan..Des pada target_year
    year_start = date(target_year, 1, 1)
    year_end = date(target_year, 12, 31)
    year_stmt = (
        select(
            StorefrontOpnameLine.opname_date,
            StorefrontOpnameSession.status,
            StorefrontOpnameLine.category_snapshot,
            StorefrontOpnameLine.in_qty,
            StorefrontOpnameLine.return_qty,
            StorefrontOpnameLine.out_qty,
            StorefrontOpnameLine.closing_physical_qty,
            StorefrontOpnameLine.expected_qty,
            StorefrontOpnameLine.variance_qty,
            StorefrontOpnameLine.is_counted,
        )
        .join(
            StorefrontOpnameSession,
            StorefrontOpnameLine.session_id == StorefrontOpnameSession.id,
        )
        .where(
            StorefrontOpnameSession.opname_date >= year_start,
            StorefrontOpnameSession.opname_date <= year_end,
            StorefrontOpnameSession.status.in_(allowed_statuses),
        )
    )
    year_lines = (await db.execute(year_stmt)).all()
    monthly_buckets: dict[int, dict[str, Any]] = {
        m: {
            "month": m,
            "label": MONTH_NAMES[m - 1][:3],
            "full_label": MONTH_NAMES[m - 1],
            "days": set(),
            "in_qty": 0.0,
            "return_qty": 0.0,
            "out_qty": 0.0,
            "net_variance_qty": 0.0,
            "abs_variance_qty": 0.0,
            "latest_date": None,
            "closing_by_date": defaultdict(float),
        }
        for m in range(1, 13)
    }
    for op_d, st, cat, q_in, q_ret, q_out, q_close, q_exp, q_var, counted in year_lines:
        if category_norm and (cat or "").strip().lower() != category_norm:
            continue
        f_in = float(q_in or 0.0)
        f_ret = float(q_ret or 0.0)
        f_out = float(q_out or 0.0)
        if st == "draft" and not _is_draft_line_populated(
            is_counted=bool(counted),
            closing_physical_qty=q_close,
            in_qty=f_in,
            return_qty=f_ret,
            out_qty=f_out,
        ):
            continue
        mb = monthly_buckets[op_d.month]
        mb["days"].add(op_d)
        mb["in_qty"] += f_in
        mb["return_qty"] += f_ret
        mb["out_qty"] += f_out
        mb["net_variance_qty"] += float(q_var or 0.0)
        mb["abs_variance_qty"] += abs(float(q_var or 0.0))
        close_val = float(q_close) if q_close is not None else float(q_exp or 0.0)
        mb["closing_by_date"][op_d] += close_val
        if mb["latest_date"] is None or op_d > mb["latest_date"]:
            mb["latest_date"] = op_d

    monthly_series = [
        {
            "month": mb["month"],
            "label": mb["label"],
            "full_label": mb["full_label"],
            "session_days": len(mb["days"]),
            "in_qty": round(mb["in_qty"], 2),
            "return_qty": round(mb["return_qty"], 2),
            "out_qty": round(mb["out_qty"], 2),
            "net_variance_qty": round(mb["net_variance_qty"], 2),
            "abs_variance_qty": round(mb["abs_variance_qty"], 2),
            "closing_end_qty": round(
                mb["closing_by_date"].get(mb["latest_date"], 0.0), 2
            )
            if mb["latest_date"]
            else 0.0,
        }
        for mb in monthly_buckets.values()
    ]

    # Prev period comparison
    prev_s, prev_e = get_previous_period(s_date, e_date)
    prev_totals = await _fetch_period_totals(
        db,
        s_date=prev_s,
        e_date=prev_e,
        allowed_statuses=allowed_statuses,
        category_norm=category_norm,
    )

    session_days = len(included_session_dates)
    daily_series = []
    anomaly_days = []
    for op_d in sorted(daily_map.keys()):
        item = daily_map[op_d]
        row = {
            "opname_date": item["opname_date"],
            "status": item["status"],
            "performed_by": item["performed_by"],
            "line_count": item["line_count"],
            "in_qty": round(item["in_qty"], 2),
            "return_qty": round(item["return_qty"], 2),
            "out_qty": round(item["out_qty"], 2),
            "closing_qty": round(item["closing_qty"], 2),
            "expected_qty": round(item["expected_qty"], 2),
            "net_variance_qty": round(item["net_variance_qty"], 2),
            "abs_variance_qty": round(item["abs_variance_qty"], 2),
            "variance_count": item["variance_count"],
            "return_count": item["return_count"],
        }
        daily_series.append(row)
        if item["variance_count"] > 0 or item["return_count"] > 0:
            ranked_issues = sorted(item["_issues"], key=lambda x: x[0], reverse=True)
            anomaly_days.append(
                {
                    **row,
                    "severity_score": round(item["abs_variance_qty"] + item["return_qty"] * 2.0, 2),
                    "top_issues": [txt for _, txt in ranked_issues[:3]],
                }
            )
    anomaly_days.sort(key=lambda r: r["severity_score"], reverse=True)
    anomaly_days = anomaly_days[:15]

    ending_closing_qty = (
        daily_map[latest_date_in_data]["closing_qty"] if latest_date_in_data and latest_date_in_data in daily_map else 0.0
    )

    weekly_by_category = sorted(
        [
            {
                "category": cb["category"],
                "sku_count": len(cb["sku_ids"]),
                "in_qty": round(cb["in_qty"], 2),
                "return_qty": round(cb["return_qty"], 2),
                "out_qty": round(cb["out_qty"], 2),
                "net_variance_qty": round(cb["net_variance_qty"], 2),
                "abs_variance_qty": round(cb["abs_variance_qty"], 2),
                "closing_end_qty": round(cb["closing_by_date"].get(latest_date_in_data, 0.0), 2)
                if latest_date_in_data
                else 0.0,
                "out_share_pct": safe_pct(cb["out_qty"], total_out) or 0.0,
                "weekly_out": _fmt_weekly_buckets(cb["weekly_out"]),
                "weekly_in": _fmt_weekly_buckets(cb["weekly_in"]),
                "weekly_return": _fmt_weekly_buckets(cb["weekly_return"]),
                "weekly_variance": _fmt_weekly_buckets(cb["weekly_variance"]),
            }
            for cb in cat_agg.values()
        ],
        key=lambda r: (r["out_qty"], r["in_qty"]),
        reverse=True,
    )

    by_sku = sorted(
        [
            {
                "sku_id": sb["sku_id"],
                "name": sb["name"],
                "category": sb["category"],
                "unit": sb["unit"],
                "is_active": sb["is_active"],
                "default_price": sb["default_price"],
                "days_active": sb["days_active"],
                "opening_start_qty": round(sb["opening_start_qty"], 2),
                "in_qty": round(sb["in_qty"], 2),
                "return_qty": round(sb["return_qty"], 2),
                "out_qty": round(sb["out_qty"], 2),
                "closing_end_qty": round(sb["closing_end_qty"], 2),
                "net_variance_qty": round(sb["net_variance_qty"], 2),
                "abs_variance_qty": round(sb["abs_variance_qty"], 2),
                "variance_days": sb["variance_days"],
                "return_days": sb["return_days"],
                "weeks_out": _fmt_weekly_buckets(sb["weeks_out"]),
            }
            for sb in sku_agg.values()
        ],
        key=lambda r: (r["out_qty"], r["in_qty"], r["closing_end_qty"]),
        reverse=True,
    )

    top_variance_skus = sorted(
        [r for r in by_sku if r["abs_variance_qty"] > 0],
        key=lambda r: (r["abs_variance_qty"], abs(r["net_variance_qty"])),
        reverse=True,
    )[:12]

    top_return_skus = sorted(
        [r for r in by_sku if r["return_qty"] > 0],
        key=lambda r: r["return_qty"],
        reverse=True,
    )[:12]

    return_by_reason = sorted(
        [
            {
                "reason": rv["reason"],
                "count": rv["count"],
                "qty_return": round(rv["qty_return"], 2),
                "value_est": round(rv["value_est"], 2) if include_financials and rv["value_est"] is not None else None,
            }
            for rv in return_reasons_map.values()
        ],
        key=lambda r: r["qty_return"],
        reverse=True,
    )

    priced_sku_count = sum(1 for s in sku_agg.values() if s["default_price"] and s["default_price"] > 0)
    accuracy_rate_pct = safe_pct(exact_match_line_count, counted_line_count)
    return_denom = total_in if total_in > 0 else (total_out + total_return)
    return_rate_pct = safe_pct(total_return, return_denom) or 0.0
    total_available = total_out + total_return + ending_closing_qty
    sell_through_pct = safe_pct(total_out, total_available) or 0.0

    return {
        "period": {
            "start_date": s_date.isoformat(),
            "end_date": e_date.isoformat(),
            "label": period_label,
            "target_year": target_year,
        },
        "include_financials": include_financials,
        "include_draft": include_draft,
        "available_categories": available_categories,
        "summary": {
            "session_days": session_days,
            "submitted_days": submitted_days,
            "locked_days": locked_days,
            "draft_days": len(draft_dates),
            "draft_dates": draft_dates,
            "active_sku_count": len(sku_agg),
            "priced_sku_count": priced_sku_count if include_financials else None,
            "total_in": round(total_in, 2),
            "total_return": round(total_return, 2),
            "total_out": round(total_out, 2),
            "ending_closing_qty": round(ending_closing_qty, 2),
            "ending_closing_date": latest_date_in_data.isoformat() if latest_date_in_data else None,
            "total_net_variance": round(total_net_variance, 2),
            "total_abs_variance": round(total_abs_variance, 2),
            "avg_daily_out": round(total_out / session_days, 1) if session_days > 0 else 0.0,
            "avg_daily_in": round(total_in / session_days, 1) if session_days > 0 else 0.0,
            "sell_through_pct": sell_through_pct,
            "return_rate_pct": return_rate_pct,
            "accuracy_rate_pct": accuracy_rate_pct if accuracy_rate_pct is not None else 100.0,
            "counted_line_count": counted_line_count,
            "exact_match_line_count": exact_match_line_count,
            "variance_line_count": variance_line_count,
            "return_line_count": return_line_count,
            "estimated_out_value": round(out_value_est, 2) if include_financials else None,
            "estimated_return_value": round(return_value_est, 2) if include_financials else None,
            "estimated_variance_value": round(variance_value_est, 2) if include_financials else None,
        },
        "prev_period": {
            "start_date": prev_s.isoformat(),
            "end_date": prev_e.isoformat(),
            **prev_totals,
            "out_change_pct": calc_pct_change(total_out, prev_totals["total_out"]),
            "in_change_pct": calc_pct_change(total_in, prev_totals["total_in"]),
            "return_change_pct": calc_pct_change(total_return, prev_totals["total_return"]),
            "abs_variance_change_pct": calc_pct_change(
                total_abs_variance, prev_totals["total_abs_variance"]
            ),
        },
        "daily_series": daily_series,
        "monthly_series": monthly_series,
        "weekly_by_category": weekly_by_category,
        "by_sku": by_sku,
        "return_analytics": {
            "total_return": round(total_return, 2),
            "return_line_count": return_line_count,
            "by_reason": return_by_reason,
            "top_skus": top_return_skus,
        },
        "variance_analytics": {
            "total_net_variance": round(total_net_variance, 2),
            "total_abs_variance": round(total_abs_variance, 2),
            "variance_line_count": variance_line_count,
            "top_skus": top_variance_skus,
            "anomaly_days": anomaly_days,
        },
    }


def export_storefront_opname_dashboard_csv(report: dict[str, Any]) -> str:
    """Bangun file CSV UTF-8 untuk rekap per SKU Opname Etalase pada periode aktif."""
    buf = io.StringIO()
    buf.write("\ufeff")
    writer = csv.writer(buf)
    writer.writerow(
        [
            "Periode",
            "Kategori",
            "Nama SKU",
            "Status SKU",
            "Satuan",
            "Hari Aktif",
            "Saldo Awal Periode",
            "Total Masuk",
            "Total Retur",
            "Total Keluar",
            "Closing Akhir",
            "Selisih Net",
            "Selisih Absolut",
            "Hari Berselisih",
            "W1 Keluar",
            "W2 Keluar",
            "W3 Keluar",
            "W4 Keluar",
            "W5+ Keluar",
        ]
    )
    period_label = report.get("period", {}).get("label", "")
    for row in report.get("by_sku", []):
        wk = row.get("weeks_out", {})
        writer.writerow(
            [
                period_label,
                row.get("category"),
                row.get("name"),
                "Aktif" if row.get("is_active") else "Arsip",
                row.get("unit"),
                row.get("days_active"),
                row.get("opening_start_qty"),
                row.get("in_qty"),
                row.get("return_qty"),
                row.get("out_qty"),
                row.get("closing_end_qty"),
                row.get("net_variance_qty"),
                row.get("abs_variance_qty"),
                row.get("variance_days"),
                wk.get("w1", 0),
                wk.get("w2", 0),
                wk.get("w3", 0),
                wk.get("w4", 0),
                wk.get("w5", 0),
            ]
        )
    return buf.getvalue()
