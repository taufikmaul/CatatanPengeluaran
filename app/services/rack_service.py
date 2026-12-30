"""
app/services/rack_service.py — Layanan Manajemen Rak (Bahan/Kemasan & Display Produk) serta Kartu Stok QR Transaksional.
"""
from __future__ import annotations

import secrets
from datetime import date, datetime, timezone
from decimal import Decimal
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.models.fixed_asset import FixedAsset
from app.models.inventory import InventoryMovement
from app.models.master_item import MasterItem
from app.models.storage_rack import RackStockMovement, StorageRack, StorageRackItem
from app.models.storefront_opname import StorefrontOpnameLine, StorefrontOpnameSession, StorefrontSku
from app.services.accounting_lock_service import ensure_period_open
from app.services.inventory_service import (
    consume_lots_fefo,
    convert_qty_to_master_base,
    get_canonical_base_unit,
    get_item_stock_position,
)

VALID_RACK_TYPES = {"material", "display"}
VALID_RACK_ZONES = {"gudang", "dapur", "packing", "display", "lainnya"}
VALID_RACK_ACTIONS = {"ambil", "kembalikan", "restock", "waste", "opname", "pindah"}
VALID_TRACKING_MODES = {"bom_log", "sync_global", "display_stock"}


def _utcnow_naive() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


def _infer_rack_defaults_from_asset(asset: FixedAsset) -> tuple[str, str]:
    """Tebak tipe rak ('material'|'display') dan zona default dari profil aset fisik."""
    name_l = (asset.name or "").lower()
    loc_l = (asset.location or "").lower()
    grp_l = (asset.asset_group or "").lower()

    if any(k in loc_l for k in ("display", "etalase", "kasir", "outlet", "depan")):
        zone = "display"
    elif any(k in loc_l for k in ("packing", "kemas")):
        zone = "packing"
    elif any(k in loc_l for k in ("dapur", "produksi", "kitchen")):
        zone = "dapur"
    elif any(k in loc_l for k in ("gudang", "warehouse", "storage")):
        zone = "gudang"
    elif any(k in name_l for k in ("showcase", "etalase", "display")):
        zone = "display"
    else:
        zone = "lainnya"

    is_display_asset = any(k in name_l for k in ("showcase", "etalase", "display")) or (
        zone == "display" and "pendingin" in grp_l
    )
    rack_type = "display" if is_display_asset else "material"
    if rack_type == "display" and zone == "lainnya":
        zone = "display"
    return rack_type, zone


def _to_dec(val: Any, default: str = "0") -> Decimal:
    if val is None or val == "":
        return Decimal(default)
    return Decimal(str(val))


def _build_master_unit_options(mi: MasterItem) -> list[dict[str, Any]]:
    """Kumpulkan pilihan satuan input valid untuk suatu MasterItem (base + beli + ecer + varian kemasan)."""
    base_unit = get_canonical_base_unit(mi)
    seen: set[str] = set()
    options: list[dict[str, Any]] = []

    def _add(unit: str | None, label: str | None = None, packaging_id: int | None = None) -> None:
        u = (unit or "").strip()
        if not u:
            return
        key = f"{u.lower()}::{packaging_id or ''}"
        if key in seen:
            return
        seen.add(key)
        options.append(
            {
                "unit": u,
                "label": label or u,
                "packaging_id": packaging_id,
            }
        )

    _add(base_unit, f"{base_unit} (Dasar)")
    for pkg in getattr(mi, "packagings", None) or []:
        if not getattr(pkg, "is_active", True):
            continue
        _add(pkg.purchase_unit, f"{pkg.purchase_unit} ({pkg.label})", pkg.id)
        if pkg.retail_unit and pkg.retail_unit.lower() != (pkg.purchase_unit or "").lower():
            _add(pkg.retail_unit, f"{pkg.retail_unit} (Ecer · {pkg.label})", pkg.id)

    _add(getattr(mi, "satuan_beli", None))
    _add(getattr(mi, "satuan_ecer", None))
    return options


async def _load_rack_with_items(db: AsyncSession, *, rack_id: int | None = None, qr_token: str | None = None) -> StorageRack | None:
    stmt = select(StorageRack).options(
        selectinload(StorageRack.fixed_asset),
        selectinload(StorageRack.items).selectinload(StorageRackItem.master_item).selectinload(MasterItem.packagings),
        selectinload(StorageRack.items).selectinload(StorageRackItem.storefront_sku),
    )
    if rack_id is not None:
        stmt = stmt.where(StorageRack.id == rack_id)
    elif qr_token is not None:
        stmt = stmt.where(StorageRack.qr_token == qr_token.strip())
    else:
        return None
    res = await db.execute(stmt)
    return res.scalar_one_or_none()


async def _get_rack_allocated_totals_by_master(db: AsyncSession) -> dict[int, Decimal]:
    res = await db.execute(
        select(
            StorageRackItem.master_item_id,
            func.coalesce(func.sum(StorageRackItem.current_qty_base), 0),
        )
        .join(StorageRack, StorageRack.id == StorageRackItem.rack_id)
        .where(
            StorageRack.is_active == True,  # noqa: E712
            StorageRackItem.is_active == True,  # noqa: E712
            StorageRackItem.master_item_id.is_not(None),
        )
        .group_by(StorageRackItem.master_item_id)
    )
    return {int(mid): _to_dec(total).quantize(Decimal("0.0001")) for mid, total in res.all() if mid is not None}


