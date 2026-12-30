"""
app/api/bank_transfers.py — REST API for Transfer Antar Rekening (Setor Tunai, Pencairan Platform, Pemindahan Dana)
"""
from datetime import date, datetime
from typing import Optional
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.database.connection import get_db
from app.api.deps import get_current_role, require_admin_role, require_roles
from app.api.schemas import ExpenseLogResponse
from app.services.bank_transfer_service import (
    create_bank_transfer,
    delete_bank_transfer,
    get_bank_transfer_logs,
    list_bank_transfers,
    serialize_bank_transfer,
    update_bank_transfer,
)

router = APIRouter(
    prefix="/bank-transfers",
    tags=["bank-transfers"],
    dependencies=[Depends(require_roles("admin", "accountant", "admin_input"))],
)


class BankTransferCreate(BaseModel):
    transfer_date: Optional[date] = None
    transferred_at: Optional[datetime | str] = None
    from_account_id: int
    to_account_id: int
    amount: float = Field(..., gt=0)
    admin_fee: float = Field(0.0, ge=0)
    transfer_type: str = Field("antar_rekening", pattern="^(setor_tunai|pencairan_platform|antar_rekening)$")
    reference_no: Optional[str] = Field(None, max_length=80)
    transferred_by: Optional[str] = Field(None, max_length=120)
    proof_url: Optional[str] = None
    proof_name: Optional[str] = Field(None, max_length=255)
    notes: Optional[str] = None


class BankTransferUpdate(BaseModel):
    transfer_date: Optional[date] = None
    transferred_at: Optional[datetime | str] = None
    from_account_id: Optional[int] = None
    to_account_id: Optional[int] = None
    amount: Optional[float] = Field(None, gt=0)
    admin_fee: Optional[float] = Field(None, ge=0)
    transfer_type: Optional[str] = Field(None, pattern="^(setor_tunai|pencairan_platform|antar_rekening)$")
    reference_no: Optional[str] = Field(None, max_length=80)
    transferred_by: Optional[str] = Field(None, max_length=120)
    proof_url: Optional[str] = None
    proof_name: Optional[str] = Field(None, max_length=255)
    notes: Optional[str] = None


@router.get("")
async def api_list_bank_transfers(
    start_date: Optional[date] = Query(None),
    end_date: Optional[date] = Query(None),
    account_id: Optional[int] = Query(None),
    db: AsyncSession = Depends(get_db),
):
    rows = await list_bank_transfers(
        db,
        start_date=start_date,
        end_date=end_date,
        account_id=account_id,
    )
    return {"ok": True, "transfers": [serialize_bank_transfer(t) for t in rows]}


@router.get("/logs", response_model=list[ExpenseLogResponse])
async def api_list_bank_transfer_logs(
    limit: int = Query(100, ge=1, le=200),
    db: AsyncSession = Depends(get_db),
):
    """Ambil log riwayat pembuatan, perubahan, dan penghapusan mutasi transfer antar rekening."""
    logs = await get_bank_transfer_logs(db, limit=limit)
    return [ExpenseLogResponse.model_validate(log) for log in logs]


@router.get("/{transfer_id}/logs", response_model=list[ExpenseLogResponse])
async def api_get_bank_transfer_logs(
    transfer_id: int,
    db: AsyncSession = Depends(get_db),
):
    """Ambil log riwayat perubahan untuk satu mutasi transfer antar rekening."""
    logs = await get_bank_transfer_logs(db, transfer_id=transfer_id)
    return [ExpenseLogResponse.model_validate(log) for log in logs]


@router.post("", status_code=status.HTTP_201_CREATED)
async def api_create_bank_transfer(
    payload: BankTransferCreate,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    actor = f"dashboard:{get_current_role(request)}"
    tr = await create_bank_transfer(db, payload.model_dump(), actor=actor)
    await db.commit()
    await db.refresh(tr)
    return {"ok": True, "transfer": serialize_bank_transfer(tr)}


@router.put("/{transfer_id}")
async def api_update_bank_transfer(
    transfer_id: int,
    payload: BankTransferUpdate,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    updates = payload.model_dump(exclude_unset=True)
    actor = f"dashboard:{get_current_role(request)}"
    tr = await update_bank_transfer(db, transfer_id, updates, actor=actor)
    await db.commit()
    await db.refresh(tr)
    return {"ok": True, "transfer": serialize_bank_transfer(tr)}


@router.delete("/{transfer_id}", dependencies=[Depends(require_admin_role)])
async def api_delete_bank_transfer(
    transfer_id: int,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    actor = f"dashboard:{get_current_role(request)}"
    deleted = await delete_bank_transfer(db, transfer_id, actor=actor)
    if not deleted:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Data transfer tidak ditemukan.")
    await db.commit()
    return {"ok": True}
