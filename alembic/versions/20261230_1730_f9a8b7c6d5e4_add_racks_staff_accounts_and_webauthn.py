"""add racks staff accounts and webauthn

Revision ID: a1b2c3d4e5f6
Revises: e94f2a71c308
Create Date: 2026-12-30 17:30:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "f9a8b7c6d5e4"
down_revision: Union[str, None] = "e94f2a71c308"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "staff_accounts",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("staff_code", sa.String(length=50), nullable=False),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("role", sa.String(length=30), server_default=sa.text("'staff'"), nullable=False),
        sa.Column("pin_hash", sa.String(length=128), nullable=False),
        sa.Column("pin_salt", sa.String(length=32), nullable=False),
        sa.Column("is_active", sa.Boolean(), server_default=sa.text("true"), nullable=False),
        sa.Column("auth_source", sa.String(length=30), server_default=sa.text("'local'"), nullable=False),
        sa.Column("external_ref", sa.String(length=120), nullable=True),
        sa.Column("last_login_at", sa.DateTime(), nullable=True),
        sa.Column("created_at", sa.DateTime(), server_default=sa.text("CURRENT_TIMESTAMP"), nullable=False),
        sa.Column("updated_at", sa.DateTime(), server_default=sa.text("CURRENT_TIMESTAMP"), nullable=False),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_staff_accounts_staff_code", "staff_accounts", ["staff_code"], unique=True)
    op.create_index("ix_staff_accounts_role", "staff_accounts", ["role"], unique=False)
    op.create_index("ix_staff_accounts_is_active", "staff_accounts", ["is_active"], unique=False)
    op.create_index("ix_staff_accounts_external_ref", "staff_accounts", ["external_ref"], unique=False)

    op.create_table(
        "webauthn_credentials",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("staff_account_id", sa.Integer(), nullable=False),
        sa.Column("credential_id", sa.String(length=512), nullable=False),
        sa.Column("public_key", sa.Text(), nullable=False),
        sa.Column("sign_count", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("transports", sa.String(length=255), nullable=True),
        sa.Column("device_name", sa.String(length=120), server_default=sa.text("'Perangkat Staf'"), nullable=False),
        sa.Column("aaguid", sa.String(length=64), nullable=True),
        sa.Column("is_backed_up", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("created_at", sa.DateTime(), server_default=sa.text("CURRENT_TIMESTAMP"), nullable=False),
        sa.Column("last_used_at", sa.DateTime(), nullable=True),
        sa.Column("revoked_at", sa.DateTime(), nullable=True),
        sa.ForeignKeyConstraint(
            ["staff_account_id"],
            ["staff_accounts.id"],
            name="fk_webauthn_creds_staff_id",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_webauthn_credentials_staff_account_id", "webauthn_credentials", ["staff_account_id"], unique=False)
    op.create_index("ix_webauthn_credentials_credential_id", "webauthn_credentials", ["credential_id"], unique=True)
    op.create_index("ix_webauthn_credentials_revoked_at", "webauthn_credentials", ["revoked_at"], unique=False)

    op.create_table(
        "webauthn_challenges",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("challenge", sa.String(length=255), nullable=False),
        sa.Column("ceremony", sa.String(length=20), nullable=False),
        sa.Column("staff_account_id", sa.Integer(), nullable=True),
        sa.Column("expires_at", sa.DateTime(), nullable=False),
        sa.Column("used_at", sa.DateTime(), nullable=True),
        sa.Column("ip_address", sa.String(length=64), nullable=True),
        sa.Column("created_at", sa.DateTime(), server_default=sa.text("CURRENT_TIMESTAMP"), nullable=False),
        sa.ForeignKeyConstraint(
            ["staff_account_id"],
            ["staff_accounts.id"],
            name="fk_webauthn_challenges_staff_id",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_webauthn_challenges_challenge", "webauthn_challenges", ["challenge"], unique=True)
    op.create_index("ix_webauthn_challenges_staff_account_id", "webauthn_challenges", ["staff_account_id"], unique=False)
    op.create_index("ix_webauthn_challenges_expires_at", "webauthn_challenges", ["expires_at"], unique=False)

    op.create_table(
        "storage_racks",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("code", sa.String(length=50), nullable=False),
        sa.Column("name", sa.String(length=160), nullable=False),
        sa.Column("rack_type", sa.String(length=20), server_default=sa.text("'material'"), nullable=False),
        sa.Column("zone", sa.String(length=40), server_default=sa.text("'gudang'"), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("qr_token", sa.String(length=64), nullable=False),
        sa.Column("is_active", sa.Boolean(), server_default=sa.text("true"), nullable=False),
        sa.Column("created_at", sa.DateTime(), server_default=sa.text("CURRENT_TIMESTAMP"), nullable=False),
        sa.Column("updated_at", sa.DateTime(), server_default=sa.text("CURRENT_TIMESTAMP"), nullable=False),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_storage_racks_code", "storage_racks", ["code"], unique=True)
    op.create_index("ix_storage_racks_name", "storage_racks", ["name"], unique=False)
    op.create_index("ix_storage_racks_rack_type", "storage_racks", ["rack_type"], unique=False)
    op.create_index("ix_storage_racks_zone", "storage_racks", ["zone"], unique=False)
    op.create_index("ix_storage_racks_qr_token", "storage_racks", ["qr_token"], unique=True)
    op.create_index("ix_storage_racks_is_active", "storage_racks", ["is_active"], unique=False)

    op.create_table(
        "storage_rack_items",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("rack_id", sa.Integer(), nullable=False),
        sa.Column("item_kind", sa.String(length=20), server_default=sa.text("'master_item'"), nullable=False),
        sa.Column("master_item_id", sa.Integer(), nullable=True),
        sa.Column("storefront_sku_id", sa.Integer(), nullable=True),
        sa.Column("current_qty_base", sa.Numeric(precision=16, scale=4), server_default=sa.text("0"), nullable=False),
        sa.Column("min_qty", sa.Numeric(precision=16, scale=4), nullable=True),
        sa.Column("max_qty", sa.Numeric(precision=16, scale=4), nullable=True),
        sa.Column("tracking_mode", sa.String(length=20), server_default=sa.text("'bom_log'"), nullable=False),
        sa.Column("sort_order", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("is_active", sa.Boolean(), server_default=sa.text("true"), nullable=False),
        sa.Column("created_at", sa.DateTime(), server_default=sa.text("CURRENT_TIMESTAMP"), nullable=False),
        sa.Column("updated_at", sa.DateTime(), server_default=sa.text("CURRENT_TIMESTAMP"), nullable=False),
        sa.CheckConstraint(
            "(master_item_id IS NOT NULL AND storefront_sku_id IS NULL) OR "
            "(master_item_id IS NULL AND storefront_sku_id IS NOT NULL)",
            name="ck_storage_rack_items_single_ref",
        ),
        sa.ForeignKeyConstraint(
            ["master_item_id"],
            ["master_items.id"],
            name="fk_storage_rack_items_master_item_id",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["rack_id"],
            ["storage_racks.id"],
            name="fk_storage_rack_items_rack_id",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["storefront_sku_id"],
            ["storefront_skus.id"],
            name="fk_storage_rack_items_storefront_sku_id",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("rack_id", "master_item_id", name="uq_storage_rack_items_rack_master"),
        sa.UniqueConstraint("rack_id", "storefront_sku_id", name="uq_storage_rack_items_rack_sku"),
    )
    op.create_index("ix_storage_rack_items_rack_id", "storage_rack_items", ["rack_id"], unique=False)
    op.create_index("ix_storage_rack_items_item_kind", "storage_rack_items", ["item_kind"], unique=False)
    op.create_index("ix_storage_rack_items_master_item_id", "storage_rack_items", ["master_item_id"], unique=False)
    op.create_index("ix_storage_rack_items_storefront_sku_id", "storage_rack_items", ["storefront_sku_id"], unique=False)

    op.create_table(
        "rack_stock_movements",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("rack_id", sa.Integer(), nullable=False),
        sa.Column("rack_item_id", sa.Integer(), nullable=False),
        sa.Column("item_kind", sa.String(length=20), nullable=False),
        sa.Column("master_item_id", sa.Integer(), nullable=True),
        sa.Column("storefront_sku_id", sa.Integer(), nullable=True),
        sa.Column("action", sa.String(length=30), nullable=False),
        sa.Column("qty_input", sa.Numeric(precision=16, scale=4), nullable=False),
        sa.Column("unit_input", sa.String(length=50), nullable=False),
        sa.Column("qty_base_delta", sa.Numeric(precision=16, scale=4), nullable=False),
        sa.Column("balance_after_base", sa.Numeric(precision=16, scale=4), nullable=False),
        sa.Column("pair_rack_id", sa.Integer(), nullable=True),
        sa.Column("pair_movement_id", sa.Integer(), nullable=True),
        sa.Column("linked_inventory_movement_id", sa.Integer(), nullable=True),
        sa.Column("linked_storefront_opname_id", sa.Integer(), nullable=True),
        sa.Column("staff_account_id", sa.Integer(), nullable=True),
        sa.Column("actor", sa.String(length=100), server_default=sa.text("'system'"), nullable=False),
        sa.Column("actor_name", sa.String(length=120), nullable=True),
        sa.Column("auth_source", sa.String(length=30), server_default=sa.text("'dashboard'"), nullable=False),
        sa.Column("notes", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(), server_default=sa.text("CURRENT_TIMESTAMP"), nullable=False),
        sa.ForeignKeyConstraint(
            ["linked_inventory_movement_id"],
            ["inventory_movements.id"],
            name="fk_rack_movements_inv_movement_id",
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["linked_storefront_opname_id"],
            ["storefront_opname_sessions.id"],
            name="fk_rack_movements_sf_opname_id",
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["master_item_id"],
            ["master_items.id"],
            name="fk_rack_movements_master_item_id",
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["pair_movement_id"],
            ["rack_stock_movements.id"],
            name="fk_rack_movements_pair_movement_id",
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["pair_rack_id"],
            ["storage_racks.id"],
            name="fk_rack_movements_pair_rack_id",
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["rack_id"],
            ["storage_racks.id"],
            name="fk_rack_movements_rack_id",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["rack_item_id"],
            ["storage_rack_items.id"],
            name="fk_rack_movements_rack_item_id",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["staff_account_id"],
            ["staff_accounts.id"],
            name="fk_rack_movements_staff_account_id",
            ondelete="SET NULL",
        ),
        sa.ForeignKeyConstraint(
            ["storefront_sku_id"],
            ["storefront_skus.id"],
            name="fk_rack_movements_storefront_sku_id",
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_rack_stock_movements_rack_id", "rack_stock_movements", ["rack_id"], unique=False)
    op.create_index("ix_rack_stock_movements_rack_item_id", "rack_stock_movements", ["rack_item_id"], unique=False)
    op.create_index("ix_rack_stock_movements_master_item_id", "rack_stock_movements", ["master_item_id"], unique=False)
    op.create_index("ix_rack_stock_movements_storefront_sku_id", "rack_stock_movements", ["storefront_sku_id"], unique=False)
    op.create_index("ix_rack_stock_movements_action", "rack_stock_movements", ["action"], unique=False)
    op.create_index("ix_rack_stock_movements_staff_account_id", "rack_stock_movements", ["staff_account_id"], unique=False)
    op.create_index("ix_rack_stock_movements_created_at", "rack_stock_movements", ["created_at"], unique=False)
    op.create_index("ix_rack_movements_rack_created", "rack_stock_movements", ["rack_id", "created_at"], unique=False)


def downgrade() -> None:
    op.drop_index("ix_rack_movements_rack_created", table_name="rack_stock_movements")
    op.drop_index("ix_rack_stock_movements_created_at", table_name="rack_stock_movements")
    op.drop_index("ix_rack_stock_movements_staff_account_id", table_name="rack_stock_movements")
    op.drop_index("ix_rack_stock_movements_action", table_name="rack_stock_movements")
    op.drop_index("ix_rack_stock_movements_storefront_sku_id", table_name="rack_stock_movements")
    op.drop_index("ix_rack_stock_movements_master_item_id", table_name="rack_stock_movements")
    op.drop_index("ix_rack_stock_movements_rack_item_id", table_name="rack_stock_movements")
    op.drop_index("ix_rack_stock_movements_rack_id", table_name="rack_stock_movements")
    op.drop_table("rack_stock_movements")

    op.drop_index("ix_storage_rack_items_storefront_sku_id", table_name="storage_rack_items")
    op.drop_index("ix_storage_rack_items_master_item_id", table_name="storage_rack_items")
    op.drop_index("ix_storage_rack_items_item_kind", table_name="storage_rack_items")
    op.drop_index("ix_storage_rack_items_rack_id", table_name="storage_rack_items")
    op.drop_table("storage_rack_items")

    op.drop_index("ix_storage_racks_is_active", table_name="storage_racks")
    op.drop_index("ix_storage_racks_qr_token", table_name="storage_racks")
    op.drop_index("ix_storage_racks_zone", table_name="storage_racks")
    op.drop_index("ix_storage_racks_rack_type", table_name="storage_racks")
    op.drop_index("ix_storage_racks_name", table_name="storage_racks")
    op.drop_index("ix_storage_racks_code", table_name="storage_racks")
    op.drop_table("storage_racks")

    op.drop_index("ix_webauthn_challenges_expires_at", table_name="webauthn_challenges")
    op.drop_index("ix_webauthn_challenges_staff_account_id", table_name="webauthn_challenges")
    op.drop_index("ix_webauthn_challenges_challenge", table_name="webauthn_challenges")
    op.drop_table("webauthn_challenges")

    op.drop_index("ix_webauthn_credentials_revoked_at", table_name="webauthn_credentials")
    op.drop_index("ix_webauthn_credentials_credential_id", table_name="webauthn_credentials")
    op.drop_index("ix_webauthn_credentials_staff_account_id", table_name="webauthn_credentials")
    op.drop_table("webauthn_credentials")

    op.drop_index("ix_staff_accounts_external_ref", table_name="staff_accounts")
    op.drop_index("ix_staff_accounts_is_active", table_name="staff_accounts")
    op.drop_index("ix_staff_accounts_role", table_name="staff_accounts")
    op.drop_index("ix_staff_accounts_staff_code", table_name="staff_accounts")
    op.drop_table("staff_accounts")
