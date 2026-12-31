import React, { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { executeRackTransaction, getRackByQrToken } from "@/lib/api";
import { canRoleAccessRackQr } from "@/lib/roleAccess";
import { formatDateId, formatUnitShort } from "@/lib/formatters";
import type { RackActionType, StorageRackItem } from "@/types";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
import { AdaptiveSelect } from "@/components/ui/searchable-select";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRightLeft,
  Boxes,
  ClipboardCheck,
  History,
  Landmark,
  Layers,
  Loader2,
  PackageMinus,
  PackagePlus,
  RotateCcw,
  Trash2,
  WifiOff,
} from "lucide-react";
import { BrandMark } from "@/components/common/BrandLogo";
import { toast } from "sonner";

interface RackQrScanPageProps {
  qrToken: string;
  isAuthenticated: boolean;
  userRole?: string | null;
  needsTelegramConnect?: boolean;
  onOpenTelegramConnect?: () => void;
  onRequireLogin: () => void;
  onBackToDashboard?: () => void;
}

const ACTION_CONFIG: Record<
  RackActionType,
  { label: string; badge: string; toneClass: string; icon: React.ReactNode }
> = {
  ambil: {
    label: "Ambil",
    badge: "Ambil",
    toneClass: "bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white",
    icon: <PackageMinus className="w-3.5 h-3.5" />,
  },
  kembalikan: {
    label: "Kembalikan",
    badge: "Kembali",
    toneClass: "border-[var(--signal-cleared-border)] text-[var(--signal-cleared)] bg-[var(--signal-cleared-soft)]",
    icon: <RotateCcw className="w-3.5 h-3.5" />,
  },
  restock: {
    label: "Restock",
    badge: "Restock",
    toneClass: "border-[var(--brand-soft-border)] text-[var(--brand-soft-ink)] bg-[var(--brand-soft)]",
    icon: <PackagePlus className="w-3.5 h-3.5" />,
  },
  waste: {
    label: "Waste",
    badge: "Waste",
    toneClass: "border-[var(--signal-unpaid-border)] text-[var(--signal-unpaid)] bg-[var(--signal-unpaid-soft)]",
    icon: <Trash2 className="w-3.5 h-3.5" />,
  },
  opname: {
    label: "Opname",
    badge: "Opname",
    toneClass: "border-[var(--signal-dp-border)] text-[var(--signal-dp)] bg-[var(--signal-dp-soft)]",
    icon: <ClipboardCheck className="w-3.5 h-3.5" />,
  },
  pindah: {
    label: "Pindah",
    badge: "Pindah",
    toneClass: "border-[var(--signal-transfer-border)] text-[var(--signal-transfer)] bg-[var(--signal-transfer-soft)]",
    icon: <ArrowRightLeft className="w-3.5 h-3.5" />,
  },
};

function fmtQty(v: number): string {
  if (Math.abs(v) < 0.0001) return "0";
  return Number(v.toFixed(2)).toLocaleString("id-ID");
}

