"""
app/services/production_catalog_service.py - Katalog Produksi, Sinkronisasi MenuProduct, dan Mapping Custom Cake.
"""
from __future__ import annotations

import re
from decimal import Decimal
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.menu_product import MenuIngredient, MenuProduct
from app.models.production import CustomCakeBaseMapping
from app.services.menu_product_service import (
    default_anon_prefix,
    generate_next_anonymous_code,
    get_existing_anonymous_codes,
)

# Ukuran standar Cake Stock (4 rasa utama: Coklat, Vanilla, Red Velvet, Mocca)
STANDARD_ROUND_SIZES: list[str] = [
    "Bogel (7 cm)",
    "12 cm pendek",
    "12 cm tinggi",
    "14 cm",
    "16 cm",
    "18 cm",
    "20 cm",
    "22 cm",
    "24 cm",
    "30 cm",
]

CAKE_STOCK_SPEC: dict[str, list[str]] = {
    "Coklat": STANDARD_ROUND_SIZES,
    "Vanilla": STANDARD_ROUND_SIZES[:-1],
    "Red Velvet": STANDARD_ROUND_SIZES[:-1],
    "Mocca": STANDARD_ROUND_SIZES[:-1],
    "Additional": [
        "Loyang 30x40",
        "Bogel Choco Moist (Petit Dubai)",
        "14 cm kotak",
        "Choco Moist kotak",
        "Loyang 40x60",
        "Loyang Donat",
        "Cupcake coklat",
        "Cupcake vanilla",
        "Lapis Surabaya",
        "Coklat 60 cm",
    ],
}

# Pemetaan jenis Cake Ready ke ukuran loyang base default
CAKE_READY_TYPE_TO_SIZE: dict[str, str] = {
    "bogel cake": "Bogel (7 cm)",
    "bouquet cake": "12 cm pendek",
    "lunch box cake": "12 cm pendek",
    "short mini cake": "12 cm pendek",
    "tall mini": "12 cm tinggi",
    "tall cake": "12 cm tinggi",
    "medium cake": "16 cm",
    "decoracake": "14 cm",
}

CAKE_READY_SKUS: list[tuple[str, str]] = [
    ("Bogel Cake", "Belgian Choco"),
    ("Bogel Cake", "Vanilla Cheese"),
    ("Bogel Cake", "Mocca Choco"),
    ("Bouquet Cake", "Belgian Choco"),
    ("Bouquet Cake", "Tiramisu Choco"),
    ("Bouquet Cake", "Red Velvet"),
    ("Bouquet Cake", "Strawberry Cheese"),
    ("Bouquet Cake", "Vanilla Cheese"),
    ("Bouquet Cake", "Mocca Choco"),
    ("Bouquet Cake", "Blackforest"),
    ("Lunch Box Cake", "Belgian Choco"),
    ("Lunch Box Cake", "Tiramisu Choco"),
    ("Lunch Box Cake", "Red Velvet"),
    ("Lunch Box Cake", "Strawberry Cheese"),
    ("Lunch Box Cake", "Vanilla Cheese"),
    ("Lunch Box Cake", "Mocca Choco"),
    ("Lunch Box Cake", "Blackforest"),
    ("Medium Cake", "Choco Berry"),
    ("Medium Cake", "Fresh Choco Chantily"),
    ("Medium Cake", "Tiramisu Choco"),
    ("Medium Cake", "Red Velvet"),
    ("Medium Cake", "Strawberry Cheese"),
    ("Medium Cake", "Vanilla Cheese"),
    ("Medium Cake", "Mocca Choco"),
    ("Medium Cake", "Blackforest"),
    ("Short Mini Cake", "Belgian Choco"),
    ("Short Mini Cake", "Tiramisu Choco"),
    ("Short Mini Cake", "Red Velvet"),
    ("Short Mini Cake", "Strawberry Fresh Cream"),
    ("Short Mini Cake", "Vanilla Cheese"),
    ("Short Mini Cake", "Mocca Choco"),
    ("Short Mini Cake", "Blackforest"),
    ("Tall Mini", "Strawberry Cheese"),
    ("Tall Mini", "Vanilla Cheese"),
    ("Tall Cake", "Belgian Choco"),
    ("Tall Cake", "Tiramisu Choco"),
    ("Tall Cake", "Red Velvet"),
    ("Tall Cake", "Strawberry Cheese"),
    ("Tall Cake", "Vanilla Cheese"),
    ("Tall Cake", "Mocca Choco"),
    ("Tall Cake", "Blackforest"),
    ("Decoracake", "Vanilla Cheese"),
    ("Decoracake", "Belgian Choco"),
]