async def _get_global_stock_totals_by_master(db: AsyncSession, master_ids: list[int] | None = None) -> dict[int, Decimal]:
    stmt = select(
        InventoryMovement.master_item_id,
        func.coalesce(func.sum(InventoryMovement.qty_base), 0),
    )
    if master_ids is not None:
        if not master_ids:
            return {}
        stmt = stmt.where(InventoryMovement.master_item_id.in_(master_ids))
    stmt = stmt.group_by(InventoryMovement.master_item_id)
    res = await db.execute(stmt)
    return {int(mid): _to_dec(total).quantize(Decimal("0.0001")) for mid, total in res.all()}


def _serialize_rack_summary(rack: StorageRack) -> dict[str, Any]:
    active_items = [it for it in (rack.items or []) if it.is_active]
    item_names: list[str] = []
    item_entries: list[dict[str, Any]] = []
    low_stock_count = 0
    for it in active_items:
        label_name = None
        if it.item_kind == "storefront_sku" and it.storefront_sku:
            label_name = it.storefront_sku.name
        elif it.master_item:
            label_name = it.master_item.item_name
        if label_name:
            item_names.append(label_name)
            item_entries.append(
                {
                    "name": label_name,
                    "layer_label": it.layer_label,
                }
            )
        if it.min_qty is not None and _to_dec(it.current_qty_base) <= _to_dec(it.min_qty):
            low_stock_count += 1
    asset = getattr(rack, "fixed_asset", None)
    return {
        "id": rack.id,
        "code": rack.code,
        "name": rack.name,
        "rack_type": rack.rack_type,
        "zone": rack.zone,
        "fixed_asset_id": rack.fixed_asset_id,
        "asset_code": asset.asset_code if asset else None,
        "asset_name": asset.name if asset else None,
        "asset_group": asset.asset_group if asset else None,
        "asset_location": asset.location if asset else None,
        "description": rack.description or "",
        "qr_token": rack.qr_token,
        "is_active": bool(rack.is_active),
        "item_count": len(active_items),
        "low_stock_count": low_stock_count,
        "item_names": item_names,
        "item_entries": item_entries,
        "created_at": rack.created_at.isoformat() if rack.created_at else None,
        "updated_at": rack.updated_at.isoformat() if rack.updated_at else None,
    }


async def list_asset_rack_candidates(
    db: AsyncSession,
    *,
    search: str | None = None,
) -> list[dict[str, Any]]:
    """Daftar inventaris aset aktif (tanpa data finansial) yang dapat dipilih sebagai rak atau display."""
    stmt = (
        select(FixedAsset)
        .where(
            FixedAsset.disposed_at.is_(None),
            func.lower(FixedAsset.status).notin_(("dihapus", "disposed", "rusak berat")),
        )
        .order_by(FixedAsset.asset_group.asc(), FixedAsset.asset_code.asc())
    )
    if search and search.strip():
        q = f"%{search.strip()}%"
        stmt = stmt.where(
            or_(
                FixedAsset.asset_code.ilike(q),
                FixedAsset.name.ilike(q),
                FixedAsset.asset_group.ilike(q),
                FixedAsset.location.ilike(q),
                FixedAsset.brand_model.ilike(q),
            )
        )
    assets = (await db.execute(stmt)).scalars().all()
    if not assets:
        return []

    linked_rows = (
        await db.execute(
            select(StorageRack.fixed_asset_id, StorageRack.code)
            .where(
                StorageRack.fixed_asset_id.is_not(None),
                StorageRack.is_active == True,  # noqa: E712
            )
            .order_by(StorageRack.code.asc())
        )
    ).all()
    linked_map: dict[int, list[str]] = {}
    for aid, rcode in linked_rows:
        if aid is not None:
            linked_map.setdefault(int(aid), []).append(str(rcode))

    candidates: list[dict[str, Any]] = []
    for a in assets:
        sugg_type, sugg_zone = _infer_rack_defaults_from_asset(a)
        codes = linked_map.get(a.id, [])
        candidates.append(
            {
                "id": a.id,
                "asset_code": a.asset_code,
                "name": a.name,
                "asset_group": a.asset_group,
                "brand_model": a.brand_model or "",
                "location": a.location,
                "condition": a.condition,
                "status": a.status,
                "suggested_rack_type": sugg_type,
                "suggested_zone": sugg_zone,
                "linked_rack_count": len(codes),
                "linked_rack_codes": codes,
            }
        )
    return candidates


async def list_racks(
    db: AsyncSession,
    *,
    rack_type: str | None = None,
    zone: str | None = None,
    search: str | None = None,
    include_inactive: bool = False,
) -> list[dict[str, Any]]:
    stmt = (
        select(StorageRack)
        .options(
            selectinload(StorageRack.fixed_asset),
            selectinload(StorageRack.items).selectinload(StorageRackItem.master_item),
            selectinload(StorageRack.items).selectinload(StorageRackItem.storefront_sku),
        )
        .order_by(StorageRack.zone.asc(), StorageRack.code.asc())
    )
    if not include_inactive:
        stmt = stmt.where(StorageRack.is_active == True)  # noqa: E712
    if rack_type and rack_type.strip():
        stmt = stmt.where(StorageRack.rack_type == rack_type.strip().lower())
    if zone and zone.strip():
        stmt = stmt.where(StorageRack.zone == zone.strip().lower())
    if search and search.strip():
        q = f"%{search.strip()}%"
        stmt = stmt.where(
            or_(
                StorageRack.code.ilike(q),
                StorageRack.name.ilike(q),
                StorageRack.description.ilike(q),
            )
        )
    res = await db.execute(stmt)
    return [_serialize_rack_summary(r) for r in res.scalars().all()]


