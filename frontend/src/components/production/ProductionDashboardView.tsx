import React, { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { exportProductionDashboardCsv, getProductionDashboard } from "@/lib/api";
import type { ProductionWeeklyRow } from "@/types";
import { formatRupiah } from "@/lib/formatters";
import { formatQty, getStreamLabel } from "./productionUtils";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import {
  AlertCircle,
  AlertTriangle,
  BarChart3,
  Download,
  Loader2,
  Package,
  RefreshCw,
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

interface ProductionDashboardViewProps {
  defaultMonth: number;
  defaultYear: number;
}

function WeeklyTableBlock({
  title,
  subtitle,
  rows,
  emptyText,
}: {
  title: string;
  subtitle: string;
  rows: ProductionWeeklyRow[];
  emptyText: string;
}) {
  return (
    <Card className="border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)]">
      <CardHeader className="p-3.5 pb-2">
        <CardTitle className="text-sm font-bold text-[var(--ledger-ink)]">{title}</CardTitle>
        <p className="text-[11px] text-[var(--ledger-muted)]">{subtitle}</p>
      </CardHeader>
      <CardContent className="p-3.5 pt-1">
        {rows.length === 0 ? (
          <div className="py-6 text-center text-xs text-[var(--ledger-muted)] border border-dashed border-[color:var(--ledger-hairline)] rounded-lg">
            {emptyText}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs border-collapse tabular-nums">
              <thead>
                <tr className="border-b border-[color:var(--ledger-hairline)] text-[var(--ledger-muted)] text-[11px]">
                  <th className="py-2 pr-3 text-left font-semibold">Kategori / Varian</th>
                  <th className="py-2 px-2 text-right font-semibold">W1</th>
                  <th className="py-2 px-2 text-right font-semibold">W2</th>
                  <th className="py-2 px-2 text-right font-semibold">W3</th>
                  <th className="py-2 px-2 text-right font-semibold">W4</th>
                  <th className="py-2 px-2 text-right font-semibold">W5+</th>
                  <th className="py-2 pl-2 text-right font-bold text-[var(--ledger-ink)]">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[color:var(--ledger-hairline)]">
                {rows.map((r) => (
                  <tr key={r.label} className="hover:bg-[var(--ledger-recessed)]/60">
                    <td className="py-2 pr-3 font-medium text-[var(--ledger-ink)]">{r.label}</td>
                    <td className="py-2 px-2 text-right text-[var(--ledger-muted)]">{formatQty(r.w1)}</td>
                    <td className="py-2 px-2 text-right text-[var(--ledger-muted)]">{formatQty(r.w2)}</td>
                    <td className="py-2 px-2 text-right text-[var(--ledger-muted)]">{formatQty(r.w3)}</td>
                    <td className="py-2 px-2 text-right text-[var(--ledger-muted)]">{formatQty(r.w4)}</td>
                    <td className="py-2 px-2 text-right text-[var(--ledger-muted)]">{formatQty(r.w5)}</td>
                    <td className="py-2 pl-2 text-right font-bold text-[var(--ledger-ink)]">{formatQty(r.total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export const ProductionDashboardView: React.FC<ProductionDashboardViewProps> = ({
  defaultMonth,
  defaultYear,
}) => {
  const [month, setMonth] = useState<number>(defaultMonth || new Date().getMonth() + 1);
  const [year, setYear] = useState<number>(defaultYear || new Date().getFullYear());
  const [streamFilter, setStreamFilter] = useState<string>("all");
  const [isExporting, setIsExporting] = useState(false);

  const curYear = new Date().getFullYear();
  const yearOptions = [curYear - 2, curYear - 1, curYear, curYear + 1];

  const {
    data,
    isLoading,
    isError,
    refetch,
    isFetching,
  } = useQuery({
    queryKey: ["production-dashboard", year, month, streamFilter],
    queryFn: () =>
      getProductionDashboard({
        year,
        month,
        month_end: month,
        stream_type: streamFilter !== "all" ? streamFilter : undefined,
      }),
  });

  const handleExport = async () => {
    setIsExporting(true);
    try {
      await exportProductionDashboardCsv({
        year,
        month,
        month_end: month,
        stream_type: streamFilter !== "all" ? streamFilter : undefined,
      });
      toast.success("CSV laporan produksi berhasil diunduh.");
    } catch (err: any) {
      toast.error(err?.response?.data?.detail || "Gagal mengunduh CSV produksi.");
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Filter Bar */}
      <Card className="border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)]">
        <CardContent className="p-3.5 flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="prod-dash-month" className="sr-only">
              Bulan laporan
            </label>
            <select
              id="prod-dash-month"
              value={month}
              onChange={(e) => setMonth(Number(e.target.value))}
              className="h-11 rounded-md border border-input bg-background px-3 text-xs text-foreground"
            >
              {MONTHS_ID.map((mName, idx) => (
                <option key={mName} value={idx + 1}>
                  {mName}
                </option>
              ))}
            </select>

            <label htmlFor="prod-dash-year" className="sr-only">
              Tahun laporan
            </label>
            <select
              id="prod-dash-year"
              value={year}
              onChange={(e) => setYear(Number(e.target.value))}
              className="h-11 rounded-md border border-input bg-background px-3 text-xs text-foreground tabular-nums"
            >
              {yearOptions.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>

            <label htmlFor="prod-dash-stream" className="sr-only">
              Filter stream produksi
            </label>
            <select
              id="prod-dash-stream"
              value={streamFilter}
              onChange={(e) => setStreamFilter(e.target.value)}
              className="h-11 rounded-md border border-input bg-background px-3 text-xs text-foreground"
            >
              <option value="all">Semua Stream Produksi</option>
              <option value="cake_ready">Cake Ready</option>
              <option value="custom">Custom Cake</option>
              <option value="cake_stock">Cake Stock (Base)</option>
              <option value="batch_pastry">Dessert Box, Brownies &amp; Cookies</option>
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isFetching}
              onClick={() => refetch()}
              className="h-11 px-3 text-xs gap-1.5"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isFetching ? "animate-spin" : ""}`} />
              <span>Segarkan</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isExporting || isLoading}
              onClick={handleExport}
              className="h-11 px-3 text-xs font-semibold gap-1.5"
            >
              {isExporting ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5" />
              )}
              <span>Export CSV</span>
            </Button>
          </div>
        </CardContent>
      </Card>

      {isLoading ? (
        <Card className="border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)]">
          <CardContent className="py-12 flex flex-col items-center justify-center gap-2 text-xs text-[var(--ledger-muted)]">
            <Loader2 className="w-5 h-5 animate-spin text-blue-600" />
            <span>Menghitung rekap mingguan, reject, POS &amp; pemakaian bahan...</span>
          </CardContent>
        </Card>
      ) : isError || !data ? (
        <Card className="border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)]">
          <CardContent className="py-10 text-center space-y-2.5 text-xs">
            <AlertCircle className="w-6 h-6 text-rose-600 mx-auto" />
            <p className="font-semibold text-[var(--ledger-ink)]">Gagal memuat dashboard produksi.</p>
            <Button type="button" variant="outline" size="sm" onClick={() => refetch()}>
              Coba Lagi
            </Button>
          </CardContent>
        </Card>
      ) : (
        <>
          {/* KPI Summary Cards */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Card className="border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)]">
              <CardContent className="p-3.5">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ledger-muted)]">
                  Total Layak Jual
                </div>
                <div className="mt-1 text-xl font-bold text-[var(--ledger-ink)] tabular-nums">
                  {formatQty(data.summary.total_good)} unit
                </div>
                <div className="text-[11px] text-[var(--ledger-muted)] tabular-nums mt-0.5">
                  {data.summary.active_production_days} hari aktif produksi
                </div>
              </CardContent>
            </Card>

            <Card className="border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)]">
              <CardContent className="p-3.5">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ledger-muted)]">
                  Total Reject &amp; Tingkat Susut
                </div>
                <div className="mt-1 text-xl font-bold text-rose-700 dark:text-rose-300 tabular-nums">
                  {formatQty(data.summary.total_reject)} ({data.summary.reject_rate_pct.toFixed(1)}%)
                </div>
                {data.include_financials && data.summary.estimated_reject_hpp_loss !== null ? (
                  <div className="text-[11px] text-[var(--ledger-muted)] tabular-nums mt-0.5">
                    Estimasi HPP hilang: {formatRupiah(data.summary.estimated_reject_hpp_loss)}
                  </div>
                ) : (
                  <div className="text-[11px] text-[var(--ledger-muted)] mt-0.5">
                    Total diproses: {formatQty(data.summary.total_processed)}
                  </div>
                )}
              </CardContent>
            </Card>

            <Card className="border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)]">
              <CardContent className="p-3.5">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ledger-muted)]">
                  Kue Dekor (Ready + Custom)
                </div>
                <div className="mt-1 text-xl font-bold text-[var(--ledger-ink)] tabular-nums">
                  {formatQty(
                    (data.summary.by_stream.cake_ready?.good || 0) +
                      (data.summary.by_stream.custom?.good || 0)
                  )}{" "}
                  kue
                </div>
                <div className="text-[11px] text-[var(--ledger-muted)] tabular-nums mt-0.5">
                  Bake Base: {formatQty(data.summary.by_stream.cake_stock?.good || 0)} pcs
                </div>
              </CardContent>
            </Card>

            <Card className="border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)]">
              <CardContent className="p-3.5">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ledger-muted)]">
                  Entri Defisit Base Cake
                </div>
                <div
                  className={`mt-1 text-xl font-bold tabular-nums ${
                    data.summary.deficit_entry_count > 0
                      ? "text-rose-700 dark:text-rose-300"
                      : "text-emerald-800 dark:text-emerald-200"
                  }`}
                >
                  {data.summary.deficit_entry_count} baris
                </div>
                <div className="text-[11px] text-[var(--ledger-muted)] mt-0.5">
                  Periode {data.period.label}
                </div>
              </CardContent>
            </Card>
          </div>

          {data.summary.total_processed === 0 && (
            <Card className="border-dashed border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)]">
              <CardContent className="py-10 text-center space-y-1.5 text-xs text-[var(--ledger-muted)]">
                <BarChart3 className="w-6 h-6 mx-auto text-[var(--ledger-muted)]" />
                <p className="font-semibold text-[var(--ledger-ink)]">
                  Belum ada catatan produksi pada periode {data.period.label}.
                </p>
                <p>Mulai catat hasil baking atau dekor di sub-tab Input Produksi.</p>
              </CardContent>
            </Card>
          )}

          {/* 4 Weekly Breakdown Tables */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            <WeeklyTableBlock
              title="1. Cake Ready + Custom per Rasa (Mingguan)"
              subtitle="Volume kue layak jual gabungan stream Cake Ready dan Custom berdasarkan varian rasa."
              rows={data.weekly_tables.cake_ready_plus_custom_by_flavor}
              emptyText="Belum ada produksi Cake Ready atau Custom pada periode ini."
            />
            <WeeklyTableBlock
              title="2. Cake Ready per Jenis Kue (Mingguan)"
              subtitle="Performa output kategori Bogel, Whole Round 12/14/16/18/20 cm, Bento, Mini Cake."
              rows={data.weekly_tables.cake_ready_by_type}
              emptyText="Belum ada produksi Cake Ready pada periode ini."
            />
            <WeeklyTableBlock
              title="3. Cake Stock (Base Sponge) per Rasa (Mingguan)"
              subtitle="Volume base sponge hasil baking yang masuk ke persediaan setengah jadi."
              rows={data.weekly_tables.cake_stock_by_flavor}
              emptyText="Belum ada produksi Cake Stock pada periode ini."
            />
            <WeeklyTableBlock
              title="4. Dessert Box, Brownies &amp; Cookies per Kategori"
              subtitle="Volume produksi produk slice, brownies, cookies, roll cake, dan pastry."
              rows={data.weekly_tables.batch_pastry_by_category}
              emptyText="Belum ada produksi batch pastry pada periode ini."
            />
          </div>

          {/* Reject Analytics & POS Comparison */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            <Card className="border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)]">
              <CardHeader className="p-3.5 pb-2">
                <CardTitle className="text-sm font-bold text-[var(--ledger-ink)] flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400" />
                  <span>Analitik Reject / Gagal Produksi</span>
                </CardTitle>
                <p className="text-[11px] text-[var(--ledger-muted)]">
                  Ringkasan penyebab reject selama {data.period.label}.
                </p>
              </CardHeader>
              <CardContent className="p-3.5 pt-1">
                {data.reject_analytics.by_reason.length === 0 ? (
                  <div className="py-6 text-center text-xs text-[var(--ledger-muted)] border border-dashed border-[color:var(--ledger-hairline)] rounded-lg">
                    Nol produk reject tercatat pada periode ini.
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs border-collapse tabular-nums">
                      <thead>
                        <tr className="border-b border-[color:var(--ledger-hairline)] text-[var(--ledger-muted)] text-[11px]">
                          <th className="py-2 pr-3 text-left font-semibold">Alasan Reject</th>
                          <th className="py-2 px-2 text-right font-semibold">Kejadian</th>
                          <th className="py-2 px-2 text-right font-semibold">Qty Reject</th>
                          {data.include_financials && (
                            <th className="py-2 pl-2 text-right font-semibold">Rugi HPP</th>
                          )}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[color:var(--ledger-hairline)]">
                        {data.reject_analytics.by_reason.map((rr) => (
                          <tr key={rr.reason}>
                            <td className="py-2 pr-3 font-medium text-[var(--ledger-ink)]">
                              {rr.reason}
                            </td>
                            <td className="py-2 px-2 text-right text-[var(--ledger-muted)]">
                              {rr.count}x
                            </td>
                            <td className="py-2 px-2 text-right font-bold text-rose-700 dark:text-rose-300">
                              {formatQty(rr.qty_reject)}
                            </td>
                            {data.include_financials && (
                              <td className="py-2 pl-2 text-right text-[var(--ledger-ink)]">
                                {rr.hpp_loss !== null ? formatRupiah(rr.hpp_loss) : "-"}
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </CardContent>
            </Card>

            <Card className="border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)]">
              <CardHeader className="p-3.5 pb-2">
                <CardTitle className="text-sm font-bold text-[var(--ledger-ink)]">
                  Komparasi Produksi vs Penjualan POS
                </CardTitle>
                <p className="text-[11px] text-[var(--ledger-muted)]">
                  Bandingkan qty layak jual dapur terhadap qty terjual di kasir (IncomingTransactionItem).
                </p>
              </CardHeader>
              <CardContent className="p-3.5 pt-1">
                {data.pos_comparison.length === 0 ? (
                  <div className="py-6 text-center text-xs text-[var(--ledger-muted)] border border-dashed border-[color:var(--ledger-hairline)] rounded-lg">
                    Belum ada produk siap jual untuk dibandingkan dengan POS.
                  </div>
                ) : (
                  <div className="max-h-72 overflow-y-auto overflow-x-auto">
                    <table className="w-full text-xs border-collapse tabular-nums">
                      <thead>
                        <tr className="border-b border-[color:var(--ledger-hairline)] text-[var(--ledger-muted)] text-[11px]">
                          <th className="py-2 pr-3 text-left font-semibold">Produk</th>
                          <th className="py-2 px-2 text-right font-semibold">Produksi</th>
                          <th className="py-2 px-2 text-right font-semibold">POS</th>
                          <th className="py-2 pl-2 text-right font-semibold">Selisih</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[color:var(--ledger-hairline)]">
                        {data.pos_comparison.slice(0, 30).map((row) => (
                          <tr key={`${row.stream_type}-${row.product_name}`}>
                            <td className="py-2 pr-3">
                              <div className="font-medium text-[var(--ledger-ink)]">{row.product_name}</div>
                              <div className="text-[10px] text-[var(--ledger-muted)]">
                                {getStreamLabel(row.stream_type)}
                              </div>
                            </td>
                            <td className="py-2 px-2 text-right">{formatQty(row.qty_produced_good)}</td>
                            <td className="py-2 px-2 text-right">{formatQty(row.qty_sold_pos)}</td>
                            <td className="py-2 pl-2 text-right font-semibold">
                              <Badge
                                variant="outline"
                                className={
                                  row.variance_qty === 0
                                    ? "bg-emerald-100 text-emerald-900 border-emerald-300 dark:bg-emerald-950/60 dark:text-emerald-200"
                                    : row.variance_qty > 0
                                    ? "bg-blue-100 text-blue-900 border-blue-300 dark:bg-blue-950/60 dark:text-blue-200"
                                    : "bg-amber-100 text-amber-900 border-amber-300 dark:bg-amber-950/60 dark:text-amber-200"
                                }
                              >
                                {row.variance_qty > 0 ? "+" : ""}
                                {formatQty(row.variance_qty)}
                              </Badge>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </CardContent>
            </Card>
          </div>

          {/* Theoretical Raw Material Usage */}
          <Card className="border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)]">
            <CardHeader className="p-3.5 pb-2">
              <CardTitle className="text-sm font-bold text-[var(--ledger-ink)] flex items-center gap-2">
                <Package className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                <span>Estimasi Pemakaian Bahan Baku &amp; Kemasan (Teoritis BOM)</span>
              </CardTitle>
              <p className="text-[11px] text-[var(--ledger-muted)]">
                Dihitung dari resep aktif (qty bagus + reject) tanpa double-counting antar stream Cake Stock dan Cake Ready.
              </p>
            </CardHeader>
            <CardContent className="p-3.5 pt-1">
              {data.theoretical_materials.length === 0 ? (
                <div className="py-6 text-center text-xs text-[var(--ledger-muted)] border border-dashed border-[color:var(--ledger-hairline)] rounded-lg">
                  Belum ada pemakaian bahan teoritis yang terhubung dengan resep BOM pada periode ini.
                </div>
              ) : (
                <div className="max-h-80 overflow-y-auto overflow-x-auto">
                  <table className="w-full text-xs border-collapse tabular-nums">
                    <thead>
                      <tr className="border-b border-[color:var(--ledger-hairline)] text-[var(--ledger-muted)] text-[11px]">
                        <th className="py-2 pr-3 text-left font-semibold">Bahan / Kemasan</th>
                        <th className="py-2 px-2 text-left font-semibold">Kategori</th>
                        <th className="py-2 px-2 text-right font-semibold">Pakai Teoritis</th>
                        <th className="py-2 px-2 text-right font-semibold">Beli Aktual (Unit Resep)</th>
                        {data.include_financials && (
                          <th className="py-2 pl-2 text-right font-semibold">Total Belanja Aktual</th>
                        )}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[color:var(--ledger-hairline)]">
                      {data.theoretical_materials.map((mat) => (
                        <tr key={mat.master_item_id}>
                          <td className="py-2 pr-3 font-medium text-[var(--ledger-ink)]">
                            {mat.item_name}
                          </td>
                          <td className="py-2 px-2 text-[var(--ledger-muted)]">{mat.category}</td>
                          <td className="py-2 px-2 text-right font-bold text-[var(--ledger-ink)]">
                            {formatQty(mat.theoretical_qty)} {mat.recipe_unit}
                          </td>
                          <td className="py-2 px-2 text-right text-[var(--ledger-muted)]">
                            {formatQty(mat.actual_purchased_qty)} {mat.recipe_unit}
                          </td>
                          {data.include_financials && (
                            <td className="py-2 pl-2 text-right font-semibold text-[var(--ledger-ink)]">
                              {mat.actual_purchased_spend !== null
                                ? formatRupiah(mat.actual_purchased_spend)
                                : "-"}
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
};
