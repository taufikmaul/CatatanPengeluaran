"""
app/services/ai_service.py — Sumopod AI service
Port dari callSumopodText/Image/Voice di GAS, sekarang async + proper error handling
"""
import asyncio
import json
import re
import httpx
from datetime import date
from app.config import settings
from app.utils.image_optimizer import optimize_image_base64_sync
from app.services.ai_error_log_service import (
    ai_operation_context,
    get_current_ai_operation,
    record_ai_error,
)


# ──────────────────────────────────────────────
# System Prompt (identik dengan GAS + enhanced)
# ──────────────────────────────────────────────

def get_system_prompt(extra: str = "", pay_methods: list[str] | None = None) -> str:
    today = date.today().isoformat()
    categories = ", ".join(settings.valid_categories)
    valid_pms = pay_methods or getattr(
        settings, "valid_payment_methods", ["Tunai", "Transfer", "QRIS", "Debit", "Kredit", "COD"]
    )
    pms_str = ", ".join(valid_pms)
    return f"""Ekstrak data belanja/mutasi/invoice toko kue Historycake ke JSON murni. Hari ini: {today}.

Kategori WAJIB salah satu dari: {categories}.
Aturan kategori:
- Bunga/artificial, cake base, tatakan kue, stiker -> "Kemasan".
- Light box, poster -> "Asset".
- Iuran, sumbangan, kerja bakti -> "Iuran".
- Caption "/tukercash" atau bukti transfer tarik tunai karyawan -> "Tukar Cash".
- Caption "/ongkir" atau bukti kurir/pengiriman kue -> "Ongkir".
- Gaji, lembur, honor, bonus, kasbon -> "Gaji".
- Sewa ruko/toko/alat -> "Sewa".
- Iklan, endorse, brosur, banner promosi -> "Marketing".
- POS/kasir app, cloud, hosting, domain, software -> "Software".
- Servis oven/mixer/showcase/AC -> "Maintenance" (bangunan/cat -> "Renovasi").

Metode & Status Bayar:
- "metode_bayar" WAJIB salah satu dari: {pms_str}. Nama bank/e-wallet (BCA, Mandiri, GoPay, OVO, ShopeePay, DANA) tulis di "keterangan".
- Selain COD, "status_pembayaran" WAJIB "Lunas". Khusus COD: "Belum Lunas" (kecuali tertulis sudah dibayar/lunas).

Tanggal (PENTING):
- Utamakan "Tanggal/Waktu Pemesanan" / "Tanggal Transaksi" / "Tanggal Nota" (format YYYY-MM-DD). Pakai {today} hanya jika tanggal tidak tertera.

Nominal:
- Semua item WAJIB total_harga > 0 dan harga_satuan > 0. Jangan masukkan baris promo/voucher/cashback bernilai <= 0.

Bukti Transfer Tukar Cash:
- "kategori": "Tukar Cash", "barang": "Tukar Cash - [Nama/Karyawan]", "qty": 1, "satuan": "Trans", "toko_supplier": "-", "metode_bayar": "Tunai", "status_pembayaran": "Lunas", "is_reimbursement": false, "keterangan": bank & pengirim (Ref bila ada).

Bukti Ongkir/Kurir (GoSend/GoCar/GrabExpress/Lalamove/SPX/Maxim/JNE/J&T/SiCepat):
- "kategori": "Ongkir", "barang": "Ongkir [Layanan] - [Tujuan/Kue]", "qty": 1, "satuan": "Trip", "toko_supplier": nama kurir, "status_pembayaran": "Lunas", "is_reimbursement": false (kecuali teks menyebut "reimburse"/"rembes"/"talangan"/"ditalangi").

Lainnya:
- Pisahkan tiap transaksi/baris berbeda ke objek terpisah di "items".
- Ekstrak "no_invoice" bila ada (selain itu "-").
- "is_reimbursement": true hanya jika ada kata "reimburse"/"rembes"/"talangan"/"ditalangi".
- Pertahankan info kemasan/ukuran/berat/varian di "barang" atau "keterangan" (mis. "1 bungkus isi 1kg", "500g", "20x20", "Vinyl Glossy", "Rose Gold").
- Marketplace: "ongkir" = ongkir bersih dibayar (0 jika gratis); "diskon" = diskon produk/voucher toko saja (bukan diskon ongkir); "tax" = PPN/PB1; "biaya_lainnya" = biaya layanan/penanganan/admin/proteksi. Untuk multi-item dalam 1 nota, taruh ongkir & biaya_lainnya di item pertama saja.
- Rumus: total_harga = (qty * harga_satuan) + ongkir + tax + biaya_lainnya - diskon.
{extra}
Keluarkan HANYA JSON valid:
{{ "items": [ {{ "tanggal": "YYYY-MM-DD", "barang": "Nama", "qty": 1, "satuan": "Pcs", "kategori": "Bahan Kue", "harga_satuan": 0, "ongkir": 0, "tax": 0, "biaya_lainnya": 0, "diskon": 0, "total_harga": 0, "toko_supplier": "Toko", "metode_bayar": "Tunai", "status_pembayaran": "Lunas", "jatuh_tempo": "-", "keterangan": "-", "no_invoice": "-", "is_reimbursement": false }} ] }}"""


