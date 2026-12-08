import React, { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { adjustBaseCakeStock, getBaseCakeStock } from "@/lib/api";
import type { BaseCakeStockItem } from "@/types";
import { CAKE_BASE_FLAVORS, formatQty, getTodayIsoLocal } from "./productionUtils";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { QtyStepperInput } from "@/components/ui/qty-stepper";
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
      {/* Hairline Editorial KPI Strip */}
      <div className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] overflow-hidden grid grid-cols-2 lg:grid-cols-4 divide-x divide-y lg:divide-y-0 divide-[color:var(--ledger-hairline)]">
        <div className="px-3.5 py-3">
          <div className="text-[11px] font-semibold text-[var(--ledger-muted)] truncate">
            Varian Base Cake
          </div>
          <div className="mt-1 text-lg sm:text-xl font-bold text-[var(--ledger-ink)] tabular-nums">
            {summary?.total_skus ?? 0} SKU
          </div>
        </div>
        <div className="px-3.5 py-3">
          <div className="text-[11px] font-semibold text-[var(--ledger-muted)] truncate">
            Total Base Tersedia
          </div>
          <div className="mt-1 text-lg sm:text-xl font-bold text-[var(--ledger-ink)] tabular-nums">
            {formatQty(summary?.total_available_qty)} pcs
          </div>
        </div>
        <div className="px-3.5 py-3 bg-[var(--signal-dp-soft)]/55">
          <div className="text-[11px] font-semibold text-[var(--signal-dp)] truncate">
            Stok Menipis (&lt;= 5)
          </div>
          <div className="mt-1 text-lg sm:text-xl font-bold text-[var(--signal-dp)] tabular-nums">
            {summary?.low_count ?? 0} SKU
          </div>
        </div>
        <div className="px-3.5 py-3 bg-[var(--signal-unpaid-soft)]/55">
          <div className="text-[11px] font-semibold text-[var(--signal-unpaid)] truncate">
            Stok Defisit (&lt; 0)
          </div>
          <div className="mt-1 text-lg sm:text-xl font-bold text-[var(--signal-unpaid)] tabular-nums">
            {summary?.deficit_count ?? 0} SKU
          </div>
        </div>
      </div>

      {/* Flat Filters Directly on Canvas */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-[var(--ledger-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Cari varian base cake atau ukuran loyang..."
            className="h-11 pl-9 text-xs bg-[var(--ledger-surface)]"
          />
        </div>

        <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2">
          <label htmlFor="stock-flavor-select" className="sr-only">
            Filter rasa base cake
          </label>
          <select
            id="stock-flavor-select"
            value={flavorFilter}
            onChange={(e) => setFlavorFilter(e.target.value)}
            className="h-11 rounded-md border border-input bg-[var(--ledger-surface)] px-3 text-xs text-foreground"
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
            className="h-11 rounded-md border border-input bg-[var(--ledger-surface)] px-3 text-xs text-foreground"
          >
            <option value="all">Semua Status</option>
            <option value="deficit">Defisit (Minus)</option>
            <option value="low">Menipis (&lt;= 5)</option>
            <option value="ok">Aman (&gt; 5)</option>
          </select>

          <Button
            type="button"
            variant="outline"
            disabled={isFetching}
            onClick={() => refetch()}
            className="col-span-2 sm:col-span-1 ledger-press h-11 px-3 text-xs font-semibold gap-1.5 bg-[var(--ledger-surface)]"
          >
            <RefreshCw className={`w-4 h-4 ${isFetching ? "animate-spin" : ""}`} />
            <span>Muat Ulang</span>
          </Button>
        </div>
      </div>

      {/* 1-Level Flat Stock Grid (zero nested card-inside-card boxes) */}
      {isLoading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3" aria-busy="true">
          {[1, 2, 3, 4, 5, 6].map((i) => (
            <div
              key={i}
              className="h-[154px] rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] animate-pulse"
            />
          ))}
        </div>
      ) : isError ? (
        <div className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] py-10 text-center space-y-2.5 text-xs">
          <AlertCircle className="w-6 h-6 text-[var(--signal-unpaid)] mx-auto" />
          <p className="font-semibold text-[var(--ledger-ink)]">Gagal memuat saldo Cake Stock.</p>
          <Button type="button" variant="outline" onClick={() => refetch()} className="h-11">
            Coba Lagi
          </Button>
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="py-10 text-center rounded-xl border border-dashed border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)]/50 text-xs text-[var(--ledger-muted)] space-y-1.5">
          <Package className="w-6 h-6 mx-auto text-[var(--ledger-muted)]" />
          <p className="font-semibold text-[var(--ledger-ink)]">Belum ada data Cake Stock yang cocok.</p>
          <p>Pastikan katalog produksi sudah disinkronkan atau ubah filter pencarian.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          {filteredItems.map((item) => {
            const statusBadge =
              item.status === "deficit" ? (
                <Badge className="gap-1 bg-[var(--signal-unpaid-soft)] text-[var(--signal-unpaid)] border-[color:var(--signal-unpaid-border)]">
                  <AlertTriangle className="w-3 h-3" />
                  <span>Defisit</span>
                </Badge>
              ) : item.status === "low" ? (
                <Badge className="gap-1 bg-[var(--signal-dp-soft)] text-[var(--signal-dp)] border-[color:var(--signal-dp-border)]">
                  <AlertCircle className="w-3 h-3" />
                  <span>Menipis</span>
                </Badge>
              ) : (
                <Badge className="gap-1 bg-[var(--signal-cleared-soft)] text-[var(--brand-soft-ink)] border-[color:var(--signal-cleared-border)]">
                  <CheckCircle2 className="w-3 h-3" />
                  <span>Aman</span>
                </Badge>
              );

            return (
              <div
                key={item.base_menu_product_id}
                className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] p-3.5 flex flex-col justify-between gap-3"
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="text-sm font-bold text-[var(--ledger-ink)] leading-snug">
                        {item.name}
                      </h3>
                      <p className="text-[11px] text-[var(--ledger-muted)]">
                        {item.base_flavor} · Ukuran {item.cake_size}
                      </p>
                    </div>
                    {statusBadge}
                  </div>

                  {/* Typographic Inline Ledger Metrics (no bordered nested mini-cards) */}
                  <div className="grid grid-cols-4 gap-2 pt-2 border-t border-[color:var(--ledger-hairline)] text-[11px] tabular-nums">
                    <div>
                      <div className="text-[10px] text-[var(--ledger-muted)]">Awal</div>
                      <div className="font-semibold text-[var(--ledger-ink)]">
                        {formatQty(item.opening_qty)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-[var(--ledger-muted)]">Bake +</div>
                      <div className="font-semibold text-[var(--brand-accent-ink)]">
                        +{formatQty(item.produced_qty)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] text-[var(--ledger-muted)]">Pakai -</div>
                      <div className="font-semibold text-[var(--signal-unpaid)]">
                        -{formatQty(item.consumed_qty)}
                      </div>
                    </div>
                    <div>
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
                      className={cn(
                        "text-lg font-bold tabular-nums",
                        item.status === "deficit"
                          ? "text-[var(--signal-unpaid)]"
                          : item.status === "low"
                          ? "text-[var(--signal-dp)]"
                          : "text-[var(--brand-accent-ink)]"
                      )}
                    >
                      {formatQty(item.current_stock)} {item.unit || "pcs"}
                    </span>
                  </div>
                  {canEditStock && (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => openAdjustDialog(item)}
                      className="ledger-press h-11 px-3 text-xs font-semibold gap-1.5"
                    >
                      <ClipboardEdit className="w-4 h-4" />
                      <span>Opname</span>
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Opname / Adjustment Dialog */}
      <Dialog open={!!adjustTarget} onOpenChange={(o) => !o && setAdjustTarget(null)}>
        <DialogContent className="max-w-md bg-[var(--ledger-surface)] border-[color:var(--ledger-hairline)]">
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
            onSubmit={(e) => {
              e.preventDefault();
              adjustMutation.mutate();
            }}
            className="space-y-3"
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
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
                  className="h-11 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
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
                  className="h-11 text-xs"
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
                  onClick={() => setAdjustMode("target")}
                  className={cn(
                    "ledger-press h-11 text-xs font-semibold",
                    adjustMode === "target" &&
                      "bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white"
                  )}
                >
                  Set Stok Fisik
                </Button>
                <Button
                  type="button"
                  variant={adjustMode === "delta" ? "default" : "outline"}
                  onClick={() => setAdjustMode("delta")}
                  className={cn(
                    "ledger-press h-11 text-xs font-semibold",
                    adjustMode === "delta" &&
                      "bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white"
                  )}
                >
                  Tambah / Kurangi
                </Button>
              </div>
            </div>

            {adjustMode === "target" ? (
              <div className="space-y-1">
                <label htmlFor="adj-target-qty" className="text-[11px] font-semibold text-[var(--ledger-ink)] block">
                  Jumlah Stok Fisik Hasil Hitung
                </label>
                <QtyStepperInput
                  id="adj-target-qty"
                  ariaLabel="Jumlah Stok Fisik Hasil Hitung"
                  value={Number.isFinite(Number(targetPhysicalQty)) ? Number(targetPhysicalQty) : 0}
                  allowDecimal
                  min={0}
                  size="lg"
                  onChange={(val) => setTargetPhysicalQty(String(val ?? 0))}
                />
              </div>
            ) : (
              <div className="space-y-1">
                <label htmlFor="adj-delta-qty" className="text-[11px] font-semibold text-[var(--ledger-ink)] block">
                  Selisih Koreksi (+ tambah, - buang/kurangi)
                </label>
                <QtyStepperInput
                  id="adj-delta-qty"
                  ariaLabel="Selisih Koreksi"
                  value={Number.isFinite(Number(deltaQty)) ? Number(deltaQty) : 0}
                  allowDecimal
                  min={null}
                  size="lg"
                  accentTone={
                    Number(deltaQty) < 0
                      ? "danger"
                      : Number(deltaQty) > 0
                      ? "cleared"
                      : "default"
                  }
                  onChange={(val) => setDeltaQty(String(val ?? 0))}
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
                className="h-11"
                minLength={2}
                required
              />
            </div>

            <DialogFooter className="gap-2 sm:gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setAdjustTarget(null)}
                className="h-11 text-xs"
              >
                Batal
              </Button>
              <Button
                type="submit"
                disabled={adjustMutation.isPending}
                className="h-11 text-xs font-bold bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white"
              >
                {adjustMutation.isPending && <Loader2 className="w-4 h-4 mr-1.5 animate-spin" />}
                Simpan Opname
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
};
