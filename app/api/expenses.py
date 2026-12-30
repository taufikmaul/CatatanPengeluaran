"""
app/api/expenses.py — REST API for Expenses Management
"""
from datetime import date
from decimal import Decimal
import base64
from fastapi import APIRouter, Depends, Query, HTTPException, UploadFile, File, status, Request
from sqlalchemy import select, func
from sqlalchemy.ext.asyncio import AsyncSession
from app.database.connection import get_db
from app.models.expense import Expense
from app.models.expense_payment import ExpensePayment
from app.api.deps import ensure_telegram_linked_for_request, get_current_actor_info, require_admin_role, require_roles, get_current_role, validate_upload_file
from app.services.staff_activity_notifier import notify_staff_activity
from app.api.schemas import (
    ExpenseCreate,
    ExpenseBatchCreate,
    ExpenseUpdate,
    ExpenseResponse,
    ExpenseConfirmUnitRequest,
    ExpenseListResponse,
    ExpenseInvoiceGroupResponse,
    ExpenseInvoiceListResponse,
    ExpenseUserResponse,
    ExpenseLogResponse,
    ExpenseAuditResponse,
    ExpensePaymentCreate,
    ExpensePaymentResponse,
    ReimbursementSummaryResponse,
    ReimbursementSettleRequest,
    UnpaidSummaryResponse,
    UnpaidSettleRequest,
    UnpaidInvoicePaymentRequest,
)
from app.services.expense_service import (
    get_all_expenses_paginated,
    get_grouped_expenses_paginated,
    get_expense_by_id,
    get_all_expense_users,
    get_item_price_history,
    update_expense,
    confirm_expense_unit,
    delete_expense,
    batch_insert_expenses,
    record_expense_log,
    get_expense_logs,
    get_recent_expense_logs,
    audit_duplicate_expenses,
    get_reimbursement_summary,
    settle_reimbursements,
    get_unpaid_summary,
    settle_unpaid_expenses,
    get_expense_payments,
    record_expense_payment,
    record_invoice_payment,
    delete_expense_payment,
    get_expense_payment_breakdown,
    is_paid_status,
    is_dp_status,
    _resolve_account_for_expense_payment,
    get_data_hygiene_stats,
    run_bulk_data_clean,
    check_invoice_duplicate,
)
from app.services.ai_service import call_ai_image
from app.services.ai_error_log_service import ai_error_db_context

router = APIRouter(
    prefix="/expenses",
    tags=["expenses"],
    dependencies=[Depends(require_roles("admin", "accountant", "admin_input", "purchasing"))],
)


def _payment_to_dict(p: ExpensePayment) -> dict:
    bank_name = None
    if getattr(p, "bank_account", None) and p.bank_account:
        bank_name = p.bank_account.name
    return {
        "id": p.id,
        "expense_id": p.expense_id,
        "payment_type": p.payment_type,
        "amount": float(p.amount or 0),
        "dp_percent": float(p.dp_percent) if p.dp_percent is not None else None,
        "payment_date": str(p.payment_date),
        "pay_method": p.pay_method or "Transfer",
        "bank_account_id": p.bank_account_id,
        "bank_account_name": bank_name,
        "reference_no": p.reference_no,
        "proof_url": getattr(p, "proof_url", None),
        "proof_name": getattr(p, "proof_name", None),
        "paid_by": getattr(p, "paid_by", None),
        "notes": p.notes or "-",
        "actor": p.actor or "system",
        "created_at": p.created_at,
    }


def _to_response_dict(e: Expense) -> dict:
    user_name = None
    if getattr(e, "user", None) and e.user and e.user.name:
        user_name = e.user.name
    elif getattr(e, "user_id", None):
        user_name = f"User #{e.user_id}"

    reimb_bank_name = None
    if getattr(e, "reimbursed_bank_account", None) and e.reimbursed_bank_account:
        reimb_bank_name = e.reimbursed_bank_account.name

    _, paid_val, remaining_val, progress_pct = get_expense_payment_breakdown(e)
    raw_payments = list(getattr(e, "payments", None) or [])

    pr_obj = e.__dict__.get("purchase_request")
    pr_num = None
    if pr_obj is not None:
        pr_num = getattr(pr_obj, "request_number", None) or f"REQ-{pr_obj.id}"
    elif getattr(e, "purchase_request_id", None):
        pr_num = f"REQ-{e.purchase_request_id}"

    return {
        "id": e.id,
        "created_at": e.created_at,
        "expense_date": str(e.expense_date),
        "supplier": e.supplier or "-",
        "item_name": e.item_name or "-",
        "qty": float(e.qty or 1),
        "unit": getattr(e, "unit", "Pcs") or "Pcs",
        "category": e.category or "Operasional",
        "unit_price": float(e.unit_price or 0),
        "shipping_fee": float(e.shipping_fee or 0),
        "tax": float(e.tax or 0),
        "other_fee": float(e.other_fee or 0),
        "discount": float(e.discount or 0),
        "total_price": float(e.total_price or 0),
        "pay_method": e.pay_method or "Tunai",
        "pay_status": e.pay_status or "Lunas",
        "due_date": e.due_date or "-",
        "paid_amount": paid_val,
        "remaining_amount": remaining_val,
        "dp_type": getattr(e, "dp_type", None),
        "dp_percent": float(e.dp_percent) if getattr(e, "dp_percent", None) is not None else None,
        "payment_progress_pct": progress_pct,
        "payments_count": len(raw_payments),
        "payments": [_payment_to_dict(p) for p in raw_payments],
        "notes": e.notes or "-",
        "msg_link": e.msg_link or "Web Dashboard",
        "is_reimbursement": bool(e.is_reimbursement),
        "invoice_number": e.invoice_number or "-",
        "invoice_group_id": getattr(e, "invoice_group_id", None),
        "invoice_proof_url": getattr(e, "invoice_proof_url", None),
        "invoice_proof_name": getattr(e, "invoice_proof_name", None),
        "purchase_request_id": getattr(e, "purchase_request_id", None),
        "purchase_request_item_id": getattr(e, "purchase_request_item_id", None),
        "purchase_request_number": pr_num,
        "reimbursed_at": e.reimbursed_at,
        "reimbursed_bank_account_id": getattr(e, "reimbursed_bank_account_id", None),
        "reimbursed_bank_account_name": reimb_bank_name,
        "reimbursed_by": getattr(e, "reimbursed_by", None),
        "reimbursed_method": getattr(e, "reimbursed_method", None),
        "reimbursed_ref": getattr(e, "reimbursed_ref", None),
        "reimbursed_to_account": getattr(e, "reimbursed_to_account", None),
        "reimbursed_proof_url": getattr(e, "reimbursed_proof_url", None),
        "reimbursed_proof_name": getattr(e, "reimbursed_proof_name", None),
        "reimbursed_notes": getattr(e, "reimbursed_notes", None),
        "reimbursed_admin_fee": float(getattr(e, "reimbursed_admin_fee", 0) or 0),
        "user_id": e.user_id,
        "user_name": user_name,
        "master_item_id": getattr(e, "master_item_id", None),
        "packaging_id": getattr(e, "packaging_id", None),
        "retail_qty": float(e.retail_qty) if getattr(e, "retail_qty", None) is not None else None,
        "retail_unit": getattr(e, "retail_unit", None),
        "base_qty": float(e.base_qty) if getattr(e, "base_qty", None) is not None else None,
        "base_unit": getattr(e, "base_unit", None),
        "base_unit_price": float(e.base_unit_price) if getattr(e, "base_unit_price", None) is not None else None,
        "review_status": getattr(e, "review_status", None) or "CONFIRMED",
        "review_warning": getattr(e, "review_warning", None),
        "supplier_id": getattr(e, "supplier_id", None),
        "bank_account_id": getattr(e, "bank_account_id", None),
        "reconciled_at": getattr(e, "reconciled_at", None),
        "reconciled_ref": getattr(e, "reconciled_ref", None),
        "sheets_synced": bool(e.sheets_synced),
    }


