import React, { useState, useEffect } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { BrandMark } from "@/components/common/BrandLogo";
import {
  api,
  beginPasskeyLogin,
  finishPasskeyLogin,
  getStaffLoginDirectory,
  staffLoginWithPin,
} from "@/lib/api";
import { getPasskeyAssertion, isWebAuthnSupported } from "@/lib/webauthn";
import type { StaffLoginDirectoryItem } from "@/types";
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
  Fingerprint,
  KeyRound,
  UserCheck,
  Scale,
  Briefcase,
} from "lucide-react";

const PIN_COOLDOWN_SECONDS = 30;
const COOLDOWN_STORAGE_KEY = "dashboard_pin_cooldown_until";

export type LoginMode =
  | "staff"
  | "manager"
  | "purchasing"
  | "warehouse"
  | "admin_input"
  | "accountant"
  | "owner";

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
    label: "Staff Biasa",
    shortLabel: "Staff",
    icon: <ShoppingBag className="w-4 h-4 text-[var(--signal-dp)]" />,
    desc: "QR Rak / Display, Request & Penerimaan Belanja, Produksi, dan Opname Etalase.",
  },
  manager: {
    label: "Staff Manager",
    shortLabel: "Manager",
    icon: <Briefcase className="w-4 h-4 text-[var(--brand-accent-ink)]" />,
    desc: "Semua akses Staff ditambah Manajemen Rak, Pengaturan Isi Rak, dan Cetak QR.",
  },
  purchasing: {
    label: "Purchasing",
    shortLabel: "Purchasing",
    icon: <ShoppingBasket className="w-4 h-4 text-[var(--brand-accent-ink)]" />,
    desc: "Request & List Belanja, Pemesanan PO, Vendor, Master Item, dan Alert Stok.",
  },
  warehouse: {
    label: "Bagian Gudang",
    shortLabel: "Gudang",
    icon: <PackageCheck className="w-4 h-4 text-[var(--signal-transfer)]" />,
    desc: "Penerimaan barang datang, Manajemen Rak, dan Opname Stok Bahan.",
  },
  admin_input: {
    label: "Admin Akuntan",
    shortLabel: "Adm Akuntan",
    icon: <PenTool className="w-4 h-4 text-[var(--ledger-muted)]" />,
    desc: "Pencatatan transaksi pengeluaran dan pemasukan operasional harian.",
  },
  accountant: {
    label: "Akuntan",
    shortLabel: "Akuntan",
    icon: <Scale className="w-4 h-4 text-[var(--signal-cleared)]" />,
    desc: "Transaksi keuangan, jurnal penyesuaian, prepaid, dan laporan akuntansi.",
  },
  owner: {
    label: "Owner / Admin Utama",
    shortLabel: "Owner",
    icon: <Crown className="w-4 h-4 text-[var(--brand-accent-ink)]" />,
    desc: "Akses penuh statistik, approval belanja, akuntansi, manajemen staf, dan konfigurasi.",
  },
};

