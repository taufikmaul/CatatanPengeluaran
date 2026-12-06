import React, { useState } from "react";
import {
  AiChatProviderId,
  AiErrorLogItem,
  AiErrorSummaryMap,
  AiProviderTestResult,
} from "@/types";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatDateTimeId } from "@/lib/formatters";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Clock,
  FlaskConical,
  Loader2,
  RefreshCw,
  Trash2,
  XCircle,
} from "lucide-react";

interface AiProviderStatusBadgeProps {
  configured: boolean;
  apiKeyConfigured: boolean;
  errorCount?: number;
  onClickErrorBadge?: () => void;
}

export const AiProviderStatusBadge: React.FC<AiProviderStatusBadgeProps> = ({
  configured,
  apiKeyConfigured,
  errorCount = 0,
  onClickErrorBadge,
}) => {
  const statusLabel = configured
    ? "Terkonfigurasi"
    : apiKeyConfigured
      ? "Belum Lengkap"
      : "Belum Diatur";

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Badge
        variant="outline"
        className={
          configured
            ? "text-xs gap-1 bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800"
            : "text-xs gap-1 bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800"
        }
      >
        {configured ? (
          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
        ) : (
          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
        )}
        <span>{statusLabel}</span>
      </Badge>

      {errorCount > 0 && (
        <button
          type="button"
          onClick={onClickErrorBadge}
          className="inline-flex items-center gap-1 rounded-full border border-rose-200 bg-rose-50 px-2.5 py-0.5 text-xs font-semibold text-rose-700 hover:bg-rose-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-300 dark:hover:bg-rose-950"
          title="Lihat log error provider ini"
        >
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>{errorCount} Error</span>
        </button>
      )}
    </div>
  );
};

interface AiProviderTestBoxProps {
  provider: AiChatProviderId;
  providerLabel: string;
  apiKeyConfigured: boolean;
  maskedKey: string;
  urlValue: string;
  modelValue: string;
  hasUnsavedChanges: boolean;
  isTesting: boolean;
  testResult: AiProviderTestResult | null;
  latestError: AiErrorLogItem | null;
  errorCount: number;
  onRunTest: () => void;
  onViewErrorLogs: () => void;
}

export const AiProviderTestBox: React.FC<AiProviderTestBoxProps> = ({
  providerLabel,
  apiKeyConfigured,
  maskedKey,
  urlValue,
  modelValue,
  hasUnsavedChanges,
  isTesting,
  testResult,
  latestError,
  errorCount,
  onRunTest,
  onViewErrorLogs,
}) => {
  const urlValid =
    urlValue.trim().startsWith("http://") || urlValue.trim().startsWith("https://");
  const modelValid = Boolean(modelValue.trim());

  const checks = [
    {
      label: "API Key",
      ok: apiKeyConfigured,
      detail: apiKeyConfigured ? maskedKey : "Belum diisi",
    },
    {
      label: "Endpoint URL",
      ok: urlValid,
      detail: urlValid ? "Valid" : "URL tidak valid",
    },
    {
      label: "Model",
      ok: modelValid,
      detail: modelValid ? modelValue.trim() : "Belum diisi",
    },
  ];

  return (
    <div className="pt-2 border-t border-slate-200/80 dark:border-slate-800 space-y-2.5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px]">
          {checks.map((item) => (
            <span
              key={item.label}
              className={
                item.ok
                  ? "inline-flex items-center gap-1 text-slate-700 dark:text-slate-300"
                  : "inline-flex items-center gap-1 text-amber-700 dark:text-amber-300 font-medium"
              }
            >
              {item.ok ? (
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
              ) : (
                <AlertCircle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
              )}
              <span>
                {item.label}: <strong className="font-semibold">{item.detail}</strong>
              </span>
            </span>
          ))}
        </div>

        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onRunTest}
          disabled={isTesting}
          className="h-10 sm:h-9 px-3.5 rounded-xl text-xs font-semibold gap-1.5 shrink-0 border-slate-300 dark:border-slate-700"
        >
          {isTesting ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <FlaskConical className="w-3.5 h-3.5" />
          )}
          <span>{isTesting ? "Menguji Koneksi..." : "Test Konfigurasi"}</span>
        </Button>
      </div>

      {hasUnsavedChanges && (
        <p className="text-[11px] text-slate-600 dark:text-slate-400">
          Tombol Test Konfigurasi menguji nilai yang sedang diisi di form. Jangan lupa klik Simpan Semua Pengaturan agar tersimpan permanen.
        </p>
      )}

      {testResult && (
        <div
          role="status"
          className={
            testResult.ok
              ? "rounded-xl border border-emerald-200 bg-emerald-50/80 p-3 text-xs text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200 space-y-1"
              : "rounded-xl border border-rose-200 bg-rose-50/80 p-3 text-xs text-rose-900 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200 space-y-1.5"
          }
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-semibold">
              {testResult.ok ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-700 dark:text-emerald-300 shrink-0" />
              ) : (
                <XCircle className="w-4 h-4 text-rose-700 dark:text-rose-300 shrink-0" />
              )}
              <span>{testResult.message}</span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              {typeof testResult.status_code === "number" && (
                <Badge variant="outline" className="text-[10px] font-mono">
                  HTTP {testResult.status_code}
                </Badge>
              )}
              {typeof testResult.latency_ms === "number" && (
                <Badge variant="outline" className="text-[10px] font-mono">
                  {testResult.latency_ms} ms
                </Badge>
              )}
            </div>
          </div>

          {testResult.ok && testResult.reply_preview && (
            <p className="text-[11px] text-emerald-800 dark:text-emerald-300 break-words">
              Respons model: <span className="font-mono">{testResult.reply_preview}</span>
            </p>
          )}

          {!testResult.ok && testResult.hint && (
            <p className="text-[11px] text-rose-800 dark:text-rose-300">
              Saran: {testResult.hint}
            </p>
          )}
        </div>
      )}

      {errorCount > 0 && latestError && (
        <div className="rounded-xl border border-rose-200 bg-rose-50/70 p-2.5 text-[11px] text-rose-900 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="min-w-0 space-y-0.5">
            <div className="font-semibold flex items-center gap-1.5">
              <AlertTriangle className="w-3.5 h-3.5 text-rose-700 dark:text-rose-300 shrink-0" />
              <span>
                Error terakhir {providerLabel} ({latestError.operation_label})
              </span>
            </div>
            <p className="text-rose-800 dark:text-rose-300 break-words">
              {latestError.error_message} ({formatDateTimeId(latestError.created_at)})
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onViewErrorLogs}
            className="h-9 sm:h-8 px-2.5 text-[11px] rounded-lg border-rose-300 text-rose-800 hover:bg-rose-100 dark:border-rose-800 dark:text-rose-200 dark:hover:bg-rose-900/50 shrink-0"
          >
            Lihat {errorCount} Log Error
          </Button>
        </div>
      )}
    </div>
  );
};

