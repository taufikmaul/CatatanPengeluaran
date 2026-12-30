import React, { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  api,
  createRack,
  getRackDetail,
  getStorefrontSkus,
  listRackAssetCandidates,
  listRacks,
  listUnassignedMaterials,
  setRackItems,
  updateRack,
} from "@/lib/api";
import type {
  MasterItem,
  RackAssetCandidate,
  RackType,
  RackZone,
  StorageRackSummary,
  StorefrontSkuItem,
} from "@/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { AdaptiveSelect, type SelectOptionItem } from "@/components/ui/searchable-select";
import {
  AlertCircle,
  Boxes,
  ExternalLink,
  Landmark,
  Layers,
  ListChecks,
  Package,
  Pencil,
  Plus,
  Printer,
  QrCode,
  Search,
  Store,
} from "lucide-react";
import { RackLabelPrintModal } from "./RackLabelPrintModal";
import { toast } from "sonner";

interface RackManagementViewProps {
  canManageRacks: boolean;
  searchQuery?: string;
  onOpenRackScan: (qrToken: string) => void;
  onOpenQrScanner?: () => void;
}

const ZONE_OPTIONS: Array<{ value: RackZone; label: string }> = [
  { value: "gudang", label: "Gudang" },
  { value: "dapur", label: "Dapur Produksi" },
  { value: "packing", label: "Area Packing" },
  { value: "display", label: "Display / Etalase" },
  { value: "lainnya", label: "Lainnya" },
];