BATCH_PASTRY_SPEC: list[dict[str, str | None]] = [
    # Dessert Box (Mini)
    {"category": "Dessert Box", "name": "Dessert Box - Banoffe", "flavor": "Banoffe", "size": "Mini"},
    {"category": "Dessert Box", "name": "Dessert Box - Belgian Choco", "flavor": "Belgian Choco", "size": "Mini"},
    {"category": "Dessert Box", "name": "Dessert Box - Blackforest", "flavor": "Blackforest", "size": "Mini"},
    {"category": "Dessert Box", "name": "Dessert Box - Classic Tiramisu", "flavor": "Classic tiramisu", "size": "Mini"},
    {"category": "Dessert Box", "name": "Dessert Box - Double Cheese", "flavor": "Double Cheese", "size": "Mini"},
    {"category": "Dessert Box", "name": "Dessert Box - Durian", "flavor": "Durian", "size": "Mini"},
    {"category": "Dessert Box", "name": "Dessert Box - Eclair Cake Matcha", "flavor": "Eclair cake matcha", "size": "Mini"},
    {"category": "Dessert Box", "name": "Dessert Box - Oreo Blueberry Cheese", "flavor": "Oreo blueberry cheese", "size": "Mini"},
    {"category": "Dessert Box", "name": "Dessert Box - Red Velvet", "flavor": "Red velvet", "size": "Mini"},
    {"category": "Dessert Box", "name": "Dessert Box - Strawberry Cheese", "flavor": "Strawberry Cheese", "size": "Mini"},
    {"category": "Dessert Box", "name": "Dessert Box - Tiramisu Choco", "flavor": "Tiramisu Choco", "size": "Mini"},
    # Soft Cookies (Regular)
    {"category": "Soft Cookies", "name": "Soft Cookies - Classic", "flavor": "Classic", "size": "Regular"},
    {"category": "Soft Cookies", "name": "Soft Cookies - Double Choco", "flavor": "Double Choco", "size": "Regular"},
    {"category": "Soft Cookies", "name": "Soft Cookies - Lotus", "flavor": "Lotus", "size": "Regular"},
    {"category": "Soft Cookies", "name": "Soft Cookies - Matcha", "flavor": "Matcha", "size": "Regular"},
    {"category": "Soft Cookies", "name": "Soft Cookies - Red Velvet", "flavor": "Red Velvet", "size": "Regular"},
    # Fudgy Brownie
    {"category": "Brownies", "name": "Brownies - Choco Cheese Reguler", "flavor": "Choco Cheese", "size": "Reguler"},
    {"category": "Brownies", "name": "Brownies - Pistachio Reguler", "flavor": "Pistachio", "size": "Reguler"},
    {"category": "Brownies", "name": "Brownies - Brownies Dubai Reguler", "flavor": "Brownies Dubai", "size": "Reguler"},
    {"category": "Brownies", "name": "Brownies - Choco Lotus Reguler", "flavor": "Choco Lotus", "size": "Reguler"},
    {"category": "Brownies", "name": "Brownies - Dark Choco Reguler", "flavor": "Dark Choco", "size": "Reguler"},
    {"category": "Brownies", "name": "Brownies - Lotus Cheese Reguler", "flavor": "Lotus Cheese", "size": "Reguler"},
    {"category": "Brownies", "name": "Brownies - Dark Choco Personal", "flavor": "Dark Choco", "size": "Personal"},
    {"category": "Brownies", "name": "Brownies - Choco Cheese Personal", "flavor": "Choco Cheese", "size": "Personal"},
    {"category": "Brownies", "name": "Brownies - Pistachio Personal", "flavor": "Pistachio", "size": "Personal"},
    {"category": "Brownies", "name": "Brownies - Brownies Dubai Personal", "flavor": "Brownies Dubai", "size": "Personal"},
    {"category": "Brownies", "name": "Brownies - Choco Lotus Personal", "flavor": "Choco Lotus", "size": "Personal"},
    {"category": "Brownies", "name": "Brownies - Lotus Cheese Personal", "flavor": "Lotus Cheese", "size": "Personal"},
    # Baked Cheese
    {"category": "Baked Cheese", "name": "Baked Cheese - Mini", "flavor": "Baked Cheese", "size": "Mini"},
    {"category": "Baked Cheese", "name": "Baked Cheese - Regular", "flavor": "Baked Cheese", "size": "Regular"},
    # Mille Crepes
    {"category": "Mille Crepes", "name": "Mille Crepes - Tiramisu", "flavor": "Tiramisu", "size": "Slice", "unit": "slice"},
    {"category": "Mille Crepes", "name": "Mille Crepes - Matcha", "flavor": "Matcha", "size": "Slice", "unit": "slice"},
    {"category": "Mille Crepes", "name": "Mille Crepes - Strawberry", "flavor": "Strawberry", "size": "Slice", "unit": "slice"},
    # Petite & Dubai
    {"category": "Petite", "name": "Petite - Matcha Orange", "flavor": "Matcha Orange", "size": "Regular"},
    {"category": "Petite", "name": "Petite - Lychee Rose", "flavor": "Lychee Rose", "size": "Regular"},
    {"category": "Petite", "name": "Petite - Choco Berry", "flavor": "Choco Berry", "size": "Regular"},
    {"category": "Petite", "name": "Petite - Strawberry Shortcake", "flavor": "Strawberry Shortcake", "size": "Regular"},
    {
        "category": "Petite",
        "name": "Petite - Petit Dubai",
        "flavor": "Petit Dubai",
        "size": "Regular",
        "sub_menu_name": "Cake Stock Additional - Bogel Choco Moist (Petit Dubai)",
    },
    {"category": "Petite", "name": "Petite - Dubai Chewy", "flavor": "Dubai Chewy", "size": "Regular"},
    {"category": "Petite", "name": "Petite - Dubai Chewy White", "flavor": "Dubai Chewy White", "size": "Regular"},
    {"category": "Dubai", "name": "Dubai - Dubai Cake", "flavor": "Dubai Cake", "size": "Regular"},
]

