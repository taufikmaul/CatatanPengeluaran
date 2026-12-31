import React, { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { QRCodeSVG } from "qrcode.react";
import { FixedAsset } from "@/types";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Printer, Copy, Check, ExternalLink, QrCode } from "lucide-react";
import { BrandMark } from "@/components/common/BrandLogo";
import { toast } from "sonner";
import { formatDateId, formatQty } from "@/lib/formatters";

interface AssetLabelPrintModalProps {
  isOpen: boolean;
  onClose: () => void;
  assets: FixedAsset[];
}

interface PrintableLabelItem {
  key: string;
  asset: FixedAsset;
  displayCode: string;
  unitNumber?: number;
  unitTotal?: number;
}

type LabelLayoutMode = "a4" | "a3" | "thermal";

interface AssetLabelCardProps {
  item: PrintableLabelItem;
  labelUrl: string;
  layoutMode: LabelLayoutMode;
  compact?: boolean;
  isCopied?: boolean;
  onCopyUrl?: (item: PrintableLabelItem) => void;
  showActions?: boolean;
}

const AssetLabelCard: React.FC<AssetLabelCardProps> = ({
  item,
  labelUrl,
  layoutMode,
  compact = false,
  isCopied = false,
  onCopyUrl,
  showActions = false,
}) => {
  const { asset, displayCode, unitNumber, unitTotal } = item;
  const isThermal = layoutMode === "thermal";
  const qty = Number(asset.qty_in_lot ?? 1);

  const headerBlock = (
    <div className="flex items-center justify-between gap-1.5 border-b border-slate-300 pb-1">
      <span
        className={`inline-flex items-center gap-1 font-extrabold uppercase tracking-wider text-slate-800 truncate ${
          compact ? "text-[8.5px]" : "text-[10px]"
        }`}
      >
        <BrandMark size={compact ? 12 : 14} variant="mono" />
        <span>{compact ? "ASET" : "CATATAN KERJA · ASET"}</span>
      </span>
      <span
        className={`font-mono font-bold text-slate-900 shrink-0 ${
          compact ? "text-[8.5px]" : "text-[10px]"
        }`}
      >
        {displayCode}
      </span>
    </div>
  );

  return (
    <div
      className={`border-2 border-slate-800 rounded-xl bg-white text-slate-900 break-inside-avoid ${
        isThermal ? "w-[220px] p-3" : compact ? "p-2.5 h-full" : "p-3.5 h-full"
      }`}
      style={{ breakInside: "avoid", pageBreakInside: "avoid" }}
    >
      {(isThermal || compact) && <div className="mb-1.5">{headerBlock}</div>}

      <div className={`flex items-start justify-between ${compact ? "gap-2" : "gap-3"}`}>
        <div className="min-w-0 flex-1 space-y-1">
          {!isThermal && !compact && headerBlock}
          <p
            className={`font-bold leading-snug line-clamp-2 text-slate-900 ${
              compact ? "text-[10.5px]" : "text-xs"
            }`}
          >
            {asset.name}
          </p>
          <div className={`text-slate-700 space-y-0.5 ${compact ? "text-[9px]" : "text-[10px]"}`}>
            <div className="truncate">
              Lokasi: <strong className="text-slate-900">{asset.location}</strong>
            </div>
            <div>
              Beli: {formatDateId(asset.purchase_date)}
              {unitNumber && unitTotal ? (
                <span className="font-semibold text-slate-900"> · Unit {unitNumber}/{unitTotal}</span>
              ) : qty > 1 ? (
                <span className="font-semibold text-slate-900"> · Qty {formatQty(qty)}</span>
              ) : null}
            </div>
            {asset.serial_number && (
              <div className="font-mono truncate">SN: {asset.serial_number}</div>
            )}
          </div>
        </div>

        <div className="shrink-0 p-1 bg-white border border-slate-200 rounded-lg">
          <QRCodeSVG
            value={labelUrl}
            size={isThermal ? 64 : compact ? 60 : 82}
            level="M"
          />
        </div>
      </div>

      {showActions && onCopyUrl && (
        <div className="mt-2 pt-1.5 border-t border-dashed border-slate-300 flex items-center justify-between gap-2 text-[10px] text-slate-600 print:hidden">
          <button
            type="button"
            onClick={() => onCopyUrl(item)}
            className="inline-flex items-center gap-1 text-blue-700 hover:underline font-medium"
          >
            {isCopied ? (
              <Check className="w-3 h-3" />
            ) : (
              <Copy className="w-3 h-3" />
            )}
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

export const AssetLabelPrintModal: React.FC<AssetLabelPrintModalProps> = ({
  isOpen,
  onClose,
  assets,
}) => {
  const [layoutMode, setLayoutMode] = useState<LabelLayoutMode>("a3");
  const [a3Cols, setA3Cols] = useState<3 | 4>(3);
  const [expandByQty, setExpandByQty] = useState(true);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen || typeof document === "undefined") return;
    document.body.classList.add("printing-asset-labels");
    return () => {
      document.body.classList.remove("printing-asset-labels");
    };
  }, [isOpen]);

  const hasMultiQtyAsset = useMemo(
    () =>
      assets.some((a) => {
        const q = Number(a.qty_in_lot ?? 1);
        return Number.isInteger(q) && q > 1 && q <= 100;
      }),
    [assets]
  );

  const printableItems = useMemo<PrintableLabelItem[]>(() => {
    const out: PrintableLabelItem[] = [];
    for (const asset of assets) {
      const q = Number(asset.qty_in_lot ?? 1);
      if (expandByQty && Number.isInteger(q) && q > 1 && q <= 100) {
        const padWidth = Math.max(2, String(q).length);
        for (let i = 1; i <= q; i += 1) {
          const seq = String(i).padStart(padWidth, "0");
          out.push({
            key: `${asset.id}-${i}`,
            asset,
            displayCode: `${asset.asset_code}-${seq}`,
            unitNumber: i,
            unitTotal: q,
          });
        }
      } else {
        out.push({
          key: String(asset.id),
          asset,
          displayCode: asset.asset_code,
        });
      }
    }
    return out;
  }, [assets, expandByQty]);

  const gridCols = layoutMode === "a3" ? a3Cols : 2;
  const isCompactA3 = layoutMode === "a3" && a3Cols === 4;

  const labelRows = useMemo(() => {
    const rows: PrintableLabelItem[][] = [];
    for (let i = 0; i < printableItems.length; i += gridCols) {
      rows.push(printableItems.slice(i, i + gridCols));
    }
    return rows;
  }, [printableItems, gridCols]);

  const pageSizeCss =
    layoutMode === "a3"
      ? "@media print { @page { size: A3 portrait; margin: 8mm; } }"
      : layoutMode === "a4"
        ? "@media print { @page { size: A4 portrait; margin: 8mm; } }"
        : "";

  const getLabelUrl = (qrToken: string) => {
    if (typeof window === "undefined") return `/app/inventaris/label/${qrToken}`;
    return `${window.location.origin}/app/inventaris/label/${qrToken}`;
  };

  const handleCopyUrl = (item: PrintableLabelItem) => {
    const url = getLabelUrl(item.asset.qr_token);
    navigator.clipboard.writeText(url);
    setCopiedKey(item.key);
    toast.success(`Link label ${item.displayCode} disalin.`);
    setTimeout(() => setCopiedKey(null), 1500);
  };

  const handlePrint = () => {
    window.print();
  };

  const printPortal =
    isOpen && printableItems.length > 0 && typeof document !== "undefined"
      ? createPortal(
          <div className="asset-label-print-root hidden print:block bg-white text-slate-900">
            {pageSizeCss && <style>{pageSizeCss}</style>}
            {layoutMode === "a4" || layoutMode === "a3" ? (
              <div>
                {labelRows.map((row, rowIdx) => (
                  <div
                    key={row.map((it) => it.key).join("-")}
                    className={`grid items-stretch break-inside-avoid ${
                      layoutMode === "a3"
                        ? a3Cols === 4
                          ? "grid-cols-4 gap-2"
                          : "grid-cols-3 gap-2.5"
                        : "grid-cols-2 gap-3"
                    } ${rowIdx < labelRows.length - 1 ? (isCompactA3 ? "mb-2" : "mb-3") : ""}`}
                    style={{ breakInside: "avoid", pageBreakInside: "avoid" }}
                  >
                    {row.map((item) => (
                      <AssetLabelCard
                        key={item.key}
                        item={item}
                        labelUrl={getLabelUrl(item.asset.qr_token)}
                        layoutMode={layoutMode}
                        compact={isCompactA3}
                      />
                    ))}
                  </div>
                ))}
              </div>
            ) : (
              <div>
                {printableItems.map((item, idx) => (
                  <div
                    key={item.key}
                    className={`break-inside-avoid ${
                      idx < printableItems.length - 1 ? "mb-3" : ""
                    }`}
                    style={{ breakInside: "avoid", pageBreakInside: "avoid" }}
                  >
                    <AssetLabelCard
                      item={item}
                      labelUrl={getLabelUrl(item.asset.qr_token)}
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
              <QrCode className="w-5 h-5 text-blue-600" />
              Cetak Label QR Inventaris Aset ({printableItems.length} Label)
            </DialogTitle>
            <DialogDescription className="text-xs">
              Scan QR pada stiker untuk melihat detail aset, masa garansi, dan riwayat maintenance langsung dari HP.
            </DialogDescription>
          </DialogHeader>

          {/* Controls */}
          <div className="space-y-2.5 pb-3 border-b border-slate-200 print:hidden">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex flex-wrap rounded-xl border border-slate-200 bg-slate-50 p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setLayoutMode("a3")}
                    className={`px-3 py-1.5 rounded-lg font-semibold transition-colors ${
                      layoutMode === "a3"
                        ? "bg-white text-slate-900 shadow-xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    Stiker A3
                  </button>
                  <button
                    type="button"
                    onClick={() => setLayoutMode("a4")}
                    className={`px-3 py-1.5 rounded-lg font-semibold transition-colors ${
                      layoutMode === "a4"
                        ? "bg-white text-slate-900 shadow-xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    Stiker A4 (2 Kolom)
                  </button>
                  <button
                    type="button"
                    onClick={() => setLayoutMode("thermal")}
                    className={`px-3 py-1.5 rounded-lg font-semibold transition-colors ${
                      layoutMode === "thermal"
                        ? "bg-white text-slate-900 shadow-xs"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    Thermal 58mm
                  </button>
                </div>

                {layoutMode === "a3" && (
                  <div className="inline-flex rounded-xl border border-slate-200 bg-slate-50 p-0.5 text-xs">
                    <button
                      type="button"
                      onClick={() => setA3Cols(3)}
                      className={`px-2.5 py-1.5 rounded-lg font-semibold transition-colors ${
                        a3Cols === 3
                          ? "bg-white text-slate-900 shadow-xs"
                          : "text-slate-600 hover:text-slate-900"
                      }`}
                    >
                      3 Kolom (~90 mm)
                    </button>
                    <button
                      type="button"
                      onClick={() => setA3Cols(4)}
                      className={`px-2.5 py-1.5 rounded-lg font-semibold transition-colors ${
                        a3Cols === 4
                          ? "bg-white text-slate-900 shadow-xs"
                          : "text-slate-600 hover:text-slate-900"
                      }`}
                    >
                      4 Kolom (~67 mm)
                    </button>
                  </div>
                )}
              </div>

              <Button
                type="button"
                onClick={handlePrint}
                disabled={printableItems.length === 0}
                className="h-9 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold gap-1.5"
              >
                <Printer className="w-4 h-4" />
                Cetak Sekarang
              </Button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
              {layoutMode === "a3" ? (
                <span>
                  Format A3 portrait (297 x 420 mm), cocok untuk stiker Vinyl/Chromo A3 di percetakan. Saat print atau Save as PDF, pilih kertas <strong>A3</strong> dan skala <strong>100%</strong>.
                </span>
              ) : layoutMode === "a4" ? (
                <span>
                  Format A4 portrait (210 x 297 mm), cocok untuk kertas stiker A4 polos (full sheet) lalu dipotong mengikuti garis tepi label.
                </span>
              ) : (
                <span>
                  Format thermal roll lebar 58 mm. Gunakan stiker thermal berperekat (bukan kertas struk biasa).
                </span>
              )}

              {hasMultiQtyAsset && (
                <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer shrink-0">
                  <input
                    type="checkbox"
                    checked={expandByQty}
                    onChange={(e) => setExpandByQty(e.target.checked)}
                    className="w-4 h-4 rounded"
                  />
                  <span>Pecah label per Qty (kode urut -01, -02, ...)</span>
                </label>
              )}
            </div>
          </div>

          {printableItems.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-500">
              Tidak ada aset yang dipilih untuk dicetak.
            </div>
          ) : (
            <div
              className={
                layoutMode === "a3"
                  ? a3Cols === 4
                    ? "grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3"
                    : "grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5"
                  : layoutMode === "a4"
                    ? "grid grid-cols-1 sm:grid-cols-2 gap-4"
                    : "flex flex-col items-center gap-3"
              }
            >
              {printableItems.map((item) => (
                <AssetLabelCard
                  key={item.key}
                  item={item}
                  labelUrl={getLabelUrl(item.asset.qr_token)}
                  layoutMode={layoutMode}
                  compact={isCompactA3}
                  isCopied={copiedKey === item.key}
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
