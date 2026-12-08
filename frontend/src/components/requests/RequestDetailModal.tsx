import React, { useCallback, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { getPurchaseRequestDetail } from "@/lib/api";
import { PurchaseRequest } from "@/types";
import { RequestStatusBadge } from "@/components/requests/RequestCard";
import { TransferProofPreviewDialog } from "@/components/talangan/ReimburseSettleModal";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatDateId, formatRupiah } from "@/lib/formatters";
import { TelegramIcon } from "@/components/ui/TelegramIcon";
import {
  AlertCircle,
  AlertTriangle,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileCheck,
  FileImage,
  PackageCheck,
  RefreshCw,
  ShoppingBasket,
  Store,
  Truck,
  User,
  X,
  XCircle,
} from "lucide-react";

export function parseRequestIdFromSearch(search: string): number | null {
  const params = new URLSearchParams(search);
  const raw = params.get("request_id") || params.get("requestid");
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

export function useRequestIdQueryParam() {
  const location = useLocation();
  const navigate = useNavigate();

  const requestIdFromUrl = useMemo(
    () => parseRequestIdFromSearch(location.search),
    [location.search]
  );

  const clearRequestIdParam = useCallback(() => {
    const params = new URLSearchParams(location.search);
    if (!params.has("request_id") && !params.has("requestid")) return;
    params.delete("request_id");
    params.delete("requestid");
    const nextSearch = params.toString();
    navigate(`${location.pathname}${nextSearch ? `?${nextSearch}` : ""}`, {
      replace: true,
    });
  }, [location.pathname, location.search, navigate]);

  return {
    requestIdFromUrl,
    clearRequestIdParam,
  };
}

export interface RequestDetailModalProps {
  requestId: number | null;
  isOpen: boolean;
  onClose: () => void;
  mode?: "staff" | "approval" | "purchasing" | "gudang";
  canOpenWarehouse?: boolean;
  onApprove?: (req: PurchaseRequest) => void;
  onReject?: (req: PurchaseRequest) => void;
  onMarkOrdered?: (itemIds: number[]) => void;
  onOpenCheckBarang?: (requestId: number) => void;
  onFulfill?: (req: PurchaseRequest) => void;
  isMutating?: boolean;
}

export const RequestDetailModal: React.FC<RequestDetailModalProps> = ({
  requestId,
  isOpen,
  onClose,
  mode = "staff",
  canOpenWarehouse = false,
  onApprove,
  onReject,
  onMarkOrdered,
  onOpenCheckBarang,
  onFulfill,
  isMutating = false,
}) => {
  const [previewInvoice, setPreviewInvoice] = useState<{
    url: string;
    name?: string | null;
    title?: string;
  } | null>(null);

  const {
    data: request,
    isLoading,
    isError,
    refetch,
    isFetching,
  } = useQuery({
    queryKey: ["purchase-request-detail", requestId],
    queryFn: () => getPurchaseRequestDetail(requestId!),
    enabled: isOpen && Boolean(requestId && requestId > 0),
    staleTime: 10_000,
  });

  const stats = useMemo(() => {
    const items = request?.items || [];
    const active = items.filter((i) => i.order_status !== "CANCELLED");
    const cancelled = items.filter((i) => i.order_status === "CANCELLED");
    const pendingAssign = active.filter(
      (i) => i.order_status === "PENDING" && !i.supplier_id
    );
    const readyToOrder = active.filter(
      (i) => i.order_status === "PENDING" && Boolean(i.supplier_id)
    );
    const ordered = active.filter((i) => i.order_status === "ORDERED");
    const received = active.filter((i) => i.receiving_status !== "PENDING");
    const invoiced = active.filter(
      (i) => i.invoice_status === "INVOICED" && Boolean(i.expense_id)
    );
    const estimatedTotal = active.reduce(
      (sum, it) =>
        sum + (it.estimated_price && it.estimated_price > 0 ? it.estimated_price * it.qty : 0),
      0
    );

    return {
      total: items.length,
      activeCount: active.length,
      cancelledCount: cancelled.length,
      pendingAssignCount: pendingAssign.length,
      readyToOrderIds: readyToOrder.map((i) => i.id),
      orderedCount: ordered.length,
      receivedCount: received.length,
      invoicedCount: invoiced.length,
      allActiveReceived: active.length > 0 && received.length === active.length,
      allActiveInvoiced: active.length > 0 && invoiced.length === active.length,
      estimatedTotal,
    };
  }, [request]);

  const showWarehouseButton =
    Boolean(onOpenCheckBarang) &&
    canOpenWarehouse &&
    Boolean(request) &&
    ["APPROVED", "PARTIAL_ORDERED", "ORDERED", "RECEIVED"].includes(
      request!.status
    );

  return (
    <>
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="w-[calc(100vw-1rem)] sm:max-w-3xl max-h-[92dvh] flex flex-col p-0 overflow-hidden bg-background border-border rounded-2xl shadow-xl">
        <DialogHeader className="px-4 sm:px-6 py-4 border-b border-border/80 bg-background shrink-0 text-left">
          <div className="pr-8 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <DialogTitle className="text-base font-bold text-foreground">
                {request
                  ? `${request.request_number} - ${request.title}`
                  : requestId
                  ? `Detail Request #${requestId}`
                  : "Detail Request Belanja"}
              </DialogTitle>
              {request && <RequestStatusBadge status={request.status} />}
              {request?.urgency === "URGENT" && (
                <Badge className="bg-rose-700 text-white text-[10px]">
                  URGENT
                </Badge>
              )}
            </div>
            {request && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => refetch()}
                disabled={isFetching}
                className="h-8 px-2.5 text-xs text-zinc-600 dark:text-zinc-300"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 mr-1 ${isFetching ? "animate-spin" : ""}`}
                />
                Refresh
              </Button>
            )}
          </div>
        </DialogHeader>

        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 space-y-4">
          {isLoading ? (
            <div className="py-12 text-center text-xs text-muted-foreground">
              Memuat detail request belanja...
            </div>
          ) : isError || !request ? (
            <div
              role="alert"
              className="p-4 rounded-xl border border-rose-200 bg-rose-50 dark:border-rose-900 dark:bg-rose-950/30 text-xs text-rose-800 dark:text-rose-300 flex items-center justify-between gap-3"
            >
              <div className="flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>Request belanja tidak ditemukan atau gagal dimuat.</span>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => refetch()}
                className="h-8 text-xs shrink-0"
              >
                Coba Lagi
              </Button>
            </div>
          ) : (
            <>
              {/* Metadata Header */}
              <div className="p-3.5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-900/50 space-y-2 text-xs">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-zinc-700 dark:text-zinc-300">
                  <span className="inline-flex items-center gap-1.5 font-medium">
                    <User className="w-3.5 h-3.5 text-zinc-500" aria-hidden="true" />
                    Pemohon: <strong className="text-foreground">{request.requester_name}</strong>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <Calendar className="w-3.5 h-3.5 text-zinc-500" aria-hidden="true" />
                    Tanggal: {formatDateId(request.request_date)}
                  </span>
                  {request.reviewer_name && (
                    <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400">
                      <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                      Reviewer: {request.reviewer_name}
                    </span>
                  )}
                  {stats.estimatedTotal > 0 && (
                    <span className="font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
                      Est. Total: {formatRupiah(stats.estimatedTotal)}
                    </span>
                  )}
                  {request.telegram_msg_link && (
                    <a
                      href={request.telegram_msg_link}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 font-semibold text-sky-700 dark:text-sky-400 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 rounded px-1"
                      title={
                        request.topic_tg_message_id
                          ? "Buka pesan Request Belanja di Telegram"
                          : "Buka Topic Request Belanja di Telegram"
                      }
                    >
                      <TelegramIcon className="w-3.5 h-3.5 text-[#229ED9] shrink-0" />
                      <span>Buka Chat Telegram</span>
                      <ExternalLink className="w-3 h-3 opacity-75 shrink-0" />
                    </a>
                  )}
                </div>

                {request.notes && request.notes !== "-" && (
                  <div className="text-zinc-700 dark:text-zinc-300 pt-1 border-t border-zinc-200/70 dark:border-zinc-800">
                    <span className="font-semibold">Catatan:</span> {request.notes}
                  </div>
                )}

                {request.reject_reason && (
                  <div className="text-rose-800 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-900 px-2.5 py-1.5 rounded-lg font-medium">
                    Alasan Penolakan: {request.reject_reason}
                  </div>
                )}
              </div>

              {/* Status Counters Strip */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                <div className="p-2.5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950">
                  <div className="text-[11px] text-zinc-500 dark:text-zinc-400">Total Aktif</div>
                  <div className="text-base font-bold text-foreground tabular-nums mt-0.5">
                    {stats.activeCount} item
                  </div>
                </div>
                <div className="p-2.5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950">
                  <div className="text-[11px] text-zinc-500 dark:text-zinc-400">Sudah Dipesan</div>
                  <div className="text-base font-bold text-blue-700 dark:text-blue-400 tabular-nums mt-0.5">
                    {stats.orderedCount} / {stats.activeCount}
                  </div>
                </div>
                <div className="p-2.5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950">
                  <div className="text-[11px] text-zinc-500 dark:text-zinc-400">Cek Gudang</div>
                  <div className="text-base font-bold text-emerald-700 dark:text-emerald-400 tabular-nums mt-0.5">
                    {stats.receivedCount} / {stats.activeCount}
                  </div>
                </div>
                <div className="p-2.5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950">
                  <div className="text-[11px] text-zinc-500 dark:text-zinc-400">Batal / Kosong</div>
                  <div className="text-base font-bold text-rose-700 dark:text-rose-400 tabular-nums mt-0.5">
                    {stats.cancelledCount} item
                  </div>
                </div>
              </div>

              {/* Per-Item List */}
              <div className="space-y-2">
                <h4 className="text-xs font-bold uppercase tracking-wider text-zinc-600 dark:text-zinc-400">
                  Rincian Barang &amp; Progres ({request.items?.length || 0})
                </h4>

                <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 divide-y divide-zinc-200 dark:divide-zinc-800">
                  {(request.items || []).map((item, idx) => {
                    const isCancelled = item.order_status === "CANCELLED";
                    return (
                      <div
                        key={item.id}
                        className={`p-3 space-y-1.5 text-xs ${
                          isCancelled ? "bg-zinc-100/70 dark:bg-zinc-900/40 opacity-75" : ""
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <span className="text-zinc-500 font-semibold mr-1.5">
                              {idx + 1}.
                            </span>
                            <span
                              className={`font-bold text-foreground ${
                                isCancelled ? "line-through" : ""
                              }`}
                            >
                              {item.item_name}
                            </span>
                            <Badge
                              variant="outline"
                              className="ml-2 text-[11px] font-semibold border-amber-300 bg-amber-50 text-amber-900 dark:bg-amber-950/40 dark:text-amber-300"
                            >
                              {item.qty} {item.unit}
                            </Badge>
                          </div>

                          <div className="flex flex-wrap items-center justify-end gap-1 shrink-0">
                            {isCancelled ? (
                              <Badge
                                variant="outline"
                                className="text-[10px] border-rose-300 bg-rose-50 text-rose-800 dark:bg-rose-950/40 dark:text-rose-300"
                              >
                                Dibatalkan
                              </Badge>
                            ) : item.order_status === "ORDERED" ? (
                              <Badge className="text-[10px] bg-blue-700 text-white">
                                <Truck className="w-3 h-3 mr-1" /> Dipesan
                              </Badge>
                            ) : (
                              <Badge
                                variant="outline"
                                className="text-[10px] border-zinc-300 text-zinc-700 dark:text-zinc-300"
                              >
                                <Clock className="w-3 h-3 mr-1" /> Menunggu Order
                              </Badge>
                            )}

                            {!isCancelled && item.invoice_status === "INVOICED" && (
                              <Badge className="text-[10px] bg-[var(--signal-cleared-soft)] text-[var(--signal-cleared)] border border-[var(--signal-cleared-border)] gap-1">
                                <FileCheck className="w-3 h-3" />
                                Ada Invoice{item.invoice_number && item.invoice_number !== "-" ? ` #${item.invoice_number}` : ""}
                              </Badge>
                            )}
                            {!isCancelled &&
                              item.order_status === "ORDERED" &&
                              item.invoice_status !== "INVOICED" && (
                                <Badge className="text-[10px] bg-[var(--signal-pending-soft)] text-[var(--signal-pending)] border border-[var(--signal-pending-border)] gap-1">
                                  <Clock className="w-3 h-3" /> Menunggu Invoice
                                </Badge>
                              )}

                            {!isCancelled && item.receiving_status !== "PENDING" && (
                              <Badge
                                className={`text-[10px] ${
                                  item.receiving_status === "SESUAI"
                                    ? "bg-emerald-700 text-white"
                                    : item.receiving_status === "KURANG"
                                    ? "bg-amber-700 text-white"
                                    : item.receiving_status === "LEBIH"
                                    ? "bg-indigo-700 text-white"
                                    : "bg-rose-700 text-white"
                                }`}
                              >
                                {item.receiving_status} ({item.qty_received ?? item.qty}{" "}
                                {item.unit})
                              </Badge>
                            )}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-zinc-600 dark:text-zinc-400">
                          {item.category && <span>Kategori: {item.category}</span>}
                          {item.supplier_name && item.supplier_name !== "-" && (
                            <span className="inline-flex items-center gap-1 font-medium text-foreground">
                              <Store className="w-3 h-3 text-zinc-500" />
                              {item.supplier_name}
                            </span>
                          )}
                          {item.estimated_price && item.estimated_price > 0 && (
                            <span className="font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">
                              Est: {formatRupiah(item.estimated_price * item.qty)}
                            </span>
                          )}
                          {item.expired_date && (
                            <span className="font-semibold text-purple-700 dark:text-purple-300">
                              Exp: {item.expired_date}
                            </span>
                          )}
                          {item.received_by && (
                            <span>Dicek oleh: {item.received_by}</span>
                          )}
                          {item.actual_unit_price && item.actual_unit_price > 0 && (
                            <span className="font-semibold text-foreground tabular-nums">
                              Real: {formatRupiah(item.actual_unit_price)}/{item.unit}
                            </span>
                          )}
                          {item.invoice_proof_url && (
                            <button
                              type="button"
                              onClick={() =>
                                setPreviewInvoice({
                                  url: item.invoice_proof_url!,
                                  name: item.invoice_proof_name,
                                  title: `Invoice - ${item.item_name}`,
                                })
                              }
                              className="inline-flex items-center gap-1 font-semibold text-emerald-700 dark:text-emerald-400 hover:underline"
                            >
                              <FileImage className="w-3 h-3" />
                              <span>Lihat Invoice</span>
                            </button>
                          )}
                        </div>
                        {item.invoice_qty_variance !== null &&
                          item.invoice_qty_variance !== undefined &&
                          Math.abs(item.invoice_qty_variance) > 0.001 && (
                            <div className="text-[11px] text-amber-800 dark:text-amber-300 inline-flex items-center gap-1">
                              <AlertTriangle className="w-3 h-3 shrink-0" />
                              <span>
                                Selisih 3-Way Check: Invoice {item.invoiced_qty} {item.unit} vs Fisik Gudang {item.qty_received} {item.unit}
                              </span>
                            </div>
                          )}

                        {item.notes && item.notes !== "-" && (
                          <div className="text-[11px] text-zinc-600 dark:text-zinc-400">
                            Catatan: {item.notes}
                          </div>
                        )}
                        {item.receiving_notes && item.receiving_notes !== "-" && (
                          <div className="text-[11px] text-emerald-800 dark:text-emerald-300">
                            Hasil Cek Gudang: {item.receiving_notes}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </>
          )}
        </div>

        <DialogFooter className="px-4 sm:px-6 py-3 border-t border-border/80 bg-background shrink-0 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {request &&
              request.status === "PENDING" &&
              mode === "approval" &&
              onReject && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => onReject(request)}
                  disabled={isMutating}
                  className="min-h-[44px] sm:min-h-[36px] text-xs font-semibold border-rose-300 text-rose-700 hover:bg-rose-50"
                >
                  <XCircle className="w-3.5 h-3.5 mr-1" /> Tolak
                </Button>
              )}

            {request &&
              request.status === "PENDING" &&
              mode === "approval" &&
              onApprove && (
                <Button
                  type="button"
                  onClick={() => onApprove(request)}
                  disabled={isMutating}
                  className="min-h-[44px] sm:min-h-[36px] text-xs font-semibold bg-emerald-700 hover:bg-emerald-800 text-white"
                >
                  <Check className="w-3.5 h-3.5 mr-1" /> Setujui Request
                </Button>
              )}

            {request &&
              mode === "purchasing" &&
              onMarkOrdered &&
              stats.readyToOrderIds.length > 0 && (
                <Button
                  type="button"
                  onClick={() => onMarkOrdered(stats.readyToOrderIds)}
                  disabled={isMutating}
                  className="min-h-[44px] sm:min-h-[36px] text-xs font-semibold bg-blue-700 hover:bg-blue-800 text-white"
                >
                  <ShoppingBasket className="w-3.5 h-3.5 mr-1" /> Tandai{" "}
                  {stats.readyToOrderIds.length} Item Dipesan
                </Button>
              )}

            {showWarehouseButton && (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  if (request) onOpenCheckBarang?.(request.id);
                }}
                className="min-h-[44px] sm:min-h-[36px] text-xs font-semibold border-blue-300 text-blue-800 hover:bg-blue-50 dark:text-blue-300"
              >
                <PackageCheck className="w-3.5 h-3.5 mr-1" /> Cek Barang (Gudang)
              </Button>
            )}

            {request &&
              onFulfill &&
              request.status !== "FULFILLED" &&
              request.status !== "CANCELLED" &&
              request.status !== "REJECTED" &&
              stats.allActiveReceived &&
              stats.allActiveInvoiced && (
                <Button
                  type="button"
                  onClick={() => onFulfill(request)}
                  disabled={isMutating}
                  className="min-h-[44px] sm:min-h-[36px] text-xs font-semibold bg-zinc-900 hover:bg-zinc-800 text-white dark:bg-zinc-100 dark:text-zinc-900"
                >
                  <CheckCircle2 className="w-3.5 h-3.5 mr-1" /> Tandai Selesai
                </Button>
              )}

            {request &&
              request.status !== "FULFILLED" &&
              request.status !== "CANCELLED" &&
              request.status !== "REJECTED" &&
              stats.allActiveReceived &&
              !stats.allActiveInvoiced && (
                <span className="text-[11px] font-medium text-amber-800 dark:text-amber-300">
                  Menunggu invoice diunggah ({stats.invoicedCount}/{stats.activeCount} item berinvoice)
                </span>
              )}
          </div>

          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            className="min-h-[44px] sm:min-h-[36px] text-xs font-semibold"
          >
            <X className="w-3.5 h-3.5 mr-1" /> Tutup
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <TransferProofPreviewDialog
      open={Boolean(previewInvoice)}
      onOpenChange={(open) => {
        if (!open) setPreviewInvoice(null);
      }}
      url={previewInvoice?.url}
      fileName={previewInvoice?.name}
      title={previewInvoice?.title || "Pratinjau Dokumen Invoice"}
    />
    </>
  );
};