async def create_rack(db: AsyncSession, payload: dict[str, Any]) -> StorageRack:
    code = (payload.get("code") or "").strip().upper()
    name = (payload.get("name") or "").strip()
    rack_type = (payload.get("rack_type") or "material").strip().lower()
    zone = (payload.get("zone") or ("display" if rack_type == "display" else "gudang")).strip().lower()
    fixed_asset_id = payload.get("fixed_asset_id")
    if fixed_asset_id is not None:
        asset = await db.get(FixedAsset, int(fixed_asset_id))
        if not asset:
            raise HTTPException(status_code=404, detail=f"Aset fisik #{fixed_asset_id} tidak ditemukan.")
        fixed_asset_id = asset.id

    if not code or not name:
        raise HTTPException(status_code=400, detail="Kode rak dan nama rak wajib diisi.")
    if rack_type not in VALID_RACK_TYPES:
        raise HTTPException(status_code=400, detail="Tipe rak harus 'material' atau 'display'.")
    if zone not in VALID_RACK_ZONES:
        raise HTTPException(status_code=400, detail=f"Zona rak tidak valid: {zone}.")

    dup = await db.execute(select(StorageRack).where(StorageRack.code == code))
    if dup.scalar_one_or_none():
        raise HTTPException(status_code=409, detail=f"Kode rak '{code}' sudah digunakan.")

    rack = StorageRack(
        code=code,
        name=name,
        rack_type=rack_type,
        zone=zone,
        fixed_asset_id=fixed_asset_id,
        description=(payload.get("description") or "").strip() or None,
        qr_token=secrets.token_hex(12),
        is_active=bool(payload.get("is_active", True)),
    )
    db.add(rack)
    await db.flush()
    await db.refresh(rack)
    return rack


async def update_rack(db: AsyncSession, rack_id: int, payload: dict[str, Any]) -> StorageRack:
    rack = await _load_rack_with_items(db, rack_id=rack_id)
    if not rack:
        raise HTTPException(status_code=404, detail="Rak tidak ditemukan.")

    if "code" in payload and payload["code"] is not None:
        new_code = payload["code"].strip().upper()
        if not new_code:
            raise HTTPException(status_code=400, detail="Kode rak tidak boleh kosong.")
        if new_code != rack.code:
            dup = await db.execute(select(StorageRack).where(StorageRack.code == new_code))
            if dup.scalar_one_or_none():
                raise HTTPException(status_code=409, detail=f"Kode rak '{new_code}' sudah digunakan.")
            rack.code = new_code

    if "name" in payload and payload["name"] is not None:
        new_name = payload["name"].strip()
        if not new_name:
            raise HTTPException(status_code=400, detail="Nama rak tidak boleh kosong.")
        rack.name = new_name

    if "rack_type" in payload and payload["rack_type"] is not None:
        new_type = payload["rack_type"].strip().lower()
        if new_type not in VALID_RACK_TYPES:
            raise HTTPException(status_code=400, detail="Tipe rak harus 'material' atau 'display'.")
        if new_type != rack.rack_type and any(it.is_active for it in (rack.items or [])):
            raise HTTPException(
                status_code=400,
                detail="Kosongkan daftar isi rak terlebih dahulu sebelum mengubah tipe rak.",
            )
        rack.rack_type = new_type

    if "zone" in payload and payload["zone"] is not None:
        new_zone = payload["zone"].strip().lower()
        if new_zone not in VALID_RACK_ZONES:
            raise HTTPException(status_code=400, detail=f"Zona rak tidak valid: {new_zone}.")
        rack.zone = new_zone

    if "description" in payload:
        rack.description = (payload["description"] or "").strip() or None

    if "fixed_asset_id" in payload:
        raw_asset_id = payload["fixed_asset_id"]
        if raw_asset_id is None:
            rack.fixed_asset_id = None
        else:
            asset = await db.get(FixedAsset, int(raw_asset_id))
            if not asset:
                raise HTTPException(status_code=404, detail=f"Aset fisik #{raw_asset_id} tidak ditemukan.")
            rack.fixed_asset_id = asset.id

    if "is_active" in payload and payload["is_active"] is not None:
        rack.is_active = bool(payload["is_active"])

    await db.flush()
    return rack


