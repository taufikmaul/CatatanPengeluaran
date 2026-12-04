"""
app/services/incoming_payment_service.py — Layanan Piutang Usaha, DP Pre-Order, Pelunasan & Refund Penjualan
"""
from __future__ import annotations

from datetime import date, datetime
from decimal import Decimal
from typing import Any

from fastapi import HTTPException, status
from sqlalchemy import and_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.bank_account import BankAccount
from app.models.incoming_payment import IncomingPayment
from app.models.incoming_transaction import IncomingTransaction
from app.services.accounting_lock_service import ensure_period_open
from app.services.expense_service import record_expense_log
from app.utils.transfer_helpers import parse_transfer_datetime, validate_safe_proof_url


def serialize_incoming_payment(p: IncomingPayment) -> dict[str, Any]:
    return {
        "id": p.id,
        "incoming_transaction_id": p.incoming_transaction_id,
        "payment_type": p.payment_type,
        "amount": float(p.amount or 0),
        "payment_date": p.payment_date.isoformat() if p.payment_date else None,
        "paid_at": p.paid_at.isoformat() if p.paid_at else None,
        "pay_method": p.pay_method,
        "bank_account_id": p.bank_account_id,
        "bank_account_name": p.bank_account.name if getattr(p, "bank_account", None) else None,
        "reference_no": p.reference_no or "",
        "proof_url": p.proof_url or "",
        "proof_name": p.proof_name or "",
        "received_by": p.received_by or "",
        "notes": p.notes or "",
        "actor": p.actor or "system",
        "created_at": p.created_at.isoformat() if p.created_at else None,
    }


async def _resolve_bank_account(
    db: AsyncSession,
    bank_account_id: int | None,
    fallback_id: int | None = None,
) -> tuple[int | None, str | None]:
    target_id = bank_account_id if bank_account_id is not None else fallback_id
    if target_id is not None:
        acc = await db.get(BankAccount, int(target_id))
        if not acc:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail=f"Rekening #{target_id} tidak ditemukan.",
            )
        return acc.id, acc.name
    res = await db.execute(
        select(BankAccount)
        .where(BankAccount.is_active == True)  # noqa: E712
        .order_by(BankAccount.is_default.desc(), BankAccount.sort_order.asc(), BankAccount.id.asc())
        .limit(1)
    )
    acc = res.scalar_one_or_none()
    return (acc.id, acc.name) if acc else (None, None)


async def get_incoming_payments(
    db: AsyncSession,
    tx_id: int,
) -> list[IncomingPayment]:
    res = await db.execute(
        select(IncomingPayment)
        .where(IncomingPayment.incoming_transaction_id == tx_id)
        .order_by(IncomingPayment.payment_date.asc(), IncomingPayment.id.asc())
    )
    return list(res.scalars().all())


async def recalculate_incoming_tx_payments(
    db: AsyncSession,
    tx: IncomingTransaction,
) -> IncomingTransaction:
    payments = await get_incoming_payments(db, tx.id)
    positive_sum = round(
        sum(float(p.amount or 0) for p in payments if p.payment_type != "refund"), 2
    )
    refund_sum = round(
        sum(float(p.amount or 0) for p in payments if p.payment_type == "refund"), 2
    )

    if tx.status in ("void", "cancelled"):
        return tx

    if positive_sum > 0:
        net_paid = max(0.0, round(positive_sum - refund_sum, 2))
        tx.paid_amount = min(float(tx.net_received or 0), net_paid) if net_paid > 0 else 0.0
        if net_paid >= float(tx.net_received or 0) - 0.01 and float(tx.net_received or 0) > 0:
            tx.status = "paid"
        elif net_paid > 0:
            tx.status = "dp"
        else:
            tx.status = "receivable"
    else:
        # Tidak ada termin dp/installment; jika transaksi langsung berstatus paid lalu ada refund parsial
        if tx.status == "paid":
            tx.paid_amount = max(0.0, round(float(tx.net_received or 0) - refund_sum, 2))
        else:
            tx.paid_amount = 0.0

    await db.flush()
    return tx


