export type AppTab =
  | "overview"
  | "transactions"
  | "incoming"
  | "accounting"
  | "laporan-umum"
  | "master"
  | "steward"
  | "menus"
  | "suppliers"
  | "supplier-detail"
  | "inventaris"
  | "tukar-cash-ongkir"
  | "bank-transfers"
  | "transaksi-lanjutan"
  | "talangan"
  | "unpaid"
  | "requests"
  | "approval"
  | "purchasing"
  | "gudang"
  | "produksi"
  | "opname-etalase"
  | "stok-bahan"
  | "users"
  | "config"
  | "ai-chat";

export interface RolePortalMeta {
  title: string;
  badge: string;
  fallbackName: string;
}

export const ROLE_PORTAL_META: Record<string, RolePortalMeta> = {
  admin: {
    title: "Owner / Admin",
    badge: "Kendali Penuh",
    fallbackName: "Owner",
  },
  manager: {
    title: "Staff Manager",
    badge: "Operasional & Rak",
    fallbackName: "Manager",
  },
  staff: {
    title: "Staff Biasa",
    badge: "Dapur & Outlet",
    fallbackName: "Staf",
  },
  warehouse: {
    title: "Bagian Gudang",
    badge: "Penerimaan & Stok",
    fallbackName: "Gudang",
  },
  purchasing: {
    title: "Purchasing",
    badge: "List Belanja & Vendor",
    fallbackName: "Purchasing",
  },
  admin_input: {
    title: "Admin Akuntan",
    badge: "Input Transaksi",
    fallbackName: "Admin Akuntan",
  },
  accountant: {
    title: "Akuntan",
    badge: "Jurnal & Laporan",
    fallbackName: "Akuntan",
  },
};

export function getRolePortalMeta(role?: string | null): RolePortalMeta {
  if (!role) return ROLE_PORTAL_META.admin;
  return ROLE_PORTAL_META[role] || ROLE_PORTAL_META.staff;
}

const ROLE_DEFAULT_HOME: Record<string, string> = {
  admin: "/",
  manager: "/stok-bahan",
  staff: "/stok-bahan",
  warehouse: "/gudang",
  purchasing: "/purchasing",
  admin_input: "/transactions",
  accountant: "/accounting",
};

const ROLE_ALLOWED_TABS: Record<string, ReadonlySet<AppTab>> = {
  manager: new Set<AppTab>([
    "stok-bahan",
    "requests",
    "gudang",
    "produksi",
    "opname-etalase",
    "master",
    "menus",
    "inventaris",
  ]),
  staff: new Set<AppTab>([
    "stok-bahan",
    "requests",
    "gudang",
    "produksi",
    "opname-etalase",
    "master",
    "menus",
    "inventaris",
  ]),
  warehouse: new Set<AppTab>([
    "gudang",
    "stok-bahan",
    "produksi",
    "opname-etalase",
    "master",
    "inventaris",
  ]),
  purchasing: new Set<AppTab>([
    "purchasing",
    "requests",
    "stok-bahan",
    "transactions",
    "suppliers",
    "supplier-detail",
    "master",
    "menus",
  ]),
  admin_input: new Set<AppTab>([
    "transactions",
    "incoming",
    "talangan",
    "tukar-cash-ongkir",
    "bank-transfers",
    "transaksi-lanjutan",
    "requests",
    "menus",
    "inventaris",
  ]),
  accountant: new Set<AppTab>([
    "accounting",
    "laporan-umum",
    "transactions",
    "incoming",
    "unpaid",
    "talangan",
    "tukar-cash-ongkir",
    "bank-transfers",
    "transaksi-lanjutan",
    "suppliers",
    "supplier-detail",
    "master",
    "menus",
    "inventaris",
  ]),
};

const RACK_QR_ALLOWED_ROLES = new Set<string>([
  "admin",
  "manager",
  "warehouse",
  "staff",
  "purchasing",
]);

export function getDefaultHomeRoute(role?: string | null): string {
  if (!role) return "/stok-bahan";
  return ROLE_DEFAULT_HOME[role] || "/stok-bahan";
}

export function isTabAllowedForRole(
  role: string | null | undefined,
  tab: AppTab
): boolean {
  if (role === "admin") return true;
  if (!role) return false;
  const allowlist = ROLE_ALLOWED_TABS[role];
  if (!allowlist) return false;
  return allowlist.has(tab);
}

export function canRoleAccessRackQr(role?: string | null): boolean {
  return Boolean(role && RACK_QR_ALLOWED_ROLES.has(role));
}
