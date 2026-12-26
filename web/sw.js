const CACHE_NAME = "jp-shop-shell-v19";
const SHARE_CACHE_NAME = "jp-shop-share-tmp";
const IMAGE_CACHE_NAME = "jp-shop-images-v1";
const MAX_CACHED_IMAGES = 200;
const SHARE_META_KEY = "./__shared_meta__.json";
const SHARE_IMAGE_KEY = "./__shared_image__";
const SUPABASE_STORAGE_SIGN_PREFIX = "/storage/v1/object/sign/jp-shopping-images/";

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
          .filter((k) => k !== CACHE_NAME && k !== SHARE_CACHE_NAME && k !== IMAGE_CACHE_NAME)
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

async function trimImageCache(cache) {
  try {
    const keys = await cache.keys();
    if (keys.length <= MAX_CACHED_IMAGES) return;
    const excess = keys.length - MAX_CACHED_IMAGES;
    for (let i = 0; i < excess; i += 1) {
      await cache.delete(keys[i]);
    }
  } catch {
    // Ignore eviction errors.
  }
}

async function handleSupabaseImageRequest(req, normalizedKey) {
  const cache = await caches.open(IMAGE_CACHE_NAME);
  // Uploaded image paths use immutable UUID filenames; strip ?token= so cached bytes survive token refresh & offline mode.
  const cached = await cache.match(normalizedKey);
  if (cached) return cached;

  try {
    const res = await fetch(req);
    if (res.ok) {
      await cache.put(normalizedKey, res.clone());
      await trimImageCache(cache);
    }
    return res;
  } catch (err) {
    const fallback = await cache.match(normalizedKey);
    if (fallback) return fallback;
    throw err;
  }
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);

  if (req.method === "POST" && url.origin === self.location.origin && url.pathname.endsWith("/share-target")) {
    event.respondWith(handleShareTargetPost(req));
    return;
  }

  if (req.method !== "GET") return;

  if (url.pathname.includes(SUPABASE_STORAGE_SIGN_PREFIX)) {
    const normalizedKey = `${url.origin}${url.pathname}`;
    event.respondWith(handleSupabaseImageRequest(req, normalizedKey));
    return;
  }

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