CUSTOM_CAKE_FLAVORS: list[str] = [
    "Belgian Choco",
    "Tiramisu Choco",
    "Vanilla Cheese",
    "Strawberry Cheese",
    "Red Velvet",
    "Black Forest",
    "Double Choco",
    "Mocca Choco Crunchy",
    "Lapis Surabaya",
    "Cupcake Coklat",
    "Cupcake Vanilla",
]

SIZE_ALIASES: dict[str, str] = {
    "7": "Bogel (7 cm)",
    "7cm": "Bogel (7 cm)",
    "7 cm": "Bogel (7 cm)",
    "bogel": "Bogel (7 cm)",
    "bogel 7cm": "Bogel (7 cm)",
    "bogel (7 cm)": "Bogel (7 cm)",
    "12 pendek": "12 cm pendek",
    "12cm pendek": "12 cm pendek",
    "12 cm pendek": "12 cm pendek",
    "12 tinggi": "12 cm tinggi",
    "12cm tinggi": "12 cm tinggi",
    "12 cm tinggi": "12 cm tinggi",
    "14": "14 cm",
    "14cm": "14 cm",
    "14 cm": "14 cm",
    "16": "16 cm",
    "16cm": "16 cm",
    "16 cm": "16 cm",
    "18": "18 cm",
    "18cm": "18 cm",
    "18 cm": "18 cm",
    "20": "20 cm",
    "20cm": "20 cm",
    "20 cm": "20 cm",
    "22": "22 cm",
    "22cm": "22 cm",
    "22 cm": "22 cm",
    "24": "24 cm",
    "24cm": "24 cm",
    "24 cm": "24 cm",
    "30": "30 cm",
    "30cm": "30 cm",
    "30 cm": "30 cm",
}


