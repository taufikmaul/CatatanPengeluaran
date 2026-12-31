"""
app/api/master_items.py — REST API untuk Katalog Nama Item Baku (Master Item)
& Saran Autocomplete Form Pengeluaran.
"""
import logging
from decimal import Decimal
from fastapi import APIRouter, Depends, File, Form, HTTPException, Response, UploadFile, status
from sqlalchemy import select, func, or_, update
from sqlalchemy.ext.asyncio import AsyncSession

logger = logging.getLogger(__name__)
from app.database.connection import get_db
from app.api.deps import require_auth, require_admin_role, require_roles, validate_upload_file
from app.models.master_item import MasterItem
from app.models.expense import Expense
from app.api.schemas import (
    MasterItemCreate,
    MasterItemUpdate,
    MasterItemBulkRequest,
    MasterItemResponse,
    MasterItemAuditResponse,
    MasterItemMergeRequest,
    MasterItemMergeResponse,
)
from app.services.master_item_service import (
    list_master_items,
    create_master_item,
    bulk_Import_master_items,
    bulk_upsert_master_items,
    generate_master_item_csv_template,
    import_master_items_from_csv,
    sync_existing_expenses_to_master,
    import_master_items_from_history,
    get_master_items_latest_stats,
    get_item_and_supplier_suggestions,
    audit_duplicate_master_items,
    merge_master_items,
    normalize_recipe_unit,
    auto_fill_master_item_recipe_units,
    sync_master_item_packagings,
    serialize_master_item_packagings,
)

router = APIRouter(
    prefix="/master-items",
    tags=["master-items"],
    dependencies=[Depends(require_auth)],
)


def _compute_recipe_unit_price(
    last_unit_price: float,
    konversi_resep: float | None,
    last_base_unit_price: float | None = None,
) -> float | None:
    if last_base_unit_price is not None and float(last_base_unit_price) > 0:
        return round(float(last_base_unit_price), 4)
    if last_unit_price > 0 and konversi_resep is not None and float(konversi_resep) > 0:
        return round(float(last_unit_price) / float(konversi_resep), 4)
    return None


def _to_master_item_response(m: MasterItem, h: dict | None = None) -> MasterItemResponse:
    stats = h or {}
    last_price = float(stats.get("last_unit_price") or 0.0)
    last_base_price = stats.get("last_base_unit_price")
    raw_est = getattr(m, "estimated_price", None)
    est_price = float(raw_est) if raw_est is not None and float(raw_est) > 0 else None
    pkg_prices = stats.get("packaging_last_prices") or {}

    if last_price > 0:
        price_source = "expense"
        recipe_price = _compute_recipe_unit_price(last_price, m.konversi_resep, last_base_price)
        last_price_date = stats.get("latest_price_date") or stats.get("last_date")
    elif est_price is not None:
        price_source = "estimated"
        recipe_price = _compute_recipe_unit_price(est_price, m.konversi_resep, None)
        last_price_date = None
    else:
        price_source = "none"
        recipe_price = None
        last_price_date = None

    return MasterItemResponse(
        id=m.id,
        item_name=m.item_name,
        category=m.category,
        default_supplier=m.default_supplier or "-",
        aliases=m.aliases or "",
        satuan_beli=m.satuan_beli or "Pcs",
        tipe_satuan=m.tipe_satuan or "keduanya",
        isi_paket=m.isi_paket or "",
        satuan_ecer=m.satuan_ecer or "Pcs",
        satuan_resep=m.satuan_resep,
        konversi_resep=m.konversi_resep,
        is_stocked=bool(getattr(m, "is_stocked", True)),
        min_stock=float(m.min_stock) if getattr(m, "min_stock", None) is not None else None,
        estimated_price=est_price,
        price_source=price_source,
        recipe_unit_price=recipe_price,
        last_unit_price=last_price,
        last_price_date=last_price_date,
        last_supplier=stats.get("last_supplier") or m.default_supplier or "-",
        tx_count=int(stats.get("tx_count") or 0),
        packagings=serialize_master_item_packagings(m, pkg_prices),
        created_at=m.created_at,
    )


@router.get("", dependencies=[Depends(require_roles("admin", "manager", "accountant", "purchasing", "warehouse", "admin_input", "staff"))])
async def get_master_items(db: AsyncSession = Depends(get_db)):
    """Ambil semua daftar Master Item beserta statistik histori harga terbaru & jumlah transaksi."""
    items = await list_master_items(db)
    latest_stats = await get_master_items_latest_stats(db, items)
    data = [_to_master_item_response(m, latest_stats.get(m.id, {})) for m in items]

    return {
        "ok": True,
        "data": data,
        "total": len(data),
    }


