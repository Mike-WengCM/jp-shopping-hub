const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const MAX_HTML_BYTES = 1_536_000;
const MAX_REDIRECTS = 5;
const TOTAL_TIMEOUT_MS = 10_000;
const REDIRECT_TIMEOUT_MS = 4_500;
const HTML_TIMEOUT_MS = 6_500;
const SHOPIFY_TIMEOUT_MS = 4_500;

const HTML_ENTITY_MAP: Record<string, string> = {
  amp: "&",
  quot: '"',
  apos: "'",
  lt: "<",
  gt: ">",
  nbsp: " ",
  yen: "¥",
  times: "×",
  ndash: "–",
  mdash: "—",
  hellip: "…",
};

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" },
  });
}

function isBlockedHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().trim().replace(/\.+$/, "");
  if (!lower || lower === "localhost" || lower.endsWith(".local") || lower.endsWith(".internal")) {
    return true;
  }
  // Block raw IPv6 literals
  if (lower.startsWith("[") || lower.includes(":")) return true;
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(lower);
  if (ipv4Match) {
    const [a, b, c] = [Number(ipv4Match[1]), Number(ipv4Match[2]), Number(ipv4Match[3])];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a === 169 && b === 254) return true; // link-local
    if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // IETF / TEST-NET-1
    if (a === 192 && b === 168) return true; // RFC1918
    if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
    if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
    if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
    if (a >= 224) return true; // multicast & reserved
  }
  return false;
}

// Single-pass decoder prevents double-unescaping sequences like "&amp;quot;".
function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
      const lower = entity.toLowerCase();
      if (lower.startsWith("#x")) {
        const cp = parseInt(lower.slice(2), 16);
        return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : match;
      }
      if (lower.startsWith("#")) {
        const cp = Number(lower.slice(1));
        return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : match;
      }
      return Object.prototype.hasOwnProperty.call(HTML_ENTITY_MAP, lower)
        ? HTML_ENTITY_MAP[lower]
        : match;
    })
    .replace(/\s+/g, " ")
    .trim();
}

function stripNonVisibleHtmlForMeta(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<template\b[^>]*>[\s\S]*?<\/template>/gi, " ")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ");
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