async def set_rack_items(
    db: AsyncSession,
    rack_id: int,
    items_payload: list[dict[str, Any]],
    *,
    force_remove_nonzero: bool = False,
) -> StorageRack:
    rack = await _load_rack_with_items(db, rack_id=rack_id)
    if not rack:
        raise HTTPException(status_code=404, detail="Rak tidak ditemukan.")

    existing_by_key: dict[tuple[str, int], StorageRackItem] = {}
    for it in rack.items or []:
        if it.master_item_id is not None:
            existing_by_key[("master_item", int(it.master_item_id))] = it
        elif it.storefront_sku_id is not None:
            existing_by_key[("storefront_sku", int(it.storefront_sku_id))] = it

    requested_keys: set[tuple[str, int]] = set()
    for idx, entry in enumerate(items_payload):
        if rack.rack_type == "material":
            ref_id = entry.get("master_item_id")
            if not ref_id:
                raise HTTPException(status_code=400, detail="Rak bahan/kemasan wajib memilih master_item_id.")
            mi = await db.get(MasterItem, int(ref_id))
            if not mi:
                raise HTTPException(status_code=404, detail=f"MasterItem #{ref_id} tidak ditemukan.")
            key = ("master_item", int(ref_id))
            default_mode = "bom_log"
        else:
            ref_id = entry.get("storefront_sku_id")
            if not ref_id:
                raise HTTPException(status_code=400, detail="Rak display wajib memilih storefront_sku_id.")
            sku = await db.get(StorefrontSku, int(ref_id))
            if not sku:
                raise HTTPException(status_code=404, detail=f"Produk display #{ref_id} tidak ditemukan.")
            key = ("storefront_sku", int(ref_id))
            default_mode = "display_stock"

        if key in requested_keys:
            continue
        requested_keys.add(key)

        tracking_mode = (entry.get("tracking_mode") or default_mode).strip().lower()
        if tracking_mode not in VALID_TRACKING_MODES:
            tracking_mode = default_mode
        if rack.rack_type == "display":
            tracking_mode = "display_stock"

        min_qty = _to_dec(entry["min_qty"]).quantize(Decimal("0.0001")) if entry.get("min_qty") is not None else None
        max_qty = _to_dec(entry["max_qty"]).quantize(Decimal("0.0001")) if entry.get("max_qty") is not None else None
        layer_label = (entry.get("layer_label") or "").strip()[:80] or None
        sort_order = int(entry.get("sort_order") if entry.get("sort_order") is not None else idx)

        existing = existing_by_key.get(key)
        if existing:
            existing.is_active = True
            existing.min_qty = min_qty
            existing.max_qty = max_qty
            existing.tracking_mode = tracking_mode
            existing.layer_label = layer_label
            existing.sort_order = sort_order
        else:
            db.add(
                StorageRackItem(
                    rack_id=rack.id,
                    item_kind=key[0],
                    master_item_id=key[1] if key[0] == "master_item" else None,
                    storefront_sku_id=key[1] if key[0] == "storefront_sku" else None,
                    current_qty_base=Decimal("0"),
                    min_qty=min_qty,
                    max_qty=max_qty,
                    tracking_mode=tracking_mode,
                    layer_label=layer_label,
                    sort_order=sort_order,
                    is_active=True,
                )
            )

    for key, existing in existing_by_key.items():
        if key not in requested_keys and existing.is_active:
            cur_q = _to_dec(existing.current_qty_base)
            if cur_q != 0 and not force_remove_nonzero:
                item_label = (
                    existing.master_item.item_name
                    if existing.master_item
                    else (existing.storefront_sku.name if existing.storefront_sku else f"#{existing.id}")
                )
                raise HTTPException(
                    status_code=400,
                    detail=f"Item '{item_label}' masih memiliki saldo {float(cur_q):g} di rak ini. Nolkan/pindahkan stok dulu atau aktifkan hapus paksa.",
                )
            if cur_q == 0:
                await db.delete(existing)
            else:
                existing.is_active = False

    await db.flush()
    refreshed = await _load_rack_with_items(db, rack_id=rack.id)
    assert refreshed is not None
    return refreshed


async def get_unassigned_materials(db: AsyncSession, *, search: str | None = None) -> list[dict[str, Any]]:
    """Daftar bahan & kemasan yang saldo globalnya lebih besar dari total saldo yang sudah ditempatkan di rak."""
    stmt = (
        select(MasterItem)
        .options(selectinload(MasterItem.packagings))
        .where(MasterItem.is_stocked == True)  # noqa: E712
        .order_by(MasterItem.item_name.asc())
    )
    if search and search.strip():
        q = f"%{search.strip()}%"
        stmt = stmt.where(
            or_(
                MasterItem.item_name.ilike(q),
                MasterItem.category.ilike(q),
            )
        )
    masters = (await db.execute(stmt)).scalars().all()
    if not masters:
        return []

    master_ids = [m.id for m in masters]
    global_map = await _get_global_stock_totals_by_master(db, master_ids)
    allocated_map = await _get_rack_allocated_totals_by_master(db)

    unassigned: list[dict[str, Any]] = []
    for m in masters:
        global_qty = global_map.get(m.id, Decimal("0"))
        rack_qty = allocated_map.get(m.id, Decimal("0"))
        diff = (global_qty - rack_qty).quantize(Decimal("0.0001"))
        if diff > 0:
            unassigned.append(
                {
                    "master_item_id": m.id,
                    "item_name": m.item_name,
                    "category": m.category,
                    "base_unit": get_canonical_base_unit(m),
                    "global_qty_base": float(global_qty),
                    "allocated_rack_qty_base": float(rack_qty),
                    "unassigned_qty_base": float(diff),
                }
            )
    return unassigned


