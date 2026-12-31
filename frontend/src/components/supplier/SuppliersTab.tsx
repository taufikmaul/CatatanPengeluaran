import React, { useEffect, useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  DirtyCloseConfirmDialog,
  useDirtyCloseConfirm,
} from "@/components/common/DirtyCloseGuard";
import {
  getSuppliers,
  createSupplier,
  updateSupplier,
  deleteSupplier,
  syncSupplierExpenses,
  migrateLegacyOngkir,
  downloadSupplierCsvTemplate,
  bulkCreateSuppliers,
  importSuppliersCsv,
} from "@/lib/api";
import {
  BulkRowImportDialog,
  type BulkRowColumn,
} from "@/components/common/BulkRowImportDialog";
import { CsvTemplateImportDialog } from "@/components/common/CsvTemplateImportDialog";
import { Table2, FileSpreadsheet } from "lucide-react";
import { Supplier, SupplierFormData } from "@/types";
import { cn } from "@/lib/utils";
import { formatRupiah, formatDateId } from "@/lib/formatters";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardAction,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { DataTable } from "@/components/common/DataTable";
import { SearchMinCharHint } from "@/components/common/HighlightText";
import { getEffectiveSearchQuery } from "@/lib/searchHighlight";
import {
  LedgerMetricStrip,
  LedgerStateBlock,
  LedgerStatusTabs,
} from "@/components/common/LedgerPrimitives";
import {
  dataGridFeatures,
  type DataGridFeatures,
} from "@/components/reui/data-grid/data-grid";
import { DataGridColumnHeader } from "@/components/reui/data-grid/data-grid-column-header";
import { Filters } from "@/components/reui/filters/filters";
import type { FilterField, FilterQuery, FilterNode } from "@/components/reui/filters/filters-types";
import { createFilterQuery, createFilterRule, isFilterRule } from "@/components/reui/filters/filters-query";
import { ColumnDef, useTable, PaginationState } from "@tanstack/react-table";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuLabel,
} from "@/components/ui/dropdown-menu";
import {
  Store,
  Plus,
  Search,
  RefreshCw,
  Edit3,
  Trash2,
  GitMerge,
  Phone,
  MapPin,
  ChevronLeft,
  ChevronRight,
  ChevronRight as ArrowDetail,
  ShieldAlert,
  ArrowUpDown,
  FileCheck,
  CreditCard,
  AlertCircle,
  Truck,
  ChevronDown,
  Wrench,
  MoreHorizontal,
  SlidersHorizontal,
} from "lucide-react";
import { toast } from "sonner";
import { AuditSupplierDuplicatesModal } from "./AuditSupplierDuplicatesModal";

interface SuppliersTabProps {
  onSelectSupplier: (supplierId: number) => void;
  canDelete: boolean;
}

