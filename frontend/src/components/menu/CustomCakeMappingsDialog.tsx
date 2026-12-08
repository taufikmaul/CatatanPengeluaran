import React, { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createCustomCakeMapping,
  deleteCustomCakeMapping,
  getCustomCakeMappings,
  getProductionCatalog,
  syncProductionCatalog,
  updateCustomCakeMapping,
} from "@/lib/api";
import type { CustomCakeBaseMapping } from "@/types";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { toast } from "sonner";
import {
  AlertCircle,
  CakeSlice,
  CheckCircle2,
  Edit3,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";

interface CustomCakeMappingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export const CustomCakeMappingsDialog: React.FC<CustomCakeMappingsDialogProps> = ({
  open,
  onOpenChange,
}) => {
  const queryClient = useQueryClient();

  const [search, setSearch] = useState("");
  const [editingMapping, setEditingMapping] = useState<CustomCakeBaseMapping | null>(null);
  const [customFlavor, setCustomFlavor] = useState("");
  const [sizeLabel, setSizeLabel] = useState("16 cm");
  const [baseMenuId, setBaseMenuId] = useState<string>("");
  const [qtyPerUnit, setQtyPerUnit] = useState("1");
  const [isActive, setIsActive] = useState(true);
  const [lastSyncSummary, setLastSyncSummary] = useState<{
    created_menus: number;
    existing_menus: number;
    linked_base_ingredients: number;
    created_custom_mappings: number;
  } | null>(null);

  const {
    data: mappings = [],
    isLoading: mappingsLoading,
    isError: mappingsError,
    refetch: refetchMappings,
  } = useQuery({
    queryKey: ["custom-cake-mappings"],
    queryFn: () => getCustomCakeMappings(false),
    enabled: open,
  });

  const { data: catalog } = useQuery({
    queryKey: ["production-catalog"],
    queryFn: () => getProductionCatalog(),
    enabled: open,
  });

  const baseStockMenus = useMemo(() => {
    const all = catalog?.items || [];
    return all.filter((m) => m.item_type === "prepared");
  }, [catalog]);

  const flavorSuggestions = catalog?.custom_flavors || [
    "Double Choco",
    "Vanilla Fruit",
    "Red Velvet",
    "Mocca",
    "Strawberry",
    "Tiramisu",
    "Matcha",
    "Cream Cheese",
  ];

  const sizeSuggestions = catalog?.standard_sizes || [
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
  ];

  const filteredMappings = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return mappings;
    return mappings.filter(
      (m) =>
        m.custom_flavor.toLowerCase().includes(q) ||
        m.size_label.toLowerCase().includes(q) ||
        (m.base_menu_name || "").toLowerCase().includes(q)
    );
  }, [mappings, search]);

  const resetForm = () => {
    setEditingMapping(null);
    setCustomFlavor("");
    setSizeLabel("16 cm");
    setBaseMenuId(baseStockMenus[0] ? String(baseStockMenus[0].id) : "");
    setQtyPerUnit("1");
    setIsActive(true);
  };

  const syncMutation = useMutation({
    mutationFn: () => syncProductionCatalog(true),
    onSuccess: (res) => {
      setLastSyncSummary({
        created_menus: res.created_menus,
        existing_menus: res.existing_menus,
        linked_base_ingredients: res.linked_base_ingredients,
        created_custom_mappings: res.created_custom_mappings,
      });
      queryClient.invalidateQueries({ queryKey: ["custom-cake-mappings"] });
      queryClient.invalidateQueries({ queryKey: ["production-catalog"] });
      queryClient.invalidateQueries({ queryKey: ["menus"] });
      queryClient.invalidateQueries({ queryKey: ["base-cake-stock"] });
      toast.success(
        `Katalog produksi disinkronkan (${res.created_menus} menu baru, ${res.created_custom_mappings} mapping baru)`
      );
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.detail || "Gagal menyinkronkan katalog produksi.");
    },
  });

  const saveMutation = useMutation({
    mutationFn: async () => {
      const parsedBaseId = Number(baseMenuId);
      const parsedQty = Number(qtyPerUnit);
      if (!customFlavor.trim() || !sizeLabel.trim() || !Number.isFinite(parsedBaseId) || parsedBaseId <= 0) {
        throw new Error("Rasa custom, ukuran loyang, dan target Cake Stock wajib diisi.");
      }
      if (!Number.isFinite(parsedQty) || parsedQty <= 0) {
        throw new Error("Qty pemakaian base cake harus lebih dari 0.");
      }
      const payload = {
        custom_flavor: customFlavor.trim(),
        size_label: sizeLabel.trim(),
        base_menu_product_id: parsedBaseId,
        qty_per_unit: parsedQty,
        is_active: isActive,
      };
      if (editingMapping) {
        return updateCustomCakeMapping(editingMapping.id, payload);
      }
      return createCustomCakeMapping(payload);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["custom-cake-mappings"] });
      queryClient.invalidateQueries({ queryKey: ["production-catalog"] });
      toast.success(
        editingMapping ? "Mapping custom cake diperbarui." : "Mapping custom cake ditambahkan."
      );
      resetForm();
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.detail || err?.message || "Gagal menyimpan mapping.");
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: number) => deleteCustomCakeMapping(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["custom-cake-mappings"] });
      queryClient.invalidateQueries({ queryKey: ["production-catalog"] });
      toast.success("Mapping dihapus.");
      if (editingMapping) resetForm();
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.detail || "Gagal menghapus mapping.");
    },
  });

  const startEdit = (m: CustomCakeBaseMapping) => {
    setEditingMapping(m);
    setCustomFlavor(m.custom_flavor);
    setSizeLabel(m.size_label);
    setBaseMenuId(String(m.base_menu_product_id));
    setQtyPerUnit(String(m.qty_per_unit ?? 1));
    setIsActive(Boolean(m.is_active));
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto bg-[var(--ledger-surface)] border-[color:var(--ledger-hairline)]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-bold text-[var(--ledger-ink)]">
            <CakeSlice className="w-4 h-4 text-rose-600 dark:text-rose-400" />
            <span>Mapping Custom Cake &amp; Sinkronisasi Katalog Produksi</span>
          </DialogTitle>
          <DialogDescription className="text-xs text-[var(--ledger-muted)]">
            Tentukan kombinasi Rasa Custom + Ukuran Loyang yang otomatis memotong stok base cake (Cake Stock) saat staf mencatat produksi.
          </DialogDescription>
        </DialogHeader>

        {/* Flat Sync Strip inside Dialog */}
        <div className="pb-3 border-b border-[color:var(--ledger-hairline)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="text-xs font-semibold text-[var(--ledger-ink)]">
              Sinkronisasi Katalog Produksi Baku
            </div>
            <p className="text-[11px] text-[var(--ledger-muted)]">
              Membuat item Cake Stock (prepared), Cake Ready, &amp; Batch Pastry default serta mapping Custom jika belum ada. Aman dijalankan berulang (idempoten).
            </p>
            {lastSyncSummary && (
              <div className="inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                <span>
                  {lastSyncSummary.created_menus} menu baru, {lastSyncSummary.existing_menus} sudah ada,{" "}
                  {lastSyncSummary.linked_base_ingredients} resep linked,{" "}
                  {lastSyncSummary.created_custom_mappings} mapping baru.
                </span>
              </div>
            )}
          </div>
          <Button
            type="button"
            variant="outline"
            disabled={syncMutation.isPending}
            onClick={() => syncMutation.mutate()}
            className="ledger-press h-11 shrink-0 rounded-lg text-xs font-semibold gap-1.5 border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)]"
          >
            {syncMutation.isPending ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <RefreshCw className="w-4 h-4 text-[var(--brand-accent-ink)]" />
            )}
            <span>Sinkronkan Katalog</span>
          </Button>
        </div>

        {/* Inline Add / Edit Form */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            saveMutation.mutate();
          }}
          className="pb-3 border-b border-[color:var(--ledger-hairline)] space-y-3"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[var(--ledger-ink)]">
              {editingMapping ? `Edit Mapping #${editingMapping.id}` : "Tambah Mapping Custom Baru"}
            </span>
            {editingMapping && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={resetForm}
                className="h-7 px-2 text-xs text-[var(--ledger-muted)]"
              >
                <X className="w-3.5 h-3.5 mr-1" />
                Batal Edit
              </Button>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
            <div className="sm:col-span-3 space-y-1">
              <label htmlFor="map-flavor" className="text-[11px] font-semibold text-[var(--ledger-ink)] block">
                Rasa Custom
              </label>
              <Input
                id="map-flavor"
                list="custom-flavor-options"
                value={customFlavor}
                onChange={(e) => setCustomFlavor(e.target.value)}
                placeholder="Double Choco"
                className="h-10 text-xs"
                required
              />
              <datalist id="custom-flavor-options">
                {flavorSuggestions.map((f) => (
                  <option key={f} value={f} />
                ))}
              </datalist>
            </div>

            <div className="sm:col-span-3 space-y-1">
              <label htmlFor="map-size" className="text-[11px] font-semibold text-[var(--ledger-ink)] block">
                Ukuran Loyang
              </label>
              <Input
                id="map-size"
                list="custom-size-options"
                value={sizeLabel}
                onChange={(e) => setSizeLabel(e.target.value)}
                placeholder="16 cm"
                className="h-10 text-xs"
                required
              />
              <datalist id="custom-size-options">
                {sizeSuggestions.map((s) => (
                  <option key={s} value={s} />
                ))}
              </datalist>
            </div>

            <div className="sm:col-span-4 space-y-1">
              <label htmlFor="map-base-menu" className="text-[11px] font-semibold text-[var(--ledger-ink)] block">
                Target Cake Stock (Prepared)
              </label>
              <select
                id="map-base-menu"
                value={baseMenuId}
                onChange={(e) => setBaseMenuId(e.target.value)}
                required
                className="flex h-10 w-full rounded-md border border-input bg-background px-2.5 py-2 text-xs text-foreground ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <option value="">Pilih Cake Stock...</option>
                {baseStockMenus.map((m) => (
                  <option key={m.id} value={String(m.id)}>
                    {m.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="sm:col-span-2 space-y-1">
              <label htmlFor="map-qty" className="text-[11px] font-semibold text-[var(--ledger-ink)] block">
                Qty / Kue
              </label>
              <Input
                id="map-qty"
                type="number"
                inputMode="decimal"
                step="0.1"
                min="0.1"
                value={qtyPerUnit}
                onChange={(e) => setQtyPerUnit(e.target.value)}
                className="h-11 text-xs tabular-nums"
                required
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <label className="inline-flex items-center gap-2 text-xs text-[var(--ledger-ink)] cursor-pointer">
              <Switch checked={isActive} onCheckedChange={setIsActive} />
              <span>Aktif digunakan saat potong stok otomatis</span>
            </label>
            <Button
              type="submit"
              disabled={saveMutation.isPending || baseStockMenus.length === 0}
              className="ledger-press h-11 rounded-lg text-xs font-bold gap-1.5 bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white"
            >
              {saveMutation.isPending ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Plus className="w-4 h-4" />
              )}
              <span>{editingMapping ? "Simpan Perubahan" : "Tambah Mapping"}</span>
            </Button>
          </div>
        </form>

        {/* Mapping Table */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="relative flex-1">
              <Search className="w-3.5 h-3.5 text-[var(--ledger-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Cari rasa, ukuran, atau nama Cake Stock..."
                className="h-9 pl-8 text-xs"
              />
            </div>
            <Badge variant="outline" className="text-[11px] tabular-nums shrink-0">
              {filteredMappings.length} mapping
            </Badge>
          </div>

          {mappingsLoading ? (
            <div className="py-8 flex items-center justify-center gap-2 text-xs text-[var(--ledger-muted)]">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Memuat daftar mapping custom cake...</span>
            </div>
          ) : mappingsError ? (
            <div className="py-6 text-center space-y-2 text-xs">
              <AlertCircle className="w-5 h-5 text-rose-600 mx-auto" />
              <p className="text-[var(--ledger-ink)]">Gagal memuat mapping custom cake.</p>
              <Button type="button" variant="outline" size="sm" onClick={() => refetchMappings()}>
                Coba Lagi
              </Button>
            </div>
          ) : filteredMappings.length === 0 ? (
            <div className="py-8 text-center rounded-xl border border-dashed border-[color:var(--ledger-hairline)] text-xs text-[var(--ledger-muted)] space-y-1">
              <p className="font-medium text-[var(--ledger-ink)]">Belum ada mapping custom cake yang cocok.</p>
              <p>Klik tombol Sinkronkan Katalog di atas untuk membuat pasangan default secara otomatis.</p>
            </div>
          ) : (
            <div className="max-h-64 sheet-scroll-contain rounded-xl border border-[color:var(--ledger-hairline)] divide-y divide-[color:var(--ledger-hairline)]">
              {filteredMappings.map((m) => (
                <div
                  key={m.id}
                  className="px-3 py-2.5 flex items-center justify-between gap-3 text-xs hover:bg-[var(--ledger-recessed)]/70"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold text-[var(--ledger-ink)]">{m.custom_flavor}</span>
                      <Badge variant="outline" className="text-[10px] font-medium">
                        {m.size_label}
                      </Badge>
                      {!m.is_active && (
                        <Badge variant="outline" className="text-[10px] bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                          Nonaktif
                        </Badge>
                      )}
                    </div>
                    <div className="text-[11px] text-[var(--ledger-muted)] truncate">
                      Memotong {m.qty_per_unit}x{" "}
                      <span className="font-medium text-[var(--ledger-ink)]">
                        {m.base_menu_name || `Menu #${m.base_menu_product_id}`}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => startEdit(m)}
                      aria-label={`Edit mapping ${m.custom_flavor} ${m.size_label}`}
                      className="h-11 w-11 p-0 text-[var(--ledger-muted)] hover:text-[var(--brand-accent-ink)]"
                    >
                      <Edit3 className="w-4 h-4" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={deleteMutation.isPending}
                      onClick={() => deleteMutation.mutate(m.id)}
                      aria-label={`Hapus mapping ${m.custom_flavor} ${m.size_label}`}
                      className="h-11 w-11 p-0 text-[var(--ledger-muted)] hover:text-[var(--signal-unpaid)]"
                    >
                      <Trash2 className="w-4 h-4" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
};
