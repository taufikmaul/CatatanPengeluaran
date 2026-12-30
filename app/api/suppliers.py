"""
app/api/suppliers.py — REST API untuk Master Toko / Supplier
CRUD, statistik belanja, top item, item termahal, audit duplikat & merge.
"""
from datetime import date
from fastapi import APIRouter, Depends, File, Form, Query, HTTPException, Response, UploadFile, status, Request
from sqlalchemy.ext.asyncio import AsyncSession

from app.database.connection import get_db
from app.api.deps import require_admin_role, require_roles, get_current_role, validate_upload_file
from app.api.schemas import (
    SupplierBulkCreateRequest,
    SupplierCreate,
    SupplierUpdate,
    SupplierResponse,
    SupplierDetailResponse,
    SupplierListResponse,
    SupplierListSummary,
    SupplierTopItem,
    SupplierPriciestItem,
    SupplierDuplicateGroup,
    SupplierMergeRequest,
    ExpenseResponse,
    ExpenseListResponse,
    ExpenseCreate,
)
from app.services import supplier_service
from app.services.expense_service import (
    save_expenses,
    delete_expense,
)
from app.api.expenses import _to_response_dict

router = APIRouter(
    prefix="/suppliers",
    tags=["suppliers"],
    dependencies=[Depends(require_roles("admin", "accountant", "purchasing", "admin_input"))],
)


@router.get("", response_model=SupplierListResponse)
async def list_suppliers(
    search: str | None = Query(None, description="Pencarian nama, alias, telp, atau alamat"),
    is_active: bool | None = Query(None, description="Filter status aktif"),
    has_unpaid: bool | None = Query(None, description="Hanya toko yang memiliki tagihan belum lunas"),
    supplier_type: str | None = Query(None, description="Filter tipe: toko atau kurir"),
    page: int = Query(1, ge=1),
    limit: int = Query(50, ge=1, le=200),
    sort_by: str = Query("total_spent", description="total_spent, unpaid_bills_total, unpaid_bills_count, name, transaction_count, last_expense_date, created_at"),
    sort_order: str = Query("desc", description="asc atau desc"),
    db: AsyncSession = Depends(get_db),
):
    """Ambil daftar supplier beserta ringkasan statistik belanja & tagihan."""
    skip = (page - 1) * limit
    items, total, summary = await supplier_service.get_suppliers(
        db,
        search=search,
        is_active=is_active,
        has_unpaid=has_unpaid,
        supplier_type=supplier_type,
        skip=skip,
        limit=limit,
        sort_by=sort_by,
        sort_order=sort_order,
    )
    await db.commit()
    return SupplierListResponse(
        items=[SupplierResponse(**it) for it in items],
        total=total,
        page=page,
        limit=limit,
        summary=SupplierListSummary(**summary),
    )


@router.post("", response_model=SupplierResponse, status_code=status.HTTP_201_CREATED)
async def create_supplier(
    payload: SupplierCreate,
    db: AsyncSession = Depends(get_db),
):
    """Tambah master supplier / toko / kurir baru (Admin & Owner)."""
    supp = await supplier_service.create_supplier(
        db,
        name=payload.name,
        phone=payload.phone,
        address=payload.address,
        aliases=payload.aliases,
        notes=payload.notes,
        supplier_type=payload.supplier_type,
        courier_category=payload.courier_category,
        is_subscribed=payload.is_subscribed,
        is_active=payload.is_active,
    )
    await db.commit()
    # Muat detail dengan statistik awal (0)
    data = await supplier_service.get_supplier_by_id(db, supp.id)
    return SupplierResponse(**data)


@router.post("/migrate-ongkir", dependencies=[Depends(require_admin_role)])
async def migrate_legacy_ongkir_endpoint(
    request: Request,
    dry_run: bool = Query(False, description="Simulasi tanpa mengubah database"),
    db: AsyncSession = Depends(get_db),
):
    """Audit dan migrasi pengeluaran ongkir lama (Operasional -> Ongkir + tautkan Master Kurir)."""
    actor = f"dashboard:{get_current_role(request)}"
    result = await supplier_service.migrate_legacy_ongkir_expenses(db, actor=actor, dry_run=dry_run)
    if not dry_run:
        await db.commit()
    return result


