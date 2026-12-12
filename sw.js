const CACHE = "notenest-web-v7";
const ASSETS = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "./manifest.webmanifest",
  "./vault-crypto.js",
  "./drive-config.js",
  "./google-drive.js",
  "./session-vault.js",
  "./drive-account-binding.js",
  "./vault-sync-batch.js",
  "./vault-snapshot-mapper.js",
  "./vault-sync-store.js",
  "./vault-sync-replay.js"
];
const ASSET_URLS = new Set(ASSETS.map(path => new URL(path, self.registration.scope).href));

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE).then(cache => cache.addAll([...ASSET_URLS]))
  );
  self.skipWaiting();
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;

  // Never cache Google APIs, OAuth endpoints, or any other cross-origin data.
  if (new URL(request.url).origin !== self.location.origin) return;

  // Only the app shell is eligible for offline caching.
  if (!ASSET_URLS.has(request.url)) return;

  // Prefer fresh app code; use the precached copy only when offline.
  event.respondWith(
    fetch(request).then(response => {
      if (response.ok) {
        const copy = response.clone();
        event.waitUntil(caches.open(CACHE).then(cache => cache.put(request, copy)));
      }
      return response;
    }).catch(async () => {
      const cached = await caches.match(request);
      if (cached) return cached;
      return caches.match(new URL("./index.html", self.registration.scope).href);
    })
  );
});
