const CACHE_NAME = "catatan-kerja-assets-v1";

self.addEventListener("install", () => {
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Data API selalu network-only agar saldo stok & keuangan tidak pernah stale
  if (url.pathname.startsWith("/api/")) return;

  // Aset Vite content-hashed & ikon PWA pakai cache-first
  if (
    url.pathname.startsWith("/app/assets/") ||
    url.pathname.startsWith("/assets/") ||
    url.pathname.startsWith("/app/icons/")
  ) {
    event.respondWith(
      caches.open(CACHE_NAME).then(async (cache) => {
        const cached = await cache.match(request);
        if (cached) return cached;
        const fresh = await fetch(request);
        if (fresh && fresh.ok) {
          cache.put(request, fresh.clone());
        }
        return fresh;
      })
    );
    return;
  }

  // Navigasi HTML SPA: network-first dengan fallback cache shell
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request).catch(async () => {
        const cache = await caches.open(CACHE_NAME);
        return (await cache.match("/app/")) || Response.error();
      })
    );
  }
});