def normalize_token(raw: str | None) -> str:
    """Normalisasi teks untuk pencocokan nama produk, rasa, dan ukuran."""
    text = (raw or "").strip().lower()
    text = re.sub(r"\s+", " ", text)
    return text


def normalize_size_label(raw: str | None) -> str | None:
    """Standarkan label ukuran loyang ke penamaan kanonik Cake Stock."""
    cleaned = normalize_token(raw)
    if not cleaned:
        return None
    if cleaned in SIZE_ALIASES:
        return SIZE_ALIASES[cleaned]
    m = re.match(r"^(\d+)\s*cm$", cleaned)
    if m and m.group(1) in SIZE_ALIASES:
        return SIZE_ALIASES[m.group(1)]
    return (raw or "").strip()


def infer_base_sponge_flavor(flavor_name: str | None) -> str:
    """Tentukan rasa base sponge (Coklat/Vanilla/Red Velvet/Mocca) dari varian rasa kue."""
    low = normalize_token(flavor_name)
    if "red velvet" in low:
        return "Red Velvet"
    if "mocca" in low:
        return "Mocca"
    if any(k in low for k in ("vanilla", "strawberry", "cheese", "matcha", "durian", "lychee")):
        return "Vanilla"
    if any(k in low for k in ("choco", "coklat", "black forest", "blackforest", "tiramisu", "dubai")):
        return "Coklat"
    return "Coklat"


def cake_stock_menu_name(base_flavor: str, size_label: str) -> str:
    return f"Cake Stock {base_flavor} - {size_label}"


def cake_ready_menu_name(cake_type: str, flavor: str) -> str:
    return f"{cake_type} - {flavor}"


def resolve_ready_base_cake_spec(cake_type: str, flavor: str) -> tuple[str, str]:
    """Kembalikan (base_flavor, size_label) untuk kombinasi Cake Ready."""
    t_low = normalize_token(cake_type)
    size_label = CAKE_READY_TYPE_TO_SIZE.get(t_low, "14 cm")
    base_flavor = infer_base_sponge_flavor(flavor)
    return base_flavor, size_label


def _ensure_unique_anon(existing_codes: set[str], prefix: str) -> str:
    code = generate_next_anonymous_code(existing_codes, prefix=prefix)
    existing_codes.add(code)
    return code


