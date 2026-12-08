import React, { useState, useEffect } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { BrandMark } from "@/components/common/BrandLogo";
import { api } from "@/lib/api";
import { toast } from "sonner";
import {
  Send,
  ShieldAlert,
  PenTool,
  Eye,
  EyeOff,
  ShoppingBag,
  ShoppingBasket,
  PackageCheck,
  Crown,
} from "lucide-react";

const PIN_COOLDOWN_SECONDS = 30;
const COOLDOWN_STORAGE_KEY = "dashboard_pin_cooldown_until";

export type LoginMode = "staff" | "purchasing" | "warehouse" | "admin_input" | "owner";

interface LoginModalProps {
  isOpen: boolean;
  onSuccess: () => void;
}

const ROLES_INFO: Record<
  LoginMode,
  {
    label: string;
    shortLabel: string;
    icon: React.ReactNode;
    desc: string;
  }
> = {
  staff: {
    label: "Staf Produksi / Lapangan",
    shortLabel: "Staf",
    icon: <ShoppingBag className="w-4 h-4 text-[var(--signal-dp)]" />,
    desc: "Akses pengajuan belanja bahan, katalog item, menu resep HPP, dan inventaris aset.",
  },
  purchasing: {
    label: "Bagian Purchasing",
    shortLabel: "Purchasing",
    icon: <ShoppingBasket className="w-4 h-4 text-[var(--brand-accent-ink)]" />,
    desc: "Akses pemesanan ke supplier, salin format WhatsApp, dan penandaan pesanan.",
  },
  warehouse: {
    label: "Bagian Gudang",
    shortLabel: "Gudang",
    icon: <PackageCheck className="w-4 h-4 text-[var(--signal-transfer)]" />,
    desc: "Akses pemeriksaan fisik barang tiba, cek kesesuaian jumlah, dan catatan kedaluwarsa.",
  },
  admin_input: {
    label: "Admin Input",
    shortLabel: "Admin Input",
    icon: <PenTool className="w-4 h-4 text-[var(--ledger-muted)]" />,
    desc: "Akses pencatatan transaksi dan nota pengeluaran operasional harian.",
  },
  owner: {
    label: "Owner / Admin Utama",
    shortLabel: "Owner",
    icon: <Crown className="w-4 h-4 text-[var(--brand-accent-ink)]" />,
    desc: "Akses penuh ke seluruh laporan keuangan, persetujuan belanja, dan pengaturan sistem.",
  },
};

