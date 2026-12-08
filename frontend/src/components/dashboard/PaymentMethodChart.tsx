import React, { useState } from "react";
import { ResponsiveContainer, PieChart, Pie, Cell, Tooltip } from "recharts";
import { formatRupiah } from "@/lib/formatters";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { CreditCard } from "lucide-react";

interface PaymentMethodChartProps {
  paymentData?: Record<string, number>;
  totalAmount: number;
}

interface ChartPaymentItem {
  name: string;
  value: number;
  percentage: string;
}

const COLORS = [
  "#0F6B4E", // Forest Emerald
  "#2B547E", // Slate Cobalt
  "#B87314", // Warm Brass
  "#5C3D99", // Plum Ink
  "#1D8A82", // Deep Teal
  "#B4232C", // Crimson Ink
  "#C2592B", // Terracotta
  "#575D6B", // Graphite
];

export const PaymentMethodChart: React.FC<PaymentMethodChartProps> = ({
  paymentData = {},
  totalAmount,
}) => {
  const [hoveredItem, setHoveredItem] = useState<ChartPaymentItem | null>(null);

  const chartData: ChartPaymentItem[] = Object.entries(paymentData)
    .filter(([_, value]) => value > 0)
    .map(([name, value]) => ({
      name,
      value: Math.round(value),
      percentage: totalAmount > 0 ? ((value / totalAmount) * 100).toFixed(1) : "0",
    }))
    .sort((a, b) => b.value - a.value);

  if (chartData.length === 0) {
    return (
      <Card className="h-full flex flex-col justify-center items-center p-8 text-center border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] shadow-none">
        <CreditCard className="w-10 h-10 text-[var(--ledger-muted)] opacity-40 mb-2" />
        <p className="text-sm font-medium text-[var(--ledger-muted)]">
          Belum ada data metode pembayaran
        </p>
      </Card>
    );
  }

  return (
    <Card className="h-full flex flex-col border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] shadow-none">
      <CardHeader className="p-4 md:p-5 pb-2">
        <div className="flex items-center justify-between">
          <CardTitle className="text-sm md:text-base font-bold text-[var(--ledger-ink)] flex items-center gap-2">
            <CreditCard className="w-4 h-4 text-[var(--brand-accent-ink)]" />
            <span>Porsi Metode Pembayaran</span>
          </CardTitle>
          <span className="text-xs font-semibold text-[var(--ledger-muted)] tabular-nums">
            {formatRupiah(totalAmount)}
          </span>
        </div>
      </CardHeader>

      <CardContent className="p-4 md:p-5 pt-0 flex-1 flex flex-col justify-between">
        <div className="h-52 w-full relative">
          <ResponsiveContainer width="100%" height="100%">
            <PieChart>
              <Pie
                data={chartData}
                cx="50%"
                cy="50%"
                innerRadius={55}
                outerRadius={80}
                paddingAngle={3}
                dataKey="value"
                stroke="none"
                onMouseEnter={(_, index) => setHoveredItem(chartData[index])}
                onMouseLeave={() => setHoveredItem(null)}
              >
                {chartData.map((entry, index) => {
                  const isHovered = hoveredItem?.name === entry.name;
                  return (
                    <Cell
                      key={`pm-cell-${index}`}
                      fill={COLORS[index % COLORS.length]}
                      opacity={hoveredItem === null || isHovered ? 1 : 0.45}
                      className="transition-opacity duration-200 cursor-pointer"
                    />
                  );
                })}
              </Pie>
              <Tooltip
                content={({ active, payload }) => {
                  if (active && payload && payload.length) {
                    const data = payload[0].payload as ChartPaymentItem;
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
                <span className="text-xs font-bold text-[var(--ledger-ink)]">{chartData.length} Metode</span>
              </div>
            )}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-x-3 gap-y-1 mt-2 pt-2 border-t border-[color:var(--ledger-hairline)] max-h-40 overflow-y-auto">
          {chartData.map((item, index) => {
            const isHovered = hoveredItem?.name === item.name;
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
                    style={{ backgroundColor: COLORS[index % COLORS.length] }}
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
      </CardContent>
    </Card>
  );
};
