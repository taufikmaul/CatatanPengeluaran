"""
app/services/production_ai_service.py - Ekstraksi AI Multimodal (Teks, Voice Note, Foto Papan Tulis)
serta Pencocokan Katalog & Validasi Deterministik untuk Catatan Produksi.
"""
from __future__ import annotations

import json
import re
from datetime import date, timedelta
from decimal import Decimal
from typing import Any

import httpx
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models.menu_product import MenuProduct
from app.models.production import ProductionEntry
from app.services.ai_error_log_service import (
    ai_operation_context,
    get_current_ai_operation,
    record_ai_error,
)
from app.services.production_catalog_service import (
    CUSTOM_CAKE_FLAVORS,
    SIZE_ALIASES,
    normalize_size_label,
    normalize_token,
)
from app.services.production_service import (
    _compute_ledger_plan_for_entry,
    _get_base_stock_balances,
    _load_custom_mapping_lookup,
    _load_menus_with_ingredients,
)

PRODUCTION_SYSTEM_PROMPT = """Anda adalah asisten dapur Historycake. Ekstrak laporan produksi harian kue dari teks, transkrip suara, atau foto catatan papan tulis dapur menjadi JSON terstruktur.

Aturan stream_type:
1. "cake_stock": baking sponge/base cake setengah jadi atau tambahan (Coklat, Vanilla, Red Velvet, Mocca, Additional: Bogel 7cm, 12 cm pendek, 12 cm tinggi, 14 cm, 16 cm, 18 cm, 20 cm, 22 cm, 24 cm, 30 cm, Loyang 30x40, Loyang Donat, Cupcake coklat, Cupcake vanilla, Lapis Surabaya, dll).
2. "cake_ready": kue jadi etalase bertipe Bogel Cake, Bouquet Cake, Lunch Box Cake, Medium Cake, Short Mini Cake, Tall Mini, Tall Cake, Decoracake + rasa (Belgian Choco, Tiramisu Choco, Vanilla Cheese, Strawberry Cheese, Red Velvet, Blackforest, Mocca Choco, Choco Berry, Strawberry Fresh Cream).
3. "custom": pesanan kue custom per rasa (Belgian Choco, Tiramisu Choco, Strawberry Cheese, Vanilla Cheese, Red Velvet, Black Forest, Double Choco, Mocca Choco Crunchy, Lapis Surabaya, Cupcake Coklat, Cupcake Vanilla) dan ukuran loyang jika disebut (12 pendek, 14cm, 16cm, 18cm, dst). Jika ukuran tidak disebut pada custom, isi size_label = null.
4. "batch_pastry": Dessert Box (Mini), Soft Cookies, Fudgy Brownie (Reguler/Personal), Baked Cheese (Mini/Regular), Petite (Matcha Orange, Lychee Rose, Choco Berry, Strawberry Shortcake, Petit Dubai, Dubai Chewy, Dubai Chewy White).

Aturan reject/rusak:
- Jika disebut bantat, gosong, pecah, rusak, gagal, pisahkan ke qty_reject (angka) dan reject_reason (teks singkat). Jika hanya menyebut layak jual, qty_reject = 0.

WAJIB keluarkan JSON saja tanpa markdown tambahan:
{
  "production_date": "YYYY-MM-DD atau null jika hari ini",
  "notes": "catatan umum atau null",
  "items": [
    {
      "stream_type": "cake_stock|cake_ready|custom|batch_pastry",
      "product_name": "nama produk lengkap jika jelas",
      "category": "opsional kategori",
      "flavor": "rasa/varian atau null",
      "size_label": "ukuran loyang/varian ukuran atau null",
      "qty_good": 10,
      "qty_reject": 0,
      "reject_reason": null,
      "notes": null
    }
  ]
}"""


def _extract_json_payload(raw_text: str) -> dict[str, Any]:
    match = re.search(r"\{[\s\S]*\}", raw_text or "")
    parsed = json.loads(match.group(0) if match else (raw_text or "{}"))
    if isinstance(parsed, list):
        return {"items": parsed}
    if not isinstance(parsed, dict):
        return {"items": []}
    if "items" not in parsed:
        parsed["items"] = []
    return parsed


