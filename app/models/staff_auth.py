"""
app/models/staff_auth.py — Akun staf individual, kredensial passkey WebAuthn (sidik jari/FaceID), dan challenge ceremony.
"""
from __future__ import annotations

from datetime import datetime, timezone

from sqlalchemy import (
    BigInteger,
    Boolean,
    DateTime,
    ForeignKey,
    Integer,
    String,
    Text,
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database.connection import Base


def _utcnow_naive() -> datetime:
    """UTC naive timestamp kompatibel dengan kolom DateTime eksisting."""
    return datetime.now(timezone.utc).replace(tzinfo=None)


class StaffAccount(Base):
    """Akun staf individual untuk login PIN fallback & WebAuthn passkey serta kesiapan SSO Yuk Damel."""

    __tablename__ = "staff_accounts"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    staff_code: Mapped[str] = mapped_column(String(50), unique=True, nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    role: Mapped[str] = mapped_column(
        String(30), nullable=False, default="staff", server_default=text("'staff'"), index=True
    )
    pin_hash: Mapped[str] = mapped_column(String(128), nullable=False)
    pin_salt: Mapped[str] = mapped_column(String(32), nullable=False)
    is_active: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=text("true"), index=True
    )
    auth_source: Mapped[str] = mapped_column(
        String(30), nullable=False, default="local", server_default=text("'local'")
    )
    external_ref: Mapped[str | None] = mapped_column(String(120), nullable=True, index=True)
    telegram_id: Mapped[int | None] = mapped_column(BigInteger, unique=True, nullable=True, index=True)
    telegram_username: Mapped[str | None] = mapped_column(String(100), nullable=True)
    telegram_link_token: Mapped[str | None] = mapped_column(String(64), unique=True, nullable=True, index=True)
    telegram_link_expires_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    telegram_linked_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    last_login_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, default=_utcnow_naive, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime,
        nullable=False,
        default=_utcnow_naive,
        onupdate=_utcnow_naive,
        server_default=func.now(),
    )

    credentials: Mapped[list["WebAuthnCredential"]] = relationship(
        "WebAuthnCredential",
        back_populates="staff_account",
        cascade="all, delete-orphan",
        order_by="WebAuthnCredential.created_at.desc()",
        lazy="selectin",
    )


class WebAuthnCredential(Base):
    """Kredensial passkey WebAuthn / FIDO2 milik akun staf (sidik jari, FaceID, atau device key)."""

    __tablename__ = "webauthn_credentials"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    staff_account_id: Mapped[int] = mapped_column(
        Integer,
        ForeignKey("staff_accounts.id", name="fk_webauthn_creds_staff_id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    credential_id: Mapped[str] = mapped_column(String(512), unique=True, nullable=False, index=True)
    public_key: Mapped[str] = mapped_column(Text, nullable=False)
    sign_count: Mapped[int] = mapped_column(
        Integer, nullable=False, default=0, server_default=text("0")
    )
    transports: Mapped[str | None] = mapped_column(String(255), nullable=True)
    device_name: Mapped[str] = mapped_column(
        String(120), nullable=False, default="Perangkat Staf", server_default=text("'Perangkat Staf'")
    )
    aaguid: Mapped[str | None] = mapped_column(String(64), nullable=True)
    is_backed_up: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=text("false")
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, default=_utcnow_naive, server_default=func.now()
    )
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True, index=True)

    staff_account: Mapped["StaffAccount"] = relationship(
        "StaffAccount", back_populates="credentials"
    )


class WebAuthnChallenge(Base):
    """Challenge sementara sekali pakai (TTL singkat) untuk ceremony registrasi & login WebAuthn."""

    __tablename__ = "webauthn_challenges"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    challenge: Mapped[str] = mapped_column(String(255), unique=True, nullable=False, index=True)
    ceremony: Mapped[str] = mapped_column(String(20), nullable=False)
    staff_account_id: Mapped[int | None] = mapped_column(
        Integer,
        ForeignKey("staff_accounts.id", name="fk_webauthn_challenges_staff_id", ondelete="CASCADE"),
        nullable=True,
        index=True,
    )
    expires_at: Mapped[datetime] = mapped_column(DateTime, nullable=False, index=True)
    used_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    ip_address: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, default=_utcnow_naive, server_default=func.now()
    )