function isLikelyJapanesePage(rawHtml: string, finalUrl: string, cleanHtml = ""): boolean {
  try {
    const u = new URL(finalUrl);
    const host = u.hostname.toLowerCase();
    if (host.endsWith(".jp") || host.endsWith(".co.jp")) return true;
    if (/^\/ja(?:[-_][a-z]{2})?(?:\/|$)/i.test(u.pathname)) return true;
  } catch {
    // Ignore malformed URL.
  }
  if (/<html\b[^>]*\blang\s*=\s*["']?ja\b/i.test(rawHtml.slice(0, 4096))) {
    return true;
  }
  const ogLocale = cleanHtml ? extractMetaContent(cleanHtml, ["og:locale"]).toLowerCase() : "";
  if (ogLocale.startsWith("ja")) return true;
  return false;
}

function cleanSiteSuffixFromTitle(title: string, siteName: string): string {
  let out = title.trim();
  if (!out) return "";

  const candidates = [siteName.trim()].filter((s) => s.length >= 2);
  const commonJpSuffixes = [
    "楽天市場",
    "Amazon.co.jp",
    "Yahoo!ショッピング",
    "ヤフーショッピング",
    "ZOZOTOWN",
    "メルカリ",
  ];
  for (const s of commonJpSuffixes) {
    if (!candidates.some((c) => c.toLowerCase() === s.toLowerCase())) {
      candidates.push(s);
    }
  }

  for (const suffix of candidates) {
    const escaped = suffix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const patterns = [
      new RegExp(`\\s*[|｜]\\s*${escaped}$`, "i"),
      new RegExp(`\\s+[-–—:]\\s+${escaped}$`, "i"),
      new RegExp(`\\s*[:：]\\s*${escaped}$`, "i"),
    ];
    for (const pat of patterns) {
      const stripped = out.replace(pat, "").trim();
      if (stripped && stripped.length >= 2) {
        out = stripped;
        break;
      }
    }
  }
  return out;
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

function hasExplicitJpyHint(raw: unknown): boolean {
  const s = String(raw ?? "");
  return /[¥￥]|円|\bJPY\b|税込|税抜/i.test(s);
}

function hasNonJpyCurrencyHint(raw: unknown): boolean {
  const s = String(raw ?? "");
  return /\b(?:USD|TWD|NTD|HKD|EUR|GBP|KRW|CNY|RMB|SGD|AUD|CAD)\b|NT\$|HK\$|US\$|\$/i.test(s);
}

function hasDecimalCents(raw: unknown): boolean {
  const s = String(raw ?? "").replace(/,/g, "");
  const m = /\d+\.(\d+)/.exec(s);
  if (!m) return false;
  return Number(m[1]) !== 0;
}

function parseJsonLdBlocks(html: string): unknown[] {
  const scripts =
    html.match(
      /<script\b[^>]*\btype\s*=\s*(?:"application\/ld\+json[^"]*"|'application\/ld\+json[^']*'|application\/ld\+json\b)[^>]*>([\s\S]*?)<\/script>/gi
    ) ?? [];
  const parsedBlocks: unknown[] = [];
  for (const script of scripts) {
    const inner = script.replace(/^<script\b[^>]*>|<\/script>$/gi, "").trim();
    if (!inner) continue;
    try {
      parsedBlocks.push(JSON.parse(inner));
    } catch {
      // Ignore malformed JSON-LD blocks on third-party sites.
    }
  }
  return parsedBlocks;
}

function extractImageCandidate(val: unknown): string {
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
}

function extractPriceFromOffer(offer: Record<string, unknown>, isJapanese: boolean): number | null {
  const currency = String(offer.priceCurrency ?? "").toUpperCase().trim();
  if (currency && currency !== "JPY") return null;

  const candidates: Array<{ value: unknown; specCurrency: string }> = [];
  if (offer.priceSpecification) {
    const specs = Array.isArray(offer.priceSpecification)
      ? offer.priceSpecification
      : [offer.priceSpecification];
    for (const specRaw of specs) {
      if (!specRaw || typeof specRaw !== "object") continue;
      const spec = specRaw as Record<string, unknown>;
      const specCurrency = String(spec.priceCurrency ?? currency).toUpperCase().trim();
      if (specCurrency && specCurrency !== "JPY") continue;
      candidates.push(
        { value: spec.price, specCurrency },
        { value: spec.minPrice, specCurrency }
      );
    }
  }
  candidates.push(
    { value: offer.price, specCurrency: currency },
    { value: offer.lowPrice, specCurrency: currency },
    { value: offer.highPrice, specCurrency: currency }
  );

  for (const { value, specCurrency } of candidates) {
    if (value === null || value === undefined || value === "") continue;
    if (hasNonJpyCurrencyHint(value)) continue;
    if (!specCurrency && !hasExplicitJpyHint(value) && (!isJapanese || hasDecimalCents(value))) {
      continue;
    }
    const parsed = parsePriceNumber(value);
    if (parsed !== null) return parsed;
  }
  return null;
}

function isInStockAvailability(raw: unknown): boolean {
  const s = String(raw ?? "");
  return /InStock|LimitedAvailability|PreOrder|OnlineOnly|InStoreOnly/i.test(s);
}

function isOutOfStockAvailability(raw: unknown): boolean {
  const s = String(raw ?? "");
  return /OutOfStock|SoldOut|Discontinued|BackOrder/i.test(s);
}

const SKIP_RELATED_PRODUCT_KEYS = new Set([
  "isRelatedTo",
  "isSimilarTo",
  "isAccessoryOrSparePartFor",
  "review",
  "reviews",
  "breadcrumb",
]);

function extractFromJsonLd(
  html: string,
  isJapanese: boolean
): { title: string; image: string; priceJpy: number | null } {
  const blocks = parseJsonLdBlocks(html);
  let title = "";
  let image = "";
  let priceJpy: number | null = null;
  let fallbackPriceJpy: number | null = null;
  let oosFallbackPriceJpy: number | null = null;

  // Document-order DFS (push children in reverse) so main Product wins over trailing recommendations.
  const stack: Array<{ node: unknown; insideProduct: boolean }> = [];
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    stack.push({ node: blocks[i], insideProduct: false });
  }

  while (stack.length > 0) {
    const current = stack.pop()!;
    const { node } = current;
    if (!node) continue;
    if (Array.isArray(node)) {
      for (let i = node.length - 1; i >= 0; i -= 1) {
        stack.push({ node: node[i], insideProduct: current.insideProduct });
      }
      continue;
    }
    if (typeof node !== "object") continue;

    const record = node as Record<string, unknown>;
    const typeVal = Array.isArray(record["@type"])
      ? record["@type"].map(String).join(" ")
      : String(record["@type"] ?? "");
    const isProduct = /\bProduct\b|\bProductGroup\b/i.test(typeVal);
    const insideProduct = current.insideProduct || isProduct;

    if (isProduct) {
      if (!title && typeof record.name === "string" && record.name.trim()) {
        title = decodeHtmlEntities(record.name);
      }
      if (!image && record.image) {
        image = extractImageCandidate(record.image);
      }
    }

    if (insideProduct && priceJpy === null && record.offers) {
      const rawOffers = Array.isArray(record.offers) ? record.offers : [record.offers];
      const expandedOffers: Record<string, unknown>[] = [];
      for (const entry of rawOffers) {
        if (!entry || typeof entry !== "object") continue;
        const o = entry as Record<string, unknown>;
        if (Array.isArray(o.offers)) {
          for (const sub of o.offers) {
            if (sub && typeof sub === "object") expandedOffers.push(sub as Record<string, unknown>);
          }
        }
        expandedOffers.push(o);
      }

      for (const o of expandedOffers) {
        const parsed = extractPriceFromOffer(o, isJapanese);
        if (parsed === null) continue;
        if (isInStockAvailability(o.availability)) {
          priceJpy = parsed;
          break;
        }
        if (isOutOfStockAvailability(o.availability)) {
          if (oosFallbackPriceJpy === null) oosFallbackPriceJpy = parsed;
        } else if (fallbackPriceJpy === null) {
          fallbackPriceJpy = parsed;
        }
      }
    }

    const entries = Object.entries(record);
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const [key, val] = entries[i];
      if (!val || typeof val !== "object") continue;
      if (SKIP_RELATED_PRODUCT_KEYS.has(key)) continue;
      // Avoid recursing into unrelated offers when we already inspected them on Product nodes.
      if (key === "offers") continue;
      stack.push({ node: val, insideProduct });
    }
  }

  return { title, image, priceJpy: priceJpy ?? fallbackPriceJpy ?? oosFallbackPriceJpy };
}

