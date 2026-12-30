import React, { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Boxes,
  CheckCircle2,
  ClipboardCheck,
  Download,
  FileSpreadsheet,
  History,
  Layers,
  Plus,
  Printer,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Settings2,
  ShoppingCart,
  SlidersHorizontal,
  Trash2,
  Upload,
  Users,
  X,
} from "lucide-react";
import { toast } from "sonner";
import {
  createInventoryOpeningBalance,
  createInventoryReorderDraft,
  downloadInventoryOpnameTemplate,
  getInventoryAlerts,
  getInventoryHppComparison,
  getInventoryItemLedger,
  getInventoryItems,
  getInventoryOpnameTemplates,
  getInventorySummary,
  getMaterialOpnameSessions,
  parseInventoryOpnameUpload,
  resetInventoryOpnameTemplates,
  setInventoryAccountingMode,
  submitMaterialOpnameSession,
  triggerInventoryTelegramAlert,
  updateInventoryOpnameTemplates,
  updateInventoryStockConfig,
} from "@/lib/api";
import { formatDateId, formatRupiah, formatRupiahCompact, formatUnitShort } from "@/lib/formatters";
import { cn } from "@/lib/utils";
import {
  LedgerMetricStrip,
  LedgerStateBlock,
  LedgerStatusTabs,
} from "@/components/common/LedgerPrimitives";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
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
import type {
  InventoryStockItem,
  OpnameDivisionTemplate,
  ParsedOpnameUploadResponse,
} from "@/types";
import { RackManagementView } from "./RackManagementView";

export interface MaterialInventoryTabProps {
  userRole?: string | null;
  categories?: string[];
  units?: string[];
  defaultMonth: number;
  defaultYear: number;
  defaultActorName?: string;
  onNavigateToRequests?: () => void;
  onOpenRackScan?: (qrToken: string) => void;
  onOpenQrScanner?: () => void;
}

type InventorySubTab = "rak" | "stok" | "opname" | "alerts" | "hpp";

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

function matchesInventoryQuery(
  query: string,
  parts: Array<string | number | null | undefined>
): boolean {
  const tokens = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length === 0) return true;
  const haystack = parts
    .filter((p) => p !== null && p !== undefined && p !== "")
    .map((p) => String(p).toLowerCase())
    .join(" ");
  return tokens.every((tok) => haystack.includes(tok));
}

