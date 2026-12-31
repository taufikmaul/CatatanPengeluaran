import React, { useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  getPurchasingSupplierOptions,
  generatePurchasingWhatsApp,
} from "@/lib/api";
import {
  ItemSuggestion,
  PurchaseRequestItem,
  PurchaseRequestItemFormData,
  PurchasingItemCreateInput,
  PurchasingSupplierGroup,
  PurchasingSupplierOption,
} from "@/types";
import { usePurchaseRequestWorkflow } from "@/components/requests/usePurchaseRequestWorkflow";
import {
  RequestDetailModal,
  useRequestIdQueryParam,
} from "@/components/requests/RequestDetailModal";
import { PurchaseRequestItemsEditor } from "@/components/forms/PurchaseRequestItemsEditor";
import {
  DirtyCloseConfirmDialog,
  useDirtyCloseConfirm,
} from "@/components/common/DirtyCloseGuard";
import { PurchasingOrderInvoiceModal } from "@/components/requests/PurchasingOrderInvoiceModal";
import { TransferProofPreviewDialog } from "@/components/talangan/ReimburseSettleModal";
import { AdaptiveSelect, SelectOptionItem } from "@/components/ui/searchable-select";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { formatRupiah, formatRupiahCompact, formatUnitShort } from "@/lib/formatters";
import { TelegramIcon } from "@/components/ui/TelegramIcon";
import { HighlightText, SearchMinCharHint } from "@/components/common/HighlightText";
import { getEffectiveSearchQuery } from "@/lib/searchHighlight";
import {
  ShoppingBasket,
  Plus,
  Store,
  Phone,
  MapPin,
  MessageCircle,
  CheckCircle2,
  Edit2,
  XCircle,
  Check,
  Search,
  Copy,
  Send,
  AlertCircle,
  AlertTriangle,
  Clock,
  Wallet,
  ExternalLink,
  FileCheck,
  FileImage,
  PackageCheck,
} from "lucide-react";

interface PurchasingOrdersPageProps {
  categories?: string[];
  itemSuggestions?: ItemSuggestion[];
  canOpenWarehouse?: boolean;
  units?: string[];
  paymentMethods?: string[];
}

const PURCHASING_UNITS = [
  "Pcs", "Box", "Kg", "Gram", "Liter", "Pack", "Sak", "Bungkus",
  "Kaleng", "Dus", "Botol", "Bal", "Roll", "Lembar", "Butir", "Ikat",
];

type PurchasingFilter =
  | "ALL"
  | "UNASSIGNED"
  | "PENDING"
  | "WAITING_INVOICE"
  | "INVOICED";

