import React, { useState, useEffect } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { addIncomingPayment, deleteIncomingPayment, uploadTransferProof } from "@/lib/api";
import { formatRupiah, formatDateId } from "@/lib/formatters";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Upload, Trash2, CheckCircle2, FileImage } from "lucide-react";
import { TransferProofPreviewDialog } from "@/components/talangan/ReimburseSettleModal";
import {
  DirtyCloseConfirmDialog,
  useDirtyCloseConfirm,
} from "@/components/common/DirtyCloseGuard";
import { toast } from "sonner";
import type { BankAccount, IncomingTransaction } from "@/types";

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

interface IncomingPaymentModalProps {
  transaction: IncomingTransaction | null;
  accounts: BankAccount[];
  isAdmin: boolean;
  onClose: () => void;
  onUpdated: (tx: IncomingTransaction) => void;
}

export const IncomingPaymentModal: React.FC<IncomingPaymentModalProps> = ({
  transaction,
  accounts,
  isAdmin,
  onClose,
  onUpdated,
}) => {
  const queryClient = useQueryClient();
  const [pType, setPType] = useState<"dp" | "installment" | "settlement" | "refund">("settlement");
  const [pAmount, setPAmount] = useState("");
  const [pDate, setPDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [pMethod, setPMethod] = useState("Transfer");
  const [pBankId, setPBankId] = useState("");
  const [pRef, setPRef] = useState("");
  const [pBy, setPBy] = useState("");
  const [pProofUrl, setPProofUrl] = useState("");
  const [pProofName, setPProofName] = useState("");
  const [uploading, setUploading] = useState(false);
  const [previewProof, setPreviewProof] = useState<{ url: string; name?: string | null } | null>(null);
  const [initSnap, setInitSnap] = useState<string | null>(null);

  const curSnap = JSON.stringify({ pType, pAmount, pDate, pMethod, pBankId, pRef, pBy, pProofUrl });

  useEffect(() => {
    if (!transaction) {
      setInitSnap(null);
      return;
    }
    const t = window.setTimeout(() => setInitSnap((p) => p ?? curSnap), 40);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [transaction]);

  const closeGuard = useDirtyCloseConfirm(
    Boolean(transaction && initSnap !== null && curSnap !== initSnap),
    onClose
  );

  useEffect(() => {
    if (transaction) {
      const rem = Math.max(0, Number(transaction.remaining_amount ?? (transaction.net_received - (transaction.paid_amount ?? 0))));
      setPType(rem > 0 ? "settlement" : "refund");
      setPAmount(rem > 0 ? String(rem) : "");
      setPDate(new Date().toISOString().slice(0, 10));
      setPMethod(transaction.payment_method || "Transfer");
      setPBankId(transaction.bank_account_id ? String(transaction.bank_account_id) : accounts[0]?.id ? String(accounts[0].id) : "");
      setPRef("");
      setPBy("");
      setPProofUrl("");
      setPProofName("");
    }
  }, [transaction, accounts]);

  const invalidateAll = () => {
    queryClient.invalidateQueries({ queryKey: ["incoming-transactions"] });
    queryClient.invalidateQueries({ queryKey: ["incoming-receivables-aging"] });
    queryClient.invalidateQueries({ queryKey: ["bank-accounts"] });
    queryClient.invalidateQueries({ queryKey: ["daily-cashflow"] });
    queryClient.invalidateQueries({ queryKey: ["accounting-report"] });
  };

  const payMutation = useMutation({
    mutationFn: () => {
      if (!transaction) throw new Error("Transaksi tidak dipilih.");
      const amt = parseFloat(pAmount);
      if (!amt || amt <= 0) throw new Error("Nominal pembayaran/refund harus > 0.");
      return addIncomingPayment(transaction.id, {
        payment_type: pType,
        amount: amt,
        payment_date: pDate,
        pay_method: pMethod,
        bank_account_id: pBankId ? Number(pBankId) : null,
        reference_no: pRef.trim() || null,
        received_by: pBy.trim() || null,
        proof_url: pProofUrl || null,
        proof_name: pProofName || null,
      });
    },
    onSuccess: (updated) => {
      toast.success(pType === "refund" ? "Refund penjualan berhasil dicatat." : "Pembayaran piutang berhasil dicatat.");
      invalidateAll();
      onUpdated(updated);
    },
    onError: (err: any) => toast.error(err?.response?.data?.detail || err?.message || "Gagal menyimpan termin."),
  });

  if (!transaction) return null;

  const remaining = Math.max(
    0,
    Number(transaction.remaining_amount ?? (transaction.status === "paid" ? 0 : transaction.net_received - (transaction.paid_amount ?? 0)))
  );

  return (
    <>
      <Dialog
        open={Boolean(transaction)}
        onOpenChange={(o) => {
          if (!o) closeGuard.requestClose();
        }}
      >
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Pelunasan Piutang / Termin &amp; Refund</DialogTitle>
            <DialogDescription>
              {transaction.receipt_no || `#${transaction.id}`} — {transaction.customer_name || "Pelanggan Umum"}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3 text-xs">
            <div className="grid grid-cols-3 gap-2 rounded-lg border p-3 bg-slate-50 dark:bg-slate-900 tabular-nums">
              <div>
                <div className="text-[10px] text-muted-foreground">Tagihan Bersih</div>
                <div className="font-bold">{formatRupiah(transaction.net_received)}</div>
              </div>
              <div>
                <div className="text-[10px] text-muted-foreground">Sudah Diterima</div>
                <div className="font-bold text-emerald-700 dark:text-emerald-400">
                  {formatRupiah(transaction.paid_amount ?? (transaction.status === "paid" ? transaction.net_received : 0))}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-muted-foreground">Sisa Piutang</div>
                <div className="font-bold text-rose-700 dark:text-rose-400">{formatRupiah(remaining)}</div>
              </div>
            </div>

            {transaction.payments && transaction.payments.length > 0 && (
              <div className="space-y-1.5">
                <div className="font-semibold text-[11px]">Riwayat Pembayaran &amp; Refund</div>
                {transaction.payments.map((p) => (
                  <div key={p.id} className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border text-[11px]">
                    <div>
                      <Badge variant="outline" className="text-[10px] mr-1.5">{p.payment_type}</Badge>
                      {formatDateId(p.payment_date)} • {p.bank_account_name || p.pay_method}
                    </div>
                    <div className="flex items-center gap-2 tabular-nums">
                      <span className={p.payment_type === "refund" ? "font-bold text-rose-600" : "font-bold text-emerald-700"}>
                        {p.payment_type === "refund" ? "-" : "+"}
                        {formatRupiah(p.amount)}
                      </span>
                      {p.proof_url && (
                        <button type="button" onClick={() => setPreviewProof({ url: p.proof_url!, name: p.proof_name })} className="text-blue-600 underline">
                          <FileImage className="w-3.5 h-3.5 inline" />
                        </button>
                      )}
                      {isAdmin && (
                        <button
                          type="button"
                          onClick={() => {
                            if (window.confirm("Hapus riwayat pembayaran ini?")) {
                              deleteIncomingPayment(transaction.id, p.id).then((updated) => {
                                toast.success("Pembayaran dihapus.");
                                invalidateAll();
                                onUpdated(updated);
                              });
                            }
                          }}
                          className="text-rose-600"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="grid grid-cols-2 gap-3 pt-2 border-t">
              <div>
                <Label>Jenis Mutasi</Label>
                <select value={pType} onChange={(e) => setPType(e.target.value as any)} className="w-full mt-1 h-9 rounded-lg border border-input bg-background px-2 text-xs">
                  {remaining > 0 && <option value="dp">Uang Muka / DP</option>}
                  {remaining > 0 && <option value="installment">Cicilan / Termin</option>}
                  {remaining > 0 && <option value="settlement">Pelunasan Sisa</option>}
                  <option value="refund">Refund ke Pelanggan (-Kas)</option>
                </select>
              </div>
              <div>
                <Label>Nominal (Rp)</Label>
                <Input type="number" value={pAmount} onChange={(e) => setPAmount(e.target.value)} className="mt-1 h-9 text-xs" />
              </div>
              <div>
                <Label>Tanggal</Label>
                <Input type="date" value={pDate} onChange={(e) => setPDate(e.target.value)} className="mt-1 h-9 text-xs" />
              </div>
              <div>
                <Label>Rekening Bank/Kas</Label>
                <select value={pBankId} onChange={(e) => setPBankId(e.target.value)} className="w-full mt-1 h-9 rounded-lg border border-input bg-background px-2 text-xs">
                  {accounts.map((a) => <option key={a.id} value={String(a.id)}>{a.name}</option>)}
                </select>
              </div>
              <div>
                <Label>No. Referensi</Label>
                <Input value={pRef} onChange={(e) => setPRef(e.target.value)} placeholder="Opsional" className="mt-1 h-9 text-xs" />
              </div>
              <div>
                <Label>Diterima / Diproses Oleh</Label>
                <Input value={pBy} onChange={(e) => setPBy(e.target.value)} placeholder="Kasir / Admin" className="mt-1 h-9 text-xs" />
              </div>
            </div>

            <div>
              <Label>Bukti Transfer (Maks 10 MB)</Label>
              <div className="mt-1 flex items-center gap-2">
                <label className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-dashed cursor-pointer text-xs">
                  <Upload className="w-3.5 h-3.5" />
                  <span>{uploading ? "Mengunggah..." : pProofName || "Pilih Bukti (Maks 10 MB)"}</span>
                  <input
                    type="file"
                    accept="image/*,application/pdf"
                    className="hidden"
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      if (!f) return;
                      if (f.size > MAX_UPLOAD_BYTES) {
                        toast.error("Ukuran bukti transfer maksimal 10 MB.");
                        return;
                      }
                      setUploading(true);
                      try {
                        const info = await uploadTransferProof(f);
                        setPProofUrl(info.url);
                        setPProofName(info.filename);
                      } finally {
                        setUploading(false);
                      }
                    }}
                  />
                </label>
                {pProofUrl && <CheckCircle2 className="w-4 h-4 text-emerald-600" />}
              </div>
            </div>
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={closeGuard.requestClose} className="min-h-[44px] sm:min-h-[36px]">Tutup</Button>
            <Button type="button" disabled={payMutation.isPending || uploading} onClick={() => payMutation.mutate()} className="min-h-[44px] sm:min-h-[36px]">
              {payMutation.isPending ? "Menyimpan..." : pType === "refund" ? "Catat Refund" : "Simpan Pembayaran"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <TransferProofPreviewDialog
        open={Boolean(previewProof)}
        onOpenChange={(o) => !o && setPreviewProof(null)}
        url={previewProof?.url}
        fileName={previewProof?.name}
        title="Bukti Pembayaran / Refund"
      />

      <DirtyCloseConfirmDialog
        open={closeGuard.confirmOpen}
        onOpenChange={closeGuard.setConfirmOpen}
        onConfirmDiscard={closeGuard.confirmDiscard}
        onCancel={closeGuard.cancelDiscard}
      />
    </>
  );
};
