import React, { useState, useMemo } from "react";
import { cn } from "@/lib/utils";
import { Expense, ExpenseInvoiceGroup, MonthlyReport, ExpenseUser, UnpaidExpenseItem } from "@/types";
import { formatRupiah, formatDateId, getCategoryColor } from "@/lib/formatters";
import { parseTelegramLink } from "@/lib/telegram";
import {
  getExpensePaymentBreakdown,
  isCodExpense,
  isReimbursementExpense,
  hasInstallmentHistory,
} from "@/lib/paymentStatus";
import {
  ExpenseViewMode,
  InvoiceFeeFooter,
  InvoiceViewModeToggle,
  getInvoiceItemSummaryText,
} from "@/components/common/InvoiceGroupShared";
import { TelegramIcon } from "@/components/ui/TelegramIcon";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { HighlightText, SearchMinCharHint } from "@/components/common/HighlightText";
import {
  Wallet,
  Receipt,
  AlertCircle,
  CheckCircle2,
  Clock,
  Target,
  TrendingUp,
  TrendingDown,
  Search,
  Filter,
  Plus,
  RotateCcw,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  Eye,
  Repeat,
  Edit2,
  Trash2,
  ExternalLink,
  User as UserIcon,
  Tag,
  Briefcase,
  History,
  LineChart,
  Store,
  Calendar,
  ArrowRight,
  Inbox,
  LayoutDashboard,
  ArrowLeftRight,
  Truck,
  Sparkles,
  ShieldAlert,
  BookOpen,
  Package,
} from "lucide-react";

// Sub-components untuk tab Analisis & Grafik (lazy-loaded agar mobile ringkasan tetap ringan)
const AiAnalysisCard = React.lazy(() => import("@/components/dashboard/AiAnalysisCard").then(m => ({ default: m.AiAnalysisCard })));
const CategoryDonutChart = React.lazy(() => import("@/components/dashboard/CategoryDonutChart").then(m => ({ default: m.CategoryDonutChart })));
const PaymentMethodChart = React.lazy(() => import("@/components/dashboard/PaymentMethodChart").then(m => ({ default: m.PaymentMethodChart })));
const DailyTrendChart = React.lazy(() => import("@/components/dashboard/DailyTrendChart").then(m => ({ default: m.DailyTrendChart })));
const UnpaidOrdersCard = React.lazy(() => import("@/components/dashboard/UnpaidOrdersCard").then(m => ({ default: m.UnpaidOrdersCard })));
const LeaderboardCards = React.lazy(() => import("@/components/dashboard/LeaderboardCards").then(m => ({ default: m.LeaderboardCards })));

export interface OwnerMobileViewProps {
  activeTab?: string;
  onNavigateTab?: (tab: any) => void;
  reportData?: MonthlyReport;
  expenses: Expense[];
  invoiceGroups?: ExpenseInvoiceGroup[];
  viewMode?: ExpenseViewMode;
  onViewModeChange?: (mode: ExpenseViewMode) => void;
  totalItemsCount?: number;
  isExpensesLoading: boolean;
  page: number;
  totalPages: number;
  totalCount: number;
  onPageChange: (newPage: number) => void;
  onToggleStatus: (expense: Expense) => void;
  onToggleInvoiceStatus?: (group: ExpenseInvoiceGroup) => void;
  onMarkPaidById?: (id: number) => void;
  onEditExpense: (expense: Expense) => void;
  onRepeatExpense?: (expense: Expense) => void;
  onInspectItemPrice?: (itemName: string, itemId?: number | null) => void;
  onDeleteExpense: (expenseId: number) => void;
  onViewExpense?: (expense: Expense) => void;
  onOpenPaymentModal?: (expense: Expense, mode?: "full" | "percent" | "amount") => void;
  onOpenInvoicePaymentModal?: (group: ExpenseInvoiceGroup, mode?: "full" | "percent" | "amount") => void;
  canDelete?: boolean;

  // Filter states & handlers
  month: number;
  year: number;
  category: string;
  search: string;
  status: string;
  payMethod?: string;
  payMethods?: string[];
  isReimbursement: boolean | null;
  users?: ExpenseUser[];
  selectedUserId?: number | null;
  categories: string[];

  onCategoryChange: (cat: string) => void;
  onSearchChange: (search: string) => void;
  onStatusChange: (status: string) => void;
  onPayMethodChange?: (payMethod: string) => void;
  onReimbursementChange: (val: boolean | null) => void;
  onUserChange?: (userId: number | null) => void;
  onResetFilters: () => void;
  onOpenAddExpense: () => void;
  onOpenAuditDuplicates?: () => void;
  onOpenDataHygiene?: () => void;
  onOpenBudgetSettings?: () => void;
  onOpenTukarCashOngkir?: (subType?: "all" | "tukar_cash" | "ongkir") => void;
  highlightedExpenseId?: number | null;
}

