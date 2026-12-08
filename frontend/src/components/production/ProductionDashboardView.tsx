import React, { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { exportProductionDashboardCsv, getProductionDashboard } from "@/lib/api";
import type { ProductionWeeklyRow } from "@/types";
import { formatRupiah } from "@/lib/formatters";
import { formatQty, getStreamLabel } from "./productionUtils";
import { cn } from "@/lib/utils";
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
    <section className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] overflow-hidden min-w-0">
      <div className="p-3.5 sm:p-4 border-b border-[color:var(--ledger-hairline)]">
        <h3 className="text-sm font-bold text-[var(--ledger-ink)]">{title}</h3>
        <p className="text-[11px] text-[var(--ledger-muted)] mt-0.5">{subtitle}</p>
      </div>

      {rows.length === 0 ? (
        <div className="py-8 px-4 text-center text-xs text-[var(--ledger-muted)]">
          {emptyText}
        </div>
      ) : (
        <>
          {/* Mobile Flat Ledger Rows (0 nested cards inside) */}
          <div className="md:hidden divide-y divide-[color:var(--ledger-hairline)]">
            {rows.map((r) => (
              <div key={r.label} className="px-3.5 py-2.5 space-y-1.5 text-xs tabular-nums">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[var(--ledger-ink)] truncate">
                    {r.label}
                  </span>
                  <span className="shrink-0 font-bold text-[var(--brand-accent-ink)]">
                    Total {formatQty(r.total)}
                  </span>
                </div>
                <div className="grid grid-cols-5 gap-1 text-[11px]">
                  {[
                    { wk: "W1", val: r.w1 },
                    { wk: "W2", val: r.w2 },
                    { wk: "W3", val: r.w3 },
                    { wk: "W4", val: r.w4 },
                    { wk: "W5+", val: r.w5 },
                  ].map((cell) => (
                    <div key={cell.wk}>
                      <span className="text-[10px] text-[var(--ledger-muted)] block">{cell.wk}</span>
                      <span className="font-semibold text-[var(--ledger-ink)]">{formatQty(cell.val)}</span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>

          {/* Tablet / Desktop Table */}
          <div className="hidden md:block overflow-x-auto px-3.5 pb-2">
            <table className="w-full min-w-[440px] text-xs border-collapse tabular-nums">
              <thead>
                <tr className="border-b border-[color:var(--ledger-hairline)] text-[var(--ledger-muted)] text-[11px]">
                  <th className="py-2.5 pr-3 text-left font-semibold sticky left-0 bg-[var(--ledger-surface)] z-10">
                    Kategori / Varian
                  </th>
                  <th className="py-2.5 px-2 text-right font-semibold">W1</th>
                  <th className="py-2.5 px-2 text-right font-semibold">W2</th>
                  <th className="py-2.5 px-2 text-right font-semibold">W3</th>
                  <th className="py-2.5 px-2 text-right font-semibold">W4</th>
                  <th className="py-2.5 px-2 text-right font-semibold">W5+</th>
                  <th className="py-2.5 pl-2 text-right font-bold text-[var(--ledger-ink)]">Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[color:var(--ledger-hairline)]">
                {rows.map((r) => (
                  <tr key={r.label} className="hover:bg-[var(--ledger-recessed)]/40">
                    <td className="py-2 pr-3 font-medium text-[var(--ledger-ink)] sticky left-0 bg-[var(--ledger-surface)] z-10">
                      {r.label}
                    </td>
                    <td className="py-2 px-2 text-right text-[var(--ledger-muted)]">{formatQty(r.w1)}</td>
                    <td className="py-2 px-2 text-right text-[var(--ledger-muted)]">{formatQty(r.w2)}</td>
                    <td className="py-2 px-2 text-right text-[var(--ledger-muted)]">{formatQty(r.w3)}</td>
                    <td className="py-2 px-2 text-right text-[var(--ledger-muted)]">{formatQty(r.w4)}</td>
                    <td className="py-2 px-2 text-right text-[var(--ledger-muted)]">{formatQty(r.w5)}</td>
                    <td className="py-2 pl-2 text-right font-bold text-[var(--brand-accent-ink)]">
                      {formatQty(r.total)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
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
      toast.success("CSV laporan produksi diunduh.");
    } catch (err: any) {
      toast.error(err?.response?.data?.detail || "Gagal mengunduh CSV produksi.");
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Flat Filter Controls directly on canvas */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
        <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2">
          <label htmlFor="prod-dash-month" className="sr-only">
            Bulan laporan
          </label>
          <select
            id="prod-dash-month"
            value={month}
            onChange={(e) => setMonth(Number(e.target.value))}
            className="h-11 rounded-md border border-input bg-[var(--ledger-surface)] px-3 text-xs text-foreground"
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
            className="h-11 rounded-md border border-input bg-[var(--ledger-surface)] px-3 text-xs text-foreground tabular-nums"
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
            className="col-span-2 sm:col-span-1 h-11 rounded-md border border-input bg-[var(--ledger-surface)] px-3 text-xs text-foreground"
          >
            <option value="all">Semua Stream Produksi</option>
            <option value="cake_ready">Cake Ready</option>
            <option value="custom">Custom Cake</option>
            <option value="cake_stock">Cake Stock (Base)</option>
            <option value="batch_pastry">Dessert Box, Brownies &amp; Cookies</option>
          </select>
        </div>

        <div className="grid grid-cols-2 sm:flex items-center gap-2">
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

      {isLoading ? (
        <div className="space-y-4" aria-busy="true">
          <div className="h-[88px] rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] animate-pulse" />
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            <div className="h-[240px] rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] animate-pulse" />
            <div className="h-[240px] rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] animate-pulse" />
          </div>
        </div>
      ) : isError || !data ? (
        <div className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] py-10 text-center space-y-2.5 text-xs">
          <AlertCircle className="w-6 h-6 text-[var(--signal-unpaid)] mx-auto" />
          <p className="font-semibold text-[var(--ledger-ink)]">Gagal memuat dashboard produksi.</p>
          <Button type="button" variant="outline" onClick={() => refetch()} className="h-11">
            Coba Lagi
          </Button>
        </div>
      ) : (
        <>
          {/* Hairline Editorial KPI Strip */}
          <div className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] overflow-hidden grid grid-cols-2 lg:grid-cols-4 divide-x divide-y lg:divide-y-0 divide-[color:var(--ledger-hairline)]">
            <div className="px-3.5 py-3">
              <div className="text-[11px] font-semibold text-[var(--ledger-muted)] truncate">
                Total Layak Jual
              </div>
              <div className="mt-1 text-lg sm:text-xl font-bold text-[var(--brand-accent-ink)] tabular-nums">
                {formatQty(data.summary.total_good)} unit
              </div>
              <div className="text-[11px] text-[var(--ledger-muted)] tabular-nums mt-0.5">
                {data.summary.active_production_days} hari aktif
              </div>
            </div>

            <div className="px-3.5 py-3">
              <div className="text-[11px] font-semibold text-[var(--ledger-muted)] truncate">
                Reject &amp; Tingkat Susut
              </div>
              <div className="mt-1 text-lg sm:text-xl font-bold text-[var(--signal-unpaid)] tabular-nums">
                {formatQty(data.summary.total_reject)} ({data.summary.reject_rate_pct.toFixed(1)}%)
              </div>
              {data.include_financials && data.summary.estimated_reject_hpp_loss !== null ? (
                <div className="text-[11px] text-[var(--ledger-muted)] tabular-nums mt-0.5 truncate">
                  Rugi HPP: {formatRupiah(data.summary.estimated_reject_hpp_loss)}
                </div>
              ) : (
                <div className="text-[11px] text-[var(--ledger-muted)] tabular-nums mt-0.5">
                  Diproses: {formatQty(data.summary.total_processed)}
                </div>
              )}
            </div>

            <div className="px-3.5 py-3">
              <div className="text-[11px] font-semibold text-[var(--ledger-muted)] truncate">
                Kue Dekor (Ready + Custom)
              </div>
              <div className="mt-1 text-lg sm:text-xl font-bold text-[var(--ledger-ink)] tabular-nums">
                {formatQty(
                  (data.summary.by_stream.cake_ready?.good || 0) +
                    (data.summary.by_stream.custom?.good || 0)
                )}{" "}
                kue
              </div>
              <div className="text-[11px] text-[var(--ledger-muted)] tabular-nums mt-0.5">
                Bake Base: {formatQty(data.summary.by_stream.cake_stock?.good || 0)} pcs
              </div>
            </div>

            <div className="px-3.5 py-3">
              <div className="text-[11px] font-semibold text-[var(--ledger-muted)] truncate">
                Entri Defisit Base
              </div>
              <div
                className={cn(
                  "mt-1 text-lg sm:text-xl font-bold tabular-nums",
                  data.summary.deficit_entry_count > 0
                    ? "text-[var(--signal-unpaid)]"
                    : "text-[var(--brand-accent-ink)]"
                )}
              >
                {data.summary.deficit_entry_count} baris
              </div>
              <div className="text-[11px] text-[var(--ledger-muted)] mt-0.5 truncate">
                {data.period.label}
              </div>
            </div>
          </div>

          {data.summary.total_processed === 0 && (
            <div className="rounded-xl border border-dashed border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)]/50 py-10 px-4 text-center space-y-1.5 text-xs text-[var(--ledger-muted)]">
              <BarChart3 className="w-6 h-6 mx-auto text-[var(--ledger-muted)]" />
              <p className="font-semibold text-[var(--ledger-ink)]">
                Belum ada catatan produksi pada periode {data.period.label}.
              </p>
              <p>Mulai catat hasil baking atau dekorasi di tab Input Produksi.</p>
            </div>
          )}

          {/* 4 Weekly Breakdown Sheets */}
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
            <section className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] overflow-hidden min-w-0">
              <div className="p-3.5 sm:p-4 border-b border-[color:var(--ledger-hairline)]">
                <h3 className="text-sm font-bold text-[var(--ledger-ink)] flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-[var(--signal-unpaid)]" />
                  <span>Analitik Reject / Gagal Produksi</span>
                </h3>
                <p className="text-[11px] text-[var(--ledger-muted)] mt-0.5">
                  Ringkasan penyebab reject selama {data.period.label}.
                </p>
              </div>
              {data.reject_analytics.by_reason.length === 0 ? (
                <div className="py-8 px-4 text-center text-xs text-[var(--ledger-muted)]">
                  Nol produk reject tercatat pada periode ini.
                </div>
              ) : (
                <>
                  <div className="md:hidden divide-y divide-[color:var(--ledger-hairline)]">
                    {data.reject_analytics.by_reason.map((rr) => (
                      <div
                        key={rr.reason}
                        className="px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs tabular-nums"
                      >
                        <div>
                          <div className="font-semibold text-[var(--ledger-ink)]">{rr.reason}</div>
                          <div className="text-[11px] text-[var(--ledger-muted)]">{rr.count} kejadian</div>
                        </div>
                        <div className="text-right">
                          <div className="font-bold text-[var(--signal-unpaid)]">
                            {formatQty(rr.qty_reject)} unit
                          </div>
                          {data.include_financials && rr.hpp_loss !== null && (
                            <div className="text-[11px] text-[var(--ledger-muted)]">
                              {formatRupiah(rr.hpp_loss)}
                            </div>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="hidden md:block overflow-x-auto px-3.5 pb-2">
                    <table className="w-full text-xs border-collapse tabular-nums">
                      <thead>
                        <tr className="border-b border-[color:var(--ledger-hairline)] text-[var(--ledger-muted)] text-[11px]">
                          <th className="py-2.5 pr-3 text-left font-semibold">Alasan Reject</th>
                          <th className="py-2.5 px-2 text-right font-semibold">Kejadian</th>
                          <th className="py-2.5 px-2 text-right font-semibold">Qty Reject</th>
                          {data.include_financials && (
                            <th className="py-2.5 pl-2 text-right font-semibold">Rugi HPP</th>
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
                            <td className="py-2 px-2 text-right font-bold text-[var(--signal-unpaid)]">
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
                </>
              )}
            </section>

            <section className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] overflow-hidden min-w-0">
              <div className="p-3.5 sm:p-4 border-b border-[color:var(--ledger-hairline)]">
                <h3 className="text-sm font-bold text-[var(--ledger-ink)]">
                  Komparasi Produksi vs Penjualan POS
                </h3>
                <p className="text-[11px] text-[var(--ledger-muted)] mt-0.5">
                  Bandingkan qty layak jual dapur terhadap qty terjual di kasir (IncomingTransactionItem).
                </p>
              </div>
              {data.pos_comparison.length === 0 ? (
                <div className="py-8 px-4 text-center text-xs text-[var(--ledger-muted)]">
                  Belum ada produk siap jual untuk dibandingkan dengan POS.
                </div>
              ) : (
                <>
                  <div className="md:hidden divide-y divide-[color:var(--ledger-hairline)] max-h-80 overflow-y-auto sheet-scroll-contain">
                    {data.pos_comparison.slice(0, 30).map((row) => (
                      <div
                        key={`${row.stream_type}-${row.product_name}`}
                        className="px-3.5 py-2.5 space-y-1 text-xs tabular-nums"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="font-semibold text-[var(--ledger-ink)] truncate">
                              {row.product_name}
                            </div>
                            <div className="text-[10px] text-[var(--ledger-muted)]">
                              {getStreamLabel(row.stream_type)}
                            </div>
                          </div>
                          <Badge
                            variant="outline"
                            className={
                              row.variance_qty === 0
                                ? "bg-[var(--signal-cleared-soft)] text-[var(--brand-soft-ink)] border-[color:var(--signal-cleared-border)]"
                                : row.variance_qty > 0
                                ? "bg-[var(--signal-transfer-soft)] text-[var(--signal-transfer)] border-[color:var(--signal-transfer-border)]"
                                : "bg-[var(--signal-dp-soft)] text-[var(--signal-dp)] border-[color:var(--signal-dp-border)]"
                            }
                          >
                            {row.variance_qty > 0 ? "+" : ""}
                            {formatQty(row.variance_qty)}
                          </Badge>
                        </div>
                        <div className="flex items-center gap-4 text-[11px] text-[var(--ledger-muted)]">
                          <span>Produksi: <strong className="text-[var(--ledger-ink)]">{formatQty(row.qty_produced_good)}</strong></span>
                          <span>POS: <strong className="text-[var(--ledger-ink)]">{formatQty(row.qty_sold_pos)}</strong></span>
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="hidden md:block max-h-72 overflow-y-auto overflow-x-auto px-3.5 pb-2 sheet-scroll-contain">
                    <table className="w-full text-xs border-collapse tabular-nums">
                      <thead>
                        <tr className="border-b border-[color:var(--ledger-hairline)] text-[var(--ledger-muted)] text-[11px]">
                          <th className="py-2.5 pr-3 text-left font-semibold">Produk</th>
                          <th className="py-2.5 px-2 text-right font-semibold">Produksi</th>
                          <th className="py-2.5 px-2 text-right font-semibold">POS</th>
                          <th className="py-2.5 pl-2 text-right font-semibold">Selisih</th>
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
                                    ? "bg-[var(--signal-cleared-soft)] text-[var(--brand-soft-ink)] border-[color:var(--signal-cleared-border)]"
                                    : row.variance_qty > 0
                                    ? "bg-[var(--signal-transfer-soft)] text-[var(--signal-transfer)] border-[color:var(--signal-transfer-border)]"
                                    : "bg-[var(--signal-dp-soft)] text-[var(--signal-dp)] border-[color:var(--signal-dp-border)]"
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
                </>
              )}
            </section>
          </div>

          {/* Theoretical Raw Material Usage */}
          <section className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] overflow-hidden min-w-0">
            <div className="p-3.5 sm:p-4 border-b border-[color:var(--ledger-hairline)]">
              <h3 className="text-sm font-bold text-[var(--ledger-ink)] flex items-center gap-2">
                <Package className="w-4 h-4 text-[var(--brand-accent-ink)]" />
                <span>Estimasi Pemakaian Bahan Baku &amp; Kemasan (Teoritis BOM)</span>
              </h3>
              <p className="text-[11px] text-[var(--ledger-muted)] mt-0.5">
                Dihitung dari resep aktif (qty bagus + reject) tanpa double-counting antar stream Cake Stock dan Cake Ready.
              </p>
            </div>
            {data.theoretical_materials.length === 0 ? (
              <div className="py-8 px-4 text-center text-xs text-[var(--ledger-muted)]">
                Belum ada pemakaian bahan teoritis yang terhubung dengan resep BOM pada periode ini.
              </div>
            ) : (
              <>
                <div className="md:hidden divide-y divide-[color:var(--ledger-hairline)] max-h-80 overflow-y-auto sheet-scroll-contain">
                  {data.theoretical_materials.map((mat) => (
                    <div
                      key={mat.master_item_id}
                      className="px-3.5 py-2.5 space-y-1 text-xs tabular-nums"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="font-semibold text-[var(--ledger-ink)]">{mat.item_name}</span>
                        <span className="text-[11px] text-[var(--ledger-muted)] shrink-0">{mat.category}</span>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                        <span className="text-[var(--ledger-muted)]">
                          Pakai Teoritis:{" "}
                          <strong className="text-[var(--brand-accent-ink)]">
                            {formatQty(mat.theoretical_qty)} {mat.recipe_unit}
                          </strong>
                        </span>
                        <span className="text-[var(--ledger-muted)]">
                          Beli: {formatQty(mat.actual_purchased_qty)} {mat.recipe_unit}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="hidden md:block max-h-80 overflow-y-auto overflow-x-auto px-3.5 pb-2 sheet-scroll-contain">
                  <table className="w-full text-xs border-collapse tabular-nums">
                    <thead>
                      <tr className="border-b border-[color:var(--ledger-hairline)] text-[var(--ledger-muted)] text-[11px]">
                        <th className="py-2.5 pr-3 text-left font-semibold">Bahan / Kemasan</th>
                        <th className="py-2.5 px-2 text-left font-semibold">Kategori</th>
                        <th className="py-2.5 px-2 text-right font-semibold">Pakai Teoritis</th>
                        <th className="py-2.5 px-2 text-right font-semibold">Beli Aktual (Unit Resep)</th>
                        {data.include_financials && (
                          <th className="py-2.5 pl-2 text-right font-semibold">Total Belanja Aktual</th>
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
                          <td className="py-2 px-2 text-right font-bold text-[var(--brand-accent-ink)]">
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
              </>
            )}
          </section>
        </>
      )}
    </div>
  );
};