@router.get("/template-csv")
async def download_supplier_csv_template():
    """Unduh template CSV siap isi untuk import Master Supplier & Kurir."""
    csv_text = supplier_service.generate_supplier_csv_template()
    return Response(
        content=csv_text.encode("utf-8"),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="template_import_supplier.csv"'},
    )


@router.post("/bulk", status_code=status.HTTP_201_CREATED)
async def bulk_create_suppliers_endpoint(
    payload: SupplierBulkCreateRequest,
    db: AsyncSession = Depends(get_db),
):
    """Tambah atau perbarui banyak supplier/kurir sekaligus via form masal."""
    if not payload.items:
        raise HTTPException(status_code=400, detail="Daftar supplier tidak boleh kosong.")
    result = await supplier_service.bulk_upsert_suppliers(
        db,
        [it.model_dump() for it in payload.items],
        update_existing=payload.update_existing,
    )
    await db.commit()
    return result


@router.post("/import-csv", dependencies=[Depends(require_admin_role)])
async def import_suppliers_csv_endpoint(
    file: UploadFile = File(...),
    update_existing: bool = Form(True),
    db: AsyncSession = Depends(get_db),
):
    """Import banyak supplier/kurir dari file CSV."""
    content = await file.read()
    validate_upload_file(content, file.filename, allowed_extensions=(".csv",))
    try:
        result = await supplier_service.import_suppliers_from_csv(
            db, content, update_existing=update_existing
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    await db.commit()
    return result


@router.post("/sync-existing", dependencies=[Depends(require_admin_role)])
async def sync_existing_expenses(
    db: AsyncSession = Depends(get_db),
):
    """Sinkronkan data belanja lama yang belum terhubung ke master supplier."""
    result = await supplier_service.sync_existing_expenses(db)
    await db.commit()
    return result


@router.get("/audit-duplicates", response_model=list[SupplierDuplicateGroup], dependencies=[Depends(require_admin_role)])
async def audit_duplicate_suppliers(
    threshold: float = Query(0.75, ge=0.5, le=1.0),
    db: AsyncSession = Depends(get_db),
):
    """Audit kemungkinan toko/supplier ganda atau salah penulisan."""
    return await supplier_service.audit_duplicate_suppliers(db, threshold=threshold)


@router.post("/merge", dependencies=[Depends(require_admin_role)])
async def merge_suppliers(
    payload: SupplierMergeRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    """
    Gabungkan supplier duplikat ke satu target utama (HANYA OWNER).
    Seluruh transaksi belanja supplier sumber akan dialihkan ke target.
    """
    actor = get_current_role(request) or "owner"
    result = await supplier_service.merge_suppliers(
        db,
        target_id=payload.target_supplier_id,
        source_ids=payload.source_supplier_ids,
        actor=actor,
    )
    await db.commit()
    return result


@router.get("/{supplier_id}", response_model=SupplierDetailResponse)
async def get_supplier_detail(
    supplier_id: int,
    db: AsyncSession = Depends(get_db),
):
    """Detail supplier dan statistik belanja komprehensif."""
    data = await supplier_service.get_supplier_by_id(db, supplier_id)
    if not data:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Supplier tidak ditemukan.",
        )
    return SupplierDetailResponse(**data)


@router.put("/{supplier_id}", response_model=SupplierResponse)
async def update_supplier(
    supplier_id: int,
    payload: SupplierUpdate,
    db: AsyncSession = Depends(get_db),
):
    """Perbarui informasi supplier (Admin & Owner)."""
    supp = await supplier_service.update_supplier(
        db,
        supplier_id=supplier_id,
        name=payload.name,
        phone=payload.phone,
        address=payload.address,
        aliases=payload.aliases,
        notes=payload.notes,
        supplier_type=payload.supplier_type,
        courier_category=payload.courier_category,
        is_subscribed=payload.is_subscribed,
        is_active=payload.is_active,
    )
    await db.commit()
    data = await supplier_service.get_supplier_by_id(db, supp.id)
    return SupplierResponse(**data)


@router.delete("/{supplier_id}", dependencies=[Depends(require_admin_role)])
async def delete_supplier(
    supplier_id: int,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    """Hapus master supplier (HANYA OWNER). Transaksi belanja tidak dihapus, hanya dilepas relasinya."""
    actor = get_current_role(request) or "owner"
    await supplier_service.delete_supplier(db, supplier_id, actor=actor)
    await db.commit()
    return {"ok": True, "message": "Supplier berhasil dihapus."}


@router.get("/{supplier_id}/expenses", response_model=ExpenseListResponse)
async def get_supplier_expenses(
    supplier_id: int,
    start_date: date | None = Query(None),
    end_date: date | None = Query(None),
    category: str | None = Query(None),
    pay_status: str | None = Query(None),
    page: int = Query(1, ge=1),
    limit: int = Query(50, ge=1, le=200),
    db: AsyncSession = Depends(get_db),
):
    """Daftar riwayat belanja di toko ini dengan filter periode dan paginasi."""
    skip = (page - 1) * limit
    expenses, total = await supplier_service.get_supplier_expenses(
        db,
        supplier_id=supplier_id,
        start_date=start_date,
        end_date=end_date,
        category=category,
        pay_status=pay_status,
        skip=skip,
        limit=limit,
    )
    total_pages = (total + limit - 1) // limit if total > 0 else 1
    return ExpenseListResponse(
        ok=True,
        data=[ExpenseResponse(**_to_response_dict(e)) for e in expenses],
        total=total,
        page=page,
        per_page=limit,
        total_pages=total_pages,
    )


@router.get("/{supplier_id}/top-items", response_model=list[SupplierTopItem])
async def get_supplier_top_items(
    supplier_id: int,
    limit: int = Query(10, ge=1, le=50),
    db: AsyncSession = Depends(get_db),
):
    """Top barang yang paling sering dibeli di toko ini."""
    items = await supplier_service.get_supplier_top_items(db, supplier_id, limit=limit)
    return [SupplierTopItem(**it) for it in items]


@router.get("/{supplier_id}/priciest-items", response_model=list[SupplierPriciestItem])
async def get_supplier_priciest_items(
    supplier_id: int,
    limit: int = Query(10, ge=1, le=50),
    db: AsyncSession = Depends(get_db),
):
    """Barang dengan harga satuan tertinggi yang pernah dibeli di toko ini."""
    items = await supplier_service.get_supplier_priciest_items(db, supplier_id, limit=limit)
    return [SupplierPriciestItem(**it) for it in items]


@router.post("/{supplier_id}/expenses", response_model=ExpenseResponse, status_code=status.HTTP_201_CREATED)
async def create_supplier_expense(
    supplier_id: int,
    payload: ExpenseCreate,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    """Tambah catatan belanja langsung dari halaman detail supplier / toko."""
    supp = await supplier_service.get_supplier_by_id(db, supplier_id)
    if not supp:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Supplier tidak ditemukan.",
        )

    actor = get_current_role(request) or "admin"
    exp_data = payload.model_dump()
    exp_data["supplier_id"] = supplier_id
    exp_data["supplier"] = supp["name"]

    expenses = await save_expenses(db, items=[exp_data], actor=actor)
    expense = expenses[0]
    await db.commit()
    await db.refresh(expense)
    return ExpenseResponse(**_to_response_dict(expense))


@router.delete("/{supplier_id}/expenses/{expense_id}", dependencies=[Depends(require_admin_role)])
async def delete_supplier_expense(
    supplier_id: int,
    expense_id: int,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    """Hapus catatan belanja dari riwayat toko (HANYA OWNER)."""
    actor = get_current_role(request) or "owner"
    success = await delete_expense(db, expense_id, actor=actor)
    if not success:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Catatan pengeluaran tidak ditemukan.",
        )
    await db.commit()
    return {"ok": True, "message": "Catatan belanja berhasil dihapus."}


@router.patch("/{supplier_id}/expenses/{expense_id}/pay-status", response_model=ExpenseResponse)
async def update_supplier_expense_pay_status(
    supplier_id: int,
    expense_id: int,
    payload: dict,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    """Update status pembayaran tagihan belanja toko (misal: 'Lunas' atau 'Belum Lunas')."""
    from app.services.expense_service import update_expense
    actor = get_current_role(request) or "admin"
    new_status = payload.get("pay_status", "Lunas")
    expense = await update_expense(db, expense_id, {"pay_status": new_status}, actor=actor)
    if not expense:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Catatan pengeluaran tidak ditemukan.",
        )
    await db.commit()
    await db.refresh(expense)
    return ExpenseResponse(**_to_response_dict(expense))

