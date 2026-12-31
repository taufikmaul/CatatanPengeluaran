import React, { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { QRCodeSVG } from "qrcode.react";
import type { StorageRackSummary } from "@/types";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { BrandMark } from "@/components/common/BrandLogo";
import { Check, Copy, ExternalLink, Printer, QrCode } from "lucide-react";
import { toast } from "sonner";

interface RackLabelPrintModalProps {
  isOpen: boolean;
  onClose: () => void;
  racks: StorageRackSummary[];
}

type RackLabelLayoutMode = "a4" | "a3" | "thermal";

interface RackLabelCardProps {
  rack: StorageRackSummary;
  labelUrl: string;
  layoutMode: RackLabelLayoutMode;
  isCopied?: boolean;
  onCopyUrl?: (rack: StorageRackSummary) => void;
  showActions?: boolean;
}

const ZONE_LABELS: Record<string, string> = {
  gudang: "Gudang",
  dapur: "Dapur",
  packing: "Packing",
  display: "Display",
  lainnya: "Lainnya",
};

const RackLabelCard: React.FC<RackLabelCardProps> = ({
  rack,
  labelUrl,
  layoutMode,
  isCopied = false,
  onCopyUrl,
  showActions = false,
}) => {
  const isThermal = layoutMode === "thermal";
  const entries =
    rack.item_entries && rack.item_entries.length > 0
      ? rack.item_entries
      : (rack.item_names || []).map((name) => ({ name, layer_label: null }));
  const hasLayers = entries.some((e) => Boolean(e.layer_label?.trim()));
  const groupedLayers = useMemo(() => {
    if (!hasLayers) return [];
    const map = new Map<string, string[]>();
    for (const ent of entries) {
      const key = ent.layer_label?.trim() || "Umum";
      const list = map.get(key) || [];
      list.push(ent.name);
      map.set(key, list);
    }
    return Array.from(map.entries());
  }, [entries, hasLayers]);

  return (
    <div
      className={`border-2 border-slate-800 rounded-xl bg-white text-slate-900 break-inside-avoid ${
        isThermal ? "w-[220px] p-3" : "p-4 h-full flex flex-col justify-between"
      }`}
      style={{ breakInside: "avoid", pageBreakInside: "avoid" }}
    >
      <div className="space-y-2.5">
        {/* Header Kartu */}
        <div className="flex items-center justify-between gap-2 border-b border-slate-300 pb-1.5">
          <span className="inline-flex items-center gap-1 text-[10px] font-extrabold uppercase tracking-wider text-slate-800 truncate">
            <BrandMark size={14} variant="mono" />
            <span>{rack.rack_type === "display" ? "RAK DISPLAY" : "KARTU STOK RAK"}</span>
          </span>
          <span className="text-[10px] font-mono font-bold text-slate-900 shrink-0">
            {rack.code}
          </span>
        </div>

        {/* 1 QR Besar + Nama Rak */}
        <div className="flex flex-col items-center text-center gap-1.5">
          <div className="p-1.5 bg-white border border-slate-200 rounded-lg">
            <QRCodeSVG
              value={labelUrl}
              size={isThermal ? 112 : 124}
              level="M"
            />
          </div>
          <div>
            <p className="text-sm font-extrabold text-slate-900 leading-tight">
              {rack.name}
            </p>
            <p className="text-[10px] font-semibold text-slate-600 uppercase tracking-wide mt-0.5">
              Zona: {ZONE_LABELS[rack.zone] || rack.zone}
              {rack.asset_code ? ` · Aset ${rack.asset_code}` : ""}
            </p>
          </div>
        </div>

        {/* Daftar Nama Item di Bawah QR (dikelompokkan per Layer bila diisi) */}
        <div className="pt-2 border-t border-slate-200 text-left">
          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-1">
            Isi Rak ({entries.length} item)
          </p>
          {entries.length === 0 ? (
            <p className="text-[10px] italic text-slate-400">Belum ada item di-set.</p>
          ) : hasLayers ? (
            <div className="space-y-1.5">
              {groupedLayers.map(([layerName, names]) => (
                <div key={`${rack.id}-lyr-${layerName}`}>
                  <p className="text-[10px] font-bold text-slate-700">{layerName}:</p>
                  <ul className="text-[10.5px] text-slate-800 space-y-0.5 list-disc pl-3.5">
                    {names.map((itemName, idx) => (
                      <li key={`${rack.id}-${layerName}-${idx}`} className="leading-snug font-medium">
                        {itemName}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          ) : (
            <ul className="text-[11px] text-slate-800 space-y-0.5 list-disc pl-3.5">
              {entries.map((ent, idx) => (
                <li key={`${rack.id}-lbl-${idx}`} className="leading-snug font-medium">
                  {ent.name}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {showActions && onCopyUrl && (
        <div className="mt-3 pt-2 border-t border-dashed border-slate-300 flex items-center justify-between gap-2 text-[10px] text-slate-600 print:hidden">
          <button
            type="button"
            onClick={() => onCopyUrl(rack)}
            className="inline-flex items-center gap-1 text-blue-700 hover:underline font-medium"
          >
            {isCopied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
            Salin Link QR
          </button>
          <a
            href={labelUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-slate-700 hover:text-blue-700 font-medium"
          >
            Buka Halaman Scan
            <ExternalLink className="w-3 h-3" />
          </a>
        </div>
      )}
    </div>
  );
};

export const RackLabelPrintModal: React.FC<RackLabelPrintModalProps> = ({
  isOpen,
  onClose,
  racks,
}) => {
  const [layoutMode, setLayoutMode] = useState<RackLabelLayoutMode>("a3");
  const [copiedId, setCopiedId] = useState<number | null>(null);

  useEffect(() => {
    if (!isOpen || typeof document === "undefined") return;
    document.body.classList.add("printing-asset-labels");
    return () => {
      document.body.classList.remove("printing-asset-labels");
    };
  }, [isOpen]);

  const gridCols = layoutMode === "a3" ? 3 : 2;
  const rackRows = useMemo(() => {
    const rows: StorageRackSummary[][] = [];
    for (let i = 0; i < racks.length; i += gridCols) {
      rows.push(racks.slice(i, i + gridCols));
    }
    return rows;
  }, [racks, gridCols]);

  const pageSizeCss =
    layoutMode === "a3"
      ? "@media print { @page { size: A3 portrait; margin: 8mm; } }"
      : layoutMode === "a4"
        ? "@media print { @page { size: A4 portrait; margin: 8mm; } }"
        : "";

  const getLabelUrl = (qrToken: string) => {
    if (typeof window === "undefined") return `/app/stok-bahan/rak/${qrToken}`;
    return `${window.location.origin}/app/stok-bahan/rak/${qrToken}`;
  };

  const handleCopyUrl = (rack: StorageRackSummary) => {
    const url = getLabelUrl(rack.qr_token);
    navigator.clipboard.writeText(url);
    setCopiedId(rack.id);
    toast.success(`Link QR rak ${rack.code} disalin.`);
    setTimeout(() => setCopiedId(null), 1500);
  };

  const printPortal =
    isOpen && racks.length > 0 && typeof document !== "undefined"
      ? createPortal(
          <div className="asset-label-print-root hidden print:block bg-white text-slate-900">
            {pageSizeCss && <style>{pageSizeCss}</style>}
            {layoutMode === "a4" || layoutMode === "a3" ? (
              <div>
                {rackRows.map((row, rowIdx) => (
                  <div
                    key={row.map((r) => r.id).join("-")}
                    className={`grid items-stretch break-inside-avoid ${
                      layoutMode === "a3" ? "grid-cols-3 gap-3" : "grid-cols-2 gap-3"
                    } ${rowIdx < rackRows.length - 1 ? "mb-3" : ""}`}
                    style={{ breakInside: "avoid", pageBreakInside: "avoid" }}
                  >
                    {row.map((rack) => (
                      <RackLabelCard
                        key={rack.id}
                        rack={rack}
                        labelUrl={getLabelUrl(rack.qr_token)}
                        layoutMode={layoutMode}
                      />
                    ))}
                  </div>
                ))}
              </div>
            ) : (
              <div>
                {racks.map((rack, idx) => (
                  <div
                    key={rack.id}
                    className={`break-inside-avoid ${idx < racks.length - 1 ? "mb-3" : ""}`}
                    style={{ breakInside: "avoid", pageBreakInside: "avoid" }}
                  >
                    <RackLabelCard
                      rack={rack}
                      labelUrl={getLabelUrl(rack.qr_token)}
                      layoutMode="thermal"
                    />
                  </div>
                ))}
              </div>
            )}
          </div>,
          document.body
        )
      : null;

  return (
    <>
      <Dialog open={isOpen} onOpenChange={onClose}>
        <DialogContent
          className={`max-h-[90vh] overflow-y-auto print:hidden ${
            layoutMode === "a3" ? "max-w-5xl" : "max-w-4xl"
          }`}
        >
          <DialogHeader className="print:hidden">
            <DialogTitle className="flex items-center gap-2 text-base font-bold">
              <QrCode className="w-5 h-5 text-[var(--brand-accent-ink)]" />
              Cetak Stiker QR Rak ({racks.length} Rak)
            </DialogTitle>
            <DialogDescription className="text-xs">
              Setiap rak mendapat 1 QR Code dan daftar nama item di bawahnya. Scan QR dari kamera HP untuk transaksi ambil, kembalikan, restock, waste, opname, atau pindah rak.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-2 pb-3 border-b border-[color:var(--ledger-hairline)] print:hidden">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex flex-wrap rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-recessed)] p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setLayoutMode("a3")}
                  className={`px-3 py-1.5 rounded-lg font-semibold transition-colors ${
                    layoutMode === "a3"
                      ? "bg-[var(--ledger-surface)] text-[var(--ledger-ink)] shadow-xs"
                      : "text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
                  }`}
                >
                  Stiker A3 (3 Kolom)
                </button>
                <button
                  type="button"
                  onClick={() => setLayoutMode("a4")}
                  className={`px-3 py-1.5 rounded-lg font-semibold transition-colors ${
                    layoutMode === "a4"
                      ? "bg-[var(--ledger-surface)] text-[var(--ledger-ink)] shadow-xs"
                      : "text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
                  }`}
                >
                  Stiker A4 (2 Kolom)
                </button>
                <button
                  type="button"
                  onClick={() => setLayoutMode("thermal")}
                  className={`px-3 py-1.5 rounded-lg font-semibold transition-colors ${
                    layoutMode === "thermal"
                      ? "bg-[var(--ledger-surface)] text-[var(--ledger-ink)] shadow-xs"
                      : "text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
                  }`}
                >
                  Thermal 58mm
                </button>
              </div>

              <Button
                type="button"
                onClick={() => window.print()}
                disabled={racks.length === 0}
                className="h-9 rounded-xl bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white text-xs font-semibold gap-1.5"
              >
                <Printer className="w-4 h-4" />
                Cetak Sekarang
              </Button>
            </div>
            {layoutMode === "a3" && (
              <p className="text-[11px] text-[var(--ledger-muted)]">
                Format A3 portrait (297 x 420 mm), cocok untuk cetak stiker Vinyl/Chromo A3 di percetakan. Pastikan ukuran kertas <strong>A3</strong> dan skala <strong>100%</strong> saat print atau Save as PDF.
              </p>
            )}
          </div>

          {racks.length === 0 ? (
            <div className="py-10 text-center text-xs text-[var(--ledger-muted)]">
              Belum ada rak yang dipilih untuk dicetak.
            </div>
          ) : (
            <div
              className={
                layoutMode === "a3"
                  ? "grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5"
                  : layoutMode === "a4"
                    ? "grid grid-cols-1 sm:grid-cols-2 gap-4"
                    : "flex flex-col items-center gap-3"
              }
            >
              {racks.map((rack) => (
                <RackLabelCard
                  key={rack.id}
                  rack={rack}
                  labelUrl={getLabelUrl(rack.qr_token)}
                  layoutMode={layoutMode}
                  isCopied={copiedId === rack.id}
                  onCopyUrl={handleCopyUrl}
                  showActions
                />
              ))}
            </div>
          )}

          <DialogFooter className="print:hidden pt-2">
            <Button type="button" variant="outline" size="sm" onClick={onClose}>
              Tutup
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {printPortal}
    </>
  );
};
