"""
app/agent/steward/unit_agent.py — Agent 3: Unit & Packaging Agent.
Memvalidasi kompatibilitas satuan resep/base_unit dan mengusulkan upgrade
MasterItemPackaging secara deterministik sebelum merge dieksekusi.
"""
from app.agent.steward.schemas import (
    AgentObservation,
    SuggestedPackaging,
    UnitCompatibilityResult,
)
from app.models.master_item import MasterItem
from app.services.master_item_service import (
    _convert_direct_qty_to_base,
    infer_recipe_unit_conversion,
    normalize_recipe_unit,
)


def _effective_base_unit(item: MasterItem) -> str | None:
    if item.packagings:
        default_pkg = next((p for p in item.packagings if p.is_default), None) or item.packagings[0]
        if default_pkg.base_unit:
            return normalize_recipe_unit(default_pkg.base_unit) or default_pkg.base_unit
    if item.satuan_resep:
        return normalize_recipe_unit(item.satuan_resep) or item.satuan_resep
    return None


def _inferred_packaging_for_item(item: MasterItem, base_unit_hint: str | None) -> SuggestedPackaging | None:
    """Coba infer kemasan dasar dari nama/satuan item bila item belum memiliki packagings."""
    sat_resep = item.satuan_resep
    konv = item.konversi_resep
    if not sat_resep or not konv or konv <= 0:
        inferred = infer_recipe_unit_conversion(
            item_name=item.item_name,
            satuan_beli=item.satuan_beli,
            satuan_ecer=item.satuan_ecer,
            isi_paket=item.isi_paket,
        )
        if isinstance(inferred, tuple) and len(inferred) >= 2:
            sat_resep, konv = inferred[0], inferred[1]
        elif isinstance(inferred, dict):
            sat_resep = inferred.get("satuan_resep")
            konv = inferred.get("konversi_resep")

    if not sat_resep or not konv or float(konv) <= 0:
        return None

    norm_base = normalize_recipe_unit(sat_resep) or sat_resep
    if base_unit_hint:
        converted, _ = _convert_direct_qty_to_base(1.0, norm_base, base_unit_hint)
        if converted is None:
            return None

    purchase_unit = (item.satuan_beli or "Pcs").strip() or "Pcs"
    retail_unit = (item.satuan_ecer or purchase_unit).strip() or purchase_unit
    return SuggestedPackaging(
        label=f"{purchase_unit} ({float(konv):g} {norm_base})",
        purchase_unit=purchase_unit,
        retail_qty=1.0,
        retail_unit=retail_unit,
        base_qty=float(konv),
        base_unit=norm_base,
        keywords=item.item_name,
    )


def evaluate_unit_compatibility(
    target: MasterItem,
    sources: list[MasterItem],
) -> AgentObservation[UnitCompatibilityResult]:
    """
    Cek kompatibilitas base_unit antara target dan sources secara deterministik.
    Menangani Kasus 1 (target belum punya satuan_resep -> warisi dari source + usulkan packaging)
    dan mencegah tabrakan satuan dasar (contoh: Gram vs Ml / Pcs).
    """
    warnings: list[str] = []
    suggested_packagings: list[SuggestedPackaging] = []

    target_base = _effective_base_unit(target)
    source_bases = [_effective_base_unit(s) for s in sources]

    chosen_base = target_base or next((b for b in source_bases if b), None)
    requires_upgrade = False

    if not target_base and chosen_base:
        requires_upgrade = True
        warnings.append(
            f"Target '{target.item_name}' belum memiliki satuan_resep; akan mewarisi '{chosen_base}' dari item sumber."
        )

    compatible = True
    if chosen_base:
        for item in [target, *sources]:
            for p in item.packagings:
                converted, _ = _convert_direct_qty_to_base(1.0, p.base_unit, chosen_base)
                if converted is None:
                    compatible = False
                    warnings.append(
                        f"Satuan resep '{p.base_unit}' pada kemasan '{p.label}' ({item.item_name}) "
                        f"tidak kompatibel dengan '{chosen_base}'."
                    )
            if not item.packagings and item.satuan_resep:
                converted, _ = _convert_direct_qty_to_base(1.0, item.satuan_resep, chosen_base)
                if converted is None:
                    compatible = False
                    warnings.append(
                        f"Satuan resep '{item.satuan_resep}' pada '{item.item_name}' "
                        f"tidak kompatibel dengan '{chosen_base}'."
                    )

    suggested_sat_resep: str | None = None
    suggested_konv: float | None = None
    for s in sources:
        if s.satuan_resep and s.konversi_resep and float(s.konversi_resep) > 0:
            if not target.satuan_resep or not target.konversi_resep:
                suggested_sat_resep = normalize_recipe_unit(s.satuan_resep) or s.satuan_resep
                suggested_konv = float(s.konversi_resep)
                requires_upgrade = True
            if not s.packagings:
                pkg = _inferred_packaging_for_item(s, chosen_base)
                if pkg is not None:
                    suggested_packagings.append(pkg)
                    requires_upgrade = True
        elif not s.packagings:
            pkg = _inferred_packaging_for_item(s, chosen_base)
            if pkg is not None:
                suggested_packagings.append(pkg)
                requires_upgrade = True

    result = UnitCompatibilityResult(
        compatible=compatible,
        base_unit=chosen_base,
        requires_target_packaging_upgrade=requires_upgrade,
        warnings=warnings,
        suggested_satuan_beli=target.satuan_beli,
        suggested_satuan_resep=suggested_sat_resep,
        suggested_konversi_resep=suggested_konv,
        suggested_packagings=suggested_packagings,
    )

    if not compatible:
        return AgentObservation(
            status="warning",
            summary=f"Satuan antara '{target.item_name}' dan item sumber tidak kompatibel.",
            data=result,
            next_actions=["Samakan satuan_resep sebelum menyetujui merge."],
        )

    summary = (
        f"Satuan kompatibel (base_unit={chosen_base or 'belum ditentukan'})."
        + (" Perlu upgrade packaging target." if requires_upgrade else "")
    )
    return AgentObservation(status="success", summary=summary, data=result)