def _can_use_live_ai() -> bool:
    key = (settings.sumopod_api_key or "").strip()
    if not key or key.startswith("sk-test"):
        return False
    return bool((settings.sumopod_url or "").strip())


async def _call_production_ai(messages: list[dict[str, Any]]) -> dict[str, Any]:
    operation = get_current_ai_operation("production_extract")
    payload = {
        "model": settings.sumopod_model,
        "messages": messages,
        "temperature": 0.1,
    }
    headers = settings.build_ai_headers(settings.sumopod_api_key, settings.sumopod_url)

    try:
        async with httpx.AsyncClient(timeout=60) as client:
            res = await client.post(settings.sumopod_url, json=payload, headers=headers)

        status_code = getattr(res, "status_code", None)
        if isinstance(status_code, int) and status_code >= 400:
            raw_text = getattr(res, "text", "") or ""
            await record_ai_error(
                provider="sumopod",
                operation=operation,
                error_type="http_error",
                error_message=f"HTTP {status_code} saat ekstraksi produksi",
                model_name=settings.sumopod_model,
                endpoint_url=settings.sumopod_url,
                status_code=status_code,
                details=raw_text[:1000],
            )
            return {"error": True, "message": f"HTTP {status_code}: gagal memanggil AI."}

        data = res.json()
        raw_content = data["choices"][0]["message"]["content"]
        parsed = _extract_json_payload(raw_content)
        return {"error": False, **parsed}
    except Exception as exc:
        await record_ai_error(
            provider="sumopod",
            operation=operation,
            error_type="runtime_error",
            error_message=str(exc),
            model_name=settings.sumopod_model,
            endpoint_url=settings.sumopod_url,
            details=f"{type(exc).__name__}: {exc}",
        )
        return {"error": True, "message": str(exc)}


