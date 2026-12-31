import React, { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { getPurchaseRequestDetail } from "@/lib/api";
import { PurchaseRequestItem } from "@/types";
import { usePurchaseRequestWorkflow } from "@/components/requests/usePurchaseRequestWorkflow";
import {
  RequestDetailModal,
  useRequestIdQueryParam,
} from "@/components/requests/RequestDetailModal";
import {
  DirtyCloseConfirmDialog,
  useDirtyCloseConfirm,
} from "@/components/common/DirtyCloseGuard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DatePicker } from "@/components/ui/date-picker";
import { toIsoDate } from "@/lib/formatters";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { HighlightText, SearchMinCharHint } from "@/components/common/HighlightText";
import { getEffectiveSearchQuery } from "@/lib/searchHighlight";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  PackageCheck,
  Search,
  Store,
  Calendar,
  Clock,
  CheckCircle2,
  AlertTriangle,
  AlertCircle,
  FileCheck,
} from "lucide-react";

interface WarehouseReceivingPageProps {
  currentUser?: string;
}

export const WarehouseReceivingPage: React.FC<WarehouseReceivingPageProps> = ({
  currentUser = "",
}) => {
  const { requestIdFromUrl, clearRequestIdParam } = useRequestIdQueryParam();
  const [warehouseSearch, setWarehouseSearch] = useState("");
  const [warehouseStatusFilter, setWarehouseStatusFilter] = useState<"ALL" | "PENDING" | "RECEIVED">("PENDING");
  const [detailRequestId, setDetailRequestId] = useState<number | null>(null);

  // Receive modal state
  const [receiveDialogItem, setReceiveDialogItem] = useState<PurchaseRequestItem | null>(null);
  const [receiveQty, setReceiveQty] = useState<number>(0);
  const [receiveExpDate, setReceiveExpDate] = useState<string>("");
  const [receiveInspector, setReceiveInspector] = useState<string>(currentUser || "Staf Gudang");
  const [receiveNotes, setReceiveNotes] = useState<string>("");
  const receiveSnapshotRef = useRef<string>("");
  const autoOpenedForRequestRef = useRef<number | null>(null);

  const {
    queryClient,
    warehouseItems,
    isLoadingWarehouse,
    isErrorWarehouse,
    receiveItemMutation,
  } = usePurchaseRequestWorkflow({
    enableWarehouse: true,
    warehouseSearch,
  });

  const { data: focusedRequest } = useQuery({
    queryKey: ["purchase-request-detail", requestIdFromUrl],
    queryFn: () => getPurchaseRequestDetail(requestIdFromUrl!),
    enabled: Boolean(requestIdFromUrl),
    staleTime: 10_000,
  });

  const scopedWarehouseItems = useMemo(() => {
    if (!requestIdFromUrl) return warehouseItems;
    return warehouseItems.filter((it) => it.request_id === requestIdFromUrl);
  }, [warehouseItems, requestIdFromUrl]);

  const summary = useMemo(() => {
    let pending = 0;
    let received = 0;
    let variance = 0;
    let missingExp = 0;

    for (const it of scopedWarehouseItems) {
      if (it.receiving_status === "PENDING") {
        pending += 1;
      } else {
        received += 1;
        if (it.receiving_status === "KURANG" || it.receiving_status === "LEBIH") {
          variance += 1;
        }
        if (!it.expired_date) {
          missingExp += 1;
        }
      }
    }

    return { pending, received, variance, missingExp };
  }, [scopedWarehouseItems]);

  const filteredItems = useMemo(() => {
    return scopedWarehouseItems.filter((item) => {
      if (warehouseStatusFilter === "PENDING") return item.receiving_status === "PENDING";
      if (warehouseStatusFilter === "RECEIVED") return item.receiving_status !== "PENDING";
      return true;
    });
  }, [scopedWarehouseItems, warehouseStatusFilter]);

  const handleOpenReceiveDialog = (item: PurchaseRequestItem) => {
    const nextQty = item.qty_received ?? item.qty;
    const nextExp = item.expired_date || "";
    const nextInspector = currentUser || "Staf Gudang";
    const nextNotes = item.receiving_notes === "-" ? "" : item.receiving_notes || "";
    setReceiveDialogItem(item);
    setReceiveQty(nextQty);
    setReceiveExpDate(nextExp);
    setReceiveInspector(nextInspector);
    setReceiveNotes(nextNotes);
    receiveSnapshotRef.current = JSON.stringify({
      qty: nextQty,
      exp: nextExp,
      inspector: nextInspector,
      notes: nextNotes,
    });
  };

  useEffect(() => {
    if (!requestIdFromUrl || isLoadingWarehouse) return;
    if (autoOpenedForRequestRef.current === requestIdFromUrl) return;
    autoOpenedForRequestRef.current = requestIdFromUrl;

    const matching = warehouseItems.filter((it) => it.request_id === requestIdFromUrl);
    const pendingItems = matching.filter((it) => it.receiving_status === "PENDING");
    if (matching.length > 0 && pendingItems.length === 0) {
      setWarehouseStatusFilter("ALL");
    } else if (pendingItems.length > 0) {
      setWarehouseStatusFilter("PENDING");
    }
    if (pendingItems.length === 1) {
      handleOpenReceiveDialog(pendingItems[0]);
    }
  }, [requestIdFromUrl, isLoadingWarehouse, warehouseItems]);

  const isReceiveDirty = Boolean(
    receiveDialogItem &&
      JSON.stringify({
        qty: receiveQty,
        exp: receiveExpDate,
        inspector: receiveInspector,
        notes: receiveNotes,
      }) !== receiveSnapshotRef.current
  );

  const {
    confirmOpen: receiveConfirmOpen,
    setConfirmOpen: setReceiveConfirmOpen,
    requestClose: requestCloseReceive,
    confirmDiscard: confirmReceiveDiscard,
    cancelDiscard: cancelReceiveDiscard,
  } = useDirtyCloseConfirm(isReceiveDirty, () => setReceiveDialogItem(null));

  const handleSubmitReceive = () => {
    if (!receiveDialogItem) return;
    if (receiveQty <= 0) {
      toast.error("Jumlah diterima harus lebih dari 0.");
      return;
    }
    receiveItemMutation.mutate(
      {
        itemId: receiveDialogItem.id,
        data: {
          qty_received: receiveQty,
          expired_date: receiveExpDate || undefined,
          received_by: receiveInspector.trim() || "Staf Gudang",
          receiving_notes: receiveNotes.trim() || "-",
        },
      },
      {
        onSuccess: () => setReceiveDialogItem(null),
      }
    );
  };

  return (
    <div className="space-y-3 max-w-6xl mx-auto pb-8">
      {/* Banner Fokus Cek Barang dari Telegram (?request_id=) */}
      {requestIdFromUrl && (
        <div className="p-3.5 rounded-xl border border-blue-200 dark:border-blue-900 bg-blue-50/70 dark:bg-blue-950/25 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="space-y-0.5 text-xs">
            <div className="font-bold text-blue-950 dark:text-blue-200 flex flex-wrap items-center gap-2">
              <PackageCheck className="w-4 h-4 text-blue-700 dark:text-blue-400 shrink-0" />
              <span>
                Fokus Cek Barang:{" "}
                {focusedRequest
                  ? `${focusedRequest.request_number} - ${focusedRequest.title}`
                  : `Request #${requestIdFromUrl}`}
              </span>
              <Badge variant="outline" className="text-[10px] border-blue-300 bg-white dark:bg-zinc-900">
                Diperiksa {summary.received}/{scopedWarehouseItems.length} item dipesan
              </Badge>
            </div>
            {focusedRequest &&
              (focusedRequest.items || []).some((it) => it.order_status === "PENDING") && (
                <p className="text-[11px] text-amber-800 dark:text-amber-300">
                  Catatan: Sebagian item di request ini belum ditandai DIPESAN oleh Purchasing sehingga belum muncul di daftar cek gudang.
                </p>
              )}
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setDetailRequestId(requestIdFromUrl)}
              className="h-9 px-3 text-xs rounded-lg bg-white dark:bg-zinc-900"
            >
              Lihat Detail Request
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={clearRequestIdParam}
              className="h-9 px-3 text-xs rounded-lg bg-white dark:bg-zinc-900"
            >
              Lihat Semua Kedatangan
            </Button>
          </div>
        </div>
      )}

      {/* Action Toolbar */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2">
          <Badge variant="outline" className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">
            {filteredItems.length} Item Kedatangan
          </Badge>
          <span className="text-xs text-zinc-500">
            Pemeriksaan fisik barang &amp; tanggal kadaluarsa
          </span>
        </div>

        <Button
          variant="outline"
          size="sm"
          onClick={() => queryClient.invalidateQueries({ queryKey: ["warehouse-incoming"] })}
          className="h-9 px-3.5 text-xs font-semibold rounded-xl border-zinc-200 dark:border-zinc-800"
        >
          Refresh Daftar
        </Button>
      </div>

      {/* Ringkasan Penerimaan: Compact 1-Row Strip di Mobile, 4 Kartu di Desktop */}
      <div className="grid grid-cols-4 md:hidden rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] divide-x divide-[color:var(--ledger-hairline)] overflow-hidden">
        <button
          type="button"
          onClick={() => setWarehouseStatusFilter("PENDING")}
          className={`px-2 py-2 text-left ${
            warehouseStatusFilter === "PENDING" ? "bg-[var(--signal-transfer-soft)]" : ""
          }`}
        >
          <span className="block text-[10px] font-semibold text-[var(--ledger-muted)] truncate">
            Tunggu Cek
          </span>
          <span className="block text-sm font-bold text-[var(--signal-transfer)] tabular-nums mt-0.5">
            {summary.pending}
          </span>
        </button>
        <button
          type="button"
          onClick={() => setWarehouseStatusFilter("RECEIVED")}
          className={`px-2 py-2 text-left ${
            warehouseStatusFilter === "RECEIVED" ? "signal-surface-cleared" : ""
          }`}
        >
          <span className="block text-[10px] font-semibold text-[var(--ledger-muted)] truncate">
            Diperiksa
          </span>
          <span className="block text-sm font-bold text-[var(--signal-cleared)] tabular-nums mt-0.5">
            {summary.received}
          </span>
        </button>
        <div className="px-2 py-2">
          <span className="block text-[10px] font-semibold text-[var(--ledger-muted)] truncate">
            Selisih Qty
          </span>
          <span className="block text-sm font-bold text-[var(--signal-dp)] tabular-nums mt-0.5">
            {summary.variance}
          </span>
        </div>
        <div className="px-2 py-2">
          <span className="block text-[10px] font-semibold text-[var(--ledger-muted)] truncate">
            Tanpa Exp
          </span>
          <span className="block text-sm font-bold text-[var(--ledger-ink)] tabular-nums mt-0.5">
            {summary.missingExp}
          </span>
        </div>
      </div>

      <div className="hidden md:grid md:grid-cols-4 gap-3">
        <Card
          onClick={() => setWarehouseStatusFilter("PENDING")}
          className={`p-4 rounded-xl border cursor-pointer transition-all ${
            warehouseStatusFilter === "PENDING"
              ? "border-blue-600 bg-blue-50/50 dark:bg-blue-950/20 ring-1 ring-blue-600"
              : "border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:border-blue-500"
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-zinc-600 dark:text-zinc-300">
              Menunggu Fisik
            </span>
            <Clock className="w-4 h-4 text-blue-700 dark:text-blue-400" aria-hidden="true" />
          </div>
          <div className="mt-2">
            <span className="text-2xl font-bold text-blue-700 dark:text-blue-400 tabular-nums">
              {summary.pending}
            </span>
            <span className="text-[11px] text-zinc-600 dark:text-zinc-400 ml-1.5">item</span>
          </div>
        </Card>

        <Card
          onClick={() => setWarehouseStatusFilter("RECEIVED")}
          className={`p-4 rounded-xl border cursor-pointer transition-all ${
            warehouseStatusFilter === "RECEIVED"
              ? "border-emerald-600 bg-emerald-50/50 dark:bg-emerald-950/20 ring-1 ring-emerald-600"
              : "border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:border-emerald-500"
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-zinc-600 dark:text-zinc-300">
              Sudah Diperiksa
            </span>
            <CheckCircle2 className="w-4 h-4 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
          </div>
          <div className="mt-2">
            <span className="text-2xl font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
              {summary.received}
            </span>
            <span className="text-[11px] text-zinc-600 dark:text-zinc-400 ml-1.5">item</span>
          </div>
        </Card>

        <Card className="p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-zinc-600 dark:text-zinc-300">
              Selisih Qty
            </span>
            <AlertTriangle className="w-4 h-4 text-amber-700 dark:text-amber-400" aria-hidden="true" />
          </div>
          <div className="mt-2">
            <span className="text-2xl font-bold text-amber-800 dark:text-amber-300 tabular-nums">
              {summary.variance}
            </span>
            <span className="text-[11px] text-zinc-600 dark:text-zinc-400 ml-1.5">
              kurang/lebih
            </span>
          </div>
        </Card>

        <Card className="p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-zinc-600 dark:text-zinc-300">
              Tanpa Exp Date
            </span>
            <Calendar className="w-4 h-4 text-purple-700 dark:text-purple-400" aria-hidden="true" />
          </div>
          <div className="mt-2">
            <span className="text-2xl font-bold text-zinc-900 dark:text-zinc-100 tabular-nums">
              {summary.missingExp}
            </span>
            <span className="text-[11px] text-zinc-600 dark:text-zinc-400 ml-1.5">item</span>
          </div>
        </Card>
      </div>

      {/* Filter & Pencarian */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5 bg-[var(--ledger-surface)] p-2.5 sm:p-3.5 rounded-xl border border-[color:var(--ledger-hairline)]">
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          {[
            { id: "PENDING", label: "Menunggu Pemeriksaan" },
            { id: "RECEIVED", label: "Sudah Diperiksa" },
            { id: "ALL", label: "Semua Kedatangan" },
          ].map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setWarehouseStatusFilter(f.id as any)}
              className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-semibold transition-all shrink-0 ${
                warehouseStatusFilter === f.id
                  ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                  : "text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800"
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        <div className="flex-1 sm:max-w-xs">
          <div className="relative">
            <Search
              className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <Input
              value={warehouseSearch}
              onChange={(e) => setWarehouseSearch(e.target.value)}
              placeholder="Cari barang atau supplier..."
              className="pl-8 h-10 sm:h-9 text-xs bg-zinc-50 dark:bg-zinc-950 border-zinc-200 dark:border-zinc-800 rounded-lg"
            />
          </div>
          <SearchMinCharHint query={warehouseSearch} />
        </div>
      </div>

      {/* Daftar Barang Kedatangan */}
      {isLoadingWarehouse ? (
        <div className="py-16 text-center text-zinc-600 dark:text-zinc-400 text-xs">
          Memuat daftar kedatangan barang...
        </div>
      ) : isErrorWarehouse ? (
        <div
          role="alert"
          className="p-4 rounded-2xl border border-rose-200 bg-rose-50 text-xs text-rose-800 flex items-center gap-2"
        >
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>Gagal memuat data kedatangan gudang. Coba klik Refresh Daftar.</span>
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="py-14 px-4 text-center bg-white dark:bg-zinc-900 rounded-2xl border border-dashed border-zinc-300 dark:border-zinc-700 space-y-2">
          <div className="w-12 h-12 rounded-2xl bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-400 flex items-center justify-center mx-auto">
            <PackageCheck className="w-6 h-6" />
          </div>
          <h3 className="text-sm font-bold text-zinc-900 dark:text-zinc-100">
            Tidak Ada Barang untuk Diperiksa
          </h3>
          <p className="text-xs text-zinc-600 dark:text-zinc-400 max-w-sm mx-auto">
            {warehouseStatusFilter === "PENDING"
              ? "Semua pesanan yang datang sudah diperiksa, atau Purchasing belum menandai pesanan berstatus ORDERED."
              : "Belum ada data penerimaan barang yang cocok dengan pencarian."}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
          {filteredItems.map((item) => {
            const isChecked = item.receiving_status !== "PENDING";
            const isSesuai = item.receiving_status === "SESUAI";
            const isKurang = item.receiving_status === "KURANG";
            const isLebih = item.receiving_status === "LEBIH";

            return (
              <div
                key={item.id}
                className={`p-4 rounded-2xl border bg-white dark:bg-zinc-900 shadow-sm space-y-3 ${
                  !isChecked
                    ? "border-blue-200 dark:border-blue-900/50"
                    : isKurang
                    ? "border-amber-200 dark:border-amber-900/50"
                    : "border-zinc-200 dark:border-zinc-800"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h4 className="text-sm font-bold text-zinc-900 dark:text-zinc-100">
                        <HighlightText
                          text={item.item_name}
                          query={getEffectiveSearchQuery(warehouseSearch)}
                        />
                      </h4>
                      <Badge variant="outline" className="text-xs font-semibold">
                        Dipesan: {item.qty} {item.unit}
                      </Badge>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-600 dark:text-zinc-400 mt-1">
                      <span className="inline-flex items-center gap-1.5">
                        <Store className="w-3.5 h-3.5 text-zinc-500" aria-hidden="true" />
                        Supplier:{" "}
                        <HighlightText
                          text={item.supplier_name || "-"}
                          query={getEffectiveSearchQuery(warehouseSearch)}
                        />
                      </span>
                      {item.invoice_status === "INVOICED" ? (
                        <Badge className="bg-[var(--signal-cleared-soft)] text-[var(--signal-cleared)] border border-[var(--signal-cleared-border)] text-[10px] gap-1">
                          <FileCheck className="w-3 h-3" />
                          Invoice: {item.invoiced_qty ?? item.qty} {item.unit}
                        </Badge>
                      ) : (
                        <Badge variant="outline" className="text-[10px] text-amber-800 border-amber-300 dark:text-amber-300 dark:border-amber-800 gap-1">
                          <Clock className="w-3 h-3" /> Nota Menyusul (Purchasing)
                        </Badge>
                      )}
                    </div>
                  </div>

                  <div className="shrink-0">
                    {!isChecked ? (
                      <Badge
                        variant="outline"
                        className="text-blue-700 border-blue-300 dark:text-blue-300 dark:border-blue-800 text-[10px]"
                      >
                        Menunggu Fisik
                      </Badge>
                    ) : isSesuai ? (
                      <Badge className="bg-emerald-700 text-white text-[10px]">
                        Sesuai ({item.qty_received} {item.unit})
                      </Badge>
                    ) : isKurang ? (
                      <Badge className="bg-amber-700 text-white text-[10px]">
                        Kurang ({item.qty_received} {item.unit})
                      </Badge>
                    ) : isLebih ? (
                      <Badge className="bg-blue-700 text-white text-[10px]">
                        Lebih ({item.qty_received} {item.unit})
                      </Badge>
                    ) : null}
                  </div>
                </div>

                <div className="p-2.5 rounded-xl bg-zinc-50 dark:bg-zinc-950/60 border border-zinc-100 dark:border-zinc-800 text-xs space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-zinc-600 dark:text-zinc-400">Tanggal Expired:</span>
                    {item.expired_date ? (
                      <span className="font-bold text-purple-700 dark:text-purple-300 inline-flex items-center gap-1">
                        <Calendar className="w-3.5 h-3.5" aria-hidden="true" />
                        {item.expired_date}
                      </span>
                    ) : (
                      <span className="text-zinc-500 italic">Belum diinput</span>
                    )}
                  </div>

                  {isChecked && (
                    <div className="flex items-center justify-between text-[11px] text-zinc-600 dark:text-zinc-400 pt-1 border-t border-zinc-100 dark:border-zinc-800">
                      <span>Diperiksa: {item.received_by || "Gudang"}</span>
                      {item.received_at && (
                        <span>{new Date(item.received_at).toLocaleDateString("id-ID")}</span>
                      )}
                    </div>
                  )}

                  {item.receiving_notes && item.receiving_notes !== "-" && (
                    <div className="text-[11px] text-zinc-600 dark:text-zinc-400 pt-1">
                      Catatan: {item.receiving_notes}
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-end">
                  <Button
                    size="sm"
                    onClick={() => handleOpenReceiveDialog(item)}
                    className={`h-10 sm:h-9 px-3.5 text-xs font-semibold rounded-xl flex items-center gap-1.5 ${
                      !isChecked
                        ? "bg-blue-700 hover:bg-blue-800 text-white"
                        : "bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-800 dark:text-zinc-200"
                    }`}
                  >
                    <PackageCheck className="w-3.5 h-3.5" />
                    {isChecked ? "Perbarui Pemeriksaan" : "Periksa & Terima Barang"}
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Modal Pemeriksaan Fisik & Exp Date */}
      <Dialog
        open={!!receiveDialogItem}
        onOpenChange={(open) => {
          if (!open) requestCloseReceive();
        }}
      >
        <DialogContent className="w-[calc(100vw-1rem)] sm:max-w-md max-h-[92dvh] flex flex-col p-0 overflow-hidden bg-white dark:bg-zinc-950 rounded-2xl">
          <DialogHeader className="px-5 pt-4 pb-3 border-b border-zinc-100 dark:border-zinc-800 shrink-0 text-left">
            <DialogTitle className="text-base font-bold text-zinc-900 dark:text-zinc-100 flex items-center gap-2 pr-6">
              <PackageCheck className="w-5 h-5 text-blue-700 dark:text-blue-400" /> Pemeriksaan Fisik Barang
            </DialogTitle>
          </DialogHeader>

          {receiveDialogItem && (
            <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
              <div className="p-3 bg-zinc-50 dark:bg-zinc-900 rounded-xl border border-zinc-200 dark:border-zinc-800 text-xs space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-zinc-900 dark:text-zinc-100">
                    {receiveDialogItem.item_name}
                  </span>
                  <Badge variant="outline" className="font-semibold text-blue-700 border-blue-200 dark:text-blue-300">
                    Dipesan: {receiveDialogItem.qty} {receiveDialogItem.unit}
                  </Badge>
                </div>
                <div className="text-zinc-600 dark:text-zinc-400 text-[11px] flex flex-wrap items-center justify-between gap-2">
                  <span>Supplier: {receiveDialogItem.supplier_name || "-"}</span>
                  {receiveDialogItem.invoice_status === "INVOICED" &&
                    receiveDialogItem.invoiced_qty !== null &&
                    receiveDialogItem.invoiced_qty !== undefined && (
                      <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-300">
                        Qty Invoice: {receiveDialogItem.invoiced_qty} {receiveDialogItem.unit}
                      </span>
                    )}
                </div>
              </div>

              {receiveDialogItem.invoice_status === "INVOICED" &&
                receiveDialogItem.invoiced_qty !== null &&
                receiveDialogItem.invoiced_qty !== undefined &&
                receiveQty > 0 &&
                Math.abs(receiveQty - receiveDialogItem.invoiced_qty) > 0.001 && (
                  <div
                    role="alert"
                    className="p-2.5 rounded-xl border border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-950/40 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2"
                  >
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>
                      Selisih 3-Way Check: Invoice mencatat{" "}
                      <strong>
                        {receiveDialogItem.invoiced_qty} {receiveDialogItem.unit}
                      </strong>
                      , fisik diterima{" "}
                      <strong>
                        {receiveQty} {receiveDialogItem.unit}
                      </strong>
                      . Pastikan catatan kondisi fisik diisi.
                    </span>
                  </div>
                )}

              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                    Jumlah Diterima ({receiveDialogItem.unit})
                  </label>
                  {receiveQty > 0 && (
                    <div>
                      {receiveQty === receiveDialogItem.qty && (
                        <Badge className="bg-emerald-700 text-white text-[10px]">
                          Sesuai ({receiveQty} {receiveDialogItem.unit})
                        </Badge>
                      )}
                      {receiveQty < receiveDialogItem.qty && (
                        <Badge className="bg-amber-700 text-white text-[10px]">
                          Kurang (-{Number((receiveDialogItem.qty - receiveQty).toFixed(2))} {receiveDialogItem.unit})
                        </Badge>
                      )}
                      {receiveQty > receiveDialogItem.qty && (
                        <Badge className="bg-blue-700 text-white text-[10px]">
                          Lebih (+{Number((receiveQty - receiveDialogItem.qty).toFixed(2))} {receiveDialogItem.unit})
                        </Badge>
                      )}
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <Input
                    type="number"
                    step="0.01"
                    min="0"
                    value={receiveQty || ""}
                    onChange={(e) => setReceiveQty(Number(e.target.value))}
                    placeholder="Masukkan jumlah fisik tiba"
                    className="text-xs h-10 font-bold tabular-nums"
                    autoFocus
                  />
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setReceiveQty(receiveDialogItem.qty)}
                    className="h-10 text-xs px-3 font-semibold text-emerald-700 border-emerald-300 hover:bg-emerald-50 dark:text-emerald-300 dark:hover:bg-emerald-950 shrink-0"
                  >
                    Pas ({receiveDialogItem.qty})
                  </Button>
                </div>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-300 flex items-center gap-1.5">
                  <Calendar className="w-3.5 h-3.5 text-purple-700 dark:text-purple-400" />
                  Tanggal Kedaluwarsa (Exp Date)
                </label>
                <DatePicker
                  value={receiveExpDate}
                  onChange={(d) => setReceiveExpDate(toIsoDate(d))}
                  placeholder="Pilih tanggal kedaluwarsa..."
                  className="w-full text-xs h-10"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                  Nama Petugas Gudang
                </label>
                <Input
                  value={receiveInspector}
                  onChange={(e) => setReceiveInspector(e.target.value)}
                  placeholder="Misal: Budi / Staf Gudang"
                  className="text-xs h-10 sm:h-9"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">
                  Catatan Kondisi Fisik
                </label>
                <Input
                  value={receiveNotes}
                  onChange={(e) => setReceiveNotes(e.target.value)}
                  placeholder="Misal: Kemasan rapi, segel utuh..."
                  className="text-xs h-10 sm:h-9"
                />
              </div>
            </div>
          )}

          <DialogFooter className="px-5 py-3 border-t border-zinc-100 dark:border-zinc-800 shrink-0 flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={requestCloseReceive}
              className="min-h-[44px] sm:min-h-[36px] px-3 text-xs rounded-xl"
            >
              Batal
            </Button>
            <Button
              type="button"
              onClick={handleSubmitReceive}
              disabled={receiveItemMutation.isPending}
              className="min-h-[44px] sm:min-h-[36px] px-4 text-xs bg-blue-700 hover:bg-blue-800 text-white font-semibold rounded-xl"
            >
              {receiveItemMutation.isPending ? "Menyimpan..." : "Simpan Pemeriksaan"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <DirtyCloseConfirmDialog
        open={receiveConfirmOpen}
        onOpenChange={setReceiveConfirmOpen}
        onConfirmDiscard={confirmReceiveDiscard}
        onCancel={cancelReceiveDiscard}
      />

      <RequestDetailModal
        requestId={detailRequestId}
        isOpen={Boolean(detailRequestId)}
        onClose={() => setDetailRequestId(null)}
        mode="gudang"
      />
    </div>
  );
};
