const CACHE = "notenest-web-v6";
const ASSETS = ["./","./index.html","./styles.css","./app.js","./manifest.webmanifest","./vault-crypto.js","./drive-config.js","./google-drive.js","./session-vault.js","./drive-account-binding.js","./vault-sync-batch.js","./vault-snapshot-mapper.js","./vault-sync-store.js","./vault-sync-replay.js"];
self.addEventListener("install", event => event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(ASSETS))));
self.addEventListener("activate", event => event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key))))));
self.addEventListener("fetch", event => {
  if (event.request.method !== "GET") return;
  event.respondWith(caches.match(event.request).then(cached => cached || fetch(event.request).then(response => {
    const copy = response.clone(); caches.open(CACHE).then(cache => cache.put(event.request, copy)); return response;
  }).catch(() => caches.match("./index.html"))));
});