# ──────────────────────────────────────────────
# Core fetch ke Sumopod API
# ──────────────────────────────────────────────

async def _log_sumopod_error(
    operation: str,
    error_type: str,
    message: str,
    *,
    status_code: int | None = None,
    details: str | None = None,
) -> dict:
    await record_ai_error(
        provider="sumopod",
        operation=operation,
        error_type=error_type,
        status_code=status_code,
        model_name=settings.sumopod_model,
        endpoint_url=settings.sumopod_url,
        error_message=message,
        details=details,
    )
    return {"error": True, "message": message}


async def _execute_fetch(messages: list[dict], *, preserve_explicit_payment_status: bool = False) -> dict:
    """
    Core async HTTP call ke Sumopod.
    Return parsed dict dengan key 'items' atau 'error'.
    """
    operation = get_current_ai_operation("extract")
    payload = {
        "model": settings.sumopod_model,
        "messages": messages,
        "temperature": 0.1,
    }
    headers = {
        "Authorization": f"Bearer {settings.sumopod_api_key}",
        "Content-Type": "application/json",
    }

    try:
        async with httpx.AsyncClient(timeout=60) as client:
            res = await client.post(settings.sumopod_url, json=payload, headers=headers)

        raw_status = getattr(res, "status_code", None)
        status_code = raw_status if isinstance(raw_status, int) else None
        if status_code is not None and status_code >= 400:
            raw_text = getattr(res, "text", "") or ""
            err_detail = raw_text
            try:
                err_json = res.json()
                if isinstance(err_json, dict) and err_json.get("error"):
                    err_detail = str(err_json["error"])
            except Exception:
                pass
            err_msg = f"HTTP {status_code}: {err_detail}" if err_detail else f"HTTP {status_code} dari Sumopod"
            return await _log_sumopod_error(
                operation, "http_error", err_msg, status_code=status_code, details=raw_text or err_detail
            )

        data = res.json()

        if isinstance(data, dict) and "error" in data and data["error"]:
            return await _log_sumopod_error(
                operation,
                "upstream_error",
                str(data["error"]),
                status_code=status_code,
                details=json.dumps(data, ensure_ascii=False),
            )

        raw = data["choices"][0]["message"]["content"]

        # Ekstrak JSON dari respons (sama seperti GAS)
        match = re.search(r"\{[\s\S]*\}", raw)
        parsed = json.loads(match.group(0) if match else raw)

        # Normalisasi ke format {items: [...]}
        if "items" not in parsed:
            if isinstance(parsed, list):
                parsed = {"items": parsed}
            elif "barang" in parsed:
                parsed = {"items": [parsed]}
            else:
                parsed = {"items": []}

        # Deteksi konteks prompt pesan (berguna untuk multi-item dalam 1 chat)
        user_msg_text = ""
        for m in messages:
            if m.get("role") == "user":
                c = m.get("content")
                if isinstance(c, str):
                    user_msg_text += " " + c
                elif isinstance(c, list):
                    for part in c:
                        if isinstance(part, dict) and part.get("type") == "text":
                            user_msg_text += " " + str(part.get("text", ""))
        user_msg_l = user_msg_text.lower()
        is_ongkir_prompt = "/ongkir" in user_msg_l or "ongkir:" in user_msg_l
        is_tukar_cash_prompt = "/tukercash" in user_msg_l or "tukar cash" in user_msg_l

        # Normalisasi tanggal pemesanan jika AI memakai key alternatif & pengamanan aturan COD (Skenario 1)
        normalized_items = []
        for item in parsed.get("items", []):
            if not isinstance(item, dict):
                continue
            order_date = (
                item.get("tanggal_pemesanan")
                or item.get("waktu_pesanan")
                or item.get("tgl_pesanan")
                or item.get("tgl_pemesanan")
                or item.get("order_date")
                or item.get("tanggal")
            )
            if order_date:
                item["tanggal"] = str(order_date)[:10]

            from app.services.master_data_service import normalize_payment_method_name

            raw_pm = str(item.get("metode_bayar") or "").strip()
            notes = str(item.get("keterangan") or "").strip().lower()
            status_p = str(item.get("status_pembayaran") or "").strip().lower()
            barang_l = str(item.get("barang") or "").strip().lower()
            sup_l = str(item.get("toko_supplier") or "").strip().lower()
            kat_l = str(item.get("kategori") or "").strip().lower()

            # Normalisasi metode bayar agar SELALU sesuai dengan master data
            norm_pm = normalize_payment_method_name(raw_pm)
            item["metode_bayar"] = norm_pm
            pay_m = norm_pm.lower()

            # Aturan Status Pembayaran: selain pembayaran COD maka default-nya lunas,
            # kecuali jika mode invoice PO mengizinkan status Tempo / Belum Lunas / DP dari faktur.
            raw_status_lower = status_p
            has_due_date = str(item.get("jatuh_tempo") or "").strip() not in ("", "-", "None", "null")
            has_tempo_hint = (
                "tempo" in raw_status_lower
                or "belum lunas" in raw_status_lower
                or "hutang" in raw_status_lower
                or "kredit" in raw_status_lower
                or "dp" in raw_status_lower
                or "sebagian" in raw_status_lower
                or has_due_date
            )
            if preserve_explicit_payment_status and has_tempo_hint:
                if "dp" in raw_status_lower or "sebagian" in raw_status_lower:
                    item["status_pembayaran"] = "DP / Sebagian"
                else:
                    item["status_pembayaran"] = "Belum Lunas"
            elif norm_pm == "COD":
                # Jika tidak dinyatakan eksplisit sudah lunas, pastikan status Belum Lunas
                is_explicit_paid = any(k in notes for k in ("sudah lunas", "sudah dibayar", "lunas kasir", "sudah bayar"))
                if not is_explicit_paid:
                    item["status_pembayaran"] = "Belum Lunas"
                    if not item.get("keterangan") or item.get("keterangan") == "-":
                        item["keterangan"] = "COD - Bayar di Kasir"
                else:
                    item["status_pembayaran"] = "Lunas"
            else:
                # Selain pembayaran COD maka status nya lunas
                item["status_pembayaran"] = "Lunas"

            # Normalisasi Bukti Transfer / Tukar Cash Karyawan
            is_tukar_cash = (
                is_tukar_cash_prompt
                or "tukar cash" in barang_l
                or "tarik tunai" in barang_l
                or "tukercash" in notes
                or "tukar cash" in kat_l
                or "tarik tunai" in notes
                or any(b in sup_l for b in ("m-bca", "bca mobile", "livin", "brimo", "qris transfer"))
                or ("transfer" in barang_l and any(b in sup_l for b in ("bca", "mandiri", "bri", "bni", "dana")))
            )
            if is_tukar_cash:
                item["kategori"] = "Tukar Cash"
                if not item.get("satuan") or item.get("satuan") == "Pcs":
                    item["satuan"] = "Trans"
                # Metode bayar SELALU Cash / Tunai (kas fisik toko yang keluar)
                item["metode_bayar"] = "Tunai"
                item["status_pembayaran"] = "Lunas"

                # Bank transfer masuk ke Catatan saja, dan TIDAK ADA SUPPLIER (toko_supplier = "-")
                bank_info = []
                orig_sup = str(item.get("toko_supplier") or "").strip()
                if orig_sup and orig_sup not in ("-", "None"):
                    bank_info.append(f"Bank/Layanan: {orig_sup}")
                inv_ref = str(item.get("no_invoice") or "").strip()
                if inv_ref and inv_ref not in ("-", "None"):
                    bank_info.append(f"Ref: {inv_ref}")

                curr_notes = str(item.get("keterangan") or "").strip()
                if curr_notes in ("-", "", "Tarik tunai kasir (uang masuk ke rekening)"):
                    if bank_info:
                        item["keterangan"] = f"Transfer {', '.join(bank_info)}"
                    else:
                        item["keterangan"] = "Tukar cash kasir (uang transfer masuk ke rekening)"
                else:
                    if bank_info and not any(bi in curr_notes for bi in bank_info):
                        item["keterangan"] = f"{curr_notes} ({', '.join(bank_info)})"

                # Tidak ada supplier untuk Tukar Cash
                item["toko_supplier"] = "-"

            # Normalisasi Bukti Ongkir & Kurir Instan
            is_ongkir = (
                (is_ongkir_prompt and not is_tukar_cash)
                or kat_l == "ongkir"
                or "ongkir" in barang_l
                or "ongkos kirim" in barang_l
                or "gosend" in barang_l
                or "gocar" in barang_l
                or "grabexpress" in barang_l
                or "grab express" in barang_l
                or "lalamove" in barang_l
                or "shopee express" in barang_l
                or "maxim" in barang_l
                or any(
                    k in sup_l
                    for k in (
                        "gosend", "gocar", "go-car", "grabexpress", "grab express",
                        "lalamove", "shopee express", "spx", "maxim", "jne",
                        "gojek", "grab", "j&t", "sicepat", "anteraja",
                    )
                )
            )
            if is_ongkir and item.get("kategori") != "Tukar Cash":
                item["kategori"] = "Ongkir"
                if not any(item.get("barang", "").lower().startswith(p) for p in ("ongkir", "ongkos kirim")):
                    item["barang"] = f"Ongkir {item.get('barang', 'delivery cake')}"
                if not item.get("satuan") or item.get("satuan") == "Pcs":
                    item["satuan"] = "Trip"
                # Pastikan nama kurir di toko_supplier
                if not item.get("toko_supplier") or item.get("toko_supplier") == "-":
                    for kurir in (
                        "GoSend", "GoCar", "GrabExpress", "Lalamove",
                        "Shopee Express", "Maxim", "JNE", "J&T Express", "SiCepat", "Anteraja",
                    ):
                        if kurir.lower() in barang_l or kurir.lower() in notes:
                            item["toko_supplier"] = kurir
                            break
                    if not item.get("toko_supplier") or item.get("toko_supplier") == "-":
                        item["toko_supplier"] = "Kurir Lainnya"
                # Ongkir by default TIDAK masuk talangan (is_reimbursement = False)
                # HANYA jika caption/catatan secara eksplisit menyebutkan talangan/reimburse
                has_reimb_keyword = any(
                    k in notes for k in ("reimburse", "rembes", "talangan", "ditalangi")
                ) or any(
                    k in barang_l for k in ("reimburse", "rembes", "talangan", "ditalangi")
                )
                if has_reimb_keyword:
                    item["is_reimbursement"] = True
                    if not item.get("keterangan") or item.get("keterangan") == "-":
                        item["keterangan"] = "Ongkir ditalangi karyawan"
                else:
                    item["is_reimbursement"] = False

            normalized_items.append(item)
        parsed["items"] = normalized_items

        return parsed

    except httpx.TimeoutException as e:
        return await _log_sumopod_error(operation, "timeout", f"Koneksi ke Sumopod timeout: {e}", details=str(e))
    except httpx.HTTPError as e:
        return await _log_sumopod_error(operation, "network_error", f"Gagal terhubung ke Sumopod: {e}", details=str(e))
    except (json.JSONDecodeError, KeyError, IndexError, TypeError) as e:
        return await _log_sumopod_error(
            operation, "invalid_response", f"Format respons Sumopod tidak valid: {e}", details=str(e)
        )
    except Exception as e:
        return await _log_sumopod_error(
            operation, "runtime_error", str(e), details=f"{type(e).__name__}: {e}"
        )


