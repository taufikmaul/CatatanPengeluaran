import React, { useState, useMemo } from "react";
import { ResponsiveContainer, PieChart, Pie, Cell, Tooltip } from "recharts";
import { formatRupiah } from "@/lib/formatters";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { AccountingBreakdownItem } from "@/types";
import { PieChart as PieIcon, BookOpen, Layers, TrendingUp, TrendingDown } from "lucide-react";

interface CategoryDonutChartProps {
  categoryData: Record<string, number>;
  totalAmount: number;
  perAccountGroup?: Record<string, number>;
  accountingBreakdown?: AccountingBreakdownItem[];
}

interface ChartCategoryItem {
  name: string;
  value: number;
  percentage: string;
  group?: string;
  code?: string;
}

const COLORS = [
  "#0F6B4E", // Forest Emerald
  "#2B547E", // Slate Cobalt
  "#B87314", // Warm Brass
  "#5C3D99", // Plum Ink
  "#B4232C", // Crimson Ink
  "#1D8A82", // Deep Teal
  "#C2592B", // Terracotta
  "#575D6B", // Graphite
  "#2D7A5F", // Pine
  "#6B7A40", // Olive Ink
  "#8A4B6A", // Berry Ink
];

const GROUP_COLORS: Record<string, string> = {
  HPP: "#B87314",
  OPEX: "#2B547E",
  ASSET: "#5C3D99",
  CASH_TRANSFER: "#0F6B4E",
};