@router.get("", response_model=ExpenseListResponse)
async def list_expenses(
    page: int = Query(1, ge=1),
    per_page: int = Query(30, ge=1, le=100),
    category: str | None = Query(None),
    month: int | None = Query(None),
    month_end: int | None = Query(None, ge=1, le=12),
    year: int | None = Query(None),
    start_date: date | None = Query(None),
    end_date: date | None = Query(None),
    search: str | None = Query(None),
    status: str | None = Query(None),
    pay_method: str | None = Query(None),
    is_reimbursement: bool | None = Query(None),
    user_id: int | None = Query(None),
    supplier_id: int | None = Query(None),
    supplier: str | None = Query(None),
    special_type: str | None = Query(None),
    reimbursed_status: str | None = Query(None),
    sort_by: str | None = Query(None),
    sort_order: str | None = Query(None),
    include_ongkir: bool = Query(False),
    talangan_type: str | None = Query(None),
    review_status: str | None = Query(None),
    db: AsyncSession = Depends(get_db),
):
    expenses, total = await get_all_expenses_paginated(
        db,
        page=page,
        per_page=per_page,
        category=category,
        month=month,
        year=year,
        search=search,
        status=status,
        pay_method=pay_method,
        is_reimbursement=is_reimbursement,
        user_id=user_id,
        supplier_id=supplier_id,
        supplier=supplier,
        special_type=special_type,
        reimbursed_status=reimbursed_status,
        sort_by=sort_by,
        sort_order=sort_order,
        include_ongkir=include_ongkir,
        talangan_type=talangan_type,
        month_end=month_end,
        start_date=start_date,
        end_date=end_date,
        review_status=review_status,
    )
    total_pages = (total + per_page - 1) // per_page if total > 0 else 1

    return ExpenseListResponse(
        ok=True,
        data=[ExpenseResponse(**_to_response_dict(e)) for e in expenses],
        total=total,
        page=page,
        per_page=per_page,
        total_pages=total_pages,
    )


@router.get("/grouped", response_model=ExpenseInvoiceListResponse)
async def list_expenses_grouped(
    page: int = Query(1, ge=1),
    per_page: int = Query(25, ge=1, le=100),
    category: str | None = Query(None),
    month: int | None = Query(None),
    month_end: int | None = Query(None, ge=1, le=12),
    year: int | None = Query(None),
    start_date: date | None = Query(None),
    end_date: date | None = Query(None),
    search: str | None = Query(None),
    status: str | None = Query(None),
    pay_method: str | None = Query(None),
    is_reimbursement: bool | None = Query(None),
    user_id: int | None = Query(None),
    supplier_id: int | None = Query(None),
    supplier: str | None = Query(None),
    special_type: str | None = Query(None),
    reimbursed_status: str | None = Query(None),
    sort_by: str | None = Query(None),
    sort_order: str | None = Query(None),
    due_urgency: str | None = Query(None),
    include_ongkir: bool = Query(False),
    talangan_type: str | None = Query(None),
    review_status: str | None = Query(None),
    db: AsyncSession = Depends(get_db),
):
    """Ambil daftar transaksi terkelompok per 1 grup invoice beserta items-nya."""
    groups, total_groups, total_items = await get_grouped_expenses_paginated(
        db,
        page=page,
        per_page=per_page,
        category=category,
        month=month,
        year=year,
        search=search,
        status=status,
        pay_method=pay_method,
        is_reimbursement=is_reimbursement,
        user_id=user_id,
        supplier_id=supplier_id,
        supplier=supplier,
        special_type=special_type,
        reimbursed_status=reimbursed_status,
        sort_by=sort_by,
        sort_order=sort_order,
        due_urgency=due_urgency,
        include_ongkir=include_ongkir,
        talangan_type=talangan_type,
        month_end=month_end,
        start_date=start_date,
        end_date=end_date,
        review_status=review_status,
    )
    total_pages = (total_groups + per_page - 1) // per_page if total_groups > 0 else 1

    serialized_groups = [
        ExpenseInvoiceGroupResponse(
            **{
                **grp,
                "items": [ExpenseResponse(**_to_response_dict(it)) for it in grp["items"]],
            }
        )
        for grp in groups
    ]

    return ExpenseInvoiceListResponse(
        ok=True,
        data=serialized_groups,
        total=total_groups,
        total_items=total_items,
        page=page,
        per_page=per_page,
        total_pages=total_pages,
    )


