import React, { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  beginPasskeyRegistration,
  finishPasskeyRegistration,
  getMyPasskeys,
  revokeMyPasskey,
} from "@/lib/api";
import { createPasskeyCredential, isWebAuthnSupported } from "@/lib/webauthn";
import { formatDateId } from "@/lib/formatters";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Fingerprint, Plus, Trash2, AlertCircle } from "lucide-react";
import { toast } from "sonner";

interface PasskeyManagerDialogProps {
  isOpen: boolean;
  onClose: () => void;
  staffName?: string | null;
}

export const PasskeyManagerDialog: React.FC<PasskeyManagerDialogProps> = ({
  isOpen,
  onClose,
  staffName,
}) => {
  const queryClient = useQueryClient();
  const [deviceName, setDeviceName] = useState("");
  const supported = isWebAuthnSupported();

  const { data: passkeys = [], isLoading } = useQuery({
    queryKey: ["my-passkeys"],
    queryFn: getMyPasskeys,
    enabled: isOpen,
  });

  const registerMutation = useMutation({
    mutationFn: async () => {
      const options = await beginPasskeyRegistration();
      const credential = await createPasskeyCredential(options);
      return finishPasskeyRegistration({
        credential,
        device_name: deviceName.trim() || navigator.platform || "HP / Perangkat Saya",
      });
    },
    onSuccess: () => {
      toast.success("Login sidik jari / FaceID berhasil diaktifkan di perangkat ini.");
      setDeviceName("");
      queryClient.invalidateQueries({ queryKey: ["my-passkeys"] });
    },
    onError: (err: any) => {
      const msg =
        err?.response?.data?.detail ||
        err?.message ||
        "Gagal mendaftarkan sidik jari pada perangkat ini.";
      toast.error(msg);
    },
  });

  const revokeMutation = useMutation({
    mutationFn: (id: number) => revokeMyPasskey(id),
    onSuccess: () => {
      toast.success("Passkey perangkat dicabut.");
      queryClient.invalidateQueries({ queryKey: ["my-passkeys"] });
    },
    onError: () => toast.error("Gagal mencabut passkey."),
  });

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="max-w-md rounded-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-bold">
            <Fingerprint className="w-5 h-5 text-[var(--brand-accent-ink)]" />
            Sidik Jari / Passkey · {staffName || "Akun Staf"}
          </DialogTitle>
          <DialogDescription className="text-xs">
            Aktifkan sidik jari atau FaceID pada perangkat ini agar login berikutnya cukup 1 tap.
          </DialogDescription>
        </DialogHeader>

        {!supported && (
          <div className="p-3 rounded-xl border border-[var(--signal-dp-border)] bg-[var(--signal-dp-soft)] text-xs text-[var(--signal-dp)] flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>
              Browser ini atau koneksi saat ini belum mendukung WebAuthn Passkey. Pastikan mengakses lewat HTTPS atau browser terbaru.
            </span>
          </div>
        )}

        {supported && (
          <div className="space-y-2.5 p-3 rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-recessed)]">
            <div className="space-y-1">
              <Label className="text-xs">Nama Perangkat (opsional)</Label>
              <Input
                value={deviceName}
                onChange={(e) => setDeviceName(e.target.value)}
                placeholder="mis: HP Samsung Dapur"
                className="h-10 rounded-xl bg-[var(--ledger-surface)] text-xs"
              />
            </div>
            <Button
              type="button"
              disabled={registerMutation.isPending}
              onClick={() => registerMutation.mutate()}
              className="w-full min-h-[44px] rounded-xl bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white text-xs font-semibold gap-1.5"
            >
              <Plus className="w-4 h-4" />
              {registerMutation.isPending
                ? "Menunggu Verifikasi Sidik Jari..."
                : "Daftarkan Sidik Jari Perangkat Ini"}
            </Button>
          </div>
        )}

        <div className="space-y-2">
          <p className="text-xs font-semibold text-[var(--ledger-ink)]">
            Perangkat Terdaftar ({passkeys.length})
          </p>
          {isLoading ? (
            <p className="text-xs text-[var(--ledger-muted)] py-3 text-center">Memuat...</p>
          ) : passkeys.length === 0 ? (
            <p className="text-xs text-[var(--ledger-muted)] py-3 text-center">
              Belum ada passkey aktif.
            </p>
          ) : (
            <div className="space-y-1.5">
              {passkeys.map((pk) => (
                <div
                  key={pk.id}
                  className="flex items-center justify-between gap-2 p-2.5 rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-semibold text-[var(--ledger-ink)] truncate">
                      {pk.device_name}
                    </div>
                    <div className="text-[11px] text-[var(--ledger-muted)]">
                      {pk.created_at
                        ? `Terdaftar ${formatDateId(pk.created_at.slice(0, 10))}`
                        : "Aktif"}
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => revokeMutation.mutate(pk.id)}
                    aria-label={`Cabut ${pk.device_name}`}
                    className="h-9 w-9 p-0 text-[var(--signal-unpaid)]"
                  >
                    <Trash2 className="w-4 h-4" />
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            Tutup
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
