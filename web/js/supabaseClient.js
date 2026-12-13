import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";

export const STORAGE_BUCKET = "jp-shopping-images";

const LS_URL_KEY = "jp_shop_supabase_url";
const LS_ANON_KEY = "jp_shop_supabase_anon_key";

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

export async function getSignedImageUrl(path) {
  if (!path) return "";
  const hit = signedUrlCache.get(path);
  if (hit && hit.expiresAt > Date.now() + 60_000) {
    return hit.url;
  }
  const supabase = getSupabase();
  if (!supabase) return "";
  const { data, error } = await supabase.storage
    .from(STORAGE_BUCKET)
    .createSignedUrl(path, 3600);
  if (error || !data?.signedUrl) return "";
  signedUrlCache.set(path, { url: data.signedUrl, expiresAt: Date.now() + 3600_000 });
  return data.signedUrl;
}

export function clearSignedUrlCache() {
  signedUrlCache.clear();
}
