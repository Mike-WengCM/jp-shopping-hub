const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const MAX_HTML_BYTES = 512_000;
const MAX_REDIRECTS = 5;
const FETCH_TIMEOUT_MS = 7500;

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
    .replace(/&nbsp;/gi, " ")
    .replace(/&yen;/gi, "¥")
    .replace(/&times;/gi, "×")
    .replace(/&ndash;/gi, "–")
    .replace(/&mdash;/gi, "—")
    .replace(/&hellip;/gi, "…")
    .replace(/&#(\d+);/g, (m, dec) => {
      const cp = Number(dec);
      return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    })
    .replace(/&#x([0-9a-f]+);/gi, (m, hex) => {
      const cp = parseInt(hex, 16);
      return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    })
    .replace(/\s+/g, " ")
    .trim();
}

function parseMetaAttributes(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex = /([a-zA-Z_:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let m: RegExpExecArray | null;
  while ((m = attrRegex.exec(tag)) !== null) {
    const key = m[1].toLowerCase();
    const val = m[2] ?? m[3] ?? m[4] ?? "";
    attrs[key] = val;
  }
  return attrs;
}

function extractMetaContent(html: string, keys: string[]): string {
  const keySet = new Set(keys.map((k) => k.toLowerCase()));
  const metaTags = html.match(/<meta\b[^>]*>/gi) ?? [];
  for (const tag of metaTags) {
    const attrs = parseMetaAttributes(tag);
    const prop = (attrs.property || attrs.name || attrs.itemprop || "").toLowerCase().trim();
    if (!prop || !keySet.has(prop)) continue;
    const rawVal = (attrs.content ?? "").trim();
    if (rawVal) return decodeHtmlEntities(rawVal);
  }
  return "";
}

function extractLinkHref(html: string, relTarget: string): string {
  const links = html.match(/<link\b[^>]*>/gi) ?? [];
  for (const tag of links) {
    const attrs = parseMetaAttributes(tag);
    const rel = (attrs.rel || "").toLowerCase().split(/\s+/);
    if (rel.includes(relTarget.toLowerCase()) && attrs.href?.trim()) {
      return decodeHtmlEntities(attrs.href.trim());
    }
  }
  return "";
}

function extractTitleTag(html: string): string {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  return match ? decodeHtmlEntities(match[1]) : "";
}

function parsePriceNumber(raw: unknown): number | null {
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw > 0 ? Math.round(raw) : null;
  }
  const s = String(raw ?? "").trim();
  if (!s) return null;
  const cleaned = s.replace(/,/g, "").match(/\d+(?:\.\d+)?/);
  if (!cleaned) return null;
  const num = Number(cleaned[0]);
  return Number.isFinite(num) && num > 0 ? Math.round(num) : null;
}

function parseJsonLdBlocks(html: string): unknown[] {
  const scripts = html.match(/<script[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi) ?? [];
  const parsedBlocks: unknown[] = [];
  for (const script of scripts) {
    const inner = script.replace(/^<script[^>]*>|<\/script>$/gi, "").trim();
    if (!inner) continue;
    try {
      parsedBlocks.push(JSON.parse(inner));
    } catch {
      // Ignore malformed JSON-LD blocks on third-party sites.
    }
  }
  return parsedBlocks;
}

function extractFromJsonLd(html: string): { title: string; image: string; priceJpy: number | null } {
  const blocks = parseJsonLdBlocks(html);
  let title = "";
  let image = "";
  let priceJpy: number | null = null;

  const extractImageCandidate = (val: unknown): string => {
    if (typeof val === "string") return val.trim();
    if (Array.isArray(val)) {
      for (const entry of val) {
        const hit = extractImageCandidate(entry);
        if (hit) return hit;
      }
    } else if (val && typeof val === "object") {
      const obj = val as Record<string, unknown>;
      for (const k of ["url", "contentUrl", "src"]) {
        if (typeof obj[k] === "string" && obj[k]) return String(obj[k]).trim();
      }
    }
    return "";
  };

  const stack: unknown[] = [...blocks];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node) continue;
    if (Array.isArray(node)) {
      for (const item of node) stack.push(item);
      continue;
    }
    if (typeof node !== "object") continue;

    const record = node as Record<string, unknown>;
    const typeVal = Array.isArray(record["@type"])
      ? record["@type"].map(String).join(" ")
      : String(record["@type"] ?? "");
    const isProduct = /Product/i.test(typeVal);

    if (isProduct) {
      if (!title && typeof record.name === "string" && record.name.trim()) {
        title = decodeHtmlEntities(record.name);
      }
      if (!image && record.image) {
        image = extractImageCandidate(record.image);
      }
    }

    if (priceJpy === null && record.offers) {
      const offers = Array.isArray(record.offers) ? record.offers : [record.offers];
      for (const offer of offers) {
        if (!offer || typeof offer !== "object") continue;
        const o = offer as Record<string, unknown>;
        const currency = String(o.priceCurrency ?? "").toUpperCase().trim();
        if (currency && currency !== "JPY") continue;

        const candidates = [o.price, o.lowPrice, o.highPrice];
        if (o.priceSpecification && typeof o.priceSpecification === "object") {
          const spec = o.priceSpecification as Record<string, unknown>;
          const specCurrency = String(spec.priceCurrency ?? currency).toUpperCase().trim();
          if (!specCurrency || specCurrency === "JPY") {
            candidates.unshift(spec.price, spec.minPrice);
          }
        }
        for (const c of candidates) {
          const parsed = parsePriceNumber(c);
          if (parsed !== null) {
            priceJpy = parsed;
            break;
          }
        }
        if (priceJpy !== null) break;
      }
    }

    for (const val of Object.values(record)) {
      if (val && typeof val === "object") stack.push(val);
    }
  }

  return { title, image, priceJpy };
}