export function OwnerMobileView({
  activeTab = "overview",
  onNavigateTab,
  reportData,
  expenses,
  invoiceGroups = [],
  viewMode = "items",
  onViewModeChange,
  totalItemsCount,
  isExpensesLoading,
  page,
  totalPages,
  totalCount,
  onPageChange,
  onToggleStatus,
  onToggleInvoiceStatus,
  onMarkPaidById,
  onEditExpense,
  onRepeatExpense,
  onInspectItemPrice,
  onDeleteExpense,
  onViewExpense,
  onOpenPaymentModal,
  onOpenInvoicePaymentModal,
  canDelete = true,
  highlightedExpenseId,
  month,
  year,
  category,
  search,
  status,
  payMethod = "",
  payMethods = [],
  isReimbursement,
  users = [],
  selectedUserId,
  categories,
  onCategoryChange,
  onSearchChange,
  onStatusChange,
  onPayMethodChange,
  onReimbursementChange,
  onUserChange,
  onResetFilters,
  onOpenAddExpense,
  onOpenAuditDuplicates,
  onOpenDataHygiene,
  onOpenBudgetSettings,
  onOpenTukarCashOngkir,
}: OwnerMobileViewProps) {
  // Mobile Sub-Tab: "ringkasan" | "transaksi" | "analisis"
  const [mobileTab, setMobileTab] = useState<"ringkasan" | "transaksi" | "analisis">(() =>
    activeTab === "transactions" ? "transaksi" : "ringkasan"
  );
  const [showAdvancedFilters, setShowAdvancedFilters] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [expandedGroupKeys, setExpandedGroupKeys] = useState<Record<string, boolean>>({});
  const isGroupedMode = viewMode === "grouped";

  const toggleGroupExpand = (key: string) => {
    setExpandedGroupKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  React.useEffect(() => {
    if (!highlightedExpenseId || !isGroupedMode) return;
    const matchGrp = invoiceGroups.find((g) =>
      g.items.some((it) => it.id === highlightedExpenseId)
    );
    if (matchGrp) {
      setExpandedGroupKeys((prev) => ({ ...prev, [matchGrp.group_key]: true }));
    }
  }, [highlightedExpenseId, isGroupedMode, invoiceGroups]);

  // Sinkronkan tab mobile jika route/activeTab berubah dari luar
  React.useEffect(() => {
    if (activeTab === "transactions") {
      setMobileTab("transaksi");
    } else if (activeTab === "overview" && mobileTab === "transaksi") {
      setMobileTab("ringkasan");
    }
  }, [activeTab]);

  // Scroll & highlight transaksi terpilih jika ada redirect dari riwayat harga
  React.useEffect(() => {
    if (!highlightedExpenseId) return;
    const timer = setTimeout(() => {
      const el = document.getElementById(`mobile-expense-row-${highlightedExpenseId}`);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        el.classList.add("ring-2", "ring-[var(--brand-accent)]", "bg-[var(--brand-soft)]");
        const clearTimer = setTimeout(() => {
          el.classList.remove("ring-2", "ring-[var(--brand-accent)]", "bg-[var(--brand-soft)]");
        }, 4000);
        return () => clearTimeout(clearTimer);
      }
    }, 150);
    return () => clearTimeout(timer);
  }, [highlightedExpenseId, expenses]);

  const totalUnpaidNominal = useMemo(() => {
    return reportData?.list_hutang?.reduce((sum, item) => sum + item.nominal, 0) || 0;
  }, [reportData]);

  const unpaidCount = reportData?.list_hutang?.length || 0;
  const reimburseCount = reportData?.reimburse_pending_count || 0;
  const reimburseTotal = reportData?.reimburse_pending_total || 0;

  // Anggaran
  const monthlyBudgetLimit = reportData?.monthly_budget_limit || 0;
  const totalPengeluaran = reportData?.total_pengeluaran || 0;
  const budgetUsedPct =
    reportData?.budget_used_pct ??
    (monthlyBudgetLimit > 0 ? Math.round((totalPengeluaran / monthlyBudgetLimit) * 100) : 0);
  const sisaBudget = monthlyBudgetLimit > 0 ? monthlyBudgetLimit - totalPengeluaran : 0;

  // MoM Change Helpers
  const renderMomBadge = (pct?: number | null) => {
    if (pct === undefined || pct === null) return null;
    const isUp = pct > 0;
    const isZero = pct === 0;
    const IconTrend = isUp ? TrendingUp : TrendingDown;
    const colorClasses = isZero
      ? "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400"
      : isUp
      ? "bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-400 border border-amber-200/80 dark:border-amber-800/80"
      : "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400 border border-emerald-200/80 dark:border-emerald-800/80";

    return (
      <span className={`inline-flex items-center gap-0.5 text-[10px] font-semibold px-1.5 py-0.5 rounded-md ${colorClasses}`}>
        {!isZero && <IconTrend className="w-2.5 h-2.5" />}
        {isUp ? `+${pct}%` : `${pct}%`} vs lalu
      </span>
    );
  };

  // Top 4 Kategori dengan nominal dan persentase
  const topCategories = useMemo(() => {
    const perCat = reportData?.per_kategori || {};
    const entries = Object.entries(perCat).filter(([, val]) => val > 0);
    entries.sort((a, b) => b[1] - a[1]);
    const totalAll = totalPengeluaran || 1;
    return entries.slice(0, 4).map(([name, amount]) => ({
      name,
      amount,
      pct: Math.min(100, Math.round((amount / totalAll) * 100)),
    }));
  }, [reportData, totalPengeluaran]);

  const categoryCoaMap = useMemo(() => {
    const map: Record<string, { code: string; name: string; group: string }> = {};
    reportData?.accounting_breakdown?.forEach((item) => {
      map[item.category] = {
        code: item.account_code,
        name: item.account_name,
        group: item.account_group,
      };
    });
    return map;
  }, [reportData]);

  // Handler Hapus dengan konfirmasi
  const handleDelete = (id: number) => {
    if (confirm("Hapus catatan pengeluaran ini?")) {
      setDeletingId(id);
      onDeleteExpense(id);
    }
  };

  // Quick switch ke transaksi dengan filter khusus
  const handleJumpToUnpaid = () => {
    onNavigateTab?.("unpaid");
  };

  const handleJumpToReimburse = () => {
    onNavigateTab?.("talangan");
  };

  return (
    <div className="space-y-3 pb-safe-fab" style={{ paddingBottom: "calc(7rem + env(safe-area-inset-bottom))" }}>
      {/* 1. Mobile Segmented Tab Switcher */}
      <nav
        aria-label="Navigasi Tampilan Mobile Owner"
        className="sticky top-16 z-10 -mx-4 px-4 py-2 bg-[var(--ledger-canvas)]/95 backdrop-blur-md border-b border-[color:var(--ledger-hairline)]"
      >
        <div className="grid grid-cols-3 gap-1 p-1 bg-[var(--ledger-recessed)] border border-[color:var(--ledger-hairline)] rounded-xl">
          <button
            type="button"
            onClick={() => {
              onNavigateTab?.("overview");
              setMobileTab("ringkasan");
            }}
            className={`min-h-[44px] px-2 py-2 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-colors ${
              mobileTab === "ringkasan"
                ? "bg-[var(--ledger-surface)] text-[var(--brand-accent-ink)] shadow-2xs"
                : "text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
            }`}
          >
            <LayoutDashboard className="w-4 h-4 shrink-0" />
            <span>Ringkasan</span>
          </button>

          <button
            type="button"
            onClick={() => {
              onNavigateTab?.("transactions");
              setMobileTab("transaksi");
            }}
            className={`min-h-[44px] px-2 py-2 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-colors relative ${
              mobileTab === "transaksi"
                ? "bg-[var(--ledger-surface)] text-[var(--brand-accent-ink)] shadow-2xs"
                : "text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
            }`}
          >
            <Receipt className="w-4 h-4 shrink-0" />
            <span>Transaksi</span>
            {unpaidCount > 0 && (
              <span className="w-2 h-2 rounded-full bg-[var(--signal-unpaid)] shrink-0" title="Ada tagihan belum lunas" />
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              onNavigateTab?.("overview");
              setMobileTab("analisis");
            }}
            className={`min-h-[44px] px-2 py-2 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 transition-colors ${
              mobileTab === "analisis"
                ? "bg-[var(--ledger-surface)] text-[var(--brand-accent-ink)] shadow-2xs"
                : "text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
            }`}
          >
            <LineChart className="w-4 h-4 shrink-0" />
            <span>Analisis</span>
          </button>
        </div>
      </nav>

      {/* Tab: Ringkasan Eksekutif */}
      {mobileTab === "ringkasan" && (
        <div className="space-y-4">
          {/* Action Alert: Hutang Supplier Belum Lunas */}
          {unpaidCount > 0 && (
            <div className="p-4 rounded-2xl bg-[var(--signal-unpaid-soft)] border border-[var(--signal-unpaid-border)] space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-2.5">
                  <div className="p-2 rounded-xl bg-[var(--ledger-surface)] border border-[var(--signal-unpaid-border)] text-[var(--signal-unpaid)] shrink-0 mt-0.5">
                    <AlertCircle className="w-4 h-4" />
                  </div>
                  <div>
                    <h2 className="text-xs font-bold text-[var(--ledger-ink)]">
                      {unpaidCount} Tagihan Belum Lunas
                    </h2>
                    <p className="text-base font-extrabold text-[var(--signal-unpaid)] tabular-nums">
                      {formatRupiah(totalUnpaidNominal)}
                    </p>
                    <p className="text-[11px] text-[var(--ledger-muted)] mt-0.5">
                      Perlu pelunasan ke supplier operasional.
                    </p>
                  </div>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={handleJumpToUnpaid}
                  className="min-h-[44px] px-3 rounded-xl border-[var(--signal-unpaid-border)] text-[var(--signal-unpaid)] bg-[var(--ledger-surface)] hover:bg-[var(--ledger-recessed)] text-xs font-bold shrink-0"
                >
                  Lihat Semua
                </Button>
              </div>

              {reportData?.list_hutang && reportData.list_hutang.length > 0 && (
                <div className="space-y-2 pt-2 border-t border-[var(--signal-unpaid-border)]">
                  {reportData.list_hutang.slice(0, 2).map((item) => (
                    <div
                      key={item.id ?? item.barang}
                      className="p-2.5 rounded-xl bg-[var(--ledger-surface)] border border-[color:var(--ledger-hairline)] flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-bold text-[var(--ledger-ink)] truncate">
                          {item.barang}
                        </p>
                        <p className="text-[10px] text-[var(--ledger-muted)] truncate tabular-nums">
                          {item.supplier || "Supplier"} · {formatRupiah(item.nominal)}
                        </p>
                      </div>
                      {item.id && onMarkPaidById && (
                        <Button
                          size="sm"
                          onClick={() => onMarkPaidById(item.id!)}
                          className="min-h-[44px] px-3 bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white rounded-xl text-xs font-semibold shrink-0 gap-1"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>Lunas</span>
                        </Button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Action Alert: Talangan / Reimburse Karyawan Pending */}
          {reimburseCount > 0 && (
            <div className="p-4 rounded-2xl bg-[var(--signal-talangan-soft)] border border-[var(--signal-talangan-border)] flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="p-2.5 rounded-xl bg-[var(--ledger-surface)] border border-[var(--signal-talangan-border)] shrink-0">
                  <Briefcase className="w-5 h-5 text-[var(--signal-talangan)]" />
                </div>
                <div>
                  <h2 className="text-xs font-bold text-[var(--ledger-ink)]">
                    {reimburseCount} Pengajuan Talangan
                  </h2>
                  <p className="text-sm font-extrabold text-[var(--signal-talangan)] tabular-nums">
                    {formatRupiah(reimburseTotal)}
                  </p>
                </div>
              </div>
              <Button
                size="sm"
                variant="outline"
                onClick={handleJumpToReimburse}
                className="min-h-[44px] px-3.5 rounded-xl border-[var(--signal-talangan-border)] text-[var(--signal-talangan)] bg-[var(--ledger-surface)] hover:bg-[var(--ledger-recessed)] text-xs font-bold shrink-0"
              >
                Tinjau
              </Button>
            </div>
          )}

          {/* 2 Kartu Angka Utama: Pengeluaran & Lunas */}
          <div className="rounded-2xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] overflow-hidden grid grid-cols-2 divide-x divide-[color:var(--ledger-hairline)]">
            <div className="p-3.5 space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-[var(--ledger-muted)]">Total Belanja</span>
                <Receipt className="w-3.5 h-3.5 text-[var(--ledger-muted)]" />
              </div>
              <div className="text-base sm:text-lg font-bold text-[var(--ledger-ink)] tabular-nums">
                {formatRupiah(totalPengeluaran)}
              </div>
              <div className="flex items-center justify-between gap-1 flex-wrap pt-0.5">
                <span className="text-[10px] text-[var(--ledger-muted)] font-medium">
                  {reportData?.expense_count || 0} transaksi
                </span>
                {renderMomBadge(reportData?.mom_total_change_pct)}
              </div>
            </div>

            <div className="p-3.5 space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-[var(--ledger-muted)]">Kas Terbayar</span>
                <Wallet className="w-3.5 h-3.5 text-[var(--brand-accent-ink)]" />
              </div>
              <div className="text-base sm:text-lg font-bold text-[var(--brand-accent-ink)] tabular-nums">
                {formatRupiah(reportData?.total_lunas || 0)}
              </div>
              <div className="flex items-center justify-between gap-1 flex-wrap pt-0.5">
                <span className="text-[10px] text-[var(--ledger-muted)] font-medium">Lunas</span>
                {renderMomBadge(reportData?.mom_lunas_change_pct)}
              </div>
            </div>
          </div>

          {/* 2 Kartu Khusus: Tukar Cash & Ongkir Kurir */}
          <div className="rounded-2xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] overflow-hidden grid grid-cols-2 divide-x divide-[color:var(--ledger-hairline)]">
            <button
              type="button"
              onClick={() => onOpenTukarCashOngkir?.("tukar_cash")}
              className="p-3.5 text-left space-y-1 ledger-hover-recessed transition-colors"
            >
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold text-[var(--signal-transfer)]">Tukar Cash</span>
                <ArrowLeftRight className="w-3.5 h-3.5 text-[var(--signal-transfer)]" />
              </div>
              <div className="text-sm sm:text-base font-bold text-[var(--ledger-ink)] tabular-nums">
                {formatRupiah(reportData?.total_tukar_cash || 0)}
              </div>
              <div className="text-[10px] text-[var(--ledger-muted)] font-medium">
                {reportData?.tukar_cash_count || 0} transaksi &rarr;
              </div>
            </button>

            <button
              type="button"
              onClick={() => onOpenTukarCashOngkir?.("ongkir")}
              className="p-3.5 text-left space-y-1 ledger-hover-recessed transition-colors"
            >
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold text-[var(--brand-accent-ink)]">Ongkir &amp; Kurir</span>
                <Truck className="w-3.5 h-3.5 text-[var(--brand-accent-ink)]" />
              </div>
              <div className="text-sm sm:text-base font-bold text-[var(--ledger-ink)] tabular-nums">
                {formatRupiah(reportData?.total_ongkir || 0)}
              </div>
              <div className="text-[10px] text-[var(--ledger-muted)] font-medium">
                {reportData?.ongkir_count || 0} trip &rarr;
              </div>
            </button>
          </div>

          {/* Klasifikasi Akuntansi SAK EMKM */}
          {reportData?.per_account_group && (() => {
            const curHpp = reportData.per_account_group["HPP"] || 0;
            const curOpex = reportData.per_account_group["OPEX"] || 0;
            const curAsset = reportData.per_account_group["ASSET"] || 0;
            const curReal = curHpp + curOpex;

            const prevHpp = reportData.prev_per_account_group?.["HPP"] || 0;
            const prevOpex = reportData.prev_per_account_group?.["OPEX"] || 0;
            const prevAsset = reportData.prev_per_account_group?.["ASSET"] || 0;
            const prevReal =
              reportData.accounting_inflation?.prev_laba_rugi_total ?? (prevHpp + prevOpex);

            const momHpp =
              reportData.accounting_inflation?.hpp_inflation_pct ??
              reportData.mom_account_group_change_pct?.["HPP"] ??
              (prevHpp > 0 ? Math.round(((curHpp - prevHpp) / prevHpp) * 1000) / 10 : null);

            const momOpex =
              reportData.accounting_inflation?.opex_inflation_pct ??
              reportData.mom_account_group_change_pct?.["OPEX"] ??
              (prevOpex > 0 ? Math.round(((curOpex - prevOpex) / prevOpex) * 1000) / 10 : null);

            const momAsset =
              reportData.accounting_inflation?.asset_change_pct ??
              reportData.mom_account_group_change_pct?.["ASSET"] ??
              (prevAsset > 0 ? Math.round(((curAsset - prevAsset) / prevAsset) * 1000) / 10 : null);

            const momReal =
              reportData.accounting_inflation?.laba_rugi_inflation_pct ??
              reportData.mom_account_group_change_pct?.["LABA_RUGI"] ??
              (prevReal > 0 ? Math.round(((curReal - prevReal) / prevReal) * 1000) / 10 : null);

            const renderMiniInflation = (pct?: number | null) => {
              if (pct === undefined || pct === null) return null;
              const isUp = pct > 0;
              const isZero = pct === 0;
              const Icon = isUp ? TrendingUp : TrendingDown;
              const colorClass = isZero
                ? "text-slate-400 bg-white/10"
                : isUp
                ? "text-rose-300 bg-rose-500/20"
                : "text-emerald-300 bg-emerald-500/20";
              return (
                <span className={`inline-flex items-center gap-0.5 text-[9px] font-semibold px-1 py-0.2 rounded ${colorClass}`}>
                  {!isZero && <Icon className="w-2 h-2" />}
                  {isUp ? `+${pct}%` : `${pct}%`}
                </span>
              );
            };

            return (
              <div className="p-3.5 rounded-2xl bg-[var(--ledger-anchor)] text-[var(--ledger-anchor-ink)] border border-[color:var(--ledger-hairline)] space-y-2.5">
                <div className="flex items-center justify-between gap-1 flex-wrap">
                  <span className="text-xs font-bold flex items-center gap-1.5 text-[#F2B45A]">
                    <BookOpen className="w-3.5 h-3.5" />
                    <span>Akuntansi (SAK EMKM)</span>
                  </span>
                  <div className="flex items-center gap-1.5 text-[10px]">
                    <span className="text-[#B6C2BC]">Beban Riil:</span>
                    <span className="font-bold text-[#F2B45A] font-mono tabular-nums">{formatRupiah(curReal)}</span>
                    {renderMiniInflation(momReal)}
                  </div>
                </div>
                <div className="grid grid-cols-3 divide-x divide-white/10 text-center">
                  <div className="px-1.5 py-1 space-y-1">
                    <span className="text-[10px] text-[#F2B45A] block font-semibold">HPP (Pokok)</span>
                    <span className="text-xs font-bold text-white tabular-nums block">
                      {formatRupiah(curHpp)}
                    </span>
                    <div className="flex items-center justify-center">
                      {renderMiniInflation(momHpp)}
                    </div>
                  </div>
                  <div className="px-1.5 py-1 space-y-1">
                    <span className="text-[10px] text-[#78AEE6] block font-semibold">OPEX (Beban)</span>
                    <span className="text-xs font-bold text-white tabular-nums block">
                      {formatRupiah(curOpex)}
                    </span>
                    <div className="flex items-center justify-center">
                      {renderMiniInflation(momOpex)}
                    </div>
                  </div>
                  <div className="px-1.5 py-1 space-y-1">
                    <span className="text-[10px] text-[#B69DF8] block font-semibold">Aset (Neraca)</span>
                    <span className="text-xs font-bold text-white tabular-nums block">
                      {formatRupiah(curAsset)}
                    </span>
                    <div className="flex items-center justify-center">
                      {renderMiniInflation(momAsset)}
                    </div>
                  </div>
                </div>
                {reportData.accounting_inflation?.price_inflation_pct !== undefined &&
                  reportData.accounting_inflation?.price_inflation_pct !== null && (
                    <div className="text-[10px] text-[#D7E0DC] bg-white/5 px-2.5 py-1.5 rounded-lg flex items-center justify-between">
                      <span>Inflasi harga barang:</span>
                      <span className="font-semibold text-[#F2B45A] tabular-nums">
                        {reportData.accounting_inflation.price_inflation_pct > 0
                          ? `+${reportData.accounting_inflation.price_inflation_pct}%`
                          : `${reportData.accounting_inflation.price_inflation_pct}%`}
                      </span>
                    </div>
                  )}
              </div>
            );
          })()}

          {/* Progress Anggaran Bulanan (Jika Aktif) */}
          {monthlyBudgetLimit > 0 ? (
            <div className="p-4 rounded-2xl bg-[var(--ledger-surface)] border border-[color:var(--ledger-hairline)] space-y-2.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5">
                  <Target className="w-3.5 h-3.5 text-[var(--brand-accent-ink)]" />
                  <span className="text-xs font-bold text-[var(--ledger-ink)]">
                    Batas Anggaran ({reportData?.month_name || "Bulan Ini"})
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  {onOpenBudgetSettings && (
                    <button
                      type="button"
                      onClick={onOpenBudgetSettings}
                      className="text-[10px] text-[var(--brand-accent-ink)] font-semibold hover:underline"
                    >
                      Atur
                    </button>
                  )}
                  <span
                    className={`text-[11px] font-bold px-2 py-0.5 rounded-md tabular-nums ${
                      budgetUsedPct >= 95
                        ? "bg-[var(--signal-unpaid-soft)] text-[var(--signal-unpaid)]"
                        : budgetUsedPct >= 75
                        ? "bg-[var(--signal-dp-soft)] text-[var(--signal-dp)]"
                        : "bg-[var(--signal-cleared-soft)] text-[var(--signal-cleared)]"
                    }`}
                  >
                    {budgetUsedPct}%
                  </span>
                </div>
              </div>

              <div className="w-full bg-[var(--ledger-recessed)] h-2.5 rounded-full overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${
                    budgetUsedPct >= 95
                      ? "bg-[var(--signal-unpaid)]"
                      : budgetUsedPct >= 75
                      ? "bg-[var(--signal-dp)]"
                      : "bg-[var(--brand-accent)]"
                  }`}
                  style={{ width: `${Math.min(budgetUsedPct, 100)}%` }}
                />
              </div>

              <div className="flex items-center justify-between text-[11px] text-[var(--ledger-muted)] tabular-nums">
                <span>Terpakai {formatRupiah(totalPengeluaran)}</span>
                <span>Limit {formatRupiah(monthlyBudgetLimit)}</span>
              </div>
              <div className="text-[11px] text-[var(--ledger-muted)] pt-0.5 tabular-nums">
                {sisaBudget >= 0 ? (
                  <span>
                    Sisa anggaran aman: <strong className="text-[var(--signal-cleared)]">{formatRupiah(sisaBudget)}</strong>
                  </span>
                ) : (
                  <span>
                    Melebihi budget sebesar: <strong className="text-[var(--signal-unpaid)]">{formatRupiah(Math.abs(sisaBudget))}</strong>
                  </span>
                )}
              </div>
            </div>
          ) : (
            onOpenBudgetSettings && (
              <div className="p-3.5 rounded-2xl bg-[var(--ledger-surface)] border border-[color:var(--ledger-hairline)] flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Target className="w-4 h-4 text-[var(--brand-accent-ink)]" />
                  <span className="text-xs text-[var(--ledger-muted)]">
                    Belum ada anggaran ({reportData?.month_name || "Bulan Ini"})
                  </span>
                </div>
                <button
                  type="button"
                  onClick={onOpenBudgetSettings}
                  className="text-xs font-semibold text-[var(--brand-accent-ink)] hover:underline"
                >
                  Setup Anggaran
                </button>
              </div>
            )
          )}

          {/* Ringkasan 4 Kategori Terbesar */}
          {topCategories.length > 0 && (
            <div className="p-4 rounded-2xl bg-[var(--ledger-surface)] border border-[color:var(--ledger-hairline)] space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold text-[var(--ledger-ink)]">
                  Pos Pengeluaran Terbesar
                </h3>
                <span className="text-[10px] text-[var(--ledger-muted)] font-medium">Bulan Ini</span>
              </div>

              <div className="space-y-2.5">
                {topCategories.map((cat) => (
                  <div key={cat.name} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-[var(--ledger-ink)]">{cat.name}</span>
                      <span className="font-bold text-[var(--ledger-ink)] tabular-nums">
                        {formatRupiah(cat.amount)}{" "}
                        <span className="text-[10px] text-[var(--ledger-muted)] font-normal">({cat.pct}%)</span>
                      </span>
                    </div>
                    <div className="w-full bg-[var(--ledger-recessed)] h-2 rounded-full overflow-hidden">
                      <div
                        className="bg-[var(--brand-accent)] h-full rounded-full transition-all"
                        style={{ width: `${cat.pct}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Quick Jump Buttons */}
          <div className="space-y-2 pt-1">
            <Button
              onClick={() => {
                onNavigateTab?.("transactions");
                setMobileTab("transaksi");
              }}
              className="w-full min-h-[44px] rounded-xl bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white font-bold text-xs justify-between px-4"
            >
              <span>Buka Daftar Transaksi ({reportData?.expense_count || 0} item)</span>
              <ArrowRight className="w-4 h-4" />
            </Button>

            <Button
              variant="outline"
              onClick={() => setMobileTab("analisis")}
              className="w-full min-h-[44px] rounded-xl border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-[var(--ledger-ink)] text-xs font-semibold justify-between px-4"
            >
              <span className="flex items-center gap-1.5">
                <LineChart className="w-3.5 h-3.5 text-[var(--brand-accent-ink)]" />
                <span>Lihat Analisis &amp; Rekomendasi Finansial</span>
              </span>
              <ChevronRight className="w-4 h-4 text-[var(--ledger-muted)]" />
            </Button>

            {onOpenDataHygiene && (
              <Button
                variant="outline"
                onClick={onOpenDataHygiene}
                className="w-full min-h-[44px] rounded-xl border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-[var(--ledger-ink)] text-xs font-semibold justify-between px-4"
              >
                <span className="flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-[var(--brand-accent-ink)]" />
                  <span>Rapikan Data Transaksi &amp; Satuan</span>
                </span>
                <ChevronRight className="w-4 h-4 text-[var(--ledger-muted)]" />
              </Button>
            )}
          </div>
        </div>
      )}

      {/* Tab: Daftar Transaksi Mobile */}
      {mobileTab === "transaksi" && (
        <div className="space-y-4">
          {/* Leaderboard & Top Stats Section */}
          <React.Suspense fallback={null}>
            <LeaderboardCards
              topFrequentItems={reportData?.top_frequent_items || []}
              topExpensiveItems={reportData?.top_expensive_items || []}
              topUnitPriceItems={reportData?.top_unit_price_items || []}
              topPriceSpikes={reportData?.top_price_spikes || []}
              topSuppliers={reportData?.top_suppliers || []}
              summaryMetrics={reportData?.summary_metrics}
              monthName={reportData?.month_name || "Bulan Ini"}
              year={year}
            />
          </React.Suspense>

          {/* Search Bar Mobile */}
          <div>
            <div className="relative">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
              <Input
                placeholder="Cari barang, toko, invoice..."
                value={search}
                onChange={(e) => onSearchChange(e.target.value)}
                className="pl-9 pr-8 min-h-[44px] rounded-xl bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-xs text-slate-900 dark:text-slate-100"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => onSearchChange("")}
                  className="absolute right-3 top-1/2 -translate-y-1/2 min-h-[44px] min-w-[32px] flex items-center justify-center text-xs font-bold text-slate-500 hover:text-slate-600"
                >
                  ✕
                </button>
              )}
            </div>
            <SearchMinCharHint query={search} />
          </div>

          {/* Mode Toggle + Quick Utility Actions */}
          {onViewModeChange && (
            <InvoiceViewModeToggle
              mode={viewMode}
              onChange={onViewModeChange}
              mobileFull
            />
          )}

          {(onOpenDataHygiene || onOpenAuditDuplicates) && (
            <div className="flex items-center gap-2">
              {onOpenDataHygiene && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={onOpenDataHygiene}
                  className="flex-1 min-h-[44px] rounded-xl text-xs gap-1.5 border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-[var(--ledger-ink)] font-semibold"
                >
                  <Sparkles className="w-3.5 h-3.5 text-[var(--brand-accent-ink)]" />
                  <span>Rapikan Data</span>
                </Button>
              )}
              {onOpenAuditDuplicates && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={onOpenAuditDuplicates}
                  className="flex-1 min-h-[44px] rounded-xl text-xs gap-1.5 border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-[var(--ledger-ink)] font-semibold"
                >
                  <ShieldAlert className="w-3.5 h-3.5 text-[var(--signal-dp)]" />
                  <span>Audit Duplikat</span>
                </Button>
              )}
            </div>
          )}

          {/* Quick Filter Status Chips */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 no-scrollbar">
            <button
              type="button"
              onClick={() => onStatusChange("")}
              className={`min-h-[44px] px-3.5 rounded-xl text-xs font-bold whitespace-nowrap transition-colors border ${
                status === "" && isReimbursement === null
                  ? "bg-[var(--brand-accent)] text-white border-[var(--brand-accent)]"
                  : "bg-[var(--ledger-surface)] text-[var(--ledger-muted)] border-[color:var(--ledger-hairline)]"
              }`}
            >
              Semua ({isGroupedMode && totalItemsCount !== undefined ? `${totalCount} inv / ${totalItemsCount} item` : totalCount})
            </button>

            <button
              type="button"
              onClick={() => {
                onStatusChange(status === "Belum Lunas" ? "" : "Belum Lunas");
                if (isReimbursement) onReimbursementChange(null);
              }}
              className={`min-h-[44px] px-3.5 rounded-xl text-xs font-bold whitespace-nowrap transition-colors border flex items-center gap-1.5 ${
                status === "Belum Lunas"
                  ? "bg-[#B4232C] text-white border-[#B4232C]"
                  : "bg-[var(--ledger-surface)] text-[var(--signal-unpaid)] border-[color:var(--ledger-hairline)]"
              }`}
            >
              <span>Belum Lunas</span>
              {unpaidCount > 0 && (
                <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-[var(--signal-unpaid-soft)] text-[var(--signal-unpaid)]">
                  {unpaidCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                onStatusChange(status === "Lunas" ? "" : "Lunas");
                if (isReimbursement) onReimbursementChange(null);
              }}
              className={`min-h-[44px] px-3.5 rounded-xl text-xs font-bold whitespace-nowrap transition-colors border ${
                status === "Lunas"
                  ? "bg-[var(--brand-accent)] text-white border-[var(--brand-accent)]"
                  : "bg-[var(--ledger-surface)] text-[var(--signal-cleared)] border-[color:var(--ledger-hairline)]"
              }`}
            >
              Lunas
            </button>

            <button
              type="button"
              onClick={() => onReimbursementChange(isReimbursement ? null : true)}
              className={`min-h-[44px] px-3.5 rounded-xl text-xs font-bold whitespace-nowrap transition-colors border flex items-center gap-1.5 ${
                isReimbursement
                  ? "bg-[#5C3D99] text-white border-[#5C3D99]"
                  : "bg-[var(--ledger-surface)] text-[var(--signal-talangan)] border-[color:var(--ledger-hairline)]"
              }`}
            >
              <Briefcase className="w-3.5 h-3.5 shrink-0" />
              <span>Talangan</span>
              {reimburseCount > 0 && (
                <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-[var(--signal-talangan-soft)] text-[var(--signal-talangan)]">
                  {reimburseCount}
                </span>
              )}
            </button>

            {/* Toggle Filter Lanjutan */}
            <button
              type="button"
              onClick={() => setShowAdvancedFilters(!showAdvancedFilters)}
              className="min-h-[44px] px-3 rounded-xl text-xs font-semibold bg-[var(--ledger-surface)] border border-[color:var(--ledger-hairline)] text-[var(--ledger-muted)] flex items-center gap-1 shrink-0"
            >
              <Filter className="w-3.5 h-3.5" />
              <span>Kategori</span>
            </button>
          </div>

          {/* Filter Lanjutan Dropdown Kategori & Penginput */}
          {showAdvancedFilters && (
            <div className="p-3 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-2.5">
              <div>
                <label className="text-[10px] font-bold text-slate-500 uppercase">Pilih Kategori</label>
                <select
                  value={category}
                  onChange={(e) => onCategoryChange(e.target.value)}
                  className="w-full min-h-[44px] mt-1 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 px-3 text-xs font-medium text-slate-800 dark:text-slate-200"
                >
                  <option value="">Semua Kategori</option>
                  {categories.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
              </div>

              {users.length > 0 && (
                <div>
                  <label className="text-[10px] font-bold text-slate-500 uppercase">Pilih Penginput</label>
                  <select
                    value={selectedUserId !== null && selectedUserId !== undefined ? String(selectedUserId) : ""}
                    onChange={(e) => onUserChange?.(e.target.value ? Number(e.target.value) : null)}
                    className="w-full min-h-[44px] mt-1 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 px-3 text-xs font-medium text-slate-800 dark:text-slate-200"
                  >
                    <option value="">Semua Penginput</option>
                    {users.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {onPayMethodChange && (
                <div>
                  <label className="text-[10px] font-bold text-slate-500 uppercase">Metode Pembayaran</label>
                  <select
                    value={payMethod || ""}
                    onChange={(e) => onPayMethodChange(e.target.value)}
                    className="w-full min-h-[44px] mt-1 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 px-3 text-xs font-medium text-slate-800 dark:text-slate-200"
                  >
                    <option value="">Semua Metode Pembayaran</option>
                    {(payMethods && payMethods.length > 0 ? payMethods : [
                      "Tunai", "Transfer", "QRIS", "Debit", "Kredit", "COD"
                    ]).map((pm) => (
                      <option key={pm} value={pm}>
                        {pm}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {(category || search || status || isReimbursement || selectedUserId || payMethod) && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={onResetFilters}
                  className="w-full min-h-[44px] text-xs text-rose-600 hover:text-rose-700 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                >
                  <RotateCcw className="w-3.5 h-3.5 mr-1.5" />
                  Reset Semua Filter
                </Button>
              )}
            </div>
          )}

          {/* Loading State */}
          {isExpensesLoading && (
            <div className="space-y-3 py-4">
              {[...Array(4)].map((_, i) => (
                <div
                  key={i}
                  className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 animate-pulse space-y-3"
                >
                  <div className="h-4 bg-slate-200 dark:bg-slate-800 rounded w-2/3" />
                  <div className="h-3 bg-slate-100 dark:bg-slate-850 rounded w-1/2" />
                  <div className="h-8 bg-slate-100 dark:bg-slate-850 rounded" />
                </div>
              ))}
            </div>
          )}

          {/* Empty State */}
          {!isExpensesLoading && (isGroupedMode ? invoiceGroups.length === 0 : expenses.length === 0) && (
            <div className="p-8 text-center rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2">
              <div className="w-12 h-12 rounded-2xl bg-slate-100 dark:bg-slate-800 text-slate-500 flex items-center justify-center mx-auto">
                <Inbox className="w-6 h-6" />
              </div>
              <h3 className="text-sm font-bold text-slate-800 dark:text-slate-200">
                Tidak ada transaksi ditemukan
              </h3>
              <p className="text-xs text-slate-500 max-w-xs mx-auto">
                Coba sesuaikan kata kunci pencarian atau ubah filter status pembayaran Anda.
              </p>
              {(category || search || status || isReimbursement) && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={onResetFilters}
                  className="mt-2 min-h-[44px] rounded-xl text-xs font-semibold"
                >
                  Reset Filter
                </Button>
              )}
            </div>
          )}

          {/* Daftar Kartu Transaksi (Group Invoice atau Per Item) */}
          {!isExpensesLoading && (isGroupedMode ? invoiceGroups.length > 0 : expenses.length > 0) && (
            <div className="space-y-3">
              {isGroupedMode
                ? invoiceGroups.map((g) => {
                    const catColor = getCategoryColor(g.primary_category);
                    const tgMeta = parseTelegramLink(g.msg_link);
                    const summary = getInvoiceItemSummaryText(g);
                    const single = g.items_count === 1 ? g.items[0] : null;
                    const isExpanded = Boolean(expandedGroupKeys[g.group_key]);
                    const hasCod = g.items.some((it) => isCodExpense(it));
                    const isHighlighted = Boolean(
                      highlightedExpenseId &&
                        g.items.some((it) => it.id === highlightedExpenseId)
                    );

                    return (
                      <div
                        key={g.group_key}
                        id={single ? `mobile-expense-row-${single.id}` : undefined}
                        className={cn(
                          "p-4 rounded-2xl border space-y-3 transition-colors",
                          isHighlighted
                            ? "bg-[var(--brand-soft)] ring-2 ring-[var(--brand-accent)] border-[var(--brand-soft-border)]"
                            : "bg-[var(--ledger-surface)] border-[color:var(--ledger-hairline)]"
                        )}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              {single ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    onInspectItemPrice?.(single.item_name, single.master_item_id)
                                  }
                                  className="font-bold text-sm text-[var(--ledger-ink)] text-left hover:text-[var(--brand-accent-ink)]"
                                >
                                  <HighlightText text={single.item_name} query={search} />
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => toggleGroupExpand(g.group_key)}
                                  className="font-bold text-sm text-[var(--ledger-ink)] text-left"
                                >
                                  <HighlightText text={summary.title} query={search} />
                                  {summary.extraCount > 0 && (
                                    <span className="text-[var(--brand-accent-ink)] ml-1">
                                      +{summary.extraCount} lainnya
                                    </span>
                                  )}
                                </button>
                              )}
                              {g.items_count > 1 && (
                                <span className="px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-[var(--brand-soft)] text-[var(--brand-soft-ink)] border border-[var(--brand-soft-border)]">
                                  {g.items_count} item
                                </span>
                              )}
                              {g.is_reimbursement && (
                                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-purple-50 text-purple-800 dark:bg-purple-950 dark:text-purple-200 border border-purple-200 dark:border-purple-800">
                                  <Briefcase className="w-2.5 h-2.5" />
                                  <span>Talangan</span>
                                </span>
                              )}
                            </div>

                            <div className="text-[11px] text-slate-600 dark:text-slate-400 mt-1 flex items-center gap-1.5 flex-wrap">
                              <span className="font-medium text-slate-800 dark:text-slate-200 flex items-center gap-1">
                                <Store className="w-3 h-3 text-slate-500" />
                                <span><HighlightText text={g.supplier || "Tanpa Toko"} query={search} /></span>
                              </span>
                              <span>•</span>
                              <span>{formatDateId(g.expense_date)}</span>
                              {g.invoice_number && g.invoice_number !== "-" && (
                                <span className="font-mono text-[10px] bg-slate-100 dark:bg-slate-800 px-1 py-0.5 rounded text-slate-700 dark:text-slate-300">
                                  #<HighlightText text={g.invoice_number} query={search} />
                                </span>
                              )}
                              {g.user_name && (
                                <span className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-md bg-indigo-50 dark:bg-indigo-950/50 text-indigo-800 dark:text-indigo-200 border border-indigo-200/60 dark:border-indigo-900/60">
                                  <UserIcon className="w-2.5 h-2.5" />
                                  <span><HighlightText text={g.user_name} query={search} /></span>
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="text-right shrink-0">
                            <div className="font-extrabold text-sm sm:text-base text-slate-900 dark:text-slate-100 tabular-nums">
                              {formatRupiah(g.total_amount)}
                            </div>
                            {!g.is_paid && g.paid_amount > 0 && (
                              <div className="text-[10px] text-rose-700 dark:text-rose-400 font-semibold tabular-nums">
                                Sisa {formatRupiah(g.remaining_amount)}
                              </div>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center justify-between text-xs pt-1 border-t border-slate-100 dark:border-slate-800/80 gap-2">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span
                              className={`inline-block px-2.5 py-0.5 rounded-full text-[10px] font-semibold border ${catColor.bg} ${catColor.border} dark:bg-slate-800 dark:border-slate-700`}
                            >
                              {g.primary_category}
                              {g.categories.length > 1 ? ` +${g.categories.length - 1}` : ""}
                            </span>
                            {categoryCoaMap[g.primary_category] && (
                              <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-mono font-medium bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-700">
                                {categoryCoaMap[g.primary_category].code}
                              </span>
                            )}
                          </div>
                          {g.pay_method && (
                            <span className="text-[10px] font-semibold text-slate-600 dark:text-slate-300">
                              {g.pay_method}
                            </span>
                          )}
                        </div>

                        <div className="flex items-center justify-between gap-2 pt-1 flex-wrap">
                          <button
                            type="button"
                            onClick={() => {
                              if (single) {
                                if ((g.is_dp || hasCod) && onOpenPaymentModal) {
                                  onOpenPaymentModal(single, "full");
                                } else {
                                  onToggleStatus(single);
                                }
                              } else if ((g.is_dp || hasCod) && onOpenInvoicePaymentModal) {
                                onOpenInvoicePaymentModal(g, "full");
                              } else if (onToggleInvoiceStatus) {
                                onToggleInvoiceStatus(g);
                              }
                            }}
                            className={cn(
                              "min-h-[44px] px-3.5 rounded-xl text-xs font-bold border flex items-center gap-1.5 transition-all active:scale-95",
                              g.is_paid
                                ? "bg-emerald-50 text-emerald-800 border-emerald-300 dark:bg-emerald-950/40 dark:text-emerald-200 dark:border-emerald-800"
                                : hasCod || g.is_dp || g.is_mixed_pay_status
                                ? "bg-amber-50 text-amber-900 border-amber-300 dark:bg-amber-950/40 dark:text-amber-200 dark:border-amber-800"
                                : "bg-rose-50 text-rose-800 border-rose-300 dark:bg-rose-950/40 dark:text-rose-200 dark:border-rose-800"
                            )}
                          >
                            {g.is_paid ? (
                              <>
                                <CheckCircle2 className="w-4 h-4 text-emerald-700 dark:text-emerald-400 shrink-0" />
                                <span>Lunas</span>
                              </>
                            ) : hasCod ? (
                              <>
                                <Package className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0" />
                                <span>COD Belum Bayar</span>
                              </>
                            ) : g.is_dp ? (
                              <>
                                <Clock className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0" />
                                <span>DP {Math.round(g.payment_progress_pct)}%</span>
                              </>
                            ) : g.is_mixed_pay_status ? (
                              <span>Sebagian Lunas</span>
                            ) : (
                              <>
                                <Clock className="w-4 h-4 text-rose-700 dark:text-rose-400 shrink-0" />
                                <span>Hutang</span>
                              </>
                            )}
                          </button>

                          <div className="flex items-center gap-1.5 ml-auto">
                            {tgMeta.isUrl && (
                              <a
                                href={tgMeta.url!}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="min-h-[44px] min-w-[44px] px-2.5 rounded-xl border border-sky-200 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/50 text-[#229ED9] flex items-center justify-center gap-1"
                                title={`Buka pesan Telegram (${tgMeta.badgeLabel})`}
                              >
                                <TelegramIcon className="w-4 h-4" />
                              </a>
                            )}

                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => toggleGroupExpand(g.group_key)}
                              aria-expanded={isExpanded}
                              className="min-h-[44px] px-3 rounded-xl text-xs font-semibold gap-1.5 border-slate-300 dark:border-slate-700"
                            >
                              {isExpanded ? (
                                <>
                                  <ChevronUp className="w-4 h-4" />
                                  <span>Tutup</span>
                                </>
                              ) : (
                                <>
                                  <ChevronDown className="w-4 h-4" />
                                  <span>Items ({g.items_count})</span>
                                </>
                              )}
                            </Button>
                          </div>
                        </div>

                        {isExpanded && (
                          <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700 p-3 space-y-2.5">
                            <div className="divide-y divide-slate-200/80 dark:divide-slate-700/80">
                              {g.items.map((it) => {
                                const bd = getExpensePaymentBreakdown(it);
                                const isItemHighlighted = highlightedExpenseId === it.id;
                                return (
                                  <div
                                    key={it.id}
                                    id={single ? undefined : `mobile-expense-row-${it.id}`}
                                    className={cn(
                                      "py-2.5 first:pt-0 last:pb-0 space-y-2 rounded-lg",
                                      isItemHighlighted && "bg-blue-50/80 dark:bg-blue-950/50 p-2"
                                    )}
                                  >
                                    <div className="flex items-start justify-between gap-2">
                                      <div className="min-w-0">
                                        <button
                                          type="button"
                                          onClick={() =>
                                            onInspectItemPrice?.(it.item_name, it.master_item_id)
                                          }
                                          className="font-semibold text-xs text-slate-900 dark:text-slate-100 text-left hover:underline"
                                        >
                                          <HighlightText text={it.item_name} query={search} />
                                        </button>
                                        <div className="text-[11px] text-slate-600 dark:text-slate-300 tabular-nums mt-0.5">
                                          {it.qty} {it.unit || "Pcs"} × {formatRupiah(it.unit_price)} •{" "}
                                          <HighlightText text={it.category} query={search} />
                                        </div>
                                        {it.notes && it.notes !== "-" && (
                                          <div className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">
                                            <HighlightText text={it.notes} query={search} />
                                          </div>
                                        )}
                                      </div>
                                      <div className="text-right shrink-0">
                                        <div className="font-bold text-xs text-slate-900 dark:text-slate-100 tabular-nums">
                                          {formatRupiah(it.total_price)}
                                        </div>
                                        <button
                                          type="button"
                                          onClick={() => {
                                            if (bd.isDp && onOpenPaymentModal) {
                                              onOpenPaymentModal(it, "full");
                                            } else {
                                              onToggleStatus(it);
                                            }
                                          }}
                                          className={cn(
                                            "text-[10px] font-semibold mt-0.5 underline",
                                            bd.isPaid
                                              ? "text-emerald-700 dark:text-emerald-400"
                                              : "text-rose-700 dark:text-rose-400"
                                          )}
                                        >
                                          {it.pay_status}
                                        </button>
                                      </div>
                                    </div>

                                    <div className="flex items-center justify-end gap-1.5">
                                      {onViewExpense && (
                                        <Button
                                          type="button"
                                          variant="outline"
                                          size="icon"
                                          onClick={() => onViewExpense(it)}
                                          className="min-h-[44px] min-w-[44px] rounded-xl"
                                          aria-label={`Detail ${it.item_name}`}
                                        >
                                          <Eye className="w-4 h-4" />
                                        </Button>
                                      )}
                                      {onRepeatExpense && (
                                        <Button
                                          type="button"
                                          variant="outline"
                                          size="icon"
                                          onClick={() => onRepeatExpense(it)}
                                          className="min-h-[44px] min-w-[44px] rounded-xl"
                                          aria-label={`Beli lagi ${it.item_name}`}
                                        >
                                          <Repeat className="w-4 h-4" />
                                        </Button>
                                      )}
                                      <Button
                                        type="button"
                                        variant="outline"
                                        size="icon"
                                        onClick={() => onEditExpense(it)}
                                        className="min-h-[44px] min-w-[44px] rounded-xl"
                                        aria-label={`Edit ${it.item_name}`}
                                      >
                                        <Edit2 className="w-4 h-4" />
                                      </Button>
                                      {canDelete && (
                                        <Button
                                          type="button"
                                          variant="outline"
                                          size="icon"
                                          onClick={() => handleDelete(it.id)}
                                          disabled={deletingId === it.id}
                                          className="min-h-[44px] min-w-[44px] rounded-xl text-rose-700 border-rose-200"
                                          aria-label={`Hapus ${it.item_name}`}
                                        >
                                          <Trash2 className="w-4 h-4" />
                                        </Button>
                                      )}
                                    </div>
                                  </div>
                                );
                              })}
                            </div>

                            <InvoiceFeeFooter
                              group={g}
                              showPaymentSummary={!g.is_paid}
                              compact
                            />
                          </div>
                        )}
                      </div>
                    );
                  })
                : expenses.map((e) => {
                const catColor = getCategoryColor(e.category);
                const bd = getExpensePaymentBreakdown(e);
                const isLunas = bd.isPaid;
                const tgMeta = parseTelegramLink(e.msg_link);
                const isHighlighted = highlightedExpenseId === e.id;

                return (
                  <div
                    key={e.id}
                    id={`mobile-expense-row-${e.id}`}
                    className={cn(
                      "p-4 rounded-2xl border space-y-3 transition-colors",
                      isHighlighted
                        ? "bg-[var(--brand-soft)] ring-2 ring-[var(--brand-accent)] border-[var(--brand-soft-border)]"
                        : "bg-[var(--ledger-surface)] border-[color:var(--ledger-hairline)]"
                    )}
                  >
                    {/* Header: Nama Barang & Badges */}
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <button
                            type="button"
                            onClick={() => onInspectItemPrice?.(e.item_name, e.master_item_id)}
                            className="font-bold text-sm text-[var(--ledger-ink)] text-left hover:text-[var(--brand-accent-ink)]"
                            title="Klik untuk riwayat harga item ini"
                          >
                            <HighlightText text={e.item_name} query={search} />
                          </button>
                          {isHighlighted && (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-[var(--brand-soft)] text-[var(--brand-soft-ink)] border border-[var(--brand-soft-border)]">
                              Terpilih
                            </span>
                          )}
                          {e.is_reimbursement && (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-semibold bg-purple-50 text-purple-700 dark:bg-purple-950 dark:text-purple-300 border border-purple-200 dark:border-purple-800">
                              <Briefcase className="w-2.5 h-2.5" />
                              <span>Talangan</span>
                            </span>
                          )}
                        </div>

                        {/* Toko, Tanggal, dan Penginput */}
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 flex items-center gap-1.5 flex-wrap">
                          <span className="font-medium text-slate-700 dark:text-slate-300 flex items-center gap-1">
                            <Store className="w-3 h-3 text-slate-500" />
                            <span><HighlightText text={e.supplier || "Tanpa Toko"} query={search} /></span>
                          </span>
                          <span>•</span>
                          <span>{formatDateId(e.expense_date)}</span>
                          {e.invoice_number && e.invoice_number !== "-" && (
                            <span className="font-mono text-[10px] bg-slate-100 dark:bg-slate-800 px-1 py-0.5 rounded">
                              #<HighlightText text={e.invoice_number} query={search} />
                            </span>
                          )}
                          {e.user_name && (
                            <span className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-md bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 border border-indigo-200/60 dark:border-indigo-900/60">
                              <UserIcon className="w-2.5 h-2.5" />
                              <span><HighlightText text={e.user_name} query={search} /></span>
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Total Nominal */}
                      <div className="text-right shrink-0">
                        <div className="font-extrabold text-sm sm:text-base text-slate-900 dark:text-slate-100 tabular-nums">
                          {formatRupiah(e.total_price)}
                        </div>
                        <div className="text-[10px] text-slate-500 tabular-nums">
                          {e.qty} {e.unit || "Pcs"} × {formatRupiah(e.unit_price)}
                        </div>
                      </div>
                    </div>

                    {/* Kategori Badge & Catatan */}
                    <div className="flex items-center justify-between text-xs pt-1 border-t border-slate-100 dark:border-slate-800/80">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span
                          className={`inline-block px-2.5 py-0.5 rounded-full text-[10px] font-semibold border ${catColor.bg} ${catColor.border} dark:bg-slate-800 dark:border-slate-700`}
                        >
                          {e.category || "Operasional"}
                        </span>
                        {categoryCoaMap[e.category || "Operasional"] && (
                          <span
                            className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-mono font-medium bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-700"
                            title={categoryCoaMap[e.category || "Operasional"].name}
                          >
                            {categoryCoaMap[e.category || "Operasional"].code}
                          </span>
                        )}
                      </div>
                      {e.notes && e.notes !== "-" && (
                        <span className="text-[11px] text-slate-500 truncate max-w-[180px]" title={e.notes}>
                          {e.notes}
                        </span>
                      )}
                    </div>

                    {/* Baris Tombol Aksi Utama (Semua Memenuhi Standar Tap Target >= 44x44px) */}
                    <div className="flex items-center justify-between gap-2 pt-1">
                      {/* Toggle Status Lunas / Hutang & Metode Bayar */}
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {(() => {
                          const isCod = isCodExpense(e);
                          const isReimb = isReimbursementExpense(e);
                          const hasInst = hasInstallmentHistory(e);
                          const hasDpSettled = isLunas && ((e.payments_count || 0) > 1 || (e.payments && e.payments.some((p) => p.payment_type === "dp")));
                          const hasInstSettled = isLunas && hasInst;

                          return (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  if ((bd.isDp || isCod) && onOpenPaymentModal) {
                                    onOpenPaymentModal(e, isCod ? "full" : "full");
                                  } else {
                                    onToggleStatus(e);
                                  }
                                }}
                                className={`min-h-[44px] px-3.5 rounded-xl text-xs font-bold border flex items-center gap-2 transition-all active:scale-95 ${
                                  isLunas
                                    ? "bg-emerald-50 text-emerald-800 border-emerald-300 hover:bg-emerald-100 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800"
                                    : isCod
                                    ? "bg-amber-50 text-amber-900 border-amber-300 hover:bg-amber-100 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800"
                                    : hasInst
                                    ? "bg-blue-50 text-blue-900 border-blue-300 hover:bg-blue-100 dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-800"
                                    : bd.isDp
                                    ? "bg-amber-50 text-amber-900 border-amber-300 hover:bg-amber-100 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800"
                                    : "bg-rose-50 text-rose-800 border-rose-300 hover:bg-rose-100 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800"
                                }`}
                              >
                                {isLunas ? (
                                  <>
                                    <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                                    <span>Lunas</span>
                                  </>
                                ) : isCod ? (
                                  <>
                                    <Package className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                                    <span>COD Belum Bayar</span>
                                  </>
                                ) : hasInst ? (
                                  <>
                                    <Clock className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
                                    <span>Termin {Math.round(bd.progressPct)}%</span>
                                  </>
                                ) : bd.isDp ? (
                                  <>
                                    <Clock className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                                    <span>DP {Math.round(bd.progressPct)}%</span>
                                  </>
                                ) : (
                                  <>
                                    <Clock className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
                                    <span>Hutang</span>
                                  </>
                                )}
                              </button>

                              {isLunas && isCod && (
                                <span className="min-h-[44px] px-2.5 rounded-xl text-xs font-bold bg-emerald-100/90 text-emerald-800 border border-emerald-300 flex items-center gap-1 shrink-0">
                                  <Package className="w-3.5 h-3.5 shrink-0" />
                                  <span>COD Dilunasi</span>
                                </span>
                              )}

                              {hasInstSettled && !isCod && (
                                <span className="min-h-[44px] px-2.5 rounded-xl text-xs font-bold bg-blue-100/90 text-blue-800 border border-blue-300 flex items-center gap-1 shrink-0">
                                  <History className="w-3.5 h-3.5 shrink-0" />
                                  <span>Termin Lunas</span>
                                </span>
                              )}

                              {hasDpSettled && !isCod && !hasInstSettled && (
                                <button
                                  type="button"
                                  onClick={() => (onOpenPaymentModal ? onOpenPaymentModal(e, "full") : onViewExpense?.(e))}
                                  className="min-h-[44px] px-2.5 rounded-xl text-xs font-bold bg-emerald-100/90 text-emerald-800 border border-emerald-300 flex items-center gap-1 shrink-0"
                                  title="Lihat track record pelunasan"
                                >
                                  <History className="w-3.5 h-3.5 shrink-0" />
                                  <span>DP Dilunasi</span>
                                </button>
                              )}

                              {isReimb && (
                                <span
                                  className={`min-h-[44px] px-2.5 rounded-xl text-xs font-bold border flex items-center gap-1 shrink-0 ${
                                    e.reimbursed_at
                                      ? "bg-purple-100/90 text-purple-800 border-purple-300 dark:bg-purple-950/60 dark:text-purple-300"
                                      : "bg-amber-100/90 text-amber-800 border-amber-300 dark:bg-amber-950/60 dark:text-amber-300"
                                  }`}
                                >
                                  <Briefcase className="w-3.5 h-3.5 shrink-0" />
                                  <span>{e.reimbursed_at ? "Talangan Diganti" : "Ditalangi"}</span>
                                </span>
                              )}

                              {e.pay_method && !isCod && (
                                <span className="text-[10px] font-semibold text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-2 py-1 rounded-lg shrink-0">
                                  {e.pay_method}
                                </span>
                              )}
                            </>
                          );
                        })()}
                      </div>

                      {/* Tombol Aksi Tambahan: Telegram, Detail, Beli Lagi, Edit, Delete */}
                      <div className="flex items-center gap-1.5">
                        {/* Telegram Link untuk Cross-check Struk */}
                        {tgMeta.isUrl && (
                          <a
                            href={tgMeta.url!}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="min-h-[44px] min-w-[44px] px-2.5 rounded-xl border border-sky-200 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/50 text-[#229ED9] hover:bg-sky-100 flex items-center justify-center gap-1 active:scale-95"
                            title={`Buka pesan Telegram (${tgMeta.badgeLabel})`}
                          >
                            <TelegramIcon className="w-4 h-4 text-[#229ED9]" />
                            <ExternalLink className="w-3 h-3 opacity-60" />
                          </a>
                        )}

                        {/* View Detail Modal */}
                        {onViewExpense && (
                          <Button
                            variant="outline"
                            size="icon"
                            onClick={() => onViewExpense(e)}
                            className="min-h-[44px] min-w-[44px] rounded-xl border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 hover:text-blue-600"
                            title="Lihat detail lengkap"
                          >
                            <Eye className="w-4 h-4" />
                          </Button>
                        )}

                        {/* Repeat Order / Beli Lagi */}
                        {onRepeatExpense && (
                          <Button
                            variant="outline"
                            size="icon"
                            onClick={() => onRepeatExpense(e)}
                            className="min-h-[44px] min-w-[44px] rounded-xl border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 hover:text-emerald-600"
                            title="Beli lagi hari ini"
                          >
                            <Repeat className="w-4 h-4" />
                          </Button>
                        )}

                        {/* Edit Expense */}
                        <Button
                          variant="outline"
                          size="icon"
                          onClick={() => onEditExpense(e)}
                          className="min-h-[44px] min-w-[44px] rounded-xl border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-400 hover:text-blue-600"
                          title="Edit transaksi"
                        >
                          <Edit2 className="w-4 h-4" />
                        </Button>

                        {/* Delete Expense */}
                        {canDelete && (
                          <Button
                            variant="outline"
                            size="icon"
                            onClick={() => handleDelete(e.id)}
                            disabled={deletingId === e.id}
                            className="min-h-[44px] min-w-[44px] rounded-xl border-slate-200 dark:border-slate-800 text-slate-500 hover:text-rose-600 hover:border-rose-200 dark:hover:border-rose-900"
                            title="Hapus transaksi"
                          >
                            <Trash2 className="w-4 h-4" />
                          </Button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Pagination Mobile yang Ramah Jempol */}
          {totalPages > 1 && (
            <div className="pt-2 flex items-center justify-between gap-3">
              <Button
                variant="outline"
                onClick={() => onPageChange(page - 1)}
                disabled={page <= 1}
                className="flex-1 min-h-[44px] rounded-xl border-slate-200 dark:border-slate-800 text-xs font-bold gap-1"
              >
                <ChevronLeft className="w-4 h-4" />
                <span>Sebelumnya</span>
              </Button>

              <span className="text-xs font-semibold text-slate-500 tabular-nums whitespace-nowrap">
                {page} / {totalPages}
              </span>

              <Button
                variant="outline"
                onClick={() => onPageChange(page + 1)}
                disabled={page >= totalPages}
                className="flex-1 min-h-[44px] rounded-xl border-slate-200 dark:border-slate-800 text-xs font-bold gap-1"
              >
                <span>Berikutnya</span>
                <ChevronRight className="w-4 h-4" />
              </Button>
            </div>
          )}
        </div>
      )}

      {/* Tab: Analisis & Grafik */}
      {mobileTab === "analisis" && (
        <React.Suspense fallback={<div className="py-10 text-center text-xs text-muted-foreground animate-pulse">Memuat grafik analisis...</div>}>
          <div className="space-y-5">
            {/* AI Financial Analysis Card */}
            <AiAnalysisCard
              month={month}
              year={year}
              monthName={reportData?.month_name || "Bulan Ini"}
            />

            {/* Donut Chart Kategori */}
            <CategoryDonutChart
              categoryData={reportData?.per_kategori || {}}
              totalAmount={reportData?.total_lunas || 0}
              perAccountGroup={reportData?.per_account_group}
              accountingBreakdown={reportData?.accounting_breakdown}
            />

            {/* Chart Metode Pembayaran */}
            <PaymentMethodChart
              paymentData={reportData?.per_metode_bayar || {}}
              totalAmount={reportData?.total_pengeluaran || 0}
            />

            {/* Daily Trend Chart */}
            <DailyTrendChart data={reportData?.daily_chart || []} />

            {/* Unpaid Orders Card */}
            <UnpaidOrdersCard
              unpaidList={reportData?.list_hutang || []}
              onMarkPaid={onMarkPaidById}
              onViewAll={handleJumpToUnpaid}
            />
          </div>
        </React.Suspense>
      )}

      {/* Tombol Tambah Transaksi (FAB) */}
      <button
        type="button"
        onClick={onOpenAddExpense}
        aria-label="Catat Pengeluaran Baru"
        className="fixed right-5 z-30 min-h-[50px] px-5 rounded-full bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white font-bold text-xs flex items-center gap-2 shadow-lg active:scale-95 transition-all"
        style={{ bottom: "calc(1.5rem + env(safe-area-inset-bottom))" }}
      >
        <Plus className="w-4 h-4" />
        <span>Catat Baru</span>
      </button>
    </div>
  );
}
