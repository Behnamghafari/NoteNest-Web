const CACHE = "notenest-behnam-v39";
const CACHE_PREFIX = "notenest-behnam-";
const ASSETS = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./local-reset.js",
  "./markdown-renderer.js",
  "./manifest.webmanifest",
  "./vault-crypto.js",
  "./app-lock.js",
  "./drive-config.js",
  "./google-drive.js",
  "./google-drive-module.js",
  "./session-vault.js",
  "./vault-local-store.js",
  "./drive-account-binding.js",
  "./vault-sync-batch.js",
  "./vault-snapshot-mapper.js",
  "./vault-sync-store.js",
  "./vault-sync-audit.js",
  "./vault-sync-guard.js",
  "./vault-sync-replay.js",
  "./sync-namespace.js",
  "./vault-sync-state.js",
  "./folder-tree.js",
  "./sync-scope.js",
  "./vault-sync-outbox.js",
  "./note-sync-status.js",
  "./persian-date.js",
  "./tasks-ui.js",
  "./password-manager-ui.js"
];
const ASSET_URLS = new Set(ASSETS.map(path => new URL(path, self.registration.scope).href));
const APP_SCOPE_PATH = new URL(self.registration.scope).pathname;

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE).then(cache => cache.addAll([...ASSET_URLS]))
  );
  self.skipWaiting();
});

self.addEventListener("message", event => {
  if (event.data?.type === "SKIP_WAITING") self.skipWaiting();
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(
        keys
          .filter(key => key.startsWith(CACHE_PREFIX) && key !== CACHE)
          .map(key => caches.delete(key))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (!url.pathname.startsWith(APP_SCOPE_PATH)) return;

  const isAppAsset =
    ASSET_URLS.has(request.url) ||
    /\.(?:js|css|html|webmanifest)$/.test(url.pathname);
  if (!isAppAsset) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const response = await fetch(request, { cache: "no-store" });
      if (response.ok) await cache.put(request, response.clone());
      return response;
    } catch (error) {
      const cached = await cache.match(request);
      if (cached) return cached;

      // Only document navigations may fall back to the app shell.
      // Never return HTML for a missing JavaScript module.
      if (request.mode === "navigate") {
        const shell = await cache.match(new URL("./index.html", self.registration.scope).href);
        if (shell) return shell;
      }
      throw error;
    }
  })());
});
