import React, { useEffect, useMemo, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DirtyCloseConfirmDialog,
  useDirtyCloseConfirm,
} from "@/components/common/DirtyCloseGuard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AdaptiveSelect } from "@/components/ui/searchable-select";
import {
  convertQtyBetweenUnits,
  suggestBaseUnitFromUnit,
} from "./PackagingVariantsEditor";
import { formatDateId, formatRupiah, formatUnitRupiah } from "@/lib/formatters";
import { formatConversionQty } from "@/lib/packagingConversion";
import type { MasterItem, MasterItemPackaging } from "@/types";
import { toast } from "sonner";

export interface SimpleMasterItemSubmitPayload {
  item_name: string;
  category: string;
  default_supplier: string;
  aliases: string;
  satuan_beli: string;
  satuan_ecer: string;
  tipe_satuan: "keduanya" | "paket" | "ecer";
  isi_paket: string;
  satuan_resep: string | null;
  konversi_resep: number | null;
  estimated_price?: number | null;
  packagings?: MasterItemPackaging[];
}

interface SimpleMasterItemDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editingItem: MasterItem | null;
  categories: string[];
  units: string[];
  recipeUnitOptions: string[];
  isSubmitting: boolean;
  onSubmit: (payload: SimpleMasterItemSubmitPayload) => void;
  onSwitchToFull: () => void;
}