function extractJpyPriceFromMeta(cleanHtml: string, isJapanese: boolean): number | null {
  const currency = extractMetaContent(cleanHtml, [
    "product:price:currency",
    "og:price:currency",
    "priceCurrency",
  ]).toUpperCase();
  if (currency && currency !== "JPY") return null;

  const rawPrice = extractMetaContent(cleanHtml, [
    "product:price:amount",
    "og:price:amount",
    "price",
  ]);
  if (!rawPrice) return null;
  if (hasNonJpyCurrencyHint(rawPrice)) return null;
  if (!currency && !hasExplicitJpyHint(rawPrice) && (!isJapanese || hasDecimalCents(rawPrice))) {
    return null;
  }
  return parsePriceNumber(rawPrice);
}

function extractFromNextData(
  rawHtml: string,
  isJapanese: boolean
): { title: string; image: string; priceJpy: number | null } {
  const match = /<script\b[^>]*\bid\s*=\s*["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i.exec(rawHtml);
  if (!match) return { title: "", image: "", priceJpy: null };

  let data: unknown;
  try {
    data = JSON.parse(match[1].trim());
  } catch {
    return { title: "", image: "", priceJpy: null };
  }

  const pageProps =
    data && typeof data === "object" && (data as Record<string, unknown>).props
      ? ((data as Record<string, unknown>).props as Record<string, unknown>)?.pageProps
      : null;
  const root = pageProps && typeof pageProps === "object" ? pageProps : data;
  if (!root || typeof root !== "object") return { title: "", image: "", priceJpy: null };

  const rootObj = root as Record<string, unknown>;
  const directCandidates = [
    rootObj.product,
    rootObj.item,
    rootObj.productData,
    rootObj.initialProduct,
    rootObj.data,
  ].filter((v) => v && typeof v === "object" && !Array.isArray(v)) as Record<string, unknown>[];

  for (const cand of directCandidates) {
    const t =
      (typeof cand.name === "string" && cand.name.trim()) ||
      (typeof cand.title === "string" && cand.title.trim()) ||
      "";
    const img = extractImageCandidate(cand.image ?? cand.images ?? cand.featuredImage ?? cand.thumbnail);
    let price: number | null = null;
    const rawCurrency = String(cand.currency ?? cand.priceCurrency ?? "").toUpperCase().trim();
    if (!rawCurrency || rawCurrency === "JPY") {
      for (const pk of ["salePrice", "price", "priceJpy", "taxIncludedPrice"]) {
        const val = cand[pk];
        if (val === null || val === undefined || val === "") continue;
        if (hasNonJpyCurrencyHint(val)) continue;
        if (!rawCurrency && !hasExplicitJpyHint(val) && (!isJapanese || hasDecimalCents(val))) {
          continue;
        }
        const parsed = parsePriceNumber(val);
        if (parsed !== null && parsed <= 10_000_000) {
          price = parsed;
          break;
        }
      }
    }
    if (t || img || price !== null) {
      return { title: t ? decodeHtmlEntities(t) : "", image: img, priceJpy: price };
    }
  }
  return { title: "", image: "", priceJpy: null };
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
  if (
    lower === "shift_jis" ||
    lower === "shift-jis" ||
    lower === "sjis" ||
    lower === "x-sjis" ||
    lower === "ms932" ||
    lower === "windows-31j"
  ) {
    return "shift-jis";
  }
  if (lower === "euc-jp" || lower === "euc_jp" || lower === "x-euc-jp") return "euc-jp";
  if (lower === "iso-2022-jp") return "iso-2022-jp";
  return lower;
}

function detectHtmlCharset(bytes: Uint8Array, contentType: string): string {
  const ctMatch = /charset\s*=\s*([^\s;]+)/i.exec(contentType);
  if (ctMatch) return normalizeCharsetLabel(ctMatch[1]);

  const headAscii = new TextDecoder("ascii", { fatal: false }).decode(bytes.subarray(0, 8192));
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

function getSetCookieHeaders(headers: Headers): string[] {
  const extended = headers as Headers & { getSetCookie?: () => string[] };
  if (typeof extended.getSetCookie === "function") {
    return extended.getSetCookie();
  }
  const single = headers.get("set-cookie");
  return single ? [single] : [];
}

function storeCookiesForHost(jar: Map<string, Map<string, string>>, host: string, headers: Headers): void {
  const setCookies = getSetCookieHeaders(headers);
  if (setCookies.length === 0) return;
  const hostKey = host.toLowerCase();
  if (!jar.has(hostKey)) jar.set(hostKey, new Map());
  const hostMap = jar.get(hostKey)!;
  for (const rawCookie of setCookies) {
    const pair = rawCookie.split(";")[0]?.trim() || "";
    const eqIdx = pair.indexOf("=");
    if (eqIdx <= 0) continue;
    const name = pair.slice(0, eqIdx).trim();
    const val = pair.slice(eqIdx + 1).trim();
    if (name) hostMap.set(name, val);
  }
}

function buildCookieHeaderForHost(jar: Map<string, Map<string, string>>, host: string): string {
  const hostMap = jar.get(host.toLowerCase());
  if (!hostMap || hostMap.size === 0) return "";
  return [...hostMap.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

function createStageSignal(deadlineMs: number, stageMaxMs: number): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const remaining = Math.max(250, deadlineMs - Date.now());
  const budget = Math.min(remaining, stageMaxMs);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), budget);
  return {
    signal: controller.signal,
    cleanup: () => clearTimeout(timer),
  };
}

async function fetchWithSsrfGuard(
  initialUrl: URL,
  deadlineMs: number,
  acceptHeader = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  stageMaxMs = HTML_TIMEOUT_MS
): Promise<{ resp: Response; finalUrl: string } | { errorCode: string; message: string }> {
  let current = initialUrl;
  const cookieJar = new Map<string, Map<string, string>>();
  const baseHeaders: Record<string, string> = {
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Accept": acceptHeader,
    "Accept-Language": "ja,zh-TW;q=0.9,en;q=0.8",
  };

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (!["http:", "https:"].includes(current.protocol) || isBlockedHostname(current.hostname)) {
      return { errorCode: "blocked_url", message: "不允許存取此網址" };
    }
    const headers: Record<string, string> = { ...baseHeaders };
    const cookieHeader = buildCookieHeaderForHost(cookieJar, current.hostname);
    if (cookieHeader) headers.Cookie = cookieHeader;

    const stageLimit = hop < MAX_REDIRECTS ? REDIRECT_TIMEOUT_MS : stageMaxMs;
    const { signal, cleanup } = createStageSignal(deadlineMs, Math.min(stageMaxMs, stageLimit));
    try {
      const resp = await fetch(current.toString(), { signal, redirect: "manual", headers });
      if (resp.status >= 300 && resp.status < 400) {
        storeCookiesForHost(cookieJar, current.hostname, resp.headers);
        const loc = resp.headers.get("location");
        await resp.body?.cancel().catch(() => {});
        if (!loc) {
          return { errorCode: "network_error", message: "重導向網址異常" };
        }
        try {
          current = new URL(loc, current);
        } catch {
          return { errorCode: "invalid_url", message: "重導向網址格式不正確" };
        }
        continue;
      }
      return { resp, finalUrl: resp.url || current.toString() };
    } catch (err) {
      const isAbort = err instanceof Error && err.name === "AbortError";
      return {
        errorCode: isAbort ? "timeout" : "network_error",
        message: isAbort ? "讀取網頁逾時" : "無法連線到該網站",
      };
    } finally {
      cleanup();
    }
  }
  return { errorCode: "network_error", message: "網站重導向次數過多" };
}

