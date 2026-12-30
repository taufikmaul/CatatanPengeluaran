import { useCallback, useEffect, useState } from "react";

export type CatalogViewMode = "simple" | "full";

const STORAGE_KEY = "hc_catalog_view_mode";
const SYNC_EVENT = "hc-catalog-view-mode-change";

function readStoredMode(): CatalogViewMode {
  if (typeof window === "undefined") return "full";
  try {
    const val = window.localStorage.getItem(STORAGE_KEY);
    return val === "simple" ? "simple" : "full";
  } catch {
    return "full";
  }
}

export function useCatalogSimpleMode() {
  const [mode, setModeState] = useState<CatalogViewMode>(() => readStoredMode());

  const setMode = useCallback((next: CatalogViewMode) => {
    setModeState(next);
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Abaikan bila localStorage tidak tersedia
    }
    window.dispatchEvent(new CustomEvent<CatalogViewMode>(SYNC_EVENT, { detail: next }));
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleSync = (event: Event) => {
      const custom = event as CustomEvent<CatalogViewMode>;
      if (custom.detail === "simple" || custom.detail === "full") {
        setModeState(custom.detail);
      }
    };
    const handleStorage = (event: StorageEvent) => {
      if (event.key === STORAGE_KEY) {
        setModeState(event.newValue === "simple" ? "simple" : "full");
      }
    };
    window.addEventListener(SYNC_EVENT, handleSync);
    window.addEventListener("storage", handleStorage);
    return () => {
      window.removeEventListener(SYNC_EVENT, handleSync);
      window.removeEventListener("storage", handleStorage);
    };
  }, []);

  return {
    mode,
    isSimple: mode === "simple",
    setMode,
  };
}