export const SimpleMasterItemDialog: React.FC<SimpleMasterItemDialogProps> = ({
  open,
  onOpenChange,
  editingItem,
  categories,
  units,
  recipeUnitOptions,
  isSubmitting,
  onSubmit,
  onSwitchToFull,
}) => {
  const [itemName, setItemName] = useState("");
  const [category, setCategory] = useState(categories[0] || "Bahan Kue");
  const [satuanBeli, setSatuanBeli] = useState("Pcs");
  const [satuanResep, setSatuanResep] = useState("Gram");
  const [konversiResep, setKonversiResep] = useState("");
  const [estimatedPrice, setEstimatedPrice] = useState("");
  const [initialSnapshot, setInitialSnapshot] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setInitialSnapshot(null);
      return;
    }
    if (editingItem) {
      const nextName = editingItem.item_name || "";
      const nextCat = editingItem.category || categories[0] || "Bahan Kue";
      const nextBeli = editingItem.satuan_beli || "Pcs";
      const nextResep =
        editingItem.satuan_resep || suggestBaseUnitFromUnit(nextBeli) || "";
      const nextKonv =
        editingItem.konversi_resep && editingItem.konversi_resep > 0
          ? String(editingItem.konversi_resep)
          : "";
      const nextEst =
        editingItem.estimated_price && editingItem.estimated_price > 0
          ? String(editingItem.estimated_price)
          : "";

      setItemName(nextName);
      setCategory(nextCat);
      setSatuanBeli(nextBeli);
      setSatuanResep(nextResep);
      setKonversiResep(nextKonv);
      setEstimatedPrice(nextEst);
      setInitialSnapshot(
        JSON.stringify({
          itemName: nextName,
          category: nextCat,
          satuanBeli: nextBeli,
          satuanResep: nextResep,
          konversiResep: nextKonv,
          estimatedPrice: nextEst,
        })
      );
    } else {
      const defaultCat = categories[0] || "Bahan Kue";
      setItemName("");
      setCategory(defaultCat);
      setSatuanBeli("Pcs");
      setSatuanResep("Gram");
      setKonversiResep("");
      setEstimatedPrice("");
      setInitialSnapshot(
        JSON.stringify({
          itemName: "",
          category: defaultCat,
          satuanBeli: "Pcs",
          satuanResep: "Gram",
          konversiResep: "",
          estimatedPrice: "",
        })
      );
    }
  }, [open, editingItem, categories]);

  const currentSnapshot = JSON.stringify({
    itemName,
    category,
    satuanBeli,
    satuanResep,
    konversiResep,
    estimatedPrice,
  });

  const closeGuard = useDirtyCloseConfirm(
    Boolean(open && initialSnapshot !== null && currentSnapshot !== initialSnapshot),
    () => onOpenChange(false)
  );

  const hasLatestPrice = Boolean(editingItem && editingItem.last_unit_price > 0);
  const parsedKonv = konversiResep.trim() === "" ? 0 : Number(konversiResep);
  const hasValidKonv = Number.isFinite(parsedKonv) && parsedKonv > 0 && Boolean(satuanResep.trim());
  const parsedEst = estimatedPrice.trim() === "" ? 0 : Number(estimatedPrice);

  const conversionUnchanged = Boolean(
    editingItem &&
      editingItem.konversi_resep &&
      hasValidKonv &&
      Math.abs(parsedKonv - editingItem.konversi_resep) < 1e-6 &&
      satuanResep.trim().toLowerCase() === (editingItem.satuan_resep || "").toLowerCase() &&
      satuanBeli.trim().toLowerCase() === (editingItem.satuan_beli || "").toLowerCase()
  );

  const liveRecipeUnitPrice = useMemo(() => {
    if (!hasValidKonv) return null;
    if (hasLatestPrice && editingItem) {
      if (
        conversionUnchanged &&
        editingItem.recipe_unit_price &&
        editingItem.recipe_unit_price > 0
      ) {
        return editingItem.recipe_unit_price;
      }
      return editingItem.last_unit_price / parsedKonv;
    }
    if (Number.isFinite(parsedEst) && parsedEst > 0) {
      return parsedEst / parsedKonv;
    }
    return null;
  }, [
    hasValidKonv,
    hasLatestPrice,
    editingItem,
    conversionUnchanged,
    parsedKonv,
    parsedEst,
  ]);

  const handlePurchaseUnitChange = (nextUnit: string) => {
    setSatuanBeli(nextUnit);
    const suggested = suggestBaseUnitFromUnit(nextUnit);
    if (suggested) {
      const converted = convertQtyBetweenUnits(1, nextUnit, suggested);
      if (converted && converted > 0) {
        if (!konversiResep.trim() || !editingItem) {
          setSatuanResep(suggested);
          setKonversiResep(String(converted));
        }
      }
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = itemName.trim();
    if (!cleanName) {
      toast.error("Nama item wajib diisi.");
      return;
    }
    const cleanBeli = satuanBeli.trim() || "Pcs";
    const cleanResep = satuanResep.trim();
    if (konversiResep.trim() !== "" && (!Number.isFinite(parsedKonv) || parsedKonv <= 0)) {
      toast.error("Isi konversi resep harus berupa angka lebih dari 0.");
      return;
    }
    if (cleanResep && konversiResep.trim() === "") {
      toast.error("Isi jumlah satuan resep untuk 1 " + cleanBeli + " (atau kosongkan satuan resep).");
      return;
    }
    if (
      !hasLatestPrice &&
      estimatedPrice.trim() !== "" &&
      (!Number.isFinite(parsedEst) || parsedEst < 0)
    ) {
      toast.error("Harga perkiraan harus berupa angka valid (0 atau lebih).");
      return;
    }

    const finalResep = cleanResep && parsedKonv > 0 ? cleanResep : null;
    const finalKonv = finalResep ? parsedKonv : null;

    // Pertahankan data lanjutan (alias, supplier, kemasan non-default) saat edit dari mode simple
    let preservedPackagings: MasterItemPackaging[] | undefined = undefined;
    if (editingItem) {
      const existingPkgs = editingItem.packagings || [];
      if (existingPkgs.length > 0 && finalResep && finalKonv) {
        const defaultIdx = Math.max(
          0,
          existingPkgs.findIndex((p) => p.is_default)
        );
        preservedPackagings = existingPkgs.map((p, idx) => {
          if (idx !== defaultIdx) {
            return {
              label: p.label,
              purchase_unit: p.purchase_unit,
              retail_qty: p.retail_qty,
              retail_unit: p.retail_unit,
              base_qty: p.base_qty,
              base_unit: finalResep,
              keywords: p.keywords || "",
              is_default: p.is_default,
              is_active: p.is_active,
            };
          }
          return {
            label: `${cleanBeli} (${formatConversionQty(finalKonv)} ${finalResep})`.slice(0, 120),
            purchase_unit: cleanBeli,
            retail_qty: 1,
            retail_unit: cleanBeli,
            base_qty: finalKonv,
            base_unit: finalResep,
            keywords: p.keywords || "",
            is_default: true,
            is_active: p.is_active !== false,
          };
        });
      } else if (existingPkgs.length === 0 && finalResep && finalKonv) {
        preservedPackagings = [
          {
            label: `${cleanBeli} (${formatConversionQty(finalKonv)} ${finalResep})`.slice(0, 120),
            purchase_unit: cleanBeli,
            retail_qty: 1,
            retail_unit: cleanBeli,
            base_qty: finalKonv,
            base_unit: finalResep,
            keywords: "",
            is_default: true,
            is_active: true,
          },
        ];
      }
    } else if (finalResep && finalKonv) {
      preservedPackagings = [
        {
          label: `${cleanBeli} (${formatConversionQty(finalKonv)} ${finalResep})`.slice(0, 120),
          purchase_unit: cleanBeli,
          retail_qty: 1,
          retail_unit: cleanBeli,
          base_qty: finalKonv,
          base_unit: finalResep,
          keywords: "",
          is_default: true,
          is_active: true,
        },
      ];
    }

    const payload: SimpleMasterItemSubmitPayload = {
      item_name: cleanName,
      category,
      default_supplier: editingItem?.default_supplier || "-",
      aliases: editingItem?.aliases || "",
      satuan_beli: cleanBeli,
      satuan_ecer:
        editingItem && (editingItem.packagings?.length || 0) > 1
          ? editingItem.satuan_ecer || cleanBeli
          : cleanBeli,
      tipe_satuan:
        editingItem && editingItem.tipe_satuan
          ? editingItem.tipe_satuan
          : "paket",
      isi_paket:
        finalResep && finalKonv
          ? `${formatConversionQty(finalKonv)} ${finalResep}`
          : editingItem?.isi_paket || "",
      satuan_resep: finalResep,
      konversi_resep: finalKonv,
      ...(!hasLatestPrice
        ? {
            estimated_price:
              estimatedPrice.trim() !== "" && parsedEst > 0 ? parsedEst : null,
          }
        : {}),
      ...(preservedPackagings ? { packagings: preservedPackagings } : {}),
    };

    onSubmit(payload);
  };

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next) closeGuard.requestClose();
        }}
      >
        <DialogContent className="sm:max-w-md max-h-[90vh] overflow-y-auto rounded-xl p-5 sm:p-6">
          <DialogHeader className="pb-3 border-b border-border/80">
            <DialogTitle className="text-base font-bold tracking-tight text-foreground">
              {editingItem ? "Edit Item (Simple)" : "Tambah Item (Simple)"}
            </DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground">
              Isi nama, kategori, konversi satuan utama, dan harga.
            </DialogDescription>
          </DialogHeader>

          <form noValidate onSubmit={handleSubmit} className="space-y-4 pt-2">
            <div className="space-y-1">
              <label
                htmlFor="simple-item-name"
                className="text-xs font-medium text-foreground block"
              >
                Nama Item <span className="text-rose-500">*</span>
              </label>
              <Input
                id="simple-item-name"
                placeholder="Contoh: Matcha Powder"
                value={itemName}
                onChange={(e) => setItemName(e.target.value)}
                className="h-9 text-xs"
                autoFocus
                required
              />
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium text-foreground block">
                Kategori
              </label>
              <AdaptiveSelect
                value={category}
                onValueChange={setCategory}
                options={categories}
                placeholder="Pilih kategori..."
                searchPlaceholder="Cari kategori..."
              />
            </div>

            {/* Konversi Satuan Utama (1 baris ringkas) */}
            <div className="pt-3 border-t border-border/70 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-foreground">
                  Konversi Satuan
                </span>
                {hasValidKonv && (
                  <span className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">
                    1 {satuanBeli || "Beli"} = {formatConversionQty(parsedKonv)} {satuanResep}
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
                <div className="sm:col-span-4 space-y-1 min-w-0">
                  <label className="text-[11px] font-medium text-muted-foreground block">
                    Satuan Beli
                  </label>
                  <AdaptiveSelect
                    value={satuanBeli}
                    onValueChange={handlePurchaseUnitChange}
                    options={units}
                    creatable={true}
                    creatablePrefix="Satuan"
                    placeholder="Pouch / Box..."
                  />
                </div>

                <div className="sm:col-span-4 space-y-1 min-w-0">
                  <label
                    htmlFor="simple-item-konv"
                    className="text-[11px] font-medium text-muted-foreground block"
                  >
                    Isi per 1 {satuanBeli || "Beli"}
                  </label>
                  <Input
                    id="simple-item-konv"
                    type="number"
                    inputMode="decimal"
                    min={0.0001}
                    step="any"
                    placeholder="250"
                    value={konversiResep}
                    onChange={(e) => setKonversiResep(e.target.value)}
                    className="h-9 text-xs tabular-nums"
                  />
                </div>

                <div className="sm:col-span-4 space-y-1 min-w-0">
                  <label className="text-[11px] font-medium text-muted-foreground block">
                    Satuan Resep
                  </label>
                  <AdaptiveSelect
                    value={satuanResep}
                    onValueChange={setSatuanResep}
                    options={[
                      { value: "", label: "Kosongkan" },
                      ...recipeUnitOptions.map((u) => ({ value: u, label: u })),
                    ]}
                    creatable={true}
                    creatablePrefix="Satuan"
                    placeholder="Gram / ml..."
                  />
                </div>
              </div>
            </div>

            {/* Harga & Harga per Resep */}
            <div className="pt-3 border-t border-border/70 space-y-2">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-xs font-semibold text-foreground">
                  {hasLatestPrice ? "Harga Terakhir" : "Harga Perkiraan"}
                </span>
                <span className="text-[11px] text-muted-foreground">
                  {hasLatestPrice && editingItem?.last_price_date
                    ? `Belanja ${formatDateId(editingItem.last_price_date)}`
                    : hasLatestPrice
                    ? "Dari transaksi belanja"
                    : "Belum ada transaksi belanja"}
                </span>
              </div>

              <div className="rounded-lg border border-border/80 bg-muted/25 p-3 grid grid-cols-1 sm:grid-cols-2 gap-3 items-start">
                {hasLatestPrice && editingItem ? (
                  <div className="space-y-0.5 min-w-0">
                    <span className="text-[11px] font-medium text-muted-foreground block">
                      Per {satuanBeli || "Beli"}
                    </span>
                    <div className="text-sm font-semibold text-foreground tabular-nums">
                      {formatRupiah(editingItem.last_unit_price)}
                    </div>
                  </div>
                ) : (
                  <div className="space-y-1 min-w-0">
                    <label
                      htmlFor="simple-item-est-price"
                      className="text-[11px] font-medium text-muted-foreground block"
                    >
                      Per {satuanBeli || "Beli"} (Opsional)
                    </label>
                    <div className="relative">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs text-muted-foreground pointer-events-none">
                        Rp
                      </span>
                      <Input
                        id="simple-item-est-price"
                        type="number"
                        inputMode="decimal"
                        min={0}
                        step="any"
                        placeholder="45000"
                        value={estimatedPrice}
                        onChange={(e) => setEstimatedPrice(e.target.value)}
                        className="h-9 pl-8 text-xs tabular-nums bg-background"
                      />
                    </div>
                  </div>
                )}

                <div className="space-y-0.5 min-w-0">
                  <span className="text-[11px] font-medium text-muted-foreground block">
                    Harga per Resep
                  </span>
                  {liveRecipeUnitPrice !== null && satuanResep.trim() ? (
                    <div className="text-sm font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">
                      {hasLatestPrice ? "" : "~"}
                      {formatUnitRupiah(liveRecipeUnitPrice)} / {satuanResep}
                    </div>
                  ) : (
                    <div className="text-xs text-muted-foreground">
                      {!hasValidKonv ? "Isi konversi dahulu" : "Isi harga perkiraan"}
                    </div>
                  )}
                </div>
              </div>
            </div>

            <DialogFooter className="pt-3 border-t border-border/70 flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-2">
              <button
                type="button"
                onClick={onSwitchToFull}
                className="text-xs text-muted-foreground hover:text-foreground underline underline-offset-2 text-center sm:text-left min-h-[36px] sm:min-h-0"
              >
                Buka Mode Lengkap
              </button>
              <div className="flex items-center justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={closeGuard.requestClose}
                  className="min-h-[44px] sm:min-h-[36px] px-4 text-xs"
                >
                  Batal
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  disabled={isSubmitting || !itemName.trim()}
                  className="min-h-[44px] sm:min-h-[36px] px-5 text-xs font-semibold"
                >
                  {isSubmitting
                    ? "Menyimpan..."
                    : editingItem
                    ? "Simpan Perubahan"
                    : "Simpan Item"}
                </Button>
              </div>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <DirtyCloseConfirmDialog
        open={closeGuard.confirmOpen}
        onOpenChange={closeGuard.setConfirmOpen}
        onConfirmDiscard={closeGuard.confirmDiscard}
        onCancel={closeGuard.cancelDiscard}
      />
    </>
  );
};
