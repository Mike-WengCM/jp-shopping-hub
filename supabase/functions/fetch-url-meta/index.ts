import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" },
  });
}

function isBlockedHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().trim();
  if (!lower || lower === "localhost" || lower.endsWith(".local") || lower.endsWith(".internal")) {
    return true;
  }
  // Block IPv4 loopback, private, link-local, and raw IPv6 literals
  if (lower.startsWith("[") || lower.includes(":")) return true;
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(lower);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }
  return false;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#(\d+);/g, (m, dec) => {
      const cp = Number(dec);
      return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    })
    .replace(/&#x([0-9a-f]+);/gi, (m, hex) => {
      const cp = parseInt(hex, 16);
      return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    })
    .trim();
}

function extractMetaContent(html: string, keys: string[]): string {
  const metaTags = html.match(/<meta\b[^>]*>/gi) ?? [];
  for (const tag of metaTags) {
    const propMatch = /(?:property|name)\s*=\s*["']([^"']+)["']/i.exec(tag);
    if (!propMatch) continue;
    const prop = propMatch[1].toLowerCase().trim();
    if (!keys.includes(prop)) continue;
    const contentMatch = /content\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
    const rawVal = contentMatch?.[1] ?? contentMatch?.[2] ?? "";
    if (rawVal.trim()) return decodeHtmlEntities(rawVal);
  }
  return "";
}

function extractTitleTag(html: string): string {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  return match ? decodeHtmlEntities(match[1].replace(/\s+/g, " ")) : "";
}

function extractJpyPriceFromJsonLd(html: string): number | null {
  const scripts = html.match(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi) ?? [];
  for (const script of scripts) {
    const inner = script.replace(/^<script[^>]*>|<\/script>$/gi, "").trim();
    if (!inner) continue;
    try {
      const parsed = JSON.parse(inner);
      const stack: unknown[] = Array.isArray(parsed) ? [...parsed] : [parsed];
      while (stack.length > 0) {
        const node = stack.pop();
        if (!node || typeof node !== "object") continue;
        const record = node as Record<string, unknown>;
        if (record.offers) {
          const offers = Array.isArray(record.offers) ? record.offers : [record.offers];
          for (const offer of offers) {
            if (!offer || typeof offer !== "object") continue;
            const o = offer as Record<string, unknown>;
            const currency = String(o.priceCurrency ?? "").toUpperCase();
            if (currency && currency !== "JPY") continue;
            const num = Number(String(o.price ?? "").replace(/[^\d.]/g, ""));
            if (Number.isFinite(num) && num > 0) return Math.round(num);
          }
        }
        for (const val of Object.values(record)) {
          if (val && typeof val === "object") stack.push(val);
        }
      }
    } catch {
      // Ignore malformed JSON-LD blocks on third-party sites.
    }
  }
  return null;
}

function resolveAbsoluteUrl(candidate: string, baseUrl: string): string {
  if (!candidate) return "";
  try {
    return new URL(candidate, baseUrl).toString();
  } catch {
    return "";
  }
}

const MAX_HTML_BYTES = 250_000;
const MAX_REDIRECTS = 5;

async function readHtmlWithLimit(resp: Response, maxBytes = MAX_HTML_BYTES): Promise<string> {
  if (!resp.body) {
    return (await resp.text()).slice(0, maxBytes);
  }
  const reader = resp.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: false });
  let total = 0;
  let out = "";
  try {
    while (total < maxBytes) {
      const { value, done } = await reader.read();
      if (done || !value) break;
      const remaining = maxBytes - total;
      const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
      total += slice.byteLength;
      out += decoder.decode(slice, { stream: true });
      if (value.byteLength >= remaining) {
        await reader.cancel().catch(() => {});
        break;
      }
    }
    out += decoder.decode();
  } finally {
    reader.releaseLock();
  }
  return out;
}

