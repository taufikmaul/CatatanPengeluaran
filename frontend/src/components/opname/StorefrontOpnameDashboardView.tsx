import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  exportStorefrontOpnameDashboardCsv,
  getStorefrontOpnameDashboard,
} from "@/lib/api";
import { formatDateId, formatRupiah } from "@/lib/formatters";
import type {
  StorefrontOpnameCategoryWeeklyRow,
  StorefrontOpnameSkuRecapRow,
  StorefrontOpnameWeeklyBucket,
} from "@/types";
import {
  extractOpnameErrorMessage,
  formatOpnameQty,
  getStorefrontCategoryTheme,
} from "./opnameUtils";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import {
  AlertCircle,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  BarChart3,
  Calendar,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Loader2,
  PackageCheck,
  RefreshCw,
  RotateCcw,
  Search,
  ShoppingBag,
  TrendingUp,
} from "lucide-react";

const MONTHS_ID = [
  "Januari",
  "Februari",
  "Maret",
  "April",
  "Mei",
  "Juni",
  "Juli",
  "Agustus",
  "September",
  "Oktober",
  "November",
  "Desember",
];

type WeeklyMetricKey = "out" | "in" | "return" | "variance";
type ChartMode = "daily" | "monthly";
type SkuSortKey = "out" | "in" | "return" | "abs_variance";
type SkuFilterKey = "all" | "active_only" | "variance_only" | "return_only";

export interface StorefrontOpnameDashboardViewProps {
  defaultMonth: number;
  defaultYear: number;
  onOpenDate: (opnameDate: string) => void;
  onOpenImport?: () => void;
}

function formatSignedQty(val: number): string {
  const num = Number(val || 0);
  if (num > 0) return `+${formatOpnameQty(num)}`;
  return formatOpnameQty(num);
}

function DeltaPill({
  pct,
  invertGood = false,
}: {
  pct: number | null;
  invertGood?: boolean;
}) {
  if (pct === null || !Number.isFinite(pct)) return null;
  const isUp = pct > 0;
  const isDown = pct < 0;
  const positiveGood = invertGood ? isDown : isUp;
  const negativeBad = invertGood ? isUp : isDown;

  return (
    <span
      className={cn(
        "inline-flex items-center gap-0.5 text-[10px] font-semibold px-1.5 py-0.5 rounded-md border tabular-nums",
        positiveGood
          ? "bg-[var(--signal-cleared-soft)] border-[var(--signal-cleared-border)] text-[var(--signal-cleared)]"
          : negativeBad
          ? "bg-[var(--signal-unpaid-soft)] border-[var(--signal-unpaid-border)] text-[var(--signal-unpaid)]"
          : "bg-[var(--ledger-recessed)] border-[var(--ledger-hairline)] text-[var(--ledger-muted)]"
      )}
    >
      {isUp ? (
        <ArrowUpRight className="w-3 h-3" />
      ) : isDown ? (
        <ArrowDownRight className="w-3 h-3" />
      ) : null}
      <span>
        {isUp ? "+" : ""}
        {pct.toFixed(1)}%
      </span>
    </span>
  );
}

function getBucketForMetric(
  row: StorefrontOpnameCategoryWeeklyRow,
  metric: WeeklyMetricKey
): StorefrontOpnameWeeklyBucket {
  if (metric === "in") return row.weekly_in;
  if (metric === "return") return row.weekly_return;
  if (metric === "variance") return row.weekly_variance;
  return row.weekly_out;
}

