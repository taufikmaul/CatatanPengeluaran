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