async function fetchWithSsrfGuard(initialUrl: URL, signal: AbortSignal): Promise<{ resp: Response; finalUrl: string } | null> {
  let current = initialUrl;
  const headers = {
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "ja,zh-TW;q=0.9,en;q=0.8",
  };

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (!["http:", "https:"].includes(current.protocol) || isBlockedHostname(current.hostname)) {
      return null;
    }
    const resp = await fetch(current.toString(), { signal, redirect: "manual", headers });
    if (resp.status >= 300 && resp.status < 400) {
      const loc = resp.headers.get("location");
      await resp.body?.cancel().catch(() => {});
      if (!loc) return null;
      current = new URL(loc, current);
      continue;
    }
    return { resp, finalUrl: resp.url || current.toString() };
  }
  return null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return jsonResponse({ ok: false, error: "Method not allowed" }, 405);
  }

  // Require an authenticated Supabase session to prevent anonymous abuse.
  const authHeader = req.headers.get("Authorization") ?? "";
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  if (!authHeader || !supabaseUrl || !supabaseAnonKey) {
    return jsonResponse({ ok: false, error: "Unauthorized" }, 401);
  }

  const supabase = createClient(supabaseUrl, supabaseAnonKey, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data: authData, error: authError } = await supabase.auth.getUser();
  if (authError || !authData?.user) {
    return jsonResponse({ ok: false, error: "Unauthorized" }, 401);
  }

  let targetUrl = "";
  try {
    const payload = await req.json();
    targetUrl = String(payload?.url ?? "").trim();
  } catch {
    return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400);
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(targetUrl);
  } catch {
    return jsonResponse({ ok: false, title: "", image_url: "", price_jpy: null, site_name: "" });
  }

  if (!["http:", "https:"].includes(parsedUrl.protocol) || isBlockedHostname(parsedUrl.hostname)) {
    return jsonResponse({ ok: false, title: "", image_url: "", price_jpy: null, site_name: "" });
  }

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 6500);
    const fetched = await fetchWithSsrfGuard(parsedUrl, controller.signal);
    clearTimeout(timeoutId);

    if (!fetched) {
      return jsonResponse({ ok: false, title: "", image_url: "", price_jpy: null, site_name: parsedUrl.hostname });
    }
    const { resp, finalUrl } = fetched;

    if (!resp.ok) {
      await resp.body?.cancel().catch(() => {});
      return jsonResponse({ ok: false, title: "", image_url: "", price_jpy: null, site_name: parsedUrl.hostname });
    }

    const contentType = resp.headers.get("content-type") ?? "";
    if (!contentType.includes("text/html") && !contentType.includes("application/xhtml")) {
      await resp.body?.cancel().catch(() => {});
      return jsonResponse({ ok: false, title: "", image_url: "", price_jpy: null, site_name: parsedUrl.hostname });
    }

    const rawHtml = await readHtmlWithLimit(resp, MAX_HTML_BYTES);

    const title =
      extractMetaContent(rawHtml, ["og:title", "twitter:title"]) || extractTitleTag(rawHtml);
    const rawImg = extractMetaContent(rawHtml, [
      "og:image:secure_url",
      "og:image",
      "twitter:image",
      "twitter:image:src",
    ]);
    const imageUrl = resolveAbsoluteUrl(rawImg, finalUrl);
    const siteName =
      extractMetaContent(rawHtml, ["og:site_name"]) || new URL(finalUrl).hostname.replace(/^www\./, "");
    const priceJpy = extractJpyPriceFromJsonLd(rawHtml);

    return jsonResponse({
      ok: Boolean(title || imageUrl),
      title: title.slice(0, 140),
      image_url: imageUrl,
      price_jpy: priceJpy,
      site_name: siteName,
    });
  } catch {
    return jsonResponse({
      ok: false,
      title: "",
      image_url: "",
      price_jpy: null,
      site_name: parsedUrl.hostname,
    });
  }
});
