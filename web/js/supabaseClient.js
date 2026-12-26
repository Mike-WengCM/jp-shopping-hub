import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";

export const STORAGE_BUCKET = "jp-shopping-images";
export const OFFLINE_IMAGE_CACHE_NAME = "jp-shop-images-v1";

const LS_URL_KEY = "jp_shop_supabase_url";
const LS_ANON_KEY = "jp_shop_supabase_anon_key";
const LS_SIGNED_CACHE_KEY = "jp_shop_signed_url_cache_v1";
const SIGNED_URL_TTL_SEC = 3600;
const SIGNED_URL_REFRESH_BUFFER_MS = 60_000;
const SIGN_BATCH_SIZE = 100;
const MAX_PERSISTED_SIGNED_URLS = 300;

let cachedClient = null;
const signedUrlCache = new Map();
let signedCacheHydrated = false;

function hydrateSignedUrlCache() {
  if (signedCacheHydrated) return;
  signedCacheHydrated = true;
  try {
    const raw = localStorage.getItem(LS_SIGNED_CACHE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return;
    for (const [path, entry] of Object.entries(parsed)) {
      if (entry && typeof entry.url === "string" && typeof entry.expiresAt === "number") {
        signedUrlCache.set(path, { url: entry.url, expiresAt: entry.expiresAt });
      }
    }
  } catch {
    // Ignore malformed cache.
  }
}

function persistSignedUrlCache() {
  try {
    const entries = [...signedUrlCache.entries()];
    entries.sort((a, b) => (b[1]?.expiresAt || 0) - (a[1]?.expiresAt || 0));
    const trimmed = entries.slice(0, MAX_PERSISTED_SIGNED_URLS);
    const obj = {};
    for (const [k, v] of trimmed) {
      obj[k] = v;
    }
    localStorage.setItem(LS_SIGNED_CACHE_KEY, JSON.stringify(obj));
  } catch {
    // Ignore quota errors.
  }
}

export function getRuntimeConfig() {
  const winCfg = window.__APP_CONFIG__ || {};
  const url = (winCfg.SUPABASE_URL || localStorage.getItem(LS_URL_KEY) || "").trim().replace(/\/+$/, "");
  const anonKey = (winCfg.SUPABASE_ANON_KEY || localStorage.getItem(LS_ANON_KEY) || "").trim();
  const hasInjectedConfig = Boolean((winCfg.SUPABASE_URL || "").trim() && (winCfg.SUPABASE_ANON_KEY || "").trim());
  return { url, anonKey, hasInjectedConfig };
}

export function saveLocalConfig(url, anonKey) {
  const cleanUrl = (url || "").trim().replace(/\/+$/, "");
  const cleanKey = (anonKey || "").trim();
  if (cleanUrl) localStorage.setItem(LS_URL_KEY, cleanUrl);
  else localStorage.removeItem(LS_URL_KEY);

  if (cleanKey) localStorage.setItem(LS_ANON_KEY, cleanKey);
  else localStorage.removeItem(LS_ANON_KEY);

  cachedClient = null;
  clearSignedUrlCache();
}

export function getSupabase() {
  const { url, anonKey } = getRuntimeConfig();
  if (!url || !anonKey) return null;
  if (!cachedClient) {
    cachedClient = createClient(url, anonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
      },
    });
  }
  return cachedClient;
}

export function getCachedSignedImageUrl(path, { allowExpired = false } = {}) {
  if (!path) return "";
  hydrateSignedUrlCache();
  const hit = signedUrlCache.get(path);
  if (!hit || !hit.url) return "";
  if (allowExpired) return hit.url;
  if (hit.expiresAt > Date.now() + SIGNED_URL_REFRESH_BUFFER_MS) {
    return hit.url;
  }
  return "";
}

export function forgetSignedImageUrl(path) {
  if (!path) return;
  hydrateSignedUrlCache();
  const hit = signedUrlCache.get(path);
  if (hit) {
    signedUrlCache.delete(path);
    persistSignedUrlCache();
    if (typeof caches !== "undefined" && hit.url) {
      try {
        const u = new URL(hit.url);
        const cacheKey = `${u.origin}${u.pathname}`;
        caches.open(OFFLINE_IMAGE_CACHE_NAME).then((c) => c.delete(cacheKey)).catch(() => {});
      } catch {
        // Ignore invalid URL.
      }
    }
  }
}

export async function getSignedImageUrl(path) {
  const cached = getCachedSignedImageUrl(path);
  if (cached) return cached;
  if (!path) return "";
  const supabase = getSupabase();
  if (!supabase) return "";
  const { data, error } = await supabase.storage
    .from(STORAGE_BUCKET)
    .createSignedUrl(path, SIGNED_URL_TTL_SEC);
  if (error || !data?.signedUrl) return "";
  hydrateSignedUrlCache();
  signedUrlCache.set(path, {
    url: data.signedUrl,
    expiresAt: Date.now() + SIGNED_URL_TTL_SEC * 1000,
  });
  persistSignedUrlCache();
  return data.signedUrl;
}

export async function getSignedImageUrlsBatch(paths) {
  const unique = [...new Set((paths || []).filter(Boolean))];
  const missing = unique.filter((p) => !getCachedSignedImageUrl(p));
  if (missing.length === 0) return false;

  const supabase = getSupabase();
  if (!supabase) return false;

  hydrateSignedUrlCache();
  let updated = false;
  for (let i = 0; i < missing.length; i += SIGN_BATCH_SIZE) {
    const chunk = missing.slice(i, i + SIGN_BATCH_SIZE);
    const { data, error } = await supabase.storage
      .from(STORAGE_BUCKET)
      .createSignedUrls(chunk, SIGNED_URL_TTL_SEC);

    if (!error && Array.isArray(data)) {
      const expiresAt = Date.now() + SIGNED_URL_TTL_SEC * 1000;
      for (const entry of data) {
        if (entry?.path && entry?.signedUrl) {
          signedUrlCache.set(entry.path, { url: entry.signedUrl, expiresAt });
          updated = true;
        }
      }
      const stillMissing = chunk.filter((p) => !getCachedSignedImageUrl(p));
      if (stillMissing.length > 0) {
        await Promise.all(
          stillMissing.map(async (p) => {
            if (await getSignedImageUrl(p)) updated = true;
          })
        );
      }
    } else {
      await Promise.all(
        chunk.map(async (p) => {
          if (await getSignedImageUrl(p)) updated = true;
        })
      );
    }
  }
  if (updated) persistSignedUrlCache();
  return updated;
}

export function clearSignedUrlCache() {
  signedUrlCache.clear();
  signedCacheHydrated = true;
  try {
    localStorage.removeItem(LS_SIGNED_CACHE_KEY);
  } catch {
    // Ignore storage errors.
  }
}

export async function clearOfflineImageCache() {
  if (typeof caches === "undefined") return;
  try {
    await caches.delete(OFFLINE_IMAGE_CACHE_NAME);
  } catch {
    // Ignore Cache API errors.
  }
}

export async function fetchAllPaged(buildQuery, pageSize = 1000) {
  const allRows = [];
  let from = 0;
  while (true) {
    const { data, error } = await buildQuery().range(from, from + pageSize - 1);
    if (error) return { data: allRows, error };
    const rows = Array.isArray(data) ? data : [];
    allRows.push(...rows);
    if (rows.length < pageSize) {
      return { data: allRows, error: null };
    }
    from += pageSize;
  }
}
