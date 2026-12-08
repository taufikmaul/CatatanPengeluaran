import React, { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BankAccount, BankTransfer, ExpenseLog } from "@/types";
import {
  createBankTransfer,
  deleteBankTransfer,
  getBankTransfers,
  getSingleBankTransferLogs,
  updateBankTransfer,
  uploadTransferProof,
} from "@/lib/api";
import {
  formatDateTimeId,
  formatRupiah,
  toLocalDateTimeInputValue,
} from "@/lib/formatters";
import {
  isPdfProof,
  TransferProofPreviewDialog,
} from "@/components/talangan/ReimburseSettleModal";
import {
  LedgerConfirmDialog,
  LedgerStateBlock,
} from "@/components/common/LedgerPrimitives";
import { cn } from "@/lib/utils";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { DataTable } from "@/components/common/DataTable";
import { type DataGridFeatures } from "@/components/reui/data-grid/data-grid";
import { DataGridColumnHeader } from "@/components/reui/data-grid/data-grid-column-header";
import { ColumnDef } from "@tanstack/react-table";
import { toast } from "sonner";
import {
  AlertCircle,
  ArrowLeftRight,
  ArrowRight,
  ArrowRightLeft,
  Building2,
  Clock,
  Edit2,
  ExternalLink,
  FileImage,
  FileText,
  History,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  UploadCloud,
  UserCheck,
  Wallet,
} from "lucide-react";

interface BankTransferPanelProps {
  accounts: BankAccount[];
  isAccountsLoading?: boolean;
  isAccountsFetching?: boolean;
  onRefreshAccounts?: () => void;
  isAdmin: boolean;
  defaultActorName?: string;
  onOpenActivityLog?: () => void;
}

const ACCOUNT_TYPE_LABELS: Record<string, string> = {
  bank: "Bank",
  cash: "Kas Tunai",
  ewallet: "E-Wallet",
  aggregator: "Platform",
};

interface AccountBalanceImpactProps {
  role: "from" | "to";
  account: BankAccount | null;
  emptyPlaceholder: string;
  currentBalance: number;
  projectedBalance: number | null;
  deltaAmount: number;
  adminFee?: number;
  currentLabel?: string;
  projectedLabel?: string;
}

/**
 * Displays current and optional projected balance for either side of a bank transfer.
 */