export const StorefrontOpnameDashboardView: React.FC<StorefrontOpnameDashboardViewProps> = ({
  defaultMonth,
  defaultYear,
  onOpenDate,
  onOpenImport,
}) => {
  const now = new Date();
  const initialYear = defaultYear || now.getFullYear();
  const initialMonth = defaultMonth || now.getMonth() + 1;

  const [year, setYear] = useState<number>(initialYear);
  const [month, setMonth] = useState<number>(initialMonth);
  const [monthEnd, setMonthEnd] = useState<number>(initialMonth);
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [includeDraft, setIncludeDraft] = useState<boolean>(false);

  const [chartMode, setChartMode] = useState<ChartMode>("daily");
  const [weeklyMetric, setWeeklyMetric] = useState<WeeklyMetricKey>("out");
  const [skuSearch, setSkuSearch] = useState<string>("");
  const [skuFilter, setSkuFilter] = useState<SkuFilterKey>("all");
  const [skuSort, setSkuSort] = useState<SkuSortKey>("out");
  const [showAllSkus, setShowAllSkus] = useState<boolean>(false);
  const [isExporting, setIsExporting] = useState<boolean>(false);

  const curYear = now.getFullYear();
  const yearOptions = [curYear - 2, curYear - 1, curYear, curYear + 1];

  const effectiveMonthEnd = monthEnd < month ? month : monthEnd;

  const { data, isLoading, isError, error, refetch, isFetching } = useQuery({
    queryKey: [
      "storefront-opname-dashboard",
      year,
      month,
      effectiveMonthEnd,
      categoryFilter,
      includeDraft,
    ],
    queryFn: () =>
      getStorefrontOpnameDashboard({
        year,
        month,
        month_end: effectiveMonthEnd,
        category: categoryFilter !== "all" ? categoryFilter : undefined,
        include_draft: includeDraft,
      }),
  });

  const handleMonthChange = (nextMonth: number) => {
    const wasSingleMonth = month === effectiveMonthEnd;
    setMonth(nextMonth);
    if (wasSingleMonth || nextMonth > effectiveMonthEnd) {
      setMonthEnd(nextMonth);
    }
  };

  const handleSelectSingleMonth = (m: number) => {
    setMonth(m);
    setMonthEnd(m);
    setChartMode("daily");
  };

  const handleSelectFullYear = () => {
    setMonth(1);
    setMonthEnd(12);
    setChartMode("monthly");
  };

  const handleExport = async () => {
    setIsExporting(true);
    try {
      await exportStorefrontOpnameDashboardCsv({
        year,
        month,
        month_end: effectiveMonthEnd,
        category: categoryFilter !== "all" ? categoryFilter : undefined,
        include_draft: includeDraft,
      });
      toast.success("CSV rekap opname etalase diunduh.");
    } catch (err) {
      toast.error(extractOpnameErrorMessage(err, "Gagal mengunduh CSV rekap opname."));
    } finally {
      setIsExporting(false);
    }
  };

  const filteredSkus = useMemo(() => {
    const rows = data?.by_sku ?? [];
    const q = skuSearch.trim().toLowerCase();
    const list = rows.filter((row: StorefrontOpnameSkuRecapRow) => {
      if (skuFilter === "active_only" && !row.is_active) return false;
      if (skuFilter === "variance_only" && row.abs_variance_qty === 0) return false;
      if (skuFilter === "return_only" && row.return_qty === 0) return false;
      if (q) {
        const hay = `${row.name} ${row.category} ${row.unit}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    return [...list].sort((a, b) => {
      if (skuSort === "in") return b.in_qty - a.in_qty || b.out_qty - a.out_qty;
      if (skuSort === "return") return b.return_qty - a.return_qty || b.out_qty - a.out_qty;
      if (skuSort === "abs_variance") {
        return b.abs_variance_qty - a.abs_variance_qty || b.out_qty - a.out_qty;
      }
      return b.out_qty - a.out_qty || b.in_qty - a.in_qty;
    });
  }, [data?.by_sku, skuSearch, skuFilter, skuSort]);

  const visibleSkus = showAllSkus ? filteredSkus : filteredSkus.slice(0, 25);

  const dailyChartData = useMemo(
    () =>
      (data?.daily_series ?? []).map((d) => ({
        ...d,
        shortDate: `${d.opname_date.slice(8, 10)}/${d.opname_date.slice(5, 7)}`,
      })),
    [data?.daily_series]
  );

  const activeChartMode: ChartMode =
    month !== effectiveMonthEnd && dailyChartData.length > 45 && chartMode === "daily"
      ? "monthly"
      : chartMode;

  return (
    <div className="space-y-4">
      {/* Filter Controls directly on canvas */}
      <div className="space-y-2">
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-2.5">
          <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2">
            <label htmlFor="opname-dash-month" className="sr-only">
              Bulan awal
            </label>
            <select
              id="opname-dash-month"
              value={month}
              onChange={(e) => handleMonthChange(Number(e.target.value))}
              className="h-11 rounded-md border border-input bg-[var(--ledger-surface)] px-3 text-xs text-foreground"
            >
              {MONTHS_ID.map((mName, idx) => (
                <option key={`start-${mName}`} value={idx + 1}>
                  {mName}
                </option>
              ))}
            </select>

            <label htmlFor="opname-dash-month-end" className="sr-only">
              Sampai bulan
            </label>
            <select
              id="opname-dash-month-end"
              value={effectiveMonthEnd}
              onChange={(e) => setMonthEnd(Number(e.target.value))}
              className="h-11 rounded-md border border-input bg-[var(--ledger-surface)] px-3 text-xs text-foreground"
            >
              {MONTHS_ID.map((mName, idx) => {
                const mVal = idx + 1;
                return (
                  <option key={`end-${mName}`} value={mVal} disabled={mVal < month}>
                    s/d {mName}
                  </option>
                );
              })}
            </select>

            <label htmlFor="opname-dash-year" className="sr-only">
              Tahun laporan
            </label>
            <select
              id="opname-dash-year"
              value={year}
              onChange={(e) => setYear(Number(e.target.value))}
              className="h-11 rounded-md border border-input bg-[var(--ledger-surface)] px-3 text-xs text-foreground tabular-nums"
            >
              {yearOptions.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>

            <label htmlFor="opname-dash-category" className="sr-only">
              Filter kategori etalase
            </label>
            <select
              id="opname-dash-category"
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="h-11 rounded-md border border-input bg-[var(--ledger-surface)] px-3 text-xs text-foreground"
            >
              <option value="all">Semua Kategori</option>
              {(data?.available_categories ?? []).map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={handleSelectFullYear}
              className={cn(
                "ledger-press h-11 px-3 text-xs font-semibold bg-[var(--ledger-surface)]",
                month === 1 && effectiveMonthEnd === 12
                  ? "border-[var(--brand-accent)] bg-[var(--brand-soft)] text-[var(--brand-soft-ink)]"
                  : ""
              )}
            >
              YTD {year}
            </Button>

            <Button
              type="button"
              variant="outline"
              disabled={isFetching}
              onClick={() => refetch()}
              className="ledger-press h-11 px-3 text-xs font-semibold gap-1.5 bg-[var(--ledger-surface)]"
            >
              <RefreshCw className={`w-4 h-4 ${isFetching ? "animate-spin" : ""}`} />
              <span>Segarkan</span>
            </Button>

            <Button
              type="button"
              variant="outline"
              disabled={isExporting || isLoading}
              onClick={handleExport}
              className="ledger-press h-11 px-3 text-xs font-semibold gap-1.5 bg-[var(--ledger-surface)] border-[color:var(--brand-soft-border)] text-[var(--brand-accent-ink)]"
            >
              {isExporting ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Download className="w-4 h-4" />
              )}
              <span>Export CSV</span>
            </Button>
          </div>
        </div>

        {/* Notice saat ada hari berstatus draft pada periode aktif */}
        {data && data.summary.draft_days > 0 && (
          <div className="rounded-xl border border-[var(--signal-dp-border)] bg-[var(--signal-dp-soft)] px-3 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 text-[var(--signal-dp)]">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>
                Terdapat <strong>{data.summary.draft_days}</strong> sesi draft (
                {data.summary.draft_dates.slice(0, 3).join(", ")}) yang{" "}
                {includeDraft
                  ? "sedang disertakan baris terisinya."
                  : "belum disubmit sehingga belum masuk rekap."}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setIncludeDraft((v) => !v)}
              className="ledger-press min-h-[36px] px-2.5 rounded-lg border border-[var(--signal-dp-border)] bg-[var(--ledger-surface)] text-[var(--ledger-ink)] font-semibold self-start sm:self-auto"
            >
              {includeDraft ? "Kecualikan Draft" : "Sertakan Data Draft"}
            </button>
          </div>
        )}
      </div>

      {isLoading ? (
        <div className="space-y-4" aria-busy="true">
          <div className="h-[96px] rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] animate-pulse" />
          <div className="h-[260px] rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] animate-pulse" />
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            <div className="h-[240px] rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] animate-pulse" />
            <div className="h-[240px] rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] animate-pulse" />
          </div>
        </div>
      ) : isError || !data ? (
        <div className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] py-10 text-center space-y-2.5 text-xs">
          <AlertCircle className="w-6 h-6 text-[var(--signal-unpaid)] mx-auto" />
          <p className="font-semibold text-[var(--ledger-ink)]">
            Gagal memuat rekap dan dashboard opname.
          </p>
          <p className="text-[var(--ledger-muted)]">
            {extractOpnameErrorMessage(error, "Periksa koneksi lalu coba muat ulang.")}
          </p>
          <Button type="button" variant="outline" onClick={() => refetch()} className="h-11">
            Coba Lagi
          </Button>
        </div>
      ) : (
        <>
          {/* Hairline Editorial KPI Strip */}
          <div className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] overflow-hidden grid grid-cols-2 lg:grid-cols-4 divide-x divide-y lg:divide-y-0 divide-[color:var(--ledger-hairline)]">
            <div className="px-3.5 py-3">
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-[11px] font-semibold text-[var(--ledger-muted)] truncate flex items-center gap-1">
                  <ShoppingBag className="w-3.5 h-3.5 text-[var(--brand-accent-ink)] shrink-0" />
                  Keluar / Terjual
                </span>
                <DeltaPill pct={data.prev_period.out_change_pct} />
              </div>
              <div className="mt-1 text-lg sm:text-xl font-bold text-[var(--brand-accent-ink)] tabular-nums">
                {formatOpnameQty(data.summary.total_out)} unit
              </div>
              <div className="text-[11px] text-[var(--ledger-muted)] tabular-nums mt-0.5 truncate">
                Rata2 {formatOpnameQty(data.summary.avg_daily_out)}/hari · Laku{" "}
                {data.summary.sell_through_pct.toFixed(1)}%
              </div>
              {data.include_financials &&
                data.summary.estimated_out_value !== null &&
                data.summary.estimated_out_value > 0 && (
                  <div className="text-[10px] font-semibold text-[var(--ledger-ink)] tabular-nums mt-0.5 truncate">
                    Est. {formatRupiah(data.summary.estimated_out_value)}
                  </div>
                )}
            </div>

            <div className="px-3.5 py-3">
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-[11px] font-semibold text-[var(--ledger-muted)] truncate flex items-center gap-1">
                  <PackageCheck className="w-3.5 h-3.5 text-[var(--signal-transfer)] shrink-0" />
                  Masuk Etalase
                </span>
                <DeltaPill pct={data.prev_period.in_change_pct} />
              </div>
              <div className="mt-1 text-lg sm:text-xl font-bold text-[var(--ledger-ink)] tabular-nums">
                +{formatOpnameQty(data.summary.total_in)} unit
              </div>
              <div className="text-[11px] text-[var(--ledger-muted)] tabular-nums mt-0.5 truncate">
                {data.summary.session_days} hari aktif · {data.summary.active_sku_count} SKU
              </div>
            </div>

            <div className="px-3.5 py-3">
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-[11px] font-semibold text-[var(--ledger-muted)] truncate flex items-center gap-1">
                  <RotateCcw className="w-3.5 h-3.5 text-[var(--signal-unpaid)] shrink-0" />
                  Retur / Rusak
                </span>
                <DeltaPill pct={data.prev_period.return_change_pct} invertGood />
              </div>
              <div className="mt-1 text-lg sm:text-xl font-bold text-[var(--signal-unpaid)] tabular-nums">
                {formatOpnameQty(data.summary.total_return)} unit
              </div>
              <div className="text-[11px] text-[var(--ledger-muted)] tabular-nums mt-0.5 truncate">
                {data.summary.return_rate_pct.toFixed(1)}% dari masuk ·{" "}
                {data.summary.return_line_count} baris
              </div>
              {data.include_financials &&
                data.summary.estimated_return_value !== null &&
                data.summary.estimated_return_value > 0 && (
                  <div className="text-[10px] font-semibold text-[var(--signal-unpaid)] tabular-nums mt-0.5 truncate">
                    Est. {formatRupiah(data.summary.estimated_return_value)}
                  </div>
                )}
            </div>

            <div className="px-3.5 py-3">
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-[11px] font-semibold text-[var(--ledger-muted)] truncate flex items-center gap-1">
                  <CheckCircle2 className="w-3.5 h-3.5 text-[var(--signal-dp)] shrink-0" />
                  Selisih &amp; Sisa Akhir
                </span>
                <DeltaPill pct={data.prev_period.abs_variance_change_pct} invertGood />
              </div>
              <div className="mt-1 flex items-baseline gap-2 tabular-nums">
                <span
                  className={cn(
                    "text-lg sm:text-xl font-bold",
                    data.summary.total_abs_variance > 0
                      ? "text-[var(--signal-dp)]"
                      : "text-[var(--brand-accent-ink)]"
                  )}
                >
                  {formatOpnameQty(data.summary.total_abs_variance)} abs
                </span>
                <span className="text-xs font-mono text-[var(--ledger-muted)]">
                  (net {formatSignedQty(data.summary.total_net_variance)})
                </span>
              </div>
              <div className="text-[11px] text-[var(--ledger-muted)] tabular-nums mt-0.5 truncate">
                Akurasi {data.summary.accuracy_rate_pct.toFixed(1)}% · Closing akhir{" "}
                <strong className="text-[var(--ledger-ink)]">
                  {formatOpnameQty(data.summary.ending_closing_qty)}
                </strong>
              </div>
            </div>
          </div>

          {data.summary.session_days === 0 && (
            <div className="rounded-xl border border-dashed border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)]/70 py-8 px-4 text-center space-y-2.5 text-xs">
              <BarChart3 className="w-7 h-7 mx-auto text-[var(--ledger-muted)]" />
              <div className="space-y-1">
                <p className="font-semibold text-[var(--ledger-ink)]">
                  Belum ada opname terkirim pada periode {data.period.label}.
                </p>
                <p className="text-[var(--ledger-muted)]">
                  Pilih bulan yang memiliki data pada grafik tahunan di bawah atau impor Google Sheet.
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                <Button type="button" variant="outline" onClick={handleSelectFullYear} className="min-h-[44px]">
                  Lihat YTD {year}
                </Button>
                {onOpenImport && (
                  <Button type="button" variant="outline" onClick={onOpenImport} className="min-h-[44px]">
                    <FileSpreadsheet className="w-4 h-4 mr-1.5 text-[var(--brand-accent-ink)]" />
                    Impor Sheet
                  </Button>
                )}
              </div>
            </div>
          )}

          {/* Chart: Pergerakan Harian vs Ringkasan Bulanan 12 Bulan */}
          <section className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] p-3.5 sm:p-4 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-[var(--ledger-ink)] flex items-center gap-1.5">
                  <TrendingUp className="w-4 h-4 text-[var(--brand-accent-ink)]" />
                  <span>
                    {activeChartMode === "daily"
                      ? `Arus Etalase Harian (${data.period.label})`
                      : `Tren Bulanan Opname Etalase (${data.period.target_year})`}
                  </span>
                </h3>
                <p className="text-[11px] text-[var(--ledger-muted)] mt-0.5">
                  {activeChartMode === "daily"
                    ? "Perbandingan Masuk (bar biru), Keluar/Terjual (garis hijau), dan Retur (bar merah) per tanggal."
                    : "Ringkasan Jan s/d Des tahun aktif. Klik bulan pada daftar di bawah grafik untuk membuka detail bulan tersebut."}
                </p>
              </div>

              <div className="inline-flex p-1 rounded-xl border border-[var(--ledger-hairline)] bg-[var(--ledger-recessed)] self-start sm:self-auto">
                <button
                  type="button"
                  onClick={() => setChartMode("daily")}
                  className={cn(
                    "ledger-press min-h-[38px] px-3 rounded-lg text-xs font-semibold transition-colors",
                    activeChartMode === "daily"
                      ? "bg-[var(--brand-accent)] text-white"
                      : "text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
                  )}
                >
                  Harian ({dailyChartData.length})
                </button>
                <button
                  type="button"
                  onClick={() => setChartMode("monthly")}
                  className={cn(
                    "ledger-press min-h-[38px] px-3 rounded-lg text-xs font-semibold transition-colors",
                    activeChartMode === "monthly"
                      ? "bg-[var(--brand-accent)] text-white"
                      : "text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
                  )}
                >
                  Bulanan {data.period.target_year}
                </button>
              </div>
            </div>

            {activeChartMode === "daily" ? (
              dailyChartData.length === 0 ? (
                <div className="h-52 flex items-center justify-center text-xs text-[var(--ledger-muted)]">
                  Belum ada seri harian pada periode {data.period.label}.
                </div>
              ) : (
                <div className="h-60 sm:h-64 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <ComposedChart
                      data={dailyChartData}
                      margin={{ top: 8, right: 8, left: -16, bottom: 0 }}
                    >
                      <CartesianGrid
                        strokeDasharray="3 3"
                        vertical={false}
                        stroke="var(--ledger-hairline)"
                      />
                      <XAxis
                        dataKey="shortDate"
                        stroke="var(--ledger-muted)"
                        fontSize={11}
                        tickLine={false}
                        axisLine={false}
                      />
                      <YAxis
                        stroke="var(--ledger-muted)"
                        fontSize={10}
                        tickLine={false}
                        axisLine={false}
                      />
                      <Tooltip
                        content={({ active, payload }) => {
                          if (!active || !payload || !payload.length) return null;
                          const row = payload[0].payload as (typeof dailyChartData)[number];
                          return (
                            <div className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] p-2.5 shadow-lg text-xs space-y-1">
                              <div className="font-bold text-[var(--ledger-ink)]">
                                {formatDateId(row.opname_date, true)}
                              </div>
                              <div className="grid grid-cols-2 gap-x-4 gap-y-0.5 font-mono tabular-nums text-[11px]">
                                <span className="text-[var(--ledger-muted)]">Masuk:</span>
                                <span className="text-right font-semibold text-[var(--signal-transfer)]">
                                  +{formatOpnameQty(row.in_qty)}
                                </span>
                                <span className="text-[var(--ledger-muted)]">Keluar:</span>
                                <span className="text-right font-bold text-[var(--brand-accent-ink)]">
                                  {formatOpnameQty(row.out_qty)}
                                </span>
                                <span className="text-[var(--ledger-muted)]">Retur:</span>
                                <span className="text-right font-semibold text-[var(--signal-unpaid)]">
                                  {formatOpnameQty(row.return_qty)}
                                </span>
                                <span className="text-[var(--ledger-muted)]">Closing:</span>
                                <span className="text-right font-semibold text-[var(--ledger-ink)]">
                                  {formatOpnameQty(row.closing_qty)}
                                </span>
                                <span className="text-[var(--ledger-muted)]">Selisih:</span>
                                <span className="text-right font-semibold text-[var(--signal-dp)]">
                                  {formatSignedQty(row.net_variance_qty)} ({row.variance_count} item)
                                </span>
                              </div>
                            </div>
                          );
                        }}
                      />
                      <Bar
                        dataKey="in_qty"
                        name="Masuk"
                        fill="#2B547E"
                        fillOpacity={0.35}
                        radius={[3, 3, 0, 0]}
                        barSize={14}
                      />
                      <Bar
                        dataKey="return_qty"
                        name="Retur"
                        fill="#B4232C"
                        radius={[3, 3, 0, 0]}
                        barSize={10}
                      />
                      <Line
                        type="monotone"
                        dataKey="out_qty"
                        name="Keluar"
                        stroke="#0F6B4E"
                        strokeWidth={2.4}
                        dot={{ r: 2.5, fill: "#0F6B4E" }}
                        activeDot={{ r: 4.5 }}
                      />
                    </ComposedChart>
                  </ResponsiveContainer>
                </div>
              )
            ) : (
              <div className="space-y-3">
                <div className="h-60 sm:h-64 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={data.monthly_series}
                      margin={{ top: 8, right: 8, left: -16, bottom: 0 }}
                    >
                      <CartesianGrid
                        strokeDasharray="3 3"
                        vertical={false}
                        stroke="var(--ledger-hairline)"
                      />
                      <XAxis
                        dataKey="label"
                        stroke="var(--ledger-muted)"
                        fontSize={11}
                        tickLine={false}
                        axisLine={false}
                      />
                      <YAxis
                        stroke="var(--ledger-muted)"
                        fontSize={10}
                        tickLine={false}
                        axisLine={false}
                      />
                      <Tooltip
                        content={({ active, payload }) => {
                          if (!active || !payload || !payload.length) return null;
                          const row = payload[0].payload as (typeof data.monthly_series)[number];
                          return (
                            <div className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] p-2.5 shadow-lg text-xs space-y-1">
                              <div className="font-bold text-[var(--ledger-ink)]">
                                {row.full_label} {data.period.target_year} ({row.session_days} hari)
                              </div>
                              <div className="grid grid-cols-2 gap-x-4 gap-y-0.5 font-mono tabular-nums text-[11px]">
                                <span className="text-[var(--ledger-muted)]">Masuk:</span>
                                <span className="text-right font-semibold text-[var(--signal-transfer)]">
                                  +{formatOpnameQty(row.in_qty)}
                                </span>
                                <span className="text-[var(--ledger-muted)]">Keluar:</span>
                                <span className="text-right font-bold text-[var(--brand-accent-ink)]">
                                  {formatOpnameQty(row.out_qty)}
                                </span>
                                <span className="text-[var(--ledger-muted)]">Retur:</span>
                                <span className="text-right font-semibold text-[var(--signal-unpaid)]">
                                  {formatOpnameQty(row.return_qty)}
                                </span>
                                <span className="text-[var(--ledger-muted)]">Selisih Abs:</span>
                                <span className="text-right font-semibold text-[var(--signal-dp)]">
                                  {formatOpnameQty(row.abs_variance_qty)}
                                </span>
                              </div>
                            </div>
                          );
                        }}
                      />
                      <Bar
                        dataKey="in_qty"
                        name="Masuk"
                        fill="#2B547E"
                        fillOpacity={0.45}
                        radius={[3, 3, 0, 0]}
                      />
                      <Bar
                        dataKey="out_qty"
                        name="Keluar"
                        fill="#0F6B4E"
                        radius={[3, 3, 0, 0]}
                      />
                      <Bar
                        dataKey="return_qty"
                        name="Retur"
                        fill="#B4232C"
                        radius={[3, 3, 0, 0]}
                      />
                    </BarChart>
                  </ResponsiveContainer>
                </div>

                {/* Pills bulan cepat untuk langsung lompat ke detail bulan */}
                <div className="flex flex-wrap gap-1.5 pt-1 border-t border-[var(--ledger-hairline)]">
                  {data.monthly_series.map((mItem) => {
                    const isActive =
                      mItem.month >= month && mItem.month <= effectiveMonthEnd;
                    return (
                      <button
                        key={mItem.month}
                        type="button"
                        disabled={mItem.session_days === 0}
                        onClick={() => handleSelectSingleMonth(mItem.month)}
                        className={cn(
                          "ledger-press min-h-[36px] px-2.5 rounded-lg border text-[11px] font-semibold tabular-nums transition-colors disabled:opacity-40",
                          isActive
                            ? "bg-[var(--brand-accent)] border-[var(--brand-accent)] text-white"
                            : "bg-[var(--ledger-canvas)] border-[var(--ledger-hairline)] text-[var(--ledger-ink)] hover:bg-[var(--ledger-recessed)]"
                        )}
                      >
                        {mItem.label} · {formatOpnameQty(mItem.out_qty)}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-4 text-[11px] text-[var(--ledger-muted)] pt-1 border-t border-[var(--ledger-hairline)]">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-[#0F6B4E]" />
                Keluar / Terjual
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-sm bg-[#2B547E]/60" />
                Masuk Etalase
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-sm bg-[#B4232C]" />
                Retur / Rusak
              </span>
            </div>
          </section>

          {/* Rekap Mingguan per Kategori (W1..W5+) */}
          <section className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] overflow-hidden min-w-0">
            <div className="p-3.5 sm:p-4 border-b border-[color:var(--ledger-hairline)] flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div>
                <h3 className="text-sm font-bold text-[var(--ledger-ink)]">
                  Rekap Mingguan per Kategori ({data.period.label})
                </h3>
                <p className="text-[11px] text-[var(--ledger-muted)] mt-0.5">
                  Distribusi volume per minggu kalender (W1 s/d W5+) lengkap dengan porsi kategori dan closing akhir.
                </p>
              </div>

              <div className="inline-flex flex-wrap gap-1 p-1 rounded-xl border border-[var(--ledger-hairline)] bg-[var(--ledger-recessed)] self-start sm:self-auto">
                {(
                  [
                    { key: "out", label: "Keluar" },
                    { key: "in", label: "Masuk" },
                    { key: "return", label: "Retur" },
                    { key: "variance", label: "Selisih Net" },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setWeeklyMetric(tab.key)}
                    className={cn(
                      "ledger-press min-h-[36px] px-2.5 rounded-lg text-xs font-semibold transition-colors",
                      weeklyMetric === tab.key
                        ? "bg-[var(--brand-accent)] text-white"
                        : "text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
                    )}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            {data.weekly_by_category.length === 0 ? (
              <div className="py-8 px-4 text-center text-xs text-[var(--ledger-muted)]">
                Belum ada ringkasan kategori pada periode {data.period.label}.
              </div>
            ) : (
              <>
                {/* Mobile Flat Ledger Rows */}
                <div className="md:hidden divide-y divide-[color:var(--ledger-hairline)]">
                  {data.weekly_by_category.map((row) => {
                    const theme = getStorefrontCategoryTheme(row.category);
                    const wk = getBucketForMetric(row, weeklyMetric);
                    return (
                      <div key={row.category} className="px-3.5 py-2.5 space-y-1.5 text-xs tabular-nums">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span
                              className={cn(
                                "inline-flex items-center px-2 py-0.5 rounded-md border text-[11px] font-bold truncate",
                                theme.badgeClass
                              )}
                            >
                              {row.category}
                            </span>
                            <span className="text-[10px] text-[var(--ledger-muted)] shrink-0">
                              {row.sku_count} SKU
                            </span>
                          </div>
                          <span
                            className={cn(
                              "shrink-0 font-bold",
                              weeklyMetric === "return"
                                ? "text-[var(--signal-unpaid)]"
                                : weeklyMetric === "variance"
                                ? "text-[var(--signal-dp)]"
                                : "text-[var(--brand-accent-ink)]"
                            )}
                          >
                            {weeklyMetric === "variance"
                              ? formatSignedQty(wk.total)
                              : formatOpnameQty(wk.total)}
                          </span>
                        </div>
                        <div className="grid grid-cols-5 gap-1 text-[11px]">
                          {[
                            { lbl: "W1", val: wk.w1 },
                            { lbl: "W2", val: wk.w2 },
                            { lbl: "W3", val: wk.w3 },
                            { lbl: "W4", val: wk.w4 },
                            { lbl: "W5+", val: wk.w5 },
                          ].map((cell) => (
                            <div key={cell.lbl}>
                              <span className="text-[10px] text-[var(--ledger-muted)] block">
                                {cell.lbl}
                              </span>
                              <span className="font-semibold text-[var(--ledger-ink)]">
                                {weeklyMetric === "variance"
                                  ? formatSignedQty(cell.val)
                                  : formatOpnameQty(cell.val)}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Desktop Table */}
                <div className="hidden md:block overflow-x-auto px-3.5 pb-2">
                  <table className="w-full min-w-[640px] text-xs border-collapse tabular-nums">
                    <thead>
                      <tr className="border-b border-[color:var(--ledger-hairline)] text-[var(--ledger-muted)] text-[11px]">
                        <th className="py-2.5 pr-3 text-left font-semibold sticky left-0 bg-[var(--ledger-surface)] z-10">
                          Kategori Etalase
                        </th>
                        <th className="py-2.5 px-2 text-right font-semibold">SKU</th>
                        <th className="py-2.5 px-2 text-right font-semibold">W1</th>
                        <th className="py-2.5 px-2 text-right font-semibold">W2</th>
                        <th className="py-2.5 px-2 text-right font-semibold">W3</th>
                        <th className="py-2.5 px-2 text-right font-semibold">W4</th>
                        <th className="py-2.5 px-2 text-right font-semibold">W5+</th>
                        <th className="py-2.5 px-2 text-right font-bold text-[var(--ledger-ink)]">
                          Total
                        </th>
                        <th className="py-2.5 px-2 text-right font-semibold">Porsi Keluar</th>
                        <th className="py-2.5 pl-2 text-right font-semibold">Closing Akhir</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[color:var(--ledger-hairline)]">
                      {data.weekly_by_category.map((row) => {
                        const theme = getStorefrontCategoryTheme(row.category);
                        const wk = getBucketForMetric(row, weeklyMetric);
                        return (
                          <tr key={row.category} className="hover:bg-[var(--ledger-recessed)]/40">
                            <td className="py-2 pr-3 sticky left-0 bg-[var(--ledger-surface)] z-10">
                              <span
                                className={cn(
                                  "inline-flex items-center px-2 py-0.5 rounded-md border text-[11px] font-bold",
                                  theme.badgeClass
                                )}
                              >
                                {row.category}
                              </span>
                            </td>
                            <td className="py-2 px-2 text-right text-[var(--ledger-muted)]">
                              {row.sku_count}
                            </td>
                            {[wk.w1, wk.w2, wk.w3, wk.w4, wk.w5].map((val, idx) => (
                              <td
                                key={`${row.category}-w-${idx}`}
                                className="py-2 px-2 text-right text-[var(--ledger-muted)]"
                              >
                                {weeklyMetric === "variance"
                                  ? formatSignedQty(val)
                                  : formatOpnameQty(val)}
                              </td>
                            ))}
                            <td
                              className={cn(
                                "py-2 px-2 text-right font-bold",
                                weeklyMetric === "return"
                                  ? "text-[var(--signal-unpaid)]"
                                  : weeklyMetric === "variance"
                                  ? "text-[var(--signal-dp)]"
                                  : "text-[var(--brand-accent-ink)]"
                              )}
                            >
                              {weeklyMetric === "variance"
                                ? formatSignedQty(wk.total)
                                : formatOpnameQty(wk.total)}
                            </td>
                            <td className="py-2 px-2 text-right text-[var(--ledger-muted)]">
                              {row.out_share_pct.toFixed(1)}%
                            </td>
                            <td className="py-2 pl-2 text-right font-semibold text-[var(--ledger-ink)]">
                              {formatOpnameQty(row.closing_end_qty)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </section>

          {/* Analitik Retur & Selisih / Anomali */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            {/* Analitik Retur */}
            <section className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] overflow-hidden min-w-0">
              <div className="p-3.5 sm:p-4 border-b border-[color:var(--ledger-hairline)]">
                <h3 className="text-sm font-bold text-[var(--ledger-ink)] flex items-center gap-2">
                  <RotateCcw className="w-4 h-4 text-[var(--signal-unpaid)]" />
                  <span>Analitik Retur &amp; Produk Rusak</span>
                </h3>
                <p className="text-[11px] text-[var(--ledger-muted)] mt-0.5">
                  Rincian alasan retur dan item dengan volume retur terbanyak selama {data.period.label}.
                </p>
              </div>

              {data.return_analytics.total_return === 0 ? (
                <div className="py-8 px-4 text-center text-xs text-[var(--ledger-muted)]">
                  Nol item retur tercatat pada periode {data.period.label}.
                </div>
              ) : (
                <div className="divide-y divide-[color:var(--ledger-hairline)]">
                  {/* Reason Pills Strip */}
                  <div className="p-3.5 flex flex-wrap gap-1.5 bg-[var(--ledger-canvas)]/50">
                    {data.return_analytics.by_reason.map((rr) => (
                      <div
                        key={rr.reason}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--signal-unpaid-border)] bg-[var(--signal-unpaid-soft)] px-2.5 py-1 text-[11px]"
                      >
                        <span className="font-semibold text-[var(--ledger-ink)]">{rr.reason}</span>
                        <span className="font-mono font-bold text-[var(--signal-unpaid)] tabular-nums">
                          {formatOpnameQty(rr.qty_return)} ({rr.count}x)
                        </span>
                      </div>
                    ))}
                  </div>

                  {/* Top Returned SKUs */}
                  <div className="divide-y divide-[color:var(--ledger-hairline)] max-h-72 overflow-y-auto sheet-scroll-contain">
                    {data.return_analytics.top_skus.map((sku) => {
                      const theme = getStorefrontCategoryTheme(sku.category);
                      return (
                        <div
                          key={`ret-sku-${sku.sku_id}`}
                          className="px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs tabular-nums"
                        >
                          <div className="min-w-0">
                            <p className="font-semibold text-[var(--ledger-ink)] truncate">
                              {sku.name}
                            </p>
                            <div className="flex items-center gap-1.5 mt-0.5">
                              <span
                                className={cn(
                                  "inline-flex px-1.5 py-0.2 rounded border text-[10px] font-semibold",
                                  theme.badgeClass
                                )}
                              >
                                {sku.category}
                              </span>
                              <span className="text-[10px] text-[var(--ledger-muted)]">
                                {sku.return_days} hari kejadian
                              </span>
                            </div>
                          </div>
                          <div className="text-right shrink-0">
                            <span className="font-mono font-bold text-[var(--signal-unpaid)]">
                              {formatOpnameQty(sku.return_qty)} {sku.unit}
                            </span>
                            {data.include_financials &&
                              sku.default_price !== null &&
                              sku.default_price > 0 && (
                                <p className="text-[10px] text-[var(--ledger-muted)]">
                                  {formatRupiah(sku.return_qty * sku.default_price)}
                                </p>
                              )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </section>

            {/* Analitik Selisih & Hari Anomali */}
            <section className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] overflow-hidden min-w-0">
              <div className="p-3.5 sm:p-4 border-b border-[color:var(--ledger-hairline)]">
                <h3 className="text-sm font-bold text-[var(--ledger-ink)] flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-[var(--signal-dp)]" />
                  <span>Top Selisih SKU &amp; Audit Hari</span>
                </h3>
                <p className="text-[11px] text-[var(--ledger-muted)] mt-0.5">
                  Item yang paling sering selisih antara sisa sistem dan hitung fisik, plus sesi harian yang perlu ditinjau.
                </p>
              </div>

              {data.variance_analytics.top_skus.length === 0 &&
              data.variance_analytics.anomaly_days.length === 0 ? (
                <div className="py-8 px-4 text-center text-xs text-[var(--ledger-muted)]">
                  Semua sesi dan item pada periode {data.period.label} cocok 100% tanpa selisih.
                </div>
              ) : (
                <div className="divide-y divide-[color:var(--ledger-hairline)] max-h-96 overflow-y-auto sheet-scroll-contain">
                  {data.variance_analytics.top_skus.slice(0, 8).map((sku) => (
                    <div
                      key={`var-sku-${sku.sku_id}`}
                      className="px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs tabular-nums"
                    >
                      <div className="min-w-0">
                        <p className="font-semibold text-[var(--ledger-ink)] truncate">{sku.name}</p>
                        <p className="text-[10px] text-[var(--ledger-muted)]">
                          {sku.category} · {sku.variance_days} hari berselisih
                        </p>
                      </div>
                      <div className="text-right shrink-0 font-mono">
                        <span className="font-bold text-[var(--signal-dp)]">
                          {formatOpnameQty(sku.abs_variance_qty)} abs
                        </span>
                        <span className="block text-[10px] text-[var(--ledger-muted)]">
                          net {formatSignedQty(sku.net_variance_qty)} {sku.unit}
                        </span>
                      </div>
                    </div>
                  ))}

                  {data.variance_analytics.anomaly_days.length > 0 && (
                    <div className="bg-[var(--ledger-canvas)]/50 px-3.5 py-2 text-[11px] font-bold text-[var(--ledger-muted)] uppercase tracking-wide">
                      Hari dengan Selisih / Retur Tertinggi
                    </div>
                  )}

                  {data.variance_analytics.anomaly_days.slice(0, 8).map((day) => (
                    <div
                      key={`anom-day-${day.opname_date}`}
                      className="px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="inline-flex items-center gap-1 font-bold text-[var(--ledger-ink)]">
                            <Calendar className="w-3.5 h-3.5 text-[var(--brand-accent-ink)] shrink-0" />
                            {formatDateId(day.opname_date, true)}
                          </span>
                          {day.variance_count > 0 && (
                            <Badge
                              variant="outline"
                              className="bg-[var(--signal-dp-soft)] border-[var(--signal-dp-border)] text-[var(--signal-dp)] text-[10px] tabular-nums"
                            >
                              {day.variance_count} selisih ({formatOpnameQty(day.abs_variance_qty)})
                            </Badge>
                          )}
                          {day.return_count > 0 && (
                            <Badge
                              variant="outline"
                              className="bg-[var(--signal-unpaid-soft)] border-[var(--signal-unpaid-border)] text-[var(--signal-unpaid)] text-[10px] tabular-nums"
                            >
                              retur {formatOpnameQty(day.return_qty)}
                            </Badge>
                          )}
                        </div>
                        {day.top_issues.length > 0 && (
                          <p className="text-[11px] text-[var(--ledger-muted)] truncate">
                            {day.top_issues.join(" · ")}
                          </p>
                        )}
                      </div>

                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => onOpenDate(day.opname_date)}
                        className="min-h-[38px] px-2.5 text-xs font-semibold rounded-xl border-[var(--brand-soft-border)] bg-[var(--brand-soft)] text-[var(--brand-soft-ink)] shrink-0"
                      >
                        Buka
                        <ArrowUpRight className="w-3.5 h-3.5 ml-1" />
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>

          {/* Rekap Lengkap per SKU */}
          <section className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] overflow-hidden min-w-0">
            <div className="p-3.5 sm:p-4 border-b border-[color:var(--ledger-hairline)] space-y-2.5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-[var(--ledger-ink)]">
                    Rekap Pergerakan per SKU ({filteredSkus.length} item)
                  </h3>
                  <p className="text-[11px] text-[var(--ledger-muted)] mt-0.5">
                    Urutkan atau cari varian menu untuk membandingkan Masuk, Retur, Keluar, dan Selisih.
                  </p>
                </div>

                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                  <div className="relative min-w-[200px]">
                    <Search className="w-3.5 h-3.5 text-[var(--ledger-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <Input
                      value={skuSearch}
                      onChange={(e) => setSkuSearch(e.target.value)}
                      placeholder="Cari SKU atau kategori..."
                      aria-label="Cari SKU pada rekap"
                      className="h-10 pl-8 rounded-lg text-xs bg-[var(--ledger-canvas)]"
                    />
                  </div>

                  <label htmlFor="opname-sku-sort" className="sr-only">
                    Urutkan SKU berdasarkan
                  </label>
                  <select
                    id="opname-sku-sort"
                    value={skuSort}
                    onChange={(e) => setSkuSort(e.target.value as SkuSortKey)}
                    className="h-10 rounded-lg border border-input bg-[var(--ledger-canvas)] px-2.5 text-xs text-foreground"
                  >
                    <option value="out">Terlaris (Keluar)</option>
                    <option value="in">Masuk Terbanyak</option>
                    <option value="return">Retur Tertinggi</option>
                    <option value="abs_variance">Selisih Terbesar</option>
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { key: "all", label: "Semua SKU" },
                    { key: "active_only", label: "SKU Aktif Saja" },
                    { key: "variance_only", label: "Ada Selisih" },
                    { key: "return_only", label: "Ada Retur" },
                  ] as const
                ).map((chip) => (
                  <button
                    key={chip.key}
                    type="button"
                    aria-pressed={skuFilter === chip.key}
                    onClick={() => setSkuFilter(chip.key)}
                    className={cn(
                      "ledger-press min-h-[36px] px-2.5 rounded-lg border text-[11px] font-semibold transition-colors",
                      skuFilter === chip.key
                        ? "bg-[var(--brand-accent)] border-[var(--brand-accent)] text-white"
                        : "bg-[var(--ledger-canvas)] border-[var(--ledger-hairline)] text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
                    )}
                  >
                    {chip.label}
                  </button>
                ))}
              </div>
            </div>

            {filteredSkus.length === 0 ? (
              <div className="py-8 px-4 text-center text-xs text-[var(--ledger-muted)]">
                Tidak ada SKU yang cocok dengan filter pencarian ini.
              </div>
            ) : (
              <>
                {/* Mobile Flat Ledger List */}
                <div className="md:hidden divide-y divide-[color:var(--ledger-hairline)]">
                  {visibleSkus.map((sku) => {
                    const theme = getStorefrontCategoryTheme(sku.category);
                    return (
                      <div key={`m-sku-${sku.sku_id}`} className="px-3.5 py-2.5 space-y-1.5 text-xs tabular-nums">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="font-semibold text-[var(--ledger-ink)] truncate">
                              {sku.name}
                            </p>
                            <div className="flex flex-wrap items-center gap-1 mt-0.5">
                              <span
                                className={cn(
                                  "inline-flex px-1.5 py-0.2 rounded border text-[10px] font-semibold",
                                  theme.badgeClass
                                )}
                              >
                                {sku.category}
                              </span>
                              {!sku.is_active && (
                                <span className="text-[10px] px-1.5 py-0.2 rounded border border-[var(--ledger-hairline)] bg-[var(--ledger-recessed)] text-[var(--ledger-muted)]">
                                  Arsip
                                </span>
                              )}
                            </div>
                          </div>
                          <span className="shrink-0 font-bold text-[var(--brand-accent-ink)]">
                            {formatOpnameQty(sku.out_qty)} {sku.unit}
                          </span>
                        </div>

                        <div className="grid grid-cols-5 gap-1 text-[11px]">
                          <div>
                            <span className="text-[10px] text-[var(--ledger-muted)] block">Awal</span>
                            <span className="font-semibold">{formatOpnameQty(sku.opening_start_qty)}</span>
                          </div>
                          <div>
                            <span className="text-[10px] text-[var(--ledger-muted)] block">Masuk</span>
                            <span className="font-semibold">+{formatOpnameQty(sku.in_qty)}</span>
                          </div>
                          <div>
                            <span className="text-[10px] text-[var(--ledger-muted)] block">Retur</span>
                            <span className="font-semibold text-[var(--signal-unpaid)]">
                              {formatOpnameQty(sku.return_qty)}
                            </span>
                          </div>
                          <div>
                            <span className="text-[10px] text-[var(--ledger-muted)] block">Close</span>
                            <span className="font-semibold">{formatOpnameQty(sku.closing_end_qty)}</span>
                          </div>
                          <div>
                            <span className="text-[10px] text-[var(--ledger-muted)] block">Selisih</span>
                            <span
                              className={cn(
                                "font-semibold",
                                sku.net_variance_qty !== 0
                                  ? "text-[var(--signal-dp)]"
                                  : "text-[var(--ledger-muted)]"
                              )}
                            >
                              {formatSignedQty(sku.net_variance_qty)}
                            </span>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Desktop Table */}
                <div className="hidden md:block overflow-x-auto px-3.5 pb-2">
                  <table className="w-full min-w-[760px] text-xs border-collapse tabular-nums">
                    <thead>
                      <tr className="border-b border-[color:var(--ledger-hairline)] text-[var(--ledger-muted)] text-[11px]">
                        <th className="py-2.5 pr-3 text-left font-semibold sticky left-0 bg-[var(--ledger-surface)] z-10">
                          Menu / SKU
                        </th>
                        <th className="py-2.5 px-2 text-left font-semibold">Kategori</th>
                        <th className="py-2.5 px-2 text-right font-semibold">Awal</th>
                        <th className="py-2.5 px-2 text-right font-semibold">Masuk</th>
                        <th className="py-2.5 px-2 text-right font-semibold">Retur</th>
                        <th className="py-2.5 px-2 text-right font-bold text-[var(--brand-accent-ink)]">
                          Keluar
                        </th>
                        <th className="py-2.5 px-2 text-right font-semibold">Closing Akhir</th>
                        <th className="py-2.5 px-2 text-right font-semibold">Selisih Net</th>
                        <th className="py-2.5 pl-2 text-right font-semibold">Selisih Abs</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[color:var(--ledger-hairline)]">
                      {visibleSkus.map((sku) => {
                        const theme = getStorefrontCategoryTheme(sku.category);
                        return (
                          <tr key={`d-sku-${sku.sku_id}`} className="hover:bg-[var(--ledger-recessed)]/40">
                            <td className="py-2 pr-3 sticky left-0 bg-[var(--ledger-surface)] z-10">
                              <div className="flex items-center gap-1.5">
                                <span className="font-medium text-[var(--ledger-ink)]">
                                  {sku.name}
                                </span>
                                {!sku.is_active && (
                                  <span className="text-[10px] px-1.5 py-0.2 rounded border border-[var(--ledger-hairline)] bg-[var(--ledger-recessed)] text-[var(--ledger-muted)]">
                                    Arsip
                                  </span>
                                )}
                              </div>
                              <span className="text-[10px] text-[var(--ledger-muted)]">
                                {sku.days_active} hari tercatat · {sku.unit}
                              </span>
                            </td>
                            <td className="py-2 px-2">
                              <span
                                className={cn(
                                  "inline-flex px-2 py-0.5 rounded-md border text-[10px] font-semibold whitespace-nowrap",
                                  theme.badgeClass
                                )}
                              >
                                {sku.category}
                              </span>
                            </td>
                            <td className="py-2 px-2 text-right text-[var(--ledger-muted)]">
                              {formatOpnameQty(sku.opening_start_qty)}
                            </td>
                            <td className="py-2 px-2 text-right text-[var(--ledger-ink)]">
                              +{formatOpnameQty(sku.in_qty)}
                            </td>
                            <td
                              className={cn(
                                "py-2 px-2 text-right",
                                sku.return_qty > 0
                                  ? "font-semibold text-[var(--signal-unpaid)]"
                                  : "text-[var(--ledger-muted)]"
                              )}
                            >
                              {formatOpnameQty(sku.return_qty)}
                            </td>
                            <td className="py-2 px-2 text-right font-bold text-[var(--brand-accent-ink)]">
                              {formatOpnameQty(sku.out_qty)}
                            </td>
                            <td className="py-2 px-2 text-right font-semibold text-[var(--ledger-ink)]">
                              {formatOpnameQty(sku.closing_end_qty)}
                            </td>
                            <td
                              className={cn(
                                "py-2 px-2 text-right font-semibold",
                                sku.net_variance_qty !== 0
                                  ? "text-[var(--signal-dp)]"
                                  : "text-[var(--ledger-muted)]"
                              )}
                            >
                              {formatSignedQty(sku.net_variance_qty)}
                            </td>
                            <td
                              className={cn(
                                "py-2 pl-2 text-right font-semibold",
                                sku.abs_variance_qty > 0
                                  ? "text-[var(--signal-dp)]"
                                  : "text-[var(--ledger-muted)]"
                              )}
                            >
                              {formatOpnameQty(sku.abs_variance_qty)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {filteredSkus.length > 25 && (
                  <div className="px-3.5 py-2.5 border-t border-[color:var(--ledger-hairline)] flex items-center justify-between gap-2 text-xs">
                    <span className="text-[var(--ledger-muted)]">
                      Menampilkan {visibleSkus.length} dari {filteredSkus.length} SKU
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setShowAllSkus((v) => !v)}
                      className="min-h-[38px] px-3 text-xs font-semibold"
                    >
                      {showAllSkus ? "Tampilkan Ringkas (25)" : `Tampilkan Semua (${filteredSkus.length})`}
                    </Button>
                  </div>
                )}
              </>
            )}
          </section>
        </>
      )}
    </div>
  );
};
