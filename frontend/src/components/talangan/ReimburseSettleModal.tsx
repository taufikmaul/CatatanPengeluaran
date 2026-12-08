import React, { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import confetti from "canvas-confetti";
import { BankAccount, Expense } from "@/types";
import {
  settleReimbursements,
  updateReimbursementDetails,
  uploadTransferProof,
} from "@/lib/api";
import {
  formatDateTimeId,
  formatRupiah,
  toLocalDateTimeInputValue,
} from "@/lib/formatters";
import {
  DirtyCloseConfirmDialog,
  useDirtyCloseConfirm,
} from "@/components/common/DirtyCloseGuard";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  AlertCircle,
  ArrowRight,
  Building2,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileImage,
  FileText,
  History,
  Link2,
  Loader2,
  Receipt,
  Trash2,
  UploadCloud,
  UserCheck,
  Wallet,
} from "lucide-react";

const TRANSFER_METHODS = ["Transfer", "Tunai / Kasir", "QRIS", "E-Wallet"] as const;

export interface ReimburseSettleModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: "settle" | "edit";
  items: Expense[];
  bankAccounts: BankAccount[];
  initialBankAccountId?: string;
  defaultActorName?: string;
  titleOverride?: string;
  subtitleOverride?: string;
  onCompleted?: (result: {
    action: "mark_reimbursed" | "update_details";
    updatedIds: number[];
    payloadSnapshot: {
      reimbursed_at: string;
      bank_account_id: number | null;
      bank_account_name: string | null;
      reimbursed_by: string;
      pay_method: string;
      reference_no: string | null;
      to_account: string | null;
      proof_url: string | null;
      proof_name: string | null;
      notes: string | null;
      admin_fee: number;
    };
  }) => void;
}

export interface TransferProofPreviewDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  url: string | null | undefined;
  fileName?: string | null;
  title?: string;
}

export function isPdfProof(url?: string | null, fileName?: string | null): boolean {
  const combined = `${url || ""} ${fileName || ""}`.toLowerCase();
  return combined.includes(".pdf");
}

