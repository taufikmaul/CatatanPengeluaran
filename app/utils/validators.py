"""
app/utils/validators.py — Validasi kategori, audit perhitungan, cek duplikat
"""
import re
from app.config import settings

_PROTEKSI_SUFFIX_RE = re.compile(
    r"\s*(?:\+|&|,)?\s*proteksi\s+(?:kerusakan(?:\s+produk)?|produk|pengiriman)\b.*$",
    re.IGNORECASE,
)
_OCR_NOISE_NAMES = {"of", "-", "--", ".", "x", "ok", "rp"}


def _clean_extracted_item_name(item: dict) -> None:
    """Bersihkan suffix 'Proteksi Kerusakan/Produk' dari nama barang & catat di keterangan."""
    raw_name = str(item.get("barang") or "").strip()
    if not raw_name:
        return
    m = _PROTEKSI_SUFFIX_RE.search(raw_name)
    if not m:
        return
    cleaned = raw_name[: m.start()].strip(" +-&,")
    if not cleaned:
        return
    removed = m.group(0).strip(" +-&,")
    item["barang"] = cleaned
    notes = str(item.get("keterangan") or "-").strip()
    if removed.lower() not in notes.lower():
        item["keterangan"] = removed if not notes or notes == "-" else f"{notes} | {removed}"


def audit_calculations(extracted_data: dict) -> dict:
    """
    Paksa recalculate total_harga agar pasti akurat:
    total = (qty * harga_satuan) + ongkir + tax + biaya_lainnya - diskon
    """
    if not extracted_data or extracted_data.get("error") or not extracted_data.get("items"):
        return extracted_data

    for item in extracted_data["items"]:
        qty = float(item.get("qty") or 1)
        harga_satuan = float(item.get("harga_satuan") or 0)
        diskon = float(item.get("diskon") or 0)
        tax = float(item.get("tax") or 0)
        ongkir = float(item.get("ongkir") or item.get("shipping_fee") or 0)
        biaya_lainnya = float(item.get("biaya_lainnya") or item.get("other_fee") or 0)

        item["total_harga"] = (qty * harga_satuan) + ongkir + tax + biaya_lainnya - diskon
        item["qty"] = qty
        item["harga_satuan"] = harga_satuan
        item["ongkir"] = ongkir
        item["biaya_lainnya"] = biaya_lainnya
        item["diskon"] = diskon
        item["tax"] = tax

    return extracted_data


def validate_non_zero_expenses(extracted_data: dict) -> dict:
    """
    Validasi agar pengeluaran tidak ada yang bernilai Rp 0 atau minus.
    Item bernilai <= 0 akan disaring/dieliminasi.
    Jika semua item bernilai <= 0, kembalikan dict dengan status error.
    """
    if not extracted_data or extracted_data.get("error"):
        return extracted_data

    items = extracted_data.get("items")
    if not items:
        return extracted_data

    valid_items = []
    for item in items:
        _clean_extracted_item_name(item)
        tot = float(item.get("total_harga") or 0)
        if tot > 0:
            valid_items.append(item)

    # Saring noise OCR jelas (mis. "OF") hanya jika masih ada item valid lain di struk yang sama
    if len(valid_items) > 1:
        non_noise = [
            it for it in valid_items
            if str(it.get("barang") or "").strip().lower() not in _OCR_NOISE_NAMES
        ]
        if non_noise:
            valid_items = non_noise

    if not valid_items:
        return {
            "error": True,
            "message": "Pengeluaran tidak boleh bernilai Rp 0 atau minus.",
            "items": [],
        }

    extracted_data["items"] = valid_items
    return extracted_data


def validate_category(category: str) -> str:
    """
    Validasi dan normalisasi kategori.
    Return kategori valid atau 'Operasional' sebagai fallback.
    """
    valid_lower = {c.lower(): c for c in settings.valid_categories}
    if category and category.lower() in valid_lower:
        return valid_lower[category.lower()]
    return "Operasional"


def is_valid_category(category: str) -> bool:
    """Return True jika kategori ada di daftar valid."""
    valid_lower = [c.lower() for c in settings.valid_categories]
    return bool(category) and category.lower() in valid_lower