export const LoginModal: React.FC<LoginModalProps> = ({ isOpen, onSuccess }) => {
  // Login Mode: "staff" | "purchasing" | "warehouse" | "admin_input" | "owner"
  const [loginMode, setLoginMode] = useState<LoginMode>("staff");

  // State untuk Role Password (Staff, Purchasing, Warehouse, Admin Input)
  const [rolePassword, setRolePassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [isRoleLoggingIn, setIsRoleLoggingIn] = useState(false);

  // State Keamanan Brute Force & Error
  const [authError, setAuthError] = useState<string | null>(null);
  const [isLockedOut, setIsLockedOut] = useState<boolean>(false);

  // State untuk Owner (PIN Telegram)
  const [pin, setPin] = useState("");
  const [isRequesting, setIsRequesting] = useState(false);
  const [isVerifying, setIsVerifying] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [pinSent, setPinSent] = useState(false);

  // Deteksi query param ?role=staff | purchasing | gudang | input | owner
  useEffect(() => {
    if (!isOpen) return;
    try {
      const searchParams = new URLSearchParams(window.location.search);
      const roleParam = (
        searchParams.get("role") ||
        searchParams.get("akses") ||
        searchParams.get("mode") ||
        ""
      ).toLowerCase();

      if (roleParam === "owner" || roleParam === "admin") {
        setLoginMode("owner");
      } else if (roleParam === "purchasing") {
        setLoginMode("purchasing");
      } else if (roleParam === "gudang" || roleParam === "warehouse") {
        setLoginMode("warehouse");
      } else if (roleParam === "input" || roleParam === "admin_input") {
        setLoginMode("admin_input");
      } else if (roleParam === "staff" || roleParam === "staf" || roleParam === "dapur") {
        setLoginMode("staff");
      }
    } catch {
      // Abaikan jika window.location tidak tersedia
    }
  }, [isOpen]);

  // Inisialisasi sisa cooldown dari localStorage saat modal aktif
  useEffect(() => {
    if (!isOpen) return;
    try {
      const stored = localStorage.getItem(COOLDOWN_STORAGE_KEY);
      if (stored) {
        const target = parseInt(stored, 10);
        const remaining = Math.ceil((target - Date.now()) / 1000);
        if (remaining > 0) {
          setCooldown(remaining);
          setPinSent(true);
        } else {
          localStorage.removeItem(COOLDOWN_STORAGE_KEY);
        }
      }
    } catch {
      // Abaikan jika localStorage tidak dapat diakses
    }
  }, [isOpen]);

  // Timer cooldown interval per detik
  useEffect(() => {
    if (cooldown <= 0) {
      try {
        localStorage.removeItem(COOLDOWN_STORAGE_KEY);
      } catch {
        // Abaikan
      }
      return;
    }

    const interval = setInterval(() => {
      setCooldown((c) => {
        if (c <= 1) {
          try {
            localStorage.removeItem(COOLDOWN_STORAGE_KEY);
          } catch {
            // Abaikan
          }
          return 0;
        }
        return c - 1;
      });
    }, 1000);

    return () => clearInterval(interval);
  }, [cooldown]);

  const startCooldown = (seconds: number = PIN_COOLDOWN_SECONDS) => {
    setCooldown(seconds);
    try {
      localStorage.setItem(COOLDOWN_STORAGE_KEY, String(Date.now() + seconds * 1000));
    } catch {
      // Abaikan
    }
  };

  const handleRoleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rolePassword.trim()) {
      toast.error(`Masukkan password ${ROLES_INFO[loginMode].shortLabel}`);
      return;
    }
    if (isLockedOut) {
      toast.error("Akses saat ini diblokir sementara karena proteksi brute force.");
      return;
    }

    setIsRoleLoggingIn(true);
    setAuthError(null);
    try {
      const res = await api.post("/auth/login-role", {
        role: loginMode,
        password: rolePassword.trim(),
      });
      toast.success(res.data.message || `Login ${ROLES_INFO[loginMode].label} berhasil!`);
      setRolePassword("");
      setAuthError(null);
      setIsLockedOut(false);
      onSuccess();
    } catch (err: any) {
      const errorMsg =
        err.response?.data?.error ||
        `Password ${ROLES_INFO[loginMode].shortLabel} salah atau akses diblokir`;
      setAuthError(errorMsg);

      const isLock =
        err.response?.status === 429 ||
        errorMsg.toLowerCase().includes("diblokir") ||
        errorMsg.toLowerCase().includes("batas percobaan habis") ||
        errorMsg.toLowerCase().includes("ditangguhkan");

      if (isLock) {
        setIsLockedOut(true);
      }
      toast.error(errorMsg);
    } finally {
      setIsRoleLoggingIn(false);
    }
  };

  const handleRequestPin = async () => {
    if (cooldown > 0 || isRequesting || isLockedOut) return;

    setIsRequesting(true);
    setAuthError(null);
    try {
      const res = await api.post("/auth/request-pin");
      toast.success(res.data.message || "Kode PIN 6-digit telah dikirim ke Telegram!");

      // Auto-fill jika terdeteksi Dev Mode PIN
      if (res.data.message && res.data.message.includes("[DEV MODE]")) {
        const match = res.data.message.match(/\b\d{6}\b/);
        if (match) {
          setPin(match[0]);
        }
      }

      setPinSent(true);
      startCooldown(PIN_COOLDOWN_SECONDS);
    } catch (err: any) {
      const errorMsg = err.response?.data?.error || "Gagal meminta kode PIN";
      setAuthError(errorMsg);
      toast.error(errorMsg);

      if (err.response?.status === 429 || errorMsg.toLowerCase().includes("diblokir")) {
        setIsLockedOut(true);
      }

      const match = errorMsg.match(/tunggu\s+(\d+)\s+detik/i);
      if (match) {
        const waitSec = parseInt(match[1], 10);
        startCooldown(waitSec);
        setPinSent(true);
      }
    } finally {
      setIsRequesting(false);
    }
  };

  const handleVerifyOwnerPin = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (pin.length < 4) {
      toast.error("Masukkan kode PIN yang valid");
      return;
    }
    if (isLockedOut) {
      toast.error("Akses saat ini diblokir sementara.");
      return;
    }

    setIsVerifying(true);
    setAuthError(null);
    try {
      await api.post("/auth/verify-pin", { pin });
      toast.success("Login Owner berhasil! Selamat datang kembali.");
      setPin("");
      setAuthError(null);
      setIsLockedOut(false);
      onSuccess();
    } catch (err: any) {
      const errorMsg = err.response?.data?.error || "Kode PIN salah atau telah kedaluwarsa";
      setAuthError(errorMsg);

      const isLock =
        err.response?.status === 429 ||
        errorMsg.toLowerCase().includes("diblokir") ||
        errorMsg.toLowerCase().includes("batas percobaan habis");

      if (isLock) {
        setIsLockedOut(true);
      }
      toast.error(errorMsg);
    } finally {
      setIsVerifying(false);
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={() => {}}>
      <DialogContent className="max-w-md w-full rounded-2xl p-6 sm:p-7 border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-[var(--ledger-ink)] shadow-xl font-sans">
        <DialogHeader className="text-center">
          <div className="mx-auto mb-2.5 flex flex-col items-center gap-2">
            <BrandMark size={52} />
            <span className="text-[11px] font-bold tracking-wide text-[var(--brand-accent-ink)]">
              Catatan Kerja
            </span>
          </div>
          <DialogTitle className="text-xl font-extrabold tracking-tight text-[var(--ledger-ink)]">
            Masuk Ruang Kerja
          </DialogTitle>
          <p className="text-xs text-[var(--ledger-muted)] mt-0.5">
            Pilih divisi Anda untuk membuka akses catatan dan operasional yang sesuai
          </p>
        </DialogHeader>

        {/* Role Selector Tabs (5 Divisi) */}
        <div className="grid grid-cols-3 sm:grid-cols-5 gap-1.5 bg-[var(--ledger-recessed)] border border-[color:var(--ledger-hairline)] p-1.5 rounded-xl text-xs font-semibold mt-2">
          {(Object.keys(ROLES_INFO) as LoginMode[]).map((r) => {
            const info = ROLES_INFO[r];
            const isActive = loginMode === r;
            return (
              <button
                key={r}
                type="button"
                onClick={() => {
                  setLoginMode(r);
                  setRolePassword("");
                  setAuthError(null);
                }}
                className={`min-h-[44px] py-2 px-2 rounded-lg transition-colors flex flex-col items-center justify-center gap-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  isActive
                    ? "bg-[var(--ledger-surface)] text-[var(--brand-soft-ink)] shadow-2xs font-bold border border-[var(--brand-soft-border)]"
                    : "text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
                }`}
              >
                {info.icon}
                <span className="text-[11px] leading-tight text-center">{info.shortLabel}</span>
              </button>
            );
          })}
        </div>

        {/* Info Banner Peran Terpilih */}
        <div className="p-3 rounded-xl bg-[var(--ledger-recessed)] border border-[color:var(--ledger-hairline)] flex items-start gap-2.5 text-xs text-[var(--ledger-muted)]">
          <div className="shrink-0 mt-0.5">{ROLES_INFO[loginMode].icon}</div>
          <div>
            <span className="font-bold text-[var(--ledger-ink)]">
              {ROLES_INFO[loginMode].label}:
            </span>{" "}
            {ROLES_INFO[loginMode].desc}
          </div>
        </div>

        {/* Banner Peringatan Keamanan / Kesalahan / Lockout */}
        {authError && (
          <div
            className={`p-3 rounded-xl border flex items-start gap-2.5 text-xs transition-all ${
              isLockedOut
                ? "bg-[var(--signal-unpaid-soft)] border-[var(--signal-unpaid-border)] text-[var(--signal-unpaid)]"
                : "bg-[var(--signal-dp-soft)] border-[var(--signal-dp-border)] text-[var(--signal-dp)]"
            }`}
          >
            <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
            <div className="leading-relaxed">
              <span className="font-bold">
                {isLockedOut ? "Proteksi Keamanan Aktif:" : "Peringatan Login:"}
              </span>{" "}
              {authError}
            </div>
          </div>
        )}

        {/* FORM LOGIN SESUAI ROLE */}
        <div className="space-y-4 pt-1">
          {/* Form Role Password (Staff, Purchasing, Warehouse, Admin Input) */}
          {loginMode !== "owner" ? (
            <form onSubmit={handleRoleSubmit} className="space-y-3.5">
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-[var(--ledger-ink)] block">
                  Password {ROLES_INFO[loginMode].label}
                </label>
                <div className="relative">
                  <Input
                    type={showPassword ? "text" : "password"}
                    value={rolePassword}
                    onChange={(e) => {
                      setRolePassword(e.target.value);
                      if (!isLockedOut) setAuthError(null);
                    }}
                    placeholder={`Masukkan password ${ROLES_INFO[loginMode].shortLabel}...`}
                    disabled={isLockedOut}
                    className="h-11 rounded-xl border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] pr-10 text-sm disabled:opacity-50"
                    autoFocus
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((p) => !p)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 flex h-8 w-8 items-center justify-center rounded-lg text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    aria-label={showPassword ? "Sembunyikan password" : "Tampilkan password"}
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <Button
                type="submit"
                disabled={isRoleLoggingIn || !rolePassword.trim() || isLockedOut}
                className="w-full h-11 rounded-xl bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white font-semibold text-sm transition-colors disabled:opacity-50 ledger-press"
              >
                {isRoleLoggingIn
                  ? "Memverifikasi..."
                  : isLockedOut
                  ? "Akses Diblokir Sementara"
                  : `Masuk sebagai ${ROLES_INFO[loginMode].shortLabel}`}
              </Button>
            </form>
          ) : (
            /* Form Owner PIN (Telegram PIN) */
            <div className="space-y-3.5">
              {!pinSent ? (
                <div className="space-y-3">
                  <p className="text-xs text-[var(--ledger-muted)] leading-relaxed text-center">
                    Untuk akses Owner, kode PIN keamanan 6 digit akan dikirimkan langsung ke Telegram terdaftar.
                  </p>
                  <Button
                    type="button"
                    onClick={handleRequestPin}
                    disabled={isRequesting || cooldown > 0 || isLockedOut}
                    className="w-full h-11 rounded-xl bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white font-semibold text-sm transition-colors flex items-center justify-center gap-2 disabled:opacity-50 ledger-press"
                  >
                    <Send className="w-4 h-4" />
                    {isRequesting
                      ? "Mengirim..."
                      : isLockedOut
                      ? "Akses Diblokir Sementara"
                      : cooldown > 0
                      ? `Tunggu ${cooldown}s`
                      : "Minta PIN via Telegram"}
                  </Button>
                </div>
              ) : (
                <form onSubmit={handleVerifyOwnerPin} className="space-y-3">
                  <div className="space-y-1.5">
                    <label className="text-xs font-semibold text-[var(--ledger-ink)] block">
                      Kode PIN Telegram (6 Digit)
                    </label>
                    <Input
                      type="text"
                      maxLength={6}
                      value={pin}
                      onChange={(e) => {
                        setPin(e.target.value.replace(/\D/g, ""));
                        if (!isLockedOut) setAuthError(null);
                      }}
                      placeholder="Contoh: 123456"
                      disabled={isLockedOut}
                      className="h-11 rounded-xl border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-center text-lg font-mono tracking-widest disabled:opacity-50"
                      autoFocus
                    />
                  </div>

                  <Button
                    type="submit"
                    disabled={isVerifying || pin.length < 4 || isLockedOut}
                    className="w-full h-11 rounded-xl bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white font-semibold text-sm transition-colors disabled:opacity-50 ledger-press"
                  >
                    {isVerifying
                      ? "Memverifikasi..."
                      : isLockedOut
                      ? "Akses Diblokir Sementara"
                      : "Verifikasi & Masuk Owner"}
                  </Button>

                  <div className="text-center pt-1">
                    <button
                      type="button"
                      onClick={handleRequestPin}
                      disabled={cooldown > 0 || isRequesting}
                      className="text-xs text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)] underline"
                    >
                      {cooldown > 0 ? `Kirim ulang dalam ${cooldown}s` : "Kirim ulang PIN"}
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}
        </div>

        {/* Footer Catatan Kerja */}
        <div className="pt-3 border-t border-[color:var(--ledger-hairline)] text-center">
          <p className="text-[11px] text-[var(--ledger-muted)]">
            Catatan Kerja · Sistem Operasional &amp; Pembukuan Tim
          </p>
        </div>
      </DialogContent>
    </Dialog>
  );
};
