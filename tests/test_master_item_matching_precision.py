"""
tests/test_master_item_matching_precision.py — Regression tests untuk presisi
pencocokan MasterItem berdasarkan kasus nyata dari database produksi.
"""
from __future__ import annotations

import pytest

from app.models.master_item import MasterItem
from app.services.master_item_service import find_best_master_match


def _mi(
    mi_id: int,
    name: str,
    *,
    category: str = "Bahan Kue",
    aliases: str = "",
    supplier: str = "-",
) -> MasterItem:
    return MasterItem(
        id=mi_id,
        item_name=name,
        category=category,
        aliases=aliases,
        default_supplier=supplier,
        satuan_beli="Pcs",
    )


def test_prevents_single_word_hijack_strawberry_vs_paletta():
    masters = [
        _mi(656, "Strawberry", aliases="STRAWBERRY FRESH, strawberry jumbo", supplier="YUPITA ANGGRAENI"),
    ]
    matched = find_best_master_match(
        "Zeelandia Paletta Excellent Strawberry Blueberry (PALETTA 25KG - STR)",
        masters,
    )
    assert matched is None


def test_prevents_single_word_reverse_hijack_plastik_vs_plastik_branding():
    masters = [
        _mi(782, "PLASTIK BRANDING (L)", category="Kemasan", supplier="ALFAMART KLENTENG 39"),
    ]
    assert find_best_master_match("Plastik", masters) is None


def test_prevents_numeric_variant_collision_lilin_angka():
    masters = [
        _mi(641, "Lilin Angka Gold Silver Pink Merah (L. Angka Gold,1)", category="Topper & Mainan", supplier="SuburParty"),
    ]
    assert find_best_master_match("Lilin Angka Gold Silver Pink Merah (L. Angka Gold,7)", masters) is None
    assert find_best_master_match("Lilin Angka Gold Silver Pink Merah (L. Angka Gold,0)", masters) is None
    assert find_best_master_match("Lilin Angka Gold Silver Pink Merah (L. Angka Gold,6)", masters) is None
    # Varian yang sama persis tetap cocok
    assert find_best_master_match("Lilin Angka Gold Silver Pink Merah (L. Angka Gold,1)", masters).id == 641


def test_prevents_material_conflict_vinyl_vs_kromo():
    masters = [
        _mi(738, "Print N Cut Sticker Kromo", category="Kemasan", aliases="Print N Cut Sticker Kromo (Sticker Chromo)"),
    ]
    assert find_best_master_match("Print N Cut Sticker Vinyl Glossy", masters) is None


def test_prevents_color_conflict_silver_vs_rose_gold():
    masters = [
        _mi(901, "Lilin Ulang Tahun Isi 6 Lilin Spiral Silver", category="Topper & Mainan"),
    ]
    assert find_best_master_match("Lilin Ulang Tahun Isi 6 Lilin Spiral Rose Gold", masters) is None


def test_prevents_dimension_conflict_10cm_vs_12cm():
    masters = [
        _mi(580, "Mika Kue Tart 1 Roll 50m-Tinggi 10 cm", category="Kemasan"),
    ]
    assert find_best_master_match("Mika Kue Tart 1 Roll 50m-Tinggi 12 cm", masters) is None
    assert find_best_master_match("Mika Kue Tart 1 Roll 50 Meter (Tinggi 10 cm)", masters).id == 580


def test_prevents_diameter_conflict_sharing_common_cm_value():
    masters = [
        _mi(68, "Tabung T15 D10-30 cm Dummy Cake Diameter 14 cm", category="Kemasan"),
        _mi(663, "Tabung T15 D10-30 cm Dummy Cake - Diameter 25 cm", category="Kemasan"),
    ]
    assert find_best_master_match("Tabung T15 D10-30 cm Dummy Cake (Diameter 16 cm)", masters) is None
    assert find_best_master_match("Tabung T15 D10-30 cm Dummy Cake (Diameter 25 cm)", masters).id == 663


def test_prevents_size_code_conflict_without_explicit_alias():
    masters = [
        _mi(701, "Kantong Plastik Branding (L)", category="Kemasan"),
    ]
    assert find_best_master_match("Kantong Plastik Branding (M)", masters) is None
    assert find_best_master_match("Kantong Plastik Branding (L)", masters).id == 701