export const RackManagementView: React.FC<RackManagementViewProps> = ({
  canManageRacks,
  searchQuery = "",
  onOpenRackScan,
  onOpenQrScanner,
}) => {
  const queryClient = useQueryClient();
  const [typeFilter, setTypeFilter] = useState<"all" | RackType>("all");
  const [zoneFilter, setZoneFilter] = useState<string>("all");

  // Create / Edit Rack dialog
  const [rackModalOpen, setRackModalOpen] = useState(false);
  const [editingRack, setEditingRack] = useState<StorageRackSummary | null>(null);
  const [selectedAssetId, setSelectedAssetId] = useState<string>("none");
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [rackType, setRackType] = useState<RackType>("material");
  const [zone, setZone] = useState<RackZone>("gudang");
  const [description, setDescription] = useState("");

  // Assign items dialog
  const [assignRack, setAssignRack] = useState<StorageRackSummary | null>(null);
  const [itemPickerSearch, setItemPickerSearch] = useState("");
  const [selectedEntries, setSelectedEntries] = useState<
    Record<
      number,
      {
        min_qty: string;
        tracking_mode: "bom_log" | "sync_global" | "display_stock";
        layer_label: string;
      }
    >
  >({});

  // Print QR modal
  const [printRacks, setPrintRacks] = useState<StorageRackSummary[] | null>(null);
  const [showUnassignedDialog, setShowUnassignedDialog] = useState(false);

  const racksQuery = useQuery({
    queryKey: ["racks"],
    queryFn: () => listRacks({ include_inactive: false }),
  });

  const assetCandidatesQuery = useQuery({
    queryKey: ["rack-asset-candidates"],
    queryFn: () => listRackAssetCandidates(),
    enabled: canManageRacks,
  });

  const assetCandidates: RackAssetCandidate[] = assetCandidatesQuery.data || [];

  const unassignedQuery = useQuery({
    queryKey: ["unassigned-materials"],
    queryFn: () => listUnassignedMaterials(),
  });

  const masterItemsQuery = useQuery({
    queryKey: ["master-items-for-rack"],
    queryFn: async () => {
      const res = await api.get<{ ok: boolean; data: MasterItem[] }>("/master-items");
      return res.data.data || [];
    },
    enabled: Boolean(assignRack && assignRack.rack_type === "material"),
  });

  const storefrontSkusQuery = useQuery({
    queryKey: ["storefront-skus-for-rack"],
    queryFn: async () => {
      const res = await getStorefrontSkus(false);
      return res.items || [];
    },
    enabled: Boolean(assignRack && assignRack.rack_type === "display"),
  });

  const racks = useMemo(() => {
    const all = racksQuery.data || [];
    const q = searchQuery.trim().toLowerCase();
    return all.filter((r) => {
      if (typeFilter !== "all" && r.rack_type !== typeFilter) return false;
      if (zoneFilter !== "all" && r.zone !== zoneFilter) return false;
      if (q) {
        const hay = `${r.code} ${r.name} ${r.zone} ${r.asset_code || ""} ${r.asset_name || ""} ${(r.item_names || []).join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [racksQuery.data, typeFilter, zoneFilter, searchQuery]);

  const openCreateModal = () => {
    setEditingRack(null);
    setSelectedAssetId("none");
    setCode("");
    setName("");
    setRackType("material");
    setZone("gudang");
    setDescription("");
    setRackModalOpen(true);
  };

  const openEditModal = (r: StorageRackSummary) => {
    setEditingRack(r);
    setSelectedAssetId(r.fixed_asset_id ? String(r.fixed_asset_id) : "none");
    setCode(r.code);
    setName(r.name);
    setRackType(r.rack_type);
    setZone(r.zone);
    setDescription(r.description || "");
    setRackModalOpen(true);
  };

  const handleSelectAssetForRack = (val: string) => {
    setSelectedAssetId(val);
    if (val === "none") return;
    const picked = assetCandidates.find((a) => String(a.id) === val);
    if (!picked) return;
    if (!editingRack) {
      if (!code.trim() || code.startsWith("AST-")) {
        setCode(picked.asset_code);
      }
      if (!name.trim() || assetCandidates.some((a) => a.name === name.trim())) {
        setName(picked.name);
      }
      setRackType(picked.suggested_rack_type);
      setZone(picked.suggested_zone);
    }
  };

  const openAssignModal = async (r: StorageRackSummary) => {
    setAssignRack(r);
    setItemPickerSearch("");
    try {
      const detail = await getRackDetail(r.id, 5);
      const next: Record<
        number,
        { min_qty: string; tracking_mode: "bom_log" | "sync_global" | "display_stock"; layer_label: string }
      > = {};
      for (const it of detail.items || []) {
        const refId = it.master_item_id ?? it.storefront_sku_id;
        if (!refId) continue;
        next[refId] = {
          min_qty: it.min_qty !== null && it.min_qty !== undefined ? String(it.min_qty) : "",
          tracking_mode: it.tracking_mode,
          layer_label: it.layer_label || "",
        };
      }
      setSelectedEntries(next);
    } catch {
      toast.error("Gagal memuat isi rak saat ini.");
    }
  };

  const saveRackMutation = useMutation({
    mutationFn: () => {
      const assetId = selectedAssetId !== "none" ? Number(selectedAssetId) : null;
      if (editingRack) {
        return updateRack(editingRack.id, {
          code: code.trim(),
          name: name.trim(),
          rack_type: rackType,
          zone,
          fixed_asset_id: assetId,
          description: description.trim(),
        });
      }
      return createRack({
        code: code.trim(),
        name: name.trim(),
        rack_type: rackType,
        zone,
        fixed_asset_id: assetId,
        description: description.trim(),
      });
    },
    onSuccess: () => {
      toast.success(editingRack ? "Data rak diperbarui." : "Rak baru berhasil dibuat.");
      setRackModalOpen(false);
      queryClient.invalidateQueries({ queryKey: ["racks"] });
      queryClient.invalidateQueries({ queryKey: ["rack-asset-candidates"] });
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.detail || "Gagal menyimpan data rak.");
    },
  });

  const saveItemsMutation = useMutation({
    mutationFn: () => {
      if (!assignRack) throw new Error("Rak belum dipilih.");
      const entries = Object.entries(selectedEntries).map(([idStr, cfg], idx) => ({
        master_item_id: assignRack.rack_type === "material" ? Number(idStr) : null,
        storefront_sku_id: assignRack.rack_type === "display" ? Number(idStr) : null,
        min_qty: cfg.min_qty ? Number(cfg.min_qty) : null,
        tracking_mode: cfg.tracking_mode,
        layer_label: cfg.layer_label.trim() || null,
        sort_order: idx,
      }));
      return setRackItems(assignRack.id, { items: entries });
    },
    onSuccess: () => {
      toast.success("Daftar isi rak berhasil disimpan.");
      setAssignRack(null);
      queryClient.invalidateQueries({ queryKey: ["racks"] });
      queryClient.invalidateQueries({ queryKey: ["unassigned-materials"] });
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.detail || "Gagal menyimpan isi rak.");
    },
  });

  const toggleItemSelection = (refId: number) => {
    setSelectedEntries((prev) => {
      const next = { ...prev };
      if (next[refId]) {
        delete next[refId];
      } else {
        next[refId] = {
          min_qty: "",
          tracking_mode: assignRack?.rack_type === "display" ? "display_stock" : "bom_log",
          layer_label: "",
        };
      }
      return next;
    });
  };

  const assetSelectOptions = useMemo<SelectOptionItem[]>(() => {
    return [
      {
        value: "none",
        label: "Rak Manual (Tanpa Tautan Aset)",
        sublabel: "Buat kode & nama rak sendiri",
      },
      ...assetCandidates.map((a) => ({
        value: String(a.id),
        label: `${a.name}`,
        sublabel: `${a.asset_code} · ${a.location}${a.brand_model ? ` · ${a.brand_model}` : ""}`,
        badge: a.linked_rack_count > 0 ? a.linked_rack_codes.join(", ") : a.asset_group,
        keywords: `${a.asset_code} ${a.name} ${a.asset_group} ${a.location} ${a.brand_model || ""}`,
      })),
    ];
  }, [assetCandidates]);

  const unassignedItems = unassignedQuery.data || [];

  const filteredPickerItems = useMemo(() => {
    const q = itemPickerSearch.trim().toLowerCase();
    if (assignRack?.rack_type === "display") {
      const list: StorefrontSkuItem[] = storefrontSkusQuery.data || [];
      return list
        .filter((s) => !q || `${s.name} ${s.category}`.toLowerCase().includes(q))
        .map((s) => ({
          id: s.id,
          title: s.name,
          subtitle: `${s.category} · ${s.unit}`,
        }));
    }
    const list: MasterItem[] = masterItemsQuery.data || [];
    return list
      .filter((m) => !q || `${m.item_name} ${m.category}`.toLowerCase().includes(q))
      .map((m) => ({
        id: m.id,
        title: m.item_name,
        subtitle: `${m.category} · ${m.satuan_resep || m.satuan_ecer || m.satuan_beli}`,
      }));
  }, [assignRack?.rack_type, itemPickerSearch, masterItemsQuery.data, storefrontSkusQuery.data]);

  return (
    <div className="space-y-4">
      {/* Banner Barang Belum Ditempatkan */}
      {unassignedItems.length > 0 && (
        <Card className="rounded-xl border-[var(--signal-dp-border)] bg-[var(--signal-dp-soft)] shadow-none">
          <CardContent className="p-3.5 space-y-2.5">
            <div className="text-[11px] leading-snug text-[var(--signal-dp)]">
              <strong className="font-bold">
                {unassignedItems.length} barang belum masuk rak.
              </strong>{" "}
              Scan QR rak tujuan lalu pilih Restock.
            </div>
            <div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setShowUnassignedDialog(true)}
                className="w-full sm:w-auto min-h-[40px] rounded-xl text-xs font-semibold bg-[var(--ledger-surface)]"
              >
                Lihat Daftar ({unassignedItems.length})
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Toolbar Rak */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2">
          <Select value={typeFilter} onValueChange={(v) => setTypeFilter(v as "all" | RackType)}>
            <SelectTrigger className="h-11 sm:h-10 w-full sm:w-[165px] rounded-xl text-xs bg-[var(--ledger-surface)]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all" className="text-xs">Semua Tipe Rak</SelectItem>
              <SelectItem value="material" className="text-xs">Bahan &amp; Kemasan</SelectItem>
              <SelectItem value="display" className="text-xs">Display Produk</SelectItem>
            </SelectContent>
          </Select>

          <Select value={zoneFilter} onValueChange={setZoneFilter}>
            <SelectTrigger className="h-11 sm:h-10 w-full sm:w-[155px] rounded-xl text-xs bg-[var(--ledger-surface)]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all" className="text-xs">Semua Zona</SelectItem>
              {ZONE_OPTIONS.map((z) => (
                <SelectItem key={z.value} value={z.value} className="text-xs">
                  {z.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onOpenQrScanner && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onOpenQrScanner}
              className="min-h-[40px] rounded-xl text-xs font-semibold gap-1.5"
            >
              <QrCode className="w-4 h-4 text-[var(--brand-accent-ink)]" />
              Scan QR Rak
            </Button>
          )}
          {canManageRacks && racks.length > 0 && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setPrintRacks(racks)}
              className="min-h-[40px] rounded-xl text-xs font-semibold gap-1.5"
            >
              <Printer className="w-4 h-4" />
              Cetak Semua QR ({racks.length})
            </Button>
          )}
          {canManageRacks && (
            <Button
              type="button"
              size="sm"
              onClick={openCreateModal}
              className="min-h-[40px] rounded-xl bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white text-xs font-semibold gap-1.5"
            >
              <Plus className="w-4 h-4" />
              Tambah Rak
            </Button>
          )}
        </div>
      </div>

      {/* State Loading / Error / Empty */}
      {racksQuery.isLoading ? (
        <div className="p-8 text-center text-xs text-[var(--ledger-muted)] rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)]">
          Memuat daftar rak...
        </div>
      ) : racksQuery.isError ? (
        <div className="p-4 rounded-xl border border-[var(--signal-unpaid-border)] bg-[var(--signal-unpaid-soft)] text-xs text-[var(--signal-unpaid)] flex items-center justify-between">
          <span className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4" /> Gagal memuat data rak.
          </span>
          <Button type="button" variant="outline" size="sm" onClick={() => racksQuery.refetch()}>
            Coba Lagi
          </Button>
        </div>
      ) : racks.length === 0 ? (
        <div className="p-8 text-center rounded-xl border border-dashed border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] space-y-2">
          <Boxes className="w-8 h-8 text-[var(--ledger-muted)] mx-auto" />
          <p className="text-sm font-bold text-[var(--ledger-ink)]">Belum ada rak terdaftar</p>
          <p className="text-[11px] leading-snug text-[var(--ledger-muted)] max-w-md mx-auto">
            {canManageRacks
              ? "Buat rak bahan/kemasan atau display, atur isi, lalu cetak stiker QR."
              : "Hubungi Staff Manager atau Owner untuk daftar rak."}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          {racks.map((rack) => (
            <Card
              key={rack.id}
              className="rounded-xl border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] shadow-none flex flex-col justify-between"
            >
              <CardContent className="p-4 flex-1 flex flex-col justify-between gap-3">
              <div className="space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <Badge className="font-mono text-[11px] bg-[var(--ledger-anchor)] text-[var(--ledger-anchor-ink)] hover:bg-[var(--ledger-anchor)]">
                        {rack.code}
                      </Badge>
                      <Badge variant="outline" className="text-[10px] gap-1">
                        {rack.rack_type === "display" ? (
                          <Store className="w-3 h-3" />
                        ) : (
                          <Package className="w-3 h-3" />
                        )}
                        {rack.rack_type === "display" ? "Display Produk" : "Bahan/Kemasan"}
                      </Badge>
                      <Badge variant="outline" className="text-[10px] capitalize">
                        {rack.zone}
                      </Badge>
                      {rack.asset_code && (
                        <Badge
                          variant="outline"
                          className="text-[10px] gap-1 border-[var(--brand-soft-border)] bg-[var(--brand-soft)] text-[var(--brand-soft-ink)]"
                          title={rack.asset_name || rack.asset_code}
                        >
                          <Landmark className="w-2.5 h-2.5" />
                          {rack.asset_code}
                        </Badge>
                      )}
                    </div>
                    <h4 className="text-sm font-bold text-[var(--ledger-ink)] truncate">
                      {rack.name}
                    </h4>
                  </div>

                  {rack.low_stock_count > 0 && (
                    <Badge
                      variant="outline"
                      className="text-[10px] border-[var(--signal-unpaid-border)] bg-[var(--signal-unpaid-soft)] text-[var(--signal-unpaid)] shrink-0"
                    >
                      {rack.low_stock_count} Menipis
                    </Badge>
                  )}
                </div>

                {rack.description && (
                  <p className="text-[11px] text-[var(--ledger-muted)] line-clamp-2">
                    {rack.description}
                  </p>
                )}

                <div className="p-2.5 rounded-xl bg-[var(--ledger-recessed)] border border-[color:var(--ledger-hairline)] text-xs space-y-1">
                  <div className="text-[11px] font-semibold text-[var(--ledger-muted)]">
                    Isi Rak ({rack.item_count} item)
                  </div>
                  {rack.item_names.length === 0 ? (
                    <p className="text-[11px] italic text-[var(--ledger-muted)]">
                      Belum ada item di-set.
                    </p>
                  ) : (
                    <p className="text-[11px] leading-snug text-[var(--ledger-ink)] line-clamp-3">
                      {(rack.item_entries && rack.item_entries.length > 0
                        ? rack.item_entries.map((e) =>
                            e.layer_label ? `[${e.layer_label}] ${e.name}` : e.name
                          )
                        : rack.item_names
                      ).join(" · ")}
                    </p>
                  )}
                </div>
              </div>

              <div className="space-y-2 pt-2.5 border-t border-[color:var(--ledger-hairline)]">
                <Button
                  type="button"
                  size="sm"
                  onClick={() => onOpenRackScan(rack.qr_token)}
                  className="w-full min-h-[42px] rounded-xl bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white text-xs font-semibold gap-1.5"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  Buka Kartu Stok
                </Button>

                {canManageRacks && (
                  <div className="grid grid-cols-3 gap-1.5">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => openAssignModal(rack)}
                      className="min-h-[40px] rounded-xl text-xs gap-1"
                    >
                      <ListChecks className="w-3.5 h-3.5" />
                      Atur Isi
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setPrintRacks([rack])}
                      className="min-h-[40px] rounded-xl text-xs gap-1"
                      aria-label={`Cetak QR ${rack.name}`}
                    >
                      <Printer className="w-3.5 h-3.5" />
                      Cetak QR
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => openEditModal(rack)}
                      className="min-h-[40px] rounded-xl text-xs gap-1"
                      aria-label={`Edit ${rack.name}`}
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      Edit
                    </Button>
                  </div>
                )}
              </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {/* Modal Tambah/Edit Rak */}
      <Dialog open={rackModalOpen} onOpenChange={setRackModalOpen}>
        <DialogContent className="max-w-md rounded-2xl">
          <DialogHeader>
            <DialogTitle className="text-base font-bold">
              {editingRack ? `Edit Rak · ${editingRack.code}` : "Tambah Rak Baru"}
            </DialogTitle>
            <DialogDescription className="text-xs">
              Tentukan kode, nama, tipe isi rak (Bahan/Kemasan atau Display Produk), dan zona penempatan.
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              saveRackMutation.mutate();
            }}
            className="space-y-3"
          >
            <div className="space-y-1">
              <Label className="text-xs flex items-center gap-1.5">
                <Landmark className="w-3.5 h-3.5 text-[var(--brand-accent-ink)]" />
                Pilih dari Aset Fisik (opsional)
              </Label>
              {assetCandidatesQuery.isLoading ? (
                <div className="h-10 rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-canvas)] px-3 flex items-center text-xs text-[var(--ledger-muted)]">
                  Memuat daftar aset...
                </div>
              ) : assetCandidates.length > 0 ? (
                <AdaptiveSelect
                  value={selectedAssetId}
                  onValueChange={handleSelectAssetForRack}
                  options={assetSelectOptions}
                  searchable={true}
                  placeholder="Pilih chiller, showcase, atau rak aset..."
                  searchPlaceholder="Cari kode aset, nama, lokasi, atau merk..."
                  emptyText="Aset fisik tidak ditemukan."
                  triggerClassName="h-10 rounded-xl text-xs"
                />
              ) : (
                <div className="rounded-xl border border-dashed border-[color:var(--ledger-hairline)] bg-[var(--ledger-canvas)] px-3 py-2 text-[11px] leading-snug text-[var(--ledger-muted)]">
                  Belum ada aset fisik aktif di Inventaris Aset. Anda tetap bisa buat rak manual di bawah.
                </div>
              )}
              <p className="text-[10.5px] leading-snug text-[var(--ledger-muted)]">
                Cari &amp; pilih chiller, showcase, freezer, atau rak aset sebagai tempat bahan, kemasan, atau produk.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div className="space-y-1">
                <Label className="text-xs">Kode Rak *</Label>
                <Input
                  value={code}
                  onChange={(e) => setCode(e.target.value.toUpperCase())}
                  placeholder="mis: GDG-A1"
                  className="h-10 rounded-xl text-sm font-mono"
                  required
                />
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Tipe Rak</Label>
                <Select
                  value={rackType}
                  onValueChange={(v) => {
                    const nextType = v as RackType;
                    setRackType(nextType);
                    if (nextType === "display") setZone("display");
                    else if (zone === "display") setZone("gudang");
                  }}
                >
                  <SelectTrigger className="h-10 rounded-xl text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="material" className="text-xs">Bahan &amp; Kemasan</SelectItem>
                    <SelectItem value="display" className="text-xs">Display Produk</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-1">
              <Label className="text-xs">Nama Rak *</Label>
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="mis: Rak Tepung & Gula Gudang Utama"
                className="h-10 rounded-xl text-sm"
                required
              />
            </div>

            <div className="space-y-1">
              <Label className="text-xs">Zona</Label>
              <Select value={zone} onValueChange={(v) => setZone(v as RackZone)}>
                <SelectTrigger className="h-10 rounded-xl text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {ZONE_OPTIONS.map((z) => (
                    <SelectItem key={z.value} value={z.value} className="text-xs">
                      {z.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1">
              <Label className="text-xs">Keterangan (opsional)</Label>
              <Textarea
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Catatan lokasi atau jenis barang..."
                className="text-xs rounded-xl"
              />
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setRackModalOpen(false)}>
                Batal
              </Button>
              <Button
                type="submit"
                disabled={saveRackMutation.isPending}
                className="bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white"
              >
                {saveRackMutation.isPending ? "Menyimpan..." : "Simpan Rak"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Modal Set Isi Item Rak */}
      <Dialog open={Boolean(assignRack)} onOpenChange={() => setAssignRack(null)}>
        <DialogContent className="max-w-2xl max-h-[90vh] flex flex-col rounded-2xl">
          <DialogHeader>
            <DialogTitle className="text-base font-bold">
              Atur Isi Rak · {assignRack?.code} ({assignRack?.name})
            </DialogTitle>
            <DialogDescription className="text-xs">
              Pilih {assignRack?.rack_type === "display" ? "produk display" : "bahan/kemasan"} yang disimpan di rak ini.
            </DialogDescription>
          </DialogHeader>

          <div className="relative">
            <Search className="w-4 h-4 text-[var(--ledger-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
            <Input
              value={itemPickerSearch}
              onChange={(e) => setItemPickerSearch(e.target.value)}
              placeholder="Cari nama barang..."
              className="pl-9 h-10 rounded-xl text-xs"
            />
          </div>

          <div className="flex-1 overflow-y-auto space-y-2 pr-1 max-h-[45vh]">
            {filteredPickerItems.map((item) => {
              const selected = selectedEntries[item.id];
              return (
                <div
                  key={item.id}
                  className={`p-2.5 rounded-xl border text-xs space-y-2 transition-colors ${
                    selected
                      ? "border-[var(--brand-soft-border)] bg-[var(--brand-soft)]/30"
                      : "border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)]"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor={`pick-rack-item-${item.id}`}
                      className="flex items-center gap-2.5 text-left flex-1 min-w-0 cursor-pointer"
                    >
                      <Checkbox
                        id={`pick-rack-item-${item.id}`}
                        checked={Boolean(selected)}
                        onCheckedChange={() => toggleItemSelection(item.id)}
                      />
                      <div className="min-w-0">
                        <div className="font-bold text-[var(--ledger-ink)] truncate">
                          {item.title}
                        </div>
                        <div className="text-[10.5px] text-[var(--ledger-muted)] truncate">
                          {item.subtitle}
                        </div>
                      </div>
                    </label>
                  </div>

                  {selected && (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pl-6 pt-1">
                      <div>
                        <label className="text-[10px] font-semibold text-[var(--ledger-muted)] flex items-center gap-1 mb-0.5">
                          <Layers className="w-3 h-3" />
                          Layer Rak (opsional)
                        </label>
                        <Input
                          value={selected.layer_label}
                          onChange={(e) =>
                            setSelectedEntries((prev) => ({
                              ...prev,
                              [item.id]: { ...prev[item.id], layer_label: e.target.value },
                            }))
                          }
                          placeholder="mis: Layer 1, Atas..."
                          list="rack-layer-presets"
                          className="h-8 text-xs rounded-lg bg-[var(--ledger-surface)]"
                        />
                      </div>

                      <div>
                        <label className="text-[10px] font-semibold text-[var(--ledger-muted)] block mb-0.5">
                          Batas Minimum (opsional)
                        </label>
                        <Input
                          type="number"
                          min={0}
                          step="any"
                          value={selected.min_qty}
                          onChange={(e) =>
                            setSelectedEntries((prev) => ({
                              ...prev,
                              [item.id]: { ...prev[item.id], min_qty: e.target.value },
                            }))
                          }
                          placeholder="Qty min"
                          className="h-8 text-xs rounded-lg bg-[var(--ledger-surface)]"
                        />
                      </div>

                      {assignRack?.rack_type === "material" && (
                        <div>
                          <label className="text-[10px] font-semibold text-[var(--ledger-muted)] block mb-0.5">
                            Mode Potong Saat Ambil
                          </label>
                          <Select
                            value={selected.tracking_mode}
                            onValueChange={(val) =>
                              setSelectedEntries((prev) => ({
                                ...prev,
                                [item.id]: {
                                  ...prev[item.id],
                                  tracking_mode: val as "bom_log" | "sync_global",
                                },
                              }))
                            }
                          >
                            <SelectTrigger className="h-8 text-xs rounded-lg bg-[var(--ledger-surface)]">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="bom_log" className="text-xs">
                                Log Rak (Anti Double-Cut BOM)
                              </SelectItem>
                              <SelectItem value="sync_global" className="text-xs">
                                Potong Stok Global (Non-BOM)
                              </SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
            <datalist id="rack-layer-presets">
              <option value="Layer 1 (Atas)" />
              <option value="Layer 2" />
              <option value="Layer 3" />
              <option value="Layer 4 (Bawah)" />
              <option value="Rak Pintu" />
            </datalist>
          </div>

          <DialogFooter className="pt-2 border-t border-[color:var(--ledger-hairline)]">
            <div className="flex-1 text-xs text-[var(--ledger-muted)] self-center">
              Terpilih: <strong>{Object.keys(selectedEntries).length} item</strong>
            </div>
            <Button type="button" variant="outline" onClick={() => setAssignRack(null)}>
              Batal
            </Button>
            <Button
              type="button"
              disabled={saveItemsMutation.isPending}
              onClick={() => saveItemsMutation.mutate()}
              className="bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white"
            >
              {saveItemsMutation.isPending ? "Menyimpan..." : "Simpan Isi Rak"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Modal Daftar Barang Belum Ditempatkan */}
      <Dialog open={showUnassignedDialog} onOpenChange={setShowUnassignedDialog}>
        <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto rounded-2xl">
          <DialogHeader>
            <DialogTitle className="text-base font-bold">
              Barang Belum Ditempatkan di Rak ({unassignedItems.length})
            </DialogTitle>
            <DialogDescription className="text-xs">
              Selisih antara stok global yang sudah diterima dan total stok yang sudah masuk ke rak.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            {unassignedItems.map((it) => (
              <div
                key={it.master_item_id}
                className="p-3 rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-recessed)] flex items-center justify-between gap-2 text-xs"
              >
                <div className="min-w-0">
                  <div className="font-bold text-[var(--ledger-ink)] truncate">{it.item_name}</div>
                  <div className="text-[11px] text-[var(--ledger-muted)]">
                    {it.category} · Total Global: {it.global_qty_base} {it.base_unit} · Di Rak:{" "}
                    {it.allocated_rack_qty_base} {it.base_unit}
                  </div>
                </div>
                <Badge className="bg-[var(--signal-dp-soft)] text-[var(--signal-dp)] border border-[var(--signal-dp-border)] shrink-0">
                  +{it.unassigned_qty_base} {it.base_unit}
                </Badge>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      {/* Modal Cetak Stiker QR */}
      <RackLabelPrintModal
        isOpen={Boolean(printRacks)}
        onClose={() => setPrintRacks(null)}
        racks={printRacks || []}
      />
    </div>
  );
};