function escapePrintHtml(raw: string): string {
  return String(raw || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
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
  onOpenRackScan,
  onOpenQrScanner,
}) => {
  const queryClient = useQueryClient();
  const isOwner = !userRole || userRole === "admin";
  const isManager = userRole === "manager";
  const canManageRacks = isOwner || isManager || userRole === "warehouse";
  const canOpname =
    isOwner || isManager || userRole === "admin_input" || userRole === "warehouse" || userRole === "staff";
  const canOpeningBalance = isOwner || isManager || userRole === "admin_input" || userRole === "warehouse";
  const canConfigStock = isOwner || isManager || userRole === "purchasing" || userRole === "warehouse";
  const canReorder =
    isOwner || isManager || userRole === "admin_input" || userRole === "purchasing" || userRole === "warehouse";

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const [subTab, setSubTab] = useState<InventorySubTab>(
    userRole === "staff" || userRole === "manager" ? "rak" : "stok"
  );
  const [search, setSearch] = useState(() => {
    try {
      return new URLSearchParams(window.location.search).get("q") || "";
    } catch {
      return "";
    }
  });
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState<"all" | "low_stock" | "deficit" | "expiring">("all");
  const [includeUnstocked, setIncludeUnstocked] = useState(false);

  const [ledgerItemId, setLedgerItemId] = useState<number | null>(null);
  const [ledgerSearch, setLedgerSearch] = useState("");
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

  const [activeTemplateId, setActiveTemplateId] = useState<string>("dapur_baker");
  const [opnameCountFilter, setOpnameCountFilter] = useState<"all" | "uncounted" | "counted" | "variance">("all");
  const [blindMode, setBlindMode] = useState<boolean>(true);
  const [opnameDate, setOpnameDate] = useState(getTodayIso());
  const [opnameTitle, setOpnameTitle] = useState("Opname Dapur & Baker");
  const [opnameActor, setOpnameActor] = useState(
    userRole === "staff" ? "Staf Dapur / Baker" : defaultActorName
  );
  const [opnameNotes, setOpnameNotes] = useState("");
  const [syncAccountingOpname, setSyncAccountingOpname] = useState(false);
  const [opnameCounts, setOpnameCounts] = useState<Record<number, string>>({});
  const [opnameLineNotes, setOpnameLineNotes] = useState<Record<number, string>>({});
  const [opnameAnomConfirmed, setOpnameAnomConfirmed] = useState<Record<number, boolean>>({});

  const [printSheetOpen, setPrintSheetOpen] = useState(false);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importPreview, setImportPreview] = useState<ParsedOpnameUploadResponse | null>(null);
  const [manageTemplatesOpen, setManageTemplatesOpen] = useState(false);
  const [draftTemplates, setDraftTemplates] = useState<OpnameDivisionTemplate[]>([]);
  const [isDownloadingTemplate, setIsDownloadingTemplate] = useState<string | null>(null);

  const [hppMonth, setHppMonth] = useState(defaultMonth);
  const [hppYear, setHppYear] = useState(defaultYear);
  const [confirmModeTarget, setConfirmModeTarget] = useState<"parallel" | "ledger" | null>(null);
  const [cutoverDateInput, setCutoverDateInput] = useState(getTodayIso());

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (searchInputRef.current) {
        e.preventDefault();
        searchInputRef.current.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const summaryQuery = useQuery({
    queryKey: ["inventory-summary"],
    queryFn: getInventorySummary,
  });

  const itemsQuery = useQuery({
    queryKey: ["inventory-items", includeUnstocked],
    queryFn: () =>
      getInventoryItems({
        only_stocked: !includeUnstocked,
      }),
  });

  const ledgerQuery = useQuery({
    queryKey: ["inventory-item-ledger", ledgerItemId],
    queryFn: () => getInventoryItemLedger(ledgerItemId!, 100),
    enabled: ledgerItemId !== null,
  });

  const opnameTemplatesQuery = useQuery({
    queryKey: ["inventory-opname-templates"],
    queryFn: getInventoryOpnameTemplates,
    enabled: canOpname && subTab === "opname",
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
    queryClient.invalidateQueries({ queryKey: ["inventory-opname-templates"] });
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
      setOpnameLineNotes({});
      setOpnameAnomConfirmed({});
      setOpnameNotes("");
      invalidateAllInventory();
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.detail || "Gagal menyimpan sesi opname bahan.");
    },
  });

  const parseUploadMutation = useMutation({
    mutationFn: parseInventoryOpnameUpload,
    onSuccess: (res) => {
      setImportPreview(res);
      if (res.matched_count > 0) {
        toast.success(`${res.matched_count} item berhasil dibaca dari file opname.`);
      } else {
        toast.warning("Tidak ada baris dengan Qty Fisik terisi yang cocok dengan master bahan.");
      }
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.detail || "Gagal membaca file opname.");
    },
  });

  const saveTemplatesMutation = useMutation({
    mutationFn: updateInventoryOpnameTemplates,
    onSuccess: () => {
      toast.success("Template opname divisi berhasil disimpan.");
      setManageTemplatesOpen(false);
      queryClient.invalidateQueries({ queryKey: ["inventory-opname-templates"] });
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.detail || "Gagal menyimpan template divisi.");
    },
  });

  const resetTemplatesMutation = useMutation({
    mutationFn: resetInventoryOpnameTemplates,
    onSuccess: (res) => {
      toast.success("Template divisi dikembalikan ke preset bawaan.");
      setDraftTemplates(res.templates);
      queryClient.invalidateQueries({ queryKey: ["inventory-opname-templates"] });
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.detail || "Gagal mereset template divisi.");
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
  const allItems = itemsQuery.data?.items ?? [];
  const alertsData = alertsQuery.data;
  const opnameTemplates = opnameTemplatesQuery.data?.templates ?? [];

  const activeTemplate = useMemo(() => {
    if (opnameTemplates.length === 0) return null;
    return opnameTemplates.find((t) => t.id === activeTemplateId) || opnameTemplates[0];
  }, [opnameTemplates, activeTemplateId]);

  const availableCategories = useMemo(() => {
    const set = new Set<string>(categories);
    for (const it of allItems) {
      if (it.category) set.add(it.category);
    }
    return Array.from(set).sort();
  }, [categories, allItems]);

  const items = useMemo(() => {
    return allItems.filter((it) => {
      if (categoryFilter !== "all" && it.category.toLowerCase() !== categoryFilter.toLowerCase()) {
        return false;
      }
      if (statusFilter === "low_stock" && !it.is_low_stock) return false;
      if (statusFilter === "deficit" && !it.is_deficit) return false;
      if (statusFilter === "expiring" && !it.is_expiring_soon) return false;
      return matchesInventoryQuery(search, [
        `#${it.master_item_id}`,
        it.master_item_id,
        it.item_name,
        it.aliases,
        it.category,
        it.default_supplier,
        it.base_unit,
        it.satuan_beli,
        it.packaging_summary,
        ...(it.active_lot_codes || []),
      ]);
    });
  }, [allItems, categoryFilter, statusFilter, search]);

  const allStockedOpnameEntries = useMemo(() => {
    return allItems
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
          lineNote: opnameLineNotes[it.master_item_id] ?? "",
        };
      });
  }, [allItems, opnameCounts, opnameLineNotes]);

  const divisionOpnameEntries = useMemo(() => {
    if (!activeTemplate || activeTemplate.is_all_stocked || activeTemplate.categories.length === 0) {
      return allStockedOpnameEntries;
    }
    const catSet = new Set(activeTemplate.categories.map((c) => c.trim().toLowerCase()));
    return allStockedOpnameEntries.filter((e) =>
      catSet.has((e.item.category || "").trim().toLowerCase())
    );
  }, [allStockedOpnameEntries, activeTemplate]);

  const visibleOpnameEntries = useMemo(() => {
    return divisionOpnameEntries.filter((entry) => {
      if (opnameCountFilter === "uncounted" && entry.hasVal) return false;
      if (opnameCountFilter === "counted" && !entry.hasVal) return false;
      if (opnameCountFilter === "variance" && (!entry.hasVal || Math.abs(entry.variance) < 0.001)) {
        return false;
      }
      return matchesInventoryQuery(search, [
        `#${entry.item.master_item_id}`,
        entry.item.item_name,
        entry.item.aliases,
        entry.item.category,
        entry.item.default_supplier,
        entry.item.base_unit,
        entry.item.satuan_beli,
      ]);
    });
  }, [divisionOpnameEntries, opnameCountFilter, search]);

  const countedOpnameLines = useMemo(
    () => allStockedOpnameEntries.filter((e) => e.hasVal),
    [allStockedOpnameEntries]
  );

  const divisionCountedCount = useMemo(
    () => divisionOpnameEntries.filter((e) => e.hasVal).length,
    [divisionOpnameEntries]
  );

  const filteredLowStockItems = useMemo(() => {
    const rows = alertsData?.low_stock_items ?? [];
    return rows.filter((it) =>
      matchesInventoryQuery(search, [
        it.item_name,
        it.category,
        it.default_supplier,
        it.base_unit,
        it.order_unit,
      ])
    );
  }, [alertsData, search]);

  const filteredExpiringLots = useMemo(() => {
    const rows = alertsData?.expiring_lots ?? [];
    return rows.filter((lt) =>
      matchesInventoryQuery(search, [lt.item_name, lt.lot_code, lt.base_unit])
    );
  }, [alertsData, search]);

  const filteredHppItems = useMemo(() => {
    const rows = hppQuery.data?.items ?? [];
    return rows.filter((r) => matchesInventoryQuery(search, [r.item_name, r.base_unit]));
  }, [hppQuery.data, search]);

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

  const handleSelectDivisionTemplate = (tpl: OpnameDivisionTemplate) => {
    setActiveTemplateId(tpl.id);
    setOpnameTitle(`Opname ${tpl.name}`);
    setOpnameActor(tpl.default_staff || defaultActorName);
  };

  const handleDownloadTemplate = async (
    tplId: string,
    fmt: "xlsx" | "csv"
  ) => {
    const key = `${tplId}:${fmt}`;
    setIsDownloadingTemplate(key);
    try {
      await downloadInventoryOpnameTemplate({
        template_id: tplId,
        format: fmt,
        blind_mode: blindMode,
        opname_date: opnameDate,
        staff_name: opnameActor.trim() || activeTemplate?.default_staff || defaultActorName,
      });
      toast.success(
        fmt === "csv"
          ? "Template CSV divisi berhasil diunduh."
          : "Template Excel opname divisi berhasil diunduh."
      );
    } catch {
      toast.error("Gagal mengunduh template opname divisi.");
    } finally {
      setIsDownloadingTemplate(null);
    }
  };

  const handleApplyImportedCounts = () => {
    if (!importPreview || importPreview.parsed_lines.length === 0) return;
    setOpnameCounts((prev) => {
      const next = { ...prev };
      for (const ln of importPreview.parsed_lines) {
        next[ln.master_item_id] = String(ln.physical_qty);
      }
      return next;
    });
    setOpnameLineNotes((prev) => {
      const next = { ...prev };
      for (const ln of importPreview.parsed_lines) {
        if (ln.notes) next[ln.master_item_id] = ln.notes;
      }
      return next;
    });
    toast.success(
      `${importPreview.parsed_lines.length} angka fisik dimasukkan ke formulir. Periksa selisih lalu klik Simpan Opname.`
    );
    setImportModalOpen(false);
    setImportFile(null);
    setImportPreview(null);
  };

  const handlePrintOpnameSheet = () => {
    const divName = activeTemplate?.name || "Gudang Utama";
    const picName = opnameActor.trim() || activeTemplate?.default_staff || defaultActorName;
    const rowsHtml = divisionOpnameEntries
      .map((entry, idx) => {
        const it = entry.item;
        const sysCol = blindMode
          ? ""
          : `<td style="text-align:right;font-family:monospace;">${escapePrintHtml(fmtQty(it.qty_base))}</td>`;
        const filledQty = entry.hasVal ? escapePrintHtml(fmtQty(entry.phys)) : "";
        const filledNote = escapePrintHtml(entry.lineNote || "");
        return `<tr>
          <td style="text-align:center;">${idx + 1}</td>
          <td>${escapePrintHtml(it.category)}</td>
          <td><strong>${escapePrintHtml(it.item_name)}</strong>${it.aliases ? `<br/><small style="color:#555;">${escapePrintHtml(it.aliases)}</small>` : ""}</td>
          <td style="text-align:center;">${escapePrintHtml(it.base_unit)}</td>
          ${sysCol}
          <td style="text-align:right;font-family:monospace;">${filledQty}</td>
          <td>${filledNote}</td>
        </tr>`;
      })
      .join("");

    const sysHeader = blindMode ? "" : `<th style="width:90px;text-align:right;">Saldo Sistem</th>`;
    const html = `<!doctype html>
<html lang="id">
<head>
  <meta charset="utf-8" />
  <title>Lembar Hitung Opname - ${escapePrintHtml(divName)}</title>
  <style>
    @page { size: A4; margin: 14mm; }
    body { font-family: Arial, sans-serif; color: #181C24; font-size: 11px; line-height: 1.4; }
    h1 { font-size: 16px; margin: 0 0 4px 0; }
    .meta { margin-bottom: 10px; color: #444; font-size: 11px; }
    .note { background: #F7F4ED; border: 1px solid #D5CFC2; padding: 6px 10px; margin-bottom: 10px; font-size: 10.5px; }
    table { width: 100%; border-collapse: collapse; margin-bottom: 18px; }
    th, td { border: 1px solid #999; padding: 5px 6px; vertical-align: middle; }
    th { background: #0F6B4E; color: #fff; text-align: left; font-size: 10.5px; }
    .signs { display: flex; justify-content: space-between; margin-top: 24px; gap: 24px; }
    .sign-box { width: 45%; text-align: center; }
    .sign-line { margin-top: 48px; border-top: 1px solid #333; padding-top: 4px; font-weight: bold; }
  </style>
</head>
<body>
  <h1>LEMBAR HITUNG OPNAME FISIK BAHAN BAKU</h1>
  <div class="meta">
    <strong>Divisi:</strong> ${escapePrintHtml(divName)} &nbsp;|&nbsp;
    <strong>Tanggal:</strong> ${escapePrintHtml(opnameDate)} &nbsp;|&nbsp;
    <strong>Petugas:</strong> ${escapePrintHtml(picName)} &nbsp;|&nbsp;
    <strong>Total Item:</strong> ${divisionOpnameEntries.length}
  </div>
  <div class="note">
    Petunjuk: Tulis angka hasil hitung fisik di kolom Qty Fisik. Kosongkan baris yang tidak dihitung, atau isi angka 0 bila stok habis.
  </div>
  <table>
    <thead>
      <tr>
        <th style="width:32px;text-align:center;">No</th>
        <th style="width:110px;">Kategori</th>
        <th>Nama Bahan Baku</th>
        <th style="width:70px;text-align:center;">Satuan</th>
        ${sysHeader}
        <th style="width:95px;text-align:right;">Qty Fisik</th>
        <th style="width:140px;">Catatan</th>
      </tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>
  <div class="signs">
    <div class="sign-box">Dihitung Oleh (Staff Divisi)<div class="sign-line">${escapePrintHtml(picName)}</div></div>
    <div class="sign-box">Diperiksa Oleh (Gudang / Owner)<div class="sign-line">Nama &amp; Tanda Tangan</div></div>
  </div>
</body>
</html>`;

    const win = window.open("", "_blank", "width=900,height=720");
    if (!win) {
      toast.error("Pop-up cetak diblokir browser. Gunakan Unduh Excel (.xlsx) untuk mencetak.");
      return;
    }
    win.document.open();
    win.document.write(html);
    win.document.close();
    win.focus();
    setTimeout(() => win.print(), 250);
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
      category_filter: activeTemplate?.categories.join(", ") || undefined,
      performed_by: opnameActor.trim() || defaultActorName,
      notes: opnameNotes.trim() || undefined,
      sync_to_accounting_opname: isOwner ? syncAccountingOpname : false,
      lines: countedOpnameLines.map((l) => ({
        master_item_id: l.item.master_item_id,
        physical_qty: l.phys,
        unit: l.item.base_unit,
        is_anomaly_confirmed: Boolean(opnameAnomConfirmed[l.item.master_item_id]),
        notes: l.lineNote.trim() || undefined,
      })),
    });
  };

  const statusTabs = [
    { value: "rak" as InventorySubTab, label: "Rak & QR" },
    { value: "stok" as InventorySubTab, label: "Saldo & Kartu Stok", count: items.length },
    ...(canOpname ? [{ value: "opname" as InventorySubTab, label: "Opname Divisi & Staff" }] : []),
    {
      value: "alerts" as InventorySubTab,
      label: "Reorder & Kedaluwarsa",
      count:
        (alertsData?.low_stock_items.length || 0) + (alertsData?.expiring_lots.length || 0),
    },
    ...(isOwner || userRole === "accountant"
      ? [{ value: "hpp" as InventorySubTab, label: "HPP & Paralel Akuntansi" }]
      : []),
  ];

  const totalAlertsCount =
    (alertsData?.low_stock_items.length || 0) + (alertsData?.expiring_lots.length || 0);

  const searchPlaceholder =
    subTab === "rak"
      ? "Cari kode rak, nama rak, zona, atau item di dalam rak..."
      : subTab === "stok"
      ? "Cari bahan baku, alias, kategori, supplier, satuan, atau kode lot (tekan /)"
      : subTab === "opname"
      ? "Cari bahan di template divisi ini untuk isi qty fisik..."
      : subTab === "alerts"
      ? "Cari item menipis atau kode lot kedaluwarsa..."
      : "Cari bahan pada tabel perbandingan HPP...";

  const searchCounterLabel =
    subTab === "rak"
      ? "Manajemen Rak & Kartu Stok QR"
      : subTab === "stok"
      ? `Menampilkan ${items.length} dari ${allItems.length} bahan`
      : subTab === "opname"
      ? `Menampilkan ${visibleOpnameEntries.length} dari ${divisionOpnameEntries.length} bahan divisi · ${divisionCountedCount} diisi`
      : subTab === "alerts"
      ? `${filteredLowStockItems.length} reorder · ${filteredExpiringLots.length} lot exp`
      : `${filteredHppItems.length} bahan`;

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

      <div className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] p-3">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ledger-muted)]" />
            <Input
              ref={searchInputRef}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && search) {
                  e.preventDefault();
                  setSearch("");
                }
              }}
              placeholder={searchPlaceholder}
              aria-label="Cari bahan baku lintas modul stok"
              className="pl-9 pr-16 min-h-[44px] sm:min-h-[38px] bg-[var(--ledger-canvas)] border-[var(--ledger-hairline)]"
            />
            <div className="absolute right-2.5 top-1/2 -translate-y-1/2 flex items-center gap-1.5">
              {search ? (
                <button
                  type="button"
                  onClick={() => setSearch("")}
                  aria-label="Hapus kata kunci pencarian"
                  className="inline-flex h-6 w-6 items-center justify-center rounded-md text-[var(--ledger-muted)] hover:bg-[var(--ledger-recessed)] hover:text-[var(--ledger-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-accent)]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              ) : (
                <kbd className="hidden sm:inline-flex h-5 items-center rounded border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] px-1.5 font-mono-ledger text-[10px] font-semibold text-[var(--ledger-muted)]">
                  /
                </kbd>
              )}
            </div>
          </div>
          <div className="flex items-center justify-between sm:justify-end gap-2 shrink-0 text-[11px] font-mono-ledger tabular-nums text-[var(--ledger-muted)] px-1">
            <span>{searchCounterLabel}</span>
          </div>
        </div>
      </div>

      {subTab === "rak" && (
        <RackManagementView
          canManageRacks={canManageRacks}
          searchQuery={search}
          onOpenRackScan={(token) => onOpenRackScan?.(token)}
          onOpenQrScanner={onOpenQrScanner}
        />
      )}

      {subTab === "stok" && (
        <section className="space-y-3" aria-label="Daftar saldo bahan baku">
          <div className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] p-3">
            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-12 md:items-center">
              <div className="md:col-span-5">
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

              <div className="md:col-span-4">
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

              <label
                htmlFor="inv-include-unstocked"
                className="flex items-center gap-2 text-[11px] leading-snug text-[var(--ledger-muted)] md:col-span-3 cursor-pointer min-h-[44px] sm:min-h-[38px] px-1"
              >
                <Checkbox
                  id="inv-include-unstocked"
                  checked={includeUnstocked}
                  onCheckedChange={(checked) => setIncludeUnstocked(checked === true)}
                />
                <span>Tampilkan item non-stok</span>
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
                            {item.default_supplier ? ` · ${item.default_supplier}` : ""}
                            {item.aliases ? ` · Alias: ${item.aliases}` : ""}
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
                            {canOpeningBalance && item.is_stocked && (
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
                          {fmtQty(item.qty_base)} {formatUnitShort(item.base_unit)}
                        </div>
                        {canViewFin && (
                          <div
                            className="font-mono-ledger tabular-nums text-[11px] text-[var(--ledger-muted)]"
                            title={formatRupiah(item.value_total)}
                          >
                            {formatRupiahCompact(item.value_total)}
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
                          Di bawah min ({fmtQty(item.min_stock || 0)} {formatUnitShort(item.base_unit)})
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
                      {canOpeningBalance && item.is_stocked && (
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
        <section className="space-y-4" aria-label="Opname fisik bahan baku per divisi dan staff">
          <div className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] p-4 space-y-3.5">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div className="space-y-0.5">
                <div className="flex items-center gap-2">
                  <Users className="h-4 w-4 text-[var(--brand-accent-ink)]" />
                  <h2 className="text-sm font-bold text-[var(--ledger-ink)]">
                    Template Opname per Divisi &amp; Staff
                  </h2>
                </div>
                <p className="text-xs text-[var(--ledger-muted)]">
                  Pilih area divisi untuk memfilter bahan opname, unduh lembar hitung Excel/CSV, atau cetak formulir lapangan.
                </p>
              </div>
              {canConfigStock && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setDraftTemplates(
                      opnameTemplates.map((t) => ({
                        ...t,
                        categories: [...t.categories],
                      }))
                    );
                    setManageTemplatesOpen(true);
                  }}
                  className="min-h-[44px] sm:min-h-[36px] gap-1.5 border-[var(--ledger-hairline)] bg-[var(--ledger-canvas)] text-[var(--ledger-ink)]"
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  <span>Atur Template Divisi</span>
                </Button>
              )}
            </div>

            {opnameTemplatesQuery.isLoading ? (
              <InventoryLoadingBlock
                title="Memuat template opname divisi..."
                description="Menghitung cakupan item bahan baku untuk masing-masing divisi."
              />
            ) : opnameTemplatesQuery.isError ? (
              <LedgerStateBlock
                variant="error"
                title="Gagal memuat template divisi"
                description="Periksa koneksi server lalu muat ulang."
                actions={
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => opnameTemplatesQuery.refetch()}
                    className="min-h-[44px]"
                  >
                    Coba Lagi
                  </Button>
                }
              />
            ) : opnameTemplates.length === 0 ? (
              <LedgerStateBlock
                variant="empty"
                title="Belum ada template divisi"
                description="Tambahkan template divisi terlebih dahulu."
              />
            ) : (
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                {opnameTemplates.map((tpl) => {
                  const isActive = activeTemplate?.id === tpl.id;
                  return (
                    <button
                      key={tpl.id}
                      type="button"
                      aria-pressed={isActive}
                      onClick={() => handleSelectDivisionTemplate(tpl)}
                      className={cn(
                        "text-left rounded-xl border p-3 transition-colors space-y-2 min-h-[44px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-accent)]",
                        isActive
                          ? "border-[var(--brand-accent)] bg-[var(--brand-soft)]"
                          : "border-[color:var(--ledger-hairline)] bg-[var(--ledger-canvas)] hover:bg-[var(--ledger-recessed)]/60"
                      )}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div
                            className={cn(
                              "text-xs font-bold truncate",
                              isActive ? "text-[var(--brand-soft-ink)]" : "text-[var(--ledger-ink)]"
                            )}
                          >
                            {tpl.name}
                          </div>
                          <div className="text-[11px] text-[var(--ledger-muted)] truncate">
                            PIC: {tpl.default_staff} · {tpl.schedule_hint}
                          </div>
                        </div>
                        <Badge
                          variant={isActive ? "default" : "outline"}
                          className={cn(
                            "shrink-0 text-[10px] font-mono-ledger tabular-nums",
                            isActive
                              ? "bg-[var(--brand-accent)] text-white border-0"
                              : "border-[var(--ledger-hairline)] text-[var(--ledger-muted)]"
                          )}
                        >
                          {tpl.item_count} item
                        </Badge>
                      </div>
                      <p className="text-[11px] text-[var(--ledger-muted)] line-clamp-2">
                        {tpl.description || (tpl.is_all_stocked ? "Seluruh item stok aktif" : tpl.categories.join(", "))}
                      </p>
                      <div className="flex flex-wrap gap-1">
                        {tpl.is_all_stocked ? (
                          <span className="rounded px-1.5 py-0.5 text-[10px] font-medium bg-[var(--ledger-surface)] border border-[color:var(--ledger-hairline)] text-[var(--ledger-muted)]">
                            Semua Kategori Stok
                          </span>
                        ) : (
                          tpl.categories.map((cat) => (
                            <span
                              key={cat}
                              className="rounded px-1.5 py-0.5 text-[10px] font-medium bg-[var(--ledger-surface)] border border-[color:var(--ledger-hairline)] text-[var(--ledger-ink)]"
                            >
                              {cat}
                            </span>
                          ))
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}

            <div className="pt-2 border-t border-[color:var(--ledger-hairline)] flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
              <label className="inline-flex items-center gap-2 text-xs text-[var(--ledger-ink)] cursor-pointer min-h-[44px] sm:min-h-[36px]">
                <input
                  type="checkbox"
                  checked={blindMode}
                  onChange={(e) => setBlindMode(e.target.checked)}
                  className="h-4 w-4 rounded border-[var(--ledger-hairline)] accent-[var(--brand-accent)]"
                />
                <span>
                  Blind Opname (sembunyikan saldo sistem pada file unduhan &amp; cetak lapangan)
                </span>
              </label>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!activeTemplate || isDownloadingTemplate !== null}
                  onClick={() =>
                    activeTemplate && handleDownloadTemplate(activeTemplate.id, "xlsx")
                  }
                  className="min-h-[44px] sm:min-h-[36px] gap-1.5 border-[var(--ledger-hairline)] bg-[var(--ledger-surface)]"
                >
                  <FileSpreadsheet className="h-3.5 w-3.5 text-[var(--brand-accent-ink)]" />
                  <span>
                    {isDownloadingTemplate === `${activeTemplate?.id}:xlsx`
                      ? "Mengunduh..."
                      : "Unduh Excel Divisi (.xlsx)"}
                  </span>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={isDownloadingTemplate !== null}
                  onClick={() => handleDownloadTemplate("all_divisions", "xlsx")}
                  className="min-h-[44px] sm:min-h-[36px] gap-1.5 border-[var(--ledger-hairline)] bg-[var(--ledger-surface)]"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>
                    {isDownloadingTemplate === "all_divisions:xlsx"
                      ? "Menyiapkan..."
                      : "Semua Divisi (.xlsx)"}
                  </span>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!activeTemplate || isDownloadingTemplate !== null}
                  onClick={() =>
                    activeTemplate && handleDownloadTemplate(activeTemplate.id, "csv")
                  }
                  className="min-h-[44px] sm:min-h-[36px] gap-1.5 border-[var(--ledger-hairline)] bg-[var(--ledger-surface)]"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>CSV (.csv)</span>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={divisionOpnameEntries.length === 0}
                  onClick={() => setPrintSheetOpen(true)}
                  className="min-h-[44px] sm:min-h-[36px] gap-1.5 border-[var(--ledger-hairline)] bg-[var(--ledger-surface)]"
                >
                  <Printer className="h-3.5 w-3.5" />
                  <span>Cetak Lembar</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => {
                    setImportFile(null);
                    setImportPreview(null);
                    setImportModalOpen(true);
                  }}
                  className="min-h-[44px] sm:min-h-[36px] gap-1.5 bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white"
                >
                  <Upload className="h-3.5 w-3.5" />
                  <span>Impor Hasil Opname (.xlsx/.csv)</span>
                </Button>
              </div>
            </div>
          </div>

          <form
            onSubmit={handleOpnameSubmit}
            className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] p-4 space-y-4"
          >
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between border-b border-[color:var(--ledger-hairline)] pb-3">
              <div>
                <h2 className="text-sm font-bold text-[var(--ledger-ink)]">
                  Form Hitung Fisik: {activeTemplate?.name || "Semua Bahan"}
                </h2>
                <p className="text-xs text-[var(--ledger-muted)]">
                  Menampilkan {divisionOpnameEntries.length} bahan pada divisi ini ({divisionCountedCount} sudah diisi). Total siap simpan lintas divisi: {countedOpnameLines.length} item.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {countedOpnameLines.length > 0 && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setOpnameCounts({});
                      setOpnameLineNotes({});
                      setOpnameAnomConfirmed({});
                      toast.info("Angka hitung fisik sementara dikosongkan.");
                    }}
                    className="min-h-[44px] text-xs border-[var(--ledger-hairline)]"
                  >
                    Reset Angka
                  </Button>
                )}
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
                  Petugas Hitung / Divisi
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

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Filter status pengisian opname">
                {(
                  [
                    { id: "all", label: `Semua (${divisionOpnameEntries.length})` },
                    {
                      id: "uncounted",
                      label: `Belum Diisi (${divisionOpnameEntries.length - divisionCountedCount})`,
                    },
                    { id: "counted", label: `Sudah Diisi (${divisionCountedCount})` },
                    {
                      id: "variance",
                      label: `Berselisih (${divisionOpnameEntries.filter((e) => e.hasVal && Math.abs(e.variance) >= 0.001).length})`,
                    },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setOpnameCountFilter(f.id)}
                    className={cn(
                      "min-h-[36px] px-2.5 rounded-lg text-xs font-semibold border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-accent)]",
                      opnameCountFilter === f.id
                        ? "bg-[var(--brand-accent)] text-white border-[var(--brand-accent)]"
                        : "bg-[var(--ledger-canvas)] text-[var(--ledger-muted)] border-[var(--ledger-hairline)] hover:text-[var(--ledger-ink)]"
                    )}
                  >
                    {f.label}
                  </button>
                ))}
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
            </div>

            {itemsQuery.isLoading ? (
              <InventoryLoadingBlock
                title="Memuat daftar bahan opname..."
                description="Menyiapkan daftar bahan baku sesuai template divisi terpilih."
              />
            ) : visibleOpnameEntries.length === 0 ? (
              <LedgerStateBlock
                variant="empty"
                title="Tidak ada bahan pada filter opname saat ini"
                description="Atur ulang kata kunci pencarian atau pilih filter pengisian 'Semua'."
                actions={
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setSearch("");
                      setOpnameCountFilter("all");
                    }}
                    className="min-h-[44px]"
                  >
                    Tampilkan Semua Item Divisi
                  </Button>
                }
              />
            ) : (
              <div className="space-y-2">
                {visibleOpnameEntries.map(({ item, raw, hasVal, variance, isAnomaly, lineNote }) => (
                  <div
                    key={item.master_item_id}
                    className="rounded-lg border border-[color:var(--ledger-hairline)] bg-[var(--ledger-canvas)] p-3 flex flex-col gap-2.5 md:flex-row md:items-center md:justify-between"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-semibold text-xs sm:text-sm text-[var(--ledger-ink)]">
                          {item.item_name}
                        </span>
                        <Badge variant="outline" className="text-[10px] border-[var(--ledger-hairline)]">
                          {item.category}
                        </Badge>
                      </div>
                      <div className="text-xs text-[var(--ledger-muted)] font-mono-ledger tabular-nums">
                        {blindMode && !isOwner
                          ? `Satuan hitung: ${item.base_unit}`
                          : `Teoritis sistem: ${fmtQty(item.qty_base)} ${item.base_unit}`}
                        {item.aliases ? ` · Alias: ${item.aliases}` : ""}
                      </div>
                      {isAnomaly && (
                        <label className="mt-1 inline-flex items-center gap-2 text-xs font-medium text-[var(--signal-unpaid)] cursor-pointer">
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
                      {hasVal && (
                        <Input
                          value={lineNote}
                          onChange={(e) =>
                            setOpnameLineNotes((prev) => ({
                              ...prev,
                              [item.master_item_id]: e.target.value,
                            }))
                          }
                          placeholder="Catatan baris ini (opsional, misal kemasan rusak / sisa buka)"
                          aria-label={`Catatan opname ${item.item_name}`}
                          className="h-8 text-xs bg-[var(--ledger-surface)] border-[var(--ledger-hairline)] max-w-md"
                        />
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
                    Item Di Bawah Batas Minimum ({filteredLowStockItems.length})
                  </h3>
                </div>
                {filteredLowStockItems.length === 0 ? (
                  <p className="text-xs text-[var(--ledger-muted)]">
                    {search.trim()
                      ? "Tidak ada item di bawah batas minimum yang cocok dengan kata kunci pencarian."
                      : "Semua item masih memenuhi batas stok minimum."}
                  </p>
                ) : (
                  <div className="divide-y divide-[color:var(--ledger-hairline)]">
                    {filteredLowStockItems.map((it) => (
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
                  Lot Mendekati / Lewat Kedaluwarsa ({filteredExpiringLots.length})
                </h3>
                {filteredExpiringLots.length === 0 ? (
                  <p className="text-xs text-[var(--ledger-muted)]">
                    {search.trim()
                      ? "Tidak ada lot kedaluwarsa yang cocok dengan kata kunci pencarian."
                      : "Tidak ada lot dengan tanggal kedaluwarsa dalam 7 hari ke depan."}
                  </p>
                ) : (
                  <div className="divide-y divide-[color:var(--ledger-hairline)]">
                    {filteredExpiringLots.map((lt) => (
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

                {filteredHppItems.length === 0 ? (
                  <LedgerStateBlock
                    variant="empty"
                    title={
                      search.trim()
                        ? "Tidak ada bahan HPP yang cocok dengan pencarian"
                        : "Belum ada pemakaian produksi pada periode ini"
                    }
                    description={
                      search.trim()
                        ? "Kosongkan pencarian untuk menampilkan seluruh rincian bahan periode ini."
                        : "Catat produksi dengan menu beresep untuk membandingkan biaya teoritis terhadap aktual."
                    }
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
                        {filteredHppItems.map((r) => (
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
      <Dialog
        open={ledgerItemId !== null}
        onOpenChange={(o) => {
          if (!o) {
            setLedgerItemId(null);
            setLedgerSearch("");
          }
        }}
      >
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

              {(ledgerQuery.data.movements.length > 5 || ledgerQuery.data.lots.length > 5) && (
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ledger-muted)]" />
                  <Input
                    value={ledgerSearch}
                    onChange={(e) => setLedgerSearch(e.target.value)}
                    placeholder="Filter mutasi atau kode lot di kartu stok ini..."
                    aria-label="Filter riwayat kartu stok"
                    className="pl-8 h-9 text-xs bg-[var(--ledger-canvas)] border-[var(--ledger-hairline)]"
                  />
                </div>
              )}

              {(() => {
                const filteredLots = ledgerQuery.data!.lots.filter((lt) =>
                  matchesInventoryQuery(ledgerSearch, [
                    lt.lot_code,
                    lt.received_date,
                    lt.expired_date,
                    lt.source_ref_type,
                  ])
                );
                const filteredMvs = ledgerQuery.data!.movements.filter((mv) =>
                  matchesInventoryQuery(ledgerSearch, [
                    mv.movement_type,
                    MOVEMENT_LABEL_MAP[mv.movement_type],
                    mv.movement_date,
                    mv.notes,
                    mv.actor,
                    mv.ref_type,
                  ])
                );
                return (
                  <>
                    {filteredLots.length > 0 && (
                      <div className="space-y-1.5">
                        <div className="font-semibold text-[var(--ledger-ink)]">Antrean Lot Aktif (FEFO)</div>
                        <div className="divide-y divide-[color:var(--ledger-hairline)] rounded-lg border border-[color:var(--ledger-hairline)]">
                          {filteredLots.map((lt) => (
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
                      {filteredMvs.length === 0 ? (
                        <p className="text-[var(--ledger-muted)]">
                          {ledgerSearch.trim()
                            ? "Tidak ada mutasi yang cocok dengan kata kunci."
                            : "Belum ada catatan mutasi untuk bahan ini."}
                        </p>
                      ) : (
                        <div className="divide-y divide-[color:var(--ledger-hairline)] rounded-lg border border-[color:var(--ledger-hairline)]">
                          {filteredMvs.map((mv) => (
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
                  </>
                );
              })()}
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

      {/* Dialog Preview Cetak Lembar Hitung Opname Divisi */}
      <Dialog open={printSheetOpen} onOpenChange={setPrintSheetOpen}>
        <DialogContent className="max-w-4xl max-h-[85vh] overflow-y-auto bg-[var(--ledger-surface)] border-[var(--ledger-hairline)]">
          <DialogHeader>
            <DialogTitle className="text-[var(--ledger-ink)]">
              Preview Cetak Lembar Hitung: {activeTemplate?.name || "Gudang"}
            </DialogTitle>
            <DialogDescription>
              Tanggal {formatDateId(opnameDate)} · Petugas {opnameActor || defaultActorName} ·{" "}
              {blindMode ? "Mode Blind (saldo sistem disembunyikan)" : "Saldo sistem ditampilkan"}
            </DialogDescription>
          </DialogHeader>

          <div className="overflow-x-auto rounded-lg border border-[color:var(--ledger-hairline)]">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[color:var(--ledger-hairline)] bg-[var(--ledger-recessed)] text-[var(--ledger-muted)]">
                  <th className="px-2.5 py-2 font-semibold w-10 text-center">No</th>
                  <th className="px-2.5 py-2 font-semibold">Kategori</th>
                  <th className="px-2.5 py-2 font-semibold">Nama Bahan Baku</th>
                  <th className="px-2.5 py-2 font-semibold text-center">Satuan</th>
                  {!blindMode && <th className="px-2.5 py-2 font-semibold text-right">Saldo Sistem</th>}
                  <th className="px-2.5 py-2 font-semibold text-right">Qty Fisik</th>
                  <th className="px-2.5 py-2 font-semibold">Catatan</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[color:var(--ledger-hairline)]">
                {divisionOpnameEntries.map(({ item, hasVal, phys, lineNote }, idx) => (
                  <tr key={item.master_item_id}>
                    <td className="px-2.5 py-1.5 text-center font-mono-ledger tabular-nums text-[var(--ledger-muted)]">
                      {idx + 1}
                    </td>
                    <td className="px-2.5 py-1.5 text-[var(--ledger-muted)]">{item.category}</td>
                    <td className="px-2.5 py-1.5 font-medium text-[var(--ledger-ink)]">{item.item_name}</td>
                    <td className="px-2.5 py-1.5 text-center">{item.base_unit}</td>
                    {!blindMode && (
                      <td className="px-2.5 py-1.5 text-right font-mono-ledger tabular-nums">
                        {fmtQty(item.qty_base)}
                      </td>
                    )}
                    <td className="px-2.5 py-1.5 text-right font-mono-ledger tabular-nums">
                      {hasVal ? fmtQty(phys) : "________"}
                    </td>
                    <td className="px-2.5 py-1.5 text-[var(--ledger-muted)]">{lineNote || ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <DialogFooter className="gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setPrintSheetOpen(false)}
              className="min-h-[44px]"
            >
              Tutup
            </Button>
            <Button
              type="button"
              onClick={handlePrintOpnameSheet}
              className="min-h-[44px] gap-1.5 bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white"
            >
              <Printer className="h-4 w-4" />
              <span>Cetak Lembar Sekarang</span>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Dialog Impor Hasil Opname Excel / CSV */}
      <Dialog open={importModalOpen} onOpenChange={setImportModalOpen}>
        <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto bg-[var(--ledger-surface)] border-[var(--ledger-hairline)]">
          <DialogHeader>
            <DialogTitle className="text-[var(--ledger-ink)]">
              Impor File Hasil Opname Divisi (.xlsx / .csv)
            </DialogTitle>
            <DialogDescription>
              Unggah file template opname yang sudah diisi pada kolom Qty Fisik. Nilai yang terbaca akan masuk ke formulir review sebelum disimpan ke ledger.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 text-xs">
            <div className="space-y-1.5">
              <Label htmlFor="opname-upload-file" className="text-xs font-semibold">
                Pilih File Excel (.xlsx) atau CSV (.csv)
              </Label>
              <input
                id="opname-upload-file"
                type="file"
                accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
                onChange={(e) => {
                  const chosen = e.target.files?.[0] || null;
                  setImportFile(chosen);
                  setImportPreview(null);
                }}
                className="block w-full text-xs text-[var(--ledger-ink)] file:mr-3 file:py-2 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-[var(--brand-soft)] file:text-[var(--brand-soft-ink)] border border-[color:var(--ledger-hairline)] rounded-xl p-1.5 bg-[var(--ledger-canvas)]"
              />
            </div>

            {importPreview && (
              <div className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-canvas)] p-3 space-y-2">
                <div className="font-semibold text-[var(--ledger-ink)]">
                  Hasil Pembacaan File
                </div>
                <div className="grid grid-cols-2 gap-2 font-mono-ledger tabular-nums">
                  <div>Cocok &amp; Siap Terapkan: <strong>{importPreview.matched_count} item</strong></div>
                  <div>Baris Kosong Dilewati: <strong>{importPreview.skipped_blank_count}</strong></div>
                </div>
                {importPreview.unmatched_rows.length > 0 && (
                  <div className="text-[var(--signal-dp)]">
                    {importPreview.unmatched_rows.length} baris tidak ditemukan di Master Item (misal:{" "}
                    {importPreview.unmatched_rows.slice(0, 3).map((r) => r.item_name).join(", ")}).
                  </div>
                )}
                {importPreview.errors.length > 0 && (
                  <div className="text-[var(--signal-unpaid)] space-y-0.5">
                    {importPreview.errors.slice(0, 4).map((err, i) => (
                      <div key={i}>{err}</div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          <DialogFooter className="gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setImportModalOpen(false)}
              className="min-h-[44px]"
            >
              Batal
            </Button>
            {!importPreview ? (
              <Button
                type="button"
                disabled={!importFile || parseUploadMutation.isPending}
                onClick={() => importFile && parseUploadMutation.mutate(importFile)}
                className="min-h-[44px] bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white"
              >
                {parseUploadMutation.isPending ? "Membaca File..." : "Periksa Isi File"}
              </Button>
            ) : (
              <Button
                type="button"
                disabled={importPreview.matched_count === 0}
                onClick={handleApplyImportedCounts}
                className="min-h-[44px] bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white"
              >
                Terapkan {importPreview.matched_count} Item ke Form
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Dialog Kelola Template Divisi Opname */}
      <Dialog open={manageTemplatesOpen} onOpenChange={setManageTemplatesOpen}>
        <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto bg-[var(--ledger-surface)] border-[var(--ledger-hairline)]">
          <DialogHeader>
            <DialogTitle className="text-[var(--ledger-ink)]">
              Kelola Template Opname per Divisi &amp; Staff
            </DialogTitle>
            <DialogDescription>
              Atur nama divisi, petugas penanggung jawab, jadwal opname, dan kategori bahan yang masuk di setiap template. Kosongkan kategori bila template mencakup semua bahan berstatus stok.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3">
            {draftTemplates.map((tpl, idx) => (
              <div
                key={`${tpl.id}_${idx}`}
                className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-canvas)] p-3 space-y-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-[var(--ledger-ink)]">
                    Template #{idx + 1} ({tpl.id})
                  </span>
                  {draftTemplates.length > 1 && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() =>
                        setDraftTemplates((prev) => prev.filter((_, i) => i !== idx))
                      }
                      className="h-8 px-2 text-xs text-[var(--signal-unpaid)]"
                    >
                      <Trash2 className="h-3.5 w-3.5 mr-1" />
                      Hapus
                    </Button>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <div className="space-y-1">
                    <Label className="text-[11px]">Nama Divisi</Label>
                    <Input
                      value={tpl.name}
                      onChange={(e) =>
                        setDraftTemplates((prev) =>
                          prev.map((row, i) => (i === idx ? { ...row, name: e.target.value } : row))
                        )
                      }
                      className="h-9 text-xs bg-[var(--ledger-surface)]"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-[11px]">PIC / Staff Default</Label>
                    <Input
                      value={tpl.default_staff}
                      onChange={(e) =>
                        setDraftTemplates((prev) =>
                          prev.map((row, i) =>
                            i === idx ? { ...row, default_staff: e.target.value } : row
                          )
                        )
                      }
                      className="h-9 text-xs bg-[var(--ledger-surface)]"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-[11px]">Jadwal Rutin</Label>
                    <Input
                      value={tpl.schedule_hint}
                      onChange={(e) =>
                        setDraftTemplates((prev) =>
                          prev.map((row, i) =>
                            i === idx ? { ...row, schedule_hint: e.target.value } : row
                          )
                        )
                      }
                      className="h-9 text-xs bg-[var(--ledger-surface)]"
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <Label className="text-[11px]">Keterangan Area / Rak</Label>
                  <Input
                    value={tpl.description}
                    onChange={(e) =>
                      setDraftTemplates((prev) =>
                        prev.map((row, i) =>
                          i === idx ? { ...row, description: e.target.value } : row
                        )
                      )
                    }
                    className="h-9 text-xs bg-[var(--ledger-surface)]"
                  />
                </div>

                <div className="space-y-1">
                  <Label className="text-[11px]">
                    Kategori Bahan (centang sesuai tanggung jawab divisi)
                  </Label>
                  <div className="flex flex-wrap gap-2 pt-1">
                    {availableCategories.map((cat) => {
                      const checked = tpl.categories.some(
                        (c) => c.toLowerCase() === cat.toLowerCase()
                      );
                      return (
                        <label
                          key={cat}
                          className={cn(
                            "inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-[11px] cursor-pointer",
                            checked
                              ? "border-[var(--brand-accent)] bg-[var(--brand-soft)] text-[var(--brand-soft-ink)] font-semibold"
                              : "border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-[var(--ledger-muted)]"
                          )}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) =>
                              setDraftTemplates((prev) =>
                                prev.map((row, i) => {
                                  if (i !== idx) return row;
                                  const nextCats = e.target.checked
                                    ? [...row.categories, cat]
                                    : row.categories.filter(
                                        (c) => c.toLowerCase() !== cat.toLowerCase()
                                      );
                                  return { ...row, categories: nextCats };
                                })
                              )
                            }
                            className="h-3.5 w-3.5 accent-[var(--brand-accent)]"
                          />
                          <span>{cat}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              </div>
            ))}

            <Button
              type="button"
              variant="outline"
              onClick={() =>
                setDraftTemplates((prev) => [
                  ...prev,
                  {
                    id: `divisi_${prev.length + 1}`,
                    name: `Divisi Baru ${prev.length + 1}`,
                    default_staff: "Staf Divisi",
                    schedule_hint: "Mingguan",
                    categories: [],
                    description: "",
                    item_count: 0,
                    is_all_stocked: true,
                  },
                ])
              }
              className="w-full min-h-[44px] border-dashed border-[var(--ledger-hairline)] gap-1.5"
            >
              <Plus className="h-4 w-4" />
              <span>Tambah Template Divisi Baru</span>
            </Button>
          </div>

          <DialogFooter className="flex flex-col-reverse sm:flex-row sm:justify-between gap-2 pt-2 border-t border-[color:var(--ledger-hairline)]">
            <Button
              type="button"
              variant="outline"
              disabled={resetTemplatesMutation.isPending}
              onClick={() => resetTemplatesMutation.mutate()}
              className="min-h-[44px] gap-1.5 text-xs"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Reset Default Bawaan</span>
            </Button>
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setManageTemplatesOpen(false)}
                className="min-h-[44px]"
              >
                Batal
              </Button>
              <Button
                type="button"
                disabled={saveTemplatesMutation.isPending || draftTemplates.length === 0}
                onClick={() =>
                  saveTemplatesMutation.mutate(
                    draftTemplates.map((t) => ({
                      id: t.id,
                      name: t.name,
                      default_staff: t.default_staff,
                      schedule_hint: t.schedule_hint,
                      categories: t.categories,
                      description: t.description,
                    }))
                  )
                }
                className="min-h-[44px] bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white"
              >
                {saveTemplatesMutation.isPending ? "Menyimpan..." : "Simpan Template Divisi"}
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};
