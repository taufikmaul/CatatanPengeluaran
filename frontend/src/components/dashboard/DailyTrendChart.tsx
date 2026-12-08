import React from "react";
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from "recharts";
import { formatRupiah, formatDateId } from "@/lib/formatters";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { TrendingUp } from "lucide-react";

interface DailyTrendChartProps {
  data: Array<{ date: string; total: number; count: number }>;
}

export const DailyTrendChart: React.FC<DailyTrendChartProps> = ({ data }) => {
  if (!data || data.length === 0) {
    return (
      <Card className="h-full flex flex-col justify-center items-center p-8 text-center border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] shadow-none">
        <TrendingUp className="w-10 h-10 text-[var(--ledger-muted)] opacity-40 mb-2" />
        <p className="text-sm font-medium text-[var(--ledger-muted)]">
          Belum ada aktivitas transaksi harian
        </p>
      </Card>
    );
  }

  const formattedData = data.map((d) => ({
    ...d,
    dayLabel: d.date.split("-")[2] || d.date,
  }));

  return (
    <Card className="h-full flex flex-col border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] shadow-none">
      <CardHeader className="p-4 md:p-5 pb-2">
        <div className="flex items-center justify-between">
          <CardTitle className="text-sm md:text-base font-bold text-[var(--ledger-ink)] flex items-center gap-2">
            <TrendingUp className="w-4 h-4 text-[var(--brand-accent-ink)]" />
            <span>Arus Pengeluaran Harian</span>
          </CardTitle>
          <span className="text-xs text-[var(--ledger-muted)] font-medium">Periode Aktif</span>
        </div>
      </CardHeader>

      <CardContent className="p-4 md:p-5 pt-2 flex-1">
        <div className="h-56 md:h-64 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={formattedData} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
              <defs>
                <linearGradient id="colorTotalCatatanKerja" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#0F6B4E" stopOpacity={0.28} />
                  <stop offset="95%" stopColor="#0F6B4E" stopOpacity={0.0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="var(--ledger-hairline)" />
              <XAxis
                dataKey="dayLabel"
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
                tickFormatter={(val) => {
                  if (val >= 1000000) return `${(val / 1000000).toFixed(1)}M`;
                  if (val >= 1000) return `${Math.round(val / 1000)}k`;
                  return val;
                }}
              />
              <Tooltip
                content={({ active, payload }) => {
                  if (active && payload && payload.length) {
                    const row = payload[0].payload;
                    return (
                      <div className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] p-2.5 shadow-lg text-xs">
                        <div className="font-semibold text-[var(--ledger-ink)]">{formatDateId(row.date, true)}</div>
                        <div className="text-[var(--brand-accent-ink)] font-bold tabular-nums mt-0.5">
                          {formatRupiah(row.total)}
                        </div>
                        <div className="text-[var(--ledger-muted)] text-[10px]">{row.count} transaksi</div>
                      </div>
                    );
                  }
                  return null;
                }}
              />
              <Area
                type="monotone"
                dataKey="total"
                stroke="#157A59"
                strokeWidth={2.25}
                fillOpacity={1}
                fill="url(#colorTotalCatatanKerja)"
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </CardContent>
    </Card>
  );
};