# ──────────────────────────────────────────────
# Public API: text / image / voice
# ──────────────────────────────────────────────

async def call_ai_text(text: str) -> dict:
    """Ekstrak data dari teks biasa. Port dari callSumopodText."""
    messages = [
        {"role": "system", "content": get_system_prompt()},
        {"role": "user", "content": f'Input: "{text}"'},
    ]
    with ai_operation_context("extract_text"):
        return await _execute_fetch(messages)


async def call_ai_image(base64_image: str, caption: str = "") -> dict:
    """Ekstrak data dari foto struk. Port dari callSumopodImage."""
    opt_b64, mime_type = await asyncio.to_thread(optimize_image_base64_sync, base64_image)
    messages = [
        {"role": "system", "content": get_system_prompt()},
        {
            "role": "user",
            "content": [
                {"type": "text", "text": f'Caption: "{caption}"'},
                {
                    "type": "image_url",
                    "image_url": {"url": f"data:{mime_type};base64,{opt_b64}"},
                },
            ],
        },
    ]
    with ai_operation_context("extract_image"):
        return await _execute_fetch(messages)


async def call_ai_invoice_for_po(
    base64_image: str,
    po_items: list[dict],
    *,
    supplier_name: str | None = None,
) -> dict:
    """
    Ekstrak gambar invoice supplier sekaligus memasangkan tiap baris nota
    ke daftar item Purchase Request (PO) yang sedang dipesan.
    """
    opt_b64, mime_type = await asyncio.to_thread(optimize_image_base64_sync, base64_image)
    po_context_json = json.dumps(po_items, ensure_ascii=False)
    extra_rules = (
        "\nAturan Khusus Pencocokan Invoice dengan Request Belanja (PO):\n"
        "- Pada faktur/invoice supplier, perhatikan apakah tertulis status Tempo / Kredit / Belum Lunas / DP atau tanggal Jatuh Tempo. "
        "Jika tertulis Tempo atau ada tanggal jatuh tempo, isi 'status_pembayaran' = 'Belum Lunas' dan isi 'jatuh_tempo' (YYYY-MM-DD).\n"
        "- Bandingkan setiap barang di gambar invoice dengan daftar item PO yang diberikan user.\n"
        "- Pada setiap objek di array 'items', WAJIB tambahkan field:\n"
        "  * 'matched_po_item_id': integer ID dari item PO yang paling cocok, atau null jika item tambahan/tidak ada di PO.\n"
        "  * 'match_note': catatan singkat alasan kecocokan/selisih jika relevan (atau null).\n"
        "- Jangan mengarang barang PO jika barang tersebut tidak tertulis di gambar invoice."
    )
    sup_hint = f"Supplier target: {supplier_name}\n" if supplier_name else ""
    user_text = (
        f"Ekstrak seluruh baris belanja dari gambar invoice ini secara teliti.\n"
        f"{sup_hint}"
        f"Daftar Item Request Belanja (PO) untuk dicocokkan:\n{po_context_json}"
    )
    messages = [
        {"role": "system", "content": get_system_prompt(extra=extra_rules)},
        {
            "role": "user",
            "content": [
                {"type": "text", "text": user_text},
                {
                    "type": "image_url",
                    "image_url": {"url": f"data:{mime_type};base64,{opt_b64}"},
                },
            ],
        },
    ]
    with ai_operation_context("extract_po_invoice"):
        return await _execute_fetch(messages, preserve_explicit_payment_status=True)


