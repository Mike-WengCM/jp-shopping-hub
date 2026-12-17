const CACHE_NAME = "jp-shop-shell-v10";
const SHARE_CACHE_NAME = "jp-shop-share-tmp";
const SHARE_META_KEY = "./__shared_meta__.json";
const SHARE_IMAGE_KEY = "./__shared_image__";

const SHELL_ASSETS = [
  "./",
  "./index.html",
  "./css/styles.css",
  "./icon.svg",
  "./apple-touch-icon.png",
  "./icon-192.png",
  "./icon-512.png",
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
      Promise.all(
        keys
          .filter((k) => k !== CACHE_NAME && k !== SHARE_CACHE_NAME)
          .map((k) => caches.delete(k))
      )
    )
  );
  self.clients.claim();
});

async function handleShareTargetPost(request) {
  try {
    const formData = await request.formData();
    const title = String(formData.get("title") || "");
    const text = String(formData.get("text") || "");
    const url = String(formData.get("url") || "");
    const file = formData.get("image");
    const hasFile = Boolean(file && typeof file === "object" && file.size > 0);

    const cache = await caches.open(SHARE_CACHE_NAME);
    await cache.put(
      SHARE_META_KEY,
      new Response(JSON.stringify({ title, text, url, hasFile, fileName: hasFile ? file.name : "" }), {
        headers: { "Content-Type": "application/json" },
      })
    );
    if (hasFile) {
      await cache.put(
        SHARE_IMAGE_KEY,
        new Response(file, {
          headers: { "Content-Type": file.type || "image/png" },
        })
      );
    } else {
      await cache.delete(SHARE_IMAGE_KEY);
    }
  } catch {
    // Redirect even if payload parsing fails so the user lands back in the app.
  }
  return Response.redirect(new URL("./?shared=1", self.location.href).toString(), 303);
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);

  if (req.method === "POST" && url.origin === self.location.origin && url.pathname.endsWith("/share-target")) {
    event.respondWith(handleShareTargetPost(req));
    return;
  }

  if (req.method !== "GET") return;

  const isSameOrigin = url.origin === self.location.origin;
  const isEsmCdn = url.origin === "https://esm.sh";
  if (!isSameOrigin && !isEsmCdn) return;
  if (isSameOrigin && (url.pathname.endsWith("/config.js") || url.pathname.endsWith("/config.local.js"))) return;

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