interface AiErrorLogPanelProps {
  logs: AiErrorLogItem[];
  summary: AiErrorSummaryMap;
  filterProvider: "all" | AiChatProviderId;
  onFilterChange: (provider: "all" | AiChatProviderId) => void;
  isLoading: boolean;
  isError: boolean;
  isClearing: boolean;
  onRefresh: () => void;
  onClearLogs: (provider?: AiChatProviderId) => void;
  panelRef?: React.RefObject<HTMLDivElement | null>;
}

const FILTER_OPTIONS: { value: "all" | AiChatProviderId; label: string }[] = [
  { value: "all", label: "Semua Provider" },
  { value: "sumopod", label: "Hermes AI & Sumopod" },
  { value: "openrouter", label: "OpenRouter" },
];

export const AiErrorLogPanel: React.FC<AiErrorLogPanelProps> = ({
  logs,
  summary,
  filterProvider,
  onFilterChange,
  isLoading,
  isError,
  isClearing,
  onRefresh,
  onClearLogs,
  panelRef,
}) => {
  const [confirmClear, setConfirmClear] = useState(false);

  const totalCount =
    (summary.sumopod?.error_count || 0) + (summary.openrouter?.error_count || 0);

  const countForFilter = (value: "all" | AiChatProviderId) => {
    if (value === "all") return totalCount;
    return summary[value]?.error_count || 0;
  };

  return (
    <div ref={panelRef}>
      <Card className="border-slate-200 dark:border-slate-800 shadow-sm">
        <CardHeader className="p-3.5 sm:p-4 pb-2.5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div>
              <CardTitle className="text-sm md:text-base font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <AlertTriangle className="w-5 h-5 text-rose-600 dark:text-rose-400" />
                <span>Log Error Penggunaan AI</span>
                {totalCount > 0 && (
                  <Badge
                    variant="outline"
                    className="text-xs bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800"
                  >
                    {totalCount} Tercatat
                  </Badge>
                )}
              </CardTitle>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                Mencatat kegagalan saat Hermes AI/Sumopod atau OpenRouter dipanggil (ekstraksi struk, voice note, chatbot, analisis keuangan, dan uji koneksi).
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onRefresh}
                disabled={isLoading}
                className="h-9 px-3 rounded-xl text-xs gap-1.5"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? "animate-spin" : ""}`} />
                <span>Muat Ulang</span>
              </Button>

              {totalCount > 0 && !confirmClear && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setConfirmClear(true)}
                  disabled={isClearing}
                  className="h-9 px-3 rounded-xl text-xs gap-1.5 border-rose-200 text-rose-700 hover:bg-rose-50 dark:border-rose-800 dark:text-rose-300 dark:hover:bg-rose-950/40"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>
                    {filterProvider === "all"
                      ? "Bersihkan Semua"
                      : `Bersihkan ${filterProvider === "sumopod" ? "Sumopod" : "OpenRouter"}`}
                  </span>
                </Button>
              )}

              {confirmClear && (
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    disabled={isClearing}
                    onClick={() => {
                      onClearLogs(filterProvider === "all" ? undefined : filterProvider);
                      setConfirmClear(false);
                    }}
                    className="h-9 px-3 rounded-xl text-xs bg-rose-600 hover:bg-rose-700 text-white"
                  >
                    {isClearing ? "Menghapus..." : "Konfirmasi Hapus"}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setConfirmClear(false)}
                    className="h-9 px-2.5 rounded-xl text-xs"
                  >
                    Batal
                  </Button>
                </div>
              )}
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5 pt-2">
            {FILTER_OPTIONS.map((opt) => {
              const active = filterProvider === opt.value;
              const cnt = countForFilter(opt.value);
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => {
                    setConfirmClear(false);
                    onFilterChange(opt.value);
                  }}
                  className={
                    active
                      ? "inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                      : "inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                  }
                >
                  <span>{opt.label}</span>
                  <span className="text-[11px] opacity-80">({cnt})</span>
                </button>
              );
            })}
          </div>
        </CardHeader>

        <CardContent className="p-3.5 sm:p-4 pt-0">
          {isLoading ? (
            <div className="flex items-center justify-center gap-2 py-8 text-xs text-slate-600 dark:text-slate-400">
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>Memuat log error penggunaan AI...</span>
            </div>
          ) : isError ? (
            <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <XCircle className="w-4 h-4 shrink-0" />
                <span>Gagal memuat log error AI dari server.</span>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={onRefresh}
                className="h-9 px-3 rounded-xl text-xs"
              >
                Coba Lagi
              </Button>
            </div>
          ) : logs.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/40 p-5 text-center space-y-1">
              <CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400 mx-auto" />
              <p className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                Belum ada error tercatat
              </p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Jika terjadi error saat memakai Hermes AI/Sumopod atau OpenRouter, riwayat waktu, model, status HTTP, dan detail error akan tampil di sini.
              </p>
            </div>
          ) : (
            <div className="space-y-2.5 max-h-[380px] overflow-y-auto pr-0.5">
              {logs.map((log) => (
                <div
                  key={log.id}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 p-3 space-y-1.5 text-xs"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge
                        variant="outline"
                        className={
                          log.provider === "sumopod"
                            ? "text-[11px] bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/60 dark:text-blue-300 dark:border-blue-800"
                            : "text-[11px] bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800"
                        }
                      >
                        {log.provider_label}
                      </Badge>
                      <span className="font-semibold text-slate-800 dark:text-slate-100">
                        {log.operation_label}
                      </span>
                      {typeof log.status_code === "number" && (
                        <Badge
                          variant="outline"
                          className="text-[10px] font-mono bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800"
                        >
                          HTTP {log.status_code}
                        </Badge>
                      )}
                      <Badge variant="outline" className="text-[10px] font-mono">
                        {log.error_type}
                      </Badge>
                    </div>

                    <span className="inline-flex items-center gap-1 text-[11px] text-slate-500 dark:text-slate-400 shrink-0">
                      <Clock className="w-3 h-3" />
                      {formatDateTimeId(log.created_at)}
                    </span>
                  </div>

                  <p className="text-rose-700 dark:text-rose-300 font-medium break-words">
                    {log.error_message}
                  </p>

                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400">
                    {log.model_name && (
                      <span>
                        Model: <code className="font-mono">{log.model_name}</code>
                      </span>
                    )}
                    {log.endpoint_url && (
                      <span className="break-all">
                        Endpoint: <code className="font-mono">{log.endpoint_url}</code>
                      </span>
                    )}
                  </div>

                  {log.details && (
                    <details className="pt-1">
                      <summary className="cursor-pointer inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200 select-none">
                        <ChevronDown className="w-3.5 h-3.5" />
                        <span>Detail Teknis</span>
                      </summary>
                      <pre className="mt-1.5 p-2.5 rounded-lg bg-slate-900 text-slate-100 text-[11px] font-mono whitespace-pre-wrap break-words overflow-x-auto max-h-36">
                        {log.details}
                      </pre>
                    </details>
                  )}
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
};