export const SuppliersTab: React.FC<SuppliersTabProps> = ({
  onSelectSupplier,
  canDelete,
}) => {
  const queryClient = useQueryClient();

  // Search & Filter state
  const [search, setSearch] = useState("");
  const [supplierTypeFilter, setSupplierTypeFilter] = useState<"all" | "toko" | "kurir">("all");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [unpaidFilter, setUnpaidFilter] = useState<string>("all");
  const [sortBy, setSortBy] = useState<string>("total_spent");
  const [sortOrder, setSortOrder] = useState<string>("desc");
  const [page, setPage] = useState(1);
  const [perPage, setPerPage] = useState(20);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);

  // Modal Dialogs
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [isEditOpen, setIsEditOpen] = useState(false);
  const [editingSupplier, setEditingSupplier] = useState<Supplier | null>(null);
  const [isAuditModalOpen, setIsAuditModalOpen] = useState(false);
  const [isBulkFormOpen, setIsBulkFormOpen] = useState(false);
  const [isCsvImportOpen, setIsCsvImportOpen] = useState(false);

  type BulkSupplierRow = {
    name: string;
    supplier_type: "toko" | "kurir";
    courier_category: string;
    is_subscribed: boolean;
    phone: string;
    address: string;
    aliases: string;
    notes: string;
    is_active: boolean;
  };

  const supplierBulkColumns: BulkRowColumn<BulkSupplierRow>[] = [
    { key: "name", label: "Nama Toko / Kurir *", type: "text", required: true, placeholder: "Toko Bahan Jaya / Lalamove", widthClass: "min-w-[180px]" },
    {
      key: "supplier_type",
      label: "Tipe",
      type: "select",
      widthClass: "min-w-[130px]",
      options: [
        { value: "toko", label: "Toko / Vendor" },
        { value: "kurir", label: "Kurir" },
      ],
    },
    {
      key: "courier_category",
      label: "Kategori Kurir",
      type: "select",
      widthClass: "min-w-[140px]",
      options: [
        { value: "", label: "-" },
        { value: "Instan / Same Day", label: "Instan / Same Day" },
        { value: "Ekspedisi Reguler", label: "Ekspedisi Reguler" },
        { value: "Kurir Langganan", label: "Kurir Langganan" },
        { value: "Lainnya", label: "Lainnya" },
      ],
    },
    { key: "is_subscribed", label: "Langganan", type: "checkbox", widthClass: "w-[85px]" },
    { key: "phone", label: "No. Telp / WA", type: "text", placeholder: "08...", widthClass: "min-w-[130px]" },
    { key: "address", label: "Alamat", type: "text", placeholder: "Jl. ...", widthClass: "min-w-[160px]" },
    { key: "aliases", label: "Alias", type: "text", placeholder: "nama lain1, nama lain2", widthClass: "min-w-[150px]" },
    { key: "notes", label: "Catatan", type: "text", placeholder: "Opsional", widthClass: "min-w-[140px]" },
    { key: "is_active", label: "Aktif", type: "checkbox", widthClass: "w-[70px]" },
  ];

  const createEmptySupplierRow = (): BulkSupplierRow => ({
    name: "",
    supplier_type: supplierTypeFilter === "kurir" ? "kurir" : "toko",
    courier_category: supplierTypeFilter === "kurir" ? "Kurir Langganan" : "",
    is_subscribed: false,
    phone: "",
    address: "",
    aliases: "",
    notes: "",
    is_active: true,
  });

  const bulkFormMutation = useMutation({
    mutationFn: ({ rows, updateExisting }: { rows: BulkSupplierRow[]; updateExisting: boolean }) =>
      bulkCreateSuppliers(
        rows.map((r) => ({
          name: r.name.trim(),
          supplier_type: r.supplier_type,
          courier_category: r.courier_category || undefined,
          is_subscribed: Boolean(r.is_subscribed),
          phone: r.phone.trim(),
          address: r.address.trim(),
          aliases: r.aliases.trim(),
          notes: r.notes.trim(),
          is_active: Boolean(r.is_active),
        })),
        updateExisting
      ),
    onSuccess: (res) => {
      toast.success(res.message || `${res.added} ditambahkan, ${res.updated} diperbarui.`);
      setIsBulkFormOpen(false);
      queryClient.invalidateQueries({ queryKey: ["suppliers"] });
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.detail || "Gagal menyimpan supplier masal.");
    },
  });

  const csvImportMutation = useMutation({
    mutationFn: ({ file, updateExisting }: { file: File; updateExisting: boolean }) =>
      importSuppliersCsv(file, updateExisting),
    onSuccess: (res) => {
      toast.success(res.message || `${res.added} ditambahkan, ${res.updated} diperbarui.`);
      setIsCsvImportOpen(false);
      queryClient.invalidateQueries({ queryKey: ["suppliers"] });
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.detail || "Gagal mengimpor CSV supplier.");
    },
  });

  // Form State
  const [formName, setFormName] = useState("");
  const [formPhone, setFormPhone] = useState("");
  const [formAddress, setFormAddress] = useState("");
  const [formAliases, setFormAliases] = useState("");
  const [formNotes, setFormNotes] = useState("");
  const [formSupplierType, setFormSupplierType] = useState<"toko" | "kurir">("toko");
  const [formCourierCategory, setFormCourierCategory] = useState("Langganan");
  const [formIsSubscribed, setFormIsSubscribed] = useState(false);
  const [formIsActive, setFormIsActive] = useState(true);
  const [initialAddSnapshot, setInitialAddSnapshot] = useState<string | null>(null);
  const [initialEditSnapshot, setInitialEditSnapshot] = useState<string | null>(null);

  const currentSupplierFormSnapshot = JSON.stringify({
    formName,
    formPhone,
    formAddress,
    formAliases,
    formNotes,
    formSupplierType,
    formCourierCategory,
    formIsSubscribed,
    formIsActive,
  });

  useEffect(() => {
    if (!isAddOpen) {
      setInitialAddSnapshot(null);
      return;
    }
    const timer = window.setTimeout(() => {
      setInitialAddSnapshot((prev) => prev ?? currentSupplierFormSnapshot);
    }, 40);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAddOpen]);

  useEffect(() => {
    if (!isEditOpen) {
      setInitialEditSnapshot(null);
      return;
    }
    const timer = window.setTimeout(() => {
      setInitialEditSnapshot((prev) => prev ?? currentSupplierFormSnapshot);
    }, 40);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isEditOpen, editingSupplier]);

  const addSupCloseGuard = useDirtyCloseConfirm(
    Boolean(isAddOpen && initialAddSnapshot !== null && currentSupplierFormSnapshot !== initialAddSnapshot),
    () => setIsAddOpen(false)
  );
  const editSupCloseGuard = useDirtyCloseConfirm(
    Boolean(isEditOpen && initialEditSnapshot !== null && currentSupplierFormSnapshot !== initialEditSnapshot),
    () => setIsEditOpen(false)
  );

  const effectiveSearch = useMemo(() => getEffectiveSearchQuery(search), [search]);

  // Query Data Suppliers
  const { data, isLoading, isFetching, refetch } = useQuery({
    queryKey: [
      "suppliers",
      effectiveSearch,
      supplierTypeFilter,
      statusFilter,
      unpaidFilter,
      sortBy,
      sortOrder,
      page,
      perPage,
    ],
    queryFn: () =>
      getSuppliers({
        search: effectiveSearch || undefined,
        supplier_type: supplierTypeFilter === "all" ? undefined : supplierTypeFilter,
        is_active:
          statusFilter === "all" ? undefined : statusFilter === "active",
        has_unpaid:
          unpaidFilter === "all" ? undefined : unpaidFilter === "unpaid",
        sort_by: sortBy,
        sort_order: sortOrder,
        page,
        limit: perPage,
      }),
  });

  // Mutations
  const createMutation = useMutation({
    mutationFn: (payload: SupplierFormData) => createSupplier(payload),
    onSuccess: (newSupp) => {
      toast.success(`Supplier '${newSupp.name}' berhasil ditambahkan.`);
      setIsAddOpen(false);
      resetForm();
      refetch();
    },
    onError: (err: any) => {
      toast.error(err.response?.data?.detail || "Gagal menambah supplier.");
    },
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, payload }: { id: number; payload: Partial<SupplierFormData> }) =>
      updateSupplier(id, payload),
    onSuccess: () => {
      toast.success("Data supplier berhasil diperbarui.");
      setIsEditOpen(false);
      setEditingSupplier(null);
      refetch();
    },
    onError: (err: any) => {
      toast.error(err.response?.data?.detail || "Gagal memperbarui supplier.");
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: number) => deleteSupplier(id),
    onSuccess: () => {
      toast.success("Supplier berhasil dihapus. Riwayat belanja tetap aman.");
      refetch();
    },
    onError: (err: any) => {
      toast.error(err.response?.data?.detail || "Gagal menghapus supplier.");
    },
  });

  const syncMutation = useMutation({
    mutationFn: () => syncSupplierExpenses(),
    onSuccess: (res) => {
      toast.success(res.message);
      refetch();
      queryClient.invalidateQueries({ queryKey: ["expenses"] });
    },
    onError: (err: any) => {
      toast.error(err.response?.data?.detail || "Gagal melakukan sinkronisasi.");
    },
  });

  const migrateOngkirMutation = useMutation({
    mutationFn: () => migrateLegacyOngkir(false),
    onSuccess: (res) => {
      toast.success(res.message);
      refetch();
      queryClient.invalidateQueries({ queryKey: ["expenses"] });
      queryClient.invalidateQueries({ queryKey: ["report"] });
    },
    onError: (err: any) => {
      toast.error(err.response?.data?.detail || "Gagal memigrasi transaksi ongkir.");
    },
  });

  const resetForm = (defaultType: "toko" | "kurir" = "toko") => {
    setFormName("");
    setFormPhone("");
    setFormAddress("");
    setFormAliases("");
    setFormNotes("");
    setFormSupplierType(defaultType);
    setFormCourierCategory("Langganan");
    setFormIsSubscribed(defaultType === "kurir");
    setFormIsActive(true);
  };

  const openAddModal = () => {
    resetForm(supplierTypeFilter === "kurir" ? "kurir" : "toko");
    setIsAddOpen(true);
  };

  const openEditModal = (s: Supplier, e: React.MouseEvent) => {
    e.stopPropagation();
    setEditingSupplier(s);
    setFormName(s.name);
    setFormPhone(s.phone || "");
    setFormAddress(s.address || "");
    setFormAliases(s.aliases || "");
    setFormNotes(s.notes || "");
    setFormSupplierType(s.supplier_type === "kurir" ? "kurir" : "toko");
    setFormCourierCategory(s.courier_category || "Langganan");
    setFormIsSubscribed(Boolean(s.is_subscribed));
    setFormIsActive(s.is_active);
    setIsEditOpen(true);
  };

  const handleDelete = (s: Supplier, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!canDelete) {
      toast.error("Hanya Owner yang dapat menghapus master supplier.");
      return;
    }
    if (
      confirm(
        `Hapus master supplier '${s.name}'? Seluruh riwayat transaksi belanja tetap tersimpan di database.`
      )
    ) {
      deleteMutation.mutate(s.id);
    }
  };

  const handleCreateSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!formName.trim()) {
      toast.error("Nama supplier wajib diisi.");
      return;
    }
    createMutation.mutate({
      name: formName.trim(),
      phone: formPhone.trim(),
      address: formAddress.trim(),
      aliases: formAliases.trim(),
      notes: formNotes.trim(),
      supplier_type: formSupplierType,
      courier_category: formSupplierType === "kurir" ? formCourierCategory : null,
      is_subscribed: formSupplierType === "kurir" ? formIsSubscribed : false,
      is_active: formIsActive,
    });
  };

  const handleEditSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingSupplier || !formName.trim()) return;
    updateMutation.mutate({
      id: editingSupplier.id,
      payload: {
        name: formName.trim(),
        phone: formPhone.trim(),
        address: formAddress.trim(),
        aliases: formAliases.trim(),
        notes: formNotes.trim(),
        supplier_type: formSupplierType,
        courier_category: formSupplierType === "kurir" ? formCourierCategory : null,
        is_subscribed: formSupplierType === "kurir" ? formIsSubscribed : false,
        is_active: formIsActive,
      },
    });
  };

  const suppliers = data?.items || [];
  const total = data?.total || 0;
  const summary = data?.summary || {
    total_suppliers: total,
    total_spent: 0,
    total_unpaid_amount: 0,
    unpaid_suppliers_count: 0,
  };
  const totalPages = Math.ceil(total / 20) || 1;

  const supplierFilterFields: FilterField[] = useMemo(
    () => [
      {
        id: "status",
        label: "Status Toko",
        type: "select",
        options: [
          { label: "Semua Status", value: "all" },
          { label: "Aktif", value: "active" },
          { label: "Nonaktif", value: "inactive" },
        ],
      },
      {
        id: "unpaid",
        label: "Status Tagihan",
        type: "select",
        options: [
          { label: "Semua Toko", value: "all" },
          { label: "Hanya Ada Tagihan", value: "unpaid" },
          { label: "Lunas / Bebas Tagihan", value: "paid" },
        ],
      },
      {
        id: "sort_by",
        label: "Urutkan Berdasarkan",
        type: "select",
        options: [
          { label: "Total Belanja", value: "total_spent" },
          { label: "Tagihan Terbanyak", value: "unpaid_bills_total" },
          { label: "Jumlah Tagihan", value: "unpaid_bills_count" },
          { label: "Jumlah Transaksi", value: "transaction_count" },
          { label: "Nama Toko", value: "name" },
          { label: "Terakhir Belanja", value: "last_expense_date" },
          { label: "Waktu Dibuat", value: "created_at" },
        ],
      },
      {
        id: "sort_order",
        label: "Arah Pengurutan",
        type: "select",
        options: [
          { label: "Tinggi ke Rendah / Z-A", value: "desc" },
          { label: "Rendah ke Tinggi / A-Z", value: "asc" },
        ],
      },
    ],
    []
  );

  const supplierFilterQuery = useMemo(() => {
    const rules = [];
    if (statusFilter && statusFilter !== "all") {
      rules.push(createFilterRule({ id: "rule-status", path: ["status"], operator: "is", value: statusFilter }));
    }
    if (unpaidFilter && unpaidFilter !== "all") {
      rules.push(createFilterRule({ id: "rule-unpaid", path: ["unpaid"], operator: "is", value: unpaidFilter }));
    }
    if (sortBy) {
      rules.push(createFilterRule({ id: "rule-sort", path: ["sort_by"], operator: "is", value: sortBy }));
    }
    if (sortOrder) {
      rules.push(createFilterRule({ id: "rule-order", path: ["sort_order"], operator: "is", value: sortOrder }));
    }
    return createFilterQuery(rules, "and");
  }, [statusFilter, unpaidFilter, sortBy, sortOrder]);

  const handleSupplierQueryChange = (nextQuery: FilterQuery) => {
    let newStatus = "all";
    let newUnpaid = "all";
    let newSort = sortBy;
    let newOrder = sortOrder;
    const traverse = (nodes: FilterNode[]) => {
      for (const node of nodes) {
        if (isFilterRule(node)) {
          if (node.path[0] === "status") newStatus = String(node.value ?? "all");
          if (node.path[0] === "unpaid") newUnpaid = String(node.value ?? "all");
          if (node.path[0] === "sort_by") newSort = String(node.value ?? sortBy);
          if (node.path[0] === "sort_order") newOrder = (String(node.value ?? sortOrder) as "asc" | "desc");
        } else if (node.rules) {
          traverse(node.rules);
        }
      }
    };
    if (nextQuery?.rules) traverse(nextQuery.rules);
    setStatusFilter(newStatus);
    setUnpaidFilter(newUnpaid);
    setSortBy(newSort);
    setSortOrder(newOrder);
    setPage(1);
  };

  const supplierColumns = useMemo<ColumnDef<DataGridFeatures, Supplier>[]>(
    () => [
      {
        accessorKey: "name",
        id: "name",
        header: ({ column }) => <DataGridColumnHeader title="Nama Toko / Supplier" column={column} />,
        cell: ({ row }) => {
          const s = row.original;
          return (
            <div
              className="cursor-pointer group/name"
              onClick={() => onSelectSupplier(s.id)}
            >
              <div className="font-semibold text-slate-900 dark:text-slate-100 group-hover/name:text-blue-600 transition-colors flex flex-wrap items-center gap-1.5">
                <span>{s.name}</span>
                {s.supplier_type === "kurir" && (
                  <Badge variant="outline" className="text-[10px] px-1.5 py-0 border-sky-200 bg-sky-50 text-sky-700">
                    Kurir{s.courier_category ? ` • ${s.courier_category}` : ""}
                  </Badge>
                )}
                {s.is_subscribed && (
                  <Badge variant="outline" className="text-[10px] px-1.5 py-0 border-amber-200 bg-amber-50 text-amber-800">
                    Langganan
                  </Badge>
                )}
              </div>
              {s.aliases && (
                <div className="text-[10px] text-slate-400 truncate max-w-xs mt-0.5">
                  Alias: {s.aliases}
                </div>
              )}
            </div>
          );
        },
        size: 220,
        enableSorting: true,
      },
      {
        id: "contact",
        header: () => <span>Kontak & Alamat</span>,
        cell: ({ row }) => {
          const s = row.original;
          return (
            <div>
              {s.phone ? (
                <div className="flex items-center gap-1 text-slate-700 dark:text-slate-300">
                  <Phone className="w-3 h-3 text-slate-400" />
                  <span>{s.phone}</span>
                </div>
              ) : (
                <span className="text-slate-400">-</span>
              )}
              {s.address && (
                <div className="text-[10px] text-slate-400 truncate max-w-[200px] mt-0.5">
                  {s.address}
                </div>
              )}
            </div>
          );
        },
        size: 190,
      },
      {
        accessorKey: "transaction_count",
        id: "transaction_count",
        header: ({ column }) => <DataGridColumnHeader title="Transaksi" column={column} className="justify-center text-center" />,
        cell: ({ row }) => (
          <div className="text-center">
            <Badge variant="secondary" className="text-[11px] font-semibold tabular-nums">
              {row.original.transaction_count}x
            </Badge>
          </div>
        ),
        size: 100,
        enableSorting: true,
      },
      {
        accessorKey: "total_spent",
        id: "total_spent",
        header: ({ column }) => <DataGridColumnHeader title="Total Belanja" column={column} className="justify-end text-right" />,
        cell: ({ row }) => (
          <div className="text-right font-bold text-slate-900 dark:text-slate-100 tabular-nums">
            {formatRupiah(row.original.total_spent)}
          </div>
        ),
        size: 140,
        enableSorting: true,
      },
      {
        accessorKey: "unpaid_bills_total",
        id: "unpaid_bills",
        header: ({ column }) => (
          <DataGridColumnHeader
            title="Tagihan / Hutang"
            column={column}
            className="justify-end text-right"
          />
        ),
        cell: ({ row }) => {
          const s = row.original;
          const hasUnpaid = (s.unpaid_bills_count || 0) > 0;
          if (!hasUnpaid) {
            return (
              <div className="text-right">
                <span className="text-[11px] text-emerald-600 dark:text-emerald-400 font-medium">
                  Lunas
                </span>
              </div>
            );
          }
          return (
            <div className="text-right">
              <span className="font-bold text-rose-600 dark:text-rose-400 tabular-nums text-xs">
                {formatRupiah(s.unpaid_bills_total)}
              </span>
              <span className="block text-[10px] text-rose-500 font-medium">
                {s.unpaid_bills_count} tagihan
              </span>
            </div>
          );
        },
        size: 140,
        enableSorting: true,
      },
      {
        accessorKey: "last_expense_date",
        id: "last_expense_date",
        header: ({ column }) => <DataGridColumnHeader title="Terakhir Belanja" column={column} />,
        cell: ({ row }) => (
          <div className="text-slate-600 dark:text-slate-400 whitespace-nowrap">
            {row.original.last_expense_date ? formatDateId(row.original.last_expense_date) : "-"}
          </div>
        ),
        size: 130,
        enableSorting: true,
      },
      {
        accessorKey: "is_active",
        id: "is_active",
        header: ({ column }) => <DataGridColumnHeader title="Status" column={column} className="justify-center text-center" />,
        cell: ({ row }) => {
          const s = row.original;
          return (
            <div className="text-center">
              <Badge
                variant={s.is_active ? "default" : "secondary"}
                className={
                  s.is_active
                    ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300 border-emerald-200 text-[10px]"
                    : "text-[10px]"
                }
              >
                {s.is_active ? "Aktif" : "Nonaktif"}
              </Badge>
            </div>
          );
        },
        size: 100,
      },
      {
        id: "actions",
        header: () => <div className="text-right">Aksi</div>,
        cell: ({ row }) => {
          const s = row.original;
          return (
            <div className="flex items-center justify-end gap-1">
              <Button
                variant="ghost"
                size="sm"
                onClick={(e) => openEditModal(s, e)}
                className="h-7 w-7 p-0 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100"
                title="Edit toko"
              >
                <Edit3 className="w-3.5 h-3.5" />
              </Button>

              {canDelete && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={(e) => handleDelete(s, e)}
                  className="h-7 w-7 p-0 text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                  title="Hapus toko"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </Button>
              )}

              <div className="h-4 w-px bg-slate-200 dark:bg-slate-800 mx-0.5" />

              <Button
                variant="ghost"
                size="sm"
                onClick={() => onSelectSupplier(s.id)}
                className="h-7 px-2 text-[11px] font-semibold text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/40 rounded-lg gap-1"
              >
                Detail
                <ArrowDetail className="w-3.5 h-3.5" />
              </Button>
            </div>
          );
        },
        size: 120,
      },
    ],
    [onSelectSupplier, canDelete]
  );

  const supplierPagination = useMemo<PaginationState>(
    () => ({
      pageIndex: Math.max(0, page - 1),
      pageSize: perPage,
    }),
    [page, perPage]
  );

  const supplierTable = useTable({
    features: dataGridFeatures,
    columns: supplierColumns,
    data: suppliers,
    manualPagination: true,
    manualSorting: true,
    rowCount: total,
    getRowId: (row: Supplier) => String(row.id),
    state: {
      pagination: supplierPagination,
    },
    onPaginationChange: (updater) => {
      const next = typeof updater === "function" ? updater(supplierPagination) : updater;
      if (next.pageSize !== perPage) {
        setPerPage(next.pageSize);
        setPage(1);
      } else {
        setPage(next.pageIndex + 1);
      }
    },
  });

  return (
    <div className="space-y-2.5 sm:space-y-3">
      {/* 1. Editorial Header Strip */}
      <div className="flex items-center sm:items-end justify-between gap-2 flex-wrap">
        <div className="space-y-0.5 min-w-0">
          <h2 className="text-base sm:text-lg font-bold tracking-tight text-[var(--ledger-ink)]">
            Supplier &amp; Mitra Toko
          </h2>
          <p className="hidden sm:block text-xs text-[var(--ledger-muted)] tabular-nums">
            {summary.total_suppliers} toko &amp; kurir terdaftar •{" "}
            {summary.unpaid_suppliers_count} mitra memiliki sisa tagihan aktif
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 ml-auto sm:ml-0">
          {/* Mobile (< sm): Single Consolidated Alat & Impor Dropdown */}
          <div className="sm:hidden">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 px-2.5 rounded-lg text-xs font-semibold gap-1 border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-[var(--ledger-ink)]"
                >
                  <MoreHorizontal className="w-3.5 h-3.5" />
                  <span>Alat</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                className="w-56 rounded-xl p-1.5 shadow-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-[var(--ledger-ink)]"
              >
                <DropdownMenuLabel className="text-[11px] font-semibold text-[var(--ledger-muted)] px-2 py-1">
                  Impor &amp; Pemeliharaan
                </DropdownMenuLabel>
                <DropdownMenuItem
                  onClick={() => setIsBulkFormOpen(true)}
                  className="min-h-[38px] text-xs gap-2 rounded-lg cursor-pointer"
                >
                  <Table2 className="w-3.5 h-3.5 text-blue-500" />
                  <span>Tambah Masal</span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => setIsCsvImportOpen(true)}
                  className="min-h-[38px] text-xs gap-2 rounded-lg cursor-pointer"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-500" />
                  <span>Import CSV</span>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onClick={() => setIsAuditModalOpen(true)}
                  className="min-h-[38px] text-xs gap-2 rounded-lg cursor-pointer"
                >
                  <GitMerge className="w-3.5 h-3.5 text-amber-500" />
                  <span>Audit Toko Ganda</span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={syncMutation.isPending}
                  onClick={() => syncMutation.mutate()}
                  className="min-h-[38px] text-xs gap-2 rounded-lg cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5 text-blue-500" />
                  <span>Sync Data Lama</span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={migrateOngkirMutation.isPending}
                  onClick={() => migrateOngkirMutation.mutate()}
                  className="min-h-[38px] text-xs gap-2 rounded-lg cursor-pointer"
                >
                  <Truck className="w-3.5 h-3.5 text-indigo-500" />
                  <span>Migrasi Ongkir</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>

          <div className="hidden sm:contents">
          {/* Dropdown: Alat & Sync */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="outline"
                size="sm"
                className="h-8 rounded-lg text-xs gap-1.5 border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-[var(--ledger-ink)]"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${
                    syncMutation.isPending || migrateOngkirMutation.isPending ? "animate-spin" : ""
                  }`}
                />
                <span>Alat &amp; Sync</span>
                <ChevronDown className="w-3 h-3 opacity-70 ml-0.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="w-56 rounded-xl p-1.5 shadow-lg border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-[var(--ledger-ink)]"
            >
              <DropdownMenuLabel className="text-[11px] font-semibold text-[var(--ledger-muted)] px-2 py-1">
                Pemeliharaan &amp; Audit
              </DropdownMenuLabel>
              <DropdownMenuItem
                disabled={syncMutation.isPending}
                onClick={() => syncMutation.mutate()}
                className="text-xs gap-2 py-2 cursor-pointer rounded-lg"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 text-blue-500 ${
                    syncMutation.isPending ? "animate-spin" : ""
                  }`}
                />
                <div>
                  <div className="font-medium">
                    {syncMutation.isPending ? "Sinkronisasi..." : "Sync Data Lama"}
                  </div>
                  <div className="text-[10px] text-[var(--ledger-muted)]">
                    Hubungkan transaksi belanja lama ke supplier
                  </div>
                </div>
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => setIsAuditModalOpen(true)}
                className="text-xs gap-2 py-2 cursor-pointer rounded-lg"
              >
                <GitMerge className="w-3.5 h-3.5 text-amber-500" />
                <div>
                  <div className="font-medium">Audit Toko Ganda</div>
                  <div className="text-[10px] text-[var(--ledger-muted)]">
                    Deteksi &amp; gabungkan toko kembar
                  </div>
                </div>
              </DropdownMenuItem>
              <DropdownMenuSeparator className="my-1 border-[color:var(--ledger-hairline)]" />
              <DropdownMenuItem
                disabled={migrateOngkirMutation.isPending}
                onClick={() => migrateOngkirMutation.mutate()}
                className="text-xs gap-2 py-2 cursor-pointer rounded-lg"
              >
                <Truck
                  className={`w-3.5 h-3.5 text-indigo-500 ${
                    migrateOngkirMutation.isPending ? "animate-spin" : ""
                  }`}
                />
                <div>
                  <div className="font-medium">
                    {migrateOngkirMutation.isPending ? "Memigrasi..." : "Migrasi Ongkir"}
                  </div>
                  <div className="text-[10px] text-[var(--ledger-muted)]">
                    Alihkan data ongkir ke Master Kurir
                  </div>
                </div>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          {/* Dropdown: Import / Masal */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 rounded-lg text-xs font-medium gap-1.5 border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-[var(--ledger-ink)]"
              >
                <Table2 className="w-3.5 h-3.5 text-[var(--ledger-muted)]" />
                <span>Import / Masal</span>
                <ChevronDown className="w-3 h-3 opacity-70 ml-0.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="w-52 rounded-xl p-1.5 shadow-lg border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-[var(--ledger-ink)]"
            >
              <DropdownMenuLabel className="text-[11px] font-semibold text-[var(--ledger-muted)] px-2 py-1">
                Pilihan Input Massal
              </DropdownMenuLabel>
              <DropdownMenuItem
                onClick={() => setIsBulkFormOpen(true)}
                className="text-xs gap-2 py-2 cursor-pointer rounded-lg"
              >
                <Table2 className="w-3.5 h-3.5 text-blue-500" />
                <div>
                  <div className="font-medium">Tambah Masal</div>
                  <div className="text-[10px] text-[var(--ledger-muted)]">
                    Spreadsheet input multi-supplier
                  </div>
                </div>
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => setIsCsvImportOpen(true)}
                className="text-xs gap-2 py-2 cursor-pointer rounded-lg"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-500" />
                <div>
                  <div className="font-medium">Import CSV</div>
                  <div className="text-[10px] text-[var(--ledger-muted)]">Upload template file CSV</div>
                </div>
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          </div>

          {/* Tombol Tambah Supplier / Kurir (Primary) */}
          <Button
            size="sm"
            onClick={openAddModal}
            className="h-8 rounded-lg text-xs font-semibold gap-1.5 bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white ledger-press"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{supplierTypeFilter === "kurir" ? "Tambah Kurir" : "Tambah Toko"}</span>
          </Button>
        </div>
      </div>

      {/* 2. Unified Asymmetric Metric Strip (Zero Nested Cards) */}
      <LedgerMetricStrip
        isLoading={isLoading && summary.total_suppliers === 0}
        primary={{
          label: "Total Tagihan Belum Lunas",
          value: formatRupiah(summary.total_unpaid_amount),
          valueClassName:
            summary.total_unpaid_amount > 0
              ? "text-[var(--signal-unpaid)]"
              : "text-[var(--signal-cleared)]",
          subtext:
            summary.unpaid_suppliers_count > 0
              ? `${summary.unpaid_suppliers_count} toko memiliki sisa tagihan`
              : "Seluruh tagihan supplier lunas",
          active: unpaidFilter === "unpaid",
          accentTone: "unpaid",
          onClick: () => {
            setUnpaidFilter((prev) => (prev === "unpaid" ? "all" : "unpaid"));
            setPage(1);
          },
        }}
        supporting={[
          {
            key: "lifetime-spent",
            label: "Total Belanja (Lifetime)",
            value: formatRupiah(summary.total_spent),
            subtext: "Akumulasi belanja seluruh mitra",
            active: unpaidFilter === "all",
            onClick: () => {
              setUnpaidFilter("all");
              setPage(1);
            },
          },
          {
            key: "total-suppliers",
            label: "Total Supplier / Toko",
            value: `${summary.total_suppliers} Toko`,
            subtext: `${total} ditampilkan pada filter`,
          },
          {
            key: "unpaid-stores",
            label: "Toko Memiliki Tagihan",
            value: `${summary.unpaid_suppliers_count} Toko`,
            valueClassName:
              summary.unpaid_suppliers_count > 0
                ? "text-[var(--signal-dp)]"
                : "text-[var(--ledger-ink)]",
            subtext: "Klik untuk filter mitra belum lunas",
            active: unpaidFilter === "unpaid",
            accentTone: "dp",
            onClick: () => {
              setUnpaidFilter((prev) => (prev === "unpaid" ? "all" : "unpaid"));
              setPage(1);
            },
          },
        ]}
      />

      {/* 3. Type Tabs + Unified Ledger Table */}
      <section aria-label="Daftar supplier dan toko" className="space-y-2">
        <LedgerStatusTabs
          tabs={[
            { value: "all", label: "Semua Mitra", count: total },
            { value: "toko", label: "Toko & Vendor" },
            { value: "kurir", label: "Kurir Ongkir" },
          ]}
          value={supplierTypeFilter}
          onChange={(next) => {
            setSupplierTypeFilter(next);
            setPage(1);
          }}
          layoutId="supplier-type-underline"
          ariaLabel="Filter jenis mitra supplier"
        />

        <DataTable
          table={supplierTable}
          recordCount={total}
          isLoading={isLoading}
          searchQuery={search}
          containerClassName="rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] shadow-none overflow-hidden"
          scrollAreaClassName="min-h-[300px]"
          headerClassName="border-b border-[color:var(--ledger-hairline)] p-3 sm:px-3.5 sm:py-2.5"
          footerClassName="border-t border-[color:var(--ledger-hairline)] px-3.5 py-2 ledger-recessed-subtle"
          emptyMessage={
            <LedgerStateBlock
              variant="empty"
              icon={<Store className="w-7 h-7" />}
              title="Belum ada toko atau supplier yang cocok"
              description="Sesuaikan kata kunci pencarian / filter tagihan, atau daftarkan mitra baru."
            />
          }
          header={
            <div className="space-y-2 lg:space-y-0 lg:flex lg:items-center lg:justify-between lg:gap-2.5">
              {/* Search + Mobile Filter Toggle */}
              <div className="flex items-center gap-1.5 w-full lg:w-80 min-w-0">
                <div className="relative flex-1 min-w-0">
                  <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-[var(--ledger-muted)]" />
                  <Input
                    value={search}
                    onChange={(e) => {
                      setSearch(e.target.value);
                      setPage(1);
                    }}
                    placeholder="Cari nama toko, alias, telp..."
                    className="pl-8 h-10 sm:h-9 text-xs rounded-lg bg-[var(--ledger-canvas)] sm:bg-[var(--ledger-surface)] border-[color:var(--ledger-hairline)]"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setMobileFiltersOpen((v) => !v)}
                  aria-expanded={mobileFiltersOpen}
                  className={cn(
                    "sm:hidden ledger-press min-h-[40px] px-2.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 shrink-0",
                    mobileFiltersOpen || statusFilter !== "all" || unpaidFilter !== "all"
                      ? "border-[var(--brand-soft-border)] bg-[var(--brand-soft)] text-[var(--brand-soft-ink)]"
                      : "border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-[var(--ledger-ink)]"
                  )}
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  <span>Filter</span>
                </button>
              </div>
              <SearchMinCharHint query={search} />

              {/* Filter & Sort Controls */}
              <div
                className={cn(
                  "flex-wrap items-center gap-2 w-full lg:w-auto lg:justify-end",
                  mobileFiltersOpen ? "flex" : "hidden sm:flex"
                )}
              >
                <Filters
                  variant="advanced"
                  advancedMode="popover"
                  advancedAlign="end"
                  reorderable
                  fields={supplierFilterFields}
                  query={supplierFilterQuery}
                  onQueryChange={handleSupplierQueryChange}
                  className="[--filter-field-width:9rem] [--filter-operator-width:6.5rem] [--filter-value-width:11rem]"
                />

                <select
                  value={statusFilter}
                  onChange={(e) => {
                    setStatusFilter(e.target.value);
                    setPage(1);
                  }}
                  aria-label="Filter status aktif supplier"
                  className="h-9 text-xs rounded-lg border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] px-2.5 text-[var(--ledger-ink)] font-medium"
                >
                  <option value="all">Semua Status</option>
                  <option value="active">Aktif</option>
                  <option value="inactive">Nonaktif</option>
                </select>

                <select
                  value={unpaidFilter}
                  onChange={(e) => {
                    setUnpaidFilter(e.target.value);
                    setPage(1);
                  }}
                  aria-label="Filter status tagihan supplier"
                  className="h-9 text-xs rounded-lg border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] px-2.5 text-[var(--ledger-ink)] font-medium"
                >
                  <option value="all">Semua Tagihan</option>
                  <option value="unpaid">Ada Tagihan Belum Lunas</option>
                  <option value="paid">Lunas / Bebas Tagihan</option>
                </select>

                <select
                  value={sortBy}
                  onChange={(e) => {
                    setSortBy(e.target.value);
                    setPage(1);
                  }}
                  aria-label="Urutkan daftar supplier"
                  className="h-9 text-xs rounded-lg border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] px-2.5 text-[var(--ledger-ink)] font-medium"
                >
                  <option value="total_spent">Urutkan: Total Belanja</option>
                  <option value="unpaid_bills_total">Urutkan: Tagihan Terbanyak</option>
                  <option value="unpaid_bills_count">Urutkan: Jumlah Tagihan</option>
                  <option value="transaction_count">Urutkan: Jumlah Transaksi</option>
                  <option value="name">Urutkan: Nama Toko</option>
                  <option value="last_expense_date">Urutkan: Terakhir Belanja</option>
                  <option value="created_at">Urutkan: Waktu Dibuat</option>
                </select>

                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setSortOrder((prev) => (prev === "desc" ? "asc" : "desc"));
                    setPage(1);
                  }}
                  className="h-9 px-2.5 rounded-lg text-xs gap-1 border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-[var(--ledger-ink)]"
                  title="Ubah arah pengurutan"
                >
                  <ArrowUpDown className="w-3.5 h-3.5" />
                  {sortOrder === "desc" ? "Z-A" : "A-Z"}
                </Button>
              </div>
            </div>
          }
          renderMobileRow={(s) => {
            const hasUnpaid = (s.unpaid_bills_count || 0) > 0;
            return (
              <div
                onClick={() => onSelectSupplier(s.id)}
                className="p-3 space-y-2 ledger-hover-recessed cursor-pointer"
              >
                <div className="flex items-start justify-between gap-2.5">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="font-bold text-sm text-[var(--ledger-ink)]">
                        {s.name}
                      </span>
                      {s.supplier_type === "kurir" && (
                        <Badge variant="outline" className="text-[10px]">
                          Kurir
                        </Badge>
                      )}
                      {!s.is_active && (
                        <Badge variant="secondary" className="text-[10px]">
                          Nonaktif
                        </Badge>
                      )}
                    </div>
                    <div className="text-[11px] text-[var(--ledger-muted)] flex items-center gap-1.5 flex-wrap">
                      <span>{s.transaction_count || 0} transaksi</span>
                      {s.phone && s.phone !== "-" && (
                        <>
                          <span>·</span>
                          <span>{s.phone}</span>
                        </>
                      )}
                      {s.last_expense_date && (
                        <>
                          <span>·</span>
                          <span>Akhir: {formatDateId(s.last_expense_date)}</span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="text-right shrink-0 space-y-0.5">
                    <div className="text-sm font-bold text-[var(--ledger-ink)] tabular-nums">
                      {formatRupiah(s.total_spent || 0)}
                    </div>
                    {hasUnpaid ? (
                      <div className="text-[10.5px] font-bold text-[var(--signal-unpaid)] tabular-nums">
                        Tempo {formatRupiah(s.unpaid_bills_total)} ({s.unpaid_bills_count})
                      </div>
                    ) : (
                      <div className="text-[10.5px] font-medium text-[var(--signal-cleared)]">
                        Lunas
                      </div>
                    )}
                  </div>
                </div>

                <div
                  className="flex items-center justify-end gap-1.5 pt-0.5"
                  onClick={(ev) => ev.stopPropagation()}
                >
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={(ev) => openEditModal(s, ev)}
                    className="h-8 px-2.5 text-xs rounded-lg gap-1 border-[color:var(--ledger-hairline)]"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                    <span>Edit</span>
                  </Button>
                  {canDelete && (
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      aria-label={`Hapus ${s.name}`}
                      onClick={(ev) => handleDelete(s, ev)}
                      className="h-8 w-8 rounded-lg border-[color:var(--ledger-hairline)] text-[var(--signal-unpaid)]"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => onSelectSupplier(s.id)}
                    className="h-8 px-2.5 text-xs font-semibold rounded-lg gap-1 border-[color:var(--ledger-hairline)] text-[var(--brand-accent-ink)]"
                  >
                    <span>Detail</span>
                    <ArrowDetail className="w-3.5 h-3.5" />
                  </Button>
                </div>
              </div>
            );
          }}
        />
      </section>

      {/* Modal Tambah Supplier */}
      <Dialog
        open={isAddOpen}
        onOpenChange={(open) => {
          if (!open) addSupCloseGuard.requestClose();
        }}
      >
        <DialogContent className="max-w-md max-h-[92dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-base font-bold">Tambah Toko / Supplier</DialogTitle>
            <DialogDescription className="text-xs">
              Daftarkan vendor atau tempat belanja agar nama toko konsisten.
            </DialogDescription>
          </DialogHeader>

          <form noValidate onSubmit={handleCreateSubmit} className="space-y-3.5 text-xs">
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="font-semibold text-slate-700 dark:text-slate-300 block mb-1">
                  Tipe Pihak *
                </label>
                <select
                  value={formSupplierType}
                  onChange={(e) => {
                    const nextType = e.target.value === "kurir" ? "kurir" : "toko";
                    setFormSupplierType(nextType);
                    if (nextType === "kurir") setFormIsSubscribed(true);
                  }}
                  className="h-9 w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 text-xs"
                >
                  <option value="toko">Toko / Vendor</option>
                  <option value="kurir">Kurir Pengiriman</option>
                </select>
              </div>
              {formSupplierType === "kurir" && (
                <div>
                  <label className="font-semibold text-slate-700 dark:text-slate-300 block mb-1">
                    Kategori Kurir
                  </label>
                  <select
                    value={formCourierCategory}
                    onChange={(e) => setFormCourierCategory(e.target.value)}
                    className="h-9 w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 text-xs"
                  >
                    <option value="Instan">Instan (GoSend/GoCar/Grab/Lalamove/Maxim)</option>
                    <option value="Ekspedisi">Ekspedisi (Shopee Express/JNE/J&T)</option>
                    <option value="Langganan">Kurir Langganan</option>
                    <option value="Lainnya">Lainnya</option>
                  </select>
                </div>
              )}
            </div>

            {formSupplierType === "kurir" && (
              <label className="flex items-center gap-2 px-3 py-2 rounded-xl border border-amber-200 bg-amber-50/50 cursor-pointer">
                <input
                  type="checkbox"
                  checked={formIsSubscribed}
                  onChange={(e) => setFormIsSubscribed(e.target.checked)}
                  className="w-4 h-4 rounded border-slate-300"
                />
                <span className="font-medium text-slate-700">Tandai sebagai Kurir Langganan (prioritas di pilihan cepat)</span>
              </label>
            )}

            <div>
              <label className="font-semibold text-slate-700 dark:text-slate-300 block mb-1">
                {formSupplierType === "kurir" ? "Nama Kurir / Layanan *" : "Nama Toko / Supplier *"}
              </label>
              <Input
                value={formName}
                onChange={(e) => setFormName(e.target.value)}
                placeholder="Contoh: TBK Sumber Makmur"
                required
                className="h-9 text-xs"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="font-semibold text-slate-700 dark:text-slate-300 block mb-1">
                  No. Telp / WhatsApp
                </label>
                <Input
                  value={formPhone}
                  onChange={(e) => setFormPhone(e.target.value)}
                  placeholder="08xxxxxxxx"
                  className="h-9 text-xs"
                />
              </div>

              <div>
                <label className="font-semibold text-slate-700 dark:text-slate-300 block mb-1">
                  Status
                </label>
                <select
                  value={formIsActive ? "active" : "inactive"}
                  onChange={(e) => setFormIsActive(e.target.value === "active")}
                  className="h-9 w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 text-xs"
                >
                  <option value="active">Aktif</option>
                  <option value="inactive">Nonaktif</option>
                </select>
              </div>
            </div>

            <div>
              <label className="font-semibold text-slate-700 dark:text-slate-300 block mb-1">
                Alamat Toko
              </label>
              <Input
                value={formAddress}
                onChange={(e) => setFormAddress(e.target.value)}
                placeholder="Contoh: Pasar Baru Blok B No. 12"
                className="h-9 text-xs"
              />
            </div>

            <div>
              <label className="font-semibold text-slate-700 dark:text-slate-300 block mb-1">
                Alias (pisahkan koma)
              </label>
              <Input
                value={formAliases}
                onChange={(e) => setFormAliases(e.target.value)}
                placeholder="sumber makmur, makmur jaya, tbk sm"
                className="h-9 text-xs"
              />
              <span className="text-[10px] text-slate-400">
                Variasi penulisan nama yang sering dipakai karyawan di chat bot.
              </span>
            </div>

            <div>
              <label className="font-semibold text-slate-700 dark:text-slate-300 block mb-1">
                Catatan
              </label>
              <Textarea
                value={formNotes}
                onChange={(e) => setFormNotes(e.target.value)}
                placeholder="Nomor rekening transfer, kontak sales, dll."
                rows={2}
                className="text-xs"
              />
            </div>

            <DialogFooter className="pt-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={addSupCloseGuard.requestClose}
                className="min-h-[44px] sm:min-h-[36px]"
              >
                Batal
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={createMutation.isPending}
                className="bg-blue-600 hover:bg-blue-700 text-white"
              >
                Simpan
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Modal Edit Supplier */}
      <Dialog
        open={isEditOpen}
        onOpenChange={(open) => {
          if (!open) editSupCloseGuard.requestClose();
        }}
      >
        <DialogContent className="max-w-md max-h-[92dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-base font-bold">Edit Toko / Supplier</DialogTitle>
            <DialogDescription className="text-xs">
              Perbarui rincian toko atau variasinya.
            </DialogDescription>
          </DialogHeader>

          <form noValidate onSubmit={handleEditSubmit} className="space-y-3.5 text-xs">
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="font-semibold text-slate-700 dark:text-slate-300 block mb-1">
                  Tipe Pihak *
                </label>
                <select
                  value={formSupplierType}
                  onChange={(e) => setFormSupplierType(e.target.value === "kurir" ? "kurir" : "toko")}
                  className="h-9 w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 text-xs"
                >
                  <option value="toko">Toko / Vendor</option>
                  <option value="kurir">Kurir Pengiriman</option>
                </select>
              </div>
              {formSupplierType === "kurir" && (
                <div>
                  <label className="font-semibold text-slate-700 dark:text-slate-300 block mb-1">
                    Kategori Kurir
                  </label>
                  <select
                    value={formCourierCategory}
                    onChange={(e) => setFormCourierCategory(e.target.value)}
                    className="h-9 w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 text-xs"
                  >
                    <option value="Instan">Instan</option>
                    <option value="Ekspedisi">Ekspedisi</option>
                    <option value="Langganan">Kurir Langganan</option>
                    <option value="Lainnya">Lainnya</option>
                  </select>
                </div>
              )}
            </div>

            {formSupplierType === "kurir" && (
              <label className="flex items-center gap-2 px-3 py-2 rounded-xl border border-amber-200 bg-amber-50/50 cursor-pointer">
                <input
                  type="checkbox"
                  checked={formIsSubscribed}
                  onChange={(e) => setFormIsSubscribed(e.target.checked)}
                  className="w-4 h-4 rounded border-slate-300"
                />
                <span className="font-medium text-slate-700">Tandai sebagai Kurir Langganan</span>
              </label>
            )}

            <div>
              <label className="font-semibold text-slate-700 dark:text-slate-300 block mb-1">
                {formSupplierType === "kurir" ? "Nama Kurir / Layanan *" : "Nama Toko / Supplier *"}
              </label>
              <Input
                value={formName}
                onChange={(e) => setFormName(e.target.value)}
                required
                className="h-9 text-xs"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="font-semibold text-slate-700 dark:text-slate-300 block mb-1">
                  No. Telp / WhatsApp
                </label>
                <Input
                  value={formPhone}
                  onChange={(e) => setFormPhone(e.target.value)}
                  className="h-9 text-xs"
                />
              </div>

              <div>
                <label className="font-semibold text-slate-700 dark:text-slate-300 block mb-1">
                  Status
                </label>
                <select
                  value={formIsActive ? "active" : "inactive"}
                  onChange={(e) => setFormIsActive(e.target.value === "active")}
                  className="h-9 w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-3 text-xs"
                >
                  <option value="active">Aktif</option>
                  <option value="inactive">Nonaktif</option>
                </select>
              </div>
            </div>

            <div>
              <label className="font-semibold text-slate-700 dark:text-slate-300 block mb-1">
                Alamat Toko
              </label>
              <Input
                value={formAddress}
                onChange={(e) => setFormAddress(e.target.value)}
                className="h-9 text-xs"
              />
            </div>

            <div>
              <label className="font-semibold text-slate-700 dark:text-slate-300 block mb-1">
                Alias (pisahkan koma)
              </label>
              <Input
                value={formAliases}
                onChange={(e) => setFormAliases(e.target.value)}
                className="h-9 text-xs"
              />
            </div>

            <div>
              <label className="font-semibold text-slate-700 dark:text-slate-300 block mb-1">
                Catatan
              </label>
              <Textarea
                value={formNotes}
                onChange={(e) => setFormNotes(e.target.value)}
                rows={2}
                className="text-xs"
              />
            </div>

            <DialogFooter className="pt-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={editSupCloseGuard.requestClose}
                className="min-h-[44px] sm:min-h-[36px]"
              >
                Batal
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={updateMutation.isPending}
                className="bg-blue-600 hover:bg-blue-700 text-white"
              >
                Simpan Perubahan
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Modal Audit Duplikat */}
      <AuditSupplierDuplicatesModal
        isOpen={isAuditModalOpen}
        onClose={() => setIsAuditModalOpen(false)}
        canDelete={canDelete}
      />

      <BulkRowImportDialog<BulkSupplierRow>
        isOpen={isBulkFormOpen}
        onClose={() => setIsBulkFormOpen(false)}
        title="Tambah Toko & Kurir Masal (Form Tabel)"
        description="Input banyak data toko atau kurir pengiriman sekaligus, atau salin-tempel langsung dari Excel/Google Sheets."
        columns={supplierBulkColumns}
        createEmptyRow={createEmptySupplierRow}
        requiredKey="name"
        showUpdateExistingToggle={true}
        isSubmitting={bulkFormMutation.isPending}
        submitLabel="Simpan Semua Supplier"
        onSubmit={async (rows, updateExisting) => {
          await bulkFormMutation.mutateAsync({ rows, updateExisting });
        }}
      />

      <CsvTemplateImportDialog
        isOpen={isCsvImportOpen}
        onClose={() => setIsCsvImportOpen(false)}
        title="Import Supplier & Kurir via Template CSV"
        description="Unduh template CSV resmi, isi data toko atau kurir (kolom Tipe: toko/kurir), lalu unggah kembali ke sistem."
        templateColumns={[
          "Nama Supplier",
          "Tipe (toko/kurir)",
          "Kategori Kurir",
          "Kurir Langganan (ya/tidak)",
          "No Telp",
          "Alamat",
          "Alias",
          "Catatan",
          "Aktif (ya/tidak)",
        ]}
        showUpdateExistingToggle={true}
        isImporting={csvImportMutation.isPending}
        onDownloadTemplate={downloadSupplierCsvTemplate}
        onImportCsv={async (file, updateExisting) => {
          await csvImportMutation.mutateAsync({ file, updateExisting });
        }}
      />

      <DirtyCloseConfirmDialog
        open={addSupCloseGuard.confirmOpen}
        onOpenChange={addSupCloseGuard.setConfirmOpen}
        onConfirmDiscard={addSupCloseGuard.confirmDiscard}
        onCancel={addSupCloseGuard.cancelDiscard}
      />

      <DirtyCloseConfirmDialog
        open={editSupCloseGuard.confirmOpen}
        onOpenChange={editSupCloseGuard.setConfirmOpen}
        onConfirmDiscard={editSupCloseGuard.confirmDiscard}
        onCancel={editSupCloseGuard.cancelDiscard}
      />
    </div>
  );
};