async def call_ai_voice(base64_audio: str) -> dict:
    """Transkripsi & ekstrak dari voice note. Port dari callSumopodVoice."""
    messages = [
        {
            "role": "system",
            "content": get_system_prompt(extra="Ekstra: Ekstrak data dari transkrip audio."),
        },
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
    with ai_operation_context("extract_voice"):
        return await _execute_fetch(messages)


async def call_ai_fix_categories(items_to_fix: list[dict]) -> dict:
    """
    Minta AI untuk fix kategori yang tidak valid.
    Port dari runAutoFix di GAS.
    """
    categories_str = ", ".join(settings.valid_categories)
    prompt = (
        f"Perbaiki kategori dari data belanja berikut. Patuhi aturan ini: "
        f"Bunga/bunga artificial/cake base/tatakan kue/stiker -> \"Kemasan\". "
        f"Light box/poster -> \"Asset\". Iuran/sumbangan/kerja bakti -> \"Iuran\". "
        f"Gaji/upah/bonus/lembur -> \"Gaji\". Sewa ruko/toko -> \"Sewa\". "
        f"Iklan/endorse/promosi -> \"Marketing\". Langganan app/POS/software/hosting -> \"Software\". "
        f"Servis mesin/AC/showcase -> \"Maintenance\". "
        f"Selain itu, cocokkan dengan daftar ini: {categories_str}.\n\n"
        f"Data Salah:\n{json.dumps(items_to_fix, ensure_ascii=False)}\n\n"
        f"WAJIB keluarkan HANYA JSON:\n"
        f'{{ "items": [ {{ "row": <angka_baris>, "kategori_baru": "<Kategori_Valid>" }} ] }}'
    )
    messages = [
        {"role": "system", "content": "Anda auditor data keuangan."},
        {"role": "user", "content": prompt},
    ]
    with ai_operation_context("autofix_categories"):
        return await _execute_fetch(messages)
