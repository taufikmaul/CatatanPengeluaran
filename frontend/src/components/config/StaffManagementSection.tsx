import React, { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createStaffAccount,
  generateStaffTelegramLink,
  listStaffAccounts,
  resetStaffPin,
  revokeAllStaffPasskeys,
  revokeStaffCredential,
  unlinkStaffTelegram,
  updateStaffAccount,
} from "@/lib/api";
import type { StaffAccount, StaffTelegramLinkResponse, UserRole } from "@/types";
import { formatDateId } from "@/lib/formatters";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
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
import {
  AlertCircle,
  Copy,
  ExternalLink,
  Fingerprint,
  KeyRound,
  Plus,
  RefreshCw,
  ShieldOff,
  Trash2,
  Unlink,
  Users,
} from "lucide-react";
import { TelegramIcon } from "@/components/ui/TelegramIcon";
import { toast } from "sonner";

const ROLE_OPTIONS: Array<{ value: UserRole; label: string }> = [
  { value: "staff", label: "Staff Biasa" },
  { value: "manager", label: "Staff Manager (Rak & QR)" },
  { value: "warehouse", label: "Gudang" },
  { value: "purchasing", label: "Purchasing" },
  { value: "admin_input", label: "Admin Akuntan (Transaksi)" },
  { value: "accountant", label: "Akuntan (Transaksi & Laporan)" },
  { value: "admin", label: "Owner / Admin Utama" },
];