@router.post("", response_model=ExpenseResponse, status_code=status.HTTP_201_CREATED)
async def create_expense(
    payload: ExpenseCreate,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    from app.services.accounting_lock_service import ensure_period_open
    from app.services.master_data_service import get_valid_units, normalize_unit_to_master
    from app.services.master_item_service import match_and_normalize_extracted_items

    await ensure_telegram_linked_for_request(db, request)
    await ensure_period_open(db, payload.expense_date)

    requested_unit = (payload.unit or "Pcs").strip()
    norm_unit = await normalize_unit_to_master(db, requested_unit)
    if not norm_unit:
        valid_units = await get_valid_units(db)
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Satuan '{requested_unit}' tidak sesuai data master yang terdaftar. Pilihan valid: {', '.join(valid_units)}",
        )
    payload.unit = norm_unit

    normalized_list = await match_and_normalize_extracted_items(
        db,
        [
            {
                "item_name": payload.item_name,
                "category": payload.category or "Operasional",
                "supplier": payload.supplier or "-",
                "notes": payload.notes or "-",
                "qty": float(payload.qty or 1),
                "unit": payload.unit or "Pcs",
                "unit_price": float(payload.unit_price or 0),
                "total_price": float(payload.total_price or 0),
                "master_item_id": payload.master_item_id,
                "packaging_id": payload.packaging_id,
                "retail_qty": payload.retail_qty,
                "retail_unit": payload.retail_unit,
                "base_qty": payload.base_qty,
                "base_unit": payload.base_unit,
                "base_unit_price": payload.base_unit_price,
                "review_status": payload.review_status or "CONFIRMED",
                "review_warning": payload.review_warning,
            }
        ],
        allow_draft_warning=False,
    )
    norm = normalized_list[0]

    qty = Decimal(str(payload.qty or 1))
    unit_price = Decimal(str(payload.unit_price or 0))
    shipping_fee = Decimal(str(payload.shipping_fee or 0))
    tax = Decimal(str(payload.tax or 0))
    other_fee = Decimal(str(payload.other_fee or 0))
    discount = Decimal(str(payload.discount or 0))

    # Jika total_price tidak diset manual, hitung otomatis
    if payload.total_price > 0:
        total_price = Decimal(str(payload.total_price))
    else:
        total_price = (qty * unit_price) + shipping_fee + tax + other_fee - discount

    # Cegah pengeluaran 0 atau minus
    if total_price <= 0:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Nominal pengeluaran tidak boleh Rp 0 atau minus.",
        )

    # Resolusi Supplier & supplier_id
    sup_id = payload.supplier_id
    sup_name = (norm.get("supplier") or payload.supplier or "-").strip()
    cat_check = (norm.get("category") or payload.category or "").strip().lower()
    if cat_check == "tukar cash" or "tukar cash" in norm["item_name"].lower() or "tarik tunai" in norm["item_name"].lower():
        sup_id = None
        sup_name = "-"
    elif not sup_id and sup_name not in ("-", "None", ""):
        from app.services.supplier_service import get_or_create_supplier_by_name
        s_obj = await get_or_create_supplier_by_name(
            db,
            sup_name,
            auto_create=True,
            supplier_type="kurir" if cat_check == "ongkir" else "toko",
        )
        if s_obj:
            sup_id = s_obj.id
            sup_name = s_obj.name

    raw_pay_status = payload.pay_status or "Lunas"
    dp_type_val = payload.dp_type
    dp_percent_val = Decimal(str(payload.dp_percent)) if payload.dp_percent is not None else None
    if dp_percent_val is not None and not dp_type_val:
        dp_type_val = "percent"
    paid_amount_val = Decimal(str(payload.paid_amount or 0))

    if is_dp_status(raw_pay_status):
        if dp_type_val == "percent" and dp_percent_val is not None:
            if dp_percent_val <= 0 or dp_percent_val >= 100:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Persentase DP harus di antara 1% dan 99%.",
                )
            paid_amount_val = (total_price * dp_percent_val / Decimal("100")).quantize(Decimal("0.01"))
        if paid_amount_val <= 0:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Nominal DP awal harus lebih dari Rp 0.",
            )
        if paid_amount_val >= total_price:
            resolved_pay_status = "Lunas"
            paid_amount_val = total_price
            dp_type_val = None
            dp_percent_val = None
        else:
            resolved_pay_status = "DP / Sebagian"
            if dp_type_val is None:
                dp_type_val = "amount"
            if dp_percent_val is None and total_price > 0:
                dp_percent_val = (paid_amount_val / total_price * Decimal("100")).quantize(Decimal("0.01"))
    elif is_paid_status(raw_pay_status):
        resolved_pay_status = "Lunas"
        paid_amount_val = total_price
        dp_type_val = None
        dp_percent_val = None
    else:
        resolved_pay_status = raw_pay_status
        paid_amount_val = Decimal("0")
        dp_type_val = None
        dp_percent_val = None

    expense = Expense(
        expense_date=payload.expense_date,
        supplier=sup_name,
        supplier_id=sup_id,
        item_name=norm["item_name"],
        qty=qty if qty > 0 else Decimal("1"),
        unit=norm.get("unit") or payload.unit or "Pcs",
        category=norm["category"] or "Operasional",
        unit_price=unit_price,
        shipping_fee=shipping_fee,
        tax=tax,
        other_fee=other_fee,
        discount=discount,
        total_price=total_price,
        pay_method=payload.pay_method or "Tunai",
        pay_status=resolved_pay_status,
        due_date=payload.due_date or "-",
        paid_amount=paid_amount_val,
        dp_type=dp_type_val,
        dp_percent=dp_percent_val,
        notes=norm["notes"] or "-",
        is_reimbursement=payload.is_reimbursement,
        invoice_number=payload.invoice_number or "-",
        invoice_group_id=payload.invoice_group_id,
        invoice_proof_url=payload.invoice_proof_url,
        invoice_proof_name=payload.invoice_proof_name,
        purchase_request_id=payload.purchase_request_id,
        purchase_request_item_id=payload.purchase_request_item_id,
        msg_link=payload.msg_link or "Web Dashboard",
        user_id=payload.user_id,
        master_item_id=norm.get("master_item_id") or payload.master_item_id,
        packaging_id=norm.get("packaging_id") if norm.get("packaging_id") is not None else payload.packaging_id,
        retail_qty=Decimal(str(norm["retail_qty"])) if norm.get("retail_qty") is not None else (Decimal(str(payload.retail_qty)) if payload.retail_qty is not None else None),
        retail_unit=norm.get("retail_unit") or payload.retail_unit,
        base_qty=Decimal(str(norm["base_qty"])) if norm.get("base_qty") is not None else (Decimal(str(payload.base_qty)) if payload.base_qty is not None else None),
        base_unit=norm.get("base_unit") or payload.base_unit,
        base_unit_price=Decimal(str(norm["base_unit_price"])) if norm.get("base_unit_price") is not None else (Decimal(str(payload.base_unit_price)) if payload.base_unit_price is not None else None),
        review_status=norm.get("review_status") or payload.review_status or "CONFIRMED",
        review_warning=norm.get("review_warning") if norm.get("review_warning") is not None else payload.review_warning,
        bank_account_id=payload.bank_account_id,
        sheets_synced=False,
    )
    db.add(expense)
    await db.flush()

    actor = f"dashboard:{get_current_role(request)}"
    is_cod = (expense.pay_method or "").strip().upper() == "COD" or "cod" in (expense.notes or "").lower()
    if is_dp_status(resolved_pay_status) and paid_amount_val > 0:
        target_acc = await _resolve_account_for_expense_payment(
            db, payload.bank_account_id, payload.pay_method or "Transfer", expense.bank_account_id
        )
        if expense.bank_account_id is None and target_acc is not None:
            expense.bank_account_id = target_acc
        db.add(
            ExpensePayment(
                expense_id=expense.id,
                payment_type="dp",
                amount=paid_amount_val,
                dp_percent=dp_percent_val,
                payment_date=payload.dp_payment_date or payload.expense_date,
                pay_method=payload.pay_method or "Transfer",
                bank_account_id=target_acc,
                reference_no=payload.dp_reference_no,
                notes="Pembayaran DP awal",
                actor=actor,
            )
        )
        await db.flush()
    elif is_paid_status(resolved_pay_status) and is_cod:
        cod_note = expense.notes if expense.notes and expense.notes != "-" else "Pelunasan COD (Bayar di Kasir)"
        target_acc = await _resolve_account_for_expense_payment(
            db, payload.bank_account_id, payload.pay_method or "Tunai", expense.bank_account_id
        )
        if expense.bank_account_id is None and target_acc is not None:
            expense.bank_account_id = target_acc
        db.add(
            ExpensePayment(
                expense_id=expense.id,
                payment_type="settlement",
                amount=expense.total_price,
                payment_date=payload.expense_date or date.today(),
                pay_method=payload.pay_method or "Tunai",
                bank_account_id=target_acc,
                notes=cod_note,
                actor=actor,
            )
        )
        await db.flush()

    await record_expense_log(
        db,
        expense_id=expense.id,
        action="CREATE",
        actor=actor,
        details={
            "item_name": expense.item_name,
            "total_price": float(expense.total_price),
            "paid_amount": float(expense.paid_amount or 0),
            "supplier": expense.supplier,
            "expense_date": str(expense.expense_date),
            "category": expense.category,
            "pay_status": expense.pay_status,
        },
    )

    exp_cat_l = (expense.category or "").strip().lower()
    if exp_cat_l == "asset":
        from app.services.asset_service import sync_expense_to_fixed_assets
        await sync_expense_to_fixed_assets(
            db,
            expense,
            actor=actor,
            warranty_months=payload.warranty_months,
            useful_life_months=payload.useful_life_months,
            location=payload.asset_location,
        )
    elif exp_cat_l == "maintenance" and payload.asset_id:
        from app.services.asset_service import add_asset_maintenance
        await add_asset_maintenance(
            db,
            asset_id=payload.asset_id,
            maintenance_date=expense.expense_date,
            maintenance_type=payload.maintenance_type or "Perbaikan",
            vendor_name=expense.supplier or "-",
            cost=expense.total_price,
            description=f"{expense.item_name} — {expense.notes}" if expense.notes and expense.notes != "-" else expense.item_name,
            next_service_date=payload.next_service_date,
            expense_id=expense.id,
            create_expense=False,
            actor=actor,
        )

    await db.commit()
    try:
        if (
            getattr(expense, "purchase_request_item_id", None)
            or getattr(expense, "purchase_request_id", None)
            or "req-" in (expense.notes or "").lower()
            or "req-" in (expense.invoice_number or "").lower()
        ):
            from app.services.purchase_request_service import auto_match_and_fulfill
            await auto_match_and_fulfill(db, expense)
    except Exception:
        pass

    try:
        from app.services.inventory_service import sync_expense_inventory_effect
        await sync_expense_inventory_effect(db, expense, actor=actor)
        await db.commit()
    except Exception:
        pass

    await db.refresh(expense)
    if expense.user_id:
        try:
            await db.refresh(expense, ["user"])
        except Exception:
            pass

    actor_info = get_current_actor_info(request)
    await notify_staff_activity(
        db,
        actor_info=actor_info,
        title="Input Pengeluaran",
        lines=[
            f"🧾 *Item:* {expense.item_name} ({float(expense.qty):g} {expense.unit})",
            f"💰 *Total:* Rp {float(expense.total_price):,.0f}".replace(",", "."),
            f"🏪 *Supplier:* {expense.supplier or '-'} · {expense.pay_status}",
        ],
        channel="report",
    )

    return ExpenseResponse(**_to_response_dict(expense))


