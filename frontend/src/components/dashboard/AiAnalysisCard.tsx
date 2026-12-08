import React, { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { getAiAnalysis } from "@/lib/api";
import { AiAnalysisData } from "@/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { toast } from "sonner";
import {
  BrainCircuit,
  RefreshCw,
  Copy,
  Check,
  AlertTriangle,
  Lightbulb,
  FileText,
  CheckCircle2,
  AlertCircle,
  HelpCircle,
  ChevronDown,
} from "lucide-react";

interface AiAnalysisCardProps {
  month: number;
  year: number;
  monthName: string;
}

export function AiAnalysisCard({ month, year, monthName }: AiAnalysisCardProps) {
  const queryClient = useQueryClient();
  const [isCopied, setIsCopied] = useState(false);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<"recommendations" | "alerts" | "budget">("recommendations");

  // State collapsible (disimpan di localStorage agar preferensi tersimpan saat reload)
  const [isCollapsed, setIsCollapsed] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem("hc_ai_analysis_collapsed");
      return saved === "true";
    } catch {
      return false;
    }
  });

  const toggleCollapsed = () => {
    setIsCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("hc_ai_analysis_collapsed", String(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  // Query: Mengambil analisis AI tersimpan / default
  const {
    data: analysis,
    isLoading,
    isError,
    error,
    refetch,
  } = useQuery<AiAnalysisData>({
    queryKey: ["ai-analysis", month, year],
    queryFn: async () => {
      return await getAiAnalysis(month, year, false);
    },
    staleTime: 1000 * 60 * 30, // 30 menit
    retry: 1,
  });

  // Mutasi: Paksa analisis ulang (force refresh)
  const refreshMutation = useMutation({
    mutationFn: async () => {
      return await getAiAnalysis(month, year, true);
    },
    onSuccess: (newData) => {
      queryClient.setQueryData(["ai-analysis", month, year], newData);
      toast.success("Analisis AI berhasil diperbarui dengan data terkini!");
    },
    onError: (err: any) => {
      toast.error(err.response?.data?.detail || "Gagal memperbarui analisis AI");
    },
  });

  const handleCopySummary = () => {
    if (!analysis) return;
    const textToCopy = `[Analisis Keuangan Catatan Kerja - ${analysis.month_name} ${analysis.year}]
Status: ${analysis.health_status} (Skor: ${analysis.health_score}/100)

Ringkasan:
${analysis.summary}

Rekomendasi Utama:
${analysis.actionable_recommendations.map((r, i) => `${i + 1}. ${r}`).join("\n")}`;

    navigator.clipboard.writeText(textToCopy);
    setIsCopied(true);
    toast.success("Ringkasan analisis disalin ke clipboard!");
    setTimeout(() => setIsCopied(false), 2000);
  };

  const getStatusBadge = (status: string) => {
    switch (status) {
      case "SEHAT":
        return {
          label: "Keuangan Sehat",
          icon: <CheckCircle2 className="w-3.5 h-3.5 text-[var(--signal-cleared)]" />,
          classes: "bg-[var(--signal-cleared-soft)] text-[var(--signal-cleared)] border-[var(--signal-cleared-border)]",
          scoreBg: "bg-[var(--brand-accent)]",
        };
      case "KRITIS":
        return {
          label: "Kritis / Boros",
          icon: <AlertCircle className="w-3.5 h-3.5 text-[var(--signal-unpaid)]" />,
          classes: "bg-[var(--signal-unpaid-soft)] text-[var(--signal-unpaid)] border-[var(--signal-unpaid-border)]",
          scoreBg: "bg-[var(--signal-unpaid)]",
        };
      case "PERLU_PERHATIAN":
      default:
        return {
          label: "Perlu Perhatian",
          icon: <AlertTriangle className="w-3.5 h-3.5 text-[var(--signal-dp)]" />,
          classes: "bg-[var(--signal-dp-soft)] text-[var(--signal-dp)] border-[var(--signal-dp-border)]",
          scoreBg: "bg-[var(--signal-dp)]",
        };
    }
  };

  const statusInfo = getStatusBadge(analysis?.health_status || "PERLU_PERHATIAN");

  return (
    <>
      <div className="bg-[var(--ledger-surface)] border border-[color:var(--ledger-hairline)] rounded-2xl p-5 md:p-6 relative overflow-hidden transition-colors">
        {/* Header Bar */}
        <div
          className={`flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-all ${
            isCollapsed ? "" : "pb-4 border-b border-[color:var(--ledger-hairline)]"
          }`}
        >
          <div
            className="flex items-center gap-3 cursor-pointer select-none group min-w-0"
            onClick={toggleCollapsed}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                toggleCollapsed();
              }
            }}
            aria-expanded={!isCollapsed}
          >
            <div className="w-10 h-10 rounded-xl bg-[var(--ledger-anchor)] text-[#F2B45A] border border-[color:var(--ledger-hairline)] flex items-center justify-center shrink-0">
              <BrainCircuit className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="font-bold text-[var(--ledger-ink)] text-base md:text-lg leading-tight group-hover:text-[var(--brand-accent-ink)] transition-colors">
                  Evaluasi Finansial &amp; Rekomendasi
                </h3>
                <span className="text-xs text-[var(--ledger-muted)] font-medium hidden sm:inline">
                  · {monthName} {year}
                </span>

                {/* Status pill saat dalam mode ciut (collapsed) */}
                {isCollapsed && analysis && (
                  <Badge variant="outline" className={`px-2 py-0.5 rounded-lg gap-1 text-[11px] font-bold ${statusInfo.classes}`}>
                    {statusInfo.icon}
                    <span>{statusInfo.label}</span>
                    <span className="font-extrabold ml-0.5 tabular-nums">({analysis.health_score}/100)</span>
                  </Badge>
                )}
              </div>
              <p className="text-xs text-[var(--ledger-muted)] mt-0.5 truncate">
                {isCollapsed
                  ? "Klik untuk membuka analisis pengeluaran dan rekomendasi Catatan Kerja"
                  : "Analisis pengeluaran dan rekomendasi berbasis data transaksi Catatan Kerja"}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 self-start sm:self-auto shrink-0">
            {analysis && !isCollapsed && (
              <Button
                variant="outline"
                size="sm"
                onClick={handleCopySummary}
                className="h-9 px-3 rounded-xl border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-xs font-semibold text-[var(--ledger-ink)] hover:bg-[var(--ledger-recessed)] gap-1.5"
                title="Salin ringkasan ke clipboard"
              >
                {isCopied ? <Check className="w-3.5 h-3.5 text-[var(--signal-cleared)]" /> : <Copy className="w-3.5 h-3.5" />}
                <span className="hidden md:inline">{isCopied ? "Tersalin" : "Salin"}</span>
              </Button>
            )}

            <Button
              variant="outline"
              size="sm"
              onClick={() => refreshMutation.mutate()}
              disabled={refreshMutation.isPending || isLoading}
              className="h-9 px-3 rounded-xl border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-xs font-semibold text-[var(--ledger-ink)] hover:bg-[var(--ledger-recessed)] gap-1.5"
              title="Hitung ulang evaluasi AI"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshMutation.isPending ? "animate-spin text-[var(--brand-accent-ink)]" : ""}`} />
              <span className="hidden sm:inline">{refreshMutation.isPending ? "Menganalisis..." : "Analisis Ulang"}</span>
            </Button>

            {/* Tombol Collapsible Toggle */}
            <Button
              variant="outline"
              size="sm"
              onClick={toggleCollapsed}
              aria-expanded={!isCollapsed}
              className="h-9 px-3 rounded-xl border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-xs font-semibold text-[var(--ledger-ink)] hover:bg-[var(--ledger-recessed)] gap-1.5"
              title={isCollapsed ? "Buka Evaluasi Finansial" : "Ciutkan Evaluasi Finansial"}
            >
              <span className="text-xs">{isCollapsed ? "Buka" : "Ciutkan"}</span>
              <ChevronDown
                className={`w-3.5 h-3.5 transition-transform duration-200 ${
                  isCollapsed ? "" : "rotate-180"
                }`}
              />
            </Button>
          </div>
        </div>

        {/* Content Body (GPU-composited CSS grid collapse) */}
        <div
          aria-hidden={isCollapsed}
          className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none ${
            isCollapsed
              ? "grid-rows-[0fr] opacity-0 pointer-events-none"
              : "grid-rows-[1fr] opacity-100"
          }`}
        >
          <div className="min-h-0 overflow-hidden">
            {!isCollapsed && (
              <>
              {isLoading ? (
                <div className="py-6 space-y-4">
                  <div className="flex items-center gap-3">
                    <Skeleton className="h-6 w-32 rounded-lg" />
                    <Skeleton className="h-6 w-24 rounded-lg" />
                  </div>
                  <Skeleton className="h-16 w-full rounded-xl" />
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    <Skeleton className="h-28 rounded-xl" />
                    <Skeleton className="h-28 rounded-xl" />
                    <Skeleton className="h-28 rounded-xl" />
                  </div>
                </div>
              ) : isError ? (
                <div className="py-8 text-center space-y-3">
                  <div className="w-12 h-12 rounded-2xl bg-[var(--signal-unpaid-soft)] text-[var(--signal-unpaid)] mx-auto flex items-center justify-center">
                    <AlertTriangle className="w-6 h-6" />
                  </div>
                  <div className="max-w-md mx-auto">
                    <p className="text-sm font-semibold text-[var(--ledger-ink)]">Gagal memuat analisis AI</p>
                    <p className="text-xs text-[var(--ledger-muted)] mt-1">
                      {(error as any)?.response?.data?.detail || "Terjadi kendala saat membaca data finansial bulan ini."}
                    </p>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => refetch()}
                    className="rounded-xl text-xs font-semibold"
                  >
                    Coba Lagi
                  </Button>
                </div>
              ) : analysis ? (
                <div className="pt-4 space-y-5">
                  {/* Skor Kesehatan Finansial & Badge Status */}
                  <div className="flex flex-wrap items-center justify-between gap-3 bg-[var(--ledger-recessed)] p-3.5 rounded-xl border border-[color:var(--ledger-hairline)]">
                    <div className="flex items-center gap-3">
                      <Badge variant="outline" className={`px-2.5 py-1 rounded-lg gap-1.5 text-xs font-bold ${statusInfo.classes}`}>
                        {statusInfo.icon}
                        <span>{statusInfo.label}</span>
                      </Badge>
                      <div className="text-xs text-[var(--ledger-muted)]">
                        Skor Kesehatan Operasional:{" "}
                        <span className="font-bold text-[var(--ledger-ink)] tabular-nums">{analysis.health_score}</span> / 100
                      </div>
                    </div>

                    {/* Progress Bar Skor */}
                    <div className="flex items-center gap-2 w-full sm:w-48">
                      <div className="h-2 flex-1 bg-[var(--ledger-surface)] rounded-full overflow-hidden">
                        <div
                          className={`h-full ${statusInfo.scoreBg} transition-all duration-300`}
                          style={{ width: `${analysis.health_score}%` }}
                        />
                      </div>
                      <span className="text-[11px] font-semibold text-[var(--ledger-muted)] tabular-nums">
                        {analysis.health_score}%
                      </span>
                    </div>
                  </div>

                  {/* Ringkasan Eksekutif */}
                  <div className="space-y-1.5">
                    <h4 className="text-xs font-bold text-[var(--ledger-muted)]">
                      Ringkasan Eksekutif
                    </h4>
                    <p className="text-sm text-[var(--ledger-ink)] leading-relaxed font-normal">
                      {analysis.summary}
                    </p>
                  </div>

                  {/* Sub-tabs untuk Detail Insight */}
                  <div className="space-y-3">
                    <div className="flex items-center gap-1.5 bg-[var(--ledger-recessed)] border border-[color:var(--ledger-hairline)] p-1 rounded-xl text-xs font-semibold w-fit max-w-full overflow-x-auto no-scrollbar">
                      <button
                        type="button"
                        onClick={() => setActiveTab("recommendations")}
                        className={`px-3 py-1.5 rounded-lg transition-colors flex items-center gap-1.5 shrink-0 ${
                          activeTab === "recommendations"
                            ? "bg-[var(--ledger-surface)] text-[var(--ledger-ink)] shadow-2xs"
                            : "text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
                        }`}
                      >
                        <Lightbulb className="w-3.5 h-3.5 text-[var(--signal-dp)]" />
                        <span>Saran Efisiensi</span>
                        <Badge variant="secondary" className="px-1.5 py-0 text-[10px] ml-0.5 bg-[var(--ledger-recessed)] text-[var(--ledger-ink)]">
                          {analysis.actionable_recommendations.length}
                        </Badge>
                      </button>

                      <button
                        type="button"
                        onClick={() => setActiveTab("alerts")}
                        className={`px-3 py-1.5 rounded-lg transition-colors flex items-center gap-1.5 shrink-0 ${
                          activeTab === "alerts"
                            ? "bg-[var(--ledger-surface)] text-[var(--ledger-ink)] shadow-2xs"
                            : "text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
                        }`}
                      >
                        <AlertTriangle className="w-3.5 h-3.5 text-[var(--signal-unpaid)]" />
                        <span>Dinamika Harga</span>
                        <Badge variant="secondary" className="px-1.5 py-0 text-[10px] ml-0.5 bg-[var(--ledger-recessed)] text-[var(--ledger-ink)]">
                          {analysis.price_alerts.length}
                        </Badge>
                      </button>

                      <button
                        type="button"
                        onClick={() => setActiveTab("budget")}
                        className={`px-3 py-1.5 rounded-lg transition-colors flex items-center gap-1.5 shrink-0 ${
                          activeTab === "budget"
                            ? "bg-[var(--ledger-surface)] text-[var(--ledger-ink)] shadow-2xs"
                            : "text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
                        }`}
                      >
                        <HelpCircle className="w-3.5 h-3.5 text-[var(--brand-accent-ink)]" />
                        <span>Anggaran &amp; Arus Kas</span>
                      </button>
                    </div>

                    {/* Tab Content 1: Rekomendasi Efisiensi */}
                    {activeTab === "recommendations" && (
                      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                        {analysis.actionable_recommendations.map((rec, idx) => (
                          <div
                            key={idx}
                            className="bg-[var(--ledger-recessed)] border border-[color:var(--ledger-hairline)] rounded-xl p-3.5 space-y-1.5"
                          >
                            <div className="flex items-center gap-2">
                              <span className="w-5 h-5 rounded-full bg-[var(--brand-soft)] text-[var(--brand-soft-ink)] border border-[var(--brand-soft-border)] text-[11px] font-bold flex items-center justify-center shrink-0 tabular-nums">
                                {idx + 1}
                              </span>
                              <span className="text-xs font-bold text-[var(--ledger-ink)]">Langkah {idx + 1}</span>
                            </div>
                            <p className="text-xs text-[var(--ledger-muted)] leading-normal pl-7">
                              {rec}
                            </p>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Tab Content 2: Dinamika Harga & Anomali */}
                    {activeTab === "alerts" && (
                      <div className="space-y-2">
                        {analysis.price_alerts.length > 0 ? (
                          analysis.price_alerts.map((alert, idx) => (
                            <div
                              key={idx}
                              className="bg-[var(--signal-unpaid-soft)] border border-[var(--signal-unpaid-border)] rounded-xl p-3 flex items-start gap-2.5 text-xs text-[var(--ledger-ink)]"
                            >
                              <AlertTriangle className="w-4 h-4 text-[var(--signal-unpaid)] shrink-0 mt-0.5" />
                              <span className="leading-relaxed">{alert}</span>
                            </div>
                          ))
                        ) : (
                          <div className="p-4 text-center text-xs text-[var(--ledger-muted)] bg-[var(--ledger-recessed)] rounded-xl border border-[color:var(--ledger-hairline)]">
                            Tidak ada lonjakan harga abnormal yang terdeteksi bulan ini.
                          </div>
                        )}
                      </div>
                    )}

                    {/* Tab Content 3: Anggaran & Arus Kas */}
                    {activeTab === "budget" && (
                      <div className="bg-[var(--ledger-recessed)] border border-[color:var(--ledger-hairline)] rounded-xl p-4 space-y-2.5">
                        <div className="flex items-center gap-2">
                          <HelpCircle className="w-4 h-4 text-[var(--brand-accent-ink)]" />
                          <h5 className="text-xs font-bold text-[var(--ledger-ink)]">
                            Kesehatan Arus Kas &amp; Anggaran
                          </h5>
                        </div>
                        <p className="text-xs text-[var(--ledger-muted)] leading-relaxed">
                          {analysis.budget_analysis ||
                            "Alokasi belanja bulan ini berada dalam batas wajar kapasitas operasional."}
                        </p>
                      </div>
                    )}
                  </div>

                  {/* Footer Bar: Tombol Laporan Lengkap & Info Waktu */}
                  <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 pt-2 text-[11px] text-[var(--ledger-muted)] border-t border-[color:var(--ledger-hairline)]">
                    <div>
                      Dianalisis pada: {analysis.analyzed_at}{" "}
                      {analysis.cached ? <span>(cache cepat)</span> : ""}
                    </div>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => setIsModalOpen(true)}
                      className="h-8 px-2 text-xs font-semibold text-[var(--brand-accent-ink)] hover:bg-[var(--brand-soft)] gap-1.5"
                    >
                      <FileText className="w-3.5 h-3.5" />
                      <span>Baca Laporan Selengkapnya</span>
                    </Button>
                  </div>
                </div>
              ) : null}
              </>
            )}
          </div>
        </div>
      </div>

      {/* Modal Dialog: Laporan Detail Markdown */}
      <Dialog open={isModalOpen} onOpenChange={setIsModalOpen}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto bg-[var(--ledger-surface)] border-[color:var(--ledger-hairline)] text-[var(--ledger-ink)]">
          <DialogHeader>
            <div className="flex items-center gap-2">
              <BrainCircuit className="w-5 h-5 text-[var(--brand-accent-ink)]" />
              <DialogTitle className="text-lg font-bold text-[var(--ledger-ink)]">
                Laporan Lengkap Analisis Finansial
              </DialogTitle>
            </div>
            <DialogDescription className="text-xs text-[var(--ledger-muted)]">
              Periode {analysis?.month_name} {analysis?.year} · Evaluasi AI Catatan Kerja
            </DialogDescription>
          </DialogHeader>

          <div className="py-2 space-y-4 text-xs text-[var(--ledger-ink)] leading-relaxed">
            <div className="bg-[var(--ledger-recessed)] p-4 rounded-xl border border-[color:var(--ledger-hairline)] whitespace-pre-wrap font-sans text-xs text-[var(--ledger-ink)] leading-relaxed">
              {analysis?.markdown_report}
            </div>
          </div>

          <div className="flex justify-between items-center pt-3 border-t border-[color:var(--ledger-hairline)]">
            <span className="text-[11px] text-[var(--ledger-muted)] tabular-nums">
              Skor Kesehatan: {analysis?.health_score}/100 ({analysis?.health_status})
            </span>
            <Button
              onClick={handleCopySummary}
              size="sm"
              className="bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white rounded-xl text-xs gap-1.5"
            >
              <Copy className="w-3.5 h-3.5" />
              <span>Salin Ringkasan</span>
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
