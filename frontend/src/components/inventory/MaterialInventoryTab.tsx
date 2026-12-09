import React, { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Boxes,
  CheckCircle2,
  ClipboardCheck,
  History,
  Layers,
  Plus,
  RefreshCw,
  Search,
  Send,
  Settings2,
  ShoppingCart,
} from "lucide-react";
import { toast } from "sonner";
import {
  createInventoryOpeningBalance,
  createInventoryReorderDraft,
  getInventoryAlerts,
  getInventoryHppComparison,
  getInventoryItemLedger,
  getInventoryItems,
  getInventorySummary,
  getMaterialOpnameSessions,
  setInventoryAccountingMode,
  submitMaterialOpnameSession,
  triggerInventoryTelegramAlert,
  updateInventoryStockConfig,
} from "@/lib/api";
import { formatDateId, formatRupiah } from "@/lib/formatters";
import { cn } from "@/lib/utils";
import {
  LedgerMetricStrip,
  LedgerStateBlock,
  LedgerStatusTabs,
} from "@/components/common/LedgerPrimitives";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import type { InventoryStockItem } from "@/types";

export interface MaterialInventoryTabProps {
  userRole?: string | null;
  categories?: string[];
  units?: string[];
  defaultMonth: number;
  defaultYear: number;
  defaultActorName?: string;
  onNavigateToRequests?: () => void;
}

type InventorySubTab = "stok" | "opname" | "alerts" | "hpp";

const MOVEMENT_LABEL_MAP: Record<string, string> = {
  opening_balance: "Saldo Awal",
  receipt: "Barang Masuk",
  invoice_price_adj: "Selisih Harga Faktur",
  production_consumption: "Konsumsi Produksi",
  waste: "Waste / Reject",
  opname_adjustment: "Koreksi Opname",
  return_to_supplier: "Retur Supplier",
  reversal: "Pembalikan",
};

function fmtQty(val: number): string {
  if (Math.abs(val) < 0.0001) return "0";
  return Number(val.toFixed(2)).toLocaleString("id-ID");
}

function getTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function InventoryLoadingBlock({ title, description }: { title: string; description: string }) {
  return (
    <div className="py-10 px-4 text-center space-y-2.5 rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)]">
      <div className="mx-auto flex items-center justify-center">
        <Spinner className="w-6 h-6 text-[var(--brand-accent-ink)]" />
      </div>
      <div className="space-y-1 max-w-md mx-auto">
        <h4 className="text-sm font-bold text-[var(--ledger-ink)]">{title}</h4>
        <p className="text-xs text-[var(--ledger-muted)] leading-relaxed">{description}</p>
      </div>
    </div>
  );
}