@router.post("/batch", response_model=list[ExpenseResponse], status_code=status.HTTP_201_CREATED)
async def create_expense_batch(
    payload: ExpenseBatchCreate | list[ExpenseCreate],
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    """Simpan sekumpulan pengeluaran sekaligus (misal hasil scan OCR nota multi-item)."""
    await ensure_telegram_linked_for_request(db, request)
    items_in = payload.items if isinstance(payload, ExpenseBatchCreate) else payload
    if not items_in:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Daftar pengeluaran kosong.",
        )

    dict_items = []
    for it in items_in:
        qty = Decimal(str(it.qty or 1))
        unit_price = Decimal(str(it.unit_price or 0))
        shipping_fee = Decimal(str(it.shipping_fee or 0))
        tax = Decimal(str(it.tax or 0))
        other_fee = Decimal(str(it.other_fee or 0))
        discount = Decimal(str(it.discount or 0))
        if it.total_price > 0:
            total_price = Decimal(str(it.total_price))
        else:
            total_price = (qty * unit_price) + shipping_fee + tax + other_fee - discount

        # Saring item yang bernilai <= 0
        if total_price <= 0:
            continue

        dict_items.append({
            "expense_date": it.expense_date,
            "supplier": it.supplier or "-",
            "item_name": it.item_name,
            "qty": qty if qty > 0 else Decimal("1"),
            "unit": it.unit or "Pcs",
            "category": it.category or "Operasional",
            "unit_price": unit_price,
            "shipping_fee": shipping_fee,
            "tax": tax,
            "other_fee": other_fee,
            "discount": discount,
            "total_price": total_price,
            "pay_method": it.pay_method or "Tunai",
            "pay_status": it.pay_status or "Lunas",
            "due_date": it.due_date or "-",
            "paid_amount": it.paid_amount,
            "dp_type": it.dp_type,
            "dp_percent": it.dp_percent,
            "dp_payment_date": it.dp_payment_date,
            "dp_reference_no": it.dp_reference_no,
            "notes": it.notes or "-",
            "is_reimbursement": it.is_reimbursement,
            "invoice_number": it.invoice_number or "-",
            "invoice_group_id": it.invoice_group_id,
            "invoice_proof_url": it.invoice_proof_url,
            "invoice_proof_name": it.invoice_proof_name,
            "purchase_request_id": it.purchase_request_id,
            "purchase_request_item_id": it.purchase_request_item_id,
            "msg_link": it.msg_link or "Web Dashboard",
            "user_id": it.user_id,
            "master_item_id": it.master_item_id,
            "packaging_id": it.packaging_id,
            "retail_qty": it.retail_qty,
            "retail_unit": it.retail_unit,
            "base_qty": it.base_qty,
            "base_unit": it.base_unit,
            "base_unit_price": it.base_unit_price,
            "review_status": it.review_status or "CONFIRMED",
            "review_warning": it.review_warning,
            "bank_account_id": it.bank_account_id,
            "asset_id": it.asset_id,
            "maintenance_type": it.maintenance_type,
            "next_service_date": it.next_service_date,
            "warranty_months": it.warranty_months,
            "useful_life_months": it.useful_life_months,
            "asset_location": it.asset_location,
        })

    if not dict_items:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Semua item bernilai Rp 0 atau minus, tidak ada pengeluaran valid.",
        )

    actor = f"dashboard:{get_current_role(request)}"
    saved = await batch_insert_expenses(
        db,
        dict_items,
        sheets_synced=False,
        actor=actor,
        assign_group_ids=True,
    )
    await db.commit()
    for e in saved:
        await db.refresh(e)
        try:
            await db.refresh(e, ["payments"])
        except Exception:
            pass
        if e.user_id:
            try:
                await db.refresh(e, ["user"])
            except Exception:
                pass

    total_sum = sum(float(e.total_price or 0) for e in saved)
    actor_info = get_current_actor_info(request)
    await notify_staff_activity(
        db,
        actor_info=actor_info,
        title="Input Pengeluaran Batch",
        lines=[
            f"🧾 *Jumlah Item:* {len(saved)} item",
            f"💰 *Total:* Rp {total_sum:,.0f}".replace(",", "."),
        ],
        channel="report",
    )

    return [ExpenseResponse(**_to_response_dict(e)) for e in saved]