async def get_rack_detail(
    db: AsyncSession,
    *,
    rack_id: int | None = None,
    qr_token: str | None = None,
    include_financial: bool = False,
    movement_limit: int = 40,
) -> dict[str, Any]:
    rack = await _load_rack_with_items(db, rack_id=rack_id, qr_token=qr_token)
    if not rack:
        raise HTTPException(status_code=404, detail="Rak tidak ditemukan atau QR tidak terdaftar.")

    active_items = [it for it in (rack.items or []) if it.is_active]
    master_ids = [int(it.master_item_id) for it in active_items if it.master_item_id is not None]
    global_map = await _get_global_stock_totals_by_master(db, master_ids)
    allocated_map = await _get_rack_allocated_totals_by_master(db) if master_ids else {}

    serialized_items: list[dict[str, Any]] = []
    for it in active_items:
        cur_qty = _to_dec(it.current_qty_base).quantize(Decimal("0.0001"))
        if it.item_kind == "master_item" or it.master_item_id is not None:
            mi = it.master_item
            if not mi:
                continue
            base_unit = get_canonical_base_unit(mi)
            g_qty = global_map.get(mi.id, Decimal("0"))
            alloc_qty = allocated_map.get(mi.id, Decimal("0"))
            unassigned_qty = max(Decimal("0"), (g_qty - alloc_qty).quantize(Decimal("0.0001")))
            row: dict[str, Any] = {
                "id": it.id,
                "item_kind": "master_item",
                "master_item_id": mi.id,
                "storefront_sku_id": None,
                "item_name": mi.item_name,
                "category": mi.category,
                "base_unit": base_unit,
                "current_qty_base": float(cur_qty),
                "global_qty_base": float(g_qty),
                "unassigned_qty_base": float(unassigned_qty),
                "min_qty": float(it.min_qty) if it.min_qty is not None else None,
                "max_qty": float(it.max_qty) if it.max_qty is not None else None,
                "is_low_stock": bool(it.min_qty is not None and cur_qty <= _to_dec(it.min_qty)),
                "tracking_mode": it.tracking_mode,
                "layer_label": it.layer_label,
                "sort_order": it.sort_order,
                "unit_options": _build_master_unit_options(mi),
            }
            if include_financial:
                pos = await get_item_stock_position(db, mi.id)
                row["avg_cost_base"] = float(pos["avg_cost_base"])
                row["value_estimate"] = float((cur_qty * pos["avg_cost_base"]).quantize(Decimal("0.01")))
            serialized_items.append(row)
        elif it.storefront_sku_id is not None and it.storefront_sku:
            sku = it.storefront_sku
            row = {
                "id": it.id,
                "item_kind": "storefront_sku",
                "master_item_id": None,
                "storefront_sku_id": sku.id,
                "item_name": sku.name,
                "category": sku.category,
                "base_unit": sku.unit or "pcs",
                "current_qty_base": float(cur_qty),
                "global_qty_base": None,
                "unassigned_qty_base": None,
                "min_qty": float(it.min_qty) if it.min_qty is not None else None,
                "max_qty": float(it.max_qty) if it.max_qty is not None else None,
                "is_low_stock": bool(it.min_qty is not None and cur_qty <= _to_dec(it.min_qty)),
                "tracking_mode": "display_stock",
                "layer_label": it.layer_label,
                "sort_order": it.sort_order,
                "unit_options": [{"unit": sku.unit or "pcs", "label": sku.unit or "pcs", "packaging_id": None}],
            }
            if include_financial:
                row["default_price"] = float(sku.default_price or 0)
            serialized_items.append(row)

    mv_res = await db.execute(
        select(RackStockMovement)
        .options(
            selectinload(RackStockMovement.master_item),
            selectinload(RackStockMovement.storefront_sku),
            selectinload(RackStockMovement.pair_rack),
        )
        .where(RackStockMovement.rack_id == rack.id)
        .order_by(RackStockMovement.created_at.desc(), RackStockMovement.id.desc())
        .limit(movement_limit)
    )
    movements = [
        {
            "id": m.id,
            "rack_id": m.rack_id,
            "rack_item_id": m.rack_item_id,
            "item_kind": m.item_kind,
            "master_item_id": m.master_item_id,
            "storefront_sku_id": m.storefront_sku_id,
            "item_name": (
                m.master_item.item_name
                if m.master_item
                else (m.storefront_sku.name if m.storefront_sku else "-")
            ),
            "action": m.action,
            "qty_input": float(m.qty_input),
            "unit_input": m.unit_input,
            "qty_base_delta": float(m.qty_base_delta),
            "balance_after_base": float(m.balance_after_base),
            "pair_rack_id": m.pair_rack_id,
            "pair_rack_code": m.pair_rack.code if m.pair_rack else None,
            "pair_rack_name": m.pair_rack.name if m.pair_rack else None,
            "actor_name": m.actor_name or m.actor,
            "auth_source": m.auth_source,
            "notes": m.notes,
            "created_at": m.created_at.isoformat() if m.created_at else None,
        }
        for m in mv_res.scalars().all()
    ]

    other_racks_res = await db.execute(
        select(StorageRack)
        .where(
            StorageRack.is_active == True,  # noqa: E712
            StorageRack.rack_type == rack.rack_type,
            StorageRack.id != rack.id,
        )
        .order_by(StorageRack.zone.asc(), StorageRack.code.asc())
    )
    other_racks = [
        {
            "id": r.id,
            "code": r.code,
            "name": r.name,
            "zone": r.zone,
            "rack_type": r.rack_type,
        }
        for r in other_racks_res.scalars().all()
    ]

    return {
        "rack": _serialize_rack_summary(rack),
        "items": serialized_items,
        "movements": movements,
        "other_racks": other_racks,
    }


async def _sync_display_rack_opname_to_storefront(
    db: AsyncSession,
    *,
    storefront_sku_id: int,
    actor: str,
) -> tuple[int | None, str | None]:
    """
    Sinkronkan total saldo fisik SKU di seluruh rak display aktif ke sesi StorefrontOpnameSession hari ini
    bila sesi hari ini belum disubmit/dikunci.
    """
    from app.services.storefront_opname_service import get_daily_opname

    today = date.today()
    daily = await get_daily_opname(db, today)
    session_info = daily.get("session") or {}
    session_status = session_info.get("status") or "draft"
    if session_status != "draft":
        return int(session_info["id"]), "Opname etalase hari ini sudah disubmit/dikunci; saldo rak display tetap diperbarui."

    sess = (
        await db.execute(
            select(StorefrontOpnameSession).where(StorefrontOpnameSession.opname_date == today)
        )
    ).scalar_one_or_none()
    if not sess:
        sess = StorefrontOpnameSession(
            opname_date=today,
            status="draft",
            actor=actor,
        )
        db.add(sess)
        await db.flush()
    else:
        sess.actor = actor

    sum_res = await db.execute(
        select(func.coalesce(func.sum(StorageRackItem.current_qty_base), 0))
        .join(StorageRack, StorageRack.id == StorageRackItem.rack_id)
        .where(
            StorageRack.is_active == True,  # noqa: E712
            StorageRack.rack_type == "display",
            StorageRackItem.is_active == True,  # noqa: E712
            StorageRackItem.storefront_sku_id == storefront_sku_id,
        )
    )
    total_display = _to_dec(sum_res.scalar_one_or_none()).quantize(Decimal("0.01"))

    line = (
        await db.execute(
            select(StorefrontOpnameLine).where(
                StorefrontOpnameLine.session_id == sess.id,
                StorefrontOpnameLine.sku_id == storefront_sku_id,
            )
        )
    ).scalar_one_or_none()

    if line:
        line.closing_physical_qty = total_display
        line.is_counted = True
        expected = (
            _to_dec(line.opening_qty) + _to_dec(line.in_qty) - _to_dec(line.return_qty)
        ).quantize(Decimal("0.01"))
        line.expected_qty = expected
        line.variance_qty = (total_display - expected).quantize(Decimal("0.01"))
    else:
        sku = await db.get(StorefrontSku, storefront_sku_id)
        preview = next(
            (ln for ln in (daily.get("lines") or []) if int(ln.get("sku_id", 0)) == storefront_sku_id),
            {},
        )
        opening_q = _to_dec(preview.get("opening_qty", 0)).quantize(Decimal("0.01"))
        in_q = _to_dec(preview.get("in_qty", 0)).quantize(Decimal("0.01"))
        expected = (opening_q + in_q).quantize(Decimal("0.01"))
        db.add(
            StorefrontOpnameLine(
                session_id=sess.id,
                opname_date=today,
                sku_id=storefront_sku_id,
                sku_name_snapshot=sku.name if sku else str(preview.get("sku_name") or f"SKU #{storefront_sku_id}"),
                category_snapshot=sku.category if sku else str(preview.get("category") or "Cake Ready"),
                unit_snapshot=sku.unit if sku else str(preview.get("unit") or "pcs"),
                opening_qty=opening_q,
                in_qty=in_q,
                expected_qty=expected,
                closing_physical_qty=total_display,
                variance_qty=(total_display - expected).quantize(Decimal("0.01")),
                is_counted=True,
            )
        )
    await db.flush()
    return int(sess.id), None


