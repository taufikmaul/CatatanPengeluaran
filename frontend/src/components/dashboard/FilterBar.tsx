import React, { useMemo, useState } from "react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  ChevronDown,
  Filter,
  MoreHorizontal,
  Plus,
  RotateCcw,
  Search,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Tag,
  X,
} from "lucide-react";
import { ExpenseUser } from "@/types";
import { Filters } from "@/components/reui/filters/filters";
import type {
  FilterField,
  FilterNode,
  FilterQuery,
} from "@/components/reui/filters/filters-types";
import {
  createFilterQuery,
  createFilterRule,
  isFilterRule,
} from "@/components/reui/filters/filters-query";
import { SearchMinCharHint } from "@/components/common/HighlightText";
import { cn } from "@/lib/utils";

interface FilterBarProps {
  month: number;
  year: number;
  selectedCategory: string;
  search: string;
  status: string;
  payMethod?: string;
  payMethods?: string[];
  isReimbursement?: boolean | null;
  users?: ExpenseUser[];
  selectedUserId?: number | null;
  categories: string[];
  categoryCoaMap?: Record<string, { code: string; name: string; group: string }>;
  onMonthChange: (month: number) => void;
  onYearChange: (year: number) => void;
  onCategoryChange: (category: string) => void;
  onSearchChange: (search: string) => void;
  onStatusChange: (status: string) => void;
  onPayMethodChange?: (payMethod: string) => void;
  onReimbursementChange?: (val: boolean | null) => void;
  onUserChange?: (userId: number | null) => void;
  onReset: () => void;
  onOpenAddExpense: () => void;
  onOpenAuditDuplicates?: () => void;
  onOpenDataHygiene?: () => void;
}

const MONTH_NAMES = [
  "Januari",
  "Februari",
  "Maret",
  "April",
  "Mei",
  "Juni",
  "Juli",
  "Agustus",
  "September",
  "Oktober",
  "November",
  "Desember",
];