async def record_incoming_payment(
    db: AsyncSession,
    tx_id: int,
    data: dict[str, Any],
    *,
    actor: str = "system",
) -> tuple[IncomingTransaction, IncomingPayment]:
    tx = await db.get(IncomingTransaction, tx_id)
    if not tx:
        raise HTTPException(status_code=404, detail="Transaksi masuk tidak ditemukan.")
    if tx.status in ("void", "cancelled"):
        raise HTTPException(
            status_code=400,
            detail="Transaksi berstatus void/cancelled tidak dapat menerima pembayaran atau refund.",
        )

    raw_dt = data.get("paid_at")
    raw_date = data.get("payment_date")
    if raw_dt is not None and str(raw_dt).strip() != "":
        dt_val = parse_transfer_datetime(raw_dt)
        p_date = dt_val.date()
    elif raw_date is not None:
        p_date = raw_date if isinstance(raw_date, date) else date.fromisoformat(str(raw_date)[:10])
        dt_val = parse_transfer_datetime(None, fallback_date=p_date)
    else:
        dt_val = parse_transfer_datetime(None)
        p_date = dt_val.date()

    await ensure_period_open(db, p_date)

    p_type = str(data.get("payment_type") or "dp").strip().lower()
    if p_type not in ("dp", "installment", "settlement", "refund"):
        raise HTTPException(status_code=400, detail="payment_type harus dp, installment, settlement, atau refund.")

    amt = Decimal(str(round(float(data["amount"]), 2)))
    if amt <= Decimal("0"):
        raise HTTPException(status_code=400, detail="Nominal pembayaran harus lebih besar dari 0.")

    existing_payments = await get_incoming_payments(db, tx.id)
    has_pos_payments = any(p.payment_type != "refund" for p in existing_payments)
    refund_sum = round(sum(float(p.amount or 0) for p in existing_payments if p.payment_type == "refund"), 2)

    if p_type == "refund":
        if has_pos_payments or tx.status != "paid":
            refundable = max(0.0, float(tx.paid_amount or 0))
        else:
            refundable = max(0.0, round(float(tx.net_received or 0) - refund_sum, 2))
        if float(amt) > refundable + 0.01:
            raise HTTPException(
                status_code=400,
                detail=f"Nominal refund (Rp {float(amt):,.0f}) melebihi dana diterima (Rp {refundable:,.0f}).",
            )
    else:
        if tx.status == "paid":
            raise HTTPException(status_code=400, detail="Transaksi ini sudah Lunas.")
        remaining = max(0.0, round(float(tx.net_received or 0) - float(tx.paid_amount or 0), 2))
        if float(amt) > remaining + 0.01:
            raise HTTPException(
                status_code=400,
                detail=f"Nominal pembayaran (Rp {float(amt):,.0f}) melebihi sisa piutang (Rp {remaining:,.0f}).",
            )

    acc_id, acc_name = await _resolve_bank_account(db, data.get("bank_account_id"), tx.bank_account_id)
    safe_proof = validate_safe_proof_url(data.get("proof_url"))
    clean_proof_name = (data.get("proof_name") or "").strip() or None
    if not safe_proof:
        clean_proof_name = None

    payment = IncomingPayment(
        incoming_transaction_id=tx.id,
        payment_type=p_type,
        amount=amt,
        payment_date=p_date,
        paid_at=dt_val,
        pay_method=(data.get("pay_method") or tx.payment_method or "Transfer").strip(),
        bank_account_id=acc_id,
        reference_no=(data.get("reference_no") or "").strip() or None,
        proof_url=safe_proof,
        proof_name=clean_proof_name,
        received_by=(data.get("received_by") or "").strip() or None,
        notes=(data.get("notes") or "").strip() or None,
        actor=actor,
    )
    db.add(payment)
    await db.flush()

    await recalculate_incoming_tx_payments(db, tx)

    await record_expense_log(
        db,
        expense_id=None,
        entity_type="incoming",
        entity_id=tx.id,
        action="INCOMING_REFUND" if p_type == "refund" else "INCOMING_PAYMENT",
        actor=actor,
        details={
            "incoming_transaction_id": tx.id,
            "receipt_no": tx.receipt_no or tx.order_no or f"#{tx.id}",
            "customer_name": tx.customer_name,
            "payment_id": payment.id,
            "payment_type": p_type,
            "payment_date": payment.payment_date.isoformat(),
            "amount": float(payment.amount),
            "bank_account_id": acc_id,
            "bank_account_name": acc_name,
            "reference_no": payment.reference_no,
            "proof_url": payment.proof_url,
            "new_status": tx.status,
            "paid_amount": float(tx.paid_amount or 0),
        },
    )
    await db.flush()

    res = await db.execute(select(IncomingTransaction).where(IncomingTransaction.id == tx.id))
    fresh_tx = res.scalar_one_or_none() or tx
    return fresh_tx, payment