async def sync_production_catalog(
    db: AsyncSession,
    *,
    attach_missing_base: bool = True,
) -> dict[str, Any]:
    """
    Sinkronisasi idempoten seluruh katalog produksi ke MenuProduct dan CustomCakeBaseMapping.
    Tidak menimpa harga jual/HPP manual pada menu yang sudah ada.
    """
    res = await db.execute(select(MenuProduct))
    existing_menus = res.scalars().all()
    by_name: dict[str, MenuProduct] = {
        normalize_token(m.name): m for m in existing_menus
    }
    existing_codes = await get_existing_anonymous_codes(db)

    created_menus = 0
    existing_count = len(existing_menus)
    linked_base_ingredients = 0

    async def _get_or_create_menu(
        *,
        name: str,
        category: str,
        product_group: str,
        item_type: str,
        is_sellable: bool,
        base_flavor: str | None,
        cake_size: str | None,
        unit: str = "Pcs",
    ) -> MenuProduct:
        nonlocal created_menus
        key = normalize_token(name)
        found = by_name.get(key)
        if found:
            changed = False
            if base_flavor and not found.base_flavor:
                found.base_flavor = base_flavor
                changed = True
            if cake_size and not found.cake_size:
                found.cake_size = cake_size
                changed = True
            if changed:
                await db.flush()
            return found

        anon = _ensure_unique_anon(existing_codes, default_anon_prefix(item_type))
        menu = MenuProduct(
            name=name,
            anonymous_name=anon,
            category=category,
            product_group=product_group,
            unit=unit,
            item_type=item_type,
            base_flavor=base_flavor,
            cake_size=cake_size,
            is_sellable=is_sellable,
            batch_yield_qty=1.0,
            batch_yield_unit=unit,
            hpp_mode="auto",
            is_active=True,
        )
        db.add(menu)
        await db.flush()
        by_name[key] = menu
        created_menus += 1
        return menu

    # 1. Cake Stock (item_type = prepared)
    cake_stock_map: dict[tuple[str, str], MenuProduct] = {}
    for base_flavor, sizes in CAKE_STOCK_SPEC.items():
        for sz in sizes:
            m_name = cake_stock_menu_name(base_flavor, sz)
            m = await _get_or_create_menu(
                name=m_name,
                category="Cake Stock",
                product_group=base_flavor,
                item_type="prepared",
                is_sellable=False,
                base_flavor=base_flavor,
                cake_size=sz,
            )
            cake_stock_map[(normalize_token(base_flavor), normalize_token(sz))] = m

    # 2. Cake Ready (item_type = finished) + link ke Cake Stock via MenuIngredient
    async def _attach_sub_menu_if_missing(parent: MenuProduct, sub: MenuProduct, qty: float = 1.0) -> None:
        nonlocal linked_base_ingredients
        if not attach_missing_base:
            return
        res_ing = await db.execute(
            select(MenuIngredient).where(
                MenuIngredient.menu_id == parent.id,
                MenuIngredient.sub_menu_id.is_not(None),
            )
        )
        if res_ing.scalars().first() is not None:
            return
        db.add(
            MenuIngredient(
                menu_id=parent.id,
                sub_menu_id=sub.id,
                cost_group="ingredient",
                ingredient_name=sub.name,
                qty=qty,
                unit=sub.unit or "Pcs",
                yield_factor=1.0,
            )
        )
        linked_base_ingredients += 1

    for cake_type, flavor in CAKE_READY_SKUS:
        base_flavor, size_label = resolve_ready_base_cake_spec(cake_type, flavor)
        parent = await _get_or_create_menu(
            name=cake_ready_menu_name(cake_type, flavor),
            category="Cake Ready",
            product_group=cake_type,
            item_type="finished",
            is_sellable=True,
            base_flavor=flavor,
            cake_size=size_label,
        )
        sub_menu = cake_stock_map.get(
            (normalize_token(base_flavor), normalize_token(size_label))
        )
        if sub_menu:
            await _attach_sub_menu_if_missing(parent, sub_menu, qty=1.0)

    # 3. Batch Pastry (Dessert Box, Soft Cookies, Brownies, Baked Cheese, Mille Crepes, Petite, Dubai)
    for item in BATCH_PASTRY_SPEC:
        parent = await _get_or_create_menu(
            name=str(item["name"]),
            category=str(item["category"]),
            product_group=str(item["category"]),
            item_type="finished",
            is_sellable=True,
            base_flavor=item.get("flavor"),
            cake_size=item.get("size"),
            unit=str(item.get("unit") or "Pcs"),
        )
        sub_name = item.get("sub_menu_name")
        if sub_name:
            sub_menu = by_name.get(normalize_token(sub_name))
            if sub_menu:
                await _attach_sub_menu_if_missing(parent, sub_menu, qty=1.0)

    # 4. Seed default CustomCakeBaseMapping
    res_map = await db.execute(select(CustomCakeBaseMapping))
    existing_mappings = {
        (normalize_token(row.custom_flavor), normalize_token(row.size_label)): row
        for row in res_map.scalars().all()
    }
    created_custom_mappings = 0

    async def _seed_custom(flavor: str, size_label: str, target_base: MenuProduct) -> None:
        nonlocal created_custom_mappings
        k = (normalize_token(flavor), normalize_token(size_label))
        if k in existing_mappings:
            return
        row = CustomCakeBaseMapping(
            custom_flavor=flavor,
            size_label=size_label,
            base_menu_product_id=target_base.id,
            qty_per_unit=Decimal("1.0"),
            is_active=True,
        )
        db.add(row)
        existing_mappings[k] = row
        created_custom_mappings += 1

    for custom_flavor in CUSTOM_CAKE_FLAVORS:
        low_f = normalize_token(custom_flavor)
        if low_f == "lapis surabaya":
            target = cake_stock_map.get(("additional", "lapis surabaya"))
            if target:
                await _seed_custom(custom_flavor, "Lapis Surabaya", target)
            continue
        if low_f == "cupcake coklat":
            target = cake_stock_map.get(("additional", "cupcake coklat"))
            if target:
                await _seed_custom(custom_flavor, "Cupcake", target)
            continue
        if low_f == "cupcake vanilla":
            target = cake_stock_map.get(("additional", "cupcake vanilla"))
            if target:
                await _seed_custom(custom_flavor, "Cupcake", target)
            continue

        base_flavor = infer_base_sponge_flavor(custom_flavor)
        for sz in STANDARD_ROUND_SIZES:
            target = cake_stock_map.get((normalize_token(base_flavor), normalize_token(sz)))
            if not target and sz == "30 cm":
                # Fallback 30 cm ke Coklat 30 cm jika rasa lain belum punya loyang 30 cm terpisah
                target = cake_stock_map.get(("coklat", "30 cm"))
            if target:
                await _seed_custom(custom_flavor, sz, target)

    await db.flush()
    from app.services.storefront_opname_service import reconcile_storefront_sku_menu_links

    reconcile_res = await reconcile_storefront_sku_menu_links(db, ensure_catalog=False)
    return {
        "created_menus": created_menus,
        "existing_menus": existing_count,
        "linked_base_ingredients": linked_base_ingredients,
        "created_custom_mappings": created_custom_mappings,
        "reconciled_storefront_skus": reconcile_res["linked"],
    }