export const CategoryDonutChart: React.FC<CategoryDonutChartProps> = ({
  categoryData,
  totalAmount,
  perAccountGroup = {},
  accountingBreakdown = [],
}) => {
  const [viewMode, setViewMode] = useState<"category" | "coa">("category");
  const [hoveredItem, setHoveredItem] = useState<ChartCategoryItem | null>(null);

  const rawCategoryData: ChartCategoryItem[] = useMemo(() => {
    return Object.entries(categoryData)
      .map(([name, value]) => ({
        name,
        value: Math.round(value),
        percentage: totalAmount > 0 ? ((value / totalAmount) * 100).toFixed(1) : "0",
      }))
      .sort((a, b) => b.value - a.value);
  }, [categoryData, totalAmount]);

  const coaChartData: ChartCategoryItem[] = useMemo(() => {
    const total = Object.values(perAccountGroup).reduce((acc, v) => acc + v, 0);
    return Object.entries(perAccountGroup)
      .filter(([, v]) => v > 0)
      .map(([grp, val]) => {
        const label =
          grp === "HPP"
            ? "HPP (Pokok)"
            : grp === "OPEX"
            ? "OPEX (Operasional)"
            : grp === "ASSET"
            ? "Aset Tetap (Capex)"
            : grp === "CASH_TRANSFER"
            ? "Kliring Kasir"
            : grp;
        return {
          name: label,
          group: grp,
          value: Math.round(val),
          percentage: total > 0 ? ((val / total) * 100).toFixed(1) : "0",
        };
      })
      .sort((a, b) => b.value - a.value);
  }, [perAccountGroup]);

  const activeChartData = viewMode === "coa" && coaChartData.length > 0 ? coaChartData : rawCategoryData;
  const activeTotal =
    viewMode === "coa" && coaChartData.length > 0
      ? Object.values(perAccountGroup).reduce((acc, v) => acc + v, 0)
      : totalAmount;

  if (activeChartData.length === 0) {
    return (
      <Card className="h-full flex flex-col justify-center items-center p-8 text-center border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] shadow-none">
        <PieIcon className="w-10 h-10 text-[var(--ledger-muted)] opacity-40 mb-2" />
        <p className="text-sm font-medium text-[var(--ledger-muted)]">
          Belum ada data pengeluaran di periode ini
        </p>
      </Card>
    );
  }

  return (
    <Card className="h-full flex flex-col border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] shadow-none">
      <CardHeader className="p-4 md:p-5 pb-2">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CardTitle className="text-sm md:text-base font-bold text-[var(--ledger-ink)] flex items-center gap-2">
              <PieIcon className="w-4 h-4 text-[var(--brand-accent-ink)]" />
              <span>{viewMode === "coa" ? "Distribusi Akun (COA)" : "Distribusi Kategori Belanja"}</span>
            </CardTitle>
            <span className="text-xs font-semibold text-[var(--ledger-muted)] tabular-nums">
              {formatRupiah(activeTotal)}
            </span>
          </div>

          {coaChartData.length > 0 && (
            <div className="flex items-center gap-1 bg-[var(--ledger-recessed)] border border-[color:var(--ledger-hairline)] p-0.5 rounded-xl text-[11px] font-medium self-start sm:self-auto">
              <button
                type="button"
                onClick={() => {
                  setViewMode("category");
                  setHoveredItem(null);
                }}
                className={`flex items-center gap-1 px-2.5 py-1 rounded-lg transition-colors ${
                  viewMode === "category"
                    ? "bg-[var(--ledger-surface)] text-[var(--ledger-ink)] shadow-2xs font-semibold"
                    : "text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
                }`}
              >
                <Layers className="w-3 h-3" />
                <span>Kategori</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setViewMode("coa");
                  setHoveredItem(null);
                }}
                className={`flex items-center gap-1 px-2.5 py-1 rounded-lg transition-colors ${
                  viewMode === "coa"
                    ? "bg-[var(--ledger-surface)] text-[var(--brand-accent-ink)] shadow-2xs font-semibold"
                    : "text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
                }`}
              >
                <BookOpen className="w-3 h-3" />
                <span>Akun (COA)</span>
              </button>
            </div>
          )}
        </div>
      </CardHeader>

      <CardContent className="p-4 md:p-5 pt-0 flex-1 flex flex-col justify-between">
        <div className="h-52 w-full relative">
          <ResponsiveContainer width="100%" height="100%">
            <PieChart>
              <Pie
                data={activeChartData}
                cx="50%"
                cy="50%"
                innerRadius={55}
                outerRadius={80}
                paddingAngle={3}
                dataKey="value"
                stroke="none"
                onMouseEnter={(_, index) => setHoveredItem(activeChartData[index])}
                onMouseLeave={() => setHoveredItem(null)}
              >
                {activeChartData.map((entry, index) => {
                  const isHovered = hoveredItem?.name === entry.name;
                  const fillColor =
                    viewMode === "coa" && entry.group && GROUP_COLORS[entry.group]
                      ? GROUP_COLORS[entry.group]
                      : COLORS[index % COLORS.length];

                  return (
                    <Cell
                      key={`cell-${index}`}
                      fill={fillColor}
                      opacity={hoveredItem === null || isHovered ? 1 : 0.45}
                      className="transition-opacity duration-200 cursor-pointer"
                    />
                  );
                })}
              </Pie>
              <Tooltip
                content={({ active, payload }) => {
                  if (active && payload && payload.length) {
                    const data = payload[0].payload as ChartCategoryItem;
                    return (
                      <div className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] p-2.5 shadow-lg text-xs">
                        <div className="font-semibold text-[var(--ledger-ink)]">{data.name}</div>
                        <div className="text-[var(--brand-accent-ink)] font-bold tabular-nums mt-0.5">
                          {formatRupiah(data.value)} ({data.percentage}%)
                        </div>
                      </div>
                    );
                  }
                  return null;
                }}
              />
            </PieChart>
          </ResponsiveContainer>

          <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none transition-all">
            {hoveredItem ? (
              <div className="flex flex-col items-center justify-center px-2 text-center">
                <span className="text-[10px] text-[var(--ledger-muted)] font-medium truncate max-w-[85px]">
                  {hoveredItem.name}
                </span>
                <span className="text-xs font-bold text-[var(--ledger-ink)] tabular-nums leading-tight">
                  {formatRupiah(hoveredItem.value)}
                </span>
                <span className="text-[10px] font-semibold text-[var(--brand-accent-ink)] tabular-nums">
                  {hoveredItem.percentage}%
                </span>
              </div>
            ) : (
              <div className="flex flex-col items-center justify-center">
                <span className="text-[11px] text-[var(--ledger-muted)] font-medium">Total</span>
                <span className="text-xs font-bold text-[var(--ledger-ink)]">
                  {viewMode === "coa" ? `${activeChartData.length} Kelompok` : `${activeChartData.length} Kat`}
                </span>
              </div>
            )}
          </div>
        </div>

        {viewMode === "coa" && accountingBreakdown.length > 0 ? (
          <div className="space-y-1.5 mt-2 pt-2 border-t border-[color:var(--ledger-hairline)] max-h-44 overflow-y-auto">
            <div className="flex items-center justify-between text-[10px] font-semibold text-[var(--ledger-muted)] px-1">
              <span>Rincian Akun Buku Besar (COA)</span>
              <span className="text-[9px] font-normal">MoM vs bln lalu</span>
            </div>
            {accountingBreakdown.map((item) => (
              <div
                key={item.category}
                className="flex items-center justify-between gap-2 text-xs py-1 px-1.5 rounded-lg ledger-hover-recessed transition-colors"
                title={`${item.account_code} - ${item.account_name}: ${formatRupiah(item.total)}${
                  item.prev_total !== undefined
                    ? ` (Bulan lalu: ${formatRupiah(item.prev_total)})`
                    : ""
                }`}
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <Badge variant="outline" className="font-mono text-[9px] px-1 py-0 h-4 border-[color:var(--ledger-hairline)] bg-[var(--ledger-recessed)] text-[var(--ledger-ink)]">
                    {item.account_code}
                  </Badge>
                  <span className="truncate font-medium text-[var(--ledger-ink)] text-[11px]">
                    {item.category}
                  </span>
                </div>
                <div className="text-right shrink-0 flex items-center gap-1.5">
                  <span className="font-semibold text-[var(--ledger-ink)] tabular-nums text-[11px]">
                    {formatRupiah(item.total)}
                  </span>
                  {item.mom_change_pct !== undefined && item.mom_change_pct !== null && (
                    <span
                      title={
                        item.prev_total !== undefined
                          ? `Bulan lalu: ${formatRupiah(item.prev_total)} (${item.mom_change_pct > 0 ? `+${item.mom_change_pct}%` : `${item.mom_change_pct}%`})`
                          : undefined
                      }
                      className={`inline-flex items-center gap-0.5 text-[9px] font-semibold px-1 py-0.2 rounded border tabular-nums ${
                        item.mom_change_pct > 0
                          ? "bg-[var(--signal-unpaid-soft)] text-[var(--signal-unpaid)] border-[var(--signal-unpaid-border)]"
                          : item.mom_change_pct < 0
                          ? "bg-[var(--signal-cleared-soft)] text-[var(--signal-cleared)] border-[var(--signal-cleared-border)]"
                          : "bg-[var(--ledger-recessed)] text-[var(--ledger-muted)] border-[color:var(--ledger-hairline)]"
                      }`}
                    >
                      {item.mom_change_pct > 0 ? (
                        <TrendingUp className="w-2.5 h-2.5" />
                      ) : item.mom_change_pct < 0 ? (
                        <TrendingDown className="w-2.5 h-2.5" />
                      ) : null}
                      <span>{item.mom_change_pct > 0 ? `+${item.mom_change_pct}%` : `${item.mom_change_pct}%`}</span>
                    </span>
                  )}
                  <Badge
                    variant="outline"
                    className={`text-[8px] py-0 px-1 h-3.5 ${
                      item.account_group === "HPP"
                        ? "bg-[var(--signal-dp-soft)] text-[var(--signal-dp)] border-[var(--signal-dp-border)]"
                        : item.account_group === "OPEX"
                        ? "bg-[var(--signal-transfer-soft)] text-[var(--signal-transfer)] border-[var(--signal-transfer-border)]"
                        : item.account_group === "ASSET"
                        ? "bg-[var(--signal-talangan-soft)] text-[var(--signal-talangan)] border-[var(--signal-talangan-border)]"
                        : "bg-[var(--signal-cleared-soft)] text-[var(--signal-cleared)] border-[var(--signal-cleared-border)]"
                    }`}
                  >
                    {item.account_group}
                  </Badge>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-x-3 gap-y-1 mt-2 pt-2 border-t border-[color:var(--ledger-hairline)] max-h-40 overflow-y-auto">
            {activeChartData.map((item, index) => {
              const isHovered = hoveredItem?.name === item.name;
              const color =
                viewMode === "coa" && item.group && GROUP_COLORS[item.group]
                  ? GROUP_COLORS[item.group]
                  : COLORS[index % COLORS.length];

              return (
                <div
                  key={item.name}
                  onMouseEnter={() => setHoveredItem(item)}
                  onMouseLeave={() => setHoveredItem(null)}
                  className={`group flex items-center justify-between gap-1.5 text-xs py-1 px-1.5 -mx-1.5 rounded-lg transition-colors cursor-pointer ${
                    isHovered ? "bg-[var(--ledger-recessed)]" : "ledger-hover-recessed"
                  }`}
                  title={`${item.name}: ${formatRupiah(item.value)} (${item.percentage}%)`}
                >
                  <div className="flex items-center gap-1.5 min-w-0 flex-1">
                    <span
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: color }}
                    />
                    <span
                      className={`truncate font-medium transition-colors ${
                        isHovered ? "text-[var(--ledger-ink)] font-semibold" : "text-[var(--ledger-muted)]"
                      }`}
                    >
                      {item.name}
                    </span>
                  </div>

                  <div className="text-right shrink-0">
                    <span className="group-hover:hidden text-[var(--ledger-muted)] font-medium tabular-nums text-xs">
                      {item.percentage}%
                    </span>
                    <span className="hidden group-hover:inline-flex items-center gap-1 font-bold text-[var(--brand-accent-ink)] tabular-nums text-[11px]">
                      <span>{formatRupiah(item.value)}</span>
                      <span className="text-[10px] text-[var(--ledger-muted)] font-normal">({item.percentage}%)</span>
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
};