export const MaterialInventoryTab: React.FC<MaterialInventoryTabProps> = ({
  userRole,
  categories = [],
  units = ["Gram", "Kg", "Ml", "Liter", "Pcs"],
  defaultMonth,
  defaultYear,
  defaultActorName = "Gudang",
  onNavigateToRequests,
}) => {
  const queryClient = useQueryClient();
  const isOwner = !userRole || userRole === "admin";
  const canOpname = isOwner || userRole === "admin_input" || userRole === "warehouse";
  const canConfigStock = isOwner || userRole === "purchasing" || userRole === "warehouse";
  const canReorder = isOwner || userRole === "admin_input" || userRole === "purchasing" || userRole === "warehouse";

  const [subTab, setSubTab] = useState<InventorySubTab>("stok");
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState<"all" | "low_stock" | "deficit" | "expiring">("all");
  const [includeUnstocked, setIncludeUnstocked] = useState(false);

  const [ledgerItemId, setLedgerItemId] = useState<number | null>(null);
  const [openingTargetItem, setOpeningTargetItem] = useState<InventoryStockItem | null>(null);
  const [openingQty, setOpeningQty] = useState("");
  const [openingUnit, setOpeningUnit] = useState("");
  const [openingTotalValue, setOpeningTotalValue] = useState("");
  const [openingDate, setOpeningDate] = useState(getTodayIso());
  const [openingExpDate, setOpeningExpDate] = useState("");
  const [openingNotes, setOpeningNotes] = useState("");

  const [configTargetItem, setConfigTargetItem] = useState<InventoryStockItem | null>(null);
  const [configIsStocked, setConfigIsStocked] = useState(true);
  const [configMinStock, setConfigMinStock] = useState("");

  const [opnameDate, setOpnameDate] = useState(getTodayIso());
  const [opnameTitle, setOpnameTitle] = useState("Opname Fisik Bahan Baku");
  const [opnameActor, setOpnameActor] = useState(defaultActorName);
  const [opnameNotes, setOpnameNotes] = useState("");
  const [syncAccountingOpname, setSyncAccountingOpname] = useState(false);
  const [opnameCounts, setOpnameCounts] = useState<Record<number, string>>({});
  const [opnameAnomConfirmed, setOpnameAnomConfirmed] = useState<Record<number, boolean>>({});

  const [hppMonth, setHppMonth] = useState(defaultMonth);
  const [hppYear, setHppYear] = useState(defaultYear);
  const [confirmModeTarget, setConfirmModeTarget] = useState<"parallel" | "ledger" | null>(null);
  const [cutoverDateInput, setCutoverDateInput] = useState(getTodayIso());

  const summaryQuery = useQuery({
    queryKey: ["inventory-summary"],
    queryFn: getInventorySummary,
  });

  const itemsQuery = useQuery({
    queryKey: ["inventory-items", search, categoryFilter, statusFilter, includeUnstocked],
    queryFn: () =>
      getInventoryItems({
        search: search.trim() || undefined,
        category: categoryFilter !== "all" ? categoryFilter : undefined,
        status_filter: statusFilter !== "all" ? statusFilter : undefined,
        only_stocked: !includeUnstocked,
      }),
  });

  const ledgerQuery = useQuery({
    queryKey: ["inventory-item-ledger", ledgerItemId],
    queryFn: () => getInventoryItemLedger(ledgerItemId!, 100),
    enabled: ledgerItemId !== null,
  });

  const opnameSessionsQuery = useQuery({
    queryKey: ["inventory-opname-sessions"],
    queryFn: () => getMaterialOpnameSessions(30),
    enabled: canOpname && subTab === "opname",
  });

  const alertsQuery = useQuery({
    queryKey: ["inventory-alerts"],
    queryFn: () => getInventoryAlerts({ expiry_days_ahead: 7 }),
  });

  const hppQuery = useQuery({
    queryKey: ["inventory-hpp-comparison", hppMonth, hppYear],
    queryFn: () => getInventoryHppComparison({ month: hppMonth, year: hppYear }),
    enabled: isOwner && subTab === "hpp",
  });

  const invalidateAllInventory = () => {
    queryClient.invalidateQueries({ queryKey: ["inventory-summary"] });
    queryClient.invalidateQueries({ queryKey: ["inventory-items"] });
    queryClient.invalidateQueries({ queryKey: ["inventory-item-ledger"] });
    queryClient.invalidateQueries({ queryKey: ["inventory-alerts"] });
    queryClient.invalidateQueries({ queryKey: ["inventory-opname-sessions"] });
    queryClient.invalidateQueries({ queryKey: ["inventory-hpp-comparison"] });
    queryClient.invalidateQueries({ queryKey: ["master-items"] });
  };

  const openingMutation = useMutation({
    mutationFn: createInventoryOpeningBalance,
    onSuccess: (res) => {
      toast.success(`Saldo awal ${res.item_name} tercatat (+${fmtQty(res.qty_base)} ${res.base_unit}).`);
      setOpeningTargetItem(null);
      setOpeningQty("");
      setOpeningTotalValue("");
      setOpeningExpDate("");
      setOpeningNotes("");
      invalidateAllInventory();
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.detail || "Gagal mencatat saldo awal.");
    },
  });

  const configMutation = useMutation({
    mutationFn: (args: { id: number; is_stocked: boolean; min_stock: number | null; clear_min_stock: boolean }) =>
      updateInventoryStockConfig(args.id, {
        is_stocked: args.is_stocked,
        min_stock: args.min_stock,
        clear_min_stock: args.clear_min_stock,
      }),
    onSuccess: () => {
      toast.success("Pengaturan stok item berhasil disimpan.");
      setConfigTargetItem(null);
      invalidateAllInventory();
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.detail || "Gagal memperbarui pengaturan stok.");
    },
  });

  const submitOpnameMutation = useMutation({
    mutationFn: submitMaterialOpnameSession,
    onSuccess: (res) => {
      toast.success(
        `Sesi opname #${res.session.id} tersimpan (${res.session.line_count} item diperiksa).`
      );
      setOpnameCounts({});
      setOpnameAnomConfirmed({});
      setOpnameNotes("");
      invalidateAllInventory();
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.detail || "Gagal menyimpan sesi opname bahan.");
    },
  });

  const reorderMutation = useMutation({
    mutationFn: createInventoryReorderDraft,
    onSuccess: (res) => {
      if (res.created) {
        toast.success(`Draf pengajuan belanja ${res.request_number || ""} berhasil dibuat.`);
        queryClient.invalidateQueries({ queryKey: ["purchase-requests"] });
        queryClient.invalidateQueries({ queryKey: ["purchase-request-stats"] });
        invalidateAllInventory();
      } else {
        toast.info("Semua item di bawah stok minimum sudah memiliki pengajuan belanja terbuka.");
      }
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.detail || "Gagal membuat draf reorder.");
    },
  });

  const telegramAlertMutation = useMutation({
    mutationFn: () => triggerInventoryTelegramAlert({ force: true }),
    onSuccess: (res) => {
      if (res.sent) {
        toast.success("Ringkasan peringatan stok dan kedaluwarsa terkirim ke Telegram.");
      } else if (res.reason === "no_alerts") {
        toast.info("Tidak ada stok menipis atau lot mendekati kedaluwarsa hari ini.");
      } else {
        toast.warning(`Notifikasi tidak terkirim (${res.reason || "cek konfigurasi chat Telegram"}).`);
      }
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.detail || "Gagal mengirim notifikasi Telegram.");
    },
  });

  const accountingModeMutation = useMutation({
    mutationFn: (args: { mode: "parallel" | "ledger"; cutover_date?: string }) =>
      setInventoryAccountingMode(args),
    onSuccess: (res) => {
      toast.success(
        res.mode === "ledger"
          ? "Akun Persediaan 1-1300 sekarang membaca saldo ledger bahan baku."
          : "Akun Persediaan 1-1300 kembali ke mode paralel (opname manual)."
      );
      setConfirmModeTarget(null);
      invalidateAllInventory();
      queryClient.invalidateQueries({ queryKey: ["accounting-report"] });
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.detail || "Gagal mengubah mode akuntansi persediaan.");
    },
  });

  const summary = summaryQuery.data?.summary ?? itemsQuery.data?.summary;
  const canViewFin = summaryQuery.data?.can_view_financial ?? itemsQuery.data?.can_view_financial ?? false;
  const items = itemsQuery.data?.items ?? [];
  const alertsData = alertsQuery.data;

  const availableCategories = useMemo(() => {
    const set = new Set<string>(categories);
    for (const it of items) {
      if (it.category) set.add(it.category);
    }
    return Array.from(set).sort();
  }, [categories, items]);

  const opnameEntries = useMemo(() => {
    return items
      .filter((it) => it.is_stocked)
      .map((it) => {
        const raw = opnameCounts[it.master_item_id];
        const hasVal = raw !== undefined && raw.trim() !== "";
        const phys = hasVal ? Number(raw) : null;
        const validPhys = phys !== null && !Number.isNaN(phys) && phys >= 0;
        const variance = validPhys ? phys - it.qty_base : 0;
        const isAnomaly =
          validPhys &&
          it.qty_base > 0 &&
          (Math.abs(variance) / it.qty_base >= 0.5 || phys >= it.qty_base * 5);
        return {
          item: it,
          raw: raw ?? "",
          hasVal: validPhys,
          phys: validPhys ? phys : 0,
          variance,
          isAnomaly,
        };
      });
  }, [items, opnameCounts]);

  const countedOpnameLines = useMemo(
    () => opnameEntries.filter((e) => e.hasVal),
    [opnameEntries]
  );

  const openOpeningDialog = (item: InventoryStockItem) => {
    setOpeningTargetItem(item);
    setOpeningQty("");
    setOpeningUnit(item.base_unit);
    setOpeningTotalValue("");
    setOpeningDate(getTodayIso());
    setOpeningExpDate("");
    setOpeningNotes("");
  };

  const openConfigDialog = (item: InventoryStockItem) => {
    setConfigTargetItem(item);
    setConfigIsStocked(item.is_stocked);
    setConfigMinStock(item.min_stock !== null ? String(item.min_stock) : "");
  };

  const handleOpnameSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (countedOpnameLines.length === 0) {
      toast.error("Isi qty fisik minimal 1 bahan sebelum menyimpan opname.");
      return;
    }
    const unconfirmed = countedOpnameLines.filter(
      (l) => l.isAnomaly && !opnameAnomConfirmed[l.item.master_item_id]
    );
    if (unconfirmed.length > 0) {
      toast.error(
        `Centang konfirmasi selisih ekstrem untuk: ${unconfirmed.map((u) => u.item.item_name).join(", ")}.`
      );
      return;
    }
    submitOpnameMutation.mutate({
      opname_date: opnameDate,
      title: opnameTitle.trim() || "Opname Fisik Bahan Baku",
      performed_by: opnameActor.trim() || defaultActorName,
      notes: opnameNotes.trim() || undefined,
      sync_to_accounting_opname: syncAccountingOpname,
      lines: countedOpnameLines.map((l) => ({
        master_item_id: l.item.master_item_id,
        physical_qty: l.phys,
        unit: l.item.base_unit,
        is_anomaly_confirmed: Boolean(opnameAnomConfirmed[l.item.master_item_id]),
      })),
    });
  };

  const statusTabs = [
    { value: "stok" as InventorySubTab, label: "Saldo & Kartu Stok", count: items.length },
    ...(canOpname ? [{ value: "opname" as InventorySubTab, label: "Opname Fisik Bahan" }] : []),
    {
      value: "alerts" as InventorySubTab,
      label: "Reorder & Kedaluwarsa",
      count:
        (alertsData?.low_stock_items.length || 0) + (alertsData?.expiring_lots.length || 0),
    },
    ...(isOwner ? [{ value: "hpp" as InventorySubTab, label: "HPP & Paralel Akuntansi" }] : []),
  ];

  const totalAlertsCount =
    (alertsData?.low_stock_items.length || 0) + (alertsData?.expiring_lots.length || 0);

  return (
    <div className="space-y-4">
      <LedgerMetricStrip
        isLoading={summaryQuery.isLoading && !summary}
        primary={{
          label: canViewFin ? "Nilai Persediaan Ledger (Rata-rata Tertimbang)" : "Total Bahan Baku Terpantau",
          value: canViewFin
            ? formatRupiah(summary?.total_value || 0)
            : `${summary?.tracked_items || 0} Item Aktif`,
          subtext: summaryQuery.data
            ? `Mode akuntansi: ${summaryQuery.data.accounting_mode === "ledger" ? "Ledger Aktif (1-1300)" : "Paralel (Opname Manual)"} · ${summary?.tracked_items || 0} bahan dilacak`
            : "Saldo otomatis dari penerimaan gudang, belanja langsung, dan konsumsi resep",
        }}
        supporting={[
          {
            key: "low_stock",
            label: "Stok Di Bawah Minimum",
            value: String(summary?.low_stock_count || 0),
            subtext: "Perlu pengajuan reorder ke Purchasing",
            accentTone: (summary?.low_stock_count || 0) > 0 ? "dp" : "neutral",
          },
          {
            key: "expiring",
            label: "Lot Mendekati Exp (<= 7 Hari)",
            value: String(summary?.expiring_soon_count || 0),
            subtext: "Prioritaskan pemakaian FEFO di dapur",
            accentTone: (summary?.expiring_soon_count || 0) > 0 ? "unpaid" : "neutral",
          },
          {
            key: "deficit",
            label: "Item Saldo Negatif (Defisit)",
            value: String(summary?.deficit_count || 0),
            subtext: "Terjadi bila produksi tercatat sebelum penerimaan",
            accentTone: (summary?.deficit_count || 0) > 0 ? "unpaid" : "cleared",
          },
        ]}
      />

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <LedgerStatusTabs
          tabs={statusTabs}
          value={subTab}
          onChange={setSubTab}
          layoutId="material-inventory-subtabs"
          ariaLabel="Sub-navigasi modul stok bahan baku"
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={invalidateAllInventory}
            className="min-h-[44px] sm:min-h-[36px] gap-1.5 border-[var(--ledger-hairline)] bg-[var(--ledger-surface)] text-[var(--ledger-ink)]"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Segarkan</span>
          </Button>
          {canReorder && totalAlertsCount > 0 && (
            <Button
              type="button"
              size="sm"
              disabled={reorderMutation.isPending}
              onClick={() => reorderMutation.mutate({})}
              className="min-h-[44px] sm:min-h-[36px] gap-1.5 bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white"
            >
              <ShoppingCart className="w-3.5 h-3.5" />
              <span>{reorderMutation.isPending ? "Membuat Draf..." : "Buat Draf Reorder"}</span>
            </Button>
          )}
        </div>
      </div>

      {subTab === "stok" && (
        <section className="space-y-3" aria-label="Daftar saldo bahan baku">
          <div className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] p-3">
            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-12 md:items-center">
              <div className="relative md:col-span-5">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ledger-muted)]" />
                <Input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Cari nama bahan baku atau alias..."
                  aria-label="Cari bahan baku"
                  className="pl-9 min-h-[44px] sm:min-h-[38px] bg-[var(--ledger-canvas)] border-[var(--ledger-hairline)]"
                />
              </div>

              <div className="md:col-span-3">
                <Select value={categoryFilter} onValueChange={setCategoryFilter}>
                  <SelectTrigger className="min-h-[44px] sm:min-h-[38px] bg-[var(--ledger-canvas)] border-[var(--ledger-hairline)]">
                    <SelectValue placeholder="Semua kategori" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Semua Kategori</SelectItem>
                    {availableCategories.map((c) => (
                      <SelectItem key={c} value={c}>
                        {c}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="md:col-span-2">
                <Select
                  value={statusFilter}
                  onValueChange={(v) => setStatusFilter(v as typeof statusFilter)}
                >
                  <SelectTrigger className="min-h-[44px] sm:min-h-[38px] bg-[var(--ledger-canvas)] border-[var(--ledger-hairline)]">
                    <SelectValue placeholder="Filter status" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">Semua Status</SelectItem>
                    <SelectItem value="low_stock">Stok Menipis</SelectItem>
                    <SelectItem value="deficit">Saldo Defisit</SelectItem>
                    <SelectItem value="expiring">Mendekati Exp</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <label className="flex items-center gap-2 text-xs text-[var(--ledger-muted)] md:col-span-2 cursor-pointer min-h-[44px] sm:min-h-[38px] px-1">
                <input
                  type="checkbox"
                  checked={includeUnstocked}
                  onChange={(e) => setIncludeUnstocked(e.target.checked)}
                  className="h-4 w-4 rounded border-[var(--ledger-hairline)] accent-[var(--brand-accent)]"
                />
                <span>Tampilkan non-stok</span>
              </label>
            </div>
          </div>

          {itemsQuery.isLoading ? (
            <InventoryLoadingBlock
              title="Memuat saldo bahan baku..."
              description="Menghitung posisi stok terakhir, nilai rata-rata tertimbang, dan status lot FEFO."
            />
          ) : itemsQuery.isError ? (
            <LedgerStateBlock
              variant="error"
              title="Gagal memuat daftar stok bahan baku"
              description="Periksa koneksi server lalu muat ulang data saldo."
              actions={
                <Button type="button" size="sm" onClick={() => itemsQuery.refetch()} className="min-h-[44px]">
                  Coba Lagi
                </Button>
              }
            />
          ) : items.length === 0 ? (
            <LedgerStateBlock
              variant="empty"
              icon={<Boxes className="h-6 w-6" />}
              title="Belum ada bahan baku sesuai filter"
              description="Tambahkan item di Katalog Master Item atau atur ulang pencarian untuk melihat saldo stok."
              actions={
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setSearch("");
                    setCategoryFilter("all");
                    setStatusFilter("all");
                  }}
                  className="min-h-[44px]"
                >
                  Reset Filter
                </Button>
              }
            />
          ) : (
            <>
              <div className="hidden md:block overflow-x-auto rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)]">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-[color:var(--ledger-hairline)] bg-[var(--ledger-recessed)] text-[var(--ledger-muted)]">
                      <th className="px-3.5 py-2.5 font-semibold">Bahan Baku</th>
                      <th className="px-3 py-2.5 font-semibold text-right">Saldo Fisik</th>
                      <th className="px-3 py-2.5 font-semibold text-right">Batas Min</th>
                      {canViewFin && <th className="px-3 py-2.5 font-semibold text-right">Harga Rata-rata</th>}
                      {canViewFin && <th className="px-3 py-2.5 font-semibold text-right">Nilai Ledger</th>}
                      <th className="px-3 py-2.5 font-semibold">Lot &amp; Exp Terdekat</th>
                      <th className="px-3.5 py-2.5 font-semibold text-right">Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[color:var(--ledger-hairline)]">
                    {items.map((item) => (
                      <tr
                        key={item.master_item_id}
                        className="hover:bg-[var(--ledger-recessed)]/50 transition-colors"
                      >
                        <td className="px-3.5 py-2.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-[var(--ledger-ink)]">{item.item_name}</span>
                            {!item.is_stocked && (
                              <Badge variant="outline" className="text-[10px]">
                                Non-stok
                              </Badge>
                            )}
                            {item.is_deficit && (
                              <Badge className="bg-[var(--signal-unpaid-soft)] text-[var(--signal-unpaid)] border-0 text-[10px]">
                                Defisit
                              </Badge>
                            )}
                            {!item.is_deficit && item.is_low_stock && (
                              <Badge className="bg-[var(--signal-dp-soft)] text-[var(--signal-dp)] border-0 text-[10px]">
                                Menipis
                              </Badge>
                            )}
                          </div>
                          <div className="text-[11px] text-[var(--ledger-muted)]">
                            {item.category} · Beli: {item.satuan_beli}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono-ledger tabular-nums font-semibold">
                          <span
                            className={cn(
                              item.is_deficit
                                ? "text-[var(--signal-unpaid)]"
                                : "text-[var(--ledger-ink)]"
                            )}
                          >
                            {fmtQty(item.qty_base)} {item.base_unit}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono-ledger tabular-nums text-[var(--ledger-muted)]">
                          {item.min_stock !== null ? `${fmtQty(item.min_stock)} ${item.base_unit}` : "Belum diatur"}
                        </td>
                        {canViewFin && (
                          <td className="px-3 py-2.5 text-right font-mono-ledger tabular-nums text-[var(--ledger-muted)]">
                            {formatRupiah(item.avg_cost_base)}/{item.base_unit}
                          </td>
                        )}
                        {canViewFin && (
                          <td className="px-3 py-2.5 text-right font-mono-ledger tabular-nums font-semibold text-[var(--ledger-ink)]">
                            {formatRupiah(item.value_total)}
                          </td>
                        )}
                        <td className="px-3 py-2.5">
                          <div className="text-[var(--ledger-ink)]">
                            {item.active_lot_count} lot aktif
                          </div>
                          {item.nearest_expired_date ? (
                            <div
                              className={cn(
                                "text-[11px] font-mono-ledger tabular-nums",
                                item.is_expiring_soon
                                  ? "font-semibold text-[var(--signal-unpaid)]"
                                  : "text-[var(--ledger-muted)]"
                              )}
                            >
                              Exp: {formatDateId(item.nearest_expired_date)}
                            </div>
                          ) : (
                            <div className="text-[11px] text-[var(--ledger-muted)]">Tanpa tgl exp</div>
                          )}
                        </td>
                        <td className="px-3.5 py-2.5 text-right">
                          <div className="inline-flex items-center gap-1">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => setLedgerItemId(item.master_item_id)}
                              className="h-8 gap-1 text-xs border-[var(--ledger-hairline)]"
                            >
                              <History className="h-3.5 w-3.5" />
                              <span>Kartu</span>
                            </Button>
                            {canOpname && item.is_stocked && (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={() => openOpeningDialog(item)}
                                className="h-8 gap-1 text-xs border-[var(--ledger-hairline)]"
                              >
                                <Plus className="h-3.5 w-3.5" />
                                <span>Saldo Awal</span>
                              </Button>
                            )}
                            {canConfigStock && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                aria-label={`Atur stok ${item.item_name}`}
                                onClick={() => openConfigDialog(item)}
                                className="h-8 w-8 p-0"
                              >
                                <Settings2 className="h-3.5 w-3.5" />
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="space-y-2.5 md:hidden">
                {items.map((item) => (
                  <div
                    key={item.master_item_id}
                    className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] p-3.5 space-y-2.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-semibold text-sm text-[var(--ledger-ink)] truncate">
                          {item.item_name}
                        </div>
                        <div className="text-xs text-[var(--ledger-muted)]">
                          {item.category} · {item.active_lot_count} lot aktif
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <div
                          className={cn(
                            "font-mono-ledger tabular-nums text-sm font-bold",
                            item.is_deficit
                              ? "text-[var(--signal-unpaid)]"
                              : "text-[var(--ledger-ink)]"
                          )}
                        >
                          {fmtQty(item.qty_base)} {item.base_unit}
                        </div>
                        {canViewFin && (
                          <div className="font-mono-ledger tabular-nums text-[11px] text-[var(--ledger-muted)]">
                            {formatRupiah(item.value_total)}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      {item.is_deficit && (
                        <Badge className="bg-[var(--signal-unpaid-soft)] text-[var(--signal-unpaid)] border-0">
                          Saldo Defisit
                        </Badge>
                      )}
                      {!item.is_deficit && item.is_low_stock && (
                        <Badge className="bg-[var(--signal-dp-soft)] text-[var(--signal-dp)] border-0">
                          Di bawah min ({fmtQty(item.min_stock || 0)} {item.base_unit})
                        </Badge>
                      )}
                      {item.nearest_expired_date && (
                        <Badge
                          variant="outline"
                          className={cn(
                            item.is_expiring_soon
                              ? "border-[var(--signal-unpaid)] text-[var(--signal-unpaid)]"
                              : "border-[var(--ledger-hairline)] text-[var(--ledger-muted)]"
                          )}
                        >
                          Exp {formatDateId(item.nearest_expired_date)}
                        </Badge>
                      )}
                    </div>

                    <div className="grid grid-cols-3 gap-2 pt-1">
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => setLedgerItemId(item.master_item_id)}
                        className="min-h-[44px] text-xs border-[var(--ledger-hairline)]"
                      >
                        Kartu Stok
                      </Button>
                      {canOpname && item.is_stocked && (
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => openOpeningDialog(item)}
                          className="min-h-[44px] text-xs border-[var(--ledger-hairline)]"
                        >
                          Saldo Awal
                        </Button>
                      )}
                      {canConfigStock && (
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => openConfigDialog(item)}
                          className="min-h-[44px] text-xs border-[var(--ledger-hairline)]"
                        >
                          Batas Min
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </section>
      )}

      {subTab === "opname" && canOpname && (
        <section className="space-y-4" aria-label="Opname fisik bahan baku per item">
          <form
            onSubmit={handleOpnameSubmit}
            className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] p-4 space-y-4"
          >
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between border-b border-[color:var(--ledger-hairline)] pb-3">
              <div>
                <h2 className="text-sm font-bold text-[var(--ledger-ink)]">
                  Form Hitung Fisik Bahan Per Item
                </h2>
                <p className="text-xs text-[var(--ledger-muted)]">
                  Isi item yang dihitung fisik; item kosong tidak diubah. Selisih otomatis menjadi mutasi koreksi opname.
                </p>
              </div>
              <Button
                type="submit"
                disabled={submitOpnameMutation.isPending || countedOpnameLines.length === 0}
                className="min-h-[44px] bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white gap-1.5"
              >
                <ClipboardCheck className="h-4 w-4" />
                <span>
                  {submitOpnameMutation.isPending
                    ? "Menyimpan..."
                    : `Simpan Opname (${countedOpnameLines.length} item)`}
                </span>
              </Button>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="space-y-1">
                <Label htmlFor="mat-opname-date" className="text-xs">
                  Tanggal Opname
                </Label>
                <Input
                  id="mat-opname-date"
                  type="date"
                  value={opnameDate}
                  onChange={(e) => setOpnameDate(e.target.value)}
                  className="min-h-[44px] bg-[var(--ledger-canvas)] border-[var(--ledger-hairline)]"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="mat-opname-title" className="text-xs">
                  Judul Sesi
                </Label>
                <Input
                  id="mat-opname-title"
                  value={opnameTitle}
                  onChange={(e) => setOpnameTitle(e.target.value)}
                  placeholder="Opname Mingguan Gudang"
                  className="min-h-[44px] bg-[var(--ledger-canvas)] border-[var(--ledger-hairline)]"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="mat-opname-actor" className="text-xs">
                  Petugas Hitung
                </Label>
                <Input
                  id="mat-opname-actor"
                  value={opnameActor}
                  onChange={(e) => setOpnameActor(e.target.value)}
                  placeholder="Nama petugas"
                  className="min-h-[44px] bg-[var(--ledger-canvas)] border-[var(--ledger-hairline)]"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="mat-opname-notes" className="text-xs">
                  Catatan Sesi
                </Label>
                <Input
                  id="mat-opname-notes"
                  value={opnameNotes}
                  onChange={(e) => setOpnameNotes(e.target.value)}
                  placeholder="Opsional"
                  className="min-h-[44px] bg-[var(--ledger-canvas)] border-[var(--ledger-hairline)]"
                />
              </div>
            </div>

            {isOwner && (
              <label className="inline-flex items-center gap-2 text-xs text-[var(--ledger-muted)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={syncAccountingOpname}
                  onChange={(e) => setSyncAccountingOpname(e.target.checked)}
                  className="h-4 w-4 rounded border-[var(--ledger-hairline)] accent-[var(--brand-accent)]"
                />
                <span>
                  Catat juga nilai total hasil opname ke Stock Opname Akuntansi (InventoryOpname)
                </span>
              </label>
            )}

            {itemsQuery.isLoading ? (
              <InventoryLoadingBlock
                title="Memuat daftar bahan opname..."
                description="Menyiapkan saldo teoritis masing-masing bahan baku."
              />
            ) : opnameEntries.length === 0 ? (
              <LedgerStateBlock
                variant="empty"
                title="Tidak ada bahan berstatus stok aktif"
                description="Aktifkan pelacakan stok pada item bahan terlebih dahulu."
              />
            ) : (
              <div className="space-y-2">
                {opnameEntries.map(({ item, raw, hasVal, variance, isAnomaly }) => (
                  <div
                    key={item.master_item_id}
                    className="rounded-lg border border-[color:var(--ledger-hairline)] bg-[var(--ledger-canvas)] p-3 flex flex-col gap-2.5 md:flex-row md:items-center md:justify-between"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="font-semibold text-xs sm:text-sm text-[var(--ledger-ink)]">
                        {item.item_name}
                      </div>
                      <div className="text-xs text-[var(--ledger-muted)] font-mono-ledger tabular-nums">
                        Teoritis sistem: {fmtQty(item.qty_base)} {item.base_unit}
                      </div>
                      {isAnomaly && (
                        <label className="mt-1.5 inline-flex items-center gap-2 text-xs font-medium text-[var(--signal-unpaid)] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={Boolean(opnameAnomConfirmed[item.master_item_id])}
                            onChange={(e) =>
                              setOpnameAnomConfirmed((prev) => ({
                                ...prev,
                                [item.master_item_id]: e.target.checked,
                              }))
                            }
                            className="h-4 w-4 accent-[var(--signal-unpaid)]"
                          />
                          <span>Konfirmasi selisih ekstrem (&gt;= 50% atau &gt;= 5x sistem)</span>
                        </label>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          setOpnameCounts((prev) => ({
                            ...prev,
                            [item.master_item_id]: String(Math.max(0, item.qty_base)),
                          }))
                        }
                        className="min-h-[44px] sm:min-h-[38px] text-xs border-[var(--ledger-hairline)] bg-[var(--ledger-surface)]"
                      >
                        Sesuai
                      </Button>
                      <div className="flex items-center gap-1.5">
                        <Input
                          type="number"
                          step="any"
                          min="0"
                          inputMode="decimal"
                          value={raw}
                          onChange={(e) =>
                            setOpnameCounts((prev) => ({
                              ...prev,
                              [item.master_item_id]: e.target.value,
                            }))
                          }
                          placeholder="Qty fisik"
                          aria-label={`Qty fisik ${item.item_name}`}
                          className="w-28 min-h-[44px] sm:min-h-[38px] font-mono-ledger tabular-nums bg-[var(--ledger-surface)] border-[var(--ledger-hairline)]"
                        />
                        <span className="text-xs text-[var(--ledger-muted)] w-12">
                          {item.base_unit}
                        </span>
                      </div>
                      {hasVal && (
                        <Badge
                          className={cn(
                            "font-mono-ledger tabular-nums border-0 text-xs",
                            Math.abs(variance) < 0.001
                              ? "bg-[var(--brand-soft)] text-[var(--brand-soft-ink)]"
                              : variance < 0
                              ? "bg-[var(--signal-unpaid-soft)] text-[var(--signal-unpaid)]"
                              : "bg-[var(--signal-dp-soft)] text-[var(--signal-dp)]"
                          )}
                        >
                          {variance > 0 ? "+" : ""}
                          {fmtQty(variance)} {item.base_unit}
                        </Badge>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </form>

          <div className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] p-4 space-y-3">
            <h3 className="text-sm font-bold text-[var(--ledger-ink)]">Riwayat Sesi Opname Bahan</h3>
            {opnameSessionsQuery.isLoading ? (
              <InventoryLoadingBlock
                title="Memuat riwayat opname..."
                description="Mengambil daftar sesi opname fisik bahan yang sudah tersimpan."
              />
            ) : opnameSessionsQuery.isError ? (
              <LedgerStateBlock
                variant="error"
                title="Gagal memuat riwayat opname"
                description="Silakan coba muat ulang."
                actions={
                  <Button type="button" size="sm" onClick={() => opnameSessionsQuery.refetch()} className="min-h-[44px]">
                    Coba Lagi
                  </Button>
                }
              />
            ) : (opnameSessionsQuery.data?.sessions.length || 0) === 0 ? (
              <LedgerStateBlock
                variant="empty"
                title="Belum ada sesi opname bahan"
                description="Isi angka fisik pada formulir di atas untuk mencatat sesi opname pertama."
              />
            ) : (
              <div className="divide-y divide-[color:var(--ledger-hairline)]">
                {opnameSessionsQuery.data!.sessions.map((s) => (
                  <div key={s.id} className="py-2.5 flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <div className="text-xs font-semibold text-[var(--ledger-ink)]">
                        #{s.id} · {s.title}
                      </div>
                      <div className="text-[11px] text-[var(--ledger-muted)]">
                        {s.opname_date ? formatDateId(s.opname_date) : "-"} · Petugas: {s.performed_by || s.actor} · {s.line_count} item
                      </div>
                    </div>
                    {canViewFin && (
                      <div className="font-mono-ledger tabular-nums text-xs font-semibold text-[var(--ledger-ink)]">
                        Selisih nilai: {s.total_variance_value >= 0 ? "+" : ""}
                        {formatRupiah(s.total_variance_value)}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      )}

      {subTab === "alerts" && (
        <section className="space-y-4" aria-label="Peringatan reorder dan kedaluwarsa">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] p-3.5">
            <div>
              <h2 className="text-sm font-bold text-[var(--ledger-ink)]">
                Pemantauan Stok Minimum &amp; Lot Kedaluwarsa (FEFO)
              </h2>
              <p className="text-xs text-[var(--ledger-muted)]">
                Otomatisasi draf pengajuan belanja untuk item menipis dan antrean lot terdekat kedaluwarsa.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {canConfigStock && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={telegramAlertMutation.isPending}
                  onClick={() => telegramAlertMutation.mutate()}
                  className="min-h-[44px] sm:min-h-[38px] gap-1.5 border-[var(--ledger-hairline)]"
                >
                  <Send className="h-3.5 w-3.5" />
                  <span>{telegramAlertMutation.isPending ? "Mengirim..." : "Kirim Alert Telegram"}</span>
                </Button>
              )}
              {canReorder && (
                <Button
                  type="button"
                  size="sm"
                  disabled={
                    reorderMutation.isPending ||
                    !(alertsData?.low_stock_items.some((i) => !i.has_open_pr))
                  }
                  onClick={() => reorderMutation.mutate({})}
                  className="min-h-[44px] sm:min-h-[38px] gap-1.5 bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white"
                >
                  <ShoppingCart className="h-3.5 w-3.5" />
                  <span>Buat Draf PR Reorder</span>
                </Button>
              )}
              {onNavigateToRequests && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={onNavigateToRequests}
                  className="min-h-[44px] sm:min-h-[38px] border-[var(--ledger-hairline)]"
                >
                  Buka Alur Pengadaan
                </Button>
              )}
            </div>
          </div>

          {alertsQuery.isLoading ? (
            <InventoryLoadingBlock
              title="Memuat peringatan stok dan kedaluwarsa..."
              description="Memeriksa ambang minimum serta tanggal kedaluwarsa seluruh lot aktif."
            />
          ) : alertsQuery.isError ? (
            <LedgerStateBlock
              variant="error"
              title="Gagal memuat peringatan stok"
              description="Silakan coba muat ulang."
              actions={
                <Button type="button" size="sm" onClick={() => alertsQuery.refetch()} className="min-h-[44px]">
                  Coba Lagi
                </Button>
              }
            />
          ) : totalAlertsCount === 0 ? (
            <LedgerStateBlock
              variant="empty"
              icon={<CheckCircle2 className="h-6 w-6 text-[var(--signal-cleared)]" />}
              title="Stok bahan baku dalam kondisi aman"
              description="Belum ada item di bawah stok minimum maupun lot yang mendekati kedaluwarsa dalam 7 hari ke depan."
            />
          ) : (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <div className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-bold text-[var(--ledger-ink)]">
                    Item Di Bawah Batas Minimum ({alertsData?.low_stock_items.length || 0})
                  </h3>
                </div>
                {(alertsData?.low_stock_items.length || 0) === 0 ? (
                  <p className="text-xs text-[var(--ledger-muted)]">Semua item masih memenuhi batas stok minimum.</p>
                ) : (
                  <div className="divide-y divide-[color:var(--ledger-hairline)]">
                    {alertsData!.low_stock_items.map((it) => (
                      <div key={it.master_item_id} className="py-2.5 flex items-center justify-between gap-2">
                        <div>
                          <div className="text-xs font-semibold text-[var(--ledger-ink)]">{it.item_name}</div>
                          <div className="text-[11px] text-[var(--ledger-muted)] font-mono-ledger tabular-nums">
                            Stok {fmtQty(it.current_qty)} / Min {fmtQty(it.min_stock)} {it.base_unit} · Saran beli{" "}
                            {it.suggested_order_qty} {it.order_unit}
                          </div>
                        </div>
                        {it.has_open_pr ? (
                          <Badge variant="outline" className="text-[10px] shrink-0">
                            PR Terbuka
                          </Badge>
                        ) : (
                          <Badge className="bg-[var(--signal-dp-soft)] text-[var(--signal-dp)] border-0 text-[10px] shrink-0">
                            Perlu Order
                          </Badge>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] p-4 space-y-3">
                <h3 className="text-sm font-bold text-[var(--ledger-ink)]">
                  Lot Mendekati / Lewat Kedaluwarsa ({alertsData?.expiring_lots.length || 0})
                </h3>
                {(alertsData?.expiring_lots.length || 0) === 0 ? (
                  <p className="text-xs text-[var(--ledger-muted)]">
                    Tidak ada lot dengan tanggal kedaluwarsa dalam 7 hari ke depan.
                  </p>
                ) : (
                  <div className="divide-y divide-[color:var(--ledger-hairline)]">
                    {alertsData!.expiring_lots.map((lt) => (
                      <div key={lt.lot_id} className="py-2.5 flex items-center justify-between gap-2">
                        <div>
                          <div className="text-xs font-semibold text-[var(--ledger-ink)]">
                            {lt.item_name} <span className="font-mono-ledger text-[var(--ledger-muted)]">({lt.lot_code})</span>
                          </div>
                          <div className="text-[11px] text-[var(--ledger-muted)] font-mono-ledger tabular-nums">
                            Sisa {fmtQty(lt.qty_remaining)} {lt.base_unit} · Exp {formatDateId(lt.expired_date)}
                          </div>
                        </div>
                        <Badge
                          className={cn(
                            "border-0 text-[10px] shrink-0",
                            lt.days_left < 0
                              ? "bg-[var(--signal-unpaid-soft)] text-[var(--signal-unpaid)]"
                              : "bg-[var(--signal-dp-soft)] text-[var(--signal-dp)]"
                          )}
                        >
                          {lt.days_left < 0 ? `Lewat ${Math.abs(lt.days_left)} hari` : `H-${lt.days_left}`}
                        </Badge>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </section>
      )}

      {subTab === "hpp" && isOwner && (
        <section className="space-y-4" aria-label="Perbandingan HPP resep dan integrasi akuntansi paralel">
          <div className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] p-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <Layers className="h-4 w-4 text-[var(--brand-accent-ink)]" />
                <h2 className="text-sm font-bold text-[var(--ledger-ink)]">
                  Integrasi Akun Persediaan 1-1300 (Paralel vs Ledger)
                </h2>
              </div>
              <p className="text-xs text-[var(--ledger-muted)]">
                Bandingkan nilai opname manual vs saldo ledger sebelum mengalihkan sumber Neraca dan Laba Rugi. Periode terkunci selalu dibekukan.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Select value={String(hppMonth)} onValueChange={(v) => setHppMonth(Number(v))}>
                <SelectTrigger className="w-32 min-h-[44px] sm:min-h-[36px] bg-[var(--ledger-canvas)] border-[var(--ledger-hairline)]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Array.from({ length: 12 }, (_, idx) => idx + 1).map((m) => (
                    <SelectItem key={m} value={String(m)}>
                      Bulan {m}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Input
                type="number"
                value={hppYear}
                onChange={(e) => setHppYear(Number(e.target.value) || defaultYear)}
                className="w-24 min-h-[44px] sm:min-h-[36px] font-mono-ledger tabular-nums bg-[var(--ledger-canvas)] border-[var(--ledger-hairline)]"
              />
            </div>
          </div>

          {hppQuery.isLoading ? (
            <InventoryLoadingBlock
              title="Menghitung perbandingan HPP dan posisi paralel..."
              description="Mengagregasi output produksi, BOM resep, konsumsi aktual, dan nilai persediaan."
            />
          ) : hppQuery.isError ? (
            <LedgerStateBlock
              variant="error"
              title="Gagal memuat analisis HPP & akuntansi paralel"
              description="Silakan coba muat ulang."
              actions={
                <Button type="button" size="sm" onClick={() => hppQuery.refetch()} className="min-h-[44px]">
                  Coba Lagi
                </Button>
              }
            />
          ) : hppQuery.data ? (
            <>
              {hppQuery.data.inventory_parallel && (
                <div className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] p-4 space-y-3">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold text-[var(--ledger-muted)]">Mode Aktif:</span>
                      <Badge
                        className={cn(
                          "border-0 text-xs",
                          hppQuery.data.inventory_parallel.mode === "ledger"
                            ? "bg-[var(--brand-soft)] text-[var(--brand-soft-ink)]"
                            : "bg-[var(--signal-dp-soft)] text-[var(--signal-dp)]"
                        )}
                      >
                        {hppQuery.data.inventory_parallel.mode === "ledger"
                          ? "Ledger Aktif (Cutover)"
                          : "Mode Paralel (Opname Manual)"}
                      </Badge>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        setConfirmModeTarget(
                          hppQuery.data!.inventory_parallel!.mode === "ledger" ? "parallel" : "ledger"
                        )
                      }
                      className="min-h-[44px] sm:min-h-[36px] border-[var(--ledger-hairline)]"
                    >
                      {hppQuery.data.inventory_parallel.mode === "ledger"
                        ? "Kembalikan ke Mode Paralel"
                        : "Aktifkan Mode Ledger (Cutover)"}
                    </Button>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div className="rounded-lg border border-[color:var(--ledger-hairline)] bg-[var(--ledger-canvas)] p-3">
                      <div className="text-[11px] text-[var(--ledger-muted)]">Persediaan Akhir Opname Manual</div>
                      <div className="font-mono-ledger tabular-nums text-base font-bold text-[var(--ledger-ink)]">
                        {formatRupiah(hppQuery.data.inventory_parallel.manual_end)}
                      </div>
                    </div>
                    <div className="rounded-lg border border-[color:var(--ledger-hairline)] bg-[var(--ledger-canvas)] p-3">
                      <div className="text-[11px] text-[var(--ledger-muted)]">Persediaan Akhir Ledger Bahan</div>
                      <div className="font-mono-ledger tabular-nums text-base font-bold text-[var(--ledger-ink)]">
                        {formatRupiah(hppQuery.data.inventory_parallel.ledger_end)}
                      </div>
                    </div>
                    <div className="rounded-lg border border-[color:var(--ledger-hairline)] bg-[var(--ledger-canvas)] p-3">
                      <div className="text-[11px] text-[var(--ledger-muted)]">Selisih Ledger vs Manual</div>
                      <div className="font-mono-ledger tabular-nums text-base font-bold text-[var(--ledger-ink)]">
                        {hppQuery.data.inventory_parallel.variance_end >= 0 ? "+" : ""}
                        {formatRupiah(hppQuery.data.inventory_parallel.variance_end)}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              <div className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-bold text-[var(--ledger-ink)]">
                    HPP Teoritis Resep vs Konsumsi Aktual &amp; Waste
                  </h3>
                  <div className="flex flex-wrap gap-3 text-xs font-mono-ledger tabular-nums">
                    <span>Teoritis: {formatRupiah(hppQuery.data.totals.theoretical_cost)}</span>
                    <span>Aktual Produksi: {formatRupiah(hppQuery.data.totals.actual_production_cost)}</span>
                    <span>Waste: {formatRupiah(hppQuery.data.totals.waste_cost)}</span>
                    <span className="font-bold">
                      Selisih: {hppQuery.data.totals.variance_cost >= 0 ? "+" : ""}
                      {formatRupiah(hppQuery.data.totals.variance_cost)}
                    </span>
                  </div>
                </div>

                {hppQuery.data.items.length === 0 ? (
                  <LedgerStateBlock
                    variant="empty"
                    title="Belum ada pemakaian produksi pada periode ini"
                    description="Catat produksi dengan menu beresep untuk membandingkan biaya teoritis terhadap aktual."
                  />
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="border-b border-[color:var(--ledger-hairline)] bg-[var(--ledger-recessed)] text-[var(--ledger-muted)]">
                          <th className="px-3 py-2 font-semibold">Bahan</th>
                          <th className="px-3 py-2 font-semibold text-right">Resep Teoritis</th>
                          <th className="px-3 py-2 font-semibold text-right">Konsumsi Aktual</th>
                          <th className="px-3 py-2 font-semibold text-right">Waste / Reject</th>
                          <th className="px-3 py-2 font-semibold text-right">Koreksi Opname</th>
                          <th className="px-3 py-2 font-semibold text-right">Selisih Biaya</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[color:var(--ledger-hairline)]">
                        {hppQuery.data.items.map((r) => (
                          <tr key={r.master_item_id}>
                            <td className="px-3 py-2 font-medium text-[var(--ledger-ink)]">{r.item_name}</td>
                            <td className="px-3 py-2 text-right font-mono-ledger tabular-nums">
                              {fmtQty(r.theoretical_qty)} {r.base_unit} ({formatRupiah(r.theoretical_cost)})
                            </td>
                            <td className="px-3 py-2 text-right font-mono-ledger tabular-nums">
                              {fmtQty(r.actual_production_qty)} {r.base_unit} ({formatRupiah(r.actual_production_cost)})
                            </td>
                            <td className="px-3 py-2 text-right font-mono-ledger tabular-nums text-[var(--signal-unpaid)]">
                              {fmtQty(r.waste_qty)} {r.base_unit} ({formatRupiah(r.waste_cost)})
                            </td>
                            <td className="px-3 py-2 text-right font-mono-ledger tabular-nums">
                              {formatRupiah(r.opname_shrinkage_cost)}
                            </td>
                            <td className="px-3 py-2 text-right font-mono-ledger tabular-nums font-semibold">
                              {r.variance_cost >= 0 ? "+" : ""}
                              {formatRupiah(r.variance_cost)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          ) : null}
        </section>
      )}

      {/* Dialog Kartu Stok & Lot FEFO */}
      <Dialog open={ledgerItemId !== null} onOpenChange={(o) => !o && setLedgerItemId(null)}>
        <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto bg-[var(--ledger-surface)] border-[var(--ledger-hairline)]">
          <DialogHeader>
            <DialogTitle className="text-[var(--ledger-ink)]">
              Kartu Stok: {ledgerQuery.data?.item.item_name || "Memuat..."}
            </DialogTitle>
            <DialogDescription>
              Riwayat mutasi satuan dasar dan lot aktif berdasarkan urutan FEFO.
            </DialogDescription>
          </DialogHeader>

          {ledgerQuery.isLoading ? (
            <InventoryLoadingBlock
              title="Memuat kartu stok..."
              description="Mengambil mutasi ledger dan daftar lot aktif."
            />
          ) : ledgerQuery.data ? (
            <div className="space-y-4 text-xs">
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                <div className="rounded-lg border border-[color:var(--ledger-hairline)] bg-[var(--ledger-canvas)] p-2.5">
                  <div className="text-[11px] text-[var(--ledger-muted)]">Saldo Fisik</div>
                  <div className="font-mono-ledger tabular-nums font-bold text-[var(--ledger-ink)]">
                    {fmtQty(ledgerQuery.data.item.qty_base)} {ledgerQuery.data.item.base_unit}
                  </div>
                </div>
                {canViewFin && (
                  <>
                    <div className="rounded-lg border border-[color:var(--ledger-hairline)] bg-[var(--ledger-canvas)] p-2.5">
                      <div className="text-[11px] text-[var(--ledger-muted)]">Nilai Persediaan</div>
                      <div className="font-mono-ledger tabular-nums font-bold text-[var(--ledger-ink)]">
                        {formatRupiah(ledgerQuery.data.item.value_total)}
                      </div>
                    </div>
                    <div className="rounded-lg border border-[color:var(--ledger-hairline)] bg-[var(--ledger-canvas)] p-2.5">
                      <div className="text-[11px] text-[var(--ledger-muted)]">Rata-rata / {ledgerQuery.data.item.base_unit}</div>
                      <div className="font-mono-ledger tabular-nums font-bold text-[var(--ledger-ink)]">
                        {formatRupiah(ledgerQuery.data.item.avg_cost_base)}
                      </div>
                    </div>
                  </>
                )}
                <div className="rounded-lg border border-[color:var(--ledger-hairline)] bg-[var(--ledger-canvas)] p-2.5">
                  <div className="text-[11px] text-[var(--ledger-muted)]">Lot Aktif</div>
                  <div className="font-mono-ledger tabular-nums font-bold text-[var(--ledger-ink)]">
                    {ledgerQuery.data.lots.length} lot
                  </div>
                </div>
              </div>

              {ledgerQuery.data.lots.length > 0 && (
                <div className="space-y-1.5">
                  <div className="font-semibold text-[var(--ledger-ink)]">Antrean Lot Aktif (FEFO)</div>
                  <div className="divide-y divide-[color:var(--ledger-hairline)] rounded-lg border border-[color:var(--ledger-hairline)]">
                    {ledgerQuery.data.lots.map((lt) => (
                      <div key={lt.id} className="px-3 py-2 flex items-center justify-between gap-2">
                        <div>
                          <span className="font-mono-ledger font-semibold">{lt.lot_code}</span>
                          <span className="text-[var(--ledger-muted)]">
                            {" "}
                            · Masuk {formatDateId(lt.received_date)}
                            {lt.expired_date ? ` · Exp ${formatDateId(lt.expired_date)}` : " · Tanpa tgl exp"}
                          </span>
                        </div>
                        <div className="font-mono-ledger tabular-nums font-semibold">
                          {fmtQty(lt.qty_remaining)} / {fmtQty(lt.qty_initial)} {lt.base_unit}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="space-y-1.5">
                <div className="font-semibold text-[var(--ledger-ink)]">Mutasi Ledger Terbaru</div>
                {ledgerQuery.data.movements.length === 0 ? (
                  <p className="text-[var(--ledger-muted)]">Belum ada catatan mutasi untuk bahan ini.</p>
                ) : (
                  <div className="divide-y divide-[color:var(--ledger-hairline)] rounded-lg border border-[color:var(--ledger-hairline)]">
                    {ledgerQuery.data.movements.map((mv) => (
                      <div key={mv.id} className="px-3 py-2 flex flex-col gap-0.5 sm:flex-row sm:items-center sm:justify-between">
                        <div>
                          <div className="font-medium text-[var(--ledger-ink)]">
                            {MOVEMENT_LABEL_MAP[mv.movement_type] || mv.movement_type} · {formatDateId(mv.movement_date)}
                          </div>
                          <div className="text-[11px] text-[var(--ledger-muted)]">{mv.notes}</div>
                        </div>
                        <div className="text-right font-mono-ledger tabular-nums shrink-0">
                          <div
                            className={cn(
                              "font-semibold",
                              mv.qty_base > 0
                                ? "text-[var(--brand-accent-ink)]"
                                : mv.qty_base < 0
                                ? "text-[var(--signal-unpaid)]"
                                : "text-[var(--ledger-muted)]"
                            )}
                          >
                            {mv.qty_base > 0 ? "+" : ""}
                            {fmtQty(mv.qty_base)} {mv.base_unit}
                          </div>
                          {canViewFin && (
                            <div className="text-[11px] text-[var(--ledger-muted)]">
                              {mv.value_delta >= 0 ? "+" : ""}
                              {formatRupiah(mv.value_delta)}
                            </div>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>

      {/* Dialog Saldo Awal */}
      <Dialog open={openingTargetItem !== null} onOpenChange={(o) => !o && setOpeningTargetItem(null)}>
        <DialogContent className="max-w-md bg-[var(--ledger-surface)] border-[var(--ledger-hairline)]">
          <DialogHeader>
            <DialogTitle>Catat Saldo Awal Bahan</DialogTitle>
            <DialogDescription>
              {openingTargetItem?.item_name} (satuan dasar {openingTargetItem?.base_unit})
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!openingTargetItem) return;
              const q = Number(openingQty);
              if (!(q > 0)) {
                toast.error("Qty saldo awal harus lebih dari 0.");
                return;
              }
              openingMutation.mutate({
                master_item_id: openingTargetItem.master_item_id,
                qty: q,
                unit: openingUnit || openingTargetItem.base_unit,
                total_value: openingTotalValue ? Number(openingTotalValue) : undefined,
                movement_date: openingDate,
                expired_date: openingExpDate || undefined,
                notes: openingNotes.trim() || undefined,
              });
            }}
            className="space-y-3"
          >
            <div className="grid grid-cols-2 gap-2.5">
              <div className="space-y-1">
                <Label htmlFor="open-qty" className="text-xs">Qty Fisik</Label>
                <Input
                  id="open-qty"
                  type="number"
                  step="any"
                  min="0"
                  required
                  value={openingQty}
                  onChange={(e) => setOpeningQty(e.target.value)}
                  className="min-h-[44px]"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="open-unit" className="text-xs">Satuan</Label>
                <Select value={openingUnit} onValueChange={setOpeningUnit}>
                  <SelectTrigger id="open-unit" className="min-h-[44px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {Array.from(new Set([openingTargetItem?.base_unit || "Pcs", openingTargetItem?.satuan_beli || "Pcs", ...units])).map(
                      (u) => (
                        <SelectItem key={u} value={u}>
                          {u}
                        </SelectItem>
                      )
                    )}
                  </SelectContent>
                </Select>
              </div>
            </div>
            {canViewFin && (
              <div className="space-y-1">
                <Label htmlFor="open-val" className="text-xs">Total Nilai Rupiah (Opsional)</Label>
                <Input
                  id="open-val"
                  type="number"
                  step="any"
                  min="0"
                  value={openingTotalValue}
                  onChange={(e) => setOpeningTotalValue(e.target.value)}
                  placeholder="Kosongkan untuk pakai harga rata-rata terakhir"
                  className="min-h-[44px]"
                />
              </div>
            )}
            <div className="grid grid-cols-2 gap-2.5">
              <div className="space-y-1">
                <Label htmlFor="open-date" className="text-xs">Tanggal Saldo</Label>
                <Input
                  id="open-date"
                  type="date"
                  value={openingDate}
                  onChange={(e) => setOpeningDate(e.target.value)}
                  className="min-h-[44px]"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="open-exp" className="text-xs">Tgl Kedaluwarsa (Opsional)</Label>
                <Input
                  id="open-exp"
                  type="date"
                  value={openingExpDate}
                  onChange={(e) => setOpeningExpDate(e.target.value)}
                  className="min-h-[44px]"
                />
              </div>
            </div>
            <div className="space-y-1">
              <Label htmlFor="open-notes" className="text-xs">Catatan</Label>
              <Input
                id="open-notes"
                value={openingNotes}
                onChange={(e) => setOpeningNotes(e.target.value)}
                placeholder="Saldo awal stok gudang"
                className="min-h-[44px]"
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpeningTargetItem(null)} className="min-h-[44px]">
                Batal
              </Button>
              <Button
                type="submit"
                disabled={openingMutation.isPending}
                className="min-h-[44px] bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white"
              >
                {openingMutation.isPending ? "Menyimpan..." : "Simpan Saldo Awal"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Dialog Pengaturan Stok Minimum */}
      <Dialog open={configTargetItem !== null} onOpenChange={(o) => !o && setConfigTargetItem(null)}>
        <DialogContent className="max-w-md bg-[var(--ledger-surface)] border-[var(--ledger-hairline)]">
          <DialogHeader>
            <DialogTitle>Pengaturan Stok Item</DialogTitle>
            <DialogDescription>{configTargetItem?.item_name}</DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!configTargetItem) return;
              const trimmed = configMinStock.trim();
              const parsed = trimmed ? Number(trimmed) : null;
              if (parsed !== null && (Number.isNaN(parsed) || parsed < 0)) {
                toast.error("Batas minimum tidak valid.");
                return;
              }
              configMutation.mutate({
                id: configTargetItem.master_item_id,
                is_stocked: configIsStocked,
                min_stock: parsed,
                clear_min_stock: trimmed === "" || parsed === 0,
              });
            }}
            className="space-y-4"
          >
            <label className="flex items-center gap-2.5 text-xs font-medium text-[var(--ledger-ink)] cursor-pointer">
              <input
                type="checkbox"
                checked={configIsStocked}
                onChange={(e) => setConfigIsStocked(e.target.checked)}
                className="h-4 w-4 accent-[var(--brand-accent)]"
              />
              <span>Lacak item ini di ledger stok bahan baku</span>
            </label>
            <div className="space-y-1">
              <Label htmlFor="cfg-min-stock" className="text-xs">
                Batas Stok Minimum ({configTargetItem?.base_unit})
              </Label>
              <Input
                id="cfg-min-stock"
                type="number"
                step="any"
                min="0"
                value={configMinStock}
                onChange={(e) => setConfigMinStock(e.target.value)}
                placeholder="Kosongkan untuk menonaktifkan alert minimum"
                className="min-h-[44px]"
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setConfigTargetItem(null)} className="min-h-[44px]">
                Batal
              </Button>
              <Button
                type="submit"
                disabled={configMutation.isPending}
                className="min-h-[44px] bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white"
              >
                {configMutation.isPending ? "Menyimpan..." : "Simpan Pengaturan"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Dialog Konfirmasi Mode Akuntansi */}
      <Dialog open={confirmModeTarget !== null} onOpenChange={(o) => !o && setConfirmModeTarget(null)}>
        <DialogContent className="sm:max-w-md rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] p-4 sm:p-5">
          <DialogHeader className="text-left space-y-1">
            <DialogTitle className="text-base font-bold text-[var(--ledger-ink)]">
              {confirmModeTarget === "ledger"
                ? "Aktifkan Mode Ledger untuk Akun 1-1300?"
                : "Kembalikan Akun 1-1300 ke Mode Paralel?"}
            </DialogTitle>
            <DialogDescription className="text-xs text-[var(--ledger-muted)] leading-relaxed">
              {confirmModeTarget === "ledger"
                ? "Periode yang sudah dikunci tetap dibekukan nilainya. Periode terbuka mulai tanggal cutover akan membaca saldo ledger bahan baku."
                : "Laporan akuntansi akan kembali membaca nilai Stock Opname manual pada akun Persediaan 1-1300."}
            </DialogDescription>
          </DialogHeader>
          {confirmModeTarget === "ledger" && (
            <div className="space-y-1.5 pt-1">
              <Label htmlFor="cutover-date" className="text-xs">
                Tanggal Cutover Efektif
              </Label>
              <Input
                id="cutover-date"
                type="date"
                value={cutoverDateInput}
                onChange={(e) => setCutoverDateInput(e.target.value)}
                className="min-h-[44px]"
              />
            </div>
          )}
          <DialogFooter className="pt-2.5 border-t border-[color:var(--ledger-hairline)] flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setConfirmModeTarget(null)}
              disabled={accountingModeMutation.isPending}
              className="min-h-[44px] sm:min-h-[36px] text-xs font-semibold"
            >
              Batal
            </Button>
            <Button
              type="button"
              disabled={accountingModeMutation.isPending}
              onClick={() => {
                if (!confirmModeTarget) return;
                accountingModeMutation.mutate({
                  mode: confirmModeTarget,
                  cutover_date: confirmModeTarget === "ledger" ? cutoverDateInput : undefined,
                });
              }}
              className="min-h-[44px] sm:min-h-[36px] text-xs font-semibold bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white"
            >
              {accountingModeMutation.isPending
                ? "Memproses..."
                : confirmModeTarget === "ledger"
                ? "Aktifkan Mode Ledger"
                : "Kembalikan ke Paralel"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};