export const PurchasingOrdersPage: React.FC<PurchasingOrdersPageProps> = ({
  categories = [],
  itemSuggestions = [],
  canOpenWarehouse = false,
  units = PURCHASING_UNITS,
  paymentMethods,
}) => {
  const navigate = useNavigate();
  const [groupFilter, setGroupFilter] = useState<PurchasingFilter>("ALL");
  const { requestIdFromUrl, clearRequestIdParam } = useRequestIdQueryParam();
  const [selectedDetailId, setSelectedDetailId] = useState<number | null>(null);
  const activeDetailId = selectedDetailId ?? requestIdFromUrl;

  // WhatsApp Modal
  const [whatsappModalData, setWhatsappModalData] = useState<{
    supplierName: string;
    supplierPhone?: string;
    text: string;
    items: PurchaseRequestItem[];
  } | null>(null);

  // Assign Registered Supplier Dialog
  const [assignDialogItem, setAssignDialogItem] = useState<PurchaseRequestItem | null>(null);
  const [assignSupplierId, setAssignSupplierId] = useState<number | null>(null);
  const [assignSupplierName, setAssignSupplierName] = useState("");
  const [assignSupplierSearch, setAssignSupplierSearch] = useState("");
  const [showOtherSuppliers, setShowOtherSuppliers] = useState(false);
  const [assignEstimatedPrice, setAssignEstimatedPrice] = useState<number | undefined>(undefined);
  const assignSnapshotRef = useRef<string>("");

  // Koreksi Item Dialog
  const [editPurchasingItem, setEditPurchasingItem] = useState<PurchaseRequestItem | null>(null);
  const [editItemName, setEditItemName] = useState("");
  const [editItemQty, setEditItemQty] = useState<number>(1);
  const [editItemUnit, setEditItemUnit] = useState("Pcs");
  const [editItemPrice, setEditItemPrice] = useState<number | undefined>(undefined);
  const [editItemNotes, setEditItemNotes] = useState("");
  const editSnapshotRef = useRef<string>("");

  // Barang Tidak Ada / Cancel Dialog
  const [cancelPurchasingTarget, setCancelPurchasingTarget] = useState<PurchaseRequestItem | null>(null);
  const [cancelPurchasingReason, setCancelPurchasingReason] = useState("Stok supplier kosong");

  // Tambah Barang Susulan Dialog (identik dengan Listing Request Belanja)
  const [isAddPurchasingOpen, setIsAddPurchasingOpen] = useState(false);
  const [susulanRequestId, setSusulanRequestId] = useState<number | null>(null);
  const [susulanDefaultSupplierId, setSusulanDefaultSupplierId] = useState<number | null>(null);
  const [susulanItems, setSusulanItems] = useState<PurchaseRequestItemFormData[]>([]);
  const [susulanQuickQuery, setSusulanQuickQuery] = useState("");
  const [susulanValidationError, setSusulanValidationError] = useState<string | null>(null);
  const susulanQuickInputRef = useRef<HTMLInputElement>(null);

  // Order & Invoice Sync Modal state
  const [invoiceModalContext, setInvoiceModalContext] = useState<{
    items: PurchaseRequestItem[];
    supplierId?: number | null;
    supplierName: string;
  } | null>(null);
  const [previewInvoiceProof, setPreviewInvoiceProof] = useState<{
    url: string;
    name?: string | null;
    title?: string;
  } | null>(null);

  const {
    queryClient,
    requests,
    stats,
    purchasingGroups,
    isLoadingPurchasing,
    isErrorPurchasing,
    suppliers,
    fulfillMutation,
    markOrderedMutation,
    confirmOrderWithInvoiceMutation,
    assignSupplierMutation,
    updatePurchasingItemMutation,
    cancelPurchasingItemMutation,
    addPurchasingItemsBatchMutation,
  } = usePurchaseRequestWorkflow({
    enableRequests: true,
    enablePurchasing: true,
    enableSuppliers: true,
  });

  const topicTelegramUrl = useMemo(() => {
    if (stats.telegram_topic_url) return stats.telegram_topic_url;
    for (const grp of purchasingGroups) {
      for (const it of grp.items || []) {
        if (it.telegram_msg_link) return it.telegram_msg_link;
      }
    }
    return null;
  }, [stats.telegram_topic_url, purchasingGroups]);

  const activeRequestOptions = useMemo<SelectOptionItem[]>(() => {
    const opts: SelectOptionItem[] = [
      {
        value: "__AUTO__",
        label: "Otomatis (Request aktif terbaru / buat susulan)",
      },
    ];
    for (const req of requests) {
      if (["APPROVED", "PARTIAL_ORDERED", "ORDERED", "RECEIVED"].includes(req.status)) {
        opts.push({
          value: String(req.id),
          label: `${req.request_number} - ${req.title}`,
          sublabel: `${req.requester_name} • ${req.items?.length || 0} item`,
        });
      }
    }
    return opts;
  }, [requests]);

  const susulanSupplierOptions = useMemo<SelectOptionItem[]>(() => {
    const opts: SelectOptionItem[] = [
      { value: "__UNASSIGNED__", label: "Belum Ditentukan (Pilih per barang)" },
    ];
    for (const sup of suppliers) {
      opts.push({
        value: String(sup.id),
        label: sup.name,
        sublabel: sup.phone && sup.phone !== "-" ? sup.phone : undefined,
      });
    }
    return opts;
  }, [suppliers]);

  const susulanFooterSummary = useMemo(() => {
    const valid = susulanItems.filter((i) => i.item_name.trim().length > 0);
    let estimatedTotal = 0;
    for (const it of valid) {
      if (it.estimated_price && it.estimated_price > 0) {
        estimatedTotal += it.estimated_price * (it.qty || 1);
      }
    }
    return { totalItems: valid.length, estimatedTotal };
  }, [susulanItems]);

  const isAssignDirty = Boolean(
    assignDialogItem &&
      JSON.stringify({
        supplierId: assignSupplierId,
        price: assignEstimatedPrice ?? null,
      }) !== assignSnapshotRef.current
  );
  const assignCloseGuard = useDirtyCloseConfirm(isAssignDirty, () =>
    setAssignDialogItem(null)
  );

  const isEditDirty = Boolean(
    editPurchasingItem &&
      JSON.stringify({
        name: editItemName,
        qty: editItemQty,
        unit: editItemUnit,
        price: editItemPrice ?? null,
        notes: editItemNotes,
      }) !== editSnapshotRef.current
  );
  const editCloseGuard = useDirtyCloseConfirm(isEditDirty, () =>
    setEditPurchasingItem(null)
  );

  const isCancelDirty =
    Boolean(cancelPurchasingTarget) &&
    cancelPurchasingReason.trim() !== "Stok supplier kosong";
  const cancelCloseGuard = useDirtyCloseConfirm(isCancelDirty, () =>
    setCancelPurchasingTarget(null)
  );

  const isSusulanDirty =
    isAddPurchasingOpen &&
    (susulanItems.length > 0 || susulanQuickQuery.trim().length > 0);
  const susulanCloseGuard = useDirtyCloseConfirm(isSusulanDirty, () => {
    setIsAddPurchasingOpen(false);
    setSusulanValidationError(null);
  });

  const {
    data: supplierOptionsData,
    isLoading: isLoadingSupplierOptions,
    isError: isErrorSupplierOptions,
  } = useQuery({
    queryKey: ["purchasing-supplier-options", assignDialogItem?.id],
    queryFn: () => getPurchasingSupplierOptions(assignDialogItem!.id),
    enabled: !!assignDialogItem,
  });

  const summary = useMemo(() => {
    let unassignedCount = 0;
    let readyPendingCount = 0;
    let waitingInvoiceCount = 0;
    let totalEstimated = 0;
    let registeredGroupCount = 0;

    for (const grp of purchasingGroups) {
      const isUnassigned = grp.supplier_name === "Belum Ditentukan";
      if (!isUnassigned) registeredGroupCount += 1;
      for (const it of grp.items) {
        if (isUnassigned) unassignedCount += 1;
        else if (it.order_status === "PENDING") readyPendingCount += 1;
        else if (it.order_status === "ORDERED" && it.invoice_status !== "INVOICED") {
          waitingInvoiceCount += 1;
        }
        if (it.estimated_price && it.estimated_price > 0) {
          totalEstimated += it.estimated_price * it.qty;
        }
      }
    }

    return {
      unassignedCount,
      readyPendingCount,
      waitingInvoiceCount,
      registeredGroupCount,
      totalEstimated,
    };
  }, [purchasingGroups]);

  const filteredGroups = useMemo(() => {
    const sorted = [...purchasingGroups].sort((a, b) => {
      const aUn = a.supplier_name === "Belum Ditentukan" ? 1 : 0;
      const bUn = b.supplier_name === "Belum Ditentukan" ? 1 : 0;
      return bUn - aUn;
    });

    if (groupFilter === "ALL") return sorted;
    if (groupFilter === "UNASSIGNED") {
      return sorted.filter((g) => g.supplier_name === "Belum Ditentukan");
    }
    if (groupFilter === "PENDING") {
      return sorted
        .map((g) => ({
          ...g,
          items: g.items.filter((i) => i.order_status === "PENDING"),
        }))
        .filter((g) => g.items.length > 0 && g.supplier_name !== "Belum Ditentukan");
    }
    if (groupFilter === "WAITING_INVOICE") {
      return sorted
        .map((g) => ({
          ...g,
          items: g.items.filter(
            (i) => i.order_status === "ORDERED" && i.invoice_status !== "INVOICED"
          ),
        }))
        .filter((g) => g.items.length > 0);
    }
    return sorted
      .map((g) => ({
        ...g,
        items: g.items.filter((i) => i.invoice_status === "INVOICED"),
      }))
      .filter((g) => g.items.length > 0);
  }, [purchasingGroups, groupFilter]);

  const openAssignSupplierModal = (item: PurchaseRequestItem) => {
    const initSupId = item.supplier_id ?? null;
    const initPrice = item.estimated_price ? Number(item.estimated_price) : undefined;
    setAssignDialogItem(item);
    setAssignSupplierId(initSupId);
    setAssignSupplierName(
      item.supplier_name && item.supplier_name !== "-" ? item.supplier_name : ""
    );
    setAssignSupplierSearch("");
    setShowOtherSuppliers(false);
    setAssignEstimatedPrice(initPrice);
    assignSnapshotRef.current = JSON.stringify({
      supplierId: initSupId,
      price: initPrice ?? null,
    });
  };

  const openEditPurchasingModal = (item: PurchaseRequestItem) => {
    const initQty = Number(item.qty) || 1;
    const initUnit = item.unit || "Pcs";
    const initPrice = item.estimated_price ? Number(item.estimated_price) : undefined;
    const initNotes = item.notes && item.notes !== "-" ? item.notes : "";
    setEditPurchasingItem(item);
    setEditItemName(item.item_name);
    setEditItemQty(initQty);
    setEditItemUnit(initUnit);
    setEditItemPrice(initPrice);
    setEditItemNotes(initNotes);
    editSnapshotRef.current = JSON.stringify({
      name: item.item_name,
      qty: initQty,
      unit: initUnit,
      price: initPrice ?? null,
      notes: initNotes,
    });
  };

  const openAddPurchasingModal = (
    presetSupplierId?: number | null,
    presetRequestId?: number | null
  ) => {
    setSusulanRequestId(presetRequestId ?? null);
    setSusulanDefaultSupplierId(presetSupplierId ?? null);
    setSusulanItems([]);
    setSusulanQuickQuery("");
    setSusulanValidationError(null);
    setIsAddPurchasingOpen(true);
  };

  const handleSubmitSusulan = (e?: React.FormEvent) => {
    e?.preventDefault();
    if (addPurchasingItemsBatchMutation.isPending) return;
    const validItems = susulanItems.filter((it) => it.item_name.trim().length > 0);
    if (validItems.length === 0) {
      setSusulanValidationError(
        "Tambahkan minimal 1 barang susulan ke daftar sebelum menyimpan."
      );
      susulanQuickInputRef.current?.focus();
      return;
    }

    const defaultSup = suppliers.find((s) => s.id === susulanDefaultSupplierId);
    const payloadItems: PurchasingItemCreateInput[] = validItems.map((it) => {
      const effectiveSupId =
        it.supplier_id !== undefined ? it.supplier_id : susulanDefaultSupplierId;
      const effectiveSupName =
        it.supplier_name && it.supplier_name !== "-"
          ? it.supplier_name
          : defaultSup?.name || undefined;
      return {
        request_id: susulanRequestId ?? undefined,
        item_name: it.item_name.trim(),
        qty: Number(it.qty) || 1,
        unit: it.unit || "Pcs",
        category: it.category || categories[0] || "Bahan Kue",
        supplier_id: effectiveSupId ?? null,
        supplier_name: effectiveSupName,
        estimated_price:
          it.estimated_price && it.estimated_price > 0
            ? it.estimated_price
            : undefined,
        notes: it.notes?.trim() || "-",
      };
    });

    addPurchasingItemsBatchMutation.mutate(
      {
        request_id: susulanRequestId ?? null,
        supplier_id: susulanDefaultSupplierId ?? null,
        supplier_name: defaultSup?.name || null,
        items: payloadItems,
      },
      {
        onSuccess: () => {
          setIsAddPurchasingOpen(false);
          setSusulanItems([]);
          setSusulanQuickQuery("");
          setSusulanValidationError(null);
        },
      }
    );
  };

  const handleSelectSupplierOption = (sup: PurchasingSupplierOption) => {
    setAssignSupplierId(sup.id);
    setAssignSupplierName(sup.name);
    if (sup.last_unit_price && sup.last_unit_price > 0) {
      setAssignEstimatedPrice(sup.last_unit_price);
    }
  };

  const handleOpenWhatsAppModal = async (group: PurchasingSupplierGroup) => {
    const itemIds = group.items.map((i) => i.id);
    try {
      const res = await generatePurchasingWhatsApp({
        supplier_name: group.supplier_name,
        item_ids: itemIds,
        custom_notes: "",
      });
      setWhatsappModalData({
        supplierName: group.supplier_name,
        supplierPhone: group.supplier_phone,
        text: res.text,
        items: group.items,
      });
    } catch {
      let text = `Halo ${group.supplier_name},\nKami dari tim Catatan Kerja ingin memesan bahan berikut:\n\n`;
      group.items.forEach((it, idx) => {
        text += `${idx + 1}. ${it.item_name} - ${it.qty} ${it.unit}\n`;
      });
      text += "\nMohon konfirmasi ketersediaan barang dan total harganya. Terima kasih.";
      setWhatsappModalData({
        supplierName: group.supplier_name,
        supplierPhone: group.supplier_phone,
        text,
        items: group.items,
      });
    }
  };

  const handleCopyWhatsAppText = (text: string) => {
    navigator.clipboard.writeText(text);
    toast.success("Format pesanan WhatsApp disalin ke clipboard.");
  };

  return (
    <div className="space-y-3.5 max-w-6xl mx-auto pb-8">
      {/* Action Toolbar */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2">
          <Badge variant="outline" className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">
            {filteredGroups.length} Grup Supplier
          </Badge>
          <span className="text-xs text-zinc-500">
            Estimasi Belanja: <strong className="text-emerald-700 dark:text-emerald-400 font-bold">{formatRupiah(summary.totalEstimated)}</strong>
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {topicTelegramUrl && (
            <a
              href={topicTelegramUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-semibold rounded-xl border border-sky-200 dark:border-sky-800 bg-sky-50/80 dark:bg-sky-950/30 text-sky-800 dark:text-sky-300 hover:bg-sky-100 dark:hover:bg-sky-900/50 transition-colors"
              title="Buka Topic Request Belanja di Telegram"
            >
              <TelegramIcon className="w-3.5 h-3.5 text-[#229ED9] shrink-0" />
              <span>Chat Telegram</span>
              <ExternalLink className="w-3 h-3 opacity-75 shrink-0" />
            </a>
          )}
          <Button
            size="sm"
            onClick={() => openAddPurchasingModal(null)}
            className="h-9 px-3.5 text-xs font-semibold bg-amber-700 hover:bg-amber-800 text-white rounded-xl flex items-center gap-1.5 shadow-xs"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Barang Susulan</span>
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => queryClient.invalidateQueries({ queryKey: ["purchasing-orders"] })}
            className="h-9 text-xs rounded-xl border-zinc-200 dark:border-zinc-800"
          >
            Refresh Order
          </Button>
        </div>
      </div>

      {/* Ringkasan Antrean Purchasing */}
      {/* Ringkasan Purchasing: Compact 1-Row Strip di Mobile, 4 Kartu di Desktop */}
      <div className="grid grid-cols-4 md:hidden rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] divide-x divide-[color:var(--ledger-hairline)] overflow-hidden">
        <button
          type="button"
          onClick={() => setGroupFilter(groupFilter === "UNASSIGNED" ? "ALL" : "UNASSIGNED")}
          className={`px-2 py-2 text-left ${groupFilter === "UNASSIGNED" ? "signal-surface-dp" : ""}`}
        >
          <span className="block text-[10px] font-semibold text-[var(--ledger-muted)] truncate">
            Tanpa Toko
          </span>
          <span className="block text-sm font-bold text-[var(--signal-dp)] tabular-nums mt-0.5">
            {summary.unassignedCount}
          </span>
        </button>
        <button
          type="button"
          onClick={() => setGroupFilter(groupFilter === "PENDING" ? "ALL" : "PENDING")}
          className={`px-2 py-2 text-left ${groupFilter === "PENDING" ? "signal-surface-cleared" : ""}`}
        >
          <span className="block text-[10px] font-semibold text-[var(--ledger-muted)] truncate">
            Siap WA
          </span>
          <span className="block text-sm font-bold text-[var(--signal-cleared)] tabular-nums mt-0.5">
            {summary.readyPendingCount}
          </span>
        </button>
        <button
          type="button"
          onClick={() =>
            setGroupFilter(groupFilter === "WAITING_INVOICE" ? "ALL" : "WAITING_INVOICE")
          }
          className={`px-2 py-2 text-left ${
            groupFilter === "WAITING_INVOICE" ? "signal-surface-dp" : ""
          }`}
        >
          <span className="block text-[10px] font-semibold text-[var(--ledger-muted)] truncate">
            Tunggu Inv
          </span>
          <span className="block text-sm font-bold text-[var(--signal-dp)] tabular-nums mt-0.5">
            {summary.waitingInvoiceCount}
          </span>
        </button>
        <div className="px-2 py-2">
          <span className="block text-[10px] font-semibold text-[var(--ledger-muted)] truncate">
            Estimasi
          </span>
          <span className="block text-xs font-bold text-[var(--ledger-ink)] tabular-nums truncate mt-0.5">
            {summary.totalEstimated > 0 ? formatRupiahCompact(summary.totalEstimated) : "Rp 0"}
          </span>
        </div>
      </div>

      <div className="hidden md:grid md:grid-cols-4 gap-3">
        <Card
          onClick={() => setGroupFilter("UNASSIGNED")}
          className={`p-4 rounded-xl border cursor-pointer transition-all ${
            groupFilter === "UNASSIGNED"
              ? "border-amber-600 bg-amber-50/50 dark:bg-amber-950/20 ring-1 ring-amber-600"
              : "border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:border-amber-500"
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-zinc-600 dark:text-zinc-300">
              Perlu Pilih Supplier
            </span>
            <Clock className="w-4 h-4 text-amber-700 dark:text-amber-400" aria-hidden="true" />
          </div>
          <div className="mt-2">
            <span className="text-2xl font-bold text-amber-800 dark:text-amber-300 tabular-nums">
              {summary.unassignedCount}
            </span>
            <span className="text-[11px] text-zinc-600 dark:text-zinc-400 ml-1.5">item</span>
          </div>
        </Card>

        <Card
          onClick={() => setGroupFilter("PENDING")}
          className={`p-4 rounded-xl border cursor-pointer transition-all ${
            groupFilter === "PENDING"
              ? "border-emerald-600 bg-emerald-50/50 dark:bg-emerald-950/20 ring-1 ring-emerald-600"
              : "border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:border-emerald-500"
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-zinc-600 dark:text-zinc-300">
              Siap Pesan WA
            </span>
            <MessageCircle className="w-4 h-4 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
          </div>
          <div className="mt-2">
            <span className="text-2xl font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
              {summary.readyPendingCount}
            </span>
            <span className="text-[11px] text-zinc-600 dark:text-zinc-400 ml-1.5">item</span>
          </div>
        </Card>

        <Card
          onClick={() => setGroupFilter("WAITING_INVOICE")}
          className={`p-4 rounded-xl border cursor-pointer transition-all ${
            groupFilter === "WAITING_INVOICE"
              ? "border-amber-600 bg-amber-50/50 dark:bg-amber-950/20 ring-1 ring-amber-600"
              : "border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:border-amber-500"
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-zinc-600 dark:text-zinc-300">
              Menunggu Invoice
            </span>
            <FileImage className="w-4 h-4 text-amber-700 dark:text-amber-400" aria-hidden="true" />
          </div>
          <div className="mt-2">
            <span className="text-2xl font-bold text-amber-800 dark:text-amber-300 tabular-nums">
              {summary.waitingInvoiceCount}
            </span>
            <span className="text-[11px] text-zinc-600 dark:text-zinc-400 ml-1.5">item</span>
          </div>
        </Card>

        <Card className="p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-zinc-600 dark:text-zinc-300">
              Estimasi Order
            </span>
            <Wallet className="w-4 h-4 text-blue-700 dark:text-blue-400" aria-hidden="true" />
          </div>
          <div className="mt-2">
            <span className="text-lg sm:text-xl font-bold text-zinc-900 dark:text-zinc-100 tabular-nums">
              {summary.totalEstimated > 0 ? formatRupiah(summary.totalEstimated) : "Rp 0"}
            </span>
          </div>
        </Card>
      </div>

      {/* Filter Bar */}
      <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar bg-[var(--ledger-surface)] p-2.5 rounded-xl border border-[color:var(--ledger-hairline)]">
        {[
          { id: "ALL", label: "Semua Kelompok" },
          { id: "UNASSIGNED", label: "Belum Ada Supplier" },
          { id: "PENDING", label: "Siap Pesan (Belum Ordered)" },
          { id: "WAITING_INVOICE", label: "Menunggu Invoice" },
          { id: "INVOICED", label: "Sudah Ada Invoice" },
        ].map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setGroupFilter(tab.id as PurchasingFilter)}
            className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-semibold transition-all shrink-0 ${
              groupFilter === tab.id
                ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                : "text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800"
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Daftar Kelompok Supplier */}
      {isLoadingPurchasing ? (
        <div className="py-16 text-center text-zinc-600 dark:text-zinc-400 text-xs">
          Memuat antrean pemesanan per supplier...
        </div>
      ) : isErrorPurchasing ? (
        <div
          role="alert"
          className="p-4 rounded-2xl border border-rose-200 bg-rose-50 text-xs text-rose-800 flex items-center gap-2"
        >
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>Gagal memuat daftar order Purchasing. Coba klik Refresh Order.</span>
        </div>
      ) : filteredGroups.length === 0 ? (
        <div className="py-14 px-4 text-center bg-white dark:bg-zinc-900 rounded-2xl border border-dashed border-zinc-300 dark:border-zinc-700 space-y-2">
          <div className="w-12 h-12 rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 flex items-center justify-center mx-auto">
            <CheckCircle2 className="w-6 h-6" />
          </div>
          <h3 className="text-sm font-bold text-zinc-900 dark:text-zinc-100">
            Tidak Ada Pesanan pada Tampilan Ini
          </h3>
          <p className="text-xs text-zinc-600 dark:text-zinc-400 max-w-sm mx-auto">
            {groupFilter !== "ALL"
              ? "Coba pilih filter Semua Kelompok untuk melihat item lain, atau tambahkan barang susulan."
              : "Semua item yang sudah disetujui telah diproses atau belum ada pengajuan baru yang disetujui."}
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {filteredGroups.map((group, groupIdx) => {
            const isUnassigned = group.supplier_name === "Belum Ditentukan";
            const pendingItems = group.items.filter((i) => i.order_status === "PENDING");
            const waitingInvoiceItems = group.items.filter(
              (i) => i.order_status === "ORDERED" && i.invoice_status !== "INVOICED"
            );
            const actionableInvoiceItems = group.items.filter(
              (i) => i.order_status === "PENDING" || i.invoice_status !== "INVOICED"
            );

            return (
              <div
                key={`${group.supplier_name}-${groupIdx}`}
                className="rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 shadow-sm overflow-hidden"
              >
                {/* Header Supplier */}
                <div className="p-4 bg-zinc-50/70 dark:bg-zinc-900/60 border-b border-zinc-200/80 dark:border-zinc-800 flex flex-col md:flex-row md:items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div
                      className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                        isUnassigned
                          ? "bg-amber-500/15 text-amber-700 dark:text-amber-400"
                          : "bg-emerald-600/15 text-emerald-700 dark:text-emerald-400"
                      }`}
                    >
                      <Store className="w-5 h-5" />
                    </div>
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-base font-bold text-zinc-900 dark:text-zinc-100">
                          {group.supplier_name}
                        </h3>
                        <Badge
                          className={`text-[11px] ${
                            isUnassigned
                              ? "bg-amber-700 text-white"
                              : "bg-emerald-700 text-white"
                          }`}
                        >
                          {group.items.length} Item
                        </Badge>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3 text-xs text-zinc-600 dark:text-zinc-400 mt-0.5">
                        {group.supplier_phone && (
                          <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400 font-medium">
                            <Phone className="w-3 h-3" aria-hidden="true" /> {group.supplier_phone}
                          </span>
                        )}
                        {group.supplier_address && (
                          <span className="inline-flex items-center gap-1">
                            <MapPin className="w-3 h-3" aria-hidden="true" /> {group.supplier_address}
                          </span>
                        )}
                        {isUnassigned && (
                          <span className="text-amber-800 dark:text-amber-300 font-semibold">
                            Pilih supplier terdaftar sebelum memesan
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Aksi Header Supplier */}
                  <div className="flex flex-wrap items-center gap-2">
                    {!isUnassigned && (
                      <>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => openAddPurchasingModal(group.supplier_id)}
                          className="h-9 sm:h-8 px-2.5 text-xs font-semibold border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 rounded-lg flex items-center gap-1"
                        >
                          <Plus className="w-3.5 h-3.5" /> Tambah Item
                        </Button>

                        <Button
                          size="sm"
                          onClick={() => handleOpenWhatsAppModal(group)}
                          className="h-9 sm:h-8 px-3 text-xs font-semibold bg-emerald-700 hover:bg-emerald-800 text-white rounded-lg flex items-center gap-1.5"
                        >
                          <MessageCircle className="w-3.5 h-3.5" /> Salin Format WA
                        </Button>

                        {pendingItems.length > 0 && (
                          <Button
                            size="sm"
                            onClick={() =>
                              setInvoiceModalContext({
                                items: actionableInvoiceItems,
                                supplierId: group.supplier_id,
                                supplierName: group.supplier_name,
                              })
                            }
                            className="h-10 sm:h-8 px-3 text-xs font-semibold bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white rounded-lg flex items-center gap-1.5"
                          >
                            <FileCheck className="w-3.5 h-3.5" /> Tandai Sudah Dipesan
                          </Button>
                        )}

                        {pendingItems.length === 0 && waitingInvoiceItems.length > 0 && (
                          <Button
                            size="sm"
                            onClick={() =>
                              setInvoiceModalContext({
                                items: waitingInvoiceItems,
                                supplierId: group.supplier_id,
                                supplierName: group.supplier_name,
                              })
                            }
                            className="h-10 sm:h-8 px-3 text-xs font-semibold bg-amber-700 hover:bg-amber-800 text-white rounded-lg flex items-center gap-1.5"
                          >
                            <FileImage className="w-3.5 h-3.5" /> Upload Invoice ({waitingInvoiceItems.length})
                          </Button>
                        )}
                      </>
                    )}
                  </div>
                </div>

                {/* Baris Item per Supplier */}
                <div className="divide-y divide-zinc-100 dark:divide-zinc-800">
                  {group.items.map((item) => {
                    const isOrdered = item.order_status === "ORDERED";
                    const isInvoiced = item.invoice_status === "INVOICED" && Boolean(item.expense_id);
                    const isWaitingInvoice = isOrdered && !isInvoiced;
                    const isReceived = item.receiving_status && item.receiving_status !== "PENDING";
                    return (
                      <div
                        key={item.id}
                        className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-zinc-50/50 dark:hover:bg-zinc-800/20 transition-colors"
                      >
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-bold text-sm text-zinc-900 dark:text-zinc-100">
                              {item.item_name}
                            </span>
                            <Badge variant="outline" className="text-xs font-semibold">
                              {item.qty} {item.unit}
                            </Badge>
                            {isOrdered ? (
                              <Badge className="bg-blue-700 text-white text-[10px]">
                                ORDERED
                              </Badge>
                            ) : (
                              <Badge
                                variant="outline"
                                className="text-amber-800 border-amber-300 dark:text-amber-300 dark:border-amber-800 text-[10px]"
                              >
                                Belum Dipesan
                              </Badge>
                            )}
                            {isInvoiced ? (
                              <Badge className="bg-[var(--signal-cleared-soft)] text-[var(--signal-cleared)] border border-[var(--signal-cleared-border)] text-[10px] gap-1">
                                <FileCheck className="w-3 h-3" />
                                Ada Invoice{item.invoice_number && item.invoice_number !== "-" ? ` #${item.invoice_number}` : ""}
                                {item.expense_pay_status ? ` · ${item.expense_pay_status}` : ""}
                              </Badge>
                            ) : isWaitingInvoice ? (
                              <Badge className="bg-[var(--signal-pending-soft)] text-[var(--signal-pending)] border border-[var(--signal-pending-border)] text-[10px] gap-1">
                                <Clock className="w-3 h-3" /> Menunggu Invoice
                              </Badge>
                            ) : null}
                            {isReceived && (
                              <Badge variant="outline" className="text-[10px] gap-1 border-emerald-300 text-emerald-800 dark:text-emerald-300">
                                <PackageCheck className="w-3 h-3" />
                                Gudang: {item.receiving_status} ({item.qty_received ?? item.qty} {formatUnitShort(item.unit)})
                              </Badge>
                            )}
                            {item.invoice_qty_variance !== null &&
                              item.invoice_qty_variance !== undefined &&
                              Math.abs(item.invoice_qty_variance) > 0.001 && (
                                <Badge className="bg-[var(--signal-unpaid-soft)] text-[var(--signal-unpaid)] border border-[var(--signal-unpaid-border)] text-[10px] gap-1">
                                  <AlertTriangle className="w-3 h-3" />
                                  Selisih Fisik vs Invoice ({item.invoice_qty_variance > 0 ? `+${item.invoice_qty_variance}` : item.invoice_qty_variance})
                                </Badge>
                              )}
                          </div>

                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-600 dark:text-zinc-400">
                            <button
                              type="button"
                              onClick={() => setSelectedDetailId(item.request_id)}
                              className="inline-flex items-center gap-1 font-mono font-semibold text-[11px] text-amber-800 dark:text-amber-300 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 rounded px-1 -ml-1"
                              title={`Buka detail Request #${item.request_id}`}
                            >
                              {item.request_number || `#REQ-${item.request_id}`}
                            </button>
                            {(item.telegram_msg_link || topicTelegramUrl) && (
                              <a
                                href={(item.telegram_msg_link || topicTelegramUrl) as string}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 font-medium text-[11px] text-sky-700 dark:text-sky-400 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 rounded px-1"
                                title={
                                  item.topic_tg_message_id
                                    ? `Buka pesan Telegram #REQ-${item.request_id}`
                                    : "Buka Topic Request Belanja di Telegram"
                                }
                              >
                                <TelegramIcon className="w-3 h-3 text-[#229ED9] shrink-0" />
                                <span>Chat Telegram</span>
                                <ExternalLink className="w-2.5 h-2.5 opacity-75 shrink-0" />
                              </a>
                            )}
                            <span>Kategori: {item.category || "Bahan Kue"}</span>
                            {item.estimated_price && item.estimated_price > 0 && (
                              <span
                                className="font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums"
                                title={formatRupiah(item.estimated_price * item.qty)}
                              >
                                Est:{" "}
                                <span className="sm:hidden">{formatRupiahCompact(item.estimated_price * item.qty)}</span>
                                <span className="hidden sm:inline">{formatRupiah(item.estimated_price * item.qty)}</span>
                              </span>
                            )}
                            {item.notes && item.notes !== "-" && (
                              <span className="italic text-zinc-600 dark:text-zinc-400">
                                "{item.notes}"
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-zinc-100 dark:border-zinc-800/80 sm:border-t-0 sm:pt-0 sm:self-center shrink-0">
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => openAssignSupplierModal(item)}
                            className="h-9 sm:h-8 px-2.5 text-xs text-zinc-700 hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-zinc-100 rounded-lg flex items-center gap-1"
                          >
                            <Store className="w-3.5 h-3.5" />
                            {isUnassigned ? "Pilih Supplier" : "Ubah Supplier"}
                          </Button>

                          {item.receiving_status === "PENDING" && (
                            <>
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => openEditPurchasingModal(item)}
                                className="h-9 sm:h-8 px-2.5 text-xs text-zinc-700 hover:text-amber-800 dark:text-zinc-300 dark:hover:text-amber-300 rounded-lg flex items-center gap-1"
                              >
                                <Edit2 className="w-3.5 h-3.5" /> Koreksi
                              </Button>

                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => {
                                  setCancelPurchasingTarget(item);
                                  setCancelPurchasingReason("Stok supplier kosong");
                                }}
                                className="h-9 sm:h-8 px-2.5 text-xs text-rose-700 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40 rounded-lg flex items-center gap-1"
                              >
                                <XCircle className="w-3.5 h-3.5" /> Tidak Ada
                              </Button>
                            </>
                          )}

                          {!isOrdered && !isUnassigned && (
                            <Button
                              size="sm"
                              onClick={() =>
                                setInvoiceModalContext({
                                  items: [item],
                                  supplierId: item.supplier_id ?? group.supplier_id,
                                  supplierName:
                                    item.supplier_name && item.supplier_name !== "-"
                                      ? item.supplier_name
                                      : group.supplier_name,
                                })
                              }
                              className="h-10 sm:h-8 px-3 text-xs bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white rounded-lg flex items-center gap-1 font-semibold"
                            >
                              <FileCheck className="w-3.5 h-3.5" /> Dipesan
                            </Button>
                          )}

                          {isWaitingInvoice && (
                            <Button
                              size="sm"
                              onClick={() =>
                                setInvoiceModalContext({
                                  items: [item],
                                  supplierId: item.supplier_id ?? group.supplier_id,
                                  supplierName:
                                    item.supplier_name && item.supplier_name !== "-"
                                      ? item.supplier_name
                                      : group.supplier_name,
                                })
                              }
                              className="h-10 sm:h-8 px-3 text-xs bg-amber-700 hover:bg-amber-800 text-white rounded-lg flex items-center gap-1 font-semibold"
                            >
                              <FileImage className="w-3.5 h-3.5" /> Upload Invoice
                            </Button>
                          )}

                          {isInvoiced && item.invoice_proof_url && (
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() =>
                                setPreviewInvoiceProof({
                                  url: item.invoice_proof_url!,
                                  name: item.invoice_proof_name,
                                  title: `Invoice - ${item.item_name}`,
                                })
                              }
                              className="h-10 sm:h-8 px-2.5 text-xs rounded-lg flex items-center gap-1 font-semibold"
                            >
                              <FileImage className="w-3.5 h-3.5" /> Lihat Invoice
                            </Button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Modal WhatsApp Order */}
      <Dialog open={!!whatsappModalData} onOpenChange={(open) => !open && setWhatsappModalData(null)}>
        <DialogContent className="w-[calc(100vw-1rem)] sm:max-w-lg bg-white dark:bg-zinc-950 rounded-2xl">
          <DialogHeader>
            <DialogTitle className="text-base font-bold text-zinc-900 dark:text-zinc-100 flex items-center gap-2">
              <MessageCircle className="w-5 h-5 text-emerald-700 dark:text-emerald-400" /> Format Pesanan Supplier
            </DialogTitle>
          </DialogHeader>

          {whatsappModalData && (
            <div className="py-2 space-y-3">
              <div className="text-xs text-zinc-600 dark:text-zinc-400">
                Penerima:{" "}
                <strong className="text-zinc-900 dark:text-zinc-100">
                  {whatsappModalData.supplierName}
                </strong>
                {whatsappModalData.supplierPhone && (
                  <span className="ml-2 font-mono text-emerald-700 dark:text-emerald-400">
                    ({whatsappModalData.supplierPhone})
                  </span>
                )}
              </div>

              <div className="relative">
                <textarea
                  readOnly
                  value={whatsappModalData.text}
                  rows={9}
                  className="w-full text-xs font-mono p-3 bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 rounded-xl text-zinc-800 dark:text-zinc-200 resize-none"
                />
                <Button
                  size="sm"
                  onClick={() => handleCopyWhatsAppText(whatsappModalData.text)}
                  className="absolute right-2.5 top-2.5 h-7 px-2.5 text-[11px] bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 rounded-lg flex items-center gap-1 shadow"
                >
                  <Copy className="w-3 h-3" /> Salin
                </Button>
              </div>
            </div>
          )}

          <DialogFooter className="flex flex-col sm:flex-row items-center justify-between gap-2 pt-2">
            <div className="w-full sm:w-auto">
              {whatsappModalData?.supplierPhone && (
                <a
                  href={`https://wa.me/${whatsappModalData.supplierPhone.replace(/[^0-9]/g, "")}?text=${encodeURIComponent(
                    whatsappModalData.text
                  )}`}
                  target="_blank"
                  rel="noreferrer"
                  className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 h-9 px-3.5 text-xs font-semibold bg-emerald-700 hover:bg-emerald-800 text-white rounded-xl"
                >
                  <Send className="w-3.5 h-3.5" /> Buka WhatsApp Langsung
                </a>
              )}
            </div>

            <div className="flex items-center gap-2 self-end">
              <Button
                type="button"
                variant="outline"
                onClick={() => setWhatsappModalData(null)}
                className="h-9 px-3 text-xs rounded-xl"
              >
                Tutup
              </Button>
              <Button
                type="button"
                onClick={() => {
                  if (whatsappModalData) {
                    handleCopyWhatsAppText(whatsappModalData.text);
                    setWhatsappModalData(null);
                  }
                }}
                className="h-9 px-4 text-xs bg-emerald-700 hover:bg-emerald-800 text-white font-semibold rounded-xl"
              >
                Salin & Tutup
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Modal Pilih Supplier Terdaftar (Berdasarkan Kepemilikan Barang) */}
      <Dialog
        open={!!assignDialogItem}
        onOpenChange={(open) => {
          if (!open) assignCloseGuard.requestClose();
        }}
      >
        <DialogContent className="w-[calc(100vw-1rem)] sm:max-w-lg max-h-[90dvh] flex flex-col p-0 overflow-hidden bg-white dark:bg-zinc-950 rounded-2xl">
          <DialogHeader className="px-5 pt-4 pb-3 border-b border-zinc-100 dark:border-zinc-800 shrink-0 text-left">
            <DialogTitle className="text-base font-bold text-zinc-900 dark:text-zinc-100 flex items-center gap-2 pr-6">
              <Store className="w-5 h-5 text-amber-700 dark:text-amber-400" /> Pilih Supplier Terdaftar
            </DialogTitle>
          </DialogHeader>

          {assignDialogItem && (
            <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
              <div className="p-3 bg-zinc-50 dark:bg-zinc-900 rounded-xl border border-zinc-200 dark:border-zinc-800 text-xs flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-bold text-zinc-900 dark:text-zinc-100 truncate">
                    {assignDialogItem.item_name}
                  </div>
                  <div className="text-zinc-600 dark:text-zinc-400 mt-0.5">
                    Jumlah: {assignDialogItem.qty} {assignDialogItem.unit}
                  </div>
                </div>
                {assignSupplierName && (
                  <Badge className="bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-300 text-[11px] shrink-0">
                    Dipilih: {assignSupplierName}
                  </Badge>
                )}
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="purchasing-supplier-search"
                  className="text-xs font-semibold text-zinc-700 dark:text-zinc-300"
                >
                  Cari Supplier Terdaftar
                </label>
                <div className="relative">
                  <Search
                    className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                    aria-hidden="true"
                  />
                  <Input
                    id="purchasing-supplier-search"
                    value={assignSupplierSearch}
                    onChange={(e) => setAssignSupplierSearch(e.target.value)}
                    placeholder="Ketik nama toko terdaftar..."
                    className="pl-8 text-xs h-10 sm:h-9"
                    autoFocus
                  />
                </div>
                <SearchMinCharHint query={assignSupplierSearch} />
              </div>

              {isLoadingSupplierOptions ? (
                <div className="py-6 text-center text-xs text-zinc-600 dark:text-zinc-400">
                  Memuat supplier terdaftar yang memiliki barang ini...
                </div>
              ) : isErrorSupplierOptions ? (
                <div
                  role="alert"
                  className="p-3 rounded-xl border border-rose-200 bg-rose-50 text-xs text-rose-800"
                >
                  Gagal memuat daftar supplier. Tutup lalu coba lagi.
                </div>
              ) : (
                (() => {
                  const effectiveSupQuery = getEffectiveSearchQuery(assignSupplierSearch);
                  const q = effectiveSupQuery.toLowerCase();
                  const matching = (supplierOptionsData?.matching_suppliers || []).filter(
                    (s) => !q || s.name.toLowerCase().includes(q)
                  );
                  const others = (supplierOptionsData?.other_suppliers || []).filter(
                    (s) => !q || s.name.toLowerCase().includes(q)
                  );
                  const shouldShowOthers =
                    matching.length === 0 || q.length > 0 || showOtherSuppliers;

                  return (
                    <div className="space-y-3">
                      <div className="space-y-1.5">
                        <span className="text-[11px] font-bold text-emerald-800 dark:text-emerald-300 block">
                          Supplier Punya Barang Ini ({matching.length})
                        </span>

                        {matching.length === 0 ? (
                          <div className="p-3 rounded-xl border border-dashed border-zinc-300 dark:border-zinc-700 text-xs text-zinc-600 dark:text-zinc-400">
                            Belum ada supplier terdaftar yang tercatat memiliki "{assignDialogItem.item_name}". Pilih dari supplier terdaftar lainnya di bawah.
                          </div>
                        ) : (
                          <div className="space-y-1.5 max-h-48 overflow-y-auto pr-0.5">
                            {matching.map((sup) => {
                              const isSelected = assignSupplierId === sup.id;
                              return (
                                <button
                                  key={sup.id}
                                  type="button"
                                  onClick={() => handleSelectSupplierOption(sup)}
                                  className={`w-full text-left p-2.5 min-h-[44px] rounded-xl border transition-colors flex items-center justify-between gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 ${
                                    isSelected
                                      ? "border-amber-600 bg-amber-50 dark:bg-amber-950/40 ring-1 ring-amber-600"
                                      : "border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800/60"
                                  }`}
                                >
                                  <div className="min-w-0">
                                    <div className="flex items-center gap-1.5">
                                      <span className="text-xs font-bold text-zinc-900 dark:text-zinc-100 truncate">
                                        <HighlightText text={sup.name} query={effectiveSupQuery} />
                                      </span>
                                      {sup.is_default_supplier && (
                                        <Badge className="bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300 text-[10px] px-1.5 py-0">
                                          Default
                                        </Badge>
                                      )}
                                      {sup.tx_count > 0 && (
                                        <span className="text-[10px] font-medium text-zinc-600 dark:text-zinc-400">
                                          {sup.tx_count}x beli
                                        </span>
                                      )}
                                    </div>
                                    {(sup.last_date || sup.phone) && (
                                      <p className="text-[11px] text-zinc-600 dark:text-zinc-400 truncate mt-0.5">
                                        {sup.last_date ? `Terakhir: ${sup.last_date}` : ""}
                                        {sup.last_date && sup.phone ? " • " : ""}
                                        {sup.phone || ""}
                                      </p>
                                    )}
                                  </div>
                                  <div className="flex items-center gap-2 shrink-0">
                                    {sup.last_unit_price && sup.last_unit_price > 0 && (
                                      <span className="text-xs font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
                                        ~{formatRupiah(sup.last_unit_price)}
                                      </span>
                                    )}
                                    {isSelected && (
                                      <Check className="w-4 h-4 text-amber-700 dark:text-amber-400" />
                                    )}
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>

                      {others.length > 0 && (
                        <div className="space-y-1.5 pt-1 border-t border-zinc-100 dark:border-zinc-800">
                          {!shouldShowOthers ? (
                            <button
                              type="button"
                              onClick={() => setShowOtherSuppliers(true)}
                              className="text-xs font-semibold text-zinc-700 dark:text-zinc-300 hover:text-amber-800 underline py-1"
                            >
                              Lihat {others.length} supplier terdaftar lainnya
                            </button>
                          ) : (
                            <>
                              <span className="text-[11px] font-semibold text-zinc-600 dark:text-zinc-400 block">
                                Supplier Terdaftar Lainnya ({others.length})
                              </span>
                              <div className="space-y-1.5 max-h-36 overflow-y-auto pr-0.5">
                                {others.map((sup) => {
                                  const isSelected = assignSupplierId === sup.id;
                                  return (
                                    <button
                                      key={sup.id}
                                      type="button"
                                      onClick={() => handleSelectSupplierOption(sup)}
                                      className={`w-full text-left p-2.5 min-h-[44px] rounded-xl border transition-colors flex items-center justify-between gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-600 ${
                                        isSelected
                                          ? "border-amber-600 bg-amber-50 dark:bg-amber-950/40 ring-1 ring-amber-600"
                                          : "border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800/60"
                                      }`}
                                    >
                                      <div className="min-w-0">
                                        <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100 block truncate">
                                          <HighlightText text={sup.name} query={effectiveSupQuery} />
                                        </span>
                                        <span className="text-[10px] text-zinc-500 dark:text-zinc-400">
                                          Belum ada riwayat barang ini
                                        </span>
                                      </div>
                                      {isSelected && (
                                        <Check className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0" />
                                      )}
                                    </button>
                                  );
                                })}
                              </div>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })()
              )}

              <div className="space-y-1.5">
                <label
                  htmlFor="purchasing-estimated-price"
                  className="text-xs font-semibold text-zinc-700 dark:text-zinc-300"
                >
                  Estimasi Harga Satuan (Opsional)
                </label>
                <Input
                  id="purchasing-estimated-price"
                  type="number"
                  step="any"
                  min="0"
                  value={assignEstimatedPrice ?? ""}
                  onChange={(e) =>
                    setAssignEstimatedPrice(e.target.value ? Number(e.target.value) : undefined)
                  }
                  placeholder="Rp per satuan"
                  className="text-xs h-10 sm:h-9"
                />
              </div>
            </div>
          )}

          <DialogFooter className="px-5 py-3 border-t border-zinc-100 dark:border-zinc-800 shrink-0 flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={assignCloseGuard.requestClose}
              className="min-h-[44px] sm:min-h-[36px] px-3 text-xs rounded-xl"
            >
              Batal
            </Button>
            <Button
              type="button"
              onClick={() => {
                if (!assignDialogItem || !assignSupplierId) {
                  toast.error("Pilih supplier dari daftar terdaftar terlebih dahulu");
                  return;
                }
                assignSupplierMutation.mutate(
                  {
                    itemId: assignDialogItem.id,
                    supplierId: assignSupplierId,
                    supplierName: assignSupplierName,
                    estimatedPrice: assignEstimatedPrice,
                  },
                  {
                    onSuccess: () => setAssignDialogItem(null),
                  }
                );
              }}
              disabled={!assignSupplierId || assignSupplierMutation.isPending}
              className="h-10 sm:h-9 px-4 text-xs bg-amber-700 hover:bg-amber-800 disabled:opacity-50 text-white font-semibold rounded-xl"
            >
              {assignSupplierMutation.isPending ? "Menyimpan..." : "Simpan Supplier"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Modal Koreksi Item */}
      <Dialog
        open={!!editPurchasingItem}
        onOpenChange={(open) => {
          if (!open) editCloseGuard.requestClose();
        }}
      >
        <DialogContent className="w-[calc(100vw-1rem)] sm:max-w-md max-h-[92dvh] flex flex-col p-0 overflow-hidden bg-white dark:bg-zinc-950 rounded-2xl">
          <DialogHeader className="px-5 pt-4 pb-3 border-b border-zinc-100 dark:border-zinc-800 shrink-0 text-left">
            <DialogTitle className="text-base font-bold text-zinc-900 dark:text-zinc-100 flex items-center gap-2 pr-6">
              <Edit2 className="w-4 h-4 text-amber-700 dark:text-amber-400" /> Koreksi Barang Belanja
            </DialogTitle>
          </DialogHeader>

          <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3">
            <div className="space-y-1">
              <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                Nama Barang
              </label>
              <Input
                value={editItemName}
                onChange={(e) => setEditItemName(e.target.value)}
                className="text-xs h-10 sm:h-9"
                autoFocus
              />
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div className="space-y-1">
                <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                  Jumlah (Qty)
                </label>
                <Input
                  type="number"
                  step="any"
                  min="0.1"
                  value={editItemQty}
                  onChange={(e) => setEditItemQty(parseFloat(e.target.value) || 0)}
                  className="text-xs h-10 sm:h-9 font-bold tabular-nums"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                  Satuan
                </label>
                <AdaptiveSelect
                  value={editItemUnit}
                  onValueChange={(val) => setEditItemUnit(val || "Pcs")}
                  options={(PURCHASING_UNITS.includes(editItemUnit)
                    ? PURCHASING_UNITS
                    : [editItemUnit, ...PURCHASING_UNITS]
                  ).map((u) => ({ value: u, label: u }))}
                  creatable={true}
                  creatablePrefix="Satuan"
                  className="h-10 sm:h-9 text-xs font-semibold"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                Estimasi Harga Satuan (Opsional)
              </label>
              <Input
                type="number"
                step="any"
                min="0"
                value={editItemPrice ?? ""}
                onChange={(e) =>
                  setEditItemPrice(e.target.value ? Number(e.target.value) : undefined)
                }
                placeholder="Rp per satuan"
                className="text-xs h-10 sm:h-9"
              />
            </div>

            <div className="space-y-1">
              <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                Catatan Koreksi
              </label>
              <Input
                value={editItemNotes}
                onChange={(e) => setEditItemNotes(e.target.value)}
                placeholder="Mis: Stok supplier sisa 3 kg..."
                className="text-xs h-10 sm:h-9"
              />
            </div>
          </div>

          <DialogFooter className="px-5 py-3 border-t border-zinc-100 dark:border-zinc-800 shrink-0 flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={editCloseGuard.requestClose}
              className="min-h-[44px] sm:min-h-[36px] px-3 text-xs rounded-xl"
            >
              Batal
            </Button>
            <Button
              type="button"
              onClick={() => {
                if (!editPurchasingItem) return;
                if (!editItemName.trim() || editItemQty <= 0) {
                  toast.error("Nama barang dan jumlah (> 0) wajib valid.");
                  return;
                }
                updatePurchasingItemMutation.mutate(
                  {
                    itemId: editPurchasingItem.id,
                    data: {
                      item_name: editItemName.trim(),
                      qty: editItemQty,
                      unit: editItemUnit,
                      estimated_price: editItemPrice,
                      notes: editItemNotes.trim() || "-",
                    },
                  },
                  {
                    onSuccess: () => setEditPurchasingItem(null),
                  }
                );
              }}
              disabled={updatePurchasingItemMutation.isPending}
              className="min-h-[44px] sm:min-h-[36px] px-4 text-xs bg-amber-700 hover:bg-amber-800 text-white font-semibold rounded-xl"
            >
              {updatePurchasingItemMutation.isPending ? "Menyimpan..." : "Simpan Koreksi"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Modal Barang Tidak Ada / Batalkan */}
      <Dialog
        open={!!cancelPurchasingTarget}
        onOpenChange={(open) => {
          if (!open) cancelCloseGuard.requestClose();
        }}
      >
        <DialogContent className="w-[calc(100vw-1rem)] sm:max-w-md max-h-[92dvh] flex flex-col p-0 overflow-hidden bg-white dark:bg-zinc-950 rounded-2xl">
          <DialogHeader className="px-5 pt-4 pb-3 border-b border-zinc-100 dark:border-zinc-800 shrink-0 text-left">
            <DialogTitle className="text-base font-bold text-zinc-900 dark:text-zinc-100 flex items-center gap-2 pr-6">
              <XCircle className="w-5 h-5 text-rose-700 dark:text-rose-400" /> Barang Tidak Ada / Batalkan
            </DialogTitle>
          </DialogHeader>

          {cancelPurchasingTarget && (
            <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3">
              <div className="p-3 rounded-xl bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 text-xs">
                <div className="font-bold text-zinc-900 dark:text-zinc-100">
                  {cancelPurchasingTarget.item_name}
                </div>
                <div className="text-zinc-600 dark:text-zinc-400 mt-0.5">
                  {cancelPurchasingTarget.qty} {cancelPurchasingTarget.unit}
                  {cancelPurchasingTarget.supplier_name && cancelPurchasingTarget.supplier_name !== "-"
                    ? ` • ${cancelPurchasingTarget.supplier_name}`
                    : ""}
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                  Alasan Ketidaksediaan
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {[
                    "Stok supplier kosong",
                    "Barang tidak tersedia",
                    "Salah input staf",
                    "Diganti item lain",
                  ].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setCancelPurchasingReason(preset)}
                      className={`px-2.5 py-1.5 min-h-[36px] rounded-lg text-[11px] font-semibold border transition-colors ${
                        cancelPurchasingReason === preset
                          ? "border-rose-600 bg-rose-50 text-rose-800 dark:bg-rose-950/40 dark:text-rose-300"
                          : "border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800"
                      }`}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
                <Input
                  value={cancelPurchasingReason}
                  onChange={(e) => setCancelPurchasingReason(e.target.value)}
                  placeholder="Tulis alasan singkat..."
                  className="text-xs h-10 sm:h-9 mt-1"
                />
              </div>
            </div>
          )}

          <DialogFooter className="px-5 py-3 border-t border-zinc-100 dark:border-zinc-800 shrink-0 flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={cancelCloseGuard.requestClose}
              className="min-h-[44px] sm:min-h-[36px] px-3 text-xs rounded-xl"
            >
              Batal
            </Button>
            <Button
              type="button"
              onClick={() => {
                if (!cancelPurchasingTarget) return;
                cancelPurchasingItemMutation.mutate(
                  {
                    itemId: cancelPurchasingTarget.id,
                    reason: cancelPurchasingReason.trim() || "Barang tidak tersedia di supplier",
                  },
                  {
                    onSuccess: () => setCancelPurchasingTarget(null),
                  }
                );
              }}
              disabled={cancelPurchasingItemMutation.isPending}
              className="min-h-[44px] sm:min-h-[36px] px-4 text-xs bg-rose-700 hover:bg-rose-800 text-white font-semibold rounded-xl"
            >
              {cancelPurchasingItemMutation.isPending ? "Memproses..." : "Konfirmasi Tidak Ada"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Modal Tambah Barang Susulan (Format & UX disamakan dengan Listing Request Belanja) */}
      <Dialog
        open={isAddPurchasingOpen}
        onOpenChange={(open) => {
          if (!open) susulanCloseGuard.requestClose();
        }}
      >
        <DialogContent
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            susulanQuickInputRef.current?.focus();
          }}
          className="w-[calc(100vw-1rem)] sm:w-[95vw] sm:max-w-3xl lg:max-w-5xl max-h-[94dvh] flex flex-col p-0 overflow-hidden bg-background border-border shadow-xl rounded-xl"
        >
          <DialogHeader className="px-4 sm:px-6 py-3.5 border-b border-border/80 bg-background shrink-0 text-left">
            <div className="pr-7">
              <DialogTitle className="text-base font-bold tracking-tight text-foreground flex items-center gap-2">
                <Plus className="w-4 h-4 text-amber-700 dark:text-amber-400" /> Tambah Barang Susulan
              </DialogTitle>
              <p className="text-xs text-muted-foreground mt-0.5">
                Tambahkan beberapa barang susulan sekaligus dengan quick-add, stepper qty, kategori, dan supplier tujuan.
              </p>
            </div>
          </DialogHeader>

          <form
            noValidate
            onSubmit={handleSubmitSusulan}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                handleSubmitSusulan();
              }
            }}
            className="flex-1 flex flex-col min-h-0 overflow-hidden"
          >
            <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 space-y-5">
              {/* Target Request & Supplier Default Header */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pb-4 border-b border-border/70">
                <div className="space-y-1">
                  <label className="text-xs font-medium text-foreground block">
                    Gabungkan ke Request Belanja
                  </label>
                  <AdaptiveSelect
                    value={susulanRequestId ? String(susulanRequestId) : "__AUTO__"}
                    onValueChange={(val) =>
                      setSusulanRequestId(val && val !== "__AUTO__" ? Number(val) : null)
                    }
                    options={activeRequestOptions}
                    placeholder="Otomatis (Request aktif)"
                    searchPlaceholder="Cari request..."
                    className="h-10 sm:h-9 text-xs"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-medium text-foreground block">
                    Supplier Default Item Susulan
                  </label>
                  <AdaptiveSelect
                    value={susulanDefaultSupplierId ? String(susulanDefaultSupplierId) : "__UNASSIGNED__"}
                    onValueChange={(val) =>
                      setSusulanDefaultSupplierId(
                        val && val !== "__UNASSIGNED__" ? Number(val) : null
                      )
                    }
                    options={susulanSupplierOptions}
                    placeholder="Belum Ditentukan"
                    searchPlaceholder="Cari supplier..."
                    className="h-10 sm:h-9 text-xs"
                  />
                </div>
              </div>

              {susulanValidationError && (
                <div
                  role="alert"
                  className="p-3 rounded-xl border border-rose-200 bg-rose-50 dark:border-rose-900 dark:bg-rose-950/30 text-xs text-rose-800 dark:text-rose-300 flex items-center gap-2"
                >
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{susulanValidationError}</span>
                </div>
              )}

              <PurchaseRequestItemsEditor
                items={susulanItems}
                onChange={(nextItems) => {
                  setSusulanItems(nextItems);
                  if (susulanValidationError) setSusulanValidationError(null);
                }}
                itemSuggestions={itemSuggestions}
                categories={categories}
                suppliers={suppliers}
                defaultSupplierId={susulanDefaultSupplierId}
                showProcurementFields={true}
                quickQuery={susulanQuickQuery}
                onQuickQueryChange={(val) => {
                  setSusulanQuickQuery(val);
                  if (susulanValidationError) setSusulanValidationError(null);
                }}
                quickInputRef={susulanQuickInputRef}
                compactHeaderLabel="Daftar Barang Susulan"
                emptyStateCopy="Belum ada barang susulan dalam daftar. Ketik nama bahan di kotak cepat di atas lalu tekan Enter."
              />
            </div>

            <div className="px-4 sm:px-6 py-3 border-t border-border/80 bg-background shrink-0 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                <span>
                  Total{" "}
                  <strong className="text-foreground">
                    {susulanFooterSummary.totalItems}
                  </strong>{" "}
                  barang susulan
                </span>
                {susulanFooterSummary.estimatedTotal > 0 && (
                  <span className="font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">
                    Est. ~{formatRupiah(susulanFooterSummary.estimatedTotal)}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap sm:flex-nowrap items-center justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={susulanCloseGuard.requestClose}
                  disabled={addPurchasingItemsBatchMutation.isPending}
                  className="min-h-[44px] sm:min-h-[36px] px-4 text-xs font-medium"
                >
                  Batal
                </Button>
                <Button
                  type="submit"
                  disabled={addPurchasingItemsBatchMutation.isPending}
                  className="min-h-[44px] sm:min-h-[36px] px-5 text-xs bg-amber-700 hover:bg-amber-800 text-white font-semibold flex items-center gap-2"
                >
                  <span>
                    {addPurchasingItemsBatchMutation.isPending
                      ? "Menyimpan..."
                      : "Tambah ke Antrean Purchasing"}
                  </span>
                  {!addPurchasingItemsBatchMutation.isPending && (
                    <kbd className="hidden sm:inline-block text-[10px] font-mono opacity-80 px-1.5 py-0.5 rounded bg-background/20">
                      Ctrl/⌘+↵
                    </kbd>
                  )}
                </Button>
              </div>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <DirtyCloseConfirmDialog
        open={assignCloseGuard.confirmOpen}
        onOpenChange={assignCloseGuard.setConfirmOpen}
        onConfirmDiscard={assignCloseGuard.confirmDiscard}
        onCancel={assignCloseGuard.cancelDiscard}
      />

      <DirtyCloseConfirmDialog
        open={editCloseGuard.confirmOpen}
        onOpenChange={editCloseGuard.setConfirmOpen}
        onConfirmDiscard={editCloseGuard.confirmDiscard}
        onCancel={editCloseGuard.cancelDiscard}
      />

      <DirtyCloseConfirmDialog
        open={cancelCloseGuard.confirmOpen}
        onOpenChange={cancelCloseGuard.setConfirmOpen}
        onConfirmDiscard={cancelCloseGuard.confirmDiscard}
        onCancel={cancelCloseGuard.cancelDiscard}
      />

      <DirtyCloseConfirmDialog
        open={susulanCloseGuard.confirmOpen}
        onOpenChange={susulanCloseGuard.setConfirmOpen}
        onConfirmDiscard={susulanCloseGuard.confirmDiscard}
        onCancel={susulanCloseGuard.cancelDiscard}
      />

      <RequestDetailModal
        requestId={activeDetailId}
        isOpen={Boolean(activeDetailId)}
        onClose={() => {
          setSelectedDetailId(null);
          clearRequestIdParam();
        }}
        mode="purchasing"
        canOpenWarehouse={canOpenWarehouse}
        isMutating={
          markOrderedMutation.isPending ||
          fulfillMutation.isPending ||
          confirmOrderWithInvoiceMutation.isPending
        }
        onMarkOrdered={(ids) => {
          const allFlat = purchasingGroups.flatMap((g) => g.items || []);
          const matched = allFlat.filter((it) => ids.includes(it.id));
          if (matched.length > 0) {
            setInvoiceModalContext({
              items: matched,
              supplierId: matched[0].supplier_id,
              supplierName: matched[0].supplier_name || "Supplier",
            });
          } else {
            markOrderedMutation.mutate(ids);
          }
        }}
        onOpenCheckBarang={(reqId) => navigate(`/gudang?request_id=${reqId}`)}
        onFulfill={(r) => fulfillMutation.mutate(r.id)}
      />

      <PurchasingOrderInvoiceModal
        isOpen={Boolean(invoiceModalContext)}
        onClose={() => setInvoiceModalContext(null)}
        targetItems={invoiceModalContext?.items || []}
        supplierId={invoiceModalContext?.supplierId}
        supplierName={invoiceModalContext?.supplierName || "-"}
        categories={categories}
        units={units}
        paymentMethods={paymentMethods}
        isSubmitting={
          confirmOrderWithInvoiceMutation.isPending || markOrderedMutation.isPending
        }
        onConfirmWithInvoice={(payload, done) =>
          confirmOrderWithInvoiceMutation.mutate(payload, { onSuccess: done })
        }
        onMarkWaitingInvoice={(ids, done) =>
          markOrderedMutation.mutate(ids, { onSuccess: done })
        }
      />

      <TransferProofPreviewDialog
        open={Boolean(previewInvoiceProof)}
        onOpenChange={(open) => {
          if (!open) setPreviewInvoiceProof(null);
        }}
        url={previewInvoiceProof?.url}
        fileName={previewInvoiceProof?.name}
        title={previewInvoiceProof?.title || "Pratinjau Dokumen Invoice"}
      />
    </div>
  );
};