def test_rejects_ambiguous_fuzzy_tie():
    masters = [
        _mi(1, "Krim Kocok Dairy Whip", category="Bahan Kue", supplier="Toko A"),
        _mi(2, "Krim Kocok Non Dairy Whip", category="Bahan Kue", supplier="Toko B"),
    ]
    # Tanpa petunjuk supplier, tie ambigu tidak boleh ditebak sembarangan
    assert find_best_master_match("Krim Kocok Whip", masters) is None
    # Dengan petunjuk supplier yang cocok, tie dapat dipecahkan secara presisi
    matched = find_best_master_match("Krim Kocok Whip", masters, supplier="Toko B")
    assert matched is not None
    assert matched.id == 2


def test_preserves_valid_alias_and_typo_matches():
    masters = [
        _mi(
            608,
            "Telur Ayam",
            category="Bahan Kue",
            aliases="Telur Ayam Negeri, Telur AYM Negeri TBG, Telur Jawa",
            supplier="TJMART PAGARSIH",
        ),
        _mi(
            536,
            "KP BRANDING",
            category="Operasional",
            aliases="Branding (L), KP BRANDING (L), KP BRANDING(XL)",
            supplier="Alfamart Klenteng 39",
        ),
        _mi(
            101,
            "Tepung Terigu Segitiga Biru",
            category="Bahan Kue",
            aliases="segitiga biru, terigu segitiga",
        ),
    ]
    assert find_best_master_match("Telor Ayam Negeri", masters).id == 608
    assert find_best_master_match("KP BRANDING (L)", masters).id == 536
    assert find_best_master_match("Terigu Segitiga 1kg", masters).id == 101


def test_prevents_four_audit_edge_cases():
    # 1. Orange vs Coklat Tua
    pewarna = [_mi(11, "Pewarna NyLiem Pewarna Makanan - Coklat Tua 1 kg", category="Bahan Kue")]
    assert find_best_master_match("Pewarna NyLiem Pewama Makanan Orange 1 kg", pewarna) is None

    # 2. Krem vs Ungu Muda
    pita = [_mi(1084, "Pita Satin 0.5cm 1/4inch Ungu Muda", category="Kemasan")]
    assert find_best_master_match("Pita Satin 0.5cm 1/4inch Krem", pita) is None

    # 3. Area (20x20) vs angka tunggal (30)
    dus = [_mi(1072, "CA White/30 [1 Dus = 10 Pak x 10 Pcs]", category="Kemasan")]
    assert find_best_master_match("CA White/20x20 [1 Dus = 10 Pak x 10 Pcs]", dus) is None

    # 4. Diameter 16 cm vs Diameter 30 cm (sama-sama punya range D10-30 cm)
    tabung = [_mi(661, "Tabung T15 D10-30 cm Dummy Cake - Diameter 30 cm", category="Kemasan")]
    assert find_best_master_match("Tabung T15 D10-30 cm Dummy Cake (Diameter 16 cm)", tabung) is None
    assert find_best_master_match("Tabung T15 D10-30 cm Dummy Cake (Diameter 30 cm)", tabung).id == 661


def test_price_sanity_guard_rejects_extreme_fuzzy_mismatch():
    from app.services.master_item_service import _is_fuzzy_price_anomaly

    # Rp 1.204.000 vs referensi Rp 35.000 (satuan sama) -> anomali ekstrem
    assert _is_fuzzy_price_anomaly(1204000.0, "Pcs", (35000.0, "pcs")) is True
    # Rp 15 vs referensi Rp 1.000 (satuan sama) -> anomali ekstrem
    assert _is_fuzzy_price_anomaly(15.0, "Pcs", (1000.0, "pcs")) is True
    # Inflasi/diskon normal tetap diizinkan
    assert _is_fuzzy_price_anomaly(42000.0, "Pcs", (35000.0, "pcs")) is False
    # Satuan berbeda (mis. Kg vs Sak) tidak langsung diblokir oleh guard satuan sama
    assert _is_fuzzy_price_anomaly(300000.0, "Sak", (15000.0, "kg")) is False


