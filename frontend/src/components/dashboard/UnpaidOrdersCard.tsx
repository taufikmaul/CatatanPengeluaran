import React from "react";
import { UnpaidExpenseItem } from "@/types";
import { formatRupiah } from "@/lib/formatters";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Calendar,
  CheckCircle2,
  Clock,
  Check,
  Store,
  ChevronRight,
} from "lucide-react";

interface UnpaidOrdersCardProps {
  unpaidList?: UnpaidExpenseItem[];
  onMarkPaid?: (id: number) => void;
  onViewAll?: () => void;
}

export const UnpaidOrdersCard: React.FC<UnpaidOrdersCardProps> = ({
  unpaidList = [],
  onMarkPaid,
  onViewAll,
}) => {
  const totalNominal = unpaidList.reduce((sum, item) => sum + (item.nominal || 0), 0);

  const getDueStatus = (dueDateStr?: string) => {
    if (!dueDateStr || dueDateStr === "-" || dueDateStr.trim() === "") {
      return {
        label: "Tanpa Tempo",
        color: "bg-[var(--ledger-recessed)] text-[var(--ledger-muted)] border-[color:var(--ledger-hairline)]",
      };
    }

    try {
      const today = new Date();
      today.setHours(0, 0, 0, 0);

      let due: Date | null = null;
      if (dueDateStr.includes("-")) {
        due = new Date(dueDateStr);
      } else if (dueDateStr.includes("/")) {
        const parts = dueDateStr.split("/");
        if (parts.length === 3) {
          due = new Date(Number(parts[2]), Number(parts[1]) - 1, Number(parts[0]));
        }
      }

      if (due && !isNaN(due.getTime())) {
        due.setHours(0, 0, 0, 0);
        const diffTime = due.getTime() - today.getTime();
        const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

        if (diffDays < 0) {
          return {
            label: `Lewat ${Math.abs(diffDays)} Hari`,
            color: "bg-[var(--signal-unpaid-soft)] text-[var(--signal-unpaid)] border-[var(--signal-unpaid-border)] font-bold",
          };
        } else if (diffDays === 0) {
          return {
            label: "Jatuh Tempo Hari Ini",
            color: "bg-[var(--signal-dp-soft)] text-[var(--signal-dp)] border-[var(--signal-dp-border)] font-bold",
          };
        } else if (diffDays <= 3) {
          return {
            label: `${diffDays} Hari Lagi`,
            color: "bg-[var(--signal-dp-soft)] text-[var(--signal-dp)] border-[var(--signal-dp-border)] font-semibold",
          };
        }
      }
    } catch {
      // Fallback
    }

    return {
      label: `Tempo: ${dueDateStr}`,
      color: "bg-[var(--signal-transfer-soft)] text-[var(--signal-transfer)] border-[var(--signal-transfer-border)]",
    };
  };

  return (
    <Card className="h-full flex flex-col border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] shadow-none overflow-hidden">
      <CardHeader className="p-4 md:p-5 pb-3 border-b border-[color:var(--ledger-hairline)] ledger-recessed-subtle">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="p-2 rounded-xl bg-[var(--signal-unpaid-soft)] text-[var(--signal-unpaid)] border border-[var(--signal-unpaid-border)] shrink-0">
              <Clock className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <CardTitle className="text-sm md:text-base font-bold text-[var(--ledger-ink)] flex items-center gap-2">
                <span>Tagihan Perlu Pelunasan</span>
              </CardTitle>
              <p className="text-[11px] text-[var(--ledger-muted)] font-medium truncate">
                Daftar hutang belanja dan jadwal jatuh tempo
              </p>
            </div>
          </div>

          <div className="text-right shrink-0">
            <span className="text-xs md:text-sm font-bold text-[var(--signal-unpaid)] block tabular-nums">
              {formatRupiah(totalNominal)}
            </span>
            <span className="text-[10px] text-[var(--ledger-muted)] font-medium">
              {unpaidList.length} tagihan pending
            </span>
          </div>
        </div>
      </CardHeader>

      <CardContent className="p-4 md:p-5 flex-1 flex flex-col justify-between">
        {unpaidList.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-12 text-center space-y-2">
            <div className="w-12 h-12 rounded-full bg-[var(--signal-cleared-soft)] text-[var(--signal-cleared)] flex items-center justify-center">
              <CheckCircle2 className="w-6 h-6" />
            </div>
            <div>
              <p className="text-sm font-bold text-[var(--signal-cleared)]">Semua Tagihan Lunas</p>
              <p className="text-xs text-[var(--ledger-muted)] mt-0.5">
                Tidak ada tagihan belum lunas di periode ini.
              </p>
            </div>
          </div>
        ) : (
          <div className="divide-y divide-[color:var(--ledger-hairline)] border-y border-[color:var(--ledger-hairline)] max-h-[380px] overflow-y-auto -mx-1 px-1">
            {unpaidList.map((item, idx) => {
              const status = getDueStatus(item.tempo);
              return (
                <div
                  key={`unpaid-${item.id || idx}-${item.barang}`}
                  className="py-3 px-1.5 ledger-hover-recessed transition-colors space-y-2"
                >
                  <div className="flex items-start justify-between gap-2 text-xs">
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-bold text-[var(--ledger-ink)] text-xs md:text-sm truncate">
                          {item.barang}
                        </span>
                        {item.kategori && (
                          <span className="text-[10px] bg-[var(--ledger-recessed)] text-[var(--ledger-muted)] border border-[color:var(--ledger-hairline)] px-1.5 py-0.2 rounded font-medium">
                            {item.kategori}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-2 text-[11px] text-[var(--ledger-muted)] truncate">
                        {item.supplier && item.supplier !== "-" && (
                          <span className="flex items-center gap-1 text-[var(--ledger-ink)] truncate">
                            <Store className="w-3 h-3 text-[var(--ledger-muted)] shrink-0" />
                            <span>{item.supplier}</span>
                          </span>
                        )}
                        {item.tanggal && <span>· Tgl: {item.tanggal}</span>}
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      <span className="font-bold text-[var(--signal-unpaid)] text-xs md:text-sm block tabular-nums">
                        {formatRupiah(item.nominal)}
                      </span>
                      {item.paid_amount !== undefined && item.paid_amount > 0 && item.total_invoice && (
                        <span className="text-[10px] text-[var(--signal-dp)] font-semibold block tabular-nums">
                          DP {formatRupiah(item.paid_amount)} / {formatRupiah(item.total_invoice)}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <div className="flex items-center gap-1.5">
                      <Calendar className="w-3.5 h-3.5 text-[var(--ledger-muted)] shrink-0" />
                      <Badge
                        variant="outline"
                        className={`text-[10px] px-2 py-0.5 border ${status.color}`}
                      >
                        {status.label}
                      </Badge>
                      {item.tempo && item.tempo !== "-" && (
                        <span className="text-[var(--ledger-muted)] font-mono text-[10px] hidden sm:inline">
                          ({item.tempo})
                        </span>
                      )}
                    </div>

                    {item.id && onMarkPaid && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => onMarkPaid(item.id!)}
                        className="h-7 px-2.5 text-[10px] font-semibold text-[var(--brand-soft-ink)] bg-[var(--brand-soft)] hover:opacity-90 border border-[var(--brand-soft-border)] rounded-lg gap-1 transition-opacity"
                        title="Tandai pembayaran ini sebagai Lunas"
                      >
                        <Check className="w-3 h-3" />
                        <span>Lunaskan</span>
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {unpaidList.length > 0 && onViewAll && (
          <div className="pt-3 mt-2 text-center">
            <button
              type="button"
              onClick={onViewAll}
              className="text-xs font-semibold text-[var(--brand-accent-ink)] hover:underline inline-flex items-center gap-1"
            >
              <span>Lihat di Tabel Tagihan Belum Lunas</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </CardContent>
    </Card>
  );
};