def parse_production_text_heuristic(text: str) -> dict[str, Any]:
    """
    Parser deterministik berbasis aturan untuk teks catatan produksi berbahasa Indonesia.
    Digunakan sebagai fallback cepat saat API AI tidak aktif atau input berpola sederhana.
    """
    cleaned_text = re.sub(r"^/produksi\b[:\s]*", "", (text or "").strip(), flags=re.IGNORECASE)
    if not cleaned_text:
        return {"items": [], "notes": None, "production_date": None}

    segments = [s.strip() for s in re.split(r"[,\n;]+", cleaned_text) if s.strip()]
    items: list[dict[str, Any]] = []
    current_stream_hint: str | None = None
    current_flavor_hint: str | None = None

    for seg in segments:
        low = normalize_token(seg)

        # Deteksi konteks stream di awal klausa
        if any(k in low for k in ("cake stock", "cakestock", "base cake", "sponge", "baking")):
            current_stream_hint = "cake_stock"
        elif any(k in low for k in ("cake ready", "cakeready")):
            current_stream_hint = "cake_ready"
        elif re.search(r"\bcustom\b", low):
            current_stream_hint = "custom"
        elif any(
            k in low
            for k in ("dessert box", "soft cookies", "cookies", "brownies", "baked cheese", "petite", "dubai")
        ):
            current_stream_hint = "batch_pastry"

        # Ekstrak informasi reject pada klausa (contoh: "reject 2 bantat" / "bogel belgian 10 reject 1")
        reject_qty = 0.0
        reject_reason = None
        rej_match = re.search(
            r"\b(?:reject|rusak|bantat|gosong|gagal)\s+(\d+(?:[.,]\d+)?)\s*([a-zA-Z\s]*)$",
            low,
        )
        work_seg = low
        if rej_match:
            reject_qty = float(rej_match.group(1).replace(",", "."))
            tail_reason = (rej_match.group(2) or "").strip()
            reject_reason = tail_reason.title() if tail_reason else "Rusak / Gagal"
            work_seg = low[: rej_match.start()].strip()
        elif items and re.match(r"^(?:reject|rusak|bantat|gosong|gagal)\s+(\d+)", low):
            m_only_rej = re.match(r"^([a-z]+)\s+(\d+(?:[.,]\d+)?)\s*(.*)$", low)
            if m_only_rej:
                items[-1]["qty_reject"] = float(m_only_rej.group(2).replace(",", "."))
                reason_txt = (m_only_rej.group(3) or m_only_rej.group(1)).strip()
                items[-1]["reject_reason"] = reason_txt.title()
            continue

        # Ambil qty good di akhir klausa (e.g. "bogel belgian 10 pcs" atau "12 pendek 26")
        qty_match = re.search(r"(\d+(?:[.,]\d+)?)\s*(?:pcs|pc|buah|box|loyang)?\s*$", work_seg)
        if not qty_match:
            continue
        qty_good = float(qty_match.group(1).replace(",", "."))
        body = work_seg[: qty_match.start()].strip()
        body_clean = re.sub(
            r"^(?:produksi\s+hari\s+ini|hari\s+ini|cake\s*stock|cake\s*ready|base\s*cake)\s*",
            "",
            body,
        ).strip()
        if not body_clean and current_flavor_hint:
            body_clean = current_flavor_hint

        # Deteksi size jika ada
        found_size: str | None = None
        size_patterns = [
            r"\b(12\s*cm\s*pendek|12\s*pendek)\b",
            r"\b(12\s*cm\s*tinggi|12\s*tinggi)\b",
            r"\b(bogel\s*(?:\(\s*7\s*cm\s*\)|7\s*cm)?)\b",
            r"\b(\d{2}\s*cm)\b",
            r"\b(loyang\s*30x40|loyang\s*40x60|loyang\s*donat|14\s*cm\s*kotak)\b",
            r"\b(reguler|regular|personal|mini)\b",
        ]
        for sp in size_patterns:
            sm = re.search(sp, body_clean)
            if sm:
                found_size = normalize_size_label(sm.group(1))
                break

        # Deteksi base flavor untuk cake_stock
        flavor_guess = None
        for fl in ("red velvet", "coklat", "chocolate", "vanilla", "mocca", "additional"):
            if fl in body_clean:
                flavor_guess = "Coklat" if fl == "chocolate" else fl.title()
                current_flavor_hint = flavor_guess
                break

        stream = current_stream_hint or "cake_ready"
        if re.search(r"\bcustom\b", body_clean) or current_stream_hint == "custom":
            stream = "custom"
            body_clean = re.sub(r"\bcustom\b", "", body_clean).strip()
            if found_size:
                body_clean_flavor = re.sub(r"\b\d{2}\s*(?:cm)?\s*(?:pendek|tinggi)?\b", "", body_clean).strip()
                flavor_guess = body_clean_flavor.title() if body_clean_flavor else flavor_guess
            else:
                flavor_guess = body_clean.title() if body_clean else flavor_guess
        elif any(
            k in body_clean
            for k in ("dessert box", "soft cookies", "cookies", "brownies", "baked cheese", "petite", "dubai")
        ):
            stream = "batch_pastry"
        elif any(
            k in body_clean
            for k in ("bogel cake", "bouquet", "lunch box", "medium cake", "short mini", "tall cake", "tall mini", "decoracake", "bogel ")
        ) and current_stream_hint != "cake_stock":
            stream = "cake_ready"
        elif found_size and flavor_guess and current_stream_hint == "cake_stock":
            stream = "cake_stock"
        elif found_size and current_flavor_hint and stream == "cake_stock":
            flavor_guess = flavor_guess or current_flavor_hint

        items.append(
            {
                "stream_type": stream,
                "product_name": body_clean.title(),
                "flavor": flavor_guess,
                "size_label": found_size,
                "qty_good": qty_good,
                "qty_reject": reject_qty,
                "reject_reason": reject_reason,
                "notes": None,
            }
        )

    return {"items": items, "notes": None, "production_date": None}