export const FilterBar: React.FC<FilterBarProps> = ({
  month,
  year,
  selectedCategory,
  search,
  status,
  payMethod = "",
  payMethods = [],
  isReimbursement,
  users = [],
  selectedUserId,
  categories,
  categoryCoaMap,
  onMonthChange,
  onYearChange,
  onCategoryChange,
  onSearchChange,
  onStatusChange,
  onPayMethodChange,
  onReimbursementChange,
  onUserChange,
  onReset,
  onOpenAddExpense,
  onOpenAuditDuplicates,
  onOpenDataHygiene,
}) => {
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);

  const effectivePayMethods =
    payMethods && payMethods.length > 0
      ? payMethods
      : ["Tunai", "Transfer", "QRIS", "Debit", "Kredit", "COD"];

  const activeUserObj = useMemo(
    () =>
      selectedUserId !== null && selectedUserId !== undefined
        ? users.find((u) => u.id === selectedUserId) || null
        : null,
    [users, selectedUserId]
  );

  const extraFilterCount =
    (selectedCategory ? 1 : 0) +
    (payMethod ? 1 : 0) +
    (selectedUserId !== null && selectedUserId !== undefined ? 1 : 0);

  const hasAnyFilter =
    Boolean(selectedCategory) ||
    Boolean(search) ||
    Boolean(status) ||
    Boolean(isReimbursement) ||
    Boolean(payMethod) ||
    (selectedUserId !== null && selectedUserId !== undefined);

  const hasDataTools = Boolean(onOpenDataHygiene || onOpenAuditDuplicates);

  const filterFields: FilterField[] = useMemo(
    () => [
      {
        id: "category",
        label: "Kategori",
        type: "select",
        options: categories.map((c) => ({
          label: categoryCoaMap?.[c]?.code
            ? `${c} (${categoryCoaMap[c].code})`
            : c,
          value: c,
        })),
      },
      {
        id: "status",
        label: "Status Pembayaran",
        type: "select",
        options: [
          { label: "Lunas", value: "Lunas" },
          { label: "Belum Lunas", value: "Belum Lunas" },
        ],
      },
      {
        id: "pay_method",
        label: "Metode Bayar",
        type: "select",
        options: effectivePayMethods.map((pm) => ({ label: pm, value: pm })),
      },
      {
        id: "user",
        label: "Penginput",
        type: "select",
        options: users.map((u) => ({ label: u.name, value: String(u.id) })),
      },
      {
        id: "month",
        label: "Bulan",
        type: "select",
        options: MONTH_NAMES.map((m, idx) => ({
          label: m,
          value: String(idx + 1),
        })),
      },
      {
        id: "year",
        label: "Tahun",
        type: "select",
        options: [2024, 2025, 2026, 2027].map((y) => ({
          label: String(y),
          value: String(y),
        })),
      },
      {
        id: "is_reimbursement",
        label: "Talangan (Reimburse)",
        type: "select",
        options: [
          { label: "Ya (Talangan)", value: "true" },
          { label: "Tidak (Bukan Talangan)", value: "false" },
        ],
      },
    ],
    [categories, categoryCoaMap, users, effectivePayMethods]
  );

  const filterQuery: FilterQuery = useMemo(() => {
    const rules: ReturnType<typeof createFilterRule>[] = [];
    if (selectedCategory) {
      rules.push(
        createFilterRule({
          id: "rule-cat",
          path: ["category"],
          operator: "is",
          value: selectedCategory,
        })
      );
    }
    if (status) {
      rules.push(
        createFilterRule({
          id: "rule-status",
          path: ["status"],
          operator: "is",
          value: status,
        })
      );
    }
    if (payMethod) {
      rules.push(
        createFilterRule({
          id: "rule-pay-method",
          path: ["pay_method"],
          operator: "is",
          value: payMethod,
        })
      );
    }
    if (selectedUserId !== null && selectedUserId !== undefined) {
      rules.push(
        createFilterRule({
          id: "rule-user",
          path: ["user"],
          operator: "is",
          value: String(selectedUserId),
        })
      );
    }
    if (month) {
      rules.push(
        createFilterRule({
          id: "rule-month",
          path: ["month"],
          operator: "is",
          value: String(month),
        })
      );
    }
    if (year) {
      rules.push(
        createFilterRule({
          id: "rule-year",
          path: ["year"],
          operator: "is",
          value: String(year),
        })
      );
    }
    if (isReimbursement !== null && isReimbursement !== undefined) {
      rules.push(
        createFilterRule({
          id: "rule-reimb",
          path: ["is_reimbursement"],
          operator: "is",
          value: isReimbursement ? "true" : "false",
        })
      );
    }
    return createFilterQuery(rules, "and");
  }, [
    selectedCategory,
    status,
    payMethod,
    selectedUserId,
    month,
    year,
    isReimbursement,
  ]);

  const handleQueryChange = (nextQuery: FilterQuery) => {
    let newCategory = "";
    let newStatus = "";
    let newPayMethod = "";
    let newUserId: number | null = null;
    let newMonth = month;
    let newYear = year;
    let newReimbursement: boolean | null = null;

    const traverse = (nodes: FilterNode[]) => {
      for (const node of nodes) {
        if (isFilterRule(node)) {
          const fieldId = node.path[0];
          const val = String(node.value ?? "");
          if (fieldId === "category") newCategory = val;
          if (fieldId === "status") newStatus = val;
          if (fieldId === "pay_method") newPayMethod = val;
          if (fieldId === "user") newUserId = val ? Number(val) : null;
          if (fieldId === "month") newMonth = Number(val) || month;
          if (fieldId === "year") newYear = Number(val) || year;
          if (fieldId === "is_reimbursement")
            newReimbursement =
              val === "true" ? true : val === "false" ? false : null;
        } else if (node.rules) {
          traverse(node.rules);
        }
      }
    };

    if (nextQuery?.rules) {
      traverse(nextQuery.rules);
    }

    if (newCategory !== selectedCategory) onCategoryChange(newCategory);
    if (newStatus !== status) onStatusChange(newStatus);
    if (newPayMethod !== (payMethod || "") && onPayMethodChange)
      onPayMethodChange(newPayMethod);
    if (newUserId !== selectedUserId && onUserChange) onUserChange(newUserId);
    if (newMonth !== month) onMonthChange(newMonth);
    if (newYear !== year) onYearChange(newYear);
    if (newReimbursement !== isReimbursement && onReimbursementChange)
      onReimbursementChange(newReimbursement);
  };

  return (
    <div className="bg-[var(--ledger-surface)] border border-[color:var(--ledger-hairline)] rounded-xl p-2.5 sm:px-3.5 sm:py-3 space-y-2">
      {/* Row 1: Search + Mobile Filter Toggle / Desktop Actions */}
      <div className="flex items-center gap-1.5 sm:gap-2">
        <div className="flex-1 min-w-0">
          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-[var(--ledger-muted)] pointer-events-none" />
            <Input
              placeholder="Cari barang, toko, no nota..."
              value={search}
              onChange={(e) => onSearchChange(e.target.value)}
              className="pl-8 pr-8 h-10 sm:h-9 rounded-lg bg-[var(--ledger-canvas)] sm:bg-[var(--ledger-surface)] border-[color:var(--ledger-hairline)] text-xs text-[var(--ledger-ink)]"
            />
            {search && (
              <button
                type="button"
                onClick={() => onSearchChange("")}
                aria-label="Hapus pencarian"
                className="absolute right-1.5 top-1/2 -translate-y-1/2 h-7 w-7 inline-flex items-center justify-center rounded-md text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Mobile (< md): Compact Filter Toggle + Grouped Data Tools Dropdown */}
        <button
          type="button"
          onClick={() => setMobileFiltersOpen((v) => !v)}
          aria-expanded={mobileFiltersOpen}
          aria-label="Filter lanjutan transaksi"
          className={cn(
            "md:hidden ledger-press min-h-[40px] px-2.5 rounded-lg border text-xs font-semibold inline-flex items-center gap-1.5 shrink-0",
            mobileFiltersOpen || extraFilterCount > 0
              ? "border-[var(--brand-soft-border)] bg-[var(--brand-soft)] text-[var(--brand-soft-ink)]"
              : "border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-[var(--ledger-ink)]"
          )}
        >
          <SlidersHorizontal className="w-3.5 h-3.5" />
          <span>Filter</span>
          {extraFilterCount > 0 && (
            <span className="text-[10px] font-bold tabular-nums px-1.5 py-0.2 rounded-full bg-[var(--brand-accent)] text-white">
              {extraFilterCount}
            </span>
          )}
        </button>

        {hasDataTools && (
          <div className="md:hidden shrink-0">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label="Alat rapikan dan audit data"
                  className="ledger-press min-h-[40px] w-10 rounded-lg border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-[var(--ledger-ink)] inline-flex items-center justify-center"
                >
                  <MoreHorizontal className="w-4 h-4" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                className="w-52 rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] p-1.5 shadow-xl"
              >
                <DropdownMenuLabel className="text-[11px] font-semibold text-[var(--ledger-muted)] px-2 py-1">
                  Alat Kualitas Data
                </DropdownMenuLabel>
                {onOpenDataHygiene && (
                  <DropdownMenuItem
                    onClick={onOpenDataHygiene}
                    className="min-h-[40px] text-xs gap-2 rounded-lg cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5 text-[var(--brand-accent-ink)]" />
                    <span>Rapikan Data &amp; Satuan</span>
                  </DropdownMenuItem>
                )}
                {onOpenAuditDuplicates && (
                  <DropdownMenuItem
                    onClick={onOpenAuditDuplicates}
                    className="min-h-[40px] text-xs gap-2 rounded-lg cursor-pointer"
                  >
                    <ShieldAlert className="w-3.5 h-3.5 text-[var(--signal-dp)]" />
                    <span>Audit Entri Duplikat</span>
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}

        {/* Desktop (md+): Advanced Filter + Grouped Tools + Primary CTA */}
        <div className="hidden md:flex items-center gap-1.5 shrink-0">
          <Filters
            variant="advanced"
            advancedMode="popover"
            advancedAlign="end"
            reorderable
            fields={filterFields}
            query={filterQuery}
            onQueryChange={handleQueryChange}
            className="[--filter-field-width:9rem] [--filter-operator-width:6.5rem] [--filter-value-width:11rem]"
          />

          {hasDataTools && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="rounded-lg gap-1.5 h-9 font-medium px-3 text-xs border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-[var(--ledger-ink)]"
                >
                  <Sparkles className="w-3.5 h-3.5 text-[var(--brand-accent-ink)]" />
                  <span>Alat Data</span>
                  <ChevronDown className="w-3 h-3 opacity-70" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                className="w-52 rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] p-1.5 shadow-lg"
              >
                {onOpenDataHygiene && (
                  <DropdownMenuItem
                    onClick={onOpenDataHygiene}
                    className="text-xs gap-2 py-2 rounded-lg cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5 text-[var(--brand-accent-ink)]" />
                    <span>Rapikan Data &amp; Satuan</span>
                  </DropdownMenuItem>
                )}
                {onOpenAuditDuplicates && (
                  <DropdownMenuItem
                    onClick={onOpenAuditDuplicates}
                    className="text-xs gap-2 py-2 rounded-lg cursor-pointer"
                  >
                    <ShieldAlert className="w-3.5 h-3.5 text-[var(--signal-dp)]" />
                    <span>Audit Entri Duplikat</span>
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          <Button
            onClick={onOpenAddExpense}
            size="sm"
            className="bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white rounded-lg gap-1.5 h-9 font-semibold px-3.5 text-xs shrink-0 ledger-press"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Tambah Catatan</span>
          </Button>
        </div>
      </div>

      <SearchMinCharHint query={search} />

      {/* Mobile (< md) Row 2: Single-Row Quick Status Chips + Active Filter Badges */}
      <div className="flex md:hidden items-center gap-1.5 overflow-x-auto no-scrollbar pt-0.5">
        <button
          type="button"
          onClick={() => {
            onStatusChange("");
            if (isReimbursement) onReimbursementChange?.(null);
          }}
          className={cn(
            "min-h-[36px] px-3 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 border transition-colors",
            status === "" && !isReimbursement
              ? "bg-[var(--ledger-ink)] text-[var(--ledger-surface)] border-[var(--ledger-ink)]"
              : "bg-[var(--ledger-canvas)] text-[var(--ledger-muted)] border-[color:var(--ledger-hairline)]"
          )}
        >
          Semua
        </button>
        <button
          type="button"
          onClick={() => {
            onStatusChange(status === "Belum Lunas" ? "" : "Belum Lunas");
            if (isReimbursement) onReimbursementChange?.(null);
          }}
          className={cn(
            "min-h-[36px] px-3 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 border transition-colors",
            status === "Belum Lunas"
              ? "bg-[#B4232C] text-white border-[#B4232C]"
              : "bg-[var(--ledger-canvas)] text-[var(--signal-unpaid)] border-[color:var(--ledger-hairline)]"
          )}
        >
          Belum Lunas
        </button>
        <button
          type="button"
          onClick={() => {
            onStatusChange(status === "Lunas" ? "" : "Lunas");
            if (isReimbursement) onReimbursementChange?.(null);
          }}
          className={cn(
            "min-h-[36px] px-3 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 border transition-colors",
            status === "Lunas"
              ? "bg-[var(--brand-accent)] text-white border-[var(--brand-accent)]"
              : "bg-[var(--ledger-canvas)] text-[var(--signal-cleared)] border-[color:var(--ledger-hairline)]"
          )}
        >
          Lunas
        </button>
        {onReimbursementChange && (
          <button
            type="button"
            onClick={() =>
              onReimbursementChange(isReimbursement ? null : true)
            }
            className={cn(
              "min-h-[36px] px-3 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 border inline-flex items-center gap-1 transition-colors",
              isReimbursement
                ? "bg-[#5C3D99] text-white border-[#5C3D99]"
                : "bg-[var(--ledger-canvas)] text-[var(--signal-talangan)] border-[color:var(--ledger-hairline)]"
            )}
          >
            <Tag className="w-3 h-3 shrink-0" />
            <span>Talangan</span>
          </button>
        )}

        {/* Active extra filter chips */}
        {selectedCategory && (
          <button
            type="button"
            onClick={() => onCategoryChange("")}
            className="min-h-[36px] px-2.5 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 border border-[var(--brand-soft-border)] bg-[var(--brand-soft)] text-[var(--brand-soft-ink)] inline-flex items-center gap-1"
          >
            <span>{selectedCategory}</span>
            <X className="w-3 h-3" />
          </button>
        )}
        {payMethod && onPayMethodChange && (
          <button
            type="button"
            onClick={() => onPayMethodChange("")}
            className="min-h-[36px] px-2.5 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 border border-[var(--brand-soft-border)] bg-[var(--brand-soft)] text-[var(--brand-soft-ink)] inline-flex items-center gap-1"
          >
            <span>{payMethod}</span>
            <X className="w-3 h-3" />
          </button>
        )}
        {activeUserObj && onUserChange && (
          <button
            type="button"
            onClick={() => onUserChange(null)}
            className="min-h-[36px] px-2.5 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 border border-[var(--brand-soft-border)] bg-[var(--brand-soft)] text-[var(--brand-soft-ink)] inline-flex items-center gap-1"
          >
            <span>{activeUserObj.name}</span>
            <X className="w-3 h-3" />
          </button>
        )}
      </div>

      {/* Mobile (< md) Collapsible Extra Filters Panel */}
      {mobileFiltersOpen && (
        <div className="md:hidden grid grid-cols-1 gap-2 pt-2 border-t border-[color:var(--ledger-hairline)]">
          <div className="grid grid-cols-2 gap-2">
            <select
              aria-label="Filter kategori pengeluaran"
              value={selectedCategory}
              onChange={(e) => onCategoryChange(e.target.value)}
              className="h-10 rounded-lg border border-[color:var(--ledger-hairline)] bg-[var(--ledger-canvas)] px-2.5 text-xs font-medium text-[var(--ledger-ink)] focus:outline-none focus:ring-2 focus:ring-ring"
            >
              <option value="">Semua Kategori</option>
              {categories.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>

            {onPayMethodChange && (
              <select
                aria-label="Filter metode pembayaran"
                value={payMethod || ""}
                onChange={(e) => onPayMethodChange(e.target.value)}
                className="h-10 rounded-lg border border-[color:var(--ledger-hairline)] bg-[var(--ledger-canvas)] px-2.5 text-xs font-medium text-[var(--ledger-ink)] focus:outline-none focus:ring-2 focus:ring-ring"
              >
                <option value="">Semua Metode</option>
                {effectivePayMethods.map((pm) => (
                  <option key={pm} value={pm}>
                    {pm}
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="flex items-center gap-2">
            {users && users.length > 0 && (
              <select
                aria-label="Filter penginput"
                value={
                  selectedUserId !== null && selectedUserId !== undefined
                    ? String(selectedUserId)
                    : ""
                }
                onChange={(e) =>
                  onUserChange?.(e.target.value ? Number(e.target.value) : null)
                }
                className="flex-1 h-10 rounded-lg border border-[color:var(--ledger-hairline)] bg-[var(--ledger-canvas)] px-2.5 text-xs font-medium text-[var(--ledger-ink)] focus:outline-none focus:ring-2 focus:ring-ring"
              >
                <option value="">Semua Penginput</option>
                {users.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name}
                  </option>
                ))}
              </select>
            )}

            {hasAnyFilter && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onReset}
                className="h-10 px-3 text-xs font-semibold text-[var(--signal-unpaid)] border-[var(--signal-unpaid-border)] shrink-0 gap-1"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset</span>
              </Button>
            )}
          </div>
        </div>
      )}

      {/* Desktop (md+) Quick Filter Selectors Row */}
      <div className="hidden md:flex flex-wrap items-center gap-2 pt-2 border-t border-[color:var(--ledger-hairline)]">
        <div className="flex items-center gap-1.5 text-xs text-[var(--ledger-muted)] mr-1">
          <Filter className="w-3.5 h-3.5" />
          <span>Filter Cepat:</span>
        </div>

        <select
          value={selectedCategory}
          onChange={(e) => onCategoryChange(e.target.value)}
          className="h-8 rounded-lg border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] px-2.5 text-xs font-medium text-[var(--ledger-ink)] focus:outline-none focus:ring-2 focus:ring-ring cursor-pointer max-w-[160px] truncate"
        >
          <option value="">Semua Kategori</option>
          {categories.map((cat) => (
            <option key={cat} value={cat}>
              {cat}
            </option>
          ))}
        </select>

        {onPayMethodChange && (
          <select
            value={payMethod || ""}
            onChange={(e) => onPayMethodChange(e.target.value)}
            className="h-8 rounded-lg border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] px-2.5 text-xs font-medium text-[var(--ledger-ink)] focus:outline-none focus:ring-2 focus:ring-ring cursor-pointer max-w-[150px] truncate"
            title="Filter Metode Bayar"
          >
            <option value="">Semua Metode</option>
            {effectivePayMethods.map((pm) => (
              <option key={pm} value={pm}>
                {pm}
              </option>
            ))}
          </select>
        )}

        {users && users.length > 0 && (
          <select
            value={
              selectedUserId !== null && selectedUserId !== undefined
                ? String(selectedUserId)
                : ""
            }
            onChange={(e) =>
              onUserChange?.(e.target.value ? Number(e.target.value) : null)
            }
            className="h-8 rounded-lg border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] px-2.5 text-xs font-medium text-[var(--ledger-ink)] focus:outline-none focus:ring-2 focus:ring-ring cursor-pointer max-w-[160px] truncate"
          >
            <option value="">Semua Penginput</option>
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </select>
        )}

        <div className="flex items-center gap-1 bg-[var(--ledger-recessed)] border border-[color:var(--ledger-hairline)] p-0.5 rounded-lg">
          <button
            type="button"
            onClick={() => onStatusChange("")}
            className={`px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors ${
              status === ""
                ? "bg-[var(--ledger-surface)] text-[var(--ledger-ink)] shadow-2xs font-semibold"
                : "text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
            }`}
          >
            Semua
          </button>
          <button
            type="button"
            onClick={() => onStatusChange("Lunas")}
            className={`px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors ${
              status === "Lunas"
                ? "bg-[var(--brand-accent)] text-white font-semibold"
                : "text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
            }`}
          >
            Lunas
          </button>
          <button
            type="button"
            onClick={() => onStatusChange("Belum Lunas")}
            className={`px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors ${
              status === "Belum Lunas"
                ? "bg-[#B4232C] text-white font-semibold"
                : "text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
            }`}
          >
            Belum Lunas
          </button>
        </div>

        {onReimbursementChange && (
          <button
            type="button"
            onClick={() =>
              onReimbursementChange(isReimbursement ? null : true)
            }
            className={`h-8 px-2.5 rounded-lg text-xs font-medium border transition-colors flex items-center gap-1.5 ${
              isReimbursement
                ? "bg-[#5C3D99] text-white border-[#5C3D99]"
                : "bg-[var(--ledger-surface)] text-[var(--ledger-muted)] border-[color:var(--ledger-hairline)] hover:text-[var(--ledger-ink)]"
            }`}
          >
            <Tag className="w-3.5 h-3.5 shrink-0" />
            <span>Talangan</span>
            {isReimbursement && (
              <span className="bg-white/20 text-[10px] px-1 rounded-full">
                Aktif
              </span>
            )}
          </button>
        )}

        {hasAnyFilter && (
          <Button
            variant="ghost"
            size="sm"
            onClick={onReset}
            className="h-8 px-2 text-xs text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)] gap-1 ml-auto"
          >
            <RotateCcw className="w-3 h-3" />
            Reset
          </Button>
        )}
      </div>
    </div>
  );
};