def serialize_custom_mapping(row: CustomCakeBaseMapping) -> dict[str, Any]:
    base_menu = getattr(row, "base_menu_product", None)
    return {
        "id": row.id,
        "custom_flavor": row.custom_flavor,
        "size_label": row.size_label,
        "base_menu_product_id": row.base_menu_product_id,
        "base_menu_name": base_menu.name if base_menu else None,
        "base_flavor": base_menu.base_flavor if base_menu else None,
        "base_cake_size": base_menu.cake_size if base_menu else None,
        "qty_per_unit": float(row.qty_per_unit or 1.0),
        "is_active": bool(row.is_active),
        "created_at": row.created_at.isoformat() if row.created_at else None,
        "updated_at": row.updated_at.isoformat() if row.updated_at else None,
    }


async def list_custom_mappings(
    db: AsyncSession,
    *,
    active_only: bool = False,
) -> list[dict[str, Any]]:
    stmt = select(CustomCakeBaseMapping).order_by(
        CustomCakeBaseMapping.custom_flavor.asc(),
        CustomCakeBaseMapping.size_label.asc(),
    )
    if active_only:
        stmt = stmt.where(CustomCakeBaseMapping.is_active.is_(True))
    res = await db.execute(stmt)
    return [serialize_custom_mapping(r) for r in res.scalars().all()]