async def extract_production_from_text(text: str) -> dict[str, Any]:
    if _can_use_live_ai():
        messages = [
            {"role": "system", "content": PRODUCTION_SYSTEM_PROMPT},
            {"role": "user", "content": f'Laporan produksi: "{text}"'},
        ]
        with ai_operation_context("production_extract_text"):
            ai_res = await _call_production_ai(messages)
        if not ai_res.get("error") and ai_res.get("items"):
            return ai_res
    return {"error": False, **parse_production_text_heuristic(text)}


async def extract_production_from_image(base64_image: str, caption: str = "") -> dict[str, Any]:
    if not _can_use_live_ai():
        if caption.strip():
            return {"error": False, **parse_production_text_heuristic(caption)}
        return {"error": True, "message": "AI Vision belum dikonfigurasi untuk membaca foto papan tulis."}

    messages = [
        {"role": "system", "content": PRODUCTION_SYSTEM_PROMPT},
        {
            "role": "user",
            "content": [
                {"type": "text", "text": f'Caption foto papan tulis/catatan produksi: "{caption}"'},
                {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{base64_image}"}},
            ],
        },
    ]
    with ai_operation_context("production_extract_image"):
        return await _call_production_ai(messages)


async def extract_production_from_voice(base64_audio: str) -> dict[str, Any]:
    if not _can_use_live_ai():
        return {"error": True, "message": "AI Audio belum dikonfigurasi untuk memproses voice note produksi."}

    messages = [
        {"role": "system", "content": PRODUCTION_SYSTEM_PROMPT},
        {
            "role": "user",
            "content": [
                {
                    "type": "input_audio",
                    "input_audio": {"data": base64_audio, "format": "ogg"},
                }
            ],
        },
    ]
    with ai_operation_context("production_extract_voice"):
        return await _call_production_ai(messages)


def _score_token_match(query_tokens: set[str], candidate_tokens: set[str]) -> float:
    if not query_tokens or not candidate_tokens:
        return 0.0
    overlap = len(query_tokens & candidate_tokens)
    if overlap == 0:
        return 0.0
    return overlap / max(len(query_tokens), len(candidate_tokens))


def _match_menu_candidate(
    raw_item: dict[str, Any],
    menus: list[MenuProduct],
) -> MenuProduct | None:
    stream = normalize_token(raw_item.get("stream_type"))
    p_name = normalize_token(raw_item.get("product_name"))
    flavor = normalize_token(raw_item.get("flavor"))
    size = normalize_token(normalize_size_label(raw_item.get("size_label")) or raw_item.get("size_label"))

    if stream == "cake_stock":
        candidates = [m for m in menus if m.item_type == "prepared"]
        for m in candidates:
            m_flav = normalize_token(m.base_flavor or m.product_group)
            m_size = normalize_token(m.cake_size)
            if flavor and size and m_flav == flavor and m_size == size:
                return m
            if p_name and normalize_token(m.name) == p_name:
                return m
    elif stream == "cake_ready":
        candidates = [m for m in menus if m.item_type == "finished" and normalize_token(m.category) == "cake ready"]
    elif stream == "batch_pastry":
        candidates = [
            m
            for m in menus
            if m.item_type == "finished"
            and normalize_token(m.category)
            in ("dessert box", "soft cookies", "brownies", "baked cheese", "mille crepes", "petite", "dubai")
        ]
    else:
        candidates = []

    if not candidates:
        candidates = [m for m in menus if m.item_type == ("prepared" if stream == "cake_stock" else "finished")]

    # Exact match dahulu
    for m in candidates:
        if p_name and normalize_token(m.name) == p_name:
            return m

    # Token overlap match (e.g. "bogel belgian" -> "Bogel Cake - Belgian Choco")
    query_str = " ".join(x for x in (p_name, flavor, size) if x)
    q_tokens = set(re.findall(r"[a-z0-9]+", query_str))
    # Abaikan kata umum yang terlalu generik
    q_tokens -= {"cake", "ready", "stock", "produksi"}
    if not q_tokens:
        return None

    best_menu: MenuProduct | None = None
    best_score = 0.0
    for m in candidates:
        m_tokens = set(re.findall(r"[a-z0-9]+", normalize_token(f"{m.name} {m.category} {m.base_flavor or ''} {m.cake_size or ''}")))
        if q_tokens.issubset(m_tokens):
            score = 0.8 + (len(q_tokens) / max(len(m_tokens), 1)) * 0.2
        else:
            score = _score_token_match(q_tokens, m_tokens)
        if score > best_score and score >= 0.45:
            best_score = score
            best_menu = m
    return best_menu


def _match_custom_flavor(raw_flavor: str | None) -> str | None:
    low = normalize_token(raw_flavor)
    if not low:
        return None
    for cf in CUSTOM_CAKE_FLAVORS:
        cf_low = normalize_token(cf)
        if low == cf_low or low in cf_low or cf_low in low:
            return cf
    return (raw_flavor or "").strip() or None


async def match_and_validate_production_items(
    db: AsyncSession,
    raw_items: list[dict[str, Any]],
) -> dict[str, Any]:
    """
    Normalisasi hasil ekstraksi ke katalog resmi DB dan jalankan guardrails deterministik:
    - kebutuhan klarifikasi ukuran untuk item Custom,
    - item belum terpetakan di MenuProduct,
    - deteksi lonjakan qty dibanding rata-rata 30 hari terakhir,
    - simulasi proyeksi defisit stok Cake Stock.
    """
    menus_by_id = await _load_menus_with_ingredients(db)
    active_menus = [m for m in menus_by_id.values() if m.is_active]
    from app.models.storefront_opname import StorefrontSku

    sku_rows = (
        await db.execute(
            select(StorefrontSku).where(
                StorefrontSku.is_active.is_(True),
                StorefrontSku.menu_product_id.is_not(None),
            )
        )
    ).scalars().all()
    sku_menu_by_name: dict[str, MenuProduct] = {}
    for s in sku_rows:
        m_linked = menus_by_id.get(int(s.menu_product_id)) if s.menu_product_id else None
        if m_linked:
            sku_menu_by_name.setdefault(normalize_token(s.name), m_linked)
            if s.code:
                sku_menu_by_name.setdefault(normalize_token(s.code), m_linked)

    custom_map = await _load_custom_mapping_lookup(db)
    balances = await _get_base_stock_balances(db)

    # Rata-rata produksi 30 hari terakhir per menu_product_id untuk deteksi outlier
    cutoff = date.today() - timedelta(days=30)
    avg_res = await db.execute(
        select(
            ProductionEntry.menu_product_id,
            func.avg(ProductionEntry.qty_good),
        )
        .where(
            ProductionEntry.production_date >= cutoff,
            ProductionEntry.menu_product_id.is_not(None),
        )
        .group_by(ProductionEntry.menu_product_id)
    )
    avg_by_menu = {int(mid): float(avg_q or 0) for mid, avg_q in avg_res.all() if mid is not None}

    normalized_items: list[dict[str, Any]] = []
    needs_size_indices: list[int] = []
    unmapped_indices: list[int] = []
    outlier_warnings: list[dict[str, Any]] = []
    deficit_warnings: list[dict[str, Any]] = []
    running_bal = dict(balances)

    for idx, raw in enumerate(raw_items):
        stream = normalize_token(raw.get("stream_type"))
        if stream not in ("cake_stock", "cake_ready", "custom", "batch_pastry"):
            stream = "cake_ready"

        qty_good = max(0.0, float(raw.get("qty_good") or 0))
        qty_reject = max(0.0, float(raw.get("qty_reject") or 0))
        if qty_good + qty_reject <= 0:
            continue

        matched_menu = _match_menu_candidate(raw, active_menus)
        if not matched_menu and stream != "custom":
            matched_menu = sku_menu_by_name.get(normalize_token(raw.get("product_name")))
        flavor = (raw.get("flavor") or "").strip() or None
        size_label = normalize_size_label(raw.get("size_label")) if raw.get("size_label") else None

        if stream == "custom":
            flavor = _match_custom_flavor(flavor or raw.get("product_name"))
            if not size_label:
                # Untuk Cupcake / Lapis Surabaya bisa infer otomatis jika sesuai nama
                fl_low = normalize_token(flavor)
                if "cupcake" in fl_low:
                    size_label = "Cupcake"
                elif "lapis surabaya" in fl_low:
                    size_label = "Lapis Surabaya"

            product_name = f"Custom - {flavor or 'Rasa Umum'}" + (f" ({size_label})" if size_label else "")
            category_snap = "Custom"
            menu_id = None
            is_mapped = bool(
                flavor
                and size_label
                and (normalize_token(flavor), normalize_token(size_label)) in custom_map
            )
            if not size_label:
                needs_size_indices.append(len(normalized_items))
        elif matched_menu:
            menu_id = matched_menu.id
            product_name = matched_menu.name
            category_snap = matched_menu.category
            flavor = matched_menu.base_flavor or flavor
            size_label = matched_menu.cake_size or size_label
            is_mapped = True
        else:
            menu_id = None
            product_name = (raw.get("product_name") or "").strip() or "Item Produksi Baru"
            category_snap = (raw.get("category") or "").strip() or stream
            is_mapped = False
            unmapped_indices.append(len(normalized_items))

        # Outlier guard
        if menu_id and menu_id in avg_by_menu:
            avg_q = avg_by_menu[menu_id]
            if qty_good > max(20.0, avg_q * 3.0):
                outlier_warnings.append(
                    {
                        "index": len(normalized_items),
                        "product_name": product_name,
                        "qty_good": qty_good,
                        "avg_30d": round(avg_q, 1),
                    }
                )

        # Simulasi saldo Cake Stock
        movements, _ = _compute_ledger_plan_for_entry(
            stream_type=stream,
            menu_product_id=menu_id,
            flavor=flavor,
            size_label=size_label,
            qty_good=Decimal(str(qty_good)),
            qty_reject=Decimal(str(qty_reject)),
            is_historical_backfill=False,
            menus_by_id=menus_by_id,
            custom_map=custom_map,
        )
        for mv in movements:
            base_id = int(mv["base_menu_product_id"])
            delta = Decimal(str(mv["delta_qty"]))
            next_b = running_bal.get(base_id, Decimal("0")) + delta
            running_bal[base_id] = next_b
            if next_b < 0:
                base_m = menus_by_id.get(base_id)
                deficit_warnings.append(
                    {
                        "index": len(normalized_items),
                        "product_name": product_name,
                        "base_menu_name": base_m.name if base_m else f"Base #{base_id}",
                        "projected_balance": float(next_b),
                    }
                )

        normalized_items.append(
            {
                "stream_type": stream,
                "menu_product_id": menu_id,
                "product_name_snapshot": product_name,
                "category_snapshot": category_snap,
                "flavor": flavor,
                "size_label": size_label,
                "qty_good": qty_good,
                "qty_reject": qty_reject,
                "reject_reason": (raw.get("reject_reason") or "").strip() or None,
                "notes": (raw.get("notes") or "").strip() or None,
                "is_mapped": is_mapped,
                "needs_size_clarification": stream == "custom" and not size_label,
            }
        )

    has_warnings = bool(needs_size_indices or unmapped_indices or outlier_warnings or deficit_warnings)
    status_val = "warning" if has_warnings else ("success" if normalized_items else "error")

    next_actions: list[str] = []
    if needs_size_indices:
        next_actions.append("Pilih ukuran loyang untuk item Custom sebelum menyimpan.")
    if deficit_warnings:
        next_actions.append("Periksa stok base cake yang akan menjadi minus atau catat batch baking terlebih dahulu.")
    if unmapped_indices:
        next_actions.append("Tautkan item baru ke katalog MenuProduct agar resep dan HPP terhitung otomatis.")
    if normalized_items and not needs_size_indices:
        next_actions.append("Konfirmasi simpan batch produksi ke database.")

    return {
        "status": status_val,
        "summary": f"Berhasil memproses {len(normalized_items)} baris produksi.",
        "data": {
            "items": normalized_items,
            "needs_size_indices": needs_size_indices,
            "unmapped_indices": unmapped_indices,
            "outlier_warnings": outlier_warnings,
            "deficit_warnings": deficit_warnings,
        },
        "next_actions": next_actions,
    }
