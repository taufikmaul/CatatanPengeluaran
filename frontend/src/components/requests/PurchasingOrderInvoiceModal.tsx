import React, { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { getBankAccounts, scanPurchasingInvoice } from "@/lib/api";
import {
  InvoiceProofInfo,
  PurchaseRequestItem,
  PurchasingConfirmExtraItemInput,
  PurchasingConfirmInvoiceItemInput,
  PurchasingConfirmOrderInvoiceInput,
  PurchasingInvoiceMatchedRow,
  PurchasingPoItemSnapshot,
} from "@/types";
import {
  DirtyCloseConfirmDialog,
  useDirtyCloseConfirm,
} from "@/components/common/DirtyCloseGuard";
import { TransferProofPreviewDialog } from "@/components/talangan/ReimburseSettleModal";
import { AdaptiveSelect } from "@/components/ui/searchable-select";
import { DatePicker } from "@/components/ui/date-picker";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatRupiah, toIsoDate } from "@/lib/formatters";
import {
  getEndOfMonthDate,
  getTempoQuickDate,
  isDpStatus,
  isPaidStatus,
} from "@/lib/paymentStatus";
import {
  AlertCircle,
  AlertTriangle,
  Camera,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileCheck,
  FileImage,
  FileText,
  Loader2,
  PackageCheck,
  RefreshCw,
  ScanLine,
  Upload,
} from "lucide-react";

const DEFAULT_UNITS = [
  "Pcs", "Box", "Kg", "Gram", "Liter", "Pack", "Sak", "Bungkus",
  "Kaleng", "Dus", "Botol", "Bal", "Roll", "Lembar", "Butir", "Ikat",
];

const DEFAULT_PAY_METHODS = ["Transfer", "Tunai", "QRIS", "Debit", "Kredit", "COD"];

interface EditableMatchedRow extends PurchasingConfirmInvoiceItemInput {
  po_item: PurchasingPoItemSnapshot;
  sync_status: string;
  match_note?: string | null;
  qty_diff: number;
  price_diff_pct?: number | null;
  warehouse_qty_diff?: number | null;
}

interface EditableExtraRow extends PurchasingConfirmExtraItemInput {
  id: string;
}

export interface PurchasingOrderInvoiceModalProps {
  isOpen: boolean;
  onClose: () => void;
  targetItems: PurchaseRequestItem[];
  supplierId?: number | null;
  supplierName: string;
  categories?: string[];
  units?: string[];
  paymentMethods?: string[];
  isSubmitting?: boolean;
  onConfirmWithInvoice: (
    payload: PurchasingConfirmOrderInvoiceInput,
    onSuccess: () => void
  ) => void;
  onMarkWaitingInvoice: (itemIds: number[], onSuccess: () => void) => void;
}

function recalcRowTotal(row: {
  qty: number;
  unit_price: number;
  shipping_fee: number;
  tax: number;
  other_fee: number;
  discount: number;
}): number {
  const base =
    Number(row.qty || 0) * Number(row.unit_price || 0) +
    Number(row.shipping_fee || 0) +
    Number(row.tax || 0) +
    Number(row.other_fee || 0) -
    Number(row.discount || 0);
  return Math.max(0, Math.round(base * 100) / 100);
}