@router.get("/suggestions")
async def get_suggestions(db: AsyncSession = Depends(get_db)):
    """Ambil saran autocomplete nama barang, harga terakhir, dan daftar supplier."""
    suggestions = await get_item_and_supplier_suggestions(db)
    return {
        "ok": True,
        **suggestions,
    }


@router.post(
    "",
    response_model=MasterItemResponse,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_roles("admin", "purchasing"))],
)
async def add_master_item(
    payload: MasterItemCreate,
    db: AsyncSession = Depends(get_db),
):
    if not payload.item_name or not payload.item_name.strip():
        raise HTTPException(status_code=400, detail="Nama item baku wajib diisi")

    from app.services.master_data_service import get_valid_units, normalize_unit_to_master

    norm_beli = await normalize_unit_to_master(db, payload.satuan_beli)
    if not norm_beli:
        valid_units = await get_valid_units(db)
        raise HTTPException(
            status_code=400,
            detail=f"Satuan beli '{payload.satuan_beli}' tidak sesuai data master yang terdaftar. Pilihan valid: {', '.join(valid_units)}",
        )

    norm_ecer = await normalize_unit_to_master(db, payload.satuan_ecer)
    if not norm_ecer:
        valid_units = await get_valid_units(db)
        raise HTTPException(
            status_code=400,
            detail=f"Satuan ecer '{payload.satuan_ecer}' tidak sesuai data master yang terdaftar. Pilihan valid: {', '.join(valid_units)}",
        )

    item = await create_master_item(
        db,
        item_name=payload.item_name,
        category=payload.category,
        default_supplier=payload.default_supplier,
        aliases=payload.aliases,
        satuan_beli=norm_beli,
        tipe_satuan=payload.tipe_satuan,
        isi_paket=payload.isi_paket,
        satuan_ecer=norm_ecer,
        satuan_resep=normalize_recipe_unit(payload.satuan_resep),
        konversi_resep=payload.konversi_resep,
        packagings=[p.model_dump() for p in payload.packagings] if payload.packagings is not None else None,
        is_stocked=payload.is_stocked,
        min_stock=payload.min_stock,
        estimated_price=payload.estimated_price,
    )
    await db.commit()
    await db.refresh(item, ["packagings"])
    latest_stats = await get_master_items_latest_stats(db, [item])
    return _to_master_item_response(item, latest_stats.get(item.id, {}))


@router.post("/auto-fill-recipe-units", dependencies=[Depends(require_roles("admin", "purchasing"))])
async def auto_fill_recipe_units_endpoint(
    overwrite: bool = False,
    db: AsyncSession = Depends(get_db),
):
    """Isi otomatis turunan satuan resep terkecil & konversi untuk item yang belum diatur."""
    result = await auto_fill_master_item_recipe_units(db, overwrite=overwrite)
    await db.commit()
    return result


@router.get("/template-csv")
async def download_master_item_csv_template():
    """Unduh template CSV siap isi untuk import Katalog Master Item."""
    csv_text = generate_master_item_csv_template()
    return Response(
        content=csv_text.encode("utf-8"),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="template_import_master_item.csv"'},
    )