async def upsert_custom_mapping(
    db: AsyncSession,
    *,
    custom_flavor: str,
    size_label: str,
    base_menu_product_id: int,
    qty_per_unit: float = 1.0,
    is_active: bool = True,
    mapping_id: int | None = None,
) -> dict[str, Any]:
    clean_flavor = custom_flavor.strip()
    clean_size = normalize_size_label(size_label) or size_label.strip()
    if not clean_flavor or not clean_size:
        raise ValueError("Rasa custom dan ukuran wajib diisi.")
    if qty_per_unit <= 0:
        raise ValueError("Qty pemakaian base cake per unit harus lebih dari 0.")

    base_menu = await db.get(MenuProduct, base_menu_product_id)
    if not base_menu:
        raise ValueError("Menu base cake tujuan tidak ditemukan.")

    row: CustomCakeBaseMapping | None = None
    if mapping_id is not None:
        row = await db.get(CustomCakeBaseMapping, mapping_id)
        if not row:
            raise ValueError("Mapping custom cake tidak ditemukan.")
    else:
        res = await db.execute(
            select(CustomCakeBaseMapping).where(
                CustomCakeBaseMapping.custom_flavor.ilike(clean_flavor),
                CustomCakeBaseMapping.size_label.ilike(clean_size),
            )
        )
        row = res.scalar_one_or_none()

    if row:
        row.custom_flavor = clean_flavor
        row.size_label = clean_size
        row.base_menu_product_id = base_menu_product_id
        row.qty_per_unit = Decimal(str(qty_per_unit))
        row.is_active = bool(is_active)
    else:
        row = CustomCakeBaseMapping(
            custom_flavor=clean_flavor,
            size_label=clean_size,
            base_menu_product_id=base_menu_product_id,
            qty_per_unit=Decimal(str(qty_per_unit)),
            is_active=bool(is_active),
        )
        db.add(row)

    await db.flush()
    await db.refresh(row)
    return serialize_custom_mapping(row)


async def delete_custom_mapping(db: AsyncSession, mapping_id: int) -> bool:
    row = await db.get(CustomCakeBaseMapping, mapping_id)
    if not row:
        return False
    await db.delete(row)
    await db.flush()
    return True


async def list_production_catalog(db: AsyncSession) -> dict[str, Any]:
    """Ambil katalog ringan produk produksi (tanpa data harga/HPP sensitif) untuk form input."""
    from app.models.storefront_opname import StorefrontSku

    res = await db.execute(
        select(MenuProduct)
        .where(MenuProduct.is_active.is_(True))
        .order_by(MenuProduct.category.asc(), MenuProduct.name.asc())
    )
    menus = res.scalars().all()
    sku_rows = (
        await db.execute(
            select(StorefrontSku).where(
                StorefrontSku.menu_product_id.is_not(None),
                StorefrontSku.is_active.is_(True),
            )
        )
    ).scalars().all()
    sku_by_menu_id = {int(s.menu_product_id): s for s in sku_rows if s.menu_product_id is not None}

    items = []
    for m in menus:
        linked_sku = sku_by_menu_id.get(m.id)
        items.append(
            {
                "id": m.id,
                "name": m.name,
                "category": m.category,
                "product_group": m.product_group,
                "item_type": m.item_type,
                "base_flavor": m.base_flavor,
                "cake_size": m.cake_size,
                "unit": m.unit,
                "has_base_sub_menu": any(ing.sub_menu_id is not None for ing in (m.ingredients or [])),
                "storefront_sku_id": linked_sku.id if linked_sku else None,
                "storefront_sku_code": linked_sku.code if linked_sku else None,
                "storefront_sku_name": linked_sku.name if linked_sku else None,
            }
        )
    mappings = await list_custom_mappings(db, active_only=True)
    return {
        "items": items,
        "custom_flavors": CUSTOM_CAKE_FLAVORS,
        "standard_sizes": STANDARD_ROUND_SIZES,
        "custom_mappings": mappings,
    }