async def execute_rack_transaction(
    db: AsyncSession,
    *,
    rack_id: int,
    rack_item_id: int,
    action: str,
    qty: float,
    unit: str | None = None,
    packaging_id: int | None = None,
    target_rack_id: int | None = None,
    sync_to_global: bool = False,
    notes: str | None = None,
    actor_info: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """
    Eksekusi 1 transaksi stock card rak (`ambil`, `kembalikan`, `restock`, `waste`, `opname`, `pindah`)
    dengan row-level lock dan proteksi anti-double-cut BOM.
    """
    norm_action = (action or "").strip().lower()
    if norm_action not in VALID_RACK_ACTIONS:
        raise HTTPException(status_code=400, detail=f"Aksi '{action}' tidak valid.")

    q_dec = _to_dec(qty)
    if norm_action == "opname":
        if q_dec < 0:
            raise HTTPException(status_code=400, detail="Qty opname tidak boleh negatif.")
    elif q_dec <= 0:
        raise HTTPException(status_code=400, detail="Qty transaksi harus lebih dari 0.")

    rack = await db.get(StorageRack, rack_id)
    if not rack or not rack.is_active:
        raise HTTPException(status_code=404, detail="Rak tidak ditemukan atau nonaktif.")

    item_res = await db.execute(
        select(StorageRackItem)
        .options(
            selectinload(StorageRackItem.master_item).selectinload(MasterItem.packagings),
            selectinload(StorageRackItem.storefront_sku),
        )
        .where(
            StorageRackItem.id == rack_item_id,
            StorageRackItem.rack_id == rack_id,
            StorageRackItem.is_active == True,  # noqa: E712
        )
        .with_for_update()
    )
    rack_item = item_res.scalar_one_or_none()
    if not rack_item:
        raise HTTPException(status_code=404, detail="Item tidak terdaftar di rak ini.")

    clean_notes = (notes or "").strip() or None
    if norm_action == "waste" and not clean_notes:
        raise HTTPException(status_code=400, detail="Alasan waste wajib diisi di catatan.")

    # Konversi qty ke satuan dasar item
    if rack_item.master_item_id is not None and rack_item.master_item:
        mi = rack_item.master_item
        if q_dec == 0:
            qty_base = Decimal("0")
            base_unit = get_canonical_base_unit(mi)
        else:
            qty_base, base_unit, warn = convert_qty_to_master_base(
                mi, q_dec, unit, packaging_id=packaging_id
            )
            if qty_base is None:
                raise HTTPException(status_code=400, detail=warn or "Gagal konversi satuan.")
        input_unit = (unit or "").strip() or base_unit
        item_label = mi.item_name
    elif rack_item.storefront_sku_id is not None and rack_item.storefront_sku:
        sku = rack_item.storefront_sku
        base_unit = sku.unit or "pcs"
        qty_base = q_dec.quantize(Decimal("0.0001"))
        input_unit = (unit or "").strip() or base_unit
        item_label = sku.name
    else:
        raise HTTPException(status_code=400, detail="Referensi item rak tidak valid.")

    actor_data = actor_info or {}
    actor_str = str(actor_data.get("actor") or "system")
    actor_name = actor_data.get("actor_name") or actor_str
    staff_account_id = actor_data.get("staff_id")
    auth_source = str(actor_data.get("auth_source") or "dashboard")

    cur_bal = _to_dec(rack_item.current_qty_base).quantize(Decimal("0.0001"))
    today = date.today()
    linked_inv_id: int | None = None
    linked_sf_opname_id: int | None = None
    warning_msg: str | None = None

    if norm_action == "pindah":
        if not target_rack_id or target_rack_id == rack_id:
            raise HTTPException(status_code=400, detail="Pilih rak tujuan yang berbeda dari rak asal.")
        target_rack = await db.get(StorageRack, int(target_rack_id))
        if not target_rack or not target_rack.is_active:
            raise HTTPException(status_code=404, detail="Rak tujuan tidak ditemukan atau nonaktif.")
        if target_rack.rack_type != rack.rack_type:
            raise HTTPException(
                status_code=400,
                detail="Tidak dapat memindahkan item antara rak bahan dan rak display.",
            )
        if cur_bal < qty_base:
            raise HTTPException(
                status_code=400,
                detail=f"Stok '{item_label}' di {rack.code} hanya {float(cur_bal):g} {base_unit} (tidak cukup untuk dipindah {float(qty_base):g} {base_unit}).",
            )

        # Cari atau buat slot item pada rak tujuan, lalu lock konsisten berdasarkan id
        target_item_res = await db.execute(
            select(StorageRackItem)
            .where(
                StorageRackItem.rack_id == target_rack.id,
                StorageRackItem.master_item_id == rack_item.master_item_id
                if rack_item.master_item_id is not None
                else StorageRackItem.storefront_sku_id == rack_item.storefront_sku_id,
            )
            .with_for_update()
        )
        target_item = target_item_res.scalar_one_or_none()
        if not target_item:
            target_item = StorageRackItem(
                rack_id=target_rack.id,
                item_kind=rack_item.item_kind,
                master_item_id=rack_item.master_item_id,
                storefront_sku_id=rack_item.storefront_sku_id,
                current_qty_base=Decimal("0"),
                tracking_mode=rack_item.tracking_mode,
                sort_order=999,
                is_active=True,
            )
            db.add(target_item)
            await db.flush()
        elif not target_item.is_active:
            target_item.is_active = True

        new_src_bal = (cur_bal - qty_base).quantize(Decimal("0.0001"))
        new_dst_bal = (_to_dec(target_item.current_qty_base) + qty_base).quantize(Decimal("0.0001"))
        rack_item.current_qty_base = new_src_bal
        target_item.current_qty_base = new_dst_bal

        mv_out = RackStockMovement(
            rack_id=rack.id,
            rack_item_id=rack_item.id,
            item_kind=rack_item.item_kind,
            master_item_id=rack_item.master_item_id,
            storefront_sku_id=rack_item.storefront_sku_id,
            action="pindah_out",
            qty_input=q_dec.quantize(Decimal("0.0001")),
            unit_input=input_unit,
            qty_base_delta=-qty_base,
            balance_after_base=new_src_bal,
            pair_rack_id=target_rack.id,
            staff_account_id=staff_account_id,
            actor=actor_str,
            actor_name=actor_name,
            auth_source=auth_source,
            notes=clean_notes or f"Pindah ke {target_rack.code} ({target_rack.name})",
        )
        mv_in = RackStockMovement(
            rack_id=target_rack.id,
            rack_item_id=target_item.id,
            item_kind=target_item.item_kind,
            master_item_id=target_item.master_item_id,
            storefront_sku_id=target_item.storefront_sku_id,
            action="pindah_in",
            qty_input=q_dec.quantize(Decimal("0.0001")),
            unit_input=input_unit,
            qty_base_delta=qty_base,
            balance_after_base=new_dst_bal,
            pair_rack_id=rack.id,
            staff_account_id=staff_account_id,
            actor=actor_str,
            actor_name=actor_name,
            auth_source=auth_source,
            notes=clean_notes or f"Terima dari {rack.code} ({rack.name})",
        )
        db.add(mv_out)
        db.add(mv_in)
        await db.flush()
        mv_out.pair_movement_id = mv_in.id
        mv_in.pair_movement_id = mv_out.id
        await db.flush()
        return {
            "movement_id": mv_out.id,
            "action": "pindah",
            "balance_after_base": float(new_src_bal),
            "target_balance_after_base": float(new_dst_bal),
            "warning": None,
        }

    # Hitung perubahan saldo rak untuk 5 aksi lain
    if norm_action == "ambil":
        if cur_bal < qty_base:
            raise HTTPException(
                status_code=400,
                detail=f"Stok '{item_label}' di {rack.code} hanya {float(cur_bal):g} {base_unit}. Lakukan Restock atau Opname terlebih dahulu.",
            )
        delta_base = -qty_base
        new_bal = (cur_bal - qty_base).quantize(Decimal("0.0001"))

        if rack_item.master_item_id is not None and rack_item.tracking_mode == "sync_global":
            await ensure_period_open(db, today)
            pos = await get_item_stock_position(db, rack_item.master_item_id)
            avg_cost = pos["avg_cost_base"]
            slices = await consume_lots_fefo(
                db, master_item_id=rack_item.master_item_id, qty_to_consume=qty_base
            )
            for lot_id, slice_qty in slices:
                if slice_qty <= 0:
                    continue
                inv_mv = InventoryMovement(
                    master_item_id=rack_item.master_item_id,
                    movement_date=today,
                    movement_type="production_consumption",
                    qty_base=-slice_qty,
                    base_unit=base_unit,
                    unit_cost_base=avg_cost,
                    value_delta=-((slice_qty * avg_cost).quantize(Decimal("0.01"))),
                    lot_id=lot_id,
                    ref_type="rack_movement",
                    ref_id=rack.id,
                    notes=clean_notes or f"Ambil Rak {rack.code}",
                    actor=actor_str,
                )
                db.add(inv_mv)
                await db.flush()
                if linked_inv_id is None:
                    linked_inv_id = inv_mv.id

    elif norm_action == "kembalikan":
        delta_base = qty_base
        new_bal = (cur_bal + qty_base).quantize(Decimal("0.0001"))
        if rack_item.master_item_id is not None and rack_item.tracking_mode == "sync_global":
            await ensure_period_open(db, today)
            pos = await get_item_stock_position(db, rack_item.master_item_id)
            avg_cost = pos["avg_cost_base"]
            inv_mv = InventoryMovement(
                master_item_id=rack_item.master_item_id,
                movement_date=today,
                movement_type="rack_return",
                qty_base=qty_base,
                base_unit=base_unit,
                unit_cost_base=avg_cost,
                value_delta=(qty_base * avg_cost).quantize(Decimal("0.01")),
                ref_type="rack_movement",
                ref_id=rack.id,
                notes=clean_notes or f"Kembalikan ke Rak {rack.code}",
                actor=actor_str,
            )
            db.add(inv_mv)
            await db.flush()
            linked_inv_id = inv_mv.id

    elif norm_action == "restock":
        delta_base = qty_base
        new_bal = (cur_bal + qty_base).quantize(Decimal("0.0001"))
        # Tidak membuat InventoryMovement receipt ganda karena barang sudah tercatat saat terima PO / belanja.

    elif norm_action == "waste":
        if cur_bal < qty_base:
            raise HTTPException(
                status_code=400,
                detail=f"Stok '{item_label}' di {rack.code} hanya {float(cur_bal):g} {base_unit}.",
            )
        delta_base = -qty_base
        new_bal = (cur_bal - qty_base).quantize(Decimal("0.0001"))
        if rack_item.master_item_id is not None:
            await ensure_period_open(db, today)
            pos = await get_item_stock_position(db, rack_item.master_item_id)
            avg_cost = pos["avg_cost_base"]
            slices = await consume_lots_fefo(
                db, master_item_id=rack_item.master_item_id, qty_to_consume=qty_base
            )
            for lot_id, slice_qty in slices:
                if slice_qty <= 0:
                    continue
                inv_mv = InventoryMovement(
                    master_item_id=rack_item.master_item_id,
                    movement_date=today,
                    movement_type="waste",
                    qty_base=-slice_qty,
                    base_unit=base_unit,
                    unit_cost_base=avg_cost,
                    value_delta=-((slice_qty * avg_cost).quantize(Decimal("0.01"))),
                    lot_id=lot_id,
                    ref_type="rack_movement",
                    ref_id=rack.id,
                    notes=f"Waste Rak {rack.code}: {clean_notes}",
                    actor=actor_str,
                )
                db.add(inv_mv)
                await db.flush()
                if linked_inv_id is None:
                    linked_inv_id = inv_mv.id

    else:  # opname
        new_bal = qty_base
        delta_base = (new_bal - cur_bal).quantize(Decimal("0.0001"))
        rack_item.current_qty_base = new_bal
        await db.flush()

        if rack_item.storefront_sku_id is not None:
            linked_sf_opname_id, warning_msg = await _sync_display_rack_opname_to_storefront(
                db,
                storefront_sku_id=rack_item.storefront_sku_id,
                actor=actor_str,
            )
        elif rack_item.master_item_id is not None and sync_to_global and delta_base != 0:
            active_rack_count_res = await db.execute(
                select(func.count(StorageRackItem.id))
                .join(StorageRack, StorageRack.id == StorageRackItem.rack_id)
                .where(
                    StorageRack.is_active == True,  # noqa: E712
                    StorageRackItem.is_active == True,  # noqa: E712
                    StorageRackItem.master_item_id == rack_item.master_item_id,
                )
            )
            rack_cnt = int(active_rack_count_res.scalar() or 0)
            if rack_cnt > 1:
                raise HTTPException(
                    status_code=400,
                    detail="Item ini berada di lebih dari 1 rak (mis. Gudang & Dapur). Sinkronisasi opname global dari 1 rak ditolak untuk mencegah selisih zona lain terhapus.",
                )
            await ensure_period_open(db, today)
            pos = await get_item_stock_position(db, rack_item.master_item_id)
            avg_cost = pos["avg_cost_base"]
            global_delta = (new_bal - pos["qty_base"]).quantize(Decimal("0.0001"))
            if global_delta != 0:
                if global_delta < 0:
                    await consume_lots_fefo(
                        db, master_item_id=rack_item.master_item_id, qty_to_consume=abs(global_delta)
                    )
                inv_mv = InventoryMovement(
                    master_item_id=rack_item.master_item_id,
                    movement_date=today,
                    movement_type="opname_adjustment",
                    qty_base=global_delta,
                    base_unit=base_unit,
                    unit_cost_base=avg_cost,
                    value_delta=(global_delta * avg_cost).quantize(Decimal("0.01")),
                    ref_type="rack_movement",
                    ref_id=rack.id,
                    notes=clean_notes or f"Opname Rak {rack.code}",
                    actor=actor_str,
                )
                db.add(inv_mv)
                await db.flush()
                linked_inv_id = inv_mv.id

    if norm_action != "opname":
        rack_item.current_qty_base = new_bal

    mv = RackStockMovement(
        rack_id=rack.id,
        rack_item_id=rack_item.id,
        item_kind=rack_item.item_kind,
        master_item_id=rack_item.master_item_id,
        storefront_sku_id=rack_item.storefront_sku_id,
        action=norm_action,
        qty_input=q_dec.quantize(Decimal("0.0001")),
        unit_input=input_unit,
        qty_base_delta=delta_base,
        balance_after_base=new_bal,
        linked_inventory_movement_id=linked_inv_id,
        linked_storefront_opname_id=linked_sf_opname_id,
        staff_account_id=staff_account_id,
        actor=actor_str,
        actor_name=actor_name,
        auth_source=auth_source,
        notes=clean_notes,
    )
    db.add(mv)
    await db.flush()
    return {
        "movement_id": mv.id,
        "action": norm_action,
        "qty_base_delta": float(delta_base),
        "balance_after_base": float(new_bal),
        "linked_inventory_movement_id": linked_inv_id,
        "linked_storefront_opname_id": linked_sf_opname_id,
        "warning": warning_msg,
    }
