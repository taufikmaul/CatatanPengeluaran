import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ItemSuggestion,
  PurchaseRequest,
  PurchaseRequestFormData,
  PurchaseRequestItemFormData,
} from "@/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { AdaptiveSelect } from "@/components/ui/searchable-select";
import { PurchaseRequestItemsEditor } from "@/components/forms/PurchaseRequestItemsEditor";
import {
  DirtyCloseConfirmDialog,
  useDirtyCloseConfirm,
} from "@/components/common/DirtyCloseGuard";
import { formatRupiah } from "@/lib/formatters";
import { AlertCircle, Save, Store } from "lucide-react";

interface PurchaseRequestDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  onSubmit: (data: PurchaseRequestFormData, requestId?: number) => void;
  initialData?: PurchaseRequest | null;
  isSubmitting?: boolean;
  itemSuggestions?: ItemSuggestion[];
  recentRequests?: PurchaseRequest[];
  categories?: string[];
  currentUser?: string;
}

const DEFAULT_CATEGORIES = [
  "Bahan Kue",
  "Bahan Minuman",
  "Kebersihan",
  "Kantor",
  "Kemasan",
  "Operasional",
  "Topper & Mainan",
  "Renovasi",
];

function serializeSnapshot(state: {
  title: string;
  urgency: "NORMAL" | "URGENT";
  requesterName: string;
  generalNotes: string;
  requestDate: string;
  items: PurchaseRequestItemFormData[];
}) {
  return JSON.stringify(state);
}