def test_validators_cleans_proteksi_suffix_and_ocr_noise():
    from app.utils.validators import validate_non_zero_expenses

    data = {
        "items": [
            {"barang": "Cake Box Mika 40x40x50 + Proteksi Kerusakan", "total_harga": 76546, "keterangan": "-"},
            {"barang": "OF", "total_harga": 5000, "keterangan": "-"},
        ]
    }
    res = validate_non_zero_expenses(data)
    assert len(res["items"]) == 1
    assert res["items"][0]["barang"] == "Cake Box Mika 40x40x50"
    assert "Proteksi Kerusakan" in res["items"][0]["keterangan"]


@pytest.mark.asyncio
async def test_hermes_reuses_parallel_ack_progress_msg_id(db):
    from unittest.mock import AsyncMock, patch
    from app.agent.hermes import HermesAgent
    from app.models.user import User

    user = User(telegram_id=882200, name="Parallel User", is_auth=True)
    db.add(user)
    await db.commit()
    await db.refresh(user)

    agent = HermesAgent(db, user_id=user.id, chat_id=-100999111, thread_id=7)
    agent._progress_msg_id = 4321
    agent._download_ms = 250
    extracted = {
        "items": [
            {
                "tanggal": "2026-12-29",
                "barang": "Gula Halus",
                "qty": 1,
                "satuan": "Kg",
                "kategori": "Bahan Kue",
                "harga_satuan": 22000,
                "total_harga": 22000,
                "toko_supplier": "Toko A",
                "metode_bayar": "Tunai",
                "status_pembayaran": "Lunas",
            }
        ]
    }

    send_mock = AsyncMock()
    update_mock = AsyncMock(return_value={"ok": True, "result": {"message_id": 4321}})
    edit_mock = AsyncMock(return_value={"ok": True, "result": {"message_id": 4321}})

    with (
        patch("app.agent.hermes.tools.tool_extract_image", new_callable=AsyncMock, return_value=extracted),
        patch("app.bot.telegram_client.send_message", send_mock),
        patch("app.bot.telegram_client.update_progress", update_mock),
        patch("app.bot.telegram_client.edit_message", edit_mock),
    ):
        await agent._handle_receipt("ZmFrZS1pbWc=", "", "https://t.me/c/999/7/12", "Parallel User")

    # Tidak kirim pesan ack baru karena sudah memakai ulang msg_id 4321 dari webhook
    assert send_mock.call_count == 0
    assert update_mock.call_args.args[1] == 4321
    assert edit_mock.call_args.args[1] == 4321


def test_learn_alias_for_master_item_safety_guards():
    from app.services.master_item_service import learn_alias_for_master_item

    mi = _mi(608, "Telur Ayam", aliases="Telur Ayam Negeri")

    # Tolak kata tunggal generik
    assert learn_alias_for_master_item(mi, "Telur") is False
    assert learn_alias_for_master_item(mi, "Plastik") is False
    assert learn_alias_for_master_item(mi, "OF") is False
    # Tolak nama sama persis / duplikat alias
    assert learn_alias_for_master_item(mi, "telur ayam") is False
    assert learn_alias_for_master_item(mi, "Telur Ayam Negeri") is False
    # Terima nama struk spesifik (>= 2 core token) & sanitasi koma
    assert learn_alias_for_master_item(mi, "Telor Aym Kampung, Jumbo") is True
    assert "Telor Aym Kampung Jumbo" in (mi.aliases or "")
    # Duplikat setelah normalisasi ditolak
    assert learn_alias_for_master_item(mi, "telor aym kampung jumbo") is False


def test_compact_system_prompt_preserves_critical_contract():
    from app.services.ai_service import get_system_prompt

    prompt = get_system_prompt()
    for token in (
        "Bahan Kue",
        "Kemasan",
        "Tukar Cash",
        "Ongkir",
        "COD",
        "Belum Lunas",
        "is_reimbursement",
        "biaya_lainnya",
        "no_invoice",
        "total_harga > 0",
        "JSON",
    ):
        assert token in prompt
    assert len(prompt) < 3500