const AccountBalanceImpactCard: React.FC<AccountBalanceImpactProps> = ({
  role,
  account,
  emptyPlaceholder,
  currentBalance,
  projectedBalance,
  deltaAmount,
  adminFee = 0,
  currentLabel = "Saldo saat ini",
  projectedLabel,
}) => {
  const isFrom = role === "from";
  const hasDeficit = isFrom && projectedBalance !== null && projectedBalance < 0;
  const resolvedProjectedLabel =
    projectedLabel || (isFrom ? "Setelah keluar" : "Setelah masuk");

  return (
    <div
      className={cn(
        "rounded-lg border px-3 py-2.5 space-y-1.5 text-xs",
        account
          ? isFrom
            ? "border-[color:var(--signal-unpaid-border)] signal-surface-unpaid-subtle"
            : "border-[color:var(--signal-cleared-border)] bg-[var(--signal-cleared-soft)]/55"
          : "border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)]"
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <span
          className={cn(
            "text-[11px] font-semibold",
            isFrom ? "text-[var(--signal-unpaid)]" : "text-[var(--brand-soft-ink)]"
          )}
        >
          {isFrom ? "Dari · Rekening Asal" : "Ke · Rekening Tujuan"}
        </span>
        {account && (
          <span className="text-[11px] font-medium text-[var(--ledger-muted)] truncate max-w-[160px]">
            {account.bank_name}
          </span>
        )}
      </div>

      {!account ? (
        <div className="text-[var(--ledger-muted)] font-medium">{emptyPlaceholder}</div>
      ) : (
        <>
          <div className="font-bold text-[var(--ledger-ink)] truncate">{account.name}</div>

          <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1 tabular-nums">
            <span className="text-[11px] text-[var(--ledger-muted)]">{currentLabel}</span>
            <span
              className={cn(
                "font-mono-ledger font-bold text-sm",
                currentBalance < 0 ? "text-[var(--signal-unpaid)]" : "text-[var(--ledger-ink)]"
              )}
            >
              {formatRupiah(currentBalance)}
            </span>
          </div>

          {projectedBalance !== null && (
            <div className="pt-1 border-t border-[color:var(--ledger-hairline)] space-y-1 tabular-nums">
              <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                <span className="text-[11px] text-[var(--ledger-muted)] inline-flex items-center gap-1">
                  <ArrowRight className="w-3 h-3 shrink-0" />
                  <span>{resolvedProjectedLabel}</span>
                </span>
                <span
                  className={cn(
                    "font-mono-ledger font-bold text-sm",
                    isFrom
                      ? "text-[var(--signal-unpaid)]"
                      : "text-[var(--brand-soft-ink)]"
                  )}
                >
                  {formatRupiah(projectedBalance)}
                </span>
              </div>

              {isFrom && adminFee > 0 && deltaAmount > 0 && (
                <div className="text-[11px] text-[var(--ledger-muted)]">
                  Keluar {formatRupiah(deltaAmount)} + Admin {formatRupiah(adminFee)} ={" "}
                  <strong className="text-[var(--ledger-ink)]">
                    {formatRupiah(deltaAmount + adminFee)}
                  </strong>
                </div>
              )}

              {hasDeficit && (
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--signal-unpaid)]">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    Saldo asal akan minus {formatRupiah(Math.abs(projectedBalance))}
                  </span>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
};

function computeEditAccountProjectedBalance(
  account: BankAccount,
  originalTransfer: BankTransfer,
  newFromId: string,
  newToId: string,
  newAmount: number,
  newFee: number
): number {
  let baseBalance = account.estimated_balance;
  if (account.id === originalTransfer.from_account_id) {
    baseBalance += (originalTransfer.amount || 0) + (originalTransfer.admin_fee || 0);
  }
  if (account.id === originalTransfer.to_account_id) {
    baseBalance -= originalTransfer.amount || 0;
  }

  let projected = baseBalance;
  if (String(account.id) === newFromId) {
    projected -= newAmount + newFee;
  }
  if (String(account.id) === newToId) {
    projected += newAmount;
  }
  return projected;
}

const TRANSFER_TYPE_LABELS: Record<string, string> = {
  setor_tunai: "Setor Tunai Kasir ke Bank",
  pencairan_platform: "Pencairan Dompet Platform",
  antar_rekening: "Transfer Antar Rekening",
};

function formatTransferLogField(field: string): string {
  const map: Record<string, string> = {
    transfer_date: "Tanggal Mutasi",
    transferred_at: "Waktu Transfer",
    from_account_id: "Rekening Asal",
    from_account_name: "Dari Rekening",
    to_account_id: "Rekening Tujuan",
    to_account_name: "Ke Rekening",
    amount: "Nominal",
    admin_fee: "Biaya Admin",
    transfer_type: "Jenis Mutasi",
    reference_no: "No. Referensi",
    transferred_by: "Oleh Siapa",
    proof_url: "Bukti Transfer",
    proof_name: "Nama File Bukti",
    notes: "Catatan",
  };
  return map[field] || field;
}

function formatTransferLogValue(field: string, val: any): string {
  if (val === null || val === undefined || val === "") return "-";
  if (field === "amount" || field === "admin_fee") {
    const n = Number(val);
    return !isNaN(n) ? formatRupiah(n) : String(val);
  }
  if (field === "transferred_at") {
    return formatDateTimeId(String(val));
  }
  if (field === "transfer_type") {
    return TRANSFER_TYPE_LABELS[String(val)] || String(val);
  }
  return String(val);
}

export const BankTransferPanel: React.FC<BankTransferPanelProps> = ({
  accounts,
  isAccountsLoading = false,
  isAccountsFetching = false,
  onRefreshAccounts,
  isAdmin,
  defaultActorName = "Owner",
  onOpenActivityLog,
}) => {
  const queryClient = useQueryClient();
  const createFileInputRef = useRef<HTMLInputElement | null>(null);
  const editFileInputRef = useRef<HTMLInputElement | null>(null);
  const onRefreshAccountsRef = useRef(onRefreshAccounts);
  const isAccountsFetchingRef = useRef(isAccountsFetching);
  onRefreshAccountsRef.current = onRefreshAccounts;
  isAccountsFetchingRef.current = isAccountsFetching;

  useEffect(() => {
    if (isAccountsFetchingRef.current) return;
    if (onRefreshAccountsRef.current) {
      onRefreshAccountsRef.current();
    } else {
      queryClient.invalidateQueries({ queryKey: ["bank-accounts"] });
    }
  }, [queryClient]);

  // Create form state
  const [transferredAt, setTransferredAt] = useState<string>(() =>
    toLocalDateTimeInputValue(new Date())
  );
  const [transferType, setTransferType] = useState<
    "setor_tunai" | "pencairan_platform" | "antar_rekening"
  >("antar_rekening");
  const [fromId, setFromId] = useState<string>("");
  const [toId, setToId] = useState<string>("");
  const [amount, setAmount] = useState<string>("");
  const [adminFee, setAdminFee] = useState<string>("0");
  const [transferredBy, setTransferredBy] = useState<string>(defaultActorName || "Owner");
  const [referenceNo, setReferenceNo] = useState<string>("");
  const [proofUrl, setProofUrl] = useState<string>("");
  const [proofName, setProofName] = useState<string>("");
  const [showCreateUrlInput, setShowCreateUrlInput] = useState<boolean>(false);
  const [isUploadingCreateProof, setIsUploadingCreateProof] = useState<boolean>(false);
  const [notes, setNotes] = useState<string>("");

  // Filters
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [filterType, setFilterType] = useState<string>("all");

  // Modals: Proof Preview, Delete Confirm, Edit Modal, Single Transfer Logs
  const [previewProof, setPreviewProof] = useState<{
    url: string;
    name?: string | null;
    title?: string;
  } | null>(null);
  const [confirmDeleteTransfer, setConfirmDeleteTransfer] = useState<BankTransfer | null>(null);
  const [editingTransfer, setEditingTransfer] = useState<BankTransfer | null>(null);
  const [editForm, setEditForm] = useState<{
    transferredAt: string;
    transferType: "setor_tunai" | "pencairan_platform" | "antar_rekening";
    fromId: string;
    toId: string;
    amount: string;
    adminFee: string;
    transferredBy: string;
    referenceNo: string;
    proofUrl: string;
    proofName: string;
    notes: string;
    showUrlInput: boolean;
  } | null>(null);
  const [isUploadingEditProof, setIsUploadingEditProof] = useState<boolean>(false);
  const [inspectingLogsTransfer, setInspectingLogsTransfer] = useState<BankTransfer | null>(null);

  const {
    data: transfers = [],
    isLoading,
    isError,
    refetch,
  } = useQuery({
    queryKey: ["bank-transfers"],
    queryFn: () => getBankTransfers(),
  });

  const {
    data: singleTransferLogs = [],
    isLoading: isLoadingSingleLogs,
  } = useQuery<ExpenseLog[]>({
    queryKey: ["bank-transfer-logs", inspectingLogsTransfer?.id],
    queryFn: () => getSingleBankTransferLogs(inspectingLogsTransfer!.id),
    enabled: Boolean(inspectingLogsTransfer?.id),
  });

  const invalidateAllTransferSyncedQueries = () => {
    queryClient.invalidateQueries({ queryKey: ["bank-transfers"] });
    queryClient.invalidateQueries({ queryKey: ["bank-accounts"] });
    queryClient.invalidateQueries({ queryKey: ["daily-cashflow"] });
    queryClient.invalidateQueries({ queryKey: ["accounting-report"] });
    queryClient.invalidateQueries({ queryKey: ["report"] });
    queryClient.invalidateQueries({ queryKey: ["expense-logs"] });
    queryClient.invalidateQueries({ queryKey: ["bank-transfer-logs"] });
  };

  const activeAccounts = useMemo(
    () => accounts.filter((a) => a.is_active),
    [accounts]
  );

  const totalActiveBalance = useMemo(
    () => activeAccounts.reduce((sum, acc) => sum + (acc.estimated_balance || 0), 0),
    [activeAccounts]
  );

  const selectedFromAccount = useMemo(
    () => activeAccounts.find((a) => String(a.id) === fromId) || null,
    [activeAccounts, fromId]
  );
  const selectedToAccount = useMemo(
    () => activeAccounts.find((a) => String(a.id) === toId) || null,
    [activeAccounts, toId]
  );

  const numericAmount = Math.max(0, Number(amount || 0) || 0);
  const numericFee = Math.max(0, Number(adminFee || 0) || 0);
  const isSameAccountError = Boolean(fromId && toId && fromId === toId);

  const handleRefreshBalances = () => {
    if (onRefreshAccounts) {
      onRefreshAccounts();
    } else {
      queryClient.invalidateQueries({ queryKey: ["bank-accounts"] });
    }
  };

  const handleQuickPickRole = (accountId: number, role: "from" | "to") => {
    const idStr = String(accountId);
    if (role === "from") {
      if (fromId === idStr) {
        setFromId("");
        return;
      }
      if (toId === idStr) {
        setToId(fromId);
      }
      setFromId(idStr);
    } else {
      if (toId === idStr) {
        setToId("");
        return;
      }
      if (fromId === idStr) {
        setFromId(toId);
      }
      setToId(idStr);
    }
  };

  const handleSwapAccounts = () => {
    setFromId(toId);
    setToId(fromId);
  };

  const editSelectableAccounts = useMemo(() => {
    if (!editingTransfer) return activeAccounts;
    const byId = new Map<number, BankAccount>();
    for (const acc of activeAccounts) {
      byId.set(acc.id, acc);
    }
    for (const acc of accounts) {
      if (
        (acc.id === editingTransfer.from_account_id ||
          acc.id === editingTransfer.to_account_id) &&
        !byId.has(acc.id)
      ) {
        byId.set(acc.id, acc);
      }
    }
    return Array.from(byId.values());
  }, [activeAccounts, accounts, editingTransfer]);

  const editFromAccount = useMemo(() => {
    if (!editForm?.fromId) return null;
    return (
      editSelectableAccounts.find((a) => String(a.id) === editForm.fromId) ||
      accounts.find((a) => String(a.id) === editForm.fromId) ||
      null
    );
  }, [editSelectableAccounts, accounts, editForm?.fromId]);

  const editToAccount = useMemo(() => {
    if (!editForm?.toId) return null;
    return (
      editSelectableAccounts.find((a) => String(a.id) === editForm.toId) ||
      accounts.find((a) => String(a.id) === editForm.toId) ||
      null
    );
  }, [editSelectableAccounts, accounts, editForm?.toId]);

  const editNumericAmount = Math.max(0, Number(editForm?.amount || 0) || 0);
  const editNumericFee = Math.max(0, Number(editForm?.adminFee || 0) || 0);
  const isEditSameAccountError = Boolean(
    editForm?.fromId && editForm?.toId && editForm.fromId === editForm.toId
  );
  const editProjectedFrom =
    editingTransfer && editForm && editFromAccount && !isEditSameAccountError && editNumericAmount > 0
      ? computeEditAccountProjectedBalance(
          editFromAccount,
          editingTransfer,
          editForm.fromId,
          editForm.toId,
          editNumericAmount,
          editNumericFee
        )
      : null;
  const editProjectedTo =
    editingTransfer && editForm && editToAccount && !isEditSameAccountError && editNumericAmount > 0
      ? computeEditAccountProjectedBalance(
          editToAccount,
          editingTransfer,
          editForm.fromId,
          editForm.toId,
          editNumericAmount,
          editNumericFee
        )
      : null;

  const createMutation = useMutation({
    mutationFn: () => {
      const tDate = (transferredAt || "").slice(0, 10) || new Date().toISOString().split("T")[0];
      return createBankTransfer({
        transfer_date: tDate,
        transferred_at: transferredAt,
        from_account_id: Number(fromId),
        to_account_id: Number(toId),
        amount: Number(amount),
        admin_fee: Number(adminFee) || 0,
        transfer_type: transferType,
        reference_no: referenceNo.trim() || undefined,
        transferred_by: transferredBy.trim() || defaultActorName || "Owner",
        proof_url: proofUrl.trim() || undefined,
        proof_name: proofName.trim() || undefined,
        notes: notes.trim() || undefined,
      });
    },
    onSuccess: () => {
      invalidateAllTransferSyncedQueries();
      toast.success("Pemindahan dana berhasil dicatat dan disinkronkan ke Cashflow & Log.");
      setAmount("");
      setAdminFee("0");
      setReferenceNo("");
      setProofUrl("");
      setProofName("");
      setNotes("");
      setShowCreateUrlInput(false);
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.detail || "Gagal mencatat mutasi transfer");
    },
  });

  const updateMutation = useMutation({
    mutationFn: () => {
      if (!editingTransfer || !editForm) {
        throw new Error("Data mutasi tidak valid");
      }
      const tDate =
        (editForm.transferredAt || "").slice(0, 10) || editingTransfer.transfer_date;
      return updateBankTransfer(editingTransfer.id, {
        transfer_date: tDate,
        transferred_at: editForm.transferredAt,
        from_account_id: Number(editForm.fromId),
        to_account_id: Number(editForm.toId),
        amount: Number(editForm.amount),
        admin_fee: Number(editForm.adminFee) || 0,
        transfer_type: editForm.transferType,
        reference_no: editForm.referenceNo.trim(),
        transferred_by: editForm.transferredBy.trim() || defaultActorName || "Owner",
        proof_url: editForm.proofUrl.trim(),
        proof_name: editForm.proofName.trim(),
        notes: editForm.notes.trim(),
      });
    },
    onSuccess: () => {
      invalidateAllTransferSyncedQueries();
      toast.success("Perubahan mutasi transfer berhasil disimpan dan tercatat di log audit.");
      setEditingTransfer(null);
      setEditForm(null);
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.detail || "Gagal memperbarui mutasi transfer");
    },
  });

  const deleteMutation = useMutation({
    mutationFn: deleteBankTransfer,
    onSuccess: () => {
      invalidateAllTransferSyncedQueries();
      toast.success("Mutasi transfer dihapus dan log penghapusan tercatat.");
      setConfirmDeleteTransfer(null);
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.detail || "Gagal menghapus data transfer");
    },
  });

  const openEditModal = (t: BankTransfer) => {
    setEditingTransfer(t);
    setEditForm({
      transferredAt: toLocalDateTimeInputValue(t.transferred_at || `${t.transfer_date}T12:00`),
      transferType: t.transfer_type,
      fromId: String(t.from_account_id),
      toId: String(t.to_account_id),
      amount: String(t.amount),
      adminFee: String(t.admin_fee || 0),
      transferredBy: t.transferred_by || defaultActorName || "Owner",
      referenceNo: t.reference_no || "",
      proofUrl: t.proof_url || "",
      proofName: t.proof_name || "",
      notes: t.notes || "",
      showUrlInput: Boolean(t.proof_url && !t.proof_url.startsWith("/api/v1/transfer-proofs/")),
    });
  };

  const handleUploadProof = async (
    file: File,
    target: "create" | "edit"
  ) => {
    if (file.size > 10 * 1024 * 1024) {
      toast.error("Ukuran file bukti transfer maksimal 10 MB.");
      return;
    }
    try {
      if (target === "create") setIsUploadingCreateProof(true);
      else setIsUploadingEditProof(true);

      const uploaded = await uploadTransferProof(file);
      if (target === "create") {
        setProofUrl(uploaded.url);
        setProofName(uploaded.filename);
        setShowCreateUrlInput(false);
      } else {
        setEditForm((prev) =>
          prev
            ? {
                ...prev,
                proofUrl: uploaded.url,
                proofName: uploaded.filename,
                showUrlInput: false,
              }
            : prev
        );
      }
      toast.success(`Bukti "${uploaded.filename}" berhasil diunggah.`);
    } catch (err: any) {
      toast.error(err?.response?.data?.detail || "Gagal mengunggah bukti transfer.");
    } finally {
      if (target === "create") {
        setIsUploadingCreateProof(false);
        if (createFileInputRef.current) createFileInputRef.current.value = "";
      } else {
        setIsUploadingEditProof(false);
        if (editFileInputRef.current) editFileInputRef.current.value = "";
      }
    }
  };

  const filteredTransfers = useMemo(() => {
    return transfers.filter((t) => {
      if (filterType !== "all" && t.transfer_type !== filterType) return false;
      if (!searchQuery.trim()) return true;
      const q = searchQuery.toLowerCase();
      return (
        (t.from_account_name || "").toLowerCase().includes(q) ||
        (t.to_account_name || "").toLowerCase().includes(q) ||
        (t.transferred_by || "").toLowerCase().includes(q) ||
        (t.reference_no || "").toLowerCase().includes(q) ||
        (t.notes || "").toLowerCase().includes(q)
      );
    });
  }, [transfers, filterType, searchQuery]);

  type TransferRow = BankTransfer;
  const transferColumns = useMemo<ColumnDef<DataGridFeatures, TransferRow>[]>(() => {
    const cols: ColumnDef<DataGridFeatures, TransferRow>[] = [
      {
        accessorKey: "transfer_date",
        id: "transfer_date",
        header: ({ column }) => <DataGridColumnHeader title="Waktu Transfer" column={column} />,
        cell: ({ row }) => {
          const t = row.original;
          return (
            <div className="space-y-0.5 whitespace-nowrap">
              <div className="font-mono-ledger text-xs font-semibold text-[var(--ledger-ink)]">
                {formatDateTimeId(t.transferred_at || t.transfer_date)}
              </div>
              {t.reference_no && (
                <div className="text-[10px] font-mono-ledger text-[var(--ledger-muted)]">
                  Ref: {t.reference_no}
                </div>
              )}
            </div>
          );
        },
        size: 165,
      },
      {
        accessorKey: "transfer_type",
        id: "transfer_type",
        header: ({ column }) => <DataGridColumnHeader title="Jenis Mutasi" column={column} />,
        cell: ({ row }) => (
          <Badge variant="outline" className="text-[10px] font-semibold">
            {TRANSFER_TYPE_LABELS[row.original.transfer_type] || row.original.transfer_type}
          </Badge>
        ),
        size: 175,
      },
      {
        id: "route",
        header: () => <span>Alur Rekening (Dari -&gt; Ke)</span>,
        cell: ({ row }) => (
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="font-semibold text-rose-700 dark:text-rose-300">
              {row.original.from_account_name}
            </span>
            <ArrowRight className="w-3 h-3 text-[var(--ledger-muted)] shrink-0" />
            <span className="font-semibold text-emerald-700 dark:text-emerald-300">
              {row.original.to_account_name}
            </span>
          </div>
        ),
        size: 240,
      },
      {
        accessorKey: "amount",
        id: "amount",
        header: ({ column }) => (
          <DataGridColumnHeader
            title="Nominal & Fee"
            column={column}
            className="justify-end text-right"
          />
        ),
        cell: ({ row }) => (
          <div className="text-right tabular-nums whitespace-nowrap">
            <div className="font-bold text-[var(--ledger-ink)]">
              {formatRupiah(row.original.amount)}
            </div>
            {row.original.admin_fee > 0 && (
              <div className="text-[10px] text-[var(--ledger-muted)]">
                Admin {formatRupiah(row.original.admin_fee)}
              </div>
            )}
          </div>
        ),
        size: 135,
      },
      {
        accessorKey: "transferred_by",
        id: "transferred_by",
        header: () => <span>Pelaku &amp; Bukti</span>,
        cell: ({ row }) => {
          const t = row.original;
          return (
            <div className="space-y-0.5 text-xs">
              <div className="font-medium text-[var(--ledger-ink)]">
                {t.transferred_by || t.actor || "-"}
              </div>
              {t.proof_url ? (
                <button
                  type="button"
                  onClick={() =>
                    setPreviewProof({
                      url: t.proof_url!,
                      name: t.proof_name,
                      title: `Bukti Transfer #${t.id}`,
                    })
                  }
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--signal-cleared)] hover:underline"
                >
                  <FileImage className="w-3 h-3" />
                  <span>{t.proof_name ? "Lihat Bukti" : "Bukti"}</span>
                </button>
              ) : (
                <span className="text-[10px] text-[var(--ledger-muted)]">Tanpa lampiran</span>
              )}
            </div>
          );
        },
        size: 145,
      },
      {
        accessorKey: "notes",
        id: "notes",
        header: () => <span>Catatan</span>,
        cell: ({ row }) => (
          <span className="text-xs text-[var(--ledger-muted)] line-clamp-2">
            {row.original.notes || "-"}
          </span>
        ),
        size: 165,
      },
      {
        id: "actions",
        header: () => <div className="text-center w-full">Aksi</div>,
        cell: ({ row }) => {
          const t = row.original;
          return (
            <div className="flex items-center justify-center gap-1 whitespace-nowrap">
              <Button
                type="button"
                size="icon"
                variant="ghost"
                onClick={() => setInspectingLogsTransfer(t)}
                className="h-7 w-7 text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
                aria-label={`Lihat log transfer #${t.id}`}
                title="Riwayat Log Mutasi"
              >
                <History className="w-3.5 h-3.5" />
              </Button>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                onClick={() => openEditModal(t)}
                className="h-7 w-7 text-[var(--ledger-muted)] hover:text-[var(--signal-talangan)]"
                aria-label={`Edit transfer #${t.id}`}
                title="Edit Transfer"
              >
                <Edit2 className="w-3.5 h-3.5" />
              </Button>
              {isAdmin && (
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  onClick={() => setConfirmDeleteTransfer(t)}
                  className="h-7 w-7 text-[var(--ledger-muted)] hover:text-rose-600"
                  aria-label={`Hapus transfer #${t.id}`}
                  title="Hapus Mutasi"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </Button>
              )}
            </div>
          );
        },
        size: 105,
      },
    ];
    return cols;
  }, [isAdmin]);

  return (
    <div className="space-y-4">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div className="space-y-0.5">
          <h2 className="text-base sm:text-lg font-bold tracking-tight text-[var(--ledger-ink)]">
            Pemindahan Dana Antar Rekening
          </h2>
          <p className="text-xs text-[var(--ledger-muted)]">
            Catat setor tunai, pencairan platform, atau transfer antar rekening beserta bukti dan pelakunya. Langsung sinkron ke Arus Kas Harian dan Log Audit.
          </p>
        </div>

        {onOpenActivityLog && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onOpenActivityLog}
            className="min-h-[40px] sm:min-h-[36px] rounded-lg text-xs font-semibold gap-1.5 border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-[var(--ledger-ink)] hover:bg-[var(--ledger-recessed)] shrink-0 ledger-press"
          >
            <History className="w-3.5 h-3.5 text-[var(--signal-talangan)]" />
            <span>Log Perubahan Terpadu</span>
          </Button>
        )}
      </div>

      {/* Active Account Balances Strip */}
      <section
        aria-label="Saldo masing-masing rekening aktif"
        className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] overflow-hidden"
      >
        <div className="px-3.5 py-2.5 border-b border-[color:var(--ledger-hairline)] ledger-recessed-subtle flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="space-y-0.5 min-w-0">
            <div className="flex items-center gap-2 text-xs font-bold text-[var(--ledger-ink)]">
              <Wallet className="w-4 h-4 text-[var(--signal-transfer)] shrink-0" />
              <span>Saldo Masing-Masing Rekening Aktif ({activeAccounts.length})</span>
            </div>
            <p className="text-[11px] text-[var(--ledger-muted)]">
              Pilih tombol Dari atau Ke di bawah untuk melihat proyeksi saldo saat transfer.
            </p>
          </div>

          <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0">
            <div className="text-left sm:text-right tabular-nums">
              <div className="text-[11px] text-[var(--ledger-muted)]">Total Saldo Aktif</div>
              <div
                className={cn(
                  "text-sm font-bold font-mono-ledger",
                  totalActiveBalance < 0 ? "text-[var(--signal-unpaid)]" : "text-[var(--ledger-ink)]"
                )}
              >
                {formatRupiah(totalActiveBalance)}
              </div>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleRefreshBalances}
              disabled={isAccountsFetching}
              aria-label="Segarkan saldo rekening"
              className="min-h-[44px] sm:min-h-[32px] px-2.5 text-xs font-semibold gap-1.5 border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-[var(--ledger-ink)] hover:bg-[var(--ledger-recessed)] ledger-press"
            >
              <RefreshCw
                className={cn(
                  "w-3.5 h-3.5 text-[var(--signal-transfer)]",
                  isAccountsFetching && "animate-spin"
                )}
              />
              <span>Segarkan</span>
            </Button>
          </div>
        </div>

        {isAccountsLoading && activeAccounts.length === 0 ? (
          <div
            aria-live="polite"
            className="p-3 space-y-2.5"
          >
            <div className="text-xs text-[var(--ledger-muted)]">
              Memuat saldo masing-masing rekening...
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-2.5">
              {[1, 2, 3].map((idx) => (
                <div
                  key={idx}
                  className="rounded-lg border border-[color:var(--ledger-hairline)] p-3 space-y-2"
                >
                  <Skeleton className="h-3.5 w-28" />
                  <Skeleton className="h-5 w-32" />
                </div>
              ))}
            </div>
          </div>
        ) : activeAccounts.length === 0 ? (
          <LedgerStateBlock
            variant="empty"
            icon={<Building2 className="w-7 h-7" />}
            title="Belum ada rekening aktif"
            description="Tambahkan rekening bank, kas tunai, atau dompet platform di menu Konfigurasi sebelum mencatat pemindahan dana."
          />
        ) : (
          <div className="p-3 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-2.5">
            {activeAccounts.map((acc) => {
              const isFrom = fromId === String(acc.id);
              const isTo = toId === String(acc.id);
              const canPreviewDelta = numericAmount > 0 && !isSameAccountError;
              const projectedAfter = canPreviewDelta
                ? isFrom
                  ? acc.estimated_balance - numericAmount - numericFee
                  : isTo
                  ? acc.estimated_balance + numericAmount
                  : null
                : null;
              const typeLabel = ACCOUNT_TYPE_LABELS[acc.account_type] || acc.account_type;

              return (
                <div
                  key={acc.id}
                  className={cn(
                    "rounded-lg border p-2.5 flex flex-col justify-between gap-2 transition-colors min-w-0",
                    isFrom
                      ? "border-[color:var(--signal-unpaid-border)] signal-surface-unpaid-subtle"
                      : isTo
                      ? "border-[color:var(--signal-cleared-border)] bg-[var(--signal-cleared-soft)]/55"
                      : "border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)]"
                  )}
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-start justify-between gap-1.5">
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-[var(--ledger-ink)] truncate">
                          {acc.name}
                        </div>
                        <div className="text-[11px] text-[var(--ledger-muted)] truncate">
                          {acc.bank_name} · {typeLabel}
                          {acc.account_code ? ` · ${acc.account_code}` : ""}
                        </div>
                      </div>
                      {isFrom && (
                        <span className="shrink-0 text-[10px] font-bold px-1.5 py-0.5 rounded bg-[var(--signal-unpaid-soft)] text-[var(--signal-unpaid)] border border-[color:var(--signal-unpaid-border)]">
                          Asal
                        </span>
                      )}
                      {isTo && (
                        <span className="shrink-0 text-[10px] font-bold px-1.5 py-0.5 rounded bg-[var(--signal-cleared-soft)] text-[var(--brand-soft-ink)] border border-[color:var(--signal-cleared-border)]">
                          Tujuan
                        </span>
                      )}
                    </div>

                    <div
                      className={cn(
                        "text-sm sm:text-base font-bold font-mono-ledger tabular-nums",
                        acc.estimated_balance < 0
                          ? "text-[var(--signal-unpaid)]"
                          : "text-[var(--ledger-ink)]"
                      )}
                    >
                      {formatRupiah(acc.estimated_balance)}
                    </div>

                    {projectedAfter !== null && (
                      <div className="text-[11px] font-mono-ledger tabular-nums flex items-center gap-1 flex-wrap">
                        <span
                          className={cn(
                            "font-semibold",
                            isFrom ? "text-[var(--signal-unpaid)]" : "text-[var(--brand-soft-ink)]"
                          )}
                        >
                          {isFrom
                            ? `-${formatRupiah(numericAmount + numericFee)}`
                            : `+${formatRupiah(numericAmount)}`}
                        </span>
                        <ArrowRight className="w-3 h-3 text-[var(--ledger-muted)] shrink-0" />
                        <span className="font-bold text-[var(--ledger-ink)]">
                          {formatRupiah(projectedAfter)}
                        </span>
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-1.5 pt-1.5 border-t border-[color:var(--ledger-hairline)]">
                    <button
                      type="button"
                      aria-pressed={isFrom}
                      onClick={() => handleQuickPickRole(acc.id, "from")}
                      className={cn(
                        "min-h-[44px] sm:min-h-[28px] px-2 rounded-md border text-[11px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        isFrom
                          ? "bg-[var(--signal-unpaid-soft)] text-[var(--signal-unpaid)] border-[color:var(--signal-unpaid-border)]"
                          : "bg-[var(--ledger-surface)] text-[var(--ledger-muted)] border-[color:var(--ledger-hairline)] hover:text-[var(--ledger-ink)] hover:bg-[var(--ledger-recessed)]"
                      )}
                    >
                      {isFrom ? "Asal Dipilih" : "Jadi Asal"}
                    </button>
                    <button
                      type="button"
                      aria-pressed={isTo}
                      onClick={() => handleQuickPickRole(acc.id, "to")}
                      className={cn(
                        "min-h-[44px] sm:min-h-[28px] px-2 rounded-md border text-[11px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        isTo
                          ? "bg-[var(--signal-cleared-soft)] text-[var(--brand-soft-ink)] border-[color:var(--signal-cleared-border)]"
                          : "bg-[var(--ledger-surface)] text-[var(--ledger-muted)] border-[color:var(--ledger-hairline)] hover:text-[var(--ledger-ink)] hover:bg-[var(--ledger-recessed)]"
                      )}
                    >
                      {isTo ? "Tujuan Dipilih" : "Jadi Tujuan"}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Create Transfer Form */}
      <Card className="border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] shadow-none">
        <CardHeader className="pb-2.5 border-b border-[color:var(--ledger-hairline)]">
          <CardTitle className="text-sm font-bold text-[var(--ledger-ink)] flex items-center gap-2">
            <ArrowRightLeft className="w-4 h-4 text-[var(--signal-cleared)]" />
            <span>Catat Mutasi Pemindahan Dana</span>
          </CardTitle>
        </CardHeader>
        <CardContent className="pt-3.5 space-y-3.5">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {/* Waktu Transfer */}
            <div className="space-y-1">
              <Label htmlFor="tr-create-dt" className="text-xs font-semibold flex items-center gap-1">
                <Clock className="w-3.5 h-3.5 text-[var(--signal-talangan)]" />
                <span>Waktu Transfer *</span>
              </Label>
              <Input
                id="tr-create-dt"
                type="datetime-local"
                value={transferredAt}
                onChange={(e) => setTransferredAt(e.target.value)}
                className="min-h-[44px] sm:min-h-[38px] text-xs font-mono-ledger bg-[var(--ledger-surface)]"
              />
            </div>

            {/* Jenis Mutasi */}
            <div className="space-y-1">
              <Label htmlFor="tr-create-type" className="text-xs font-semibold">
                Jenis Mutasi *
              </Label>
              <select
                id="tr-create-type"
                className="w-full min-h-[44px] sm:min-h-[38px] rounded-md border border-input bg-[var(--ledger-surface)] px-3 text-xs font-medium text-[var(--ledger-ink)]"
                value={transferType}
                onChange={(e) => setTransferType(e.target.value as any)}
              >
                <option value="antar_rekening">Transfer Antar Rekening</option>
                <option value="setor_tunai">Setor Tunai Kasir ke Bank</option>
                <option value="pencairan_platform">Pencairan Dompet Platform</option>
              </select>
            </div>

            {/* Dari Rekening */}
            <div className="space-y-1">
              <Label htmlFor="tr-create-from" className="text-xs font-semibold flex items-center gap-1">
                <Building2 className="w-3.5 h-3.5 text-[var(--signal-unpaid)]" />
                <span>Dari Rekening *</span>
              </Label>
              <select
                id="tr-create-from"
                className="w-full min-h-[44px] sm:min-h-[38px] rounded-md border border-input bg-[var(--ledger-surface)] px-3 text-xs font-medium text-[var(--ledger-ink)]"
                value={fromId}
                onChange={(e) => setFromId(e.target.value)}
              >
                <option value="">-- Pilih Rekening Asal --</option>
                {activeAccounts.map((acc) => (
                  <option key={acc.id} value={String(acc.id)}>
                    {acc.name} ({formatRupiah(acc.estimated_balance)})
                  </option>
                ))}
              </select>
              {selectedFromAccount && (
                <div className="flex items-center justify-between gap-2 text-[11px] px-1 tabular-nums">
                  <span className="text-[var(--ledger-muted)]">Saldo saat ini</span>
                  <span
                    className={cn(
                      "font-mono-ledger font-bold",
                      selectedFromAccount.estimated_balance < 0
                        ? "text-[var(--signal-unpaid)]"
                        : "text-[var(--ledger-ink)]"
                    )}
                  >
                    {formatRupiah(selectedFromAccount.estimated_balance)}
                  </span>
                </div>
              )}
            </div>

            {/* Ke Rekening */}
            <div className="space-y-1">
              <Label htmlFor="tr-create-to" className="text-xs font-semibold flex items-center gap-1">
                <Building2 className="w-3.5 h-3.5 text-[var(--brand-accent-ink)]" />
                <span>Ke Rekening *</span>
              </Label>
              <select
                id="tr-create-to"
                className="w-full min-h-[44px] sm:min-h-[38px] rounded-md border border-input bg-[var(--ledger-surface)] px-3 text-xs font-medium text-[var(--ledger-ink)]"
                value={toId}
                onChange={(e) => setToId(e.target.value)}
              >
                <option value="">-- Pilih Rekening Tujuan --</option>
                {activeAccounts.map((acc) => (
                  <option key={acc.id} value={String(acc.id)}>
                    {acc.name} ({formatRupiah(acc.estimated_balance)})
                  </option>
                ))}
              </select>
              {selectedToAccount && (
                <div className="flex items-center justify-between gap-2 text-[11px] px-1 tabular-nums">
                  <span className="text-[var(--ledger-muted)]">Saldo saat ini</span>
                  <span
                    className={cn(
                      "font-mono-ledger font-bold",
                      selectedToAccount.estimated_balance < 0
                        ? "text-[var(--signal-unpaid)]"
                        : "text-[var(--ledger-ink)]"
                    )}
                  >
                    {formatRupiah(selectedToAccount.estimated_balance)}
                  </span>
                </div>
              )}
            </div>

            {/* Nominal */}
            <div className="space-y-1">
              <Label htmlFor="tr-create-amount" className="text-xs font-semibold">
                Nominal Transfer (Rp) *
              </Label>
              <Input
                id="tr-create-amount"
                type="number"
                min={1}
                placeholder="cth. 1000000"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className="min-h-[44px] sm:min-h-[38px] text-xs font-mono-ledger bg-[var(--ledger-surface)]"
              />
            </div>

            {/* Biaya Admin */}
            <div className="space-y-1">
              <Label htmlFor="tr-create-fee" className="text-xs font-semibold">
                Biaya Admin Bank (Rp)
              </Label>
              <Input
                id="tr-create-fee"
                type="number"
                min={0}
                placeholder="0"
                value={adminFee}
                onChange={(e) => setAdminFee(e.target.value)}
                className="min-h-[44px] sm:min-h-[38px] text-xs font-mono-ledger bg-[var(--ledger-surface)]"
              />
            </div>

            {/* Oleh Siapa */}
            <div className="space-y-1">
              <Label htmlFor="tr-create-actor" className="text-xs font-semibold flex items-center gap-1">
                <UserCheck className="w-3.5 h-3.5 text-[var(--signal-talangan)]" />
                <span>Oleh Siapa *</span>
              </Label>
              <Input
                id="tr-create-actor"
                type="text"
                placeholder="Nama pelaksana transfer"
                value={transferredBy}
                onChange={(e) => setTransferredBy(e.target.value)}
                maxLength={120}
                className="min-h-[44px] sm:min-h-[38px] text-xs bg-[var(--ledger-surface)]"
              />
            </div>

            {/* No Referensi */}
            <div className="space-y-1">
              <Label htmlFor="tr-create-ref" className="text-xs font-semibold">
                No. Referensi (Opsional)
              </Label>
              <Input
                id="tr-create-ref"
                type="text"
                placeholder="Mis. TRF / BI-FAST"
                value={referenceNo}
                onChange={(e) => setReferenceNo(e.target.value)}
                maxLength={80}
                className="min-h-[44px] sm:min-h-[38px] text-xs font-mono-ledger bg-[var(--ledger-surface)]"
              />
            </div>
          </div>

          {isSameAccountError && (
            <div
              role="alert"
              className="rounded-lg border border-rose-300 bg-rose-50 dark:bg-rose-950/40 px-3 py-2 text-xs text-rose-700 dark:text-rose-200 flex items-center gap-2"
            >
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>Rekening asal dan rekening tujuan tidak boleh sama.</span>
            </div>
          )}

          {/* Live Account Balances & Projected Impact Preview */}
          {(selectedFromAccount || selectedToAccount) && (
            <div className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-recessed)]/65 p-3 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-[var(--ledger-ink)]">
                  Saldo Masing-Masing Rekening Saat Transfer
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleSwapAccounts}
                  disabled={!fromId && !toId}
                  className="min-h-[44px] sm:min-h-[28px] px-2.5 text-[11px] font-semibold gap-1.5 border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-[var(--ledger-ink)] hover:bg-[var(--ledger-recessed)] ledger-press"
                >
                  <ArrowLeftRight className="w-3.5 h-3.5 text-[var(--signal-transfer)]" />
                  <span>Tukar Arah</span>
                </Button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <AccountBalanceImpactCard
                  role="from"
                  account={selectedFromAccount}
                  emptyPlaceholder="Pilih rekening asal terlebih dahulu"
                  currentBalance={selectedFromAccount?.estimated_balance ?? 0}
                  projectedBalance={
                    selectedFromAccount && numericAmount > 0 && !isSameAccountError
                      ? selectedFromAccount.estimated_balance - numericAmount - numericFee
                      : null
                  }
                  deltaAmount={numericAmount}
                  adminFee={numericFee}
                />
                <AccountBalanceImpactCard
                  role="to"
                  account={selectedToAccount}
                  emptyPlaceholder="Pilih rekening tujuan terlebih dahulu"
                  currentBalance={selectedToAccount?.estimated_balance ?? 0}
                  projectedBalance={
                    selectedToAccount && numericAmount > 0 && !isSameAccountError
                      ? selectedToAccount.estimated_balance + numericAmount
                      : null
                  }
                  deltaAmount={numericAmount}
                />
              </div>
            </div>
          )}

          {/* Bukti Transfer + Catatan + Submit Row */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-start">
            {/* Bukti Transfer */}
            <div className="lg:col-span-5 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label className="text-xs font-semibold flex items-center gap-1.5">
                  <FileImage className="w-3.5 h-3.5 text-[var(--signal-cleared)]" />
                  <span>Bukti Transfer (Opsional)</span>
                </Label>
                <button
                  type="button"
                  onClick={() => setShowCreateUrlInput((p) => !p)}
                  className="text-[11px] font-medium text-[var(--signal-talangan)] hover:underline inline-flex items-center gap-1"
                >
                  <Link2 className="w-3 h-3" />
                  <span>{showCreateUrlInput ? "Sembunyikan tautan" : "Input tautan"}</span>
                </button>
              </div>
              <input
                ref={createFileInputRef}
                type="file"
                accept="image/*,.pdf"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) handleUploadProof(file, "create");
                }}
                className="hidden"
              />
              {!proofUrl ? (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => createFileInputRef.current?.click()}
                  disabled={isUploadingCreateProof}
                  className="w-full min-h-[44px] sm:min-h-[38px] border-dashed border-[color:var(--ledger-hairline)] bg-[var(--ledger-recessed)] text-xs font-semibold gap-2"
                >
                  {isUploadingCreateProof ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Mengunggah bukti...</span>
                    </>
                  ) : (
                    <>
                      <UploadCloud className="w-4 h-4 text-[var(--signal-cleared)]" />
                      <span>Unggah Foto Bukti / PDF</span>
                    </>
                  )}
                </Button>
              ) : (
                <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border border-emerald-300 bg-emerald-50/70 dark:bg-emerald-950/30 text-xs">
                  <button
                    type="button"
                    onClick={() =>
                      setPreviewProof({
                        url: proofUrl,
                        name: proofName,
                        title: "Pratinjau Bukti Transfer Baru",
                      })
                    }
                    className="flex items-center gap-2 min-w-0 font-semibold text-emerald-800 dark:text-emerald-200 underline truncate"
                  >
                    {isPdfProof(proofUrl, proofName) ? (
                      <FileText className="w-4 h-4 shrink-0 text-rose-600" />
                    ) : (
                      <FileImage className="w-4 h-4 shrink-0" />
                    )}
                    <span className="truncate">{proofName || "Bukti terlampir"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setProofUrl("");
                      setProofName("");
                    }}
                    aria-label="Hapus lampiran bukti"
                    className="text-rose-600 hover:text-rose-700 p-1"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {showCreateUrlInput && (
                <Input
                  type="url"
                  placeholder="https://... atau /api/v1/transfer-proofs/..."
                  value={proofUrl}
                  onChange={(e) => {
                    setProofUrl(e.target.value);
                    if (!proofName) setProofName("Tautan Bukti Transfer");
                  }}
                  className="min-h-[38px] text-xs font-mono-ledger"
                />
              )}
            </div>

            {/* Catatan + Tombol Catat */}
            <div className="lg:col-span-7 flex flex-col sm:flex-row gap-2.5 sm:items-end pt-0 lg:pt-[22px]">
              <div className="flex-1">
                <Input
                  aria-label="Catatan pemindahan dana"
                  placeholder="Catatan mutasi (cth. Transfer saldo ke BCA operasional)"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  className="min-h-[44px] sm:min-h-[38px] text-xs bg-[var(--ledger-surface)]"
                />
              </div>
              <Button
                type="button"
                className="min-h-[44px] sm:min-h-[38px] px-4 gap-1.5 bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-xs shrink-0 ledger-press"
                disabled={
                  !fromId ||
                  !toId ||
                  isSameAccountError ||
                  !(Number(amount) > 0) ||
                  !transferredBy.trim() ||
                  createMutation.isPending ||
                  isUploadingCreateProof
                }
                onClick={() => createMutation.mutate()}
              >
                {createMutation.isPending ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Plus className="w-4 h-4" />
                )}
                <span>Catat Mutasi &amp; Sync Cashflow</span>
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Transfer List & Filter Card */}
      <Card className="border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] shadow-none overflow-hidden">
        <div className="p-3 border-b border-[color:var(--ledger-hairline)] ledger-recessed-subtle flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="flex items-center gap-2 text-xs font-bold text-[var(--ledger-ink)]">
            <Wallet className="w-4 h-4 text-[var(--signal-cleared)]" />
            <span>Riwayat Pemindahan Dana ({filteredTransfers.length})</span>
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[var(--ledger-muted)] absolute left-2.5 top-3 sm:top-2.5" />
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Cari rekening, pelaku, ref..."
                className="pl-8 min-h-[40px] sm:min-h-[34px] text-xs bg-[var(--ledger-surface)] w-full sm:w-56"
              />
            </div>
            <select
              aria-label="Filter jenis mutasi"
              value={filterType}
              onChange={(e) => setFilterType(e.target.value)}
              className="min-h-[40px] sm:min-h-[34px] rounded-md border border-input bg-[var(--ledger-surface)] px-2.5 text-xs text-[var(--ledger-ink)]"
            >
              <option value="all">Semua Jenis</option>
              <option value="antar_rekening">Transfer Antar Rekening</option>
              <option value="setor_tunai">Setor Tunai Kasir</option>
              <option value="pencairan_platform">Pencairan Platform</option>
            </select>
          </div>
        </div>

        {isLoading ? (
          <div className="py-10 flex items-center justify-center gap-2 text-xs text-[var(--ledger-muted)]">
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>Memuat riwayat pemindahan dana...</span>
          </div>
        ) : isError ? (
          <LedgerStateBlock
            variant="error"
            title="Gagal memuat riwayat transfer"
            description="Terjadi kendala saat mengambil daftar mutasi antar rekening."
            actions={
              <Button variant="outline" size="sm" onClick={() => refetch()}>
                Coba Lagi
              </Button>
            }
          />
        ) : filteredTransfers.length === 0 ? (
          <LedgerStateBlock
            variant="empty"
            icon={<ArrowRightLeft className="w-7 h-7" />}
            title="Belum ada catatan pemindahan dana"
            description="Mutasi setor tunai, pencairan marketplace, atau transfer antar rekening akan tampil di sini."
          />
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden md:block">
              <DataTable
                columns={transferColumns}
                data={filteredTransfers}
                getRowId={(row) => String(row.id)}
                defaultPageSize={10}
                containerClassName="border-0 rounded-none shadow-none"
              />
            </div>

            {/* Mobile Card List (>=44px tap targets) */}
            <div className="md:hidden divide-y divide-[color:var(--ledger-hairline)]">
              {filteredTransfers.map((t) => (
                <div key={t.id} className="p-3.5 space-y-2 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <div className="space-y-1 min-w-0">
                      <Badge variant="outline" className="text-[10px]">
                        {TRANSFER_TYPE_LABELS[t.transfer_type] || t.transfer_type}
                      </Badge>
                      <div className="font-semibold text-[var(--ledger-ink)] flex items-center gap-1 flex-wrap">
                        <span className="text-rose-700 dark:text-rose-300">
                          {t.from_account_name}
                        </span>
                        <ArrowRight className="w-3 h-3 text-[var(--ledger-muted)]" />
                        <span className="text-emerald-700 dark:text-emerald-300">
                          {t.to_account_name}
                        </span>
                      </div>
                      <div className="text-[11px] text-[var(--ledger-muted)] font-mono-ledger tabular-nums">
                        {formatDateTimeId(t.transferred_at || t.transfer_date)}
                        {t.transferred_by ? ` · Oleh ${t.transferred_by}` : ""}
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      <div className="font-bold text-sm text-[var(--ledger-ink)] tabular-nums">
                        {formatRupiah(t.amount)}
                      </div>
                      {t.admin_fee > 0 && (
                        <div className="text-[10px] text-[var(--ledger-muted)] tabular-nums">
                          Admin {formatRupiah(t.admin_fee)}
                        </div>
                      )}
                    </div>
                  </div>

                  {t.notes && (
                    <p className="text-[11px] text-[var(--ledger-muted)]">{t.notes}</p>
                  )}

                  <div className="flex items-center justify-between gap-2 pt-1 flex-wrap">
                    <div className="flex items-center gap-2">
                      {t.proof_url && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            setPreviewProof({
                              url: t.proof_url!,
                              name: t.proof_name,
                              title: `Bukti Transfer #${t.id}`,
                            })
                          }
                          className="min-h-[44px] px-3 text-xs font-semibold text-[var(--signal-cleared)] gap-1"
                        >
                          <FileImage className="w-3.5 h-3.5" />
                          <span>Bukti</span>
                        </Button>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 ml-auto">
                      <Button
                        type="button"
                        size="icon"
                        variant="outline"
                        onClick={() => setInspectingLogsTransfer(t)}
                        className="min-h-[44px] min-w-[44px]"
                        aria-label={`Log mutasi #${t.id}`}
                      >
                        <History className="w-4 h-4" />
                      </Button>
                      <Button
                        type="button"
                        size="icon"
                        variant="outline"
                        onClick={() => openEditModal(t)}
                        className="min-h-[44px] min-w-[44px]"
                        aria-label={`Edit mutasi #${t.id}`}
                      >
                        <Edit2 className="w-4 h-4" />
                      </Button>
                      {isAdmin && (
                        <Button
                          type="button"
                          size="icon"
                          variant="outline"
                          onClick={() => setConfirmDeleteTransfer(t)}
                          className="min-h-[44px] min-w-[44px] text-rose-600"
                          aria-label={`Hapus mutasi #${t.id}`}
                        >
                          <Trash2 className="w-4 h-4" />
                        </Button>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </Card>

      {/* Edit Transfer Modal */}
      {editingTransfer && editForm && (
        <Dialog
          open={Boolean(editingTransfer)}
          onOpenChange={(open) => {
            if (!open) {
              setEditingTransfer(null);
              setEditForm(null);
            }
          }}
        >
          <DialogContent className="sm:max-w-xl max-h-[92vh] overflow-y-auto bg-[var(--ledger-surface)] border-[color:var(--ledger-hairline)]">
            <DialogHeader>
              <DialogTitle className="text-base font-bold text-[var(--ledger-ink)]">
                Edit Mutasi Pemindahan Dana #{editingTransfer.id}
              </DialogTitle>
              <DialogDescription className="text-xs text-[var(--ledger-muted)]">
                Seluruh perubahan nilai akan langsung memperbarui Cashflow, Saldo Rekening, dan tercatat ke Log Audit.
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-3 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label htmlFor="tr-edit-dt" className="text-xs font-semibold">
                    Waktu Transfer *
                  </Label>
                  <Input
                    id="tr-edit-dt"
                    type="datetime-local"
                    value={editForm.transferredAt}
                    onChange={(e) =>
                      setEditForm({ ...editForm, transferredAt: e.target.value })
                    }
                    className="min-h-[44px] sm:min-h-[38px] text-xs font-mono-ledger"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="tr-edit-type" className="text-xs font-semibold">
                    Jenis Mutasi
                  </Label>
                  <select
                    id="tr-edit-type"
                    value={editForm.transferType}
                    onChange={(e) =>
                      setEditForm({ ...editForm, transferType: e.target.value as any })
                    }
                    className="w-full min-h-[44px] sm:min-h-[38px] rounded-md border border-input bg-[var(--ledger-surface)] px-3 text-xs"
                  >
                    <option value="antar_rekening">Transfer Antar Rekening</option>
                    <option value="setor_tunai">Setor Tunai Kasir ke Bank</option>
                    <option value="pencairan_platform">Pencairan Dompet Platform</option>
                  </select>
                </div>

                <div className="space-y-1">
                  <Label htmlFor="tr-edit-from" className="text-xs font-semibold">
                    Dari Rekening *
                  </Label>
                  <select
                    id="tr-edit-from"
                    value={editForm.fromId}
                    onChange={(e) => setEditForm({ ...editForm, fromId: e.target.value })}
                    className="w-full min-h-[44px] sm:min-h-[38px] rounded-md border border-input bg-[var(--ledger-surface)] px-3 text-xs text-[var(--ledger-ink)]"
                  >
                    {editSelectableAccounts.map((acc) => (
                      <option key={acc.id} value={String(acc.id)}>
                        {acc.name} ({formatRupiah(acc.estimated_balance)})
                      </option>
                    ))}
                  </select>
                  {editFromAccount && (
                    <div className="flex items-center justify-between gap-2 text-[11px] px-1 tabular-nums">
                      <span className="text-[var(--ledger-muted)]">Saldo tercatat</span>
                      <span className="font-mono-ledger font-bold text-[var(--ledger-ink)]">
                        {formatRupiah(editFromAccount.estimated_balance)}
                      </span>
                    </div>
                  )}
                </div>

                <div className="space-y-1">
                  <Label htmlFor="tr-edit-to" className="text-xs font-semibold">
                    Ke Rekening *
                  </Label>
                  <select
                    id="tr-edit-to"
                    value={editForm.toId}
                    onChange={(e) => setEditForm({ ...editForm, toId: e.target.value })}
                    className="w-full min-h-[44px] sm:min-h-[38px] rounded-md border border-input bg-[var(--ledger-surface)] px-3 text-xs text-[var(--ledger-ink)]"
                  >
                    {editSelectableAccounts.map((acc) => (
                      <option key={acc.id} value={String(acc.id)}>
                        {acc.name} ({formatRupiah(acc.estimated_balance)})
                      </option>
                    ))}
                  </select>
                  {editToAccount && (
                    <div className="flex items-center justify-between gap-2 text-[11px] px-1 tabular-nums">
                      <span className="text-[var(--ledger-muted)]">Saldo tercatat</span>
                      <span className="font-mono-ledger font-bold text-[var(--ledger-ink)]">
                        {formatRupiah(editToAccount.estimated_balance)}
                      </span>
                    </div>
                  )}
                </div>

                <div className="space-y-1">
                  <Label htmlFor="tr-edit-amount" className="text-xs font-semibold">
                    Nominal (Rp) *
                  </Label>
                  <Input
                    id="tr-edit-amount"
                    type="number"
                    min={1}
                    value={editForm.amount}
                    onChange={(e) => setEditForm({ ...editForm, amount: e.target.value })}
                    className="min-h-[44px] sm:min-h-[38px] text-xs font-mono-ledger"
                  />
                </div>

                <div className="space-y-1">
                  <Label htmlFor="tr-edit-fee" className="text-xs font-semibold">
                    Biaya Admin (Rp)
                  </Label>
                  <Input
                    id="tr-edit-fee"
                    type="number"
                    min={0}
                    value={editForm.adminFee}
                    onChange={(e) => setEditForm({ ...editForm, adminFee: e.target.value })}
                    className="min-h-[44px] sm:min-h-[38px] text-xs font-mono-ledger"
                  />
                </div>

                <div className="space-y-1">
                  <Label htmlFor="tr-edit-actor" className="text-xs font-semibold">
                    Oleh Siapa *
                  </Label>
                  <Input
                    id="tr-edit-actor"
                    type="text"
                    value={editForm.transferredBy}
                    onChange={(e) =>
                      setEditForm({ ...editForm, transferredBy: e.target.value })
                    }
                    className="min-h-[44px] sm:min-h-[38px] text-xs"
                  />
                </div>

                <div className="space-y-1">
                  <Label htmlFor="tr-edit-ref" className="text-xs font-semibold">
                    No. Referensi
                  </Label>
                  <Input
                    id="tr-edit-ref"
                    type="text"
                    value={editForm.referenceNo}
                    onChange={(e) =>
                      setEditForm({ ...editForm, referenceNo: e.target.value })
                    }
                    className="min-h-[44px] sm:min-h-[38px] text-xs font-mono-ledger"
                  />
                </div>
              </div>

              {/* Edit Proof Upload */}
              <div className="space-y-1.5 rounded-lg border border-[color:var(--ledger-hairline)] p-3">
                <div className="flex items-center justify-between gap-2">
                  <Label className="text-xs font-semibold">Bukti Transfer</Label>
                  <button
                    type="button"
                    onClick={() =>
                      setEditForm({ ...editForm, showUrlInput: !editForm.showUrlInput })
                    }
                    className="text-[11px] font-medium text-[var(--signal-talangan)] hover:underline"
                  >
                    {editForm.showUrlInput ? "Sembunyikan tautan" : "Atau tempel tautan"}
                  </button>
                </div>
                <input
                  ref={editFileInputRef}
                  type="file"
                  accept="image/*,.pdf"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) handleUploadProof(file, "edit");
                  }}
                  className="hidden"
                />
                {!editForm.proofUrl ? (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => editFileInputRef.current?.click()}
                    disabled={isUploadingEditProof}
                    className="w-full min-h-[40px] border-dashed text-xs gap-2"
                  >
                    {isUploadingEditProof ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Mengunggah bukti...</span>
                      </>
                    ) : (
                      <>
                        <UploadCloud className="w-4 h-4" />
                        <span>Pilih Foto Bukti / PDF</span>
                      </>
                    )}
                  </Button>
                ) : (
                  <div className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg border border-emerald-300 bg-emerald-50/70">
                    <a
                      href={editForm.proofUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-800 underline truncate"
                    >
                      <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">{editForm.proofName || "Lihat Bukti"}</span>
                    </a>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => editFileInputRef.current?.click()}
                        className="text-[11px] underline text-[var(--ledger-muted)]"
                      >
                        Ganti
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setEditForm({ ...editForm, proofUrl: "", proofName: "" })
                        }
                        className="text-rose-600"
                        aria-label="Hapus bukti"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                )}
                {editForm.showUrlInput && (
                  <Input
                    type="url"
                    placeholder="https://..."
                    value={editForm.proofUrl}
                    onChange={(e) =>
                      setEditForm({ ...editForm, proofUrl: e.target.value })
                    }
                    className="min-h-[38px] text-xs font-mono-ledger"
                  />
                )}
              </div>

              <div className="space-y-1">
                <Label htmlFor="tr-edit-notes" className="text-xs font-semibold">
                  Catatan
                </Label>
                <Textarea
                  id="tr-edit-notes"
                  rows={2}
                  value={editForm.notes}
                  onChange={(e) => setEditForm({ ...editForm, notes: e.target.value })}
                  className="text-xs resize-none"
                />
              </div>

              {(editFromAccount || editToAccount) && (
                <div className="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-recessed)]/65 p-3 space-y-2">
                  <div className="text-xs font-bold text-[var(--ledger-ink)]">
                    Saldo Masing-Masing Rekening (Saat Ini &amp; Proyeksi Simpan)
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <AccountBalanceImpactCard
                      role="from"
                      account={editFromAccount}
                      emptyPlaceholder="Pilih rekening asal"
                      currentBalance={editFromAccount?.estimated_balance ?? 0}
                      projectedBalance={editProjectedFrom}
                      deltaAmount={editNumericAmount}
                      adminFee={editNumericFee}
                      currentLabel="Saldo tercatat"
                      projectedLabel="Setelah simpan"
                    />
                    <AccountBalanceImpactCard
                      role="to"
                      account={editToAccount}
                      emptyPlaceholder="Pilih rekening tujuan"
                      currentBalance={editToAccount?.estimated_balance ?? 0}
                      projectedBalance={editProjectedTo}
                      deltaAmount={editNumericAmount}
                      currentLabel="Saldo tercatat"
                      projectedLabel="Setelah simpan"
                    />
                  </div>
                </div>
              )}

              {isEditSameAccountError && (
                <div
                  role="alert"
                  className="rounded-lg border border-[color:var(--signal-unpaid-border)] bg-[var(--signal-unpaid-soft)] px-3 py-2 text-xs text-[var(--signal-unpaid)] font-medium flex items-center gap-2"
                >
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>Rekening asal dan tujuan tidak boleh sama.</span>
                </div>
              )}
            </div>

            <DialogFooter className="gap-2 pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setEditingTransfer(null);
                  setEditForm(null);
                }}
                className="min-h-[40px] text-xs"
              >
                Batal
              </Button>
              <Button
                type="button"
                disabled={
                  !editForm.fromId ||
                  !editForm.toId ||
                  editForm.fromId === editForm.toId ||
                  !(Number(editForm.amount) > 0) ||
                  !editForm.transferredBy.trim() ||
                  updateMutation.isPending ||
                  isUploadingEditProof
                }
                onClick={() => updateMutation.mutate()}
                className="min-h-[40px] bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold"
              >
                {updateMutation.isPending ? "Menyimpan..." : "Simpan Perubahan"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {/* Single Transfer Audit Logs Modal */}
      {inspectingLogsTransfer && (
        <Dialog
          open={Boolean(inspectingLogsTransfer)}
          onOpenChange={(open) => {
            if (!open) setInspectingLogsTransfer(null);
          }}
        >
          <DialogContent className="sm:max-w-lg max-h-[85vh] overflow-y-auto bg-[var(--ledger-surface)] border-[color:var(--ledger-hairline)]">
            <DialogHeader>
              <DialogTitle className="text-base font-bold text-[var(--ledger-ink)] flex items-center gap-2">
                <History className="w-4 h-4 text-[var(--signal-talangan)]" />
                <span>Log Perubahan Mutasi #{inspectingLogsTransfer.id}</span>
              </DialogTitle>
              <DialogDescription className="text-xs text-[var(--ledger-muted)]">
                {inspectingLogsTransfer.from_account_name} -&gt; {inspectingLogsTransfer.to_account_name} ({formatRupiah(inspectingLogsTransfer.amount)})
              </DialogDescription>
            </DialogHeader>

            {isLoadingSingleLogs ? (
              <div className="py-8 text-center text-xs text-[var(--ledger-muted)]">
                Memuat log perubahan...
              </div>
            ) : singleTransferLogs.length === 0 ? (
              <div className="py-8 text-center text-xs text-[var(--ledger-muted)] border border-dashed rounded-xl">
                Belum ada riwayat perubahan log tercatat untuk mutasi ini.
              </div>
            ) : (
              <div className="space-y-2">
                {singleTransferLogs.map((log) => {
                  let parsed: any = null;
                  try {
                    parsed = log.details ? JSON.parse(log.details) : null;
                  } catch {}
                  return (
                    <div
                      key={log.id}
                      className="rounded-xl border border-[color:var(--ledger-hairline)] p-3 text-xs space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <Badge variant="outline" className="text-[10px] font-bold">
                          {log.action}
                        </Badge>
                        <span className="text-[11px] text-[var(--ledger-muted)] tabular-nums">
                          {formatDateTimeId(log.created_at)}
                        </span>
                      </div>
                      <div className="text-[11px] text-[var(--ledger-muted)]">
                        Pelaksana: <strong className="text-[var(--ledger-ink)]">{log.actor}</strong>
                      </div>
                      {parsed?.changes && Object.keys(parsed.changes).length > 0 && (
                        <div className="pt-1 border-t border-[color:var(--ledger-hairline)] space-y-1">
                          {Object.entries(parsed.changes).map(([field, diff]: [string, any]) => (
                            <div
                              key={field}
                              className="flex items-center gap-1.5 flex-wrap text-[11px] bg-[var(--ledger-recessed)] px-2 py-1 rounded"
                            >
                              <span className="font-semibold">{formatTransferLogField(field)}:</span>
                              <span className="line-through text-[var(--ledger-muted)]">
                                {formatTransferLogValue(field, diff.old)}
                              </span>
                              <ArrowRight className="w-3 h-3 shrink-0" />
                              <span className="font-bold">
                                {formatTransferLogValue(field, diff.new)}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setInspectingLogsTransfer(null)}
                className="text-xs"
              >
                Tutup
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {/* Proof Preview & Delete Confirmation */}
      <TransferProofPreviewDialog
        open={Boolean(previewProof)}
        onOpenChange={(open) => {
          if (!open) setPreviewProof(null);
        }}
        url={previewProof?.url}
        fileName={previewProof?.name}
        title={previewProof?.title}
      />

      <LedgerConfirmDialog
        open={Boolean(confirmDeleteTransfer)}
        onOpenChange={(open) => {
          if (!open) setConfirmDeleteTransfer(null);
        }}
        title="Hapus Catatan Pemindahan Dana?"
        description={
          confirmDeleteTransfer
            ? `Menghapus transfer ${confirmDeleteTransfer.from_account_name} ke ${confirmDeleteTransfer.to_account_name} senilai ${formatRupiah(confirmDeleteTransfer.amount)} akan mengembalikan saldo kedua rekening dan mencatat aksi hapus di Log Audit.`
            : ""
        }
        confirmLabel="Ya, Hapus Mutasi"
        confirmVariant="destructive"
        isPending={deleteMutation.isPending}
        onConfirm={() => {
          if (confirmDeleteTransfer) deleteMutation.mutate(confirmDeleteTransfer.id);
        }}
      />
    </div>
  );
};