export const PurchaseRequestDrawer: React.FC<PurchaseRequestDrawerProps> = ({
  isOpen,
  onClose,
  onSubmit,
  initialData,
  isSubmitting = false,
  itemSuggestions = [],
  categories = DEFAULT_CATEGORIES,
  currentUser = "",
}) => {
  const [title, setTitle] = useState("Request Belanja");
  const [urgency, setUrgency] = useState<"NORMAL" | "URGENT">("NORMAL");
  const [requesterName, setRequesterName] = useState(currentUser || "Staf Dapur");
  const [generalNotes, setGeneralNotes] = useState("");
  const [requestDate, setRequestDate] = useState(
    new Date().toISOString().split("T")[0]
  );
  const [items, setItems] = useState<PurchaseRequestItemFormData[]>([]);
  const [quickQuery, setQuickQuery] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);

  const quickInputRef = useRef<HTMLInputElement>(null);
  const initialSnapshotRef = useRef<string>("");

  useEffect(() => {
    const today = new Date().toISOString().split("T")[0];
    let nextTitle = "Request Belanja";
    let nextUrgency: "NORMAL" | "URGENT" = "NORMAL";
    let nextRequester = currentUser || "Staf Dapur";
    let nextNotes = "";
    let nextDate = today;
    let nextItems: PurchaseRequestItemFormData[] = [];

    if (initialData) {
      nextTitle = initialData.title || "Request Belanja";
      nextUrgency = initialData.urgency || "NORMAL";
      nextRequester = initialData.requester_name || currentUser || "Staf Dapur";
      nextNotes = initialData.notes === "-" ? "" : initialData.notes;
      nextDate = initialData.request_date || today;

      if (initialData.items && initialData.items.length > 0) {
        nextItems = initialData.items.map((i) => ({
          id: i.id,
          item_name: i.item_name,
          qty: i.qty,
          unit: i.unit || "Pcs",
          category: i.category || "Bahan Kue",
          estimated_price: i.estimated_price || undefined,
          supplier_id: i.supplier_id ?? null,
          supplier_name: i.supplier_name || "-",
          notes: i.notes === "-" ? "" : i.notes,
        }));
      } else if (
        initialData.item_name &&
        initialData.item_name !== "Draft Belanja"
      ) {
        nextItems = [
          {
            item_name: initialData.item_name,
            qty: initialData.qty || 1,
            unit: initialData.unit || "Pcs",
            category: initialData.category || "Bahan Kue",
            estimated_price: initialData.estimated_price || undefined,
            notes: initialData.notes === "-" ? "" : initialData.notes,
          },
        ];
      }
    }

    setTitle(nextTitle);
    setUrgency(nextUrgency);
    setRequesterName(nextRequester);
    setGeneralNotes(nextNotes);
    setRequestDate(nextDate);
    setItems(nextItems);
    setQuickQuery("");
    setValidationError(null);

    initialSnapshotRef.current = serializeSnapshot({
      title: nextTitle,
      urgency: nextUrgency,
      requesterName: nextRequester,
      generalNotes: nextNotes,
      requestDate: nextDate,
      items: nextItems,
    });
  }, [initialData, isOpen, currentUser]);

  const currentSnapshot = useMemo(
    () =>
      serializeSnapshot({
        title,
        urgency,
        requesterName,
        generalNotes,
        requestDate,
        items,
      }),
    [title, urgency, requesterName, generalNotes, requestDate, items]
  );

  const isDirty =
    isOpen &&
    (currentSnapshot !== initialSnapshotRef.current ||
      quickQuery.trim().length > 0);

  const {
    confirmOpen,
    setConfirmOpen,
    requestClose,
    confirmDiscard,
    cancelDiscard,
  } = useDirtyCloseConfirm(isDirty, onClose);

  const footerSummary = useMemo(() => {
    const validItems = items.filter((i) => i.item_name.trim().length > 0);
    let estimatedTotal = 0;
    let pricedCount = 0;
    const supplierSet = new Set<string>();

    for (const it of validItems) {
      if (it.estimated_price && it.estimated_price > 0) {
        estimatedTotal += it.estimated_price * (it.qty || 1);
        pricedCount += 1;
      }
      const sup = (it.supplier_name || "").trim();
      if (sup && sup !== "-") {
        supplierSet.add(sup);
      }
    }

    return {
      totalItems: validItems.length,
      estimatedTotal,
      pricedCount,
      suppliers: Array.from(supplierSet),
    };
  }, [items]);

  const focusQuickInput = () => {
    quickInputRef.current?.focus();
    requestAnimationFrame(() => {
      quickInputRef.current?.focus();
    });
  };

  const submitCurrentRequest = (
    targetStatus: "DRAFT" | "PENDING" = "PENDING"
  ) => {
    if (isSubmitting) return;

    const validItems = items.filter((i) => i.item_name.trim().length > 0);
    if (targetStatus === "PENDING" && validItems.length === 0) {
      setValidationError(
        "Tambahkan minimal 1 barang ke daftar belanja sebelum mengirim."
      );
      focusQuickInput();
      return;
    }

    const hasDraftMetadata =
      (title.trim().length > 0 && title.trim() !== "Request Belanja") ||
      generalNotes.trim().length > 0;
    if (
      targetStatus === "DRAFT" &&
      validItems.length === 0 &&
      !hasDraftMetadata
    ) {
      setValidationError(
        "Isi judul khusus, catatan, atau tambahkan minimal 1 barang untuk menyimpan draft."
      );
      focusQuickInput();
      return;
    }

    const firstItem = validItems[0];
    const payload: PurchaseRequestFormData = {
      title: title.trim() || "Request Belanja",
      urgency,
      requester_name: requesterName.trim() || "Staf Toko",
      notes: generalNotes.trim() || "-",
      request_date: requestDate,
      status: targetStatus,
      items: validItems,
      item_name: firstItem ? firstItem.item_name : "Draft Belanja",
      qty: firstItem ? firstItem.qty : 1,
      unit: firstItem ? firstItem.unit : "Pcs",
      category: firstItem ? firstItem.category : undefined,
    };

    onSubmit(
      payload,
      initialData?.id && initialData.id > 0 ? initialData.id : undefined
    );
  };

  const handleFormKeyDown = (e: React.KeyboardEvent<HTMLFormElement>) => {
    if (
      (e.metaKey || e.ctrlKey) &&
      e.key === "Enter" &&
      !e.nativeEvent.isComposing
    ) {
      e.preventDefault();
      submitCurrentRequest("PENDING");
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    submitCurrentRequest("PENDING");
  };

  const isEditingExisting = Boolean(initialData?.id && initialData.id > 0);
  const isEditingDraft = isEditingExisting && initialData?.status === "DRAFT";
  const canSaveAsDraft = !isEditingExisting || isEditingDraft;
  const primarySubmitLabel =
    isEditingExisting && !isEditingDraft
      ? "Simpan Perubahan"
      : "Kirim Daftar Belanja";

  return (
    <>
      <Dialog
        open={isOpen}
        onOpenChange={(open) => {
          if (!open) requestClose();
        }}
      >
        <DialogContent
          onOpenAutoFocus={(e) => {
            if (!isEditingExisting) {
              e.preventDefault();
              focusQuickInput();
            }
          }}
          className="w-[calc(100vw-1rem)] sm:w-[95vw] sm:max-w-3xl lg:max-w-5xl max-h-[94dvh] flex flex-col p-0 overflow-hidden bg-background border-border shadow-xl rounded-xl"
        >
          <DialogHeader className="px-4 sm:px-6 py-3.5 border-b border-border/80 bg-background shrink-0 text-left">
            <div className="pr-7">
              <div className="flex items-center gap-2 flex-wrap">
                <DialogTitle className="text-base font-bold tracking-tight text-foreground">
                  {isEditingDraft
                    ? "Edit Draft Belanja"
                    : isEditingExisting
                    ? "Edit Daftar Belanja"
                    : "Listing Request Belanja"}
                </DialogTitle>
                {isEditingDraft && (
                  <Badge variant="outline" className="text-[11px]">
                    Draft
                  </Badge>
                )}
              </div>
              <p className="text-xs text-muted-foreground mt-0.5">
                Catat beberapa barang kebutuhan dapur atau toko dalam 1 pengajuan untuk diteruskan ke Purchasing.
              </p>
            </div>
          </DialogHeader>

          <form
            noValidate
            onSubmit={handleSubmit}
            onKeyDown={handleFormKeyDown}
            className="flex-1 flex flex-col min-h-0 overflow-hidden"
          >
            <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 space-y-5">
              {/* Header Data: Judul, Pemohon, Urgensi & Catatan Umum */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pb-4 border-b border-border/70">
                <div className="space-y-1">
                  <label className="text-xs font-medium text-foreground block">
                    Keperluan / Judul
                  </label>
                  <Input
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") e.preventDefault();
                    }}
                    placeholder="Mis: Bahan Roti Manis / Stok Mingguan"
                    className="h-10 sm:h-9 text-xs"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-medium text-foreground block">
                    Pemohon (Staf/Bagian)
                  </label>
                  <Input
                    value={requesterName}
                    onChange={(e) => setRequesterName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") e.preventDefault();
                    }}
                    placeholder="Misal: Dapur / Siti"
                    className="h-10 sm:h-9 text-xs"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-medium text-foreground block">
                    Tingkat Urgensi
                  </label>
                  <AdaptiveSelect
                    value={urgency}
                    onValueChange={(val) =>
                      setUrgency(val as "NORMAL" | "URGENT")
                    }
                    options={[
                      { value: "NORMAL", label: "Biasa (Normal)" },
                      { value: "URGENT", label: "Urgent / Mendesak" },
                    ]}
                    className="h-10 sm:h-9 text-xs"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-medium text-foreground block">
                    Catatan Pengajuan (Opsional)
                  </label>
                  <Input
                    value={generalNotes}
                    onChange={(e) => setGeneralNotes(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") e.preventDefault();
                    }}
                    placeholder="Mis: Untuk produksi akhir pekan..."
                    className="h-10 sm:h-9 text-xs"
                  />
                </div>
              </div>

              {validationError && (
                <div
                  role="alert"
                  className="p-3 rounded-xl border border-rose-200 bg-rose-50 dark:border-rose-900 dark:bg-rose-950/30 text-xs text-rose-800 dark:text-rose-300 flex items-center gap-2"
                >
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{validationError}</span>
                </div>
              )}

              <PurchaseRequestItemsEditor
                items={items}
                onChange={(nextItems) => {
                  setItems(nextItems);
                  if (validationError) setValidationError(null);
                }}
                itemSuggestions={itemSuggestions}
                categories={categories}
                quickQuery={quickQuery}
                onQuickQueryChange={(val) => {
                  setQuickQuery(val);
                  if (validationError) setValidationError(null);
                }}
                quickInputRef={quickInputRef}
                compactHeaderLabel="Daftar Barang Belanjaan"
              />
            </div>

            {/* Sticky Footer Submit */}
            <div className="px-4 sm:px-6 py-3 border-t border-border/80 bg-background shrink-0 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                <span>
                  Total{" "}
                  <strong className="text-foreground">
                    {footerSummary.totalItems}
                  </strong>{" "}
                  barang
                </span>
                {footerSummary.estimatedTotal > 0 && (
                  <span className="font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">
                    Est. ~{formatRupiah(footerSummary.estimatedTotal)}
                    {footerSummary.pricedCount < footerSummary.totalItems && (
                      <span className="font-normal text-muted-foreground ml-1">
                        ({footerSummary.pricedCount}/{footerSummary.totalItems}{" "}
                        ada harga)
                      </span>
                    )}
                  </span>
                )}
                {footerSummary.suppliers.length > 0 && (
                  <span
                    title={footerSummary.suppliers.join(", ")}
                    className="inline-flex items-center gap-1"
                  >
                    <Store className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    {footerSummary.suppliers.length === 1
                      ? footerSummary.suppliers[0]
                      : `${footerSummary.suppliers.length} supplier`}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap sm:flex-nowrap items-center justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={requestClose}
                  disabled={isSubmitting}
                  className="min-h-[44px] sm:min-h-[36px] px-4 text-xs font-medium"
                >
                  Batal
                </Button>
                {canSaveAsDraft && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => submitCurrentRequest("DRAFT")}
                    disabled={isSubmitting}
                    className="min-h-[44px] sm:min-h-[36px] px-4 text-xs font-medium flex items-center gap-1.5"
                  >
                    <Save className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Simpan Draft</span>
                  </Button>
                )}
                <Button
                  type="submit"
                  disabled={isSubmitting}
                  className="min-h-[44px] sm:min-h-[36px] px-5 text-xs font-semibold flex items-center gap-2"
                >
                  <span>
                    {isSubmitting ? "Menyimpan..." : primarySubmitLabel}
                  </span>
                  {!isSubmitting && (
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
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        onConfirmDiscard={confirmDiscard}
        onCancel={cancelDiscard}
      />
    </>
  );
};