export const RackQrScanPage: React.FC<RackQrScanPageProps> = ({
  qrToken,
  isAuthenticated,
  userRole,
  needsTelegramConnect = false,
  onOpenTelegramConnect,
  onRequireLogin,
  onBackToDashboard,
}) => {
  const queryClient = useQueryClient();
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== "undefined" ? navigator.onLine : true
  );
  const [activeTx, setActiveTx] = useState<{
    item: StorageRackItem;
    action: RackActionType;
  } | null>(null);
  const [layerFilter, setLayerFilter] = useState<string>("ALL");

  const [qty, setQty] = useState("1");
  const [unitSelection, setUnitSelection] = useState("");
  const [targetRackId, setTargetRackId] = useState("");
  const [syncToGlobal, setSyncToGlobal] = useState(false);
  const [notes, setNotes] = useState("");

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["rack-qr-detail", qrToken],
    queryFn: () => getRackByQrToken(qrToken, 50),
    enabled: isAuthenticated && canRoleAccessRackQr(userRole),
    retry: 1,
  });

  const openActionModal = (item: StorageRackItem, action: RackActionType) => {
    setActiveTx({ item, action });
    setQty(action === "opname" ? String(item.current_qty_base) : "1");
    const firstUnit = item.unit_options?.[0];
    setUnitSelection(
      firstUnit ? `${firstUnit.unit}::${firstUnit.packaging_id ?? ""}` : `${item.base_unit}::`
    );
    setTargetRackId(data?.other_racks?.[0] ? String(data.other_racks[0].id) : "");
    setSyncToGlobal(false);
    setNotes("");
  };

  const txMutation = useMutation({
    mutationFn: () => {
      if (!data?.rack || !activeTx) throw new Error("Data transaksi belum lengkap.");
      if (!isOnline) throw new Error("Koneksi sedang offline. Tidak dapat menyimpan mutasi stok.");
      const [unitVal, pkgIdStr] = unitSelection.split("::");
      return executeRackTransaction(data.rack.id, {
        rack_item_id: activeTx.item.id,
        action: activeTx.action,
        qty: Number(qty),
        unit: unitVal || activeTx.item.base_unit,
        packaging_id: pkgIdStr ? Number(pkgIdStr) : null,
        target_rack_id: activeTx.action === "pindah" && targetRackId ? Number(targetRackId) : null,
        sync_to_global: activeTx.action === "opname" ? syncToGlobal : false,
        notes: notes.trim() || undefined,
      });
    },
    onSuccess: (res) => {
      toast.success(
        `${ACTION_CONFIG[activeTx!.action].label} berhasil. Saldo rak kini ${fmtQty(
          res.transaction?.balance_after_base ?? 0
        )} ${activeTx!.item.base_unit}.`
      );
      if (res.transaction?.warning) {
        toast.warning(res.transaction.warning);
      }
      setActiveTx(null);
      refetch();
      queryClient.invalidateQueries({ queryKey: ["racks"] });
      queryClient.invalidateQueries({ queryKey: ["inventory"] });
      queryClient.invalidateQueries({ queryKey: ["unassigned-materials"] });
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.detail || err?.message || "Gagal menyimpan transaksi rak.");
    },
  });

  if (!isAuthenticated) {
    return (
      <div className="min-h-[100dvh] bg-[var(--ledger-canvas)] flex items-center justify-center p-6">
        <Card className="max-w-md w-full border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)]">
          <CardContent className="p-6 text-center space-y-4">
            <div className="mx-auto flex justify-center">
              <BrandMark size={46} />
            </div>
            <div className="space-y-1">
              <h1 className="text-base font-bold text-[var(--ledger-ink)]">
                Login Wajib untuk Scan Rak
              </h1>
              <p className="text-[11px] leading-snug text-[var(--ledger-muted)]">
                Masuk dengan sidik jari atau PIN staf untuk mencatat transaksi.
              </p>
            </div>
            <Button
              type="button"
              onClick={onRequireLogin}
              className="w-full min-h-[44px] rounded-xl bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white font-semibold text-sm"
            >
              Masuk Sekarang
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (isLoading) {
    return (
      <div className="min-h-[100dvh] bg-[var(--ledger-canvas)] flex items-center justify-center p-6">
        <div className="flex flex-col items-center gap-3 text-[var(--ledger-muted)]">
          <Loader2 className="w-7 h-7 animate-spin text-[var(--brand-accent-ink)]" />
          <p className="text-sm font-medium">Memuat kartu stok rak...</p>
        </div>
      </div>
    );
  }

  if (isError || !data?.rack) {
    return (
      <div className="min-h-[100dvh] bg-[var(--ledger-canvas)] flex items-center justify-center p-6">
        <Card className="max-w-md w-full border-[var(--signal-unpaid-border)] bg-[var(--ledger-surface)]">
          <CardContent className="p-6 text-center space-y-3">
            <AlertCircle className="w-10 h-10 text-[var(--signal-unpaid)] mx-auto" />
            <h1 className="text-base font-bold text-[var(--ledger-ink)]">QR Rak Tidak Ditemukan</h1>
            <p className="text-xs text-[var(--ledger-muted)]">
              Kode QR rak tidak terdaftar atau Anda tidak memiliki akses ke rak ini.
            </p>
            {onBackToDashboard && (
              <Button variant="outline" size="sm" onClick={onBackToDashboard}>
                Kembali ke Ruang Kerja
              </Button>
            )}
          </CardContent>
        </Card>
      </div>
    );
  }

  const { rack, items, movements, other_racks } = data;
  const canTransact = ["admin", "manager", "warehouse", "staff"].includes(userRole || "");
  const availableLayers = Array.from(
    new Set(items.map((it) => (it.layer_label || "").trim()).filter(Boolean))
  );
  const visibleItems =
    layerFilter === "ALL"
      ? items
      : items.filter((it) => (it.layer_label?.trim() || "Umum") === layerFilter);

  return (
    <div className="min-h-[100dvh] bg-[var(--ledger-canvas)] text-[var(--ledger-ink)] px-3 sm:px-5 pb-[calc(4rem+env(safe-area-inset-bottom,0px))]">
      <div className="max-w-3xl mx-auto space-y-4">
        {/* Sticky Top Bar */}
        <div className="sticky top-0 z-20 -mx-3 px-3 sm:-mx-5 sm:px-5 py-3 bg-[var(--ledger-canvas)]/95 backdrop-blur-md border-b border-[color:var(--ledger-hairline)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
            <BrandMark size={34} />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                <Badge className="font-mono text-[11px] bg-[var(--ledger-anchor)] text-[var(--ledger-anchor-ink)] hover:bg-[var(--ledger-anchor)]">
                  {rack.code}
                </Badge>
                <Badge variant="outline" className="text-[11px] capitalize">
                  {rack.rack_type === "display" ? "Display Produk" : "Bahan & Kemasan"}
                </Badge>
                <Badge variant="outline" className="text-[11px] capitalize hidden xs:inline-flex sm:inline-flex">
                  Zona: {rack.zone}
                </Badge>
                {rack.asset_code && (
                  <Badge
                    variant="outline"
                    className="text-[10.5px] gap-1 border-[var(--brand-soft-border)] bg-[var(--brand-soft)] text-[var(--brand-soft-ink)]"
                  >
                    <Landmark className="w-3 h-3" />
                    {rack.asset_code}
                  </Badge>
                )}
              </div>
              <h1 className="text-base sm:text-xl font-extrabold text-[var(--ledger-ink)] truncate mt-0.5">
                {rack.name}
              </h1>
              {rack.asset_name && (
                <p className="text-[10.5px] text-[var(--ledger-muted)] truncate">
                  Aset: {rack.asset_name}
                  {rack.asset_location ? ` · ${rack.asset_location}` : ""}
                </p>
              )}
            </div>
          </div>

          {onBackToDashboard && (
            <Button
              variant="outline"
              size="sm"
              onClick={onBackToDashboard}
              className="min-h-[42px] rounded-xl gap-1.5 text-xs font-semibold shrink-0"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Menu
            </Button>
          )}
        </div>

        {!isOnline && (
          <div className="p-3 rounded-xl border border-[var(--signal-unpaid-border)] bg-[var(--signal-unpaid-soft)] text-[var(--signal-unpaid)] text-xs font-semibold flex items-center gap-2">
            <WifiOff className="w-4 h-4 shrink-0" />
            <span>Koneksi offline. Hubungkan internet sebelum simpan.</span>
          </div>
        )}

        {needsTelegramConnect && (
          <div className="p-3.5 rounded-xl border border-[var(--signal-dp-border)] bg-[var(--signal-dp-soft)] text-[var(--signal-dp)] text-xs space-y-2.5">
            <div>
              <strong className="font-bold block">Bot Telegram Belum Terhubung</strong>
              <span>Wajib tautkan Telegram sebelum mencatat transaksi rak.</span>
            </div>
            {onOpenTelegramConnect && (
              <div>
                <Button
                  type="button"
                  size="sm"
                  onClick={onOpenTelegramConnect}
                  className="w-full sm:w-auto min-h-[42px] rounded-xl bg-[var(--brand-accent)] text-white font-semibold"
                >
                  Hubungkan Telegram
                </Button>
              </div>
            )}
          </div>
        )}

        {/* Daftar Isi Rak Interaktif */}
        <Card className="border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] shadow-none">
          <CardHeader className="pb-2.5">
            <CardTitle className="text-sm font-bold flex items-center gap-2">
              <Boxes className="w-4 h-4 text-[var(--brand-accent-ink)]" />
              Isi Rak &amp; Status Stok ({items.length} Item)
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {availableLayers.length > 0 && (
              <div className="flex items-center gap-1.5 overflow-x-auto pb-1 no-scrollbar">
                <Button
                  type="button"
                  size="sm"
                  variant={layerFilter === "ALL" ? "default" : "outline"}
                  onClick={() => setLayerFilter("ALL")}
                  className="h-8 px-2.5 rounded-lg text-[11px] font-semibold shrink-0"
                >
                  Semua Layer ({items.length})
                </Button>
                {availableLayers.map((lyr) => (
                  <Button
                    key={lyr}
                    type="button"
                    size="sm"
                    variant={layerFilter === lyr ? "default" : "outline"}
                    onClick={() => setLayerFilter(lyr)}
                    className="h-8 px-2.5 rounded-lg text-[11px] font-semibold gap-1 shrink-0"
                  >
                    <Layers className="w-3 h-3" />
                    {lyr}
                  </Button>
                ))}
              </div>
            )}

            {visibleItems.length === 0 ? (
              <div className="py-8 text-center text-[11px] leading-snug text-[var(--ledger-muted)]">
                Rak masih kosong. Minta Staff Manager mengatur item rak.
              </div>
            ) : (
              visibleItems.map((item) => (
                <div
                  key={item.id}
                  className="p-3.5 rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-recessed)] space-y-3"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-bold text-[var(--ledger-ink)]">
                          {item.item_name}
                        </span>
                        {item.layer_label && (
                          <Badge
                            variant="outline"
                            className="text-[10px] gap-1 bg-[var(--ledger-surface)] border-[color:var(--ledger-hairline)]"
                          >
                            <Layers className="w-2.5 h-2.5" />
                            {item.layer_label}
                          </Badge>
                        )}
                        {item.is_low_stock && (
                          <Badge
                            variant="outline"
                            className="text-[10px] border-[var(--signal-unpaid-border)] bg-[var(--signal-unpaid-soft)] text-[var(--signal-unpaid)]"
                          >
                            Stok Rendah
                          </Badge>
                        )}
                      </div>
                      <p className="text-[11px] text-[var(--ledger-muted)]">
                        {item.category}
                        {item.unassigned_qty_base !== null &&
                        item.unassigned_qty_base !== undefined &&
                        item.unassigned_qty_base > 0
                          ? ` · Blm masuk rak: ${fmtQty(item.unassigned_qty_base)} ${formatUnitShort(item.base_unit)}`
                          : ""}
                      </p>
                    </div>

                    <div className="text-right shrink-0">
                      <div className="text-base sm:text-lg font-extrabold tabular-nums text-[var(--ledger-ink)]">
                        {fmtQty(item.current_qty_base)}{" "}
                        <span className="text-xs font-semibold text-[var(--ledger-muted)]">
                          {formatUnitShort(item.base_unit)}
                        </span>
                      </div>
                      {item.min_qty !== null && item.min_qty !== undefined && (
                        <div className="text-[10px] text-[var(--ledger-muted)] tabular-nums">
                          Min: {fmtQty(item.min_qty)} {formatUnitShort(item.base_unit)}
                        </div>
                      )}
                    </div>
                  </div>

                  {canTransact && (
                    <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5">
                      {(["ambil", "kembalikan", "restock", "waste", "opname", "pindah"] as RackActionType[]).map(
                        (act) => {
                          const cfg = ACTION_CONFIG[act];
                          const disabled =
                            !isOnline || needsTelegramConnect || (act === "pindah" && other_racks.length === 0);
                          return (
                            <Button
                              key={act}
                              type="button"
                              variant={act === "ambil" ? "default" : "outline"}
                              size="sm"
                              disabled={disabled}
                              onClick={() => openActionModal(item, act)}
                              className={`min-h-[46px] rounded-xl text-[11px] font-semibold gap-1 px-2 ${cfg.toneClass}`}
                            >
                              {cfg.icon}
                              <span>{cfg.label}</span>
                            </Button>
                          );
                        }
                      )}
                    </div>
                  )}
                </div>
              ))
            )}
          </CardContent>
        </Card>

        {/* Riwayat Kartu Stok Rak */}
        <Card className="border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] shadow-none">
          <CardHeader className="pb-2.5">
            <CardTitle className="text-sm font-bold flex items-center gap-2">
              <History className="w-4 h-4 text-[var(--ledger-muted)]" />
              Riwayat Kartu Stok Rak ({movements.length})
            </CardTitle>
          </CardHeader>
          <CardContent>
            {movements.length === 0 ? (
              <p className="text-xs text-[var(--ledger-muted)] py-5 text-center">
                Belum ada riwayat transaksi di rak ini.
              </p>
            ) : (
              <div className="space-y-2">
                {movements.map((mv) => (
                  <div
                    key={mv.id}
                    className="p-3 rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-recessed)] text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                  >
                    <div className="space-y-0.5 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <Badge variant="outline" className="text-[10px] uppercase font-bold">
                          {mv.action.replace("_", " ")}
                        </Badge>
                        <span className="font-bold text-[var(--ledger-ink)] truncate">
                          {mv.item_name}
                        </span>
                      </div>
                      <p className="text-[11px] text-[var(--ledger-muted)]">
                        Oleh: <strong className="text-[var(--ledger-ink)]">{mv.actor_name}</strong>
                        {mv.created_at
                          ? ` · ${formatDateId(mv.created_at.slice(0, 10))} ${mv.created_at.slice(11, 16)}`
                          : ""}
                        {mv.pair_rack_code ? ` · Rak: ${mv.pair_rack_code}` : ""}
                      </p>
                      {mv.notes && (
                        <p className="text-[11px] text-[var(--ledger-ink)]">{mv.notes}</p>
                      )}
                    </div>

                    <div className="text-left sm:text-right shrink-0 tabular-nums">
                      <span
                        className={`text-sm font-extrabold ${
                          mv.qty_base_delta < 0
                            ? "text-[var(--signal-unpaid)]"
                            : "text-[var(--signal-cleared)]"
                        }`}
                      >
                        {mv.qty_base_delta > 0 ? "+" : ""}
                        {fmtQty(mv.qty_base_delta)}
                      </span>
                      <span className="block text-[10px] text-[var(--ledger-muted)]">
                        Input: {fmtQty(mv.qty_input)} {formatUnitShort(mv.unit_input)} · Sisa:{" "}
                        {fmtQty(mv.balance_after_base)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Modal Eksekusi Aksi Stock Card */}
      <Dialog open={Boolean(activeTx)} onOpenChange={() => setActiveTx(null)}>
        <DialogContent className="max-w-md rounded-2xl">
          <DialogHeader>
            <DialogTitle className="text-base font-bold">
              {activeTx ? `${ACTION_CONFIG[activeTx.action].label} · ${activeTx.item.item_name}` : ""}
            </DialogTitle>
            <DialogDescription className="text-xs">
              Saldo rak saat ini:{" "}
              <strong>
                {activeTx ? `${fmtQty(activeTx.item.current_qty_base)} ${activeTx.item.base_unit}` : ""}
              </strong>
            </DialogDescription>
          </DialogHeader>

          {activeTx && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                txMutation.mutate();
              }}
              className="space-y-3"
            >
              <div className="grid grid-cols-2 gap-2.5">
                <div className="space-y-1">
                  <Label className="text-xs">
                    {activeTx.action === "opname" ? "Stok Fisik" : "Jumlah"}
                  </Label>
                  <Input
                    type="number"
                    step="any"
                    min={activeTx.action === "opname" ? 0 : 0.0001}
                    value={qty}
                    onChange={(e) => setQty(e.target.value)}
                    className="h-11 rounded-xl text-sm font-semibold"
                    required
                    autoFocus
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Satuan</Label>
                  <Select value={unitSelection} onValueChange={setUnitSelection}>
                    <SelectTrigger className="h-11 rounded-xl text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {(activeTx.item.unit_options || []).map((opt) => (
                        <SelectItem
                          key={`${opt.unit}::${opt.packaging_id ?? ""}`}
                          value={`${opt.unit}::${opt.packaging_id ?? ""}`}
                          className="text-xs"
                        >
                          {opt.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {activeTx.action === "pindah" && (
                <div className="space-y-1">
                  <Label className="text-xs">Rak Tujuan</Label>
                  <AdaptiveSelect
                    value={targetRackId}
                    onValueChange={setTargetRackId}
                    options={other_racks.map((r) => ({
                      value: String(r.id),
                      label: `[${r.code}] ${r.name}`,
                      sublabel: `Zona: ${r.zone}`,
                      keywords: `${r.code} ${r.name} ${r.zone}`,
                    }))}
                    searchable={true}
                    placeholder="Pilih rak tujuan..."
                    searchPlaceholder="Cari kode, nama rak, atau zona..."
                    emptyText="Rak tujuan tidak ditemukan."
                    triggerClassName="h-11 rounded-xl text-xs"
                  />
                </div>
              )}

              {activeTx.action === "opname" && activeTx.item.item_kind === "master_item" && (
                <label
                  htmlFor="sync-to-global-rack"
                  className="flex items-start gap-2.5 p-2.5 rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-recessed)] text-[11px] leading-snug cursor-pointer"
                >
                  <Checkbox
                    id="sync-to-global-rack"
                    checked={syncToGlobal}
                    onCheckedChange={(checked) => setSyncToGlobal(checked === true)}
                    className="mt-0.5"
                  />
                  <span>
                    Sinkronkan ke saldo global (aktif bila item hanya di 1 rak)
                  </span>
                </label>
              )}

              <div className="space-y-1">
                <Label className="text-xs">
                  {activeTx.action === "waste" ? "Alasan Waste (Wajib)" : "Catatan / Keperluan"}
                </Label>
                <Textarea
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder={
                    activeTx.action === "waste"
                      ? "mis: Tepung menggumpal / kue jatuh..."
                      : "mis: Buat adonan brownies / restock dari PO..."
                  }
                  required={activeTx.action === "waste"}
                  className="text-xs rounded-xl"
                />
              </div>

              <DialogFooter className="pt-1">
                <Button type="button" variant="outline" onClick={() => setActiveTx(null)}>
                  Batal
                </Button>
                <Button
                  type="submit"
                  disabled={txMutation.isPending || !isOnline}
                  className="min-h-[42px] rounded-xl bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white font-semibold"
                >
                  {txMutation.isPending ? "Menyimpan..." : "Simpan Transaksi"}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
};