export const LoginModal: React.FC<LoginModalProps> = ({ isOpen, onSuccess }) => {
  const [authTab, setAuthTab] = useState<"personal" | "division">("personal");
  const [loginMode, setLoginMode] = useState<LoginMode>("staff");

  const [staffDir, setStaffDir] = useState<StaffLoginDirectoryItem[]>([]);
  const [staffCode, setStaffCode] = useState("");
  const [staffPin, setStaffPin] = useState("");
  const [showStaffPin, setShowStaffPin] = useState(false);
  const [isStaffSubmitting, setIsStaffSubmitting] = useState(false);
  const [isBiometricLoading, setIsBiometricLoading] = useState(false);
  const webAuthnAvailable = isWebAuthnSupported();

  const [rolePassword, setRolePassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [isRoleLoggingIn, setIsRoleLoggingIn] = useState(false);

  const [authError, setAuthError] = useState<string | null>(null);
  const [isLockedOut, setIsLockedOut] = useState<boolean>(false);

  const [pin, setPin] = useState("");
  const [isRequesting, setIsRequesting] = useState(false);
  const [isVerifying, setIsVerifying] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [pinSent, setPinSent] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    getStaffLoginDirectory()
      .then((items) => {
        setStaffDir(items);
        if (items.length === 0) {
          setAuthTab("division");
        }
      })
      .catch(() => {});
  }, [isOpen]);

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
        setAuthTab("division");
        setLoginMode("owner");
      } else if (roleParam === "purchasing") {
        setLoginMode("purchasing");
      } else if (roleParam === "gudang" || roleParam === "warehouse") {
        setLoginMode("warehouse");
      } else if (roleParam === "manager") {
        setLoginMode("manager");
      } else if (roleParam === "akuntan" || roleParam === "accountant") {
        setLoginMode("accountant");
      } else if (roleParam === "input" || roleParam === "admin_input") {
        setLoginMode("admin_input");
      } else if (roleParam === "staff" || roleParam === "staf" || roleParam === "dapur") {
        setLoginMode("staff");
      }
    } catch {
      // Abaikan
    }
  }, [isOpen]);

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
      // Abaikan
    }
  }, [isOpen]);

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

  const handlePasskeyLogin = async () => {
    if (isLockedOut || isBiometricLoading) return;
    setIsBiometricLoading(true);
    setAuthError(null);
    try {
      const { options, challenge_token } = await beginPasskeyLogin(
        staffCode.trim() || undefined
      );
      const credential = await getPasskeyAssertion(options);
      const res = await finishPasskeyLogin({ challenge_token, credential });
      toast.success(res.message || "Login sidik jari berhasil!");
      setStaffPin("");
      setAuthError(null);
      onSuccess();
    } catch (err: any) {
      const msg =
        err?.response?.data?.detail ||
        err?.message ||
        "Login sidik jari dibatalkan atau gagal.";
      setAuthError(msg);
      if (err?.response?.status === 429) setIsLockedOut(true);
      toast.error(msg);
    } finally {
      setIsBiometricLoading(false);
    }
  };

  const handleStaffPinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!staffCode.trim() || !staffPin.trim()) {
      toast.error("Masukkan kode staf dan PIN.");
      return;
    }
    if (isLockedOut) return;

    setIsStaffSubmitting(true);
    setAuthError(null);
    try {
      const res = await staffLoginWithPin({
        staff_code: staffCode.trim(),
        pin: staffPin.trim(),
      });
      toast.success(res.message || "Login staf berhasil!");
      setStaffPin("");
      setAuthError(null);
      onSuccess();
    } catch (err: any) {
      const msg = err?.response?.data?.error || "Kode staf atau PIN salah.";
      setAuthError(msg);
      if (err?.response?.status === 429 || msg.toLowerCase().includes("diblokir")) {
        setIsLockedOut(true);
      }
      toast.error(msg);
    } finally {
      setIsStaffSubmitting(false);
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

      if (res.data.message && res.data.message.includes("[DEV MODE]")) {
        const match = res.data.message.match(/\b\d{6}\b/);
        if (match) setPin(match[0]);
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

      if (isLock) setIsLockedOut(true);
      toast.error(errorMsg);
    } finally {
      setIsVerifying(false);
    }
  };

  const selectedStaff = staffDir.find((s) => s.staff_code === staffCode.trim().toLowerCase());

  return (
    <Dialog open={isOpen} onOpenChange={() => {}}>
      <DialogContent className="max-w-md w-full max-h-[92vh] overflow-y-auto rounded-2xl p-5 sm:p-7 border border-[color:var(--ledger-hairline)] bg-[var(--ledger-surface)] text-[var(--ledger-ink)] shadow-xl font-sans">
        <DialogHeader className="text-center">
          <div className="mx-auto mb-2 flex flex-col items-center gap-1.5">
            <BrandMark size={48} />
            <span className="text-[11px] font-bold tracking-wide text-[var(--brand-accent-ink)]">
              Catatan Kerja
            </span>
          </div>
          <DialogTitle className="text-xl font-extrabold tracking-tight text-[var(--ledger-ink)]">
            Masuk Ruang Kerja
          </DialogTitle>
          <p className="text-xs text-[var(--ledger-muted)] mt-0.5">
            Login memakai akun pribadi (Sidik Jari / PIN) atau akses Owner &amp; Divisi
          </p>
        </DialogHeader>

        <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-[var(--ledger-recessed)] border border-[color:var(--ledger-hairline)] text-xs font-semibold">
          <button
            type="button"
            onClick={() => {
              setAuthTab("personal");
              setAuthError(null);
            }}
            className={`min-h-[42px] rounded-lg px-3 flex items-center justify-center gap-1.5 transition-colors ${
              authTab === "personal"
                ? "bg-[var(--ledger-surface)] text-[var(--brand-soft-ink)] shadow-2xs border border-[var(--brand-soft-border)] font-bold"
                : "text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
            }`}
          >
            <Fingerprint className="w-4 h-4" />
            <span>Sidik Jari / PIN Staf</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setAuthTab("division");
              setAuthError(null);
            }}
            className={`min-h-[42px] rounded-lg px-3 flex items-center justify-center gap-1.5 transition-colors ${
              authTab === "division"
                ? "bg-[var(--ledger-surface)] text-[var(--brand-soft-ink)] shadow-2xs border border-[var(--brand-soft-border)] font-bold"
                : "text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
            }`}
          >
            <Crown className="w-4 h-4" />
            <span>Owner / Divisi</span>
          </button>
        </div>

        {authError && (
          <div
            className={`p-3 rounded-xl border flex items-start gap-2.5 text-xs ${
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

        {authTab === "personal" ? (
          <div className="space-y-4">
            {webAuthnAvailable && (
              <div className="p-3.5 rounded-xl border border-[var(--brand-soft-border)] bg-[var(--brand-soft)]/40 space-y-2.5">
                <Button
                  type="button"
                  disabled={isBiometricLoading || isLockedOut}
                  onClick={handlePasskeyLogin}
                  className="w-full min-h-[46px] rounded-xl bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white font-semibold text-sm gap-2 ledger-press"
                >
                  <Fingerprint className="w-5 h-5" />
                  {isBiometricLoading
                    ? "Memverifikasi Sidik Jari..."
                    : selectedStaff
                    ? `Masuk Sidik Jari (${selectedStaff.name})`
                    : "Masuk 1-Tap Sidik Jari / FaceID"}
                </Button>
                <p className="text-[11px] text-[var(--ledger-muted)] text-center">
                  Sudah mengaktifkan sidik jari di perangkat ini? Langsung ketuk tombol di atas.
                </p>
              </div>
            )}

            {staffDir.length > 0 && (
              <div className="space-y-1.5">
                <span className="text-[11px] font-semibold text-[var(--ledger-muted)] block">
                  Pilih Akun Cepat
                </span>
                <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                  {staffDir.map((st) => {
                    const active = staffCode.trim().toLowerCase() === st.staff_code;
                    return (
                      <button
                        key={st.id}
                        type="button"
                        onClick={() => setStaffCode(st.staff_code)}
                        className={`min-h-[36px] px-2.5 py-1 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 transition-colors ${
                          active
                            ? "border-[var(--brand-accent-ink)] bg-[var(--brand-soft)] text-[var(--brand-soft-ink)] font-semibold"
                            : "border-[color:var(--ledger-hairline)] bg-[var(--ledger-recessed)] text-[var(--ledger-ink)] hover:bg-[var(--ledger-surface)]"
                        }`}
                      >
                        <UserCheck className="w-3.5 h-3.5" />
                        <span>{st.name}</span>
                        {st.has_passkey && (
                          <Fingerprint className="w-3 h-3 text-[var(--brand-accent-ink)]" />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <form onSubmit={handleStaffPinSubmit} className="space-y-3 pt-1 border-t border-[color:var(--ledger-hairline)]">
              <div className="space-y-1">
                <label className="text-xs font-semibold text-[var(--ledger-ink)] block">
                  Kode Staf
                </label>
                <Input
                  value={staffCode}
                  onChange={(e) => setStaffCode(e.target.value)}
                  placeholder="mis: rina"
                  disabled={isLockedOut}
                  className="h-11 rounded-xl text-sm"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-semibold text-[var(--ledger-ink)] block">
                  PIN Staf
                </label>
                <div className="relative">
                  <Input
                    type={showStaffPin ? "text" : "password"}
                    value={staffPin}
                    onChange={(e) => setStaffPin(e.target.value)}
                    placeholder="Masukkan PIN staf..."
                    disabled={isLockedOut}
                    className="h-11 rounded-xl pr-10 text-sm"
                  />
                  <button
                    type="button"
                    onClick={() => setShowStaffPin((v) => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 h-8 w-8 flex items-center justify-center rounded-lg text-[var(--ledger-muted)]"
                    aria-label={showStaffPin ? "Sembunyikan PIN" : "Tampilkan PIN"}
                  >
                    {showStaffPin ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>
              <Button
                type="submit"
                variant="outline"
                disabled={isStaffSubmitting || !staffCode.trim() || !staffPin.trim() || isLockedOut}
                className="w-full min-h-[44px] rounded-xl text-sm font-semibold gap-2"
              >
                <KeyRound className="w-4 h-4" />
                {isStaffSubmitting ? "Memverifikasi..." : "Masuk dengan PIN Staf"}
              </Button>
            </form>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-3 sm:grid-cols-4 gap-1.5 bg-[var(--ledger-recessed)] border border-[color:var(--ledger-hairline)] p-1.5 rounded-xl text-xs font-semibold">
              {(["owner", "manager", "staff", "purchasing", "warehouse", "admin_input", "accountant"] as LoginMode[]).map(
                (r) => {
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
                      className={`min-h-[44px] py-1.5 px-1.5 rounded-lg transition-colors flex flex-col items-center justify-center gap-1 ${
                        isActive
                          ? "bg-[var(--ledger-surface)] text-[var(--brand-soft-ink)] shadow-2xs font-bold border border-[var(--brand-soft-border)]"
                          : "text-[var(--ledger-muted)] hover:text-[var(--ledger-ink)]"
                      }`}
                    >
                      {info.icon}
                      <span className="text-[10px] leading-tight text-center">{info.shortLabel}</span>
                    </button>
                  );
                }
              )}
            </div>

            <div className="p-3 rounded-xl bg-[var(--ledger-recessed)] border border-[color:var(--ledger-hairline)] flex items-start gap-2.5 text-xs text-[var(--ledger-muted)]">
              <div className="shrink-0 mt-0.5">{ROLES_INFO[loginMode].icon}</div>
              <div>
                <span className="font-bold text-[var(--ledger-ink)]">
                  {ROLES_INFO[loginMode].label}:
                </span>{" "}
                {ROLES_INFO[loginMode].desc}
              </div>
            </div>

            {loginMode !== "owner" ? (
              loginMode === "manager" || loginMode === "accountant" ? (
                <div className="p-3 rounded-xl border border-[color:var(--ledger-hairline)] bg-[var(--ledger-recessed)] text-xs text-[var(--ledger-muted)] space-y-2">
                  <p>
                    Role <strong className="text-[var(--ledger-ink)]">{ROLES_INFO[loginMode].label}</strong> menggunakan akun staf individual (tab <strong>Sidik Jari / PIN Staf</strong>).
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => setAuthTab("personal")}
                    className="w-full h-10 rounded-xl bg-[var(--brand-accent)] text-white"
                  >
                    Buka Login Staf / Sidik Jari
                  </Button>
                </div>
              ) : (
                <form onSubmit={handleRoleSubmit} className="space-y-3">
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
                        className="h-11 rounded-xl pr-10 text-sm"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((p) => !p)}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 flex h-8 w-8 items-center justify-center rounded-lg text-[var(--ledger-muted)]"
                        aria-label={showPassword ? "Sembunyikan password" : "Tampilkan password"}
                      >
                        {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>

                  <Button
                    type="submit"
                    disabled={isRoleLoggingIn || !rolePassword.trim() || isLockedOut}
                    className="w-full h-11 rounded-xl bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white font-semibold text-sm"
                  >
                    {isRoleLoggingIn
                      ? "Memverifikasi..."
                      : isLockedOut
                      ? "Akses Diblokir Sementara"
                      : `Masuk sebagai ${ROLES_INFO[loginMode].shortLabel}`}
                  </Button>
                </form>
              )
            ) : (
              <div className="space-y-3">
                {!pinSent ? (
                  <div className="space-y-3">
                    <p className="text-xs text-[var(--ledger-muted)] leading-relaxed text-center">
                      Untuk akses Owner, kode PIN keamanan 6 digit akan dikirimkan langsung ke Telegram terdaftar.
                    </p>
                    <Button
                      type="button"
                      onClick={handleRequestPin}
                      disabled={isRequesting || cooldown > 0 || isLockedOut}
                      className="w-full h-11 rounded-xl bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white font-semibold text-sm flex items-center justify-center gap-2"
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
                        className="h-11 rounded-xl text-center text-lg font-mono tracking-widest"
                        autoFocus
                      />
                    </div>

                    <Button
                      type="submit"
                      disabled={isVerifying || pin.length < 4 || isLockedOut}
                      className="w-full h-11 rounded-xl bg-[var(--brand-accent)] hover:bg-[var(--brand-accent-hover)] text-white font-semibold text-sm"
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
          </>
        )}

        <div className="pt-3 border-t border-[color:var(--ledger-hairline)] text-center">
          <p className="text-[11px] text-[var(--ledger-muted)]">
            Catatan Kerja · Sistem Operasional &amp; Pembukuan Tim
          </p>
        </div>
      </DialogContent>
    </Dialog>
  );
};