async def delete_incoming_payment(
    db: AsyncSession,
    tx_id: int,
    payment_id: int,
    *,
    actor: str = "system",
) -> IncomingTransaction:
    tx = await db.get(IncomingTransaction, tx_id)
    if not tx:
        raise HTTPException(status_code=404, detail="Transaksi masuk tidak ditemukan.")
    payment = await db.get(IncomingPayment, payment_id)
    if not payment or payment.incoming_transaction_id != tx_id:
        raise HTTPException(status_code=404, detail="Riwayat pembayaran masuk tidak ditemukan.")

    await ensure_period_open(db, payment.payment_date)

    await record_expense_log(
        db,
        expense_id=None,
        entity_type="incoming",
        entity_id=tx.id,
        action="INCOMING_PAYMENT_DELETE",
        actor=actor,
        details={
            "incoming_transaction_id": tx.id,
            "receipt_no": tx.receipt_no or tx.order_no or f"#{tx.id}",
            "payment_id": payment.id,
            "payment_type": payment.payment_type,
            "payment_date": payment.payment_date.isoformat(),
            "amount": float(payment.amount),
        },
    )
    await db.delete(payment)
    await db.flush()

    await recalculate_incoming_tx_payments(db, tx)
    res = await db.execute(select(IncomingTransaction).where(IncomingTransaction.id == tx.id))
    return res.scalar_one_or_none() or tx


async def get_incoming_receivables_aging(
    db: AsyncSession,
    *,
    as_of_date: date | None = None,
) -> dict[str, Any]:
    ref_date = as_of_date or date.today()
    res = await db.execute(
        select(IncomingTransaction)
        .where(IncomingTransaction.status.in_(["dp", "receivable"]))
        .order_by(IncomingTransaction.due_date.asc(), IncomingTransaction.transaction_date.asc())
    )
    rows = list(res.scalars().all())

    buckets = {
        "not_due": 0.0,
        "1_7_days": 0.0,
        "8_30_days": 0.0,
        "over_30_days": 0.0,
    }
    items: list[dict[str, Any]] = []
    total_receivable = 0.0
    total_customer_dp_held = 0.0

    for tx in rows:
        net_val = float(tx.net_received or 0.0)
        paid_val = float(tx.paid_amount or 0.0)
        rem = max(0.0, round(net_val - paid_val, 2))
        if rem <= 0:
            continue

        total_receivable += rem
        if tx.status == "dp":
            total_customer_dp_held += paid_val

        due = tx.due_date or tx.transaction_date
        days_overdue = max(0, (ref_date - due).days) if due else 0
        if days_overdue <= 0:
            bucket = "Belum Jatuh Tempo"
            buckets["not_due"] += rem
        elif days_overdue <= 7:
            bucket = "1-7 Hari"
            buckets["1_7_days"] += rem
        elif days_overdue <= 30:
            bucket = "8-30 Hari"
            buckets["8_30_days"] += rem
        else:
            bucket = ">30 Hari"
            buckets["over_30_days"] += rem

        items.append({
            "id": tx.id,
            "receipt_no": tx.receipt_no or tx.order_no or f"#{tx.id}",
            "customer_name": tx.customer_name or "Pelanggan Umum",
            "customer_phone": tx.customer_phone or "",
            "order_type": tx.order_type,
            "transaction_date": tx.transaction_date.isoformat() if tx.transaction_date else None,
            "due_date": tx.due_date.isoformat() if tx.due_date else None,
            "delivery_date": tx.delivery_date.isoformat() if tx.delivery_date else None,
            "status": tx.status,
            "net_received": net_val,
            "paid_amount": paid_val,
            "remaining_amount": rem,
            "days_overdue": days_overdue,
            "aging_bucket": bucket,
        })

    return {
        "ok": True,
        "as_of_date": ref_date.isoformat(),
        "total_receivable": round(total_receivable, 2),
        "total_customer_dp": round(total_customer_dp_held, 2),
        "count": len(items),
        "buckets": {k: round(v, 2) for k, v in buckets.items()},
        "items": items,
    }
