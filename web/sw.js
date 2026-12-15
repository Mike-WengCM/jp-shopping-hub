const CACHE_NAME = "jp-shop-shell-v6";
const SHELL_ASSETS = [
  "./",
  "./index.html",
  "./css/styles.css",
  "./icon.svg",
  "./manifest.webmanifest",
  "./js/app.js",
  "./js/backup.js",
  "./js/constants.js",
  "./js/imageUtils.js",
  "./js/state.js",
  "./js/supabaseClient.js",
  "./js/utils.js",
  "./js/views/modalsView.js",
  "./js/views/outletView.js",
  "./js/views/settingsView.js",
  "./js/views/shoppingView.js",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS)).catch(() => {})
  );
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
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.endsWith("/config.js") || url.pathname.endsWith("/config.local.js")) return;

  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req))
  );
});
