"""
app/services/storefront_opname_service.py — Layanan katalog SKU etalase dan opname harian smartphone.
"""
from __future__ import annotations

import re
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
