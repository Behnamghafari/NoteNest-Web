const CACHE = "notenest-web-v9";
const ASSETS = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./manifest.webmanifest",
  "./vault-crypto.js",
  "./drive-config.js",
  "./google-drive.js",
  "./google-drive-module.js",
  "./session-vault.js",
  "./drive-account-binding.js",
  "./vault-sync-batch.js",
  "./vault-snapshot-mapper.js",
  "./vault-sync-store.js",
  "./vault-sync-replay.js"
];
const ASSET_URLS = new Set(ASSETS.map(path => new URL(path, self.registration.scope).href));
const APP_SCOPE_PATH = new URL(self.registration.scope).pathname;

self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll([...ASSET_URLS])));
  self.skipWaiting();
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(key => key.startsWith("notenest-web-") && key !== CACHE).map(key => caches.delete(key)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  // Never intercept Google APIs, OAuth endpoints, or other cross-origin data.
  if (url.origin !== self.location.origin) return;
  if (!url.pathname.startsWith(APP_SCOPE_PATH)) return;

  // GitHub Pages is a static app: always revalidate same-origin HTML, JS, CSS
  // and manifest assets, while retaining an app-only offline fallback.
  const isAppAsset = ASSET_URLS.has(request.url) || /\.(?:js|css|html|webmanifest)$/.test(url.pathname);
  if (!isAppAsset) return;

  event.respondWith(
    fetch(request, { cache: "no-store" }).then(async response => {
      if (response.ok) {
        await caches.open(CACHE).then(cache => cache.put(request, response.clone()));
      }
      return response;
    }).catch(async () => {
      const cached = await caches.match(request);
      if (cached) return cached;
      return caches.match(new URL("./index.html", self.registration.scope).href);
    })
  );
});