export const StaffManagementSection: React.FC = () => {
  const queryClient = useQueryClient();
  const [showCreate, setShowCreate] = useState(false);
  const [newCode, setNewCode] = useState("");
  const [newName, setNewName] = useState("");
  const [newRole, setNewRole] = useState<UserRole>("staff");
  const [newPin, setNewPin] = useState("");

  const [pinTarget, setPinTarget] = useState<StaffAccount | null>(null);
  const [resetPinValue, setResetPinValue] = useState("");
  const [tgLinkInfo, setTgLinkInfo] = useState<StaffTelegramLinkResponse | null>(null);

  const {
    data: staffList = [],
    isLoading,
    isError,
    refetch,
  } = useQuery({
    queryKey: ["staff-accounts"],
    queryFn: () => listStaffAccounts(true),
  });

  const createMutation = useMutation({
    mutationFn: () =>
      createStaffAccount({
        staff_code: newCode.trim(),
        name: newName.trim(),
        role: newRole,
        pin: newPin.trim(),
      }),
    onSuccess: (created) => {
      toast.success(`Akun staf '${created.name}' berhasil ditambahkan.`);
      setShowCreate(false);
      setNewCode("");
      setNewName("");
      setNewRole("staff");
      setNewPin("");
      queryClient.invalidateQueries({ queryKey: ["staff-accounts"] });
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.detail || "Gagal menambahkan akun staf.");
    },
  });

  const updateMutation = useMutation({
    mutationFn: ({
      id,
      payload,
    }: {
      id: number;
      payload: { role?: UserRole; is_active?: boolean };
    }) => updateStaffAccount(id, payload),
    onSuccess: () => {
      toast.success("Akses akun staf diperbarui.");
      queryClient.invalidateQueries({ queryKey: ["staff-accounts"] });
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.detail || "Gagal memperbarui akun staf.");
    },
  });

  const resetPinMutation = useMutation({
    mutationFn: () => {
      if (!pinTarget) throw new Error("Akun staf belum dipilih.");
      return resetStaffPin(pinTarget.id, resetPinValue.trim());
    },
    onSuccess: () => {
      toast.success("PIN staf berhasil direset.");
      setPinTarget(null);
      setResetPinValue("");
      queryClient.invalidateQueries({ queryKey: ["staff-accounts"] });
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.detail || "Gagal mereset PIN staf.");
    },
  });

  const revokeCredMutation = useMutation({
    mutationFn: ({ staffId, credId }: { staffId: number; credId: number }) =>
      revokeStaffCredential(staffId, credId),
    onSuccess: () => {
      toast.success("Passkey perangkat berhasil dicabut.");
      queryClient.invalidateQueries({ queryKey: ["staff-accounts"] });
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.detail || "Gagal mencabut passkey.");
    },
  });

  const revokeAllMutation = useMutation({
    mutationFn: (staffId: number) => revokeAllStaffPasskeys(staffId),
    onSuccess: (count) => {
      toast.success(`${count} passkey aktif berhasil dicabut.`);
      queryClient.invalidateQueries({ queryKey: ["staff-accounts"] });
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.detail || "Gagal mencabut passkey.");
    },
  });

  const genTgLinkMutation = useMutation({
    mutationFn: (staffId: number) => generateStaffTelegramLink(staffId),
    onSuccess: (res) => {
      setTgLinkInfo(res);
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.detail || "Gagal membuat link Telegram.");
    },
  });

  const unlinkTgMutation = useMutation({
    mutationFn: (staffId: number) => unlinkStaffTelegram(staffId),
    onSuccess: () => {
      toast.success("Koneksi Telegram staf diputuskan.");
      queryClient.invalidateQueries({ queryKey: ["staff-accounts"] });
    },
    onError: (err: any) => {
      toast.error(err?.response?.data?.detail || "Gagal memutuskan Telegram.");
    },
  });

  return (
    <div className="space-y-4">
      <Card className="rounded-xl border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] shadow-none">
        <CardContent className="p-4 space-y-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <Users className="w-4 h-4 text-[var(--brand-accent-ink)]" />
              <h3 className="text-sm font-bold text-[var(--ledger-ink)]">
                Staff Management &amp; Passkey
              </h3>
            </div>
            <p className="text-[11px] leading-snug text-[var(--ledger-muted)]">
              Kelola akun, PIN, sidik jari/FaceID, dan koneksi Telegram pegawai.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[color:var(--ledger-hairline)]">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => refetch()}
              className="min-h-[40px] rounded-xl text-xs gap-1.5"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Muat Ulang
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => setShowCreate(true)}
              className="min-h-[40px] rounded-xl bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white text-xs font-semibold gap-1.5"
            >
              <Plus className="w-4 h-4" />
              Tambah Staf
            </Button>
          </div>
        </CardContent>
      </Card>

      {isLoading && (
        <div className="p-8 text-center text-xs text-[var(--ledger-muted)] rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)]">
          Memuat daftar akun staf...
        </div>
      )}

      {isError && (
        <div className="p-4 rounded-xl border border-[var(--signal-unpaid-border)] bg-[var(--signal-unpaid-soft)] text-xs text-[var(--signal-unpaid)] flex items-center justify-between gap-2">
          <span className="flex items-center gap-2 font-medium">
            <AlertCircle className="w-4 h-4 shrink-0" />
            Gagal memuat daftar akun staf.
          </span>
          <Button type="button" variant="outline" size="sm" onClick={() => refetch()}>
            Coba Lagi
          </Button>
        </div>
      )}

      {!isLoading && !isError && staffList.length === 0 && (
        <div className="p-8 text-center rounded-xl border border-dashed border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] space-y-2">
          <Users className="w-8 h-8 text-[var(--ledger-muted)] mx-auto" />
          <p className="text-sm font-semibold text-[var(--ledger-ink)]">
            Belum ada akun staf terdaftar
          </p>
          <p className="text-[11px] leading-snug text-[var(--ledger-muted)] max-w-md mx-auto">
            Tambah akun staf untuk login passkey, akses rak QR, dan notifikasi Telegram.
          </p>
        </div>
      )}

      {!isLoading && !isError && staffList.length > 0 && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
          {staffList.map((st) => {
            const activeCreds = (st.credentials || []).filter((c) => c.is_active);
            return (
              <Card
                key={st.id}
                className="rounded-xl border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] shadow-none"
              >
                <CardContent className="p-4 space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-bold text-[var(--ledger-ink)] truncate">
                        {st.name}
                      </span>
                      <Badge variant="outline" className="font-mono text-[11px]">
                        {st.staff_code}
                      </Badge>
                      {!st.is_active && (
                        <Badge
                          variant="outline"
                          className="text-[10px] border-[var(--signal-unpaid-border)] bg-[var(--signal-unpaid-soft)] text-[var(--signal-unpaid)]"
                        >
                          Nonaktif
                        </Badge>
                      )}
                      {st.telegram_connected ? (
                        <Badge
                          variant="outline"
                          className="text-[10px] border-[var(--signal-cleared-border)] bg-[var(--signal-cleared-soft)] text-[var(--signal-cleared)] gap-1"
                        >
                          <TelegramIcon className="w-3 h-3" />
                          {st.telegram_username ? `@${st.telegram_username}` : "Telegram Aktif"}
                        </Badge>
                      ) : (
                        <Badge
                          variant="outline"
                          className="text-[10px] border-[var(--signal-dp-border)] bg-[var(--signal-dp-soft)] text-[var(--signal-dp)] gap-1"
                        >
                          <TelegramIcon className="w-3 h-3" />
                          Belum Konek Telegram
                        </Badge>
                      )}
                    </div>
                    <p className="text-[11px] text-[var(--ledger-muted)]">
                      Passkey aktif:{" "}
                      <strong className="text-[var(--ledger-ink)]">
                        {activeCreds.length} perangkat
                      </strong>
                      {st.last_login_at
                        ? ` · Login terakhir: ${formatDateId(st.last_login_at.slice(0, 10))}`
                        : " · Belum pernah login"}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-[11px] text-[var(--ledger-muted)]">Aktif</span>
                    <Switch
                      checked={st.is_active}
                      onCheckedChange={(checked) =>
                        updateMutation.mutate({ id: st.id, payload: { is_active: checked } })
                      }
                      aria-label={`Aktifkan akun ${st.name}`}
                    />
                  </div>
                </div>

                <div className="space-y-2.5 pt-1">
                  <div>
                    <Select
                      value={st.role}
                      onValueChange={(val) =>
                        updateMutation.mutate({
                          id: st.id,
                          payload: { role: val as UserRole },
                        })
                      }
                    >
                      <SelectTrigger className="h-10 w-full text-xs rounded-xl">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {ROLE_OPTIONS.map((opt) => (
                          <SelectItem key={opt.value} value={opt.value} className="text-xs">
                            {opt.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-[color:var(--ledger-hairline)]">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setPinTarget(st);
                        setResetPinValue("");
                      }}
                      className="h-10 rounded-xl text-xs gap-1.5"
                    >
                      <KeyRound className="w-3.5 h-3.5" />
                      Reset PIN
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => genTgLinkMutation.mutate(st.id)}
                      className="h-10 rounded-xl text-xs gap-1.5"
                    >
                      <TelegramIcon className="w-3.5 h-3.5 text-sky-600" />
                      Link TG
                    </Button>
                    {st.telegram_connected && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => unlinkTgMutation.mutate(st.id)}
                        title="Putuskan Telegram"
                        className="h-10 rounded-xl text-xs gap-1 text-[var(--signal-unpaid)]"
                      >
                        <Unlink className="w-3.5 h-3.5" />
                        Putus TG
                      </Button>
                    )}
                    {activeCreds.length > 0 && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => revokeAllMutation.mutate(st.id)}
                        className="h-10 rounded-xl text-xs gap-1.5 text-[var(--signal-unpaid)] border-[var(--signal-unpaid-border)]"
                      >
                        <ShieldOff className="w-3.5 h-3.5" />
                        Cabut Passkey
                      </Button>
                    )}
                  </div>
                </div>

                {activeCreds.length > 0 && (
                  <div className="pt-2 border-t border-[color:var(--ledger-hairline)] space-y-1.5">
                    <p className="text-[11px] font-semibold text-[var(--ledger-muted)] flex items-center gap-1.5">
                      <Fingerprint className="w-3.5 h-3.5 text-[var(--brand-accent-ink)]" />
                      Perangkat Sidik Jari / FaceID Terdaftar
                    </p>
                    <div className="space-y-1">
                      {activeCreds.map((cred) => (
                        <div
                          key={cred.id}
                          className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[var(--ledger-recessed)] border border-[color:var(--ledger-hairline)] text-xs"
                        >
                          <div className="min-w-0">
                            <span className="font-semibold text-[var(--ledger-ink)] truncate block">
                              {cred.device_name}
                            </span>
                            <span className="text-[10px] text-[var(--ledger-muted)]">
                              {cred.last_used_at
                                ? `Dipakai ${formatDateId(cred.last_used_at.slice(0, 10))}`
                                : "Belum dipakai login"}
                            </span>
                          </div>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() =>
                              revokeCredMutation.mutate({ staffId: st.id, credId: cred.id })
                            }
                            aria-label={`Cabut perangkat ${cred.device_name}`}
                            className="h-8 w-8 p-0 text-[var(--signal-unpaid)]"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </Button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {/* Modal Link Telegram Staf */}
      <Dialog open={Boolean(tgLinkInfo)} onOpenChange={() => setTgLinkInfo(null)}>
        <DialogContent className="max-w-md rounded-2xl">
          <DialogHeader>
            <DialogTitle className="text-base font-bold flex items-center gap-2">
              <TelegramIcon className="w-5 h-5 text-sky-600" />
              Link Bot Telegram · {tgLinkInfo?.staff_name}
            </DialogTitle>
            <DialogDescription className="text-xs">
              Kirim link atau perintah ini ke pegawai tersebut agar mereka menekan Start di Bot Telegram.
            </DialogDescription>
          </DialogHeader>
          {tgLinkInfo && (
            <div className="space-y-2.5 text-xs">
              {tgLinkInfo.deep_link && (
                <div className="p-2.5 rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-recessed)] space-y-2">
                  <div className="font-mono text-[11px] break-all text-[var(--ledger-ink)]">
                    {tgLinkInfo.deep_link}
                  </div>
                  <div className="flex gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        navigator.clipboard.writeText(tgLinkInfo.deep_link!);
                        toast.success("Link Telegram disalin.");
                      }}
                      className="flex-1 h-9 rounded-xl text-xs gap-1.5"
                    >
                      <Copy className="w-3.5 h-3.5" />
                      Salin Link
                    </Button>
                    <a
                      href={tgLinkInfo.deep_link}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center justify-center gap-1.5 px-3 h-9 rounded-xl bg-sky-600 text-white font-semibold text-xs"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      Buka
                    </a>
                  </div>
                </div>
              )}
              <div className="p-2.5 rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] flex items-center justify-between gap-2">
                <code className="text-[11px] font-mono break-all">{tgLinkInfo.command}</code>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    navigator.clipboard.writeText(tgLinkInfo.command);
                    toast.success("Perintah /start disalin.");
                  }}
                  className="h-8 px-2 text-[11px] shrink-0 gap-1"
                >
                  <Copy className="w-3 h-3" />
                  Salin
                </Button>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setTgLinkInfo(null)}>
              Tutup
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Modal Tambah Staf */}
      <Dialog open={showCreate} onOpenChange={setShowCreate}>
        <DialogContent className="max-w-md rounded-2xl">
          <DialogHeader>
            <DialogTitle className="text-base font-bold">Tambah Akun Staf Baru</DialogTitle>
            <DialogDescription className="text-xs">
              Berikan kode staf dan PIN awal (minimal 4 karakter). Setelah login, staf bisa mengaktifkan sidik jari di HP mereka.
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              createMutation.mutate();
            }}
            className="space-y-3"
          >
            <div className="space-y-1">
              <Label className="text-xs">Kode Staf (Unik, tanpa spasi)</Label>
              <Input
                value={newCode}
                onChange={(e) => setNewCode(e.target.value.toLowerCase().replace(/\s+/g, ""))}
                placeholder="mis: rina, budi-dapur"
                className="h-10 rounded-xl text-sm"
                required
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Nama Lengkap</Label>
              <Input
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="mis: Rina Baker"
                className="h-10 rounded-xl text-sm"
                required
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Peran / Role Akses PWA</Label>
              <Select value={newRole} onValueChange={(v) => setNewRole(v as UserRole)}>
                <SelectTrigger className="h-10 rounded-xl text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {ROLE_OPTIONS.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value} className="text-xs">
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">PIN Awal (4–32 karakter)</Label>
              <Input
                type="password"
                value={newPin}
                onChange={(e) => setNewPin(e.target.value)}
                placeholder="Minimal 4 digit/karakter"
                minLength={4}
                className="h-10 rounded-xl text-sm"
                required
              />
            </div>
            <DialogFooter className="pt-2">
              <Button type="button" variant="outline" onClick={() => setShowCreate(false)}>
                Batal
              </Button>
              <Button
                type="submit"
                disabled={createMutation.isPending}
                className="bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white"
              >
                {createMutation.isPending ? "Menyimpan..." : "Simpan Akun"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Modal Reset PIN */}
      <Dialog open={Boolean(pinTarget)} onOpenChange={() => setPinTarget(null)}>
        <DialogContent className="max-w-sm rounded-2xl">
          <DialogHeader>
            <DialogTitle className="text-base font-bold">
              Reset PIN · {pinTarget?.name}
            </DialogTitle>
            <DialogDescription className="text-xs">
              Masukkan PIN baru untuk login cadangan staf ini.
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              resetPinMutation.mutate();
            }}
            className="space-y-3"
          >
            <Input
              type="password"
              value={resetPinValue}
              onChange={(e) => setResetPinValue(e.target.value)}
              placeholder="PIN baru minimal 4 karakter"
              minLength={4}
              className="h-10 rounded-xl text-sm"
              required
              autoFocus
            />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setPinTarget(null)}>
                Batal
              </Button>
              <Button
                type="submit"
                disabled={resetPinMutation.isPending}
                className="bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white"
              >
                {resetPinMutation.isPending ? "Menyimpan..." : "Simpan PIN Baru"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
};