function extractShopifyProductPath(pathname: string): string {
  const match =
    /^(?:\/[a-z]{2}(?:-[a-z]{2})?)?(?:\/collections\/[^/?#]+)?(\/products\/[^/?#]+)/i.exec(pathname);
  if (!match) return "";
  return match[1].replace(/\.(js|json)$/i, "");
}

function detectShopifyFromHeaders(headers: Headers): boolean {
  if (headers.get("x-shopid") || headers.get("x-shopify-stage")) return true;
  if (/shopify/i.test(headers.get("powered-by") ?? "")) return true;
  if (/cdn\.shopify\.com/i.test(headers.get("link") ?? "")) return true;
  return false;
}

function detectShopifyCurrencyFromHtml(rawHtml: string, cleanHtml: string): string {
  const jsMatch = /Shopify\.currency\s*=\s*\{[^}]*"active"\s*:\s*"([A-Z]{3})"/i.exec(rawHtml);
  if (jsMatch) return jsMatch[1].toUpperCase();
  const metaCurrency = extractMetaContent(cleanHtml, [
    "product:price:currency",
    "og:price:currency",
    "priceCurrency",
  ]).toUpperCase();
  return metaCurrency;
}

async function tryFetchShopifyMeta(
  finalUrl: string,
  deadlineMs: number,
  knownCurrency: string,
  isJapanese: boolean
): Promise<{ title?: string; imageUrl?: string; priceJpy?: number | null }> {
  try {
    const u = new URL(finalUrl);
    const productPath = extractShopifyProductPath(u.pathname);
    if (!productPath) return {};
    const jsUrl = new URL(`${productPath}.js`, u.origin);
    const fetched = await fetchWithSsrfGuard(
      jsUrl,
      deadlineMs,
      "application/json,*/*;q=0.8",
      SHOPIFY_TIMEOUT_MS
    );
    if ("errorCode" in fetched) return {};
    if (!fetched.resp.ok) {
      await fetched.resp.body?.cancel().catch(() => {});
      return {};
    }
    const ct = fetched.resp.headers.get("content-type") ?? "";
    if (!ct.includes("json") && !ct.includes("javascript")) {
      await fetched.resp.body?.cancel().catch(() => {});
      return {};
    }
    const data = (await fetched.resp.json()) as Record<string, unknown>;
    const title = typeof data.title === "string" ? data.title.trim() : "";

    const dataCurrency = String(data.currency ?? knownCurrency ?? "").toUpperCase().trim();
    const allowJpyPrice =
      dataCurrency === "JPY" || (!dataCurrency && isJapanese);

    const requestedVariantId = u.searchParams.get("variant")?.trim() || "";
    const variants = Array.isArray(data.variants)
      ? (data.variants as Record<string, unknown>[])
      : [];
    const chosenVariant = requestedVariantId
      ? variants.find((v) => String(v?.id ?? "") === requestedVariantId) || null
      : null;

    let imageUrl = "";
    if (chosenVariant) {
      if (typeof chosenVariant.featured_image === "string") {
        imageUrl = resolveAbsoluteUrl(chosenVariant.featured_image, finalUrl);
      } else if (chosenVariant.featured_image && typeof chosenVariant.featured_image === "object") {
        const fi = chosenVariant.featured_image as Record<string, unknown>;
        if (typeof fi.src === "string") imageUrl = resolveAbsoluteUrl(fi.src, finalUrl);
      }
    }
    if (!imageUrl) {
      if (typeof data.featured_image === "string") {
        imageUrl = resolveAbsoluteUrl(data.featured_image, finalUrl);
      } else if (Array.isArray(data.images) && typeof data.images[0] === "string") {
        imageUrl = resolveAbsoluteUrl(data.images[0], finalUrl);
      }
    }

    let priceJpy: number | null = null;
    if (allowJpyPrice) {
      const rawPrice =
        chosenVariant && typeof chosenVariant.price === "number" && chosenVariant.price > 0
          ? chosenVariant.price
          : typeof data.price === "number" && data.price > 0
          ? data.price
          : null;
      if (rawPrice !== null) {
        priceJpy = Math.round(rawPrice / 100);
      }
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
    return jsonResponse({ ok: false, error_code: "method_not_allowed", message: "Method not allowed" }, 405);
  }

  // Require an authenticated Supabase session to prevent anonymous abuse.
  const authHeader = req.headers.get("Authorization") ?? "";
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  if (!authHeader || !supabaseUrl || !supabaseAnonKey) {
    return jsonResponse({ ok: false, error_code: "unauthorized", message: "Unauthorized" }, 401);
  }

  const isAuthenticated = await verifySupabaseUser(supabaseUrl, supabaseAnonKey, authHeader);
  if (!isAuthenticated) {
    return jsonResponse({ ok: false, error_code: "unauthorized", message: "Unauthorized" }, 401);
  }

  let targetUrl = "";
  try {
    const payload = await req.json();
    targetUrl = String(payload?.url ?? "").trim();
  } catch {
    return jsonResponse({ ok: false, error_code: "invalid_json", message: "Invalid JSON body" }, 400);
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(targetUrl);
  } catch {
    return jsonResponse({
      ok: false,
      error_code: "invalid_url",
      message: "網址格式不正確",
      title: "",
      image_url: "",
      price_jpy: null,
      site_name: "",
    });
  }

  if (!["http:", "https:"].includes(parsedUrl.protocol) || isBlockedHostname(parsedUrl.hostname)) {
    return jsonResponse({
      ok: false,
      error_code: "blocked_url",
      message: "不允許存取此網址",
      title: "",
      image_url: "",
      price_jpy: null,
      site_name: "",
    });
  }

  const deadlineMs = Date.now() + TOTAL_TIMEOUT_MS;

  try {
    const fetched = await fetchWithSsrfGuard(parsedUrl, deadlineMs);
    if ("errorCode" in fetched) {
      return jsonResponse({
        ok: false,
        error_code: fetched.errorCode,
        message: fetched.message,
        title: "",
        image_url: "",
        price_jpy: null,
        site_name: parsedUrl.hostname,
      });
    }
    const { resp, finalUrl } = fetched;
    const isShopifyHeader = detectShopifyFromHeaders(resp.headers);

    if (!resp.ok) {
      const status = resp.status;
      await resp.body?.cancel().catch(() => {});
      // If a Shopify product page blocked HTML (e.g. 403/503), still try its .js metadata endpoint.
      if (isShopifyHeader && extractShopifyProductPath(new URL(finalUrl).pathname)) {
        const shopify = await tryFetchShopifyMeta(
          finalUrl,
          deadlineMs,
          "",
          isLikelyJapanesePage("", finalUrl)
        );
        if (shopify.title || shopify.imageUrl || shopify.priceJpy !== null) {
          const img = shopify.imageUrl || "";
          return jsonResponse({
            ok: true,
            title: (shopify.title || "").slice(0, 140),
            image_url: img,
            image_insecure: img.startsWith("http://"),
            price_jpy: shopify.priceJpy ?? null,
            site_name: new URL(finalUrl).hostname.replace(/^www\./, ""),
            resolved_url: finalUrl,
          });
        }
      }
      const message =
        status === 404
          ? "找不到該商品頁面（HTTP 404）"
          : status === 403 || status === 429 || status === 503
          ? `該網站阻擋自動讀取（HTTP ${status}），建議改用貼圖或手動填寫`
          : `網站回應異常（HTTP ${status}）`;
      return jsonResponse({
        ok: false,
        error_code: "http_error",
        http_status: status,
        message,
        title: "",
        image_url: "",
        price_jpy: null,
        site_name: new URL(finalUrl).hostname.replace(/^www\./, ""),
        resolved_url: finalUrl,
      });
    }

    const contentType = resp.headers.get("content-type") ?? "";
    if (!contentType.includes("text/html") && !contentType.includes("application/xhtml")) {
      await resp.body?.cancel().catch(() => {});
      return jsonResponse({
        ok: false,
        error_code: "non_html",
        message: "此網址不是一般網頁，無法自動讀取商品資訊",
        title: "",
        image_url: "",
        price_jpy: null,
        site_name: new URL(finalUrl).hostname.replace(/^www\./, ""),
        resolved_url: finalUrl,
      });
    }

    const rawBytes = await readBytesWithLimit(resp, MAX_HTML_BYTES);
    const rawHtml = decodeHtmlBytes(rawBytes, contentType);
    const cleanHtml = stripNonVisibleHtmlForMeta(rawHtml);
    const isJapanese = isLikelyJapanesePage(rawHtml, finalUrl, cleanHtml);

    const siteName =
      extractMetaContent(cleanHtml, ["og:site_name"]) ||
      new URL(finalUrl).hostname.replace(/^www\./, "");
    const ld = extractFromJsonLd(rawHtml, isJapanese);

    let title =
      extractMetaContent(cleanHtml, ["og:title", "twitter:title"]) ||
      ld.title ||
      extractTitleTag(cleanHtml);
    const rawImg =
      extractMetaContent(cleanHtml, [
        "og:image:secure_url",
        "og:image",
        "og:image:url",
        "twitter:image",
        "twitter:image:src",
      ]) ||
      ld.image ||
      extractLinkHref(cleanHtml, "image_src");
    let imageUrl = resolveAbsoluteUrl(rawImg, finalUrl);
    let priceJpy = ld.priceJpy ?? extractJpyPriceFromMeta(cleanHtml, isJapanese);

    if (!title || !imageUrl || priceJpy === null) {
      const nextData = extractFromNextData(rawHtml, isJapanese);
      if (!title && nextData.title) title = nextData.title;
      if (!imageUrl && nextData.image) imageUrl = resolveAbsoluteUrl(nextData.image, finalUrl);
      if (priceJpy === null && nextData.priceJpy !== null) priceJpy = nextData.priceJpy;
    }

    const looksLikeShopify = isShopifyHeader || /cdn\.shopify\.com|Shopify\.shop/i.test(rawHtml);
    if (looksLikeShopify && extractShopifyProductPath(new URL(finalUrl).pathname)) {
      const hasVariantParam = new URL(finalUrl).searchParams.has("variant");
      if (hasVariantParam || !title || !imageUrl || priceJpy === null) {
        const shopifyCurrency = detectShopifyCurrencyFromHtml(rawHtml, cleanHtml);
        const shopify = await tryFetchShopifyMeta(finalUrl, deadlineMs, shopifyCurrency, isJapanese);
        if (!title && shopify.title) title = shopify.title;
        if ((hasVariantParam && shopify.imageUrl) || (!imageUrl && shopify.imageUrl)) {
          imageUrl = shopify.imageUrl;
        }
        if (
          (hasVariantParam && typeof shopify.priceJpy === "number" && shopify.priceJpy > 0) ||
          (priceJpy === null && shopify.priceJpy !== undefined && shopify.priceJpy !== null)
        ) {
          priceJpy = shopify.priceJpy;
        }
      }
    }

    title = cleanSiteSuffixFromTitle(title, siteName).slice(0, 140);
    const hasMeta = Boolean(title || imageUrl || priceJpy !== null);

    return jsonResponse({
      ok: hasMeta,
      error_code: hasMeta ? undefined : "no_metadata",
      message: hasMeta ? undefined : "已讀取網頁，但未偵測到可自動帶入的商品資訊",
      title,
      image_url: imageUrl,
      image_insecure: imageUrl.startsWith("http://"),
      price_jpy: priceJpy,
      site_name: siteName,
      resolved_url: finalUrl,
    });
  } catch (err) {
    const isAbort = err instanceof Error && err.name === "AbortError";
    return jsonResponse({
      ok: false,
      error_code: isAbort ? "timeout" : "network_error",
      message: isAbort ? "讀取網頁逾時" : "讀取網頁時發生錯誤",
      title: "",
      image_url: "",
      price_jpy: null,
      site_name: parsedUrl.hostname,
    });
  }
});