@router.post("/ocr")
async def scan_expense_ocr(
    file: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
):
    """Pindai gambar nota/struk/invoice dengan Vision AI dan cocokkan varian kemasan MasterItem."""
    content = await file.read()
    validate_upload_file(
        content,
        file.filename,
        allowed_extensions=(".jpg", ".jpeg", ".png", ".webp", ".gif", ".heic"),
        content_type=file.content_type,
        allowed_mime_prefixes=("image/",),
    )

    b64_img = base64.b64encode(content).decode("utf-8")
    with ai_error_db_context(db):
        extracted = await call_ai_image(
            b64_img,
            caption="Ekstrak data struk/nota/invoice belanja toko kue Historycake secara teliti",
        )

    if extracted.get("error") or not extracted.get("items"):
        return {
            "ok": False,
            "message": extracted.get("message") or "Gagal membaca struk/nota. Pastikan foto jelas dan pencahayaan cukup.",
            "items": [],
            "warning_count": 0,
        }

    from app.services.master_item_service import match_and_normalize_extracted_items

    items = list(extracted.get("items", []))
    await match_and_normalize_extracted_items(db, items, allow_draft_warning=True)
    await db.commit()

    warning_count = sum(1 for it in items if it.get("review_status") == "DRAFT_WARNING")
    return {
        "ok": True,
        "items": items,
        "warning_count": warning_count,
    }


@router.get("/draft-warnings/count")
async def get_draft_warning_count(db: AsyncSession = Depends(get_db)):
    """Hitung jumlah transaksi DRAFT_WARNING yang menunggu konfirmasi kemasan di Web."""
    count = int(
        (
            await db.execute(
                select(func.count(Expense.id)).where(Expense.review_status == "DRAFT_WARNING")
            )
        ).scalar()
        or 0
    )
    return {"ok": True, "count": count}


@router.get("/users/list", response_model=list[ExpenseUserResponse])
async def list_expense_users(
    db: AsyncSession = Depends(get_db),
):
    """Ambil daftar user terdaftar untuk pilihan filter atau penginput nota."""
    users = await get_all_expense_users(db)
    return [
        ExpenseUserResponse(
            id=u.id,
            name=u.name or f"User #{u.telegram_id}",
            telegram_id=u.telegram_id,
            is_auth=bool(u.is_auth),
        )
        for u in users
    ]


@router.get("/reimbursements/summary", response_model=ReimbursementSummaryResponse)
async def get_reimbursements_summary_endpoint(
    month: int | None = Query(None, ge=1, le=12),
    year: int | None = Query(None, ge=2020),
    user_id: int | None = Query(None),
    include_ongkir: bool = Query(False),
    talangan_type: str | None = Query(None),
    start_date: date | None = Query(None),
    end_date: date | None = Query(None),
    db: AsyncSession = Depends(get_db),
):
    """Ambil ringkasan statistik reimbursement/talangan dan rincian per user."""
    if start_date and end_date and start_date > end_date:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Tanggal mulai tidak boleh setelah tanggal akhir.",
        )
    data = await get_reimbursement_summary(
        db,
        month=month,
        year=year,
        user_id=user_id,
        include_ongkir=include_ongkir,
        talangan_type=talangan_type,
        start_date=start_date,
        end_date=end_date,
    )
    return ReimbursementSummaryResponse(**data)


@router.post("/reimbursements/settle")
async def settle_reimbursements_endpoint(
    payload: ReimbursementSettleRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    """Tandai talangan sebagai sudah diganti, perbarui detail transfer, atau batalkan status penggantian."""
    if not payload.expense_ids:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Daftar ID talangan tidak boleh kosong.",
        )
    role = get_current_role(request)
    if role != "admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Akses ditolak: Admin Input tidak memiliki izin untuk menyetujui penggantian talangan.",
        )
    actor = f"dashboard:{role}"
    updated = await settle_reimbursements(
        db,
        expense_ids=payload.expense_ids,
        action=payload.action,
        actor=actor,
        bank_account_id=payload.bank_account_id,
        reimbursed_at=payload.reimbursed_at,
        reimbursed_by=payload.reimbursed_by,
        pay_method=payload.pay_method,
        reference_no=payload.reference_no,
        to_account=payload.to_account,
        proof_url=payload.proof_url,
        proof_name=payload.proof_name,
        notes=payload.notes,
        admin_fee=payload.admin_fee,
    )
    await db.commit()
    return {
        "ok": True,
        "action": payload.action,
        "updated_count": len(updated),
        "updated_ids": [e.id for e in updated],
    }


@router.put("/reimbursements/details")
async def update_reimbursement_details_endpoint(
    payload: ReimbursementSettleRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    """Perbarui detail operasional transfer pada transaksi talangan yang sudah diganti."""
    if not payload.expense_ids:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Daftar ID talangan tidak boleh kosong.",
        )
    role = get_current_role(request)
    if role != "admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Akses ditolak: Admin Input tidak memiliki izin untuk mengubah detail penggantian talangan.",
        )
    actor = f"dashboard:{role}"
    updated = await settle_reimbursements(
        db,
        expense_ids=payload.expense_ids,
        action="update_details",
        actor=actor,
        bank_account_id=payload.bank_account_id,
        reimbursed_at=payload.reimbursed_at,
        reimbursed_by=payload.reimbursed_by,
        pay_method=payload.pay_method,
        reference_no=payload.reference_no,
        to_account=payload.to_account,
        proof_url=payload.proof_url,
        proof_name=payload.proof_name,
        notes=payload.notes,
        admin_fee=payload.admin_fee,
    )
    await db.commit()
    return {
        "ok": True,
        "action": "update_details",
        "updated_count": len(updated),
        "updated_ids": [e.id for e in updated],
    }


