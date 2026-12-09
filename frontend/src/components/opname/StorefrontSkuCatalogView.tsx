import React, { useMemo, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createStorefrontSku, getProductionCatalog, getStorefrontSkus, toggleStorefrontSku } from "@/lib/api";
import type { StorefrontSkuCreatePayload, StorefrontSkuItem } from "@/types";
import { formatRupiah } from "@/lib/formatters";
import {
  extractOpnameErrorMessage,
  getStorefrontCategoryTheme,
  STOREFRONT_UNIT_OPTIONS,
} from "./opnameUtils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  Loader2,
  PackagePlus,
  PauseCircle,
  RefreshCw,
  Search,
  Sparkles,
  Tag,
} from "lucide-react";

interface StorefrontSkuCatalogViewProps {
  canManageSkus: boolean;
}

export const StorefrontSkuCatalogView: React.FC<StorefrontSkuCatalogViewProps> = ({
  canManageSkus,
}) => {
  const queryClient = useQueryClient();
  const [includeInactive, setIncludeInactive] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState<string>("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const [isAddOpen, setIsAddOpen] = useState(false);

  const [newName, setNewName] = useState("");
  const [newCode, setNewCode] = useState("");
  const [newCategory, setNewCategory] = useState("Cake Ready");
  const [newParentGroup, setNewParentGroup] = useState("");
  const [newUnit, setNewUnit] = useState<"pcs" | "slice" | "box">("pcs");
  const [newDefaultPrice, setNewDefaultPrice] = useState("");
  const [newIsSeasonal, setNewIsSeasonal] = useState(false);
  const [newMenuProductId, setNewMenuProductId] = useState<string>("");
  const [newNotes, setNewNotes] = useState("");

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ["storefront-skus", includeInactive],
    queryFn: () => getStorefrontSkus(includeInactive),
    placeholderData: keepPreviousData,
  });

  const { data: prodCatalog } = useQuery({
    queryKey: ["production-catalog"],
    queryFn: () => getProductionCatalog(),
    enabled: canManageSkus && isAddOpen,
  });

  const linkableMenus = useMemo(() => {
    return prodCatalog?.items || [];
  }, [prodCatalog?.items]);

  const categories = useMemo(() => data?.categories || [], [data?.categories]);
  const items = useMemo(() => data?.items || [], [data?.items]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter((sku) => {
      if (selectedCategory !== "ALL" && sku.category !== selectedCategory) return false;
      if (!q) return true;
      return (
        sku.name.toLowerCase().includes(q) ||
        (sku.code || "").toLowerCase().includes(q) ||
        sku.category.toLowerCase().includes(q)
      );
    });
  }, [items, selectedCategory, searchQuery]);

  const createMutation = useMutation({
    mutationFn: (payload: StorefrontSkuCreatePayload) => createStorefrontSku(payload),
    onSuccess: (res) => {
      toast.success(`SKU '${res.item.name}' ditambahkan.`);
      setIsAddOpen(false);
      setNewName("");
      setNewCode("");
      setNewParentGroup("");
      setNewDefaultPrice("");
      setNewNotes("");
      setNewIsSeasonal(false);
      setNewMenuProductId("");
      queryClient.invalidateQueries({ queryKey: ["storefront-skus"] });
      queryClient.invalidateQueries({ queryKey: ["storefront-opname-daily"] });
      queryClient.invalidateQueries({ queryKey: ["production-catalog"] });
    },
    onError: (err) => {
      toast.error(extractOpnameErrorMessage(err, "Gagal menambahkan SKU etalase."));
    },
  });

  const toggleMutation = useMutation({
    mutationFn: (skuId: number) => toggleStorefrontSku(skuId),
    onSuccess: (res) => {
      toast.success(
        res.item.is_active
          ? `'${res.item.name}' diaktifkan.`
          : `'${res.item.name}' diarsipkan.`
      );
      queryClient.invalidateQueries({ queryKey: ["storefront-skus"] });
      queryClient.invalidateQueries({ queryKey: ["storefront-opname-daily"] });
    },
    onError: (err) => {
      toast.error(extractOpnameErrorMessage(err, "Gagal mengubah status SKU."));
    },
  });

  const handleCreateSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanedName = newName.trim();
    if (!cleanedName) {
      toast.error("Nama produk wajib diisi.");
      return;
    }
    const priceNum = Number(newDefaultPrice || 0);
    const parsedMenuId = newMenuProductId ? Number(newMenuProductId) : null;
    createMutation.mutate({
      name: cleanedName,
      code: newCode.trim() || null,
      category: newCategory || categories[0] || "Cake Ready",
      parent_group: newParentGroup.trim() || null,
      unit: newUnit,
      menu_product_id: parsedMenuId && Number.isFinite(parsedMenuId) ? parsedMenuId : null,
      default_price: Number.isFinite(priceNum) && priceNum >= 0 ? priceNum : 0,
      is_seasonal_variant: newIsSeasonal,
      notes: newNotes.trim() || null,
    });
  };

  if (isLoading && !data) {
    return (
      <div className="space-y-2.5">
        <Skeleton className="h-[96px] w-full rounded-xl" />
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,280px),1fr))] gap-2.5">
          <Skeleton className="h-[88px] w-full rounded-xl" />
          <Skeleton className="h-[88px] w-full rounded-xl" />
          <Skeleton className="h-[88px] w-full rounded-xl" />
        </div>
      </div>
    );
  }

  if (isError) {
    return (
      <div className="rounded-xl border border-[var(--signal-unpaid-border)] bg-[var(--signal-unpaid-soft)] p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-2.5 text-sm text-[var(--signal-unpaid)]">
          <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold">Gagal memuat katalog SKU etalase</p>
            <p className="text-xs opacity-90">
              {extractOpnameErrorMessage(error, "Periksa koneksi lalu coba lagi.")}
            </p>
          </div>
        </div>
        <Button
          type="button"
          variant="outline"
          onClick={() => refetch()}
          className="min-h-[44px] border-[var(--signal-unpaid-border)] bg-[var(--ledger-surface)]"
        >
          <RefreshCw className="w-4 h-4 mr-1.5" />
          Muat Ulang
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-2.5 sm:space-y-3">
      {/* Compact Toolbar */}
      <div className="rounded-xl border border-[var(--ledger-hairline)] bg-[var(--ledger-surface)] p-2.5 sm:p-3 space-y-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <div className="relative flex-1 min-w-0">
            <Search className="w-4 h-4 text-[var(--ledger-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <Input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Cari produk atau SKU..."
              aria-label="Cari SKU etalase"
              enterKeyHint="search"
              className="pl-8 h-11 rounded-xl bg-[var(--ledger-canvas)]"
            />
          </div>

          <button
            type="button"
            aria-pressed={includeInactive}
            onClick={() => setIncludeInactive((v) => !v)}
            className={cn(
              "ledger-press inline-flex items-center gap-1.5 min-h-[44px] px-2.5 rounded-xl border text-xs font-semibold shrink-0 transition-colors",
              includeInactive
                ? "bg-[var(--brand-soft)] border-[var(--brand-soft-border)] text-[var(--brand-soft-ink)]"
                : "bg-[var(--ledger-canvas)] border-[var(--ledger-hairline)] text-[var(--ledger-muted)]"
            )}
          >
            <Eye className="w-3.5 h-3.5 shrink-0" />
            <span>Arsip</span>
          </button>

          {canManageSkus && (
            <Button
              type="button"
              onClick={() => {
                if (categories.length > 0 && !categories.includes(newCategory)) {
                  setNewCategory(categories[0]);
                }
                setIsAddOpen(true);
              }}
              className="min-h-[44px] rounded-xl bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white font-semibold px-3 shrink-0"
            >
              <PackagePlus className="w-4 h-4 sm:mr-1.5" />
              <span className="hidden sm:inline">Tambah SKU</span>
              <span className="sm:hidden">SKU</span>
            </Button>
          )}
        </div>

        {/* Category Filter Strip */}
        <div className="no-scrollbar touch-pan-y snap-x snap-mandatory flex flex-nowrap sm:flex-wrap items-center gap-1.5 overflow-x-auto sm:overflow-visible">
          <button
            type="button"
            onClick={() => setSelectedCategory("ALL")}
            className={cn(
              "ledger-press snap-start min-h-[44px] sm:min-h-[36px] px-3 rounded-xl text-xs font-semibold shrink-0 border transition-colors",
              selectedCategory === "ALL"
                ? "bg-[var(--brand-accent)] border-[var(--brand-accent)] text-white"
                : "bg-[var(--ledger-canvas)] border-[var(--ledger-hairline)] text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
            )}
          >
            Semua ({items.length})
          </button>
          {categories.map((cat) => {
            const count = items.filter((s) => s.category === cat).length;
            const catTheme = getStorefrontCategoryTheme(cat);
            const isSelected = selectedCategory === cat;
            return (
              <button
                key={cat}
                type="button"
                aria-pressed={isSelected}
                onClick={() => setSelectedCategory(cat)}
                className={cn(
                  "ledger-press snap-start min-h-[44px] sm:min-h-[36px] px-3 rounded-xl text-xs font-semibold shrink-0 border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-accent)]",
                  isSelected ? catTheme.chipActiveClass : catTheme.chipIdleClass
                )}
              >
                {cat} ({count})
              </button>
            );
          })}
        </div>
      </div>

      {/* Empty State */}
      {filteredItems.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[var(--ledger-hairline)] bg-[var(--ledger-surface)] p-6 text-center space-y-2.5">
          <Tag className="w-7 h-7 mx-auto text-[var(--ledger-muted)]" />
          <div className="space-y-1">
            <p className="text-sm font-semibold text-[var(--ledger-ink)]">Tidak ada SKU yang cocok</p>
            <p className="text-xs text-[var(--ledger-muted)]">
              Ubah kata kunci atau pilih kategori lain.
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setSelectedCategory("ALL");
              setSearchQuery("");
            }}
            className="min-h-[44px]"
          >
            Reset Filter
          </Button>
        </div>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,280px),1fr))] gap-2.5">
          {filteredItems.map((sku: StorefrontSkuItem) => {
            const isToggling = toggleMutation.isPending && toggleMutation.variables === sku.id;
            const catTheme = getStorefrontCategoryTheme(sku.category);
            return (
              <div
                key={sku.id}
                className={cn(
                  "rounded-xl border p-3 flex items-center justify-between gap-2.5",
                  catTheme.cardClass,
                  !sku.is_active && "opacity-75"
                )}
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-1">
                    <span
                      className={cn(
                        "font-mono text-[10px] px-1.5 py-0.5 rounded border bg-[var(--ledger-surface)]",
                        catTheme.borderClass,
                        catTheme.metaClass
                      )}
                    >
                      {sku.code || `SKU-${sku.id}`}
                    </span>
                    <span
                      className={cn(
                        "text-[10px] font-semibold px-1.5 py-0.5 rounded border",
                        catTheme.badgeClass
                      )}
                    >
                      {sku.category}
                    </span>
                    <span
                      className={cn(
                        "text-[10px] font-semibold px-1.5 py-0.5 rounded border",
                        sku.unit === "slice"
                          ? "bg-[var(--signal-transfer-soft)] border-[var(--signal-transfer-border)] text-[var(--signal-transfer)]"
                          : cn("bg-[var(--ledger-surface)] text-[var(--ledger-ink)]", catTheme.borderClass)
                      )}
                    >
                      {sku.unit}
                    </span>
                    {sku.is_seasonal_variant && (
                      <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-[var(--signal-dp-soft)] border border-[var(--signal-dp-border)] text-[var(--signal-dp)]">
                        <Sparkles className="w-2.5 h-2.5" />
                        Musiman
                      </span>
                    )}
                  </div>

                  <p className={cn("text-sm font-bold truncate", catTheme.titleClass)}>
                    {sku.name}
                  </p>

                  {sku.menu_product_name && (
                    <p className={cn("text-[11px] truncate", catTheme.metaClass)}>
                      Master Produksi: <span className="font-semibold">{sku.menu_product_name}</span>
                    </p>
                  )}

                  <div className={cn("flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px]", catTheme.metaClass)}>
                    <span className="font-mono tabular-nums">
                      {sku.default_price > 0 ? formatRupiah(sku.default_price) : "Tanpa harga"}
                    </span>
                    <span
                      className={cn(
                        "inline-flex items-center gap-1 font-semibold",
                        sku.is_active ? "text-[var(--signal-cleared)]" : catTheme.metaClass
                      )}
                    >
                      {sku.is_active ? (
                        <>
                          <CheckCircle2 className="w-3 h-3" />
                          Aktif
                        </>
                      ) : (
                        <>
                          <PauseCircle className="w-3 h-3" />
                          Arsip
                        </>
                      )}
                    </span>
                  </div>
                </div>

                {canManageSkus && (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={isToggling}
                    onClick={() => toggleMutation.mutate(sku.id)}
                    className={cn(
                      "min-h-[44px] sm:min-h-[38px] shrink-0 text-xs font-semibold rounded-xl px-2.5",
                      sku.is_active
                        ? cn("bg-[var(--ledger-surface)] hover:text-[var(--ledger-ink)]", catTheme.borderClass, catTheme.metaClass)
                        : "border-[var(--signal-cleared-border)] bg-[var(--signal-cleared-soft)] text-[var(--signal-cleared)]"
                    )}
                  >
                    {isToggling ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : sku.is_active ? (
                      "Arsipkan"
                    ) : (
                      "Aktifkan"
                    )}
                  </Button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Dialog Tambah SKU */}
      <Dialog open={isAddOpen} onOpenChange={setIsAddOpen}>
        <DialogContent className="max-w-md bg-[var(--ledger-surface)] border-[var(--ledger-hairline)]">
          <DialogHeader>
            <DialogTitle className="text-base font-bold text-[var(--ledger-ink)]">
              Tambah SKU Etalase Baru
            </DialogTitle>
            <DialogDescription className="text-xs text-[var(--ledger-muted)]">
              Produk baru langsung muncul pada lembar opname harian aktif.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleCreateSubmit} className="space-y-3">
            <div className="space-y-1">
              <label htmlFor="sku-name" className="text-xs font-semibold text-[var(--ledger-ink)]">
                Nama Produk *
              </label>
              <Input
                id="sku-name"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Contoh: Cake Ready 24cm Biscoff"
                required
                className="h-11 rounded-xl"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label htmlFor="sku-cat" className="text-xs font-semibold text-[var(--ledger-ink)]">
                  Kategori *
                </label>
                <select
                  id="sku-cat"
                  value={newCategory}
                  onChange={(e) => setNewCategory(e.target.value)}
                  className="h-11 w-full rounded-xl border border-input bg-background px-3 text-sm font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-accent)]"
                >
                  {(categories.length > 0
                    ? categories
                    : [
                        "Dessert Box Mini",
                        "Soft Cookies",
                        "Cake Ready",
                        "Petite Cake",
                        "Fudgy Brownie",
                        "Baked Cheese Cake",
                        "Mille Crepes",
                        "Dubai",
                        "Produk 1/2 Jadi",
                      ]
                  ).map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <label htmlFor="sku-unit" className="text-xs font-semibold text-[var(--ledger-ink)]">
                  Satuan *
                </label>
                <select
                  id="sku-unit"
                  value={newUnit}
                  onChange={(e) => setNewUnit(e.target.value as "pcs" | "slice" | "box")}
                  className="h-11 w-full rounded-xl border border-input bg-background px-3 text-sm font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-accent)]"
                >
                  {STOREFRONT_UNIT_OPTIONS.map((u) => (
                    <option key={u} value={u}>
                      {u}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <label htmlFor="sku-code" className="text-xs font-semibold text-[var(--ledger-ink)]">
                  Kode SKU (Opsional)
                </label>
                <Input
                  id="sku-code"
                  value={newCode}
                  onChange={(e) => setNewCode(e.target.value)}
                  placeholder="Mis. SF-048"
                  className="h-11 rounded-xl font-mono"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="sku-price" className="text-xs font-semibold text-[var(--ledger-ink)]">
                  Harga Default (Rp)
                </label>
                <Input
                  id="sku-price"
                  type="number"
                  inputMode="numeric"
                  min={0}
                  value={newDefaultPrice}
                  onChange={(e) => setNewDefaultPrice(e.target.value)}
                  placeholder="0"
                  className="h-11 rounded-xl font-mono tabular-nums"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label htmlFor="sku-parent" className="text-xs font-semibold text-[var(--ledger-ink)]">
                Grup Induk (Opsional)
              </label>
              <Input
                id="sku-parent"
                value={newParentGroup}
                onChange={(e) => setNewParentGroup(e.target.value)}
                placeholder="Mis. Cake Ready 24cm"
                className="h-11 rounded-xl"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="sku-menu-link" className="text-xs font-semibold text-[var(--ledger-ink)]">
                Relasi Produk Master / Produksi
              </label>
              <select
                id="sku-menu-link"
                value={newMenuProductId}
                onChange={(e) => setNewMenuProductId(e.target.value)}
                className="h-11 w-full rounded-xl border border-input bg-background px-3 text-sm font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-accent)]"
              >
                <option value="">Otomatis buat &amp; hubungkan Produk Master baru</option>
                {linkableMenus.map((m) => (
                  <option key={m.id} value={String(m.id)}>
                    {m.name} ({m.category} · {m.item_type === "prepared" ? "1/2 Jadi" : "Produk Jadi"})
                  </option>
                ))}
              </select>
            </div>

            <label className="flex items-center justify-between gap-3 rounded-xl border border-[var(--ledger-hairline)] bg-[var(--ledger-canvas)] p-3 cursor-pointer">
              <div>
                <p className="text-xs font-semibold text-[var(--ledger-ink)]">Varian Musiman / Tema</p>
                <p className="text-[11px] text-[var(--ledger-muted)]">
                  Tandai bila mudah diganti setiap musim atau edisi.
                </p>
              </div>
              <Switch checked={newIsSeasonal} onCheckedChange={setNewIsSeasonal} />
            </label>

            <div className="space-y-1">
              <label htmlFor="sku-notes" className="text-xs font-semibold text-[var(--ledger-ink)]">
                Catatan (Opsional)
              </label>
              <Input
                id="sku-notes"
                value={newNotes}
                onChange={(e) => setNewNotes(e.target.value)}
                placeholder="Keterangan display atau penyimpanan"
                className="h-11 rounded-xl"
              />
            </div>

            <DialogFooter className="gap-2 pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setIsAddOpen(false)}
                className="min-h-[44px]"
              >
                Batal
              </Button>
              <Button
                type="submit"
                disabled={createMutation.isPending}
                className="min-h-[44px] bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white"
              >
                {createMutation.isPending && <Loader2 className="w-4 h-4 mr-1.5 animate-spin" />}
                Simpan SKU
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
};