export const TransferProofPreviewDialog: React.FC<TransferProofPreviewDialogProps> = ({
  open,
  onOpenChange,
  url,
  fileName,
  title = "Pratinjau Bukti Transfer",
}) => {
  const safeUrl = (url || "").trim();
  const isPdf = isPdfProof(safeUrl, fileName);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl bg-[var(--ledger-surface)] border-[color:var(--ledger-hairline)]">
        <DialogHeader>
          <DialogTitle className="text-base font-bold text-[var(--ledger-ink)] flex items-center gap-2">
            <FileImage className="w-4 h-4 text-[var(--signal-cleared)]" />
            <span>{title}</span>
          </DialogTitle>
          <DialogDescription className="text-xs text-[var(--ledger-muted)]">
            {fileName || safeUrl || "Dokumen bukti transfer tersimpan"}
          </DialogDescription>
        </DialogHeader>

        <div className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-recessed)] overflow-hidden min-h-[260px] flex items-center justify-center p-2">
          {!safeUrl ? (
            <div className="text-xs text-[var(--ledger-muted)] py-12">
              Tidak ada bukti transfer terlampir.
            </div>
          ) : isPdf ? (
            <iframe
              src={safeUrl}
              title={fileName || "Bukti Transfer PDF"}
              className="w-full h-[60vh] rounded-lg bg-white"
            />
          ) : (
            <img
              src={safeUrl}
              alt={fileName || "Bukti Transfer"}
              className="max-h-[65vh] w-auto object-contain rounded-lg"
            />
          )}
        </div>

        <DialogFooter className="gap-2 sm:justify-between">
          <div className="text-[11px] text-[var(--ledger-muted)] truncate max-w-full sm:max-w-xs">
            {fileName || "File bukti"}
          </div>
          <div className="flex items-center gap-2">
            {safeUrl && (
              <a
                href={safeUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 min-h-[40px] sm:min-h-[36px] px-3 rounded-lg border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-xs font-semibold text-[var(--ledger-ink)] hover:bg-[var(--ledger-recessed)]"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>Buka Tab Baru</span>
              </a>
            )}
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              className="min-h-[40px] sm:min-h-[36px] text-xs"
            >
              Tutup
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export const ReimburseSettleModal: React.FC<ReimburseSettleModalProps> = ({
  open,
  onOpenChange,
  mode,
  items,
  bankAccounts,
  initialBankAccountId,
  defaultActorName,
  titleOverride,
  subtitleOverride,
  onCompleted,
}) => {
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const firstItem = items[0];
  const totalNominal = useMemo(
    () => items.reduce((sum, it) => sum + Number(it.total_price || 0), 0),
    [items]
  );
  // Biaya admin pada pelunasan batch melekat pada item index ke-0, jadi total harus dijumlahkan across all items.
  const existingBatchAdminFee = useMemo(
    () => items.reduce((sum, it) => sum + Number(it.reimbursed_admin_fee || 0), 0),
    [items]
  );

  const uniqueRecipients = useMemo(() => {
    const names = new Set<string>();
    items.forEach((it) => {
      names.add((it.user_name || "Web / Kasir").trim());
    });
    return Array.from(names);
  }, [items]);

  const [reimbursedAt, setReimbursedAt] = useState<string>("");
  const [bankAccountId, setBankAccountId] = useState<string>("");
  const [reimbursedBy, setReimbursedBy] = useState<string>("");
  const [payMethod, setPayMethod] = useState<string>("Transfer");
  const [referenceNo, setReferenceNo] = useState<string>("");
  const [toAccount, setToAccount] = useState<string>("");
  const [adminFee, setAdminFee] = useState<string>("0");
  const [proofUrl, setProofUrl] = useState<string>("");
  const [proofName, setProofName] = useState<string>("");
  const [showUrlInput, setShowUrlInput] = useState<boolean>(false);
  const [notes, setNotes] = useState<string>("");
  const [isUploadingProof, setIsUploadingProof] = useState<boolean>(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [initialSnapshot, setInitialSnapshot] = useState<string | null>(null);

  const currentSnapshot = useMemo(
    () =>
      JSON.stringify({
        reimbursedAt,
        bankAccountId,
        reimbursedBy,
        payMethod,
        referenceNo,
        toAccount,
        adminFee,
        proofUrl,
        proofName,
        notes,
      }),
    [
      reimbursedAt,
      bankAccountId,
      reimbursedBy,
      payMethod,
      referenceNo,
      toAccount,
      adminFee,
      proofUrl,
      proofName,
      notes,
    ]
  );

  useEffect(() => {
    if (!open) {
      setInitialSnapshot(null);
      return;
    }
    const timer = window.setTimeout(() => {
      setInitialSnapshot((prev) => prev ?? currentSnapshot);
    }, 40);
    return () => window.clearTimeout(timer);
    // Capture resting baseline once right after open initialization settles
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, mode, firstItem, existingBatchAdminFee]);

  const isDirty = Boolean(
    open && initialSnapshot !== null && currentSnapshot !== initialSnapshot
  );

  const {
    confirmOpen,
    setConfirmOpen,
    requestClose,
    confirmDiscard,
    cancelDiscard,
  } = useDirtyCloseConfirm(isDirty, () => onOpenChange(false));

  useEffect(() => {
    if (!open) return;
    setFormError(null);
    const defaultAcc =
      bankAccounts.find((a) => a.is_default && a.is_active) ||
      bankAccounts.find((a) => a.is_active) ||
      bankAccounts[0];

    if (mode === "edit" && firstItem) {
      setReimbursedAt(toLocalDateTimeInputValue(firstItem.reimbursed_at));
      const existingAcc =
        firstItem.reimbursed_bank_account_id ??
        firstItem.bank_account_id ??
        (initialBankAccountId ? Number(initialBankAccountId) : null) ??
        defaultAcc?.id ??
        null;
      setBankAccountId(existingAcc ? String(existingAcc) : "");
      setReimbursedBy(firstItem.reimbursed_by || defaultActorName || "Owner");
      setPayMethod(firstItem.reimbursed_method || "Transfer");
      setReferenceNo(firstItem.reimbursed_ref || "");
      setToAccount(firstItem.reimbursed_to_account || "");
      setAdminFee(String(existingBatchAdminFee));
      setProofUrl(firstItem.reimbursed_proof_url || "");
      setProofName(firstItem.reimbursed_proof_name || "");
      setShowUrlInput(
        Boolean(
          firstItem.reimbursed_proof_url &&
            !firstItem.reimbursed_proof_url.startsWith("/api/v1/transfer-proofs/")
        )
      );
      setNotes(firstItem.reimbursed_notes || "");
    } else {
      setReimbursedAt(toLocalDateTimeInputValue(new Date()));
      const initialAcc =
        initialBankAccountId ||
        (firstItem?.bank_account_id ? String(firstItem.bank_account_id) : "") ||
        (defaultAcc ? String(defaultAcc.id) : "");
      setBankAccountId(initialAcc);
      setReimbursedBy(defaultActorName || "Owner");
      setPayMethod("Transfer");
      setReferenceNo("");
      setToAccount(
        uniqueRecipients.length === 1 && uniqueRecipients[0] !== "Web / Kasir"
          ? `Rekening ${uniqueRecipients[0]}`
          : ""
      );
      setAdminFee("0");
      setProofUrl("");
      setProofName("");
      setShowUrlInput(false);
      setNotes("");
    }
  }, [
    open,
    mode,
    firstItem,
    existingBatchAdminFee,
    bankAccounts,
    initialBankAccountId,
    defaultActorName,
    uniqueRecipients,
  ]);

  const selectedAccount = useMemo(() => {
    if (!bankAccountId) return null;
    return bankAccounts.find((a) => String(a.id) === bankAccountId) || null;
  }, [bankAccounts, bankAccountId]);

  const parsedFee = Math.max(0, Number(adminFee || 0) || 0);
  const totalOutflow = totalNominal + parsedFee;
  const projectedBalance = selectedAccount
    ? Number(selectedAccount.estimated_balance || 0) -
      (mode === "settle" ? totalOutflow : parsedFee - existingBatchAdminFee)
    : null;

  const mutation = useMutation({
    mutationFn: async () => {
      const payload = {
        expense_ids: items.map((it) => it.id),
        bank_account_id: bankAccountId ? Number(bankAccountId) : null,
        reimbursed_at: reimbursedAt,
        reimbursed_by: reimbursedBy.trim(),
        pay_method: payMethod.trim() || "Transfer",
        reference_no: referenceNo.trim(),
        to_account: toAccount.trim(),
        proof_url: proofUrl.trim(),
        proof_name: proofName.trim(),
        notes: notes.trim(),
        admin_fee: parsedFee,
      };
      if (mode === "edit") {
        return updateReimbursementDetails(payload);
      }
      return settleReimbursements({
        ...payload,
        action: "mark_reimbursed",
      });
    },
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ["expenses-talangan"] });
      queryClient.invalidateQueries({ queryKey: ["expenses-talangan-grouped"] });
      queryClient.invalidateQueries({ queryKey: ["talangan-summary"] });
      queryClient.invalidateQueries({ queryKey: ["reimbursements-summary"] });
      queryClient.invalidateQueries({ queryKey: ["expenses"] });
      queryClient.invalidateQueries({ queryKey: ["expenses-grouped"] });
      queryClient.invalidateQueries({ queryKey: ["expenses-unpaid-grouped"] });
      queryClient.invalidateQueries({ queryKey: ["bank-accounts"] });
      queryClient.invalidateQueries({ queryKey: ["daily-cashflow"] });
      queryClient.invalidateQueries({ queryKey: ["accounting-report"] });
      queryClient.invalidateQueries({ queryKey: ["report"] });
      queryClient.invalidateQueries({ queryKey: ["expense-logs"] });
      queryClient.invalidateQueries({ queryKey: ["auth-status"] });

      if (mode === "edit") {
        toast.success(
          `Detail transfer penggantian untuk ${res.updated_count} transaksi talangan diperbarui.`
        );
      } else {
        toast.success(
          `Berhasil mencatat penggantian ${res.updated_count} talangan dan sinkron ke cashflow.`
        );
        confetti({
          particleCount: 45,
          spread: 55,
          origin: { y: 0.75 },
        });
      }

      onCompleted?.({
        action: mode === "edit" ? "update_details" : "mark_reimbursed",
        updatedIds: res.updated_ids || items.map((i) => i.id),
        payloadSnapshot: {
          reimbursed_at: reimbursedAt,
          bank_account_id: bankAccountId ? Number(bankAccountId) : null,
          bank_account_name: selectedAccount?.name || null,
          reimbursed_by: reimbursedBy.trim(),
          pay_method: payMethod.trim() || "Transfer",
          reference_no: referenceNo.trim() || null,
          to_account: toAccount.trim() || null,
          proof_url: proofUrl.trim() || null,
          proof_name: proofName.trim() || null,
          notes: notes.trim() || null,
          admin_fee: parsedFee,
        },
      });
      onOpenChange(false);
    },
    onError: (err: any) => {
      const msg =
        err?.response?.data?.detail || "Gagal menyimpan operasi penggantian talangan.";
      setFormError(msg);
      toast.error(msg);
    },
  });

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      toast.error("Ukuran bukti transfer maksimal 10 MB.");
      return;
    }
    try {
      setIsUploadingProof(true);
      setFormError(null);
      const uploaded = await uploadTransferProof(file);
      setProofUrl(uploaded.url);
      setProofName(uploaded.filename);
      setShowUrlInput(false);
      toast.success(`Bukti "${uploaded.filename}" berhasil diunggah.`);
    } catch (err: any) {
      const msg = err?.response?.data?.detail || "Gagal mengunggah file bukti transfer.";
      toast.error(msg);
    } finally {
      setIsUploadingProof(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const applyPresetTime = (type: "now" | "today09" | "yesterday17") => {
    const d = new Date();
    if (type === "today09") {
      d.setHours(9, 0, 0, 0);
    } else if (type === "yesterday17") {
      d.setDate(d.getDate() - 1);
      d.setHours(17, 0, 0, 0);
    }
    setReimbursedAt(toLocalDateTimeInputValue(d));
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (items.length === 0) {
      setFormError("Tidak ada item talangan yang dipilih.");
      return;
    }
    if (!reimbursedAt) {
      setFormError("Waktu transfer wajib diisi.");
      return;
    }
    if (bankAccounts.length > 0 && !bankAccountId) {
      setFormError("Pilih rekening sumber dana terlebih dahulu.");
      return;
    }
    if (!reimbursedBy.trim()) {
      setFormError("Nama pelaksana / penanggung jawab transfer (Oleh Siapa) wajib diisi.");
      return;
    }
    if (proofUrl.trim()) {
      const low = proofUrl.trim().toLowerCase();
      if (
        !low.startsWith("/api/v1/transfer-proofs/") &&
        !low.startsWith("https://") &&
        !low.startsWith("http://")
      ) {
        setFormError(
          "URL bukti transfer harus diawali https://, http://, atau diunggah via tombol upload."
        );
        return;
      }
    }

    mutation.mutate();
  };

  const isProofPdf = isPdfProof(proofUrl, proofName);

  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) requestClose();
        }}
      >
      <DialogContent className="sm:max-w-2xl max-h-[92vh] overflow-y-auto bg-[var(--ledger-surface)] border-[color:var(--ledger-hairline)] p-4 sm:p-6">
        <DialogHeader>
          <div className="flex items-center gap-2">
            <Badge
              variant="outline"
              className="text-[11px] font-semibold bg-[var(--signal-talangan-soft)] text-[var(--signal-talangan)] border-purple-200 dark:border-purple-800"
            >
              {mode === "edit" ? "Edit Detail Transfer" : "Operasi Penggantian Talangan"}
            </Badge>
            <span className="text-[11px] text-[var(--ledger-muted)] tabular-nums">
              {items.length} item dipilih
            </span>
          </div>
          <DialogTitle className="text-lg font-bold text-[var(--ledger-ink)] mt-1">
            {titleOverride ||
              (mode === "edit"
                ? "Ubah Detail Transfer Penggantian Talangan"
                : "Catat Transfer Penggantian Talangan")}
          </DialogTitle>
          <DialogDescription className="text-xs text-[var(--ledger-muted)]">
            {subtitleOverride ||
              "Lengkapi waktu transfer, rekening sumber, pelaku transfer, dan bukti pembayaran agar langsung sinkron dengan Arus Kas dan Log Perubahan."}
          </DialogDescription>
        </DialogHeader>

        <form noValidate onSubmit={handleSubmit} className="space-y-4 mt-1">
          {/* Summary Strip */}
          <div className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-recessed)] p-3.5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[11px] font-medium text-[var(--ledger-muted)]">
                  Penerima &amp; Item Talangan
                </div>
                <div className="text-xs sm:text-sm font-bold text-[var(--ledger-ink)] truncate">
                  {uniqueRecipients.join(", ")} -{" "}
                  {items.length === 1
                    ? firstItem?.item_name
                    : `${items.length} transaksi talangan`}
                </div>
              </div>
              <div className="text-right shrink-0">
                <div className="text-[11px] text-[var(--ledger-muted)]">Nominal Penggantian</div>
                <div className="text-base sm:text-lg font-extrabold text-[var(--signal-cleared)] font-mono-ledger tabular-nums">
                  {formatRupiah(totalNominal)}
                </div>
              </div>
            </div>

            {items.length > 1 && (
              <div className="pt-2 border-t border-[color:var(--ledger-hairline)] flex flex-wrap gap-1.5">
                {items.slice(0, 5).map((it) => (
                  <span
                    key={it.id}
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[var(--ledger-surface)] border border-[color:var(--ledger-hairline)] text-[11px] text-[var(--ledger-ink)] tabular-nums"
                  >
                    <Receipt className="w-3 h-3 text-[var(--ledger-muted)]" />
                    <span className="truncate max-w-[140px]">{it.item_name}</span>
                    <span className="font-semibold">{formatRupiah(it.total_price)}</span>
                  </span>
                ))}
                {items.length > 5 && (
                  <span className="text-[11px] font-semibold text-[var(--ledger-muted)] px-1.5 py-0.5">
                    +{items.length - 5} item lainnya
                  </span>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-[var(--ledger-muted)] pt-1">
              <span className="inline-flex items-center gap-1">
                <Wallet className="w-3 h-3 text-[var(--signal-cleared)]" />
                <span>Sinkron ke Daily Cashflow &amp; Saldo Rekening</span>
              </span>
              <span className="inline-flex items-center gap-1">
                <History className="w-3 h-3 text-[var(--signal-talangan)]" />
                <span>Tercatat di Log Riwayat Perubahan</span>
              </span>
            </div>
          </div>

          {formError && (
            <div
              role="alert"
              className="rounded-xl border border-rose-300 bg-rose-50 dark:bg-rose-950/40 dark:border-rose-800 px-3.5 py-2.5 flex items-start gap-2 text-xs text-rose-800 dark:text-rose-200"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{formError}</span>
            </div>
          )}

          {/* Core Transfer Fields Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            {/* Waktu Transfer */}
            <div className="space-y-1.5">
              <Label htmlFor="reimb-datetime" className="text-xs font-semibold flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-[var(--signal-talangan)]" />
                <span>Waktu Transfer *</span>
              </Label>
              <Input
                id="reimb-datetime"
                type="datetime-local"
                value={reimbursedAt}
                onChange={(e) => setReimbursedAt(e.target.value)}
                required
                className="min-h-[44px] sm:min-h-[38px] text-xs font-mono-ledger bg-[var(--ledger-surface)]"
              />
              <div className="flex items-center gap-1.5 flex-wrap">
                <button
                  type="button"
                  onClick={() => applyPresetTime("now")}
                  className="text-[11px] px-2 py-0.5 rounded-md border border-[color:var(--ledger-hairline)] text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)] hover:bg-[var(--ledger-recessed)]"
                >
                  Sekarang
                </button>
                <button
                  type="button"
                  onClick={() => applyPresetTime("today09")}
                  className="text-[11px] px-2 py-0.5 rounded-md border border-[color:var(--ledger-hairline)] text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)] hover:bg-[var(--ledger-recessed)]"
                >
                  Hari ini 09:00
                </button>
                <button
                  type="button"
                  onClick={() => applyPresetTime("yesterday17")}
                  className="text-[11px] px-2 py-0.5 rounded-md border border-[color:var(--ledger-hairline)] text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)] hover:bg-[var(--ledger-recessed)]"
                >
                  Kemarin 17:00
                </button>
              </div>
            </div>

            {/* Dari Rekening Mana */}
            <div className="space-y-1.5">
              <Label htmlFor="reimb-bank" className="text-xs font-semibold flex items-center gap-1.5">
                <Building2 className="w-3.5 h-3.5 text-[var(--signal-cleared)]" />
                <span>Dari Rekening Sumber {bankAccounts.length > 0 ? "*" : ""}</span>
              </Label>
              <select
                id="reimb-bank"
                value={bankAccountId}
                onChange={(e) => setBankAccountId(e.target.value)}
                required={bankAccounts.length > 0}
                className="w-full min-h-[44px] sm:min-h-[38px] rounded-md border border-input bg-[var(--ledger-surface)] px-3 text-xs font-medium text-[var(--ledger-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <option value="">-- Pilih Rekening / Kas Sumber --</option>
                {bankAccounts.map((acc) => (
                  <option key={acc.id} value={String(acc.id)}>
                    {acc.name} ({formatRupiah(acc.estimated_balance)})
                  </option>
                ))}
              </select>
              {selectedAccount && projectedBalance !== null && (
                <div className="text-[11px] text-[var(--ledger-muted)] flex items-center gap-1 tabular-nums">
                  <span>Saldo {formatRupiah(selectedAccount.estimated_balance)}</span>
                  <ArrowRight className="w-3 h-3" />
                  <span
                    className={cn(
                      "font-semibold",
                      projectedBalance < 0
                        ? "text-[var(--signal-unpaid)]"
                        : "text-[var(--signal-cleared)]"
                    )}
                  >
                    Est. {formatRupiah(projectedBalance)}
                  </span>
                </div>
              )}
            </div>

            {/* Oleh Siapa */}
            <div className="space-y-1.5">
              <Label htmlFor="reimb-actor" className="text-xs font-semibold flex items-center gap-1.5">
                <UserCheck className="w-3.5 h-3.5 text-[var(--signal-talangan)]" />
                <span>Ditransfer Oleh Siapa *</span>
              </Label>
              <Input
                id="reimb-actor"
                type="text"
                placeholder="Nama pengirim, mis. Owner / Finance"
                value={reimbursedBy}
                onChange={(e) => setReimbursedBy(e.target.value)}
                maxLength={120}
                required
                className="min-h-[44px] sm:min-h-[38px] text-xs bg-[var(--ledger-surface)]"
              />
              <div className="flex items-center gap-1.5 flex-wrap">
                {[defaultActorName, "Owner", "Admin Finance"]
                  .filter((v, idx, arr): v is string => Boolean(v && arr.indexOf(v) === idx))
                  .map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setReimbursedBy(preset)}
                      className={cn(
                        "text-[11px] px-2 py-0.5 rounded-md border transition-colors",
                        reimbursedBy === preset
                          ? "border-[var(--signal-talangan)] bg-[var(--signal-talangan-soft)] text-[var(--signal-talangan)] font-semibold"
                          : "border-[color:var(--ledger-hairline)] text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
                      )}
                    >
                      {preset}
                    </button>
                  ))}
              </div>
            </div>

            {/* Metode Pembayaran */}
            <div className="space-y-1.5">
              <Label className="text-xs font-semibold block">Metode Penggantian</Label>
              <div className="grid grid-cols-2 gap-1.5">
                {TRANSFER_METHODS.map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setPayMethod(m)}
                    aria-pressed={payMethod === m}
                    className={cn(
                      "min-h-[40px] sm:min-h-[36px] px-2.5 rounded-lg border text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      payMethod === m
                        ? "border-emerald-600 bg-emerald-50 text-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-200 dark:border-emerald-700"
                        : "border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
                    )}
                  >
                    {m}
                  </button>
                ))}
              </div>
            </div>

            {/* Rekening Tujuan Karyawan */}
            <div className="space-y-1.5">
              <Label htmlFor="reimb-to-acc" className="text-xs font-semibold">
                Tujuan Transfer / Rekening Penerima
              </Label>
              <Input
                id="reimb-to-acc"
                type="text"
                placeholder="Mis. BCA 1234567 a.n. Budi / Cash Langsung"
                value={toAccount}
                onChange={(e) => setToAccount(e.target.value)}
                maxLength={160}
                className="min-h-[44px] sm:min-h-[38px] text-xs bg-[var(--ledger-surface)]"
              />
            </div>

            {/* No Referensi & Biaya Admin */}
            <div className="grid grid-cols-2 gap-2.5">
              <div className="space-y-1.5">
                <Label htmlFor="reimb-ref" className="text-xs font-semibold">
                  No. Referensi
                </Label>
                <Input
                  id="reimb-ref"
                  type="text"
                  placeholder="TRF / BI-FAST"
                  value={referenceNo}
                  onChange={(e) => setReferenceNo(e.target.value)}
                  maxLength={120}
                  className="min-h-[44px] sm:min-h-[38px] text-xs font-mono-ledger bg-[var(--ledger-surface)]"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="reimb-fee" className="text-xs font-semibold">
                  Biaya Admin Bank
                </Label>
                <Input
                  id="reimb-fee"
                  type="number"
                  min={0}
                  step="any"
                  value={adminFee}
                  onChange={(e) => setAdminFee(e.target.value)}
                  className="min-h-[44px] sm:min-h-[38px] text-xs font-mono-ledger bg-[var(--ledger-surface)]"
                />
              </div>
            </div>
          </div>

          {items.length > 1 && parsedFee > 0 && (
            <p className="text-[11px] text-[var(--ledger-muted)] bg-[var(--ledger-recessed)] px-3 py-1.5 rounded-lg border border-[color:var(--ledger-hairline)]">
              Biaya admin {formatRupiah(parsedFee)} dicatat 1x pada item pertama batch agar pemotongan saldo &amp; laba rugi tidak terhitung ganda.
            </p>
          )}

          {/* Bukti Transfer Upload + URL */}
          <div className="space-y-2 rounded-xl border border-[color:var(--ledger-hairline)] p-3.5 bg-[var(--ledger-surface)]">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <Label className="text-xs font-semibold flex items-center gap-1.5">
                <FileImage className="w-3.5 h-3.5 text-[var(--signal-cleared)]" />
                <span>Bukti Transfer (Gambar / PDF)</span>
              </Label>
              <button
                type="button"
                onClick={() => setShowUrlInput((prev) => !prev)}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--signal-talangan)] hover:underline"
              >
                <Link2 className="w-3 h-3" />
                <span>{showUrlInput ? "Sembunyikan input tautan" : "Atau tempel tautan bukti"}</span>
              </button>
            </div>

            <input
              ref={fileInputRef}
              type="file"
              accept="image/*,.pdf"
              onChange={handleFileChange}
              className="hidden"
            />

            {!proofUrl ? (
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={isUploadingProof}
                  className="min-h-[44px] sm:min-h-[40px] flex-1 border-dashed border-2 border-[color:var(--ledger-hairline)] bg-[var(--ledger-recessed)] hover:bg-[var(--ledger-surface)] text-xs font-semibold gap-2"
                >
                  {isUploadingProof ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Mengunggah bukti...</span>
                    </>
                  ) : (
                    <>
                      <UploadCloud className="w-4 h-4 text-[var(--signal-cleared)]" />
                      <span>Pilih Foto Struk / Mutasi atau PDF (Maks 10 MB)</span>
                    </>
                  )}
                </Button>
              </div>
            ) : (
              <div className="flex items-center justify-between gap-3 p-2.5 rounded-lg border border-emerald-300 bg-emerald-50/70 dark:bg-emerald-950/30 dark:border-emerald-800">
                <div className="flex items-center gap-2.5 min-w-0">
                  {isProofPdf ? (
                    <div className="w-10 h-10 rounded-lg bg-white dark:bg-slate-900 border border-emerald-200 flex items-center justify-center shrink-0">
                      <FileText className="w-5 h-5 text-rose-600" />
                    </div>
                  ) : (
                    <img
                      src={proofUrl}
                      alt={proofName || "Pratinjau bukti"}
                      className="w-12 h-12 rounded-lg object-cover border border-emerald-200 shrink-0 bg-white"
                    />
                  )}
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-emerald-950 dark:text-emerald-100 truncate">
                      {proofName || "Bukti Transfer Terlampir"}
                    </div>
                    <div className="flex items-center gap-2 text-[11px]">
                      <a
                        href={proofUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-emerald-700 dark:text-emerald-300 underline inline-flex items-center gap-1"
                      >
                        <span>Lihat Bukti</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        disabled={isUploadingProof}
                        className="text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)] underline"
                      >
                        Ganti File
                      </button>
                    </div>
                  </div>
                </div>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  onClick={() => {
                    setProofUrl("");
                    setProofName("");
                  }}
                  aria-label="Hapus bukti transfer"
                  className="min-h-[40px] min-w-[40px] text-rose-600 hover:bg-rose-100 dark:hover:bg-rose-950/50"
                >
                  <Trash2 className="w-4 h-4" />
                </Button>
              </div>
            )}

            {showUrlInput && (
              <div className="pt-1">
                <Input
                  type="url"
                  placeholder="https://... atau path /api/v1/transfer-proofs/..."
                  value={proofUrl}
                  onChange={(e) => {
                    setProofUrl(e.target.value);
                    if (!proofName) setProofName("Tautan Bukti Transfer");
                  }}
                  className="min-h-[40px] text-xs font-mono-ledger"
                />
              </div>
            )}
          </div>

          {/* Catatan */}
          <div className="space-y-1.5">
            <Label htmlFor="reimb-notes" className="text-xs font-semibold">
              Catatan Tambahan (Opsional)
            </Label>
            <Textarea
              id="reimb-notes"
              rows={2}
              placeholder="Mis. Transfer penggantian talangan minggu ke-1 Desember"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="text-xs bg-[var(--ledger-surface)] resize-none"
            />
          </div>

          {/* Total Summary Footer */}
          <div className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-recessed)] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-[var(--ledger-muted)]">
              Total Dana Keluar dari Rekening ({reimbursedAt ? formatDateTimeId(reimbursedAt) : "-"})
            </span>
            <span className="font-extrabold text-sm text-[var(--ledger-ink)] font-mono-ledger tabular-nums">
              {formatRupiah(totalOutflow)}
              {parsedFee > 0 && (
                <span className="ml-1.5 text-[11px] font-medium text-[var(--ledger-muted)]">
                  (termasuk admin {formatRupiah(parsedFee)})
                </span>
              )}
            </span>
          </div>

          <DialogFooter className="gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={requestClose}
              disabled={mutation.isPending || isUploadingProof}
              className="min-h-[44px] sm:min-h-[38px] text-xs"
            >
              Batal
            </Button>
            <Button
              type="submit"
              disabled={mutation.isPending || isUploadingProof}
              className="min-h-[44px] sm:min-h-[38px] bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold gap-1.5 ledger-press"
            >
              {mutation.isPending ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Menyimpan &amp; Sinkron...</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-4 h-4" />
                  <span>
                    {mode === "edit"
                      ? "Simpan Perubahan Transfer"
                      : "Konfirmasi Sudah Diganti & Sync"}
                  </span>
                </>
              )}
            </Button>
          </DialogFooter>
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