@router.post("/unpaid/payment", response_model=list[ExpenseResponse], dependencies=[Depends(require_admin_role)])
async def record_invoice_payment_endpoint(
    payload: UnpaidInvoicePaymentRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    """Catat pembayaran DP, termin/cicilan, atau pelunasan ke beberapa item dalam 1 grup invoice."""
    actor = f"dashboard:{get_current_role(request)}"
    updated = await record_invoice_payment(
        db,
        expense_ids=payload.expense_ids,
        amount=payload.amount,
        dp_percent=payload.dp_percent,
        payment_type=payload.payment_type,
        payment_date=payload.payment_date,
        pay_method=payload.pay_method,
        bank_account_id=payload.bank_account_id,
        reference_no=payload.reference_no,
        proof_url=payload.proof_url,
        proof_name=payload.proof_name,
        paid_by=payload.paid_by,
        notes=payload.notes,
        due_date=payload.due_date,
        settle_full=payload.settle_full,
        actor=actor,
    )
    await db.commit()
    for e in updated:
        await db.refresh(e)
    return [ExpenseResponse(**_to_response_dict(e)) for e in updated]


@router.get("/unpaid/summary", response_model=UnpaidSummaryResponse)
async def get_unpaid_summary_endpoint(
    month: int | None = Query(None, ge=1, le=12),
    year: int | None = Query(None, ge=2020),
    supplier_id: int | None = Query(None),
    start_date: date | None = Query(None),
    end_date: date | None = Query(None),
    db: AsyncSession = Depends(get_db),
):
    """Ambil ringkasan statistik tagihan belum lunas, tempo terdekat, dan rincian per supplier."""
    if start_date and end_date and start_date > end_date:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Tanggal mulai tidak boleh setelah tanggal akhir.",
        )
    data = await get_unpaid_summary(
        db,
        month=month,
        year=year,
        supplier_id=supplier_id,
        start_date=start_date,
        end_date=end_date,
    )
    return UnpaidSummaryResponse(**data)


@router.post("/unpaid/settle", dependencies=[Depends(require_admin_role)])
async def settle_unpaid_endpoint(
    payload: UnpaidSettleRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    """Tandai transaksi belum lunas / DP menjadi lunas atau batalkan pelunasan."""
    if not payload.expense_ids:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Daftar ID transaksi tidak boleh kosong.",
        )
    actor = f"dashboard:{get_current_role(request)}"
    updated = await settle_unpaid_expenses(
        db,
        expense_ids=payload.expense_ids,
        action=payload.action,
        actor=actor,
        bank_account_id=payload.bank_account_id,
        pay_method=payload.pay_method,
        payment_date=payload.payment_date,
        reference_no=payload.reference_no,
        notes=payload.notes,
    )
    await db.commit()
    return {
        "ok": True,
        "action": payload.action,
        "updated_count": len(updated),
        "updated_ids": [e.id for e in updated],
    }


@router.get("/{expense_id}/payments", response_model=list[ExpensePaymentResponse])
async def list_expense_payments_endpoint(
    expense_id: int,
    db: AsyncSession = Depends(get_db),
):
    """Ambil riwayat pembayaran DP, termin/cicilan, dan pelunasan untuk satu tagihan."""
    exp = await get_expense_by_id(db, expense_id)
    if not exp:
        raise HTTPException(status_code=404, detail="Data pengeluaran tidak ditemukan")
    payments = await get_expense_payments(db, expense_id)
    return [ExpensePaymentResponse(**_payment_to_dict(p)) for p in payments]


