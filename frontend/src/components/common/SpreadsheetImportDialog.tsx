import React, { useEffect, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import {
  importProductionExcel,
  importProductionGoogleSheet,
  importStorefrontOpnameExcel,
  importStorefrontOpnameGoogleSheet,
} from "@/lib/api";
import type {
  ProductionExcelImportResult,
  StorefrontOpnameImportResult,
} from "@/types";
import { toast } from "sonner";
import {
  AlertCircle,
  CheckCircle2,
  FileSpreadsheet,
  Link2,
  Loader2,
  SearchCheck,
  Upload,
} from "lucide-react";

type ImportSourceTab = "gsheet" | "file";

export interface SpreadsheetImportDialogProps {
  mode: "opname" | "production";
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSuccess?: () => void;
}

const OPNAME_MONTH_CHIPS = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agt", "Sept", "Okt", "Nov", "Des"] as const;

function extractImportError(err: unknown): string {
  const anyErr = err as {
    response?: { data?: { detail?: unknown; message?: string } };
    message?: string;
  };
  const detail = anyErr?.response?.data?.detail;
  if (typeof detail === "string" && detail.trim()) return detail;
  if (typeof anyErr?.response?.data?.message === "string" && anyErr.response.data.message.trim()) {
    return anyErr.response.data.message;
  }
  return anyErr?.message || "Gagal memproses workbook spreadsheet.";
}

export const SpreadsheetImportDialog: React.FC<SpreadsheetImportDialogProps> = ({
  mode,
  open,
  onOpenChange,
  onSuccess,
}) => {
  const [sourceTab, setSourceTab] = useState<ImportSourceTab>("gsheet");
  const [sheetUrl, setSheetUrl] = useState("");
  const [file, setFile] = useState<File | null>(null);

  // Production options
  const [prodYear, setProdYear] = useState("");
  const [prodMonth, setProdMonth] = useState("");

  // Opname options
  const [selectedMonths, setSelectedMonths] = useState<string[]>([]);
  const [overwriteExisting, setOverwriteExisting] = useState(false);

  const [isChecking, setIsChecking] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [previewResult, setPreviewResult] = useState<
    ProductionExcelImportResult | StorefrontOpnameImportResult | null
  >(null);

  useEffect(() => {
    if (open) {
      setErrorMsg(null);
      setPreviewResult(null);
    }
  }, [open]);

  const toggleOpnameMonth = (m: string) => {
    setPreviewResult(null);
    setSelectedMonths((prev) =>
      prev.includes(m) ? prev.filter((item) => item !== m) : [...prev, m]
    );
  };

  const hasValidInput =
    sourceTab === "gsheet" ? sheetUrl.trim().length >= 10 : file !== null;

  const executeImport = async (dryRun: boolean) => {
    setErrorMsg(null);
    if (sourceTab === "gsheet" && sheetUrl.trim().length < 10) {
      setErrorMsg("Tempel link Google Sheet atau Spreadsheet ID terlebih dahulu.");
      return;
    }
    if (sourceTab === "file" && !file) {
      setErrorMsg("Pilih file Excel (.xlsx) terlebih dahulu.");
      return;
    }

    if (dryRun) {
      setIsChecking(true);
    } else {
      setIsImporting(true);
    }

    try {
      let res: ProductionExcelImportResult | StorefrontOpnameImportResult;
      if (mode === "production") {
        const yrNum = prodYear.trim() ? Number(prodYear.trim()) : undefined;
        const moNum = prodMonth.trim() ? Number(prodMonth.trim()) : undefined;
        res =
          sourceTab === "gsheet"
            ? await importProductionGoogleSheet({
                sheet_url: sheetUrl.trim(),
                dry_run: dryRun,
                year: yrNum && Number.isFinite(yrNum) ? yrNum : undefined,
                month: moNum && Number.isFinite(moNum) ? moNum : undefined,
              })
            : await importProductionExcel(file!, {
                dry_run: dryRun,
                year: yrNum && Number.isFinite(yrNum) ? yrNum : undefined,
                month: moNum && Number.isFinite(moNum) ? moNum : undefined,
              });
      } else {
        const monthsParam = selectedMonths.length > 0 ? selectedMonths : undefined;
        res =
          sourceTab === "gsheet"
            ? await importStorefrontOpnameGoogleSheet({
                sheet_url: sheetUrl.trim(),
                dry_run: dryRun,
                months: monthsParam,
                overwrite_existing: overwriteExisting,
              })
            : await importStorefrontOpnameExcel(file!, {
                dry_run: dryRun,
                months: monthsParam,
                overwrite_existing: overwriteExisting,
              });
      }

      setPreviewResult(res);
      if (!dryRun) {
        if (mode === "production") {
          const pRes = res as ProductionExcelImportResult;
          toast.success(
            `Impor produksi selesai: ${pRes.inserted_entries} baris baru (${pRes.skipped_duplicates} duplikat dilewati).`
          );
        } else {
          const oRes = res as StorefrontOpnameImportResult;
          toast.success(
            `Impor opname selesai: ${oRes.inserted_sessions} sesi baru, ${oRes.updated_sessions} diperbarui.`
          );
        }
        onSuccess?.();
      }
    } catch (err) {
      const msg = extractImportError(err);
      setErrorMsg(msg);
      toast.error(msg);
    } finally {
      setIsChecking(false);
      setIsImporting(false);
    }
  };

  const titleText =
    mode === "opname"
      ? "Impor Opname Etalase dari Sheet"
      : "Impor Catatan Produksi dari Sheet";
  const descText =
    mode === "opname"
      ? "Unggah file Excel (.xlsx) atau tempel link Google Sheet publik (tab Jan sampai Des) lalu jalankan Cek Data sebelum menyimpan."
      : "Unggah file Excel (.xlsx) atau tempel link Google Sheet publik Catatan Produksi. Impor bersifat idempoten dan tidak mengubah saldo live Cake Stock.";

  const isBusy = isChecking || isImporting;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg bg-[var(--ledger-surface)] border-[var(--ledger-hairline)] max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-bold text-[var(--ledger-ink)]">
            <FileSpreadsheet className="w-5 h-5 text-[var(--brand-accent-ink)] shrink-0" />
            <span>{titleText}</span>
          </DialogTitle>
          <DialogDescription className="text-xs text-[var(--ledger-muted)]">
            {descText}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3.5 text-xs">
          {/* Source Selector Tabs */}
          <div
            role="tablist"
            aria-label="Sumber file impor"
            className="grid grid-cols-2 gap-1 p-1 rounded-xl border border-[var(--ledger-hairline)] bg-[var(--ledger-recessed)]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={sourceTab === "gsheet"}
              onClick={() => {
                setSourceTab("gsheet");
                setErrorMsg(null);
                setPreviewResult(null);
              }}
              className={cn(
                "ledger-press min-h-[44px] px-3 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-accent)]",
                sourceTab === "gsheet"
                  ? "bg-[var(--brand-accent)] text-white"
                  : "text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
              )}
            >
              <Link2 className="w-4 h-4 shrink-0" />
              <span>Link Google Sheet</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={sourceTab === "file"}
              onClick={() => {
                setSourceTab("file");
                setErrorMsg(null);
                setPreviewResult(null);
              }}
              className={cn(
                "ledger-press min-h-[44px] px-3 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-accent)]",
                sourceTab === "file"
                  ? "bg-[var(--brand-accent)] text-white"
                  : "text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
              )}
            >
              <Upload className="w-4 h-4 shrink-0" />
              <span>Upload File .xlsx</span>
            </button>
          </div>

          {sourceTab === "gsheet" ? (
            <div className="space-y-1.5">
              <label
                htmlFor={`gsheet-url-${mode}`}
                className="font-semibold text-[var(--ledger-ink)] block"
              >
                Link Google Sheet (Publik / Shared ke Service Account)
              </label>
              <Input
                id={`gsheet-url-${mode}`}
                value={sheetUrl}
                disabled={isBusy}
                onChange={(e) => {
                  setSheetUrl(e.target.value);
                  setPreviewResult(null);
                }}
                placeholder="https://docs.google.com/spreadsheets/d/..."
                className="h-11 rounded-xl bg-[var(--ledger-canvas)] text-xs"
              />
            </div>
          ) : (
            <div className="space-y-1.5">
              <label
                htmlFor={`xlsx-file-${mode}`}
                className="font-semibold text-[var(--ledger-ink)] block"
              >
                Pilih File Excel (.xlsx)
              </label>
              <input
                id={`xlsx-file-${mode}`}
                type="file"
                accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                disabled={isBusy}
                onChange={(e) => {
                  setFile(e.target.files?.[0] || null);
                  setPreviewResult(null);
                }}
                className="block w-full min-h-[44px] text-xs text-[var(--ledger-ink)] file:mr-3 file:py-2 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-[var(--brand-soft)] file:text-[var(--brand-soft-ink)] border border-[var(--ledger-hairline)] rounded-xl p-1.5 bg-[var(--ledger-canvas)]"
              />
              {file && (
                <p className="text-[11px] font-medium text-[var(--brand-accent-ink)] truncate">
                  File terpilih: {file.name}
                </p>
              )}
            </div>
          )}

          {/* Module-specific Options */}
          {mode === "production" ? (
            <div className="grid grid-cols-2 gap-2.5">
              <div className="space-y-1">
                <label
                  htmlFor="import-prod-year"
                  className="text-[11px] font-semibold text-[var(--ledger-muted)] block"
                >
                  Tahun (Opsional)
                </label>
                <Input
                  id="import-prod-year"
                  type="number"
                  inputMode="numeric"
                  min={2000}
                  max={2100}
                  value={prodYear}
                  disabled={isBusy}
                  onChange={(e) => {
                    setProdYear(e.target.value);
                    setPreviewResult(null);
                  }}
                  placeholder="Otomatis dari sheet"
                  className="h-11 rounded-xl bg-[var(--ledger-canvas)]"
                />
              </div>
              <div className="space-y-1">
                <label
                  htmlFor="import-prod-month"
                  className="text-[11px] font-semibold text-[var(--ledger-muted)] block"
                >
                  Bulan 1-12 (Opsional)
                </label>
                <Input
                  id="import-prod-month"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={12}
                  value={prodMonth}
                  disabled={isBusy}
                  onChange={(e) => {
                    setProdMonth(e.target.value);
                    setPreviewResult(null);
                  }}
                  placeholder="Otomatis dari sheet"
                  className="h-11 rounded-xl bg-[var(--ledger-canvas)]"
                />
              </div>
            </div>
          ) : (
            <div className="space-y-2.5">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-[var(--ledger-muted)]">
                    Filter Tab Bulan (Kosong = Semua Bulan)
                  </span>
                  {selectedMonths.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedMonths([]);
                        setPreviewResult(null);
                      }}
                      className="min-h-[44px] sm:min-h-[32px] px-2 text-[11px] font-semibold text-[var(--brand-accent-ink)] hover:underline"
                    >
                      Pilih Semua
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {OPNAME_MONTH_CHIPS.map((m) => {
                    const active = selectedMonths.includes(m);
                    return (
                      <button
                        key={m}
                        type="button"
                        aria-pressed={active}
                        onClick={() => toggleOpnameMonth(m)}
                        className={cn(
                          "ledger-press min-h-[44px] sm:min-h-[36px] min-w-[44px] px-2.5 rounded-lg border text-[11px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-accent)]",
                          active
                            ? "bg-[var(--brand-accent)] border-[var(--brand-accent)] text-white"
                            : "bg-[var(--ledger-canvas)] border-[var(--ledger-hairline)] text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
                        )}
                      >
                        {m}
                      </button>
                    );
                  })}
                </div>
              </div>

              <label className="flex items-center justify-between gap-3 rounded-xl border border-[var(--ledger-hairline)] bg-[var(--ledger-canvas)] p-2.5 cursor-pointer">
                <div>
                  <p className="text-xs font-semibold text-[var(--ledger-ink)]">
                    Timpa sesi yang sudah ada
                  </p>
                  <p className="text-[11px] text-[var(--ledger-muted)]">
                    Perbarui tanggal draft/submitted (tanggal terkunci tetap aman).
                  </p>
                </div>
                <Switch
                  checked={overwriteExisting}
                  onCheckedChange={(val) => {
                    setOverwriteExisting(val);
                    setPreviewResult(null);
                  }}
                />
              </label>
            </div>
          )}

          {/* Error State */}
          {errorMsg && (
            <div className="rounded-xl border border-[var(--signal-unpaid-border)] bg-[var(--signal-unpaid-soft)] p-3 flex items-start gap-2 text-xs text-[var(--signal-unpaid)]">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Preview / Result State */}
          {previewResult && (
            <div className="rounded-xl border border-[var(--ledger-hairline)] bg-[var(--ledger-canvas)] p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold text-[var(--ledger-ink)] flex items-center gap-1.5">
                  <CheckCircle2
                    className={cn(
                      "w-4 h-4 shrink-0",
                      previewResult.dry_run
                        ? "text-[var(--signal-dp)]"
                        : "text-[var(--signal-cleared)]"
                    )}
                  />
                  {previewResult.dry_run ? "Hasil Cek Data (Dry-Run)" : "Impor Berhasil Disimpan"}
                </span>
                <span className="font-mono text-[11px] font-semibold text-[var(--ledger-muted)]">
                  {previewResult.total_parsed_rows} baris
                </span>
              </div>

              {mode === "production" ? (
                <div className="grid grid-cols-3 gap-2 text-center pt-1">
                  <div className="rounded-lg border border-[var(--ledger-hairline)] bg-[var(--ledger-surface)] p-2">
                    <span className="text-[10px] text-[var(--ledger-muted)] block">Batch Baru</span>
                    <span className="font-mono font-bold text-sm text-[var(--ledger-ink)]">
                      {(previewResult as ProductionExcelImportResult).inserted_batches}
                    </span>
                  </div>
                  <div className="rounded-lg border border-[var(--ledger-hairline)] bg-[var(--ledger-surface)] p-2">
                    <span className="text-[10px] text-[var(--ledger-muted)] block">Entri Baru</span>
                    <span className="font-mono font-bold text-sm text-[var(--brand-accent-ink)]">
                      {(previewResult as ProductionExcelImportResult).inserted_entries}
                    </span>
                  </div>
                  <div className="rounded-lg border border-[var(--ledger-hairline)] bg-[var(--ledger-surface)] p-2">
                    <span className="text-[10px] text-[var(--ledger-muted)] block">Duplikat</span>
                    <span className="font-mono font-bold text-sm text-[var(--ledger-muted)]">
                      {(previewResult as ProductionExcelImportResult).skipped_duplicates}
                    </span>
                  </div>
                </div>
              ) : (
                <div className="space-y-2 pt-1">
                  <div className="grid grid-cols-3 gap-2 text-center">
                    <div className="rounded-lg border border-[var(--ledger-hairline)] bg-[var(--ledger-surface)] p-2">
                      <span className="text-[10px] text-[var(--ledger-muted)] block">Tanggal</span>
                      <span className="font-mono font-bold text-sm text-[var(--ledger-ink)]">
                        {(previewResult as StorefrontOpnameImportResult).date_count}
                      </span>
                    </div>
                    <div className="rounded-lg border border-[var(--ledger-hairline)] bg-[var(--ledger-surface)] p-2">
                      <span className="text-[10px] text-[var(--ledger-muted)] block">Sesi Baru</span>
                      <span className="font-mono font-bold text-sm text-[var(--brand-accent-ink)]">
                        {(previewResult as StorefrontOpnameImportResult).inserted_sessions}
                      </span>
                    </div>
                    <div className="rounded-lg border border-[var(--ledger-hairline)] bg-[var(--ledger-surface)] p-2">
                      <span className="text-[10px] text-[var(--ledger-muted)] block">Baris</span>
                      <span className="font-mono font-bold text-sm text-[var(--ledger-ink)]">
                        {(previewResult as StorefrontOpnameImportResult).total_lines}
                      </span>
                    </div>
                  </div>
                  {(previewResult as StorefrontOpnameImportResult).months_processed.length > 0 && (
                    <p className="text-[11px] text-[var(--ledger-muted)]">
                      Tab:{" "}
                      <strong className="text-[var(--ledger-ink)]">
                        {(previewResult as StorefrontOpnameImportResult).months_processed.join(", ")}
                      </strong>
                      {(previewResult as StorefrontOpnameImportResult).created_skus.length > 0 &&
                        ` · ${(previewResult as StorefrontOpnameImportResult).created_skus.length} SKU musiman diarsipkan`}
                    </p>
                  )}
                </div>
              )}

              {previewResult.warnings.length > 0 && (
                <div className="text-[11px] text-[var(--signal-dp)]">
                  Peringatan sel ({previewResult.warnings.length}): {previewResult.warnings[0]}
                </div>
              )}
            </div>
          )}
        </div>

        <DialogFooter className="gap-2 pt-2">
          <Button
            type="button"
            variant="outline"
            disabled={isBusy}
            onClick={() => onOpenChange(false)}
            className="min-h-[44px]"
          >
            Tutup
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={isBusy || !hasValidInput}
            onClick={() => executeImport(true)}
            className="min-h-[44px] gap-1.5"
          >
            {isChecking ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <SearchCheck className="w-4 h-4" />
            )}
            <span>Cek Data</span>
          </Button>
          <Button
            type="button"
            disabled={isBusy || !hasValidInput}
            onClick={() => executeImport(false)}
            className="min-h-[44px] gap-1.5 bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white font-semibold"
          >
            {isImporting ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Upload className="w-4 h-4" />
            )}
            <span>Impor Sekarang</span>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
