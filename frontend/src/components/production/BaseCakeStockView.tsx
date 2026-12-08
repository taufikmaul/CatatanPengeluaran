import React, { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  DirtyCloseConfirmDialog,
  useDirtyCloseConfirm,
} from "@/components/common/DirtyCloseGuard";
import { adjustBaseCakeStock, getBaseCakeStock } from "@/lib/api";
import type { BaseCakeStockItem } from "@/types";
import { CAKE_BASE_FLAVORS, formatQty, getTodayIsoLocal } from "./productionUtils";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ClipboardEdit,
  Loader2,
  Package,
  RefreshCw,
  Search,
} from "lucide-react";

interface BaseCakeStockViewProps {
  canEditStock: boolean;
}

export const BaseCakeStockView: React.FC<BaseCakeStockViewProps> = ({ canEditStock }) => {
  const queryClient = useQueryClient();

  const [flavorFilter, setFlavorFilter] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [search, setSearch] = useState<string>("");

  const [adjustTarget, setAdjustTarget] = useState<BaseCakeStockItem | null>(null);
  const [adjustType, setAdjustType] = useState<"stock_adjustment" | "opening_balance">(
    "stock_adjustment"
  );
  const [adjustMode, setAdjustMode] = useState<"target" | "delta">("target");
  const [targetPhysicalQty, setTargetPhysicalQty] = useState<string>("");
  const [deltaQty, setDeltaQty] = useState<string>("");
  const [movementDate, setMovementDate] = useState<string>(getTodayIsoLocal());
  const [notes, setNotes] = useState<string>("");
  const [initAdjSnap, setInitAdjSnap] = useState<string | null>(null);

  const curAdjSnap = JSON.stringify({
    adjustType,
    adjustMode,
    targetPhysicalQty,
    deltaQty,
    movementDate,
    notes,
  });

  useEffect(() => {
    if (!adjustTarget) {
      setInitAdjSnap(null);
      return;
    }
    const t = window.setTimeout(() => setInitAdjSnap((p) => p ?? curAdjSnap), 40);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adjustTarget]);

  const adjCloseGuard = useDirtyCloseConfirm(
    Boolean(adjustTarget && initAdjSnap !== null && curAdjSnap !== initAdjSnap),
    () => setAdjustTarget(null)
  );

  const {
    data,
    isLoading,
    isError,
    refetch,
    isFetching,
  } = useQuery({
    queryKey: ["base-cake-stock", flavorFilter, statusFilter],
    queryFn: () =>
      getBaseCakeStock({
        flavor: flavorFilter !== "all" ? flavorFilter : undefined,
        status: statusFilter !== "all" ? statusFilter : undefined,
      }),
  });

  const filteredItems = useMemo(() => {
    const list = data?.items || [];
    const q = search.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (it) =>
        it.name.toLowerCase().includes(q) ||
        it.base_flavor.toLowerCase().includes(q) ||
        it.cake_size.toLowerCase().includes(q)
    );
  }, [data?.items, search]);

  const openAdjustDialog = (item: BaseCakeStockItem) => {
    setAdjustTarget(item);
    setAdjustType("stock_adjustment");
    setAdjustMode("target");
    setTargetPhysicalQty(String(Math.max(0, item.current_stock)));
    setDeltaQty("0");
    setMovementDate(getTodayIsoLocal());
    setNotes("");
  };

  const adjustMutation = useMutation({
    mutationFn: async () => {
      if (!adjustTarget) throw new Error("Target stok belum dipilih.");
      const cleanNotes = notes.trim();
      if (cleanNotes.length < 2) {
        throw new Error("Alasan opname / penyesuaian minimal 2 karakter wajib diisi.");
      }
      const payload: Parameters<typeof adjustBaseCakeStock>[0] = {
        base_menu_product_id: adjustTarget.base_menu_product_id,
        ledger_type: adjustType,
        movement_date: movementDate || getTodayIsoLocal(),
        notes: cleanNotes,
      };
      if (adjustMode === "target") {
        const num = Number(targetPhysicalQty);
        if (!Number.isFinite(num)) throw new Error("Jumlah stok fisik harus berupa angka.");
        payload.target_physical_qty = num;
      } else {
        const dNum = Number(deltaQty);
        if (!Number.isFinite(dNum) || dNum === 0) {
          throw new Error("Perubahan qty (+/-) harus berupa angka dan tidak boleh 0.");
        }
        payload.delta_qty = dNum;
      }
      return adjustBaseCakeStock(payload);
    },
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ["base-cake-stock"] });
      queryClient.invalidateQueries({ queryKey: ["production-dashboard"] });
      toast.success(
        `Saldo ${res.base_menu_name} diperbarui: ${formatQty(res.previous_balance)} menjadi ${formatQty(res.new_balance)}`
      );
      setAdjustTarget(null);
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.detail || err?.message || "Gagal memperbarui stok.");
    },
  });

  const summary = data?.summary;

  return (
    <div className="space-y-4">
      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Card className="border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)]">
          <CardContent className="p-3.5">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ledger-muted)]">
              Varian Base Cake
            </div>
            <div className="mt-1 text-xl font-bold text-[var(--ledger-ink)] tabular-nums">
              {summary?.total_skus ?? 0} SKU
            </div>
          </CardContent>
        </Card>
        <Card className="border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)]">
          <CardContent className="p-3.5">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ledger-muted)]">
              Total Base Tersedia
            </div>
            <div className="mt-1 text-xl font-bold text-[var(--ledger-ink)] tabular-nums">
              {formatQty(summary?.total_available_qty)} pcs
            </div>
          </CardContent>
        </Card>
        <Card className="border-amber-200 dark:border-amber-800/70 bg-amber-50/70 dark:bg-amber-950/30">
          <CardContent className="p-3.5">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-amber-800 dark:text-amber-200">
              Stok Menipis (&lt;= 5)
            </div>
            <div className="mt-1 text-xl font-bold text-amber-900 dark:text-amber-100 tabular-nums">
              {summary?.low_count ?? 0} SKU
            </div>
          </CardContent>
        </Card>
        <Card className="border-rose-200 dark:border-rose-800/70 bg-rose-50/70 dark:bg-rose-950/30">
          <CardContent className="p-3.5">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-rose-800 dark:text-rose-200">
              Stok Defisit (&lt; 0)
            </div>
            <div className="mt-1 text-xl font-bold text-rose-900 dark:text-rose-100 tabular-nums">
              {summary?.deficit_count ?? 0} SKU
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Filters */}
      <Card className="border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)]">
        <CardContent className="p-3.5 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-[var(--ledger-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Cari varian base cake atau ukuran loyang..."
                className="h-11 pl-9 text-xs"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor="stock-flavor-select" className="sr-only">
                Filter rasa base cake
              </label>
              <select
                id="stock-flavor-select"
                value={flavorFilter}
                onChange={(e) => setFlavorFilter(e.target.value)}
                className="h-11 rounded-md border border-input bg-background px-3 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <option value="all">Semua Rasa</option>
                {CAKE_BASE_FLAVORS.map((f) => (
                  <option key={f} value={f}>
                    Rasa {f}
                  </option>
                ))}
              </select>

              <label htmlFor="stock-status-select" className="sr-only">
                Filter status stok
              </label>
              <select
                id="stock-status-select"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="h-11 rounded-md border border-input bg-background px-3 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <option value="all">Semua Status</option>
                <option value="deficit">Defisit (Minus)</option>
                <option value="low">Menipis (&lt;= 5)</option>
                <option value="ok">Aman (&gt; 5)</option>
              </select>

              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isFetching}
                onClick={() => refetch()}
                className="h-11 px-3 text-xs gap-1.5"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isFetching ? "animate-spin" : ""}`} />
                <span>Muat Ulang</span>
              </Button>
            </div>
          </div>

          {/* Content */}
          {isLoading ? (
            <div className="py-12 flex flex-col items-center justify-center gap-2 text-xs text-[var(--ledger-muted)]">
              <Loader2 className="w-5 h-5 animate-spin text-blue-600" />
              <span>Memuat ledger saldo Cake Stock...</span>
            </div>
          ) : isError ? (
            <div className="py-10 text-center space-y-2.5 text-xs">
              <AlertCircle className="w-6 h-6 text-rose-600 mx-auto" />
              <p className="font-semibold text-[var(--ledger-ink)]">Gagal memuat saldo Cake Stock.</p>
              <Button type="button" variant="outline" size="sm" onClick={() => refetch()}>
                Coba Lagi
              </Button>
            </div>
          ) : filteredItems.length === 0 ? (
            <div className="py-10 text-center rounded-xl border border-dashed border-[color:var(--ledger-hairline)] text-xs text-[var(--ledger-muted)] space-y-1.5">
              <Package className="w-6 h-6 mx-auto text-[var(--ledger-muted)]" />
              <p className="font-semibold text-[var(--ledger-ink)]">Belum ada data Cake Stock yang cocok.</p>
              <p>Pastikan katalog produksi sudah disinkronkan atau ubah filter pencarian di atas.</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
              {filteredItems.map((item) => {
                const statusBadge =
                  item.status === "deficit" ? (
                    <Badge className="gap-1 bg-rose-100 text-rose-900 border border-rose-300 dark:bg-rose-950/70 dark:text-rose-200 dark:border-rose-800">
                      <AlertTriangle className="w-3 h-3" />
                      <span>Defisit</span>
                    </Badge>
                  ) : item.status === "low" ? (
                    <Badge className="gap-1 bg-amber-100 text-amber-900 border border-amber-300 dark:bg-amber-950/70 dark:text-amber-200 dark:border-amber-800">
                      <AlertCircle className="w-3 h-3" />
                      <span>Menipis</span>
                    </Badge>
                  ) : (
                    <Badge className="gap-1 bg-emerald-100 text-emerald-900 border border-emerald-300 dark:bg-emerald-950/70 dark:text-emerald-200 dark:border-emerald-800">
                      <CheckCircle2 className="w-3 h-3" />
                      <span>Aman</span>
                    </Badge>
                  );

                return (
                  <div
                    key={item.base_menu_product_id}
                    className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-recessed)]/50 p-3.5 flex flex-col justify-between gap-3"
                  >
                    <div className="space-y-1.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h3 className="text-sm font-bold text-[var(--ledger-ink)] leading-snug">
                            {item.name}
                          </h3>
                          <p className="text-[11px] text-[var(--ledger-muted)]">
                            {item.base_flavor} | Ukuran {item.cake_size}
                          </p>
                        </div>
                        {statusBadge}
                      </div>

                      <div className="grid grid-cols-4 gap-1.5 pt-2 text-[11px] tabular-nums">
                        <div className="rounded-lg bg-[var(--ledger-surface)] border border-[color:var(--ledger-hairline)] p-2">
                          <div className="text-[10px] text-[var(--ledger-muted)]">Awal</div>
                          <div className="font-semibold text-[var(--ledger-ink)]">
                            {formatQty(item.opening_qty)}
                          </div>
                        </div>
                        <div className="rounded-lg bg-[var(--ledger-surface)] border border-[color:var(--ledger-hairline)] p-2">
                          <div className="text-[10px] text-[var(--ledger-muted)]">Bake +</div>
                          <div className="font-semibold text-emerald-700 dark:text-emerald-300">
                            +{formatQty(item.produced_qty)}
                          </div>
                        </div>
                        <div className="rounded-lg bg-[var(--ledger-surface)] border border-[color:var(--ledger-hairline)] p-2">
                          <div className="text-[10px] text-[var(--ledger-muted)]">Pakai -</div>
                          <div className="font-semibold text-rose-700 dark:text-rose-300">
                            -{formatQty(item.consumed_qty)}
                          </div>
                        </div>
                        <div className="rounded-lg bg-[var(--ledger-surface)] border border-[color:var(--ledger-hairline)] p-2">
                          <div className="text-[10px] text-[var(--ledger-muted)]">Opname</div>
                          <div className="font-semibold text-[var(--ledger-ink)]">
                            {item.adjustment_qty >= 0 ? "+" : ""}
                            {formatQty(item.adjustment_qty)}
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-2 border-t border-[color:var(--ledger-hairline)]">
                      <div>
                        <span className="text-[11px] text-[var(--ledger-muted)] block">
                          Saldo Saat Ini
                        </span>
                        <span
                          className={`text-lg font-bold tabular-nums ${
                            item.status === "deficit"
                              ? "text-rose-700 dark:text-rose-300"
                              : item.status === "low"
                              ? "text-amber-800 dark:text-amber-200"
                              : "text-emerald-800 dark:text-emerald-200"
                          }`}
                        >
                          {formatQty(item.current_stock)} {item.unit || "pcs"}
                        </span>
                      </div>
                      {canEditStock && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => openAdjustDialog(item)}
                          className="h-11 px-3 text-xs font-semibold gap-1.5 bg-[var(--ledger-surface)]"
                        >
                          <ClipboardEdit className="w-3.5 h-3.5" />
                          <span>Opname / Saldo</span>
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Opname / Adjustment Dialog */}
      <Dialog
        open={!!adjustTarget}
        onOpenChange={(o) => {
          if (!o) adjCloseGuard.requestClose();
        }}
      >
        <DialogContent className="max-w-md max-h-[92dvh] overflow-y-auto bg-[var(--ledger-surface)] border-[color:var(--ledger-hairline)]">
          <DialogHeader>
            <DialogTitle className="text-base font-bold text-[var(--ledger-ink)]">
              Opname &amp; Penyesuaian Cake Stock
            </DialogTitle>
            <DialogDescription className="text-xs text-[var(--ledger-muted)]">
              {adjustTarget ? (
                <>
                  {adjustTarget.name} (Saldo sistem saat ini:{" "}
                  <strong className="text-[var(--ledger-ink)] tabular-nums">
                    {formatQty(adjustTarget.current_stock)}
                  </strong>
                  )
                </>
              ) : null}
            </DialogDescription>
          </DialogHeader>

          <form
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              if (notes.trim().length < 2) {
                toast.error("Catatan alasan opname wajib diisi minimal 2 huruf.");
                return;
              }
              adjustMutation.mutate();
            }}
            className="space-y-3"
          >
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label htmlFor="adj-ledger-type" className="text-[11px] font-semibold text-[var(--ledger-ink)] block">
                  Jenis Mutasi
                </label>
                <select
                  id="adj-ledger-type"
                  value={adjustType}
                  onChange={(e) =>
                    setAdjustType(e.target.value as "stock_adjustment" | "opening_balance")
                  }
                  className="h-10 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
                >
                  <option value="stock_adjustment">Koreksi / Opname Fisik</option>
                  <option value="opening_balance">Saldo Awal (Opening)</option>
                </select>
              </div>
              <div className="space-y-1">
                <label htmlFor="adj-date" className="text-[11px] font-semibold text-[var(--ledger-ink)] block">
                  Tanggal Mutasi
                </label>
                <Input
                  id="adj-date"
                  type="date"
                  value={movementDate}
                  onChange={(e) => setMovementDate(e.target.value)}
                  className="h-10 text-xs"
                />
              </div>
            </div>

            <div className="space-y-1">
              <span className="text-[11px] font-semibold text-[var(--ledger-ink)] block">
                Cara Input Koreksi
              </span>
              <div className="grid grid-cols-2 gap-2">
                <Button
                  type="button"
                  variant={adjustMode === "target" ? "default" : "outline"}
                  size="sm"
                  onClick={() => setAdjustMode("target")}
                  className="h-10 text-xs"
                >
                  Set Stok Fisik Aktual
                </Button>
                <Button
                  type="button"
                  variant={adjustMode === "delta" ? "default" : "outline"}
                  size="sm"
                  onClick={() => setAdjustMode("delta")}
                  className="h-10 text-xs"
                >
                  Tambah / Kurangi (+/-)
                </Button>
              </div>
            </div>

            {adjustMode === "target" ? (
              <div className="space-y-1">
                <label htmlFor="adj-target-qty" className="text-[11px] font-semibold text-[var(--ledger-ink)] block">
                  Jumlah Stok Fisik Hasil Hitung
                </label>
                <Input
                  id="adj-target-qty"
                  type="number"
                  step="0.5"
                  value={targetPhysicalQty}
                  onChange={(e) => setTargetPhysicalQty(e.target.value)}
                  className="h-11 text-sm font-semibold tabular-nums"
                  required
                />
              </div>
            ) : (
              <div className="space-y-1">
                <label htmlFor="adj-delta-qty" className="text-[11px] font-semibold text-[var(--ledger-ink)] block">
                  Selisih Koreksi (+ untuk tambah, - untuk buang/kurangi)
                </label>
                <Input
                  id="adj-delta-qty"
                  type="number"
                  step="0.5"
                  value={deltaQty}
                  onChange={(e) => setDeltaQty(e.target.value)}
                  placeholder="Contoh: -2 atau 5"
                  className="h-11 text-sm font-semibold tabular-nums"
                  required
                />
              </div>
            )}

            <div className="space-y-1">
              <label htmlFor="adj-notes" className="text-[11px] font-semibold text-[var(--ledger-ink)] block">
                Alasan Penyesuaian (Wajib)
              </label>
              <Input
                id="adj-notes"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Contoh: Opname chiller pagi / sisa kemarin rusak"
                className="h-10 text-xs"
                minLength={2}
                required
              />
            </div>

            <DialogFooter className="gap-2 sm:gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={adjCloseGuard.requestClose}
                className="min-h-[44px] sm:min-h-[38px] text-xs"
              >
                Batal
              </Button>
              <Button type="submit" disabled={adjustMutation.isPending} className="min-h-[44px] sm:min-h-[38px] text-xs font-semibold">
                {adjustMutation.isPending && <Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" />}
                Simpan Opname
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <DirtyCloseConfirmDialog
        open={adjCloseGuard.confirmOpen}
        onOpenChange={adjCloseGuard.setConfirmOpen}
        onConfirmDiscard={adjCloseGuard.confirmDiscard}
        onCancel={adjCloseGuard.cancelDiscard}
      />
    </div>
  );
};