@router.post("/{expense_id}/payments", response_model=ExpenseResponse, dependencies=[Depends(require_admin_role)])
async def create_expense_payment_endpoint(
    expense_id: int,
    payload: ExpensePaymentCreate,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    """Catat pembayaran DP, termin/cicilan, atau pelunasan sisa tagihan."""
    actor = f"dashboard:{get_current_role(request)}"
    expense, _ = await record_expense_payment(
        db,
        expense_id=expense_id,
        amount=payload.amount,
        dp_percent=payload.dp_percent,
        payment_type=payload.payment_type,
        payment_date=payload.payment_date,
        pay_method=payload.pay_method,
        bank_account_id=payload.bank_account_id,
        reference_no=payload.reference_no,
        proof_url=payload.proof_url,
        proof_name=payload.proof_name,
        paid_by=payload.paid_by,
        notes=payload.notes,
        due_date=payload.due_date,
        settle_full=payload.settle_full,
        actor=actor,
    )
    await db.commit()
    refreshed = await get_expense_by_id(db, expense.id)
    return ExpenseResponse(**_to_response_dict(refreshed or expense))


@router.delete("/{expense_id}/payments/{payment_id}", response_model=ExpenseResponse, dependencies=[Depends(require_admin_role)])
async def delete_expense_payment_endpoint(
    expense_id: int,
    payment_id: int,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    """Hapus satu record pembayaran DP/termin/pelunasan dan hitung ulang sisa tagihan."""
    actor = f"dashboard:{get_current_role(request)}"
    expense = await delete_expense_payment(
        db,
        expense_id=expense_id,
        payment_id=payment_id,
        actor=actor,
    )
    await db.commit()
    refreshed = await get_expense_by_id(db, expense.id)
    return ExpenseResponse(**_to_response_dict(refreshed or expense))


@router.get("/price-history")
async def get_expense_price_history(
    item_name: str | None = Query(None),
    item_id: int | None = Query(None),
    master_item_id: int | None = Query(None),
    db: AsyncSession = Depends(get_db),
):
    """Ambil riwayat harga satuan & perbandingan harga antar toko untuk suatu barang."""
    target_id = item_id or master_item_id
    if not target_id and not (item_name and item_name.strip()):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Harus menyertakan item_name atau item_id/master_item_id.",
        )
    data = await get_item_price_history(db, item_name=item_name or "", master_item_id=target_id)
    return {
        "ok": True,
        **data,
    }


@router.get("/audit-duplicates", response_model=ExpenseAuditResponse, dependencies=[Depends(require_admin_role)])
async def audit_duplicate_expense_entries(
    min_similarity: float = Query(0.90, ge=0.50, le=1.0, description="Ambang batas kemiripan nama barang (default 0.90 / 90%)"),
    month: int | None = Query(None, ge=1, le=12, description="Filter bulan"),
    year: int | None = Query(None, ge=2020, description="Filter tahun"),
    category: str | None = Query(None, description="Filter kategori"),
    limit: int = Query(150, ge=1, le=500, description="Batas maksimal pasangan duplikat yang dikembalikan"),
    db: AsyncSession = Depends(get_db),
):
    """
    Audit duplikasi data transaksi pengeluaran berdasarkan klasifikasi:
    - Nama mirip >= 90% (atau sesuai parameter min_similarity)
    - Tanggal transaksi sama persis
    - Nominal transaksi sama persis
    """
    return await audit_duplicate_expenses(
        db,
        min_similarity=min_similarity,
        month=month,
        year=year,
        category=category,
        limit=limit,
    )


@router.get("/data-hygiene", dependencies=[Depends(require_admin_role)])
async def get_data_hygiene_endpoint(
    db: AsyncSession = Depends(get_db),
):
    """Ambil metrik kerapian dan kesehatan data transaksi pengeluaran."""
    return await get_data_hygiene_stats(db)


@router.post("/bulk-clean", dependencies=[Depends(require_admin_role)])
async def bulk_clean_data_endpoint(
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    """
    Jalankan normalisasi & pembersihan massal:
    1. Sinkronisasi transaksi lama ke Master Item
    2. Sinkronisasi transaksi lama ke Master Supplier
    3. Standarisasi satuan ke master data
    4. Standarisasi metode pembayaran
    5. Standarisasi format kategori
    """
    actor = f"dashboard:{get_current_role(request)}"
    return await run_bulk_data_clean(db, actor=actor)


@router.post("/sync-delta")
async def sync_delta_endpoint(
    request: Request,
    limit: int = Query(250, ge=10, le=1000),
    db: AsyncSession = Depends(get_db),
):
    """
    Sinkronisasi delta (data transaksi yang berubah saja) ke Master Item & Master Supplier.
    Dijalankan secara background 5x sehari oleh scheduler atau dipanggil sesuai kebutuhan.
    """
    from app.services.expense_service import sync_changed_expenses_delta
    actor = f"dashboard:{get_current_role(request)}"
    return await sync_changed_expenses_delta(db, limit=limit, actor=actor)


@router.get("/check-invoice")
async def check_invoice_endpoint(
    invoice_number: str = Query(..., description="Nomor nota / invoice untuk dicek"),
    exclude_id: int | None = Query(None, description="ID expense yang sedang diedit agar tidak terdeteksi sebagai duplikat diri sendiri"),
    db: AsyncSession = Depends(get_db),
):
    """Pengecekan soft duplicate nomor invoice/nota sebelum disimpan."""
    return await check_invoice_duplicate(db, invoice_number=invoice_number, exclude_expense_id=exclude_id)


@router.get("/logs/recent", response_model=list[ExpenseLogResponse])
async def list_recent_expense_logs(
    entity_type: str | None = None,
    action: str | None = None,
    search: str | None = None,
    limit: int = Query(50, ge=1, le=200),
    db: AsyncSession = Depends(get_db),
):
    """Ambil daftar log aktivitas perubahan transaksi terkini secara global."""
    logs = await get_recent_expense_logs(
        db,
        limit=limit,
        entity_type=entity_type,
        action=action,
        search=search,
    )
    return [ExpenseLogResponse.model_validate(log) for log in logs]


@router.get("/logs/export", dependencies=[Depends(require_admin_role)])
async def export_expense_logs_csv(
    entity_type: str | None = None,
    action: str | None = None,
    search: str | None = None,
    limit: int = Query(1000, ge=1, le=5000),
    db: AsyncSession = Depends(get_db),
):
    """Ekspor log audit perubahan transaksi akuntansi dan belanja ke format file CSV."""
    import csv
    import io
    import json
    from datetime import datetime
    from sqlalchemy import select, or_
    from app.models.expense_log import ExpenseLog
    from fastapi.responses import Response

    query = select(ExpenseLog).order_by(ExpenseLog.created_at.desc(), ExpenseLog.id.desc())
    if entity_type and entity_type.strip().upper() != "ALL":
        query = query.where(ExpenseLog.entity_type == entity_type.strip().lower())
    if action and action.upper() != "ALL":
        act_up = action.strip().upper()
        if act_up == "TRANSFER":
            query = query.where(ExpenseLog.action.ilike("TRANSFER_%"))
        elif act_up == "REIMBURSEMENT":
            query = query.where(
                or_(
                    ExpenseLog.details.ilike("%REIMBURSEMENT_%"),
                    ExpenseLog.details.ilike("%reimbursed_%"),
                )
            )
        else:
            query = query.where(ExpenseLog.action == act_up)
    if search and search.strip():
        term = f"%{search.strip()}%"
        query = query.where(
            or_(
                ExpenseLog.actor.ilike(term),
                ExpenseLog.action.ilike(term),
                ExpenseLog.entity_type.ilike(term),
                ExpenseLog.details.ilike(term),
            )
        )
    query = query.limit(limit)
    res = await db.execute(query)
    logs = list(res.scalars().all())

    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow([
        "ID Log",
        "Waktu",
        "Tipe Entitas",
        "Aksi",
        "Pelaku",
        "ID Transaksi",
        "Ringkasan Perubahan",
        "Detail Mentah (JSON)",
    ])

    for log in logs:
        summary = ""
        details_obj = {}
        if log.details:
            try:
                details_obj = json.loads(log.details) if isinstance(log.details, str) else log.details
            except Exception:
                details_obj = {}

        ent_type = getattr(log, "entity_type", "expense") or "expense"
        if log.action in ("UPDATE", "STATUS_CHANGE") and ent_type == "expense":
            ch = details_obj.get("changes") or {}
            diffs = [f"{k}: {v.get('old')} -> {v.get('new')}" for k, v in ch.items()]
            item_nm = details_obj.get("item_name") or ""
            summary = f"Item: {item_nm} | {', '.join(diffs)}" if diffs else f"Item: {item_nm}"
        elif log.action == "DELETE" and ent_type == "expense":
            d_exp = details_obj.get("deleted_expense") or {}
            summary = f"Dihapus: {d_exp.get('item_name', '-')} (Rp {float(d_exp.get('total_price', 0)):,.0f})"
        elif log.action == "CREATE" and ent_type == "expense":
            summary = f"Dibuat: {details_obj.get('item_name', '-')} (Rp {float(details_obj.get('total_price', 0)):,.0f})"
        elif log.action == "RESTORE":
            summary = f"Dipulihkan: {details_obj.get('item_name', '-')} (Rp {float(details_obj.get('total_price', 0)):,.0f})"
        elif log.action in ("TRANSFER_CREATE", "TRANSFER_UPDATE", "TRANSFER_DELETE"):
            if log.action == "TRANSFER_UPDATE":
                ch = details_obj.get("changes") or {}
                diffs = [f"{k}: {v.get('old')} -> {v.get('new')}" for k, v in ch.items()]
                summary = (
                    f"Ubah Transfer {details_obj.get('from_account_name', '-')} -> {details_obj.get('to_account_name', '-')} | "
                    f"{', '.join(diffs)}"
                )
            elif log.action == "TRANSFER_DELETE":
                d_tr = details_obj.get("deleted_transfer") or details_obj
                summary = (
                    f"Hapus Transfer {d_tr.get('from_account_name', '-')} -> {d_tr.get('to_account_name', '-')} "
                    f"(Rp {float(d_tr.get('amount', 0)):,.0f})"
                )
            else:
                summary = (
                    f"Transfer {details_obj.get('from_account_name', '-')} -> {details_obj.get('to_account_name', '-')} "
                    f"(Rp {float(details_obj.get('amount', 0)):,.0f})"
                )
        elif ent_type == "period_lock":
            summary = f"{log.action} periode {details_obj.get('period_label', '-')}"
        elif ent_type in (
            "accounting_entry",
            "loan",
            "employee_loan",
            "incoming",
            "incoming_payment",
            "prepaid",
            "inventory_opname",
            "journal_adjustment",
        ):
            label = (
                details_obj.get("entry_type")
                or details_obj.get("loan_name")
                or details_obj.get("employee_name")
                or details_obj.get("name")
                or details_obj.get("item_name")
                or details_obj.get("journal_no")
                or details_obj.get("receipt_no")
                or ent_type
            )
            amt_val = details_obj.get("amount") or details_obj.get("total_amount") or details_obj.get("principal_amount")
            if amt_val is not None:
                summary = f"[{ent_type}] {log.action}: {label} (Rp {float(amt_val):,.0f})"
            else:
                summary = f"[{ent_type}] {log.action}: {label}"
        else:
            summary = str(log.details or "")[:100]

        writer.writerow([
            log.id,
            log.created_at.strftime("%Y-%m-%d %H:%M:%S") if log.created_at else "-",
            ent_type,
            log.action,
            log.actor or "-",
            log.expense_id or getattr(log, "entity_id", None) or "-",
            summary,
            log.details or "-",
        ])

    csv_data = output.getvalue().encode("utf-8-sig")
    filename = f"log_aktivitas_belanja_{datetime.now().strftime('%Y%m%d_%H%M%S')}.csv"
    return Response(
        content=csv_data,
        media_type="text/csv",
        headers={"Content-Disposition": f"attachment; filename={filename}"},
    )


@router.post("/logs/{log_id}/restore", response_model=ExpenseResponse, dependencies=[Depends(require_admin_role)])
async def restore_expense_from_log_endpoint(
    log_id: int,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    """Pulihkan (undo delete) data belanja yang pernah dihapus berdasarkan ID ExpenseLog."""
    from app.services.expense_service import restore_deleted_expense
    actor = f"dashboard:{get_current_role(request)}"
    expense = await restore_deleted_expense(db, log_id, actor=actor)
    if not expense:
        raise HTTPException(
            status_code=400,
            detail="Gagal memulihkan pengeluaran. Log tidak ditemukan atau bukan merupakan log DELETE yang valid.",
        )
    await db.commit()
    refreshed = await get_expense_by_id(db, expense.id)
    return ExpenseResponse(**_to_response_dict(refreshed or expense))


@router.get("/{expense_id}/logs", response_model=list[ExpenseLogResponse])
async def list_expense_logs(
    expense_id: int,
    db: AsyncSession = Depends(get_db),
):
    """Ambil riwayat log aksi / perubahan khusus untuk satu transaksi belanja."""
    logs = await get_expense_logs(db, expense_id=expense_id)
    return [ExpenseLogResponse.model_validate(log) for log in logs]


@router.get("/{expense_id}", response_model=ExpenseResponse)
async def get_expense(
    expense_id: int,
    db: AsyncSession = Depends(get_db),
):
    expense = await get_expense_by_id(db, expense_id)
    if not expense:
        raise HTTPException(status_code=404, detail="Data pengeluaran tidak ditemukan")
    return ExpenseResponse(**_to_response_dict(expense))


@router.put("/{expense_id}", response_model=ExpenseResponse)
async def update_expense_endpoint(
    expense_id: int,
    payload: ExpenseUpdate,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    updates = payload.model_dump(exclude_unset=True)
    if not updates:
        expense = await get_expense_by_id(db, expense_id)
        if not expense:
            raise HTTPException(status_code=404, detail="Data pengeluaran tidak ditemukan")
        return ExpenseResponse(**_to_response_dict(expense))

    if "total_price" in updates and updates["total_price"] is not None:
        if float(updates["total_price"]) <= 0:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Nominal total pengeluaran tidak boleh Rp 0 atau minus.",
            )

    if "unit" in updates and updates["unit"] is not None:
        from app.services.master_data_service import get_valid_units, normalize_unit_to_master
        raw_u = str(updates["unit"]).strip()
        norm_u = await normalize_unit_to_master(db, raw_u)
        if not norm_u:
            valid_units = await get_valid_units(db)
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Satuan '{raw_u}' tidak sesuai data master yang terdaftar. Pilihan valid: {', '.join(valid_units)}",
            )
        updates["unit"] = norm_u

    role = get_current_role(request)
    if any(k.startswith("reimbursed_") for k in updates) and role != "admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Akses ditolak: Admin Input tidak memiliki izin untuk mengubah status atau detail pelunasan talangan.",
        )

    actor = f"dashboard:{role}"
    expense = await update_expense(db, expense_id, updates, actor=actor)
    if not expense:
        raise HTTPException(status_code=404, detail="Data pengeluaran tidak ditemukan")

    await db.commit()
    await db.refresh(expense)
    try:
        refresh_attrs = ["payments", "reimbursed_bank_account"]
        if expense.user_id:
            refresh_attrs.append("user")
        await db.refresh(expense, refresh_attrs)
    except Exception:
        pass
    return ExpenseResponse(**_to_response_dict(expense))


@router.post("/{expense_id}/confirm-unit", response_model=ExpenseResponse)
async def confirm_expense_unit_endpoint(
    expense_id: int,
    payload: ExpenseConfirmUnitRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    """Konfirmasi varian kemasan & satuan konversi untuk transaksi DRAFT_WARNING."""
    actor = f"dashboard:{get_current_role(request)}"
    expense = await confirm_expense_unit(
        db,
        expense_id,
        master_item_id=payload.master_item_id,
        packaging_id=payload.packaging_id,
        qty=payload.qty,
        unit=payload.unit,
        unit_price=payload.unit_price,
        retail_qty=payload.retail_qty,
        retail_unit=payload.retail_unit,
        base_qty=payload.base_qty,
        base_unit=payload.base_unit,
        actor=actor,
    )
    if not expense:
        raise HTTPException(status_code=404, detail="Data pengeluaran tidak ditemukan")

    await db.commit()
    await db.refresh(expense)
    if expense.user_id:
        try:
            await db.refresh(expense, ["user"])
        except Exception:
            pass
    return ExpenseResponse(**_to_response_dict(expense))


@router.delete("/{expense_id}", dependencies=[Depends(require_admin_role)])
async def delete_expense_endpoint(
    expense_id: int,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    actor = f"dashboard:{get_current_role(request)}"
    deleted = await delete_expense(db, expense_id, actor=actor)
    if not deleted:
        raise HTTPException(status_code=404, detail="Data pengeluaran tidak ditemukan")
    await db.commit()
    return {"ok": True, "message": "Pengeluaran berhasil dihapus"}
