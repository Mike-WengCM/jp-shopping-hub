import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";

export const STORAGE_BUCKET = "jp-shopping-images";

const LS_URL_KEY = "jp_shop_supabase_url";
const LS_ANON_KEY = "jp_shop_supabase_anon_key";
const SIGNED_URL_TTL_SEC = 3600;
const SIGNED_URL_REFRESH_BUFFER_MS = 60_000;
const SIGN_BATCH_SIZE = 100;

let cachedClient = null;
const signedUrlCache = new Map();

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
  signedUrlCache.clear();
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

export function getCachedSignedImageUrl(path) {
  if (!path) return "";
  const hit = signedUrlCache.get(path);
  if (hit && hit.expiresAt > Date.now() + SIGNED_URL_REFRESH_BUFFER_MS) {
    return hit.url;
  }
  return "";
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
  signedUrlCache.set(path, {
    url: data.signedUrl,
    expiresAt: Date.now() + SIGNED_URL_TTL_SEC * 1000,
  });
  return data.signedUrl;
}

export async function getSignedImageUrlsBatch(paths) {
  const unique = [...new Set((paths || []).filter(Boolean))];
  const missing = unique.filter((p) => !getCachedSignedImageUrl(p));
  if (missing.length === 0) return false;

  const supabase = getSupabase();
  if (!supabase) return false;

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
  return updated;
}

export function clearSignedUrlCache() {
  signedUrlCache.clear();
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