function extractJpyPriceFromMeta(html: string): number | null {
  const currency = extractMetaContent(html, [
    "product:price:currency",
    "og:price:currency",
    "priceCurrency",
  ]).toUpperCase();
  if (currency && currency !== "JPY") return null;

  const rawPrice = extractMetaContent(html, [
    "product:price:amount",
    "og:price:amount",
    "price",
  ]);
  if (!rawPrice) return null;
  return parsePriceNumber(rawPrice);
}

function resolveAbsoluteUrl(candidate: string, baseUrl: string): string {
  if (!candidate) return "";
  try {
    const resolved = new URL(candidate, baseUrl);
    if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return "";
    return resolved.toString();
  } catch {
    return "";
  }
}

function normalizeCharsetLabel(raw: string): string {
  const lower = raw.toLowerCase().trim().replace(/['"]/g, "");
  if (!lower) return "utf-8";
  if (lower === "utf8" || lower === "utf-8") return "utf-8";
  if (lower === "shift_jis" || lower === "shift-jis" || lower === "sjis" || lower === "x-sjis" || lower === "ms932" || lower === "windows-31j") {
    return "shift-jis";
  }
  if (lower === "euc-jp" || lower === "euc_jp" || lower === "x-euc-jp") return "euc-jp";
  if (lower === "iso-2022-jp") return "iso-2022-jp";
  return lower;
}

function detectHtmlCharset(bytes: Uint8Array, contentType: string): string {
  const ctMatch = /charset\s*=\s*([^\s;]+)/i.exec(contentType);
  if (ctMatch) return normalizeCharsetLabel(ctMatch[1]);

  const headAscii = new TextDecoder("ascii", { fatal: false }).decode(bytes.subarray(0, 4096));
  const metaCharset = /<meta\b[^>]*\bcharset\s*=\s*["']?\s*([a-zA-Z0-9._-]+)/i.exec(headAscii);
  if (metaCharset) return normalizeCharsetLabel(metaCharset[1]);

  return "utf-8";
}

function decodeHtmlBytes(bytes: Uint8Array, contentType: string): string {
  const charset = detectHtmlCharset(bytes, contentType);
  try {
    return new TextDecoder(charset, { fatal: false }).decode(bytes);
  } catch {
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  }
}

async function readBytesWithLimit(resp: Response, maxBytes = MAX_HTML_BYTES): Promise<Uint8Array> {
  if (!resp.body) {
    const buf = await resp.arrayBuffer();
    return new Uint8Array(buf.slice(0, maxBytes));
  }
  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { value, done } = await reader.read();
      if (done || !value) break;
      const remaining = maxBytes - total;
      const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
      chunks.push(slice);
      total += slice.byteLength;
      if (value.byteLength >= remaining) {
        await reader.cancel().catch(() => {});
        break;
      }
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

async function fetchWithSsrfGuard(
  initialUrl: URL,
  signal: AbortSignal,
  acceptHeader = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
): Promise<{ resp: Response; finalUrl: string } | null> {
  let current = initialUrl;
  const headers = {
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Accept": acceptHeader,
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

async function tryFetchShopifyMeta(
  finalUrl: string,
  signal: AbortSignal
): Promise<{ title?: string; imageUrl?: string; priceJpy?: number | null }> {
  try {
    const u = new URL(finalUrl);
    const match = /^(\/products\/[^/?#]+)/i.exec(u.pathname);
    if (!match) return {};
    const jsUrl = new URL(`${match[1].replace(/\.(js|json)$/i, "")}.js`, u.origin);
    const fetched = await fetchWithSsrfGuard(jsUrl, signal, "application/json,*/*;q=0.8");
    if (!fetched || !fetched.resp.ok) {
      await fetched?.resp.body?.cancel().catch(() => {});
      return {};
    }
    const ct = fetched.resp.headers.get("content-type") ?? "";
    if (!ct.includes("json") && !ct.includes("javascript")) {
      await fetched.resp.body?.cancel().catch(() => {});
      return {};
    }
    const data = await fetched.resp.json() as Record<string, unknown>;
    const title = typeof data.title === "string" ? data.title.trim() : "";
    let imageUrl = "";
    if (typeof data.featured_image === "string") {
      imageUrl = resolveAbsoluteUrl(data.featured_image, finalUrl);
    } else if (Array.isArray(data.images) && typeof data.images[0] === "string") {
      imageUrl = resolveAbsoluteUrl(data.images[0], finalUrl);
    }
    let priceJpy: number | null = null;
    if (typeof data.price === "number" && data.price > 0) {
      priceJpy = Math.round(data.price / 100);
    }
    return { title, imageUrl, priceJpy };
  } catch {
    return {};
  }
}

async function verifySupabaseUser(
  supabaseUrl: string,
  supabaseAnonKey: string,
  authHeader: string
): Promise<boolean> {
  try {
    const resp = await fetch(`${supabaseUrl.replace(/\/+$/, "")}/auth/v1/user`, {
      method: "GET",
      headers: {
        apikey: supabaseAnonKey,
        Authorization: authHeader,
      },
    });
    if (!resp.ok) {
      await resp.body?.cancel().catch(() => {});
      return false;
    }
    const user = (await resp.json()) as { id?: string } | null;
    return Boolean(user?.id);
  } catch {
    return false;
  }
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

  const isAuthenticated = await verifySupabaseUser(supabaseUrl, supabaseAnonKey, authHeader);
  if (!isAuthenticated) {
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

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const fetched = await fetchWithSsrfGuard(parsedUrl, controller.signal);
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

    const rawBytes = await readBytesWithLimit(resp, MAX_HTML_BYTES);
    const rawHtml = decodeHtmlBytes(rawBytes, contentType);
    const ld = extractFromJsonLd(rawHtml);

    let title =
      extractMetaContent(rawHtml, ["og:title", "twitter:title"]) ||
      ld.title ||
      extractTitleTag(rawHtml);
    const rawImg =
      extractMetaContent(rawHtml, [
        "og:image:secure_url",
        "og:image",
        "og:image:url",
        "twitter:image",
        "twitter:image:src",
      ]) ||
      ld.image ||
      extractLinkHref(rawHtml, "image_src");
    let imageUrl = resolveAbsoluteUrl(rawImg, finalUrl);
    const siteName =
      extractMetaContent(rawHtml, ["og:site_name"]) || new URL(finalUrl).hostname.replace(/^www\./, "");
    let priceJpy = ld.priceJpy ?? extractJpyPriceFromMeta(rawHtml);

    const looksLikeShopify = /cdn\.shopify\.com|Shopify\.shop/i.test(rawHtml);
    if (looksLikeShopify && (!title || !imageUrl || priceJpy === null)) {
      const shopify = await tryFetchShopifyMeta(finalUrl, controller.signal);
      if (!title && shopify.title) title = shopify.title;
      if (!imageUrl && shopify.imageUrl) imageUrl = shopify.imageUrl;
      if (priceJpy === null && shopify.priceJpy !== undefined) priceJpy = shopify.priceJpy;
    }

    return jsonResponse({
      ok: Boolean(title || imageUrl || priceJpy !== null),
      title: title.slice(0, 140),
      image_url: imageUrl,
      price_jpy: priceJpy,
      site_name: siteName,
      resolved_url: finalUrl,
    });
  } catch {
    return jsonResponse({
      ok: false,
      title: "",
      image_url: "",
      price_jpy: null,
      site_name: parsedUrl.hostname,
    });
  } finally {
    clearTimeout(timeoutId);
  }
});