@router.post("/import-csv", dependencies=[Depends(require_admin_role)])
async def import_master_items_csv_endpoint(
    file: UploadFile = File(...),
    default_category: str = Form("Bahan Kue"),
    update_existing: bool = Form(True),
    db: AsyncSession = Depends(get_db),
):
    """Import banyak Master Item dari file CSV."""
    content = await file.read()
    validate_upload_file(content, file.filename, allowed_extensions=(".csv",))
    try:
        result = await import_master_items_from_csv(
            db,
            content,
            default_category=default_category,
            update_existing=update_existing,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    await db.commit()
    return result


@router.post("/bulk", dependencies=[Depends(require_admin_role)])
async def bulk_add_master_items(
    payload: MasterItemBulkRequest,
    db: AsyncSession = Depends(get_db),
):
    """Tambah banyak item baku sekaligus (baik via daftar terstruktur form masal maupun teks per baris)."""
    if payload.items:
        result = await bulk_upsert_master_items(
            db,
            [it.model_dump() for it in payload.items],
            default_category=payload.default_category,
            update_existing=payload.update_existing,
        )
    elif payload.raw_text and payload.raw_text.strip():
        result = await bulk_Import_master_items(
            db,
            raw_text=payload.raw_text,
            default_category=payload.default_category,
        )
    else:
        raise HTTPException(status_code=400, detail="Daftar item tidak boleh kosong")

    await db.commit()
    return {
        "ok": True,
        **result,
    }


@router.post("/sync-existing", dependencies=[Depends(require_admin_role)])
async def sync_existing_expenses(db: AsyncSession = Depends(get_db)):
    """Cocokkan dan rapikan data pengeluaran yang sudah ada di DB ke Master Item baku."""
    try:
        result = await sync_existing_expenses_to_master(db)
        await db.commit()
        return {
            "ok": True,
            **result,
        }
    except Exception as e:
        await db.rollback()
        logger.exception("Gagal mencocokkan data pengeluaran lama ke master item: %s", e)
        raise HTTPException(
            status_code=500,
            detail=f"Gagal mencocokkan transaksi lama: {str(e)}",
        )


@router.post("/import-from-history", dependencies=[Depends(require_admin_role)])
async def seed_master_items_from_history(db: AsyncSession = Depends(get_db)):
    """Tarik otomatis nama item unik dari histori transaksi pengeluaran menjadi Master Item."""
    try:
        result = await import_master_items_from_history(db)
        await db.commit()
        return {
            "ok": True,
            **result,
        }
    except Exception as e:
        await db.rollback()
        logger.exception("Gagal menarik data master item dari riwayat transaksi: %s", e)
        raise HTTPException(
            status_code=500,
            detail=f"Gagal menarik data dari histori transaksi: {str(e)}",
        )


@router.get("/audit-duplicates", response_model=MasterItemAuditResponse, dependencies=[Depends(require_admin_role)])
async def audit_duplicates(
    min_score: float = 0.70,
    limit: int = 150,
    supplier: str | None = None,
    supplier_id: int | None = None,
    strict_supplier: bool = False,
    db: AsyncSession = Depends(get_db),
):
    """
    Audit katalog nama item baku untuk mendeteksi potensi duplikat.
    Dapat difilter per toko / supplier tertentu untuk mengecek duplikasi barang belanjaan toko tersebut.
    """
    result = await audit_duplicate_master_items(
        db,
        min_score=min_score,
        limit=limit,
        supplier_id=supplier_id,
        supplier_name=supplier,
        strict_supplier=strict_supplier,
    )
    await db.commit()
    return result


@router.post("/merge", response_model=MasterItemMergeResponse, dependencies=[Depends(require_admin_role)])
async def merge_items(
    payload: MasterItemMergeRequest,
    db: AsyncSession = Depends(get_db),
):
    """
    Gabungkan satu atau lebih master item duplikat ke dalam satu target master item utama.
    Riwayat transaksi dialihkan, nama lama disimpan ke aliases dan catatan.
    """
    try:
        result = await merge_master_items(
            db=db,
            target_item_id=payload.target_item_id,
            source_item_ids=payload.source_item_ids,
            custom_name=payload.custom_name,
            custom_category=payload.custom_category,
            custom_supplier=payload.custom_supplier,
            custom_satuan_beli=payload.custom_satuan_beli,
            custom_tipe_satuan=payload.custom_tipe_satuan,
            custom_isi_paket=payload.custom_isi_paket,
            custom_satuan_ecer=payload.custom_satuan_ecer,
            merge_aliases=payload.merge_aliases,
            update_expenses=payload.update_expenses,
        )
        await db.commit()
        return result
    except ValueError as e:
        await db.rollback()
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        await db.rollback()
        raise HTTPException(status_code=500, detail=f"Gagal menggabungkan item: {str(e)}")


@router.put("/{item_id}", response_model=MasterItemResponse, dependencies=[Depends(require_roles("admin", "purchasing"))])
async def update_master_item(
    item_id: int,
    payload: MasterItemUpdate,
    db: AsyncSession = Depends(get_db),
):
    res = await db.execute(select(MasterItem).where(MasterItem.id == item_id))
    item = res.scalar_one_or_none()
    if not item:
        raise HTTPException(status_code=404, detail="Master item tidak ditemukan")

    old_name = item.item_name
    name_changed = False
    new_name = None
    if payload.item_name is not None and payload.item_name.strip():
        new_name = payload.item_name.strip()
        if new_name != old_name:
            name_changed = True
            item.item_name = new_name

    # Simpan nama lama ke aliases agar input dengan nama lama tetap cocok otomatis
    if name_changed:
        current_aliases = [a.strip() for a in (item.aliases or "").split(",") if a.strip()]
        if old_name.lower() not in [a.lower() for a in current_aliases]:
            current_aliases.append(old_name)
            item.aliases = ", ".join(current_aliases)

    category_changed = False
    if payload.category is not None and payload.category.strip():
        if payload.category.strip() != item.category:
            category_changed = True
        item.category = payload.category.strip()

    if payload.default_supplier is not None:
        item.default_supplier = payload.default_supplier.strip() or "-"
    if payload.aliases is not None:
        # Jika aliases diupdate eksplisit, pastikan old_name tetap ada jika nama berubah
        new_aliases = [a.strip() for a in (payload.aliases or "").split(",") if a.strip()]
        if name_changed and old_name.lower() not in [a.lower() for a in new_aliases]:
            new_aliases.append(old_name)
        item.aliases = ", ".join(new_aliases)
    from app.services.master_data_service import get_valid_units, normalize_unit_to_master

    if payload.satuan_beli is not None:
        norm_beli = await normalize_unit_to_master(db, payload.satuan_beli)
        if not norm_beli:
            valid_units = await get_valid_units(db)
            raise HTTPException(
                status_code=400,
                detail=f"Satuan beli '{payload.satuan_beli}' tidak sesuai data master yang terdaftar. Pilihan valid: {', '.join(valid_units)}",
            )
        item.satuan_beli = norm_beli
    if payload.tipe_satuan is not None:
        item.tipe_satuan = payload.tipe_satuan.strip() or "keduanya"
    if payload.isi_paket is not None:
        item.isi_paket = payload.isi_paket.strip()
    if payload.satuan_ecer is not None:
        norm_ecer = await normalize_unit_to_master(db, payload.satuan_ecer)
        if not norm_ecer:
            valid_units = await get_valid_units(db)
            raise HTTPException(
                status_code=400,
                detail=f"Satuan ecer '{payload.satuan_ecer}' tidak sesuai data master yang terdaftar. Pilihan valid: {', '.join(valid_units)}",
            )
        item.satuan_ecer = norm_ecer
    if "satuan_resep" in payload.model_fields_set:
        if payload.satuan_resep is None or not payload.satuan_resep.strip():
            item.satuan_resep = None
            item.konversi_resep = None
        else:
            item.satuan_resep = normalize_recipe_unit(payload.satuan_resep)
    if "konversi_resep" in payload.model_fields_set:
        if payload.konversi_resep is None:
            item.konversi_resep = None
        else:
            item.konversi_resep = round(float(payload.konversi_resep), 6)
    if "is_stocked" in payload.model_fields_set and payload.is_stocked is not None:
        item.is_stocked = bool(payload.is_stocked)
    if "min_stock" in payload.model_fields_set:
        if payload.min_stock is not None and float(payload.min_stock) > 0:
            item.min_stock = Decimal(str(round(float(payload.min_stock), 4)))
        else:
            item.min_stock = None
    if "estimated_price" in payload.model_fields_set:
        if payload.estimated_price is not None and float(payload.estimated_price) > 0:
            item.estimated_price = Decimal(str(round(float(payload.estimated_price), 2)))
        else:
            item.estimated_price = None
    if "packagings" in payload.model_fields_set and payload.packagings is not None:
        await sync_master_item_packagings(
            db,
            item,
            [p.model_dump() for p in payload.packagings],
        )

    # Sinkronisasi order/transaksi yang terhubung ke produk ini
    from app.models.expense import Expense
    from app.services.asset_service import sync_expense_to_fixed_assets
    from sqlalchemy import or_

    exp_query = select(Expense).where(
        or_(
            Expense.master_item_id == item.id,
            func.lower(Expense.item_name) == old_name.lower(),
        )
    )
    exp_res = await db.execute(exp_query)
    linked_expenses = exp_res.scalars().all()

    asset_sync_targets: list[Expense] = []
    for exp in linked_expenses:
        old_cat_lower = (exp.category or "").strip().lower()
        exp.master_item_id = item.id
        if name_changed and new_name:
            exp.item_name = new_name
            exp.sheets_synced = False
        if category_changed and exp.category != "Tukar Cash":
            exp.category = item.category
            exp.sheets_synced = False
            new_cat_lower = (exp.category or "").strip().lower()
            if old_cat_lower == "asset" or new_cat_lower == "asset":
                asset_sync_targets.append(exp)

    if asset_sync_targets:
        await db.flush()
        for exp in asset_sync_targets:
            await sync_expense_to_fixed_assets(db, exp, actor="dashboard:master_item_update")

    await db.commit()
    await db.refresh(item, ["packagings"])
    latest_stats = await get_master_items_latest_stats(db, [item])
    return _to_master_item_response(item, latest_stats.get(item.id, {}))


@router.delete("/{item_id}", dependencies=[Depends(require_admin_role)])
async def delete_master_item(
    item_id: int,
    db: AsyncSession = Depends(get_db),
):
    res = await db.execute(select(MasterItem).where(MasterItem.id == item_id))
    item = res.scalar_one_or_none()
    if not item:
        raise HTTPException(status_code=404, detail="Master item tidak ditemukan")

    # Unlink expenses agar transaksi historis tetap ada
    from app.models.expense import Expense
    from sqlalchemy import update
    await db.execute(
        update(Expense)
        .where(Expense.master_item_id == item_id)
        .values(master_item_id=None)
    )

    await db.delete(item)
    await db.commit()
    return {"ok": True, "message": "Master item berhasil dihapus"}