export const PurchasingOrderInvoiceModal: React.FC<PurchasingOrderInvoiceModalProps> = ({
  isOpen,
  onClose,
  targetItems,
  supplierId,
  supplierName,
  categories = ["Bahan Kue", "Kemasan", "Operasional"],
  units = DEFAULT_UNITS,
  paymentMethods = DEFAULT_PAY_METHODS,
  isSubmitting = false,
  onConfirmWithInvoice,
  onMarkWaitingInvoice,
}) => {
  const hasPendingItems = useMemo(
    () => targetItems.some((it) => it.order_status === "PENDING"),
    [targetItems]
  );

  const [orderMode, setOrderMode] = useState<"invoice_now" | "waiting_invoice">("invoice_now");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [localPreviewUrl, setLocalPreviewUrl] = useState<string | null>(null);
  const [isScanning, setIsScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [ocrStatusMsg, setOcrStatusMsg] = useState<string | null>(null);
  const [proofInfo, setProofInfo] = useState<InvoiceProofInfo | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);

  // Invoice payment & header fields
  const [expenseDate, setExpenseDate] = useState<string>(() => new Date().toISOString().split("T")[0]);
  const [invoiceNumber, setInvoiceNumber] = useState<string>("-");
  const [invSupplierName, setInvSupplierName] = useState<string>("");
  const [payMethod, setPayMethod] = useState<string>("Transfer");
  const [payStatus, setPayStatus] = useState<string>("Lunas");
  const [dueDate, setDueDate] = useState<string>("");
  const [dpType, setDpType] = useState<"percent" | "amount">("percent");
  const [dpPercent, setDpPercent] = useState<number>(50);
  const [dpAmount, setDpAmount] = useState<number>(0);
  const [bankAccountId, setBankAccountId] = useState<number | null>(null);
  const [invoiceNotes, setInvoiceNotes] = useState<string>("");

  // Synced rows
  const [matchedRows, setMatchedRows] = useState<EditableMatchedRow[]>([]);
  const [missingPoItems, setMissingPoItems] = useState<PurchasingPoItemSnapshot[]>([]);
  const [extraRows, setExtraRows] = useState<EditableExtraRow[]>([]);
  const [formError, setFormError] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);

  const { data: bankAccounts = [] } = useQuery({
    queryKey: ["bank-accounts", "active"],
    queryFn: () => getBankAccounts(true),
    enabled: isOpen,
    staleTime: 60_000,
  });

  // Reset modal state whenever opened for new target items
  useEffect(() => {
    if (!isOpen) return;
    setOrderMode("invoice_now");
    setSelectedFile(null);
    setLocalPreviewUrl(null);
    setIsScanning(false);
    setScanError(null);
    setOcrStatusMsg(null);
    setProofInfo(null);
    setPreviewOpen(false);
    setExpenseDate(new Date().toISOString().split("T")[0]);
    setInvoiceNumber("-");
    setInvSupplierName(
      supplierName && supplierName !== "Belum Ditentukan" ? supplierName : "-"
    );
    setPayMethod("Transfer");
    setPayStatus("Lunas");
    setDueDate("");
    setDpType("percent");
    setDpPercent(50);
    setDpAmount(0);
    setBankAccountId(null);
    setInvoiceNotes("");
    setMatchedRows([]);
    setMissingPoItems([]);
    setExtraRows([]);
    setFormError(null);
  }, [isOpen, supplierName, targetItems]);

  useEffect(() => {
    return () => {
      if (localPreviewUrl && localPreviewUrl.startsWith("blob:")) {
        URL.revokeObjectURL(localPreviewUrl);
      }
    };
  }, [localPreviewUrl]);

  const isDirty = Boolean(
    isOpen &&
      (proofInfo !== null ||
        selectedFile !== null ||
        matchedRows.length > 0 ||
        orderMode === "waiting_invoice")
  );

  const closeGuard = useDirtyCloseConfirm(isDirty && !isSubmitting, onClose);

  const targetItemIds = useMemo(() => targetItems.map((it) => it.id), [targetItems]);

  const effectiveCategories = useMemo(() => {
    const base = categories.length > 0 ? categories : ["Bahan Kue", "Kemasan", "Operasional"];
    return Array.from(new Set(base));
  }, [categories]);

  const effectiveUnits = useMemo(() => {
    return Array.from(new Set([...DEFAULT_UNITS, ...units]));
  }, [units]);

  const effectivePayMethods = useMemo(() => {
    return Array.from(new Set([...DEFAULT_PAY_METHODS, ...paymentMethods]));
  }, [paymentMethods]);

  const defaultRequestId = useMemo(
    () => (targetItems.length > 0 ? targetItems[0].request_id : null),
    [targetItems]
  );

  const handleFileChosen = async (file: File) => {
    if (file.size > 10 * 1024 * 1024) {
      toast.error("Ukuran file invoice maksimal 10 MB.");
      return;
    }
    setSelectedFile(file);
    setScanError(null);
    setOcrStatusMsg(null);
    setFormError(null);

    if (localPreviewUrl && localPreviewUrl.startsWith("blob:")) {
      URL.revokeObjectURL(localPreviewUrl);
    }
    if (file.type.startsWith("image/")) {
      setLocalPreviewUrl(URL.createObjectURL(file));
    } else {
      setLocalPreviewUrl(null);
    }

    await runUploadAndScan(file);
  };

  const runUploadAndScan = async (file: File) => {
    if (targetItemIds.length === 0) return;
    setIsScanning(true);
    setScanError(null);
    setOcrStatusMsg(null);
    try {
      const res = await scanPurchasingInvoice(file, targetItemIds, supplierName);
      setProofInfo(res.proof);

      const meta = res.invoice_meta;
      if (meta.expense_date) setExpenseDate(meta.expense_date);
      if (meta.invoice_number) setInvoiceNumber(meta.invoice_number);
      if (meta.supplier_name && meta.supplier_name !== "-") {
        setInvSupplierName(meta.supplier_name);
      }
      if (meta.pay_method) setPayMethod(meta.pay_method);
      if (meta.pay_status) {
        if (isDpStatus(meta.pay_status)) {
          setPayStatus("DP / Sebagian");
        } else if (isPaidStatus(meta.pay_status)) {
          setPayStatus("Lunas");
        } else {
          setPayStatus("Belum Lunas");
        }
      }
      if (meta.due_date && meta.due_date !== "-") {
        setDueDate(meta.due_date);
      }

      const mappedMatched: EditableMatchedRow[] = (res.matched_items || []).map(
        (m: PurchasingInvoiceMatchedRow) => {
          const line = m.invoice_line;
          return {
            po_item_id: m.po_item.po_item_id,
            include: true,
            item_name: line.item_name || m.po_item.item_name,
            qty: Number(line.qty || m.po_item.qty || 1),
            unit: line.unit || m.po_item.unit || "Pcs",
            category: line.category || m.po_item.category || "Bahan Kue",
            unit_price: Number(line.unit_price || 0),
            shipping_fee: Number(line.shipping_fee || 0),
            tax: Number(line.tax || 0),
            other_fee: Number(line.other_fee || 0),
            discount: Number(line.discount || 0),
            total_price: Number(line.total_price || 0),
            master_item_id: line.master_item_id ?? m.po_item.master_item_id ?? null,
            packaging_id: line.packaging_id ?? null,
            retail_qty: line.retail_qty ?? null,
            retail_unit: line.retail_unit ?? null,
            base_qty: line.base_qty ?? null,
            base_unit: line.base_unit ?? null,
            base_unit_price: line.base_unit_price ?? null,
            notes: line.notes && line.notes !== "-" ? line.notes : "-",
            po_item: m.po_item,
            sync_status: m.sync_status,
            match_note: m.match_note,
            qty_diff: m.qty_diff,
            price_diff_pct: m.price_diff_pct,
            warehouse_qty_diff: m.warehouse_qty_diff,
          };
        }
      );

      setMatchedRows(mappedMatched);
      setMissingPoItems(res.missing_po_items || []);
      setExtraRows(
        (res.extra_invoice_items || []).map((ex, idx) => ({
          id: `extra-${idx}-${Date.now()}`,
          action: "expense_only",
          request_id: defaultRequestId,
          item_name: ex.item_name,
          qty: Number(ex.qty || 1),
          unit: ex.unit || "Pcs",
          category: ex.category || "Bahan Kue",
          unit_price: Number(ex.unit_price || 0),
          shipping_fee: Number(ex.shipping_fee || 0),
          tax: Number(ex.tax || 0),
          other_fee: Number(ex.other_fee || 0),
          discount: Number(ex.discount || 0),
          total_price: Number(ex.total_price || 0),
          master_item_id: ex.master_item_id ?? null,
          packaging_id: ex.packaging_id ?? null,
          retail_qty: ex.retail_qty ?? null,
          retail_unit: ex.retail_unit ?? null,
          base_qty: ex.base_qty ?? null,
          base_unit: ex.base_unit ?? null,
          base_unit_price: ex.base_unit_price ?? null,
          notes: ex.notes && ex.notes !== "-" ? ex.notes : "-",
        }))
      );

      if (res.ocr_skipped) {
        setOcrStatusMsg(
          "Lampiran PDF tersimpan. OCR otomatis khusus gambar, silakan periksa nominal dan lengkapi rincian di bawah."
        );
      } else if (!res.ocr_ok && res.ocr_error) {
        setOcrStatusMsg(res.ocr_error);
      } else {
        toast.success(
          `OCR selesai: ${mappedMatched.length} item PO terhubung${
            (res.missing_po_items || []).length > 0
              ? `, ${res.missing_po_items.length} belum ada di nota`
              : ""
          }.`
        );
      }
    } catch (err: any) {
      const msg = err?.response?.data?.detail || "Gagal mengunggah atau memindai file invoice.";
      setScanError(msg);
      toast.error(msg);
    } finally {
      setIsScanning(false);
    }
  };

  const updateMatchedRow = (poItemId: number, patch: Partial<EditableMatchedRow>) => {
    setMatchedRows((prev) =>
      prev.map((row) => {
        if (row.po_item_id !== poItemId) return row;
        const next = { ...row, ...patch };
        if (
          "qty" in patch ||
          "unit_price" in patch ||
          "shipping_fee" in patch ||
          "tax" in patch ||
          "other_fee" in patch ||
          "discount" in patch
        ) {
          next.total_price = recalcRowTotal(next);
          next.qty_diff = Number((next.qty - row.po_item.qty).toFixed(4));
        }
        return next;
      })
    );
  };

  const updateExtraRow = (rowId: string, patch: Partial<EditableExtraRow>) => {
    setExtraRows((prev) =>
      prev.map((row) => {
        if (row.id !== rowId) return row;
        const next = { ...row, ...patch };
        if (
          "qty" in patch ||
          "unit_price" in patch ||
          "shipping_fee" in patch ||
          "tax" in patch ||
          "other_fee" in patch ||
          "discount" in patch
        ) {
          next.total_price = recalcRowTotal(next);
        }
        return next;
      })
    );
  };

  const summary = useMemo(() => {
    const included = matchedRows.filter((r) => r.include);
    const activeExtras = extraRows.filter((e) => e.action !== "ignore");
    const grandTotal =
      included.reduce((s, r) => s + Number(r.total_price || 0), 0) +
      activeExtras.reduce((s, e) => s + Number(e.total_price || 0), 0);
    const poEstimated = targetItems.reduce(
      (s, it) => s + (it.estimated_price && it.estimated_price > 0 ? it.estimated_price * it.qty : 0),
      0
    );
    return {
      includedCount: included.length,
      extraActiveCount: activeExtras.length,
      grandTotal,
      poEstimated,
    };
  }, [matchedRows, extraRows, targetItems]);

  const showDueDateField = !isPaidStatus(payStatus);
  const showDpFields = isDpStatus(payStatus);
  const showBankField = isPaidStatus(payStatus) || isDpStatus(payStatus);

  const computedDpRupiah = useMemo(() => {
    if (!showDpFields) return 0;
    if (dpType === "percent") {
      return Math.round((summary.grandTotal * Number(dpPercent || 0)) / 100);
    }
    return Number(dpAmount || 0);
  }, [showDpFields, dpType, dpPercent, dpAmount, summary.grandTotal]);

  const handleSubmitConfirm = (e?: React.FormEvent) => {
    e?.preventDefault();
    if (isSubmitting || isScanning) return;
    setFormError(null);

    if (orderMode === "waiting_invoice") {
      const pendingIds = targetItems
        .filter((it) => it.order_status === "PENDING")
        .map((it) => it.id);
      if (pendingIds.length === 0) {
        setFormError("Semua item yang dipilih sudah berstatus dipesan.");
        return;
      }
      onMarkWaitingInvoice(pendingIds, onClose);
      return;
    }

    if (!proofInfo) {
      setFormError("Unggah foto atau PDF invoice terlebih dahulu.");
      return;
    }

    const included = matchedRows.filter((r) => r.include);
    const activeExtras = extraRows.filter((r) => r.action !== "ignore");
    if (included.length === 0 && activeExtras.length === 0) {
      setFormError("Centang minimal 1 item invoice untuk disimpan dan ditandai dipesan.");
      return;
    }

    for (const row of included) {
      if (row.total_price <= 0) {
        setFormError(`Nominal total untuk "${row.item_name}" harus lebih dari Rp 0.`);
        return;
      }
    }
    for (const ex of activeExtras) {
      if (ex.total_price <= 0) {
        setFormError(`Nominal total untuk item tambahan "${ex.item_name}" harus lebih dari Rp 0.`);
        return;
      }
    }

    if (showDpFields) {
      if (computedDpRupiah <= 0) {
        setFormError("Nominal DP awal harus lebih dari Rp 0.");
        return;
      }
      if (summary.grandTotal > 0 && computedDpRupiah >= summary.grandTotal) {
        setFormError("Nominal DP tidak boleh sama atau melebihi total invoice. Pilih Lunas.");
        return;
      }
      if (!dueDate.trim() || dueDate.trim() === "-") {
        setFormError("Tanggal jatuh tempo wajib diisi untuk pembayaran DP.");
        return;
      }
    } else if (!isPaidStatus(payStatus) && payMethod.toUpperCase() !== "COD") {
      if (!dueDate.trim() || dueDate.trim() === "-") {
        setFormError("Tanggal jatuh tempo wajib diisi untuk transaksi Tempo / Belum Lunas.");
        return;
      }
    }

    const payload: PurchasingConfirmOrderInvoiceInput = {
      invoice_proof_id: proofInfo.id,
      expense_date: expenseDate,
      invoice_number: invoiceNumber.trim() || "-",
      supplier_id: supplierId ?? null,
      supplier_name: invSupplierName.trim() || "-",
      pay_method: payMethod,
      pay_status: payStatus,
      due_date: dueDate.trim() || "-",
      paid_amount: showDpFields ? computedDpRupiah : isPaidStatus(payStatus) ? summary.grandTotal : 0,
      dp_type: showDpFields ? dpType : null,
      dp_percent: showDpFields && dpType === "percent" ? Number(dpPercent) : null,
      bank_account_id: showBankField ? bankAccountId : null,
      notes: invoiceNotes.trim() || "-",
      matched_items: matchedRows.map(({ po_item: _po, sync_status: _ss, match_note: _mn, qty_diff: _qd, price_diff_pct: _pd, warehouse_qty_diff: _wd, ...rest }) => rest),
      extra_items: extraRows.map(({ id: _id, ...rest }) => rest),
    };

    onConfirmWithInvoice(payload, onClose);
  };

  return (
    <>
      <Dialog
        open={isOpen}
        onOpenChange={(open) => {
          if (!open) closeGuard.requestClose();
        }}
      >
        <DialogContent
          className="w-[calc(100vw-1rem)] sm:w-[95vw] sm:max-w-3xl lg:max-w-5xl max-h-[94dvh] flex flex-col p-0 overflow-hidden bg-[var(--ledger-surface)] border-[color:var(--ledger-hairline)] shadow-xl rounded-xl"
        >
          <DialogHeader className="px-4 sm:px-6 py-3.5 border-b border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] shrink-0 text-left">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 pr-7">
              <div className="min-w-0">
                <DialogTitle className="text-base font-bold tracking-tight text-[var(--ledger-ink)] flex items-center gap-2">
                  <FileCheck className="w-4 h-4 text-[var(--brand-accent-ink)] shrink-0" />
                  <span>
                    {hasPendingItems
                      ? "Konfirmasi Pesanan & Upload Invoice"
                      : "Upload Invoice Supplier"}
                  </span>
                </DialogTitle>
                <p className="text-xs text-[var(--ledger-muted)] mt-0.5 truncate">
                  {supplierName || "Supplier"} · {targetItems.length} item PO dipilih
                </p>
              </div>

              {hasPendingItems && (
                <div
                  role="tablist"
                  aria-label="Pilih cara pemesanan"
                  className="flex items-center gap-1 p-0.5 bg-[var(--ledger-recessed)] border border-[color:var(--ledger-hairline)] rounded-lg shrink-0 w-full sm:w-auto"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={orderMode === "invoice_now"}
                    onClick={() => {
                      setOrderMode("invoice_now");
                      setFormError(null);
                    }}
                    className={`flex-1 sm:flex-initial min-h-[40px] sm:min-h-[34px] px-3 text-xs font-semibold rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-accent)] ${
                      orderMode === "invoice_now"
                        ? "bg-[var(--ledger-surface)] text-[var(--ledger-ink)] shadow-2xs"
                        : "text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
                    }`}
                  >
                    Upload Invoice Sekarang
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={orderMode === "waiting_invoice"}
                    onClick={() => {
                      setOrderMode("waiting_invoice");
                      setFormError(null);
                    }}
                    className={`flex-1 sm:flex-initial min-h-[40px] sm:min-h-[34px] px-3 text-xs font-semibold rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-accent)] ${
                      orderMode === "waiting_invoice"
                        ? "bg-[var(--ledger-surface)] text-[var(--ledger-ink)] shadow-2xs"
                        : "text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
                    }`}
                  >
                    Nota Ikut Barang
                  </button>
                </div>
              )}
            </div>
          </DialogHeader>

          <form
            noValidate
            onSubmit={handleSubmitConfirm}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                handleSubmitConfirm();
              }
            }}
            className="flex-1 flex flex-col min-h-0 overflow-hidden"
          >
            <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 space-y-4">
              {orderMode === "waiting_invoice" ? (
                <div className="space-y-4">
                  <div className="p-4 rounded-xl border border-[var(--signal-pending-border)] bg-[var(--signal-pending-soft)] text-xs text-[var(--ledger-ink)] space-y-2">
                    <div className="flex items-center gap-2 font-bold text-[var(--signal-pending)]">
                      <Clock className="w-4 h-4 shrink-0" />
                      <span>Pesan Dulu (Nota Datang Bersama Barang Fisik)</span>
                    </div>
                    <p className="leading-relaxed text-[var(--ledger-ink)]">
                      Item di bawah akan ditandai <strong>ORDERED</strong> agar langsung muncul di antrean pemeriksaan fisik Gudang, sementara status tagihannya ditandai <strong>Menunggu Invoice</strong> di tab Purchasing sampai Anda mengunggah foto/PDF notanya.
                    </p>
                  </div>

                  <div className="rounded-xl border border-[color:var(--ledger-hairline)] divide-y divide-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)]">
                    {targetItems.map((it) => (
                      <div key={it.id} className="p-3 flex items-center justify-between gap-2 text-xs">
                        <div className="min-w-0">
                          <span className="font-semibold text-[var(--ledger-ink)] block truncate">
                            {it.item_name}
                          </span>
                          <span className="font-mono text-[11px] text-[var(--ledger-muted)]">
                            {it.request_number || `#REQ-${it.request_id}`}
                          </span>
                        </div>
                        <Badge variant="outline" className="font-mono tabular-nums text-xs shrink-0">
                          {it.qty} {it.unit}
                        </Badge>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <>
                  {/* Area Upload & Pratinjau Dokumen Invoice */}
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
                    <div className="lg:col-span-5">
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept=".jpg,.jpeg,.png,.webp,.gif,.heic,.pdf,image/*,application/pdf"
                        className="hidden"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) handleFileChosen(f);
                          e.target.value = "";
                        }}
                      />
                      <input
                        ref={cameraInputRef}
                        type="file"
                        accept="image/*"
                        capture="environment"
                        className="hidden"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) handleFileChosen(f);
                          e.target.value = "";
                        }}
                      />

                      <div
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={(e) => {
                          e.preventDefault();
                          const f = e.dataTransfer.files?.[0];
                          if (f) handleFileChosen(f);
                        }}
                        className="border border-dashed border-[color:var(--ledger-hairline)] rounded-xl p-4 bg-[var(--ledger-recessed)]/50 space-y-3"
                      >
                        {isScanning ? (
                          <div className="py-6 text-center space-y-2">
                            <Loader2 className="w-7 h-7 animate-spin text-[var(--brand-accent-ink)] mx-auto" />
                            <p className="text-xs font-semibold text-[var(--ledger-ink)]">
                              Mengunggah & memindai invoice...
                            </p>
                            <p className="text-[11px] text-[var(--ledger-muted)]">
                              Mencocokkan otomatis dengan {targetItems.length} item PO terpilih.
                            </p>
                          </div>
                        ) : proofInfo ? (
                          <div className="space-y-3">
                            {localPreviewUrl ? (
                              <div className="rounded-lg border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] overflow-hidden max-h-48 flex items-center justify-center">
                                <img
                                  src={localPreviewUrl}
                                  alt={proofInfo.filename}
                                  className="max-h-48 w-auto object-contain"
                                />
                              </div>
                            ) : (
                              <div className="p-3 rounded-lg border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] flex items-center gap-2.5">
                                <FileText className="w-6 h-6 text-[var(--brand-accent-ink)] shrink-0" />
                                <div className="min-w-0 flex-1">
                                  <p className="text-xs font-semibold text-[var(--ledger-ink)] truncate">
                                    {proofInfo.filename}
                                  </p>
                                  <p className="text-[11px] text-[var(--ledger-muted)] font-mono">
                                    {(proofInfo.file_size / 1024).toFixed(1)} KB · {proofInfo.is_pdf ? "Dokumen PDF" : "Gambar"}
                                  </p>
                                </div>
                              </div>
                            )}

                            <div className="flex flex-wrap items-center gap-2">
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => setPreviewOpen(true)}
                                className="min-h-[40px] sm:min-h-[34px] text-xs gap-1.5"
                              >
                                <ExternalLink className="w-3.5 h-3.5" />
                                <span>Pratinjau</span>
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => fileInputRef.current?.click()}
                                className="min-h-[40px] sm:min-h-[34px] text-xs gap-1.5"
                              >
                                <RefreshCw className="w-3.5 h-3.5" />
                                <span>Ganti File</span>
                              </Button>
                              {selectedFile && !proofInfo.is_pdf && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  onClick={() => runUploadAndScan(selectedFile)}
                                  className="min-h-[40px] sm:min-h-[34px] text-xs gap-1.5"
                                >
                                  <ScanLine className="w-3.5 h-3.5" />
                                  <span>Scan Ulang</span>
                                </Button>
                              )}
                            </div>
                          </div>
                        ) : (
                          <div className="py-4 text-center space-y-3">
                            <FileImage className="w-7 h-7 text-[var(--ledger-muted)] mx-auto" />
                            <div className="space-y-1">
                              <p className="text-xs font-semibold text-[var(--ledger-ink)]">
                                Unggah Foto Nota atau File PDF Invoice
                              </p>
                              <p className="text-[11px] text-[var(--ledger-muted)] leading-relaxed">
                                Foto/gambar otomatis dibaca OCR & disandingkan ke PO. PDF disimpan sebagai lampiran dokumen.
                              </p>
                            </div>
                            <div className="flex flex-wrap items-center justify-center gap-2">
                              <Button
                                type="button"
                                size="sm"
                                onClick={() => fileInputRef.current?.click()}
                                className="min-h-[44px] sm:min-h-[36px] px-3.5 text-xs font-semibold bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white gap-1.5"
                              >
                                <Upload className="w-3.5 h-3.5" />
                                <span>Pilih Foto / PDF</span>
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => cameraInputRef.current?.click()}
                                className="min-h-[44px] sm:min-h-[36px] px-3 text-xs font-semibold gap-1.5"
                              >
                                <Camera className="w-3.5 h-3.5" />
                                <span>Ambil Foto</span>
                              </Button>
                            </div>
                          </div>
                        )}

                        {scanError && (
                          <div
                            role="alert"
                            className="p-2.5 rounded-lg border border-[var(--signal-unpaid-border)] bg-[var(--signal-unpaid-soft)] text-xs text-[var(--signal-unpaid)] flex items-start gap-2"
                          >
                            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                            <div className="flex-1 space-y-1">
                              <p>{scanError}</p>
                              {selectedFile && (
                                <button
                                  type="button"
                                  onClick={() => runUploadAndScan(selectedFile)}
                                  className="font-semibold underline"
                                >
                                  Coba upload ulang
                                </button>
                              )}
                            </div>
                          </div>
                        )}

                        {ocrStatusMsg && !scanError && (
                          <div className="p-2.5 rounded-lg border border-[var(--signal-pending-border)] bg-[var(--signal-pending-soft)] text-xs text-[var(--ledger-ink)] flex items-start gap-2">
                            <AlertTriangle className="w-4 h-4 text-[var(--signal-pending)] shrink-0 mt-0.5" />
                            <span>{ocrStatusMsg}</span>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Panel Ketentuan Pembayaran & Info Faktur */}
                    <div className="lg:col-span-7 space-y-3 p-4 rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)]">
                      <h4 className="text-xs font-bold text-[var(--ledger-ink)] uppercase tracking-wide">
                        Rincian Faktur & Status Pembayaran
                      </h4>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div className="space-y-1">
                          <label className="text-xs font-semibold text-[var(--ledger-ink)]">
                            Tanggal Invoice
                          </label>
                          <DatePicker
                            value={expenseDate}
                            onChange={(d) => setExpenseDate(toIsoDate(d))}
                            className="w-full h-10 sm:h-9 text-xs"
                          />
                        </div>

                        <div className="space-y-1">
                          <label className="text-xs font-semibold text-[var(--ledger-ink)]">
                            Nomor Invoice / Nota
                          </label>
                          <Input
                            value={invoiceNumber}
                            onChange={(e) => setInvoiceNumber(e.target.value)}
                            placeholder="Contoh: INV-2026-001"
                            className="h-10 sm:h-9 text-xs font-mono"
                          />
                        </div>

                        <div className="space-y-1">
                          <label className="text-xs font-semibold text-[var(--ledger-ink)]">
                            Supplier
                          </label>
                          <Input
                            value={invSupplierName}
                            onChange={(e) => setInvSupplierName(e.target.value)}
                            placeholder="Nama toko / vendor"
                            className="h-10 sm:h-9 text-xs"
                          />
                        </div>

                        <div className="space-y-1">
                          <label className="text-xs font-semibold text-[var(--ledger-ink)]">
                            Metode Pembayaran
                          </label>
                          <AdaptiveSelect
                            value={payMethod}
                            onValueChange={(v) => setPayMethod(v || "Transfer")}
                            options={effectivePayMethods.map((pm) => ({ value: pm, label: pm }))}
                            className="h-10 sm:h-9 text-xs"
                          />
                        </div>

                        <div className="space-y-1">
                          <label className="text-xs font-semibold text-[var(--ledger-ink)]">
                            Status Pembayaran
                          </label>
                          <AdaptiveSelect
                            value={payStatus}
                            onValueChange={(v) => setPayStatus(v || "Lunas")}
                            options={[
                              { value: "Lunas", label: "Lunas" },
                              { value: "DP / Sebagian", label: "DP / Sebagian" },
                              { value: "Belum Lunas", label: "Belum Lunas (Tempo / Hutang)" },
                            ]}
                            className="h-10 sm:h-9 text-xs"
                          />
                        </div>

                        {showBankField && (
                          <div className="space-y-1">
                            <label className="text-xs font-semibold text-[var(--ledger-ink)]">
                              Rekening Sumber (Opsional)
                            </label>
                            <AdaptiveSelect
                              value={bankAccountId ? String(bankAccountId) : "__NONE__"}
                              onValueChange={(v) =>
                                setBankAccountId(v && v !== "__NONE__" ? Number(v) : null)
                              }
                              options={[
                                { value: "__NONE__", label: "Pilih otomatis / belum ditentukan" },
                                ...bankAccounts.map((acc) => ({
                                  value: String(acc.id),
                                  label: acc.name,
                                  sublabel: acc.bank_name,
                                })),
                              ]}
                              className="h-10 sm:h-9 text-xs"
                            />
                          </div>
                        )}
                      </div>

                      {showDueDateField && (
                        <div className="pt-2 border-t border-[color:var(--ledger-hairline)] space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <label className="text-xs font-semibold text-[var(--ledger-ink)]">
                              Tanggal Jatuh Tempo {payMethod.toUpperCase() === "COD" ? "(Opsional COD)" : "(Wajib Tempo/DP)"}
                            </label>
                            <div className="flex flex-wrap items-center gap-1.5">
                              {[
                                { label: "+7 Hari", val: getTempoQuickDate(7, expenseDate) },
                                { label: "+14 Hari", val: getTempoQuickDate(14, expenseDate) },
                                { label: "+30 Hari", val: getTempoQuickDate(30, expenseDate) },
                                { label: "Akhir Bulan", val: getEndOfMonthDate(expenseDate) },
                              ].map((chip) => (
                                <button
                                  key={chip.label}
                                  type="button"
                                  onClick={() => setDueDate(chip.val)}
                                  className="px-2.5 py-1 min-h-[32px] rounded-md border border-[color:var(--ledger-hairline)] bg-[var(--ledger-recessed)] text-[11px] font-semibold text-[var(--ledger-ink)] hover:border-[var(--brand-accent)]"
                                >
                                  {chip.label}
                                </button>
                              ))}
                            </div>
                          </div>
                          <DatePicker
                            value={dueDate}
                            onChange={(d) => setDueDate(toIsoDate(d))}
                            placeholder="Pilih tanggal jatuh tempo..."
                            className="w-full h-10 sm:h-9 text-xs"
                          />
                        </div>
                      )}

                      {showDpFields && (
                        <div className="pt-2 border-t border-[color:var(--ledger-hairline)] grid grid-cols-1 sm:grid-cols-3 gap-2.5 items-end">
                          <div className="space-y-1">
                            <label className="text-xs font-semibold text-[var(--ledger-ink)]">
                              Skema DP
                            </label>
                            <AdaptiveSelect
                              value={dpType}
                              onValueChange={(v) => setDpType(v === "amount" ? "amount" : "percent")}
                              options={[
                                { value: "percent", label: "Persentase (%)" },
                                { value: "amount", label: "Nominal Rupiah" },
                              ]}
                              className="h-10 sm:h-9 text-xs"
                            />
                          </div>
                          <div className="space-y-1">
                            <label className="text-xs font-semibold text-[var(--ledger-ink)]">
                              {dpType === "percent" ? "Persen DP (%)" : "Nominal DP (Rp)"}
                            </label>
                            {dpType === "percent" ? (
                              <Input
                                type="number"
                                min={1}
                                max={99}
                                value={dpPercent}
                                onChange={(e) => setDpPercent(Number(e.target.value) || 0)}
                                className="h-10 sm:h-9 text-xs tabular-nums"
                              />
                            ) : (
                              <Input
                                type="number"
                                min={1}
                                value={dpAmount}
                                onChange={(e) => setDpAmount(Number(e.target.value) || 0)}
                                className="h-10 sm:h-9 text-xs tabular-nums"
                              />
                            )}
                          </div>
                          <div className="p-2 rounded-lg bg-[var(--ledger-recessed)] text-xs">
                            <span className="text-[11px] text-[var(--ledger-muted)] block">
                              DP Dibayar Awal
                            </span>
                            <span className="font-bold font-mono tabular-nums text-[var(--ledger-ink)]">
                              {formatRupiah(computedDpRupiah)}
                            </span>
                          </div>
                        </div>
                      )}

                      <div className="space-y-1">
                        <label className="text-xs font-semibold text-[var(--ledger-ink)]">
                          Catatan Tambahan (Opsional)
                        </label>
                        <Input
                          value={invoiceNotes}
                          onChange={(e) => setInvoiceNotes(e.target.value)}
                          placeholder="Catatan pembayaran atau pengiriman..."
                          className="h-10 sm:h-9 text-xs"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Hasil Sinkronisasi Item PO vs Invoice */}
                  {matchedRows.length > 0 && (
                    <div className="space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h4 className="text-xs font-bold text-[var(--ledger-ink)] uppercase tracking-wide">
                          Sinkronisasi Item PO vs Invoice ({matchedRows.length} item)
                        </h4>
                        <span className="text-[11px] text-[var(--ledger-muted)]">
                          Centang item yang dibeli pada invoice ini. Item yang tidak dicentang tetap menunggu di antrean PO.
                        </span>
                      </div>

                      <div className="space-y-2.5">
                        {matchedRows.map((row) => {
                          const isExact = row.sync_status === "EXACT";
                          const isQtyDiff = row.sync_status === "QTY_DIFF";
                          const isPriceDiff = row.sync_status === "PRICE_DIFF";
                          return (
                            <div
                              key={row.po_item_id}
                              className={`p-3.5 rounded-xl border transition-colors space-y-3 ${
                                row.include
                                  ? "border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)]"
                                  : "border-[color:var(--ledger-hairline)] bg-[var(--ledger-recessed)]/60 opacity-65"
                              }`}
                            >
                              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                                <label className="flex items-start gap-2.5 cursor-pointer min-h-[44px] sm:min-h-0">
                                  <input
                                    type="checkbox"
                                    checked={row.include}
                                    onChange={(e) =>
                                      updateMatchedRow(row.po_item_id, { include: e.target.checked })
                                    }
                                    className="mt-1 h-4 w-4 accent-[var(--brand-accent)]"
                                  />
                                  <div className="min-w-0">
                                    <div className="flex flex-wrap items-center gap-2">
                                      <span className="text-xs font-bold text-[var(--ledger-ink)]">
                                        {row.po_item.item_name}
                                      </span>
                                      <span className="font-mono text-[11px] text-[var(--ledger-muted)]">
                                        {row.po_item.request_number}
                                      </span>
                                      <Badge variant="outline" className="text-[11px] font-mono tabular-nums">
                                        PO: {row.po_item.qty} {row.po_item.unit}
                                      </Badge>
                                      {row.po_item.qty_received !== null &&
                                        row.po_item.qty_received !== undefined && (
                                          <Badge
                                            variant="outline"
                                            className="text-[11px] font-mono tabular-nums border-[var(--signal-transfer-border)] text-[var(--signal-transfer)]"
                                          >
                                            <PackageCheck className="w-3 h-3 mr-1" />
                                            Fisik Gudang: {row.po_item.qty_received} {row.po_item.unit}
                                          </Badge>
                                        )}
                                    </div>
                                    {row.match_note && (
                                      <p className="text-[11px] text-[var(--ledger-muted)] mt-0.5">
                                        {row.match_note}
                                      </p>
                                    )}
                                  </div>
                                </label>

                                <div className="flex items-center gap-1.5 shrink-0 self-end sm:self-center">
                                  {isExact && (
                                    <Badge className="bg-[var(--signal-cleared-soft)] text-[var(--signal-cleared)] border border-[var(--signal-cleared-border)] text-[11px] gap-1">
                                      <CheckCircle2 className="w-3 h-3" /> Cocok
                                    </Badge>
                                  )}
                                  {isQtyDiff && (
                                    <Badge className="bg-[var(--signal-pending-soft)] text-[var(--signal-pending)] border border-[var(--signal-pending-border)] text-[11px] gap-1">
                                      <AlertTriangle className="w-3 h-3" /> Selisih Qty ({row.qty_diff > 0 ? `+${row.qty_diff}` : row.qty_diff})
                                    </Badge>
                                  )}
                                  {isPriceDiff && (
                                    <Badge className="bg-[var(--signal-pending-soft)] text-[var(--signal-pending)] border border-[var(--signal-pending-border)] text-[11px] gap-1">
                                      <AlertTriangle className="w-3 h-3" /> Beda Harga ({row.price_diff_pct && row.price_diff_pct > 0 ? `+${row.price_diff_pct}%` : `${row.price_diff_pct}%`})
                                    </Badge>
                                  )}
                                  {row.sync_status === "MANUAL_PDF" && (
                                    <Badge variant="outline" className="text-[11px] gap-1">
                                      <FileText className="w-3 h-3" /> Input Manual
                                    </Badge>
                                  )}
                                </div>
                              </div>

                              {row.include && (
                                <div className="grid grid-cols-2 sm:grid-cols-6 gap-2.5 pt-2 border-t border-[color:var(--ledger-hairline)]">
                                  <div className="col-span-2 sm:col-span-2 space-y-1">
                                    <label className="text-[11px] font-medium text-[var(--ledger-muted)]">
                                      Nama Item Invoice
                                    </label>
                                    <Input
                                      value={row.item_name}
                                      onChange={(e) =>
                                        updateMatchedRow(row.po_item_id, { item_name: e.target.value })
                                      }
                                      className="h-9 text-xs"
                                    />
                                  </div>

                                  <div className="space-y-1">
                                    <label className="text-[11px] font-medium text-[var(--ledger-muted)]">
                                      Qty Invoice
                                    </label>
                                    <Input
                                      type="number"
                                      step="any"
                                      min="0.01"
                                      value={row.qty}
                                      onChange={(e) =>
                                        updateMatchedRow(row.po_item_id, {
                                          qty: parseFloat(e.target.value) || 0,
                                        })
                                      }
                                      className="h-9 text-xs font-mono tabular-nums font-bold"
                                    />
                                  </div>

                                  <div className="space-y-1">
                                    <label className="text-[11px] font-medium text-[var(--ledger-muted)]">
                                      Satuan
                                    </label>
                                    <AdaptiveSelect
                                      value={row.unit}
                                      onValueChange={(v) =>
                                        updateMatchedRow(row.po_item_id, { unit: v || "Pcs" })
                                      }
                                      options={effectiveUnits.map((u) => ({ value: u, label: u }))}
                                      creatable={true}
                                      className="h-9 text-xs"
                                    />
                                  </div>

                                  <div className="space-y-1">
                                    <label className="text-[11px] font-medium text-[var(--ledger-muted)]">
                                      Harga Satuan
                                    </label>
                                    <Input
                                      type="number"
                                      step="any"
                                      min="0"
                                      value={row.unit_price}
                                      onChange={(e) =>
                                        updateMatchedRow(row.po_item_id, {
                                          unit_price: parseFloat(e.target.value) || 0,
                                        })
                                      }
                                      className="h-9 text-xs font-mono tabular-nums"
                                    />
                                  </div>

                                  <div className="space-y-1">
                                    <label className="text-[11px] font-medium text-[var(--ledger-muted)]">
                                      Total Baris (Rp)
                                    </label>
                                    <Input
                                      type="number"
                                      step="any"
                                      min="0"
                                      value={row.total_price}
                                      onChange={(e) =>
                                        updateMatchedRow(row.po_item_id, {
                                          total_price: parseFloat(e.target.value) || 0,
                                        })
                                      }
                                      className="h-9 text-xs font-mono tabular-nums font-bold"
                                    />
                                  </div>

                                  <div className="space-y-1">
                                    <label className="text-[11px] font-medium text-[var(--ledger-muted)]">
                                      Kategori
                                    </label>
                                    <AdaptiveSelect
                                      value={row.category}
                                      onValueChange={(v) =>
                                        updateMatchedRow(row.po_item_id, {
                                          category: v || "Bahan Kue",
                                        })
                                      }
                                      options={effectiveCategories.map((c) => ({ value: c, label: c }))}
                                      className="h-9 text-xs"
                                    />
                                  </div>

                                  <div className="space-y-1">
                                    <label className="text-[11px] font-medium text-[var(--ledger-muted)]">
                                      Ongkir
                                    </label>
                                    <Input
                                      type="number"
                                      min="0"
                                      value={row.shipping_fee}
                                      onChange={(e) =>
                                        updateMatchedRow(row.po_item_id, {
                                          shipping_fee: parseFloat(e.target.value) || 0,
                                        })
                                      }
                                      className="h-9 text-xs font-mono tabular-nums"
                                    />
                                  </div>

                                  <div className="space-y-1">
                                    <label className="text-[11px] font-medium text-[var(--ledger-muted)]">
                                      Pajak (PPN)
                                    </label>
                                    <Input
                                      type="number"
                                      min="0"
                                      value={row.tax}
                                      onChange={(e) =>
                                        updateMatchedRow(row.po_item_id, {
                                          tax: parseFloat(e.target.value) || 0,
                                        })
                                      }
                                      className="h-9 text-xs font-mono tabular-nums"
                                    />
                                  </div>

                                  <div className="space-y-1">
                                    <label className="text-[11px] font-medium text-[var(--ledger-muted)]">
                                      Biaya Lain
                                    </label>
                                    <Input
                                      type="number"
                                      min="0"
                                      value={row.other_fee}
                                      onChange={(e) =>
                                        updateMatchedRow(row.po_item_id, {
                                          other_fee: parseFloat(e.target.value) || 0,
                                        })
                                      }
                                      className="h-9 text-xs font-mono tabular-nums"
                                    />
                                  </div>

                                  <div className="space-y-1">
                                    <label className="text-[11px] font-medium text-[var(--ledger-muted)]">
                                      Diskon
                                    </label>
                                    <Input
                                      type="number"
                                      min="0"
                                      value={row.discount}
                                      onChange={(e) =>
                                        updateMatchedRow(row.po_item_id, {
                                          discount: parseFloat(e.target.value) || 0,
                                        })
                                      }
                                      className="h-9 text-xs font-mono tabular-nums"
                                    />
                                  </div>

                                  <div className="space-y-1">
                                    <label className="text-[11px] font-medium text-[var(--ledger-muted)]">
                                      Catatan Baris
                                    </label>
                                    <Input
                                      value={row.notes === "-" ? "" : row.notes}
                                      onChange={(e) =>
                                        updateMatchedRow(row.po_item_id, {
                                          notes: e.target.value || "-",
                                        })
                                      }
                                      placeholder="-"
                                      className="h-9 text-xs"
                                    />
                                  </div>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Item PO yang Tidak Terdeteksi di Invoice */}
                  {missingPoItems.length > 0 && (
                    <div className="p-3.5 rounded-xl border border-[var(--signal-unpaid-border)] bg-[var(--signal-unpaid-soft)] space-y-2">
                      <div className="flex items-center gap-2 text-xs font-bold text-[var(--signal-unpaid)]">
                        <AlertCircle className="w-4 h-4 shrink-0" />
                        <span>
                          {missingPoItems.length} Item PO Belum Terbaca di Invoice
                        </span>
                      </div>
                      <p className="text-[11px] text-[var(--ledger-ink)]">
                        Item berikut tidak ditemukan pada invoice sehingga tidak otomatis ditandai dipesan:
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {missingPoItems.map((m) => (
                          <Badge
                            key={m.po_item_id}
                            variant="outline"
                            className="bg-[var(--ledger-surface)] text-[var(--ledger-ink)] text-[11px]"
                          >
                            {m.item_name} ({m.qty} {m.unit})
                          </Badge>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Baris Tambahan di Invoice yang Belum Ada di PO */}
                  {extraRows.length > 0 && (
                    <div className="space-y-2">
                      <h4 className="text-xs font-bold text-[var(--ledger-ink)] uppercase tracking-wide">
                        Item Tambahan di Invoice ({extraRows.length})
                      </h4>
                      <div className="space-y-2">
                        {extraRows.map((ex) => (
                          <div
                            key={ex.id}
                            className="p-3 rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-recessed)]/40 space-y-2.5"
                          >
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                              <div className="min-w-0">
                                <span className="text-xs font-bold text-[var(--ledger-ink)] block truncate">
                                  {ex.item_name}
                                </span>
                                <span className="text-[11px] font-mono tabular-nums text-[var(--ledger-muted)]">
                                  {ex.qty} {ex.unit} · {formatRupiah(ex.total_price)}
                                </span>
                              </div>
                              <div className="w-full sm:w-64">
                                <AdaptiveSelect
                                  value={ex.action}
                                  onValueChange={(v) =>
                                    updateExtraRow(ex.id, {
                                      action: (v as any) || "expense_only",
                                    })
                                  }
                                  options={[
                                    { value: "expense_only", label: "Catat Pengeluaran Saja" },
                                    { value: "add_to_po", label: "Tambah ke PO & Catat Pengeluaran" },
                                    { value: "ignore", label: "Abaikan Baris Ini" },
                                  ]}
                                  className="h-9 text-xs"
                                />
                              </div>
                            </div>

                            {ex.action !== "ignore" && (
                              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-[color:var(--ledger-hairline)]">
                                <Input
                                  value={ex.item_name}
                                  onChange={(e) =>
                                    updateExtraRow(ex.id, { item_name: e.target.value })
                                  }
                                  placeholder="Nama barang"
                                  className="h-9 text-xs col-span-2 sm:col-span-1"
                                />
                                <Input
                                  type="number"
                                  step="any"
                                  min="0.01"
                                  value={ex.qty}
                                  onChange={(e) =>
                                    updateExtraRow(ex.id, {
                                      qty: parseFloat(e.target.value) || 0,
                                    })
                                  }
                                  className="h-9 text-xs font-mono tabular-nums"
                                />
                                <Input
                                  type="number"
                                  step="any"
                                  min="0"
                                  value={ex.unit_price}
                                  onChange={(e) =>
                                    updateExtraRow(ex.id, {
                                      unit_price: parseFloat(e.target.value) || 0,
                                    })
                                  }
                                  className="h-9 text-xs font-mono tabular-nums"
                                />
                                <Input
                                  type="number"
                                  step="any"
                                  min="0"
                                  value={ex.total_price}
                                  onChange={(e) =>
                                    updateExtraRow(ex.id, {
                                      total_price: parseFloat(e.target.value) || 0,
                                    })
                                  }
                                  className="h-9 text-xs font-mono tabular-nums font-bold"
                                />
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}

              {formError && (
                <div
                  role="alert"
                  className="p-3 rounded-xl border border-[var(--signal-unpaid-border)] bg-[var(--signal-unpaid-soft)] text-xs text-[var(--signal-unpaid)] flex items-center gap-2"
                >
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{formError}</span>
                </div>
              )}
            </div>

            <DialogFooter className="px-4 sm:px-6 py-3 border-t border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] shrink-0 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--ledger-muted)]">
                {orderMode === "invoice_now" ? (
                  <>
                    <span>
                      Item tercakup:{" "}
                      <strong className="text-[var(--ledger-ink)] font-mono tabular-nums">
                        {summary.includedCount + summary.extraActiveCount}
                      </strong>
                    </span>
                    <span>
                      Total Invoice:{" "}
                      <strong className="text-[var(--brand-accent-ink)] font-mono tabular-nums text-sm">
                        {formatRupiah(summary.grandTotal)}
                      </strong>
                    </span>
                  </>
                ) : (
                  <span>
                    Menandai{" "}
                    <strong className="text-[var(--ledger-ink)]">
                      {targetItems.filter((i) => i.order_status === "PENDING").length} item
                    </strong>{" "}
                    sebagai Menunggu Invoice
                  </span>
                )}
              </div>

              <div className="flex flex-wrap sm:flex-nowrap items-center justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={closeGuard.requestClose}
                  disabled={isSubmitting || isScanning}
                  className="min-h-[44px] sm:min-h-[36px] px-4 text-xs"
                >
                  Batal
                </Button>
                <Button
                  type="submit"
                  disabled={
                    isSubmitting ||
                    isScanning ||
                    (orderMode === "invoice_now" && !proofInfo)
                  }
                  className="min-h-[44px] sm:min-h-[36px] px-5 text-xs font-semibold bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white flex items-center gap-2"
                >
                  {isSubmitting ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Menyimpan...</span>
                    </>
                  ) : orderMode === "waiting_invoice" ? (
                    <span>Tandai Dipesan (Menunggu Invoice)</span>
                  ) : (
                    <>
                      <span>Simpan Invoice & Tandai Dipesan</span>
                      <kbd className="hidden sm:inline-block text-[10px] font-mono opacity-80 px-1.5 py-0.5 rounded bg-black/15">
                        Ctrl/⌘+↵
                      </kbd>
                    </>
                  )}
                </Button>
              </div>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <DirtyCloseConfirmDialog
        open={closeGuard.confirmOpen}
        onOpenChange={closeGuard.setConfirmOpen}
        onConfirmDiscard={closeGuard.confirmDiscard}
        onCancel={closeGuard.cancelDiscard}
      />

      <TransferProofPreviewDialog
        open={previewOpen}
        onOpenChange={setPreviewOpen}
        url={proofInfo?.url}
        fileName={proofInfo?.filename}
        title={`Pratinjau Invoice - ${invSupplierName || supplierName}`}
      />
    </>
  );
};
