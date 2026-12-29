export function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function safeExternalUrl(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  try {
    const u = new URL(s);
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : "";
  } catch {
    return "";
  }
}

const BASIC_HTML_ENTITIES = {
  amp: "&",
  quot: '"',
  apos: "'",
  lt: "<",
  gt: ">",
  nbsp: " ",
};

export function decodeBasicHtmlEntities(raw) {
  return String(raw ?? "").replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity) => {
    const lower = entity.toLowerCase();
    if (lower.startsWith("#x")) {
      const cp = parseInt(lower.slice(2), 16);
      return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : match;
    }
    if (lower.startsWith("#")) {
      const cp = Number(lower.slice(1));
      return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : match;
    }
    return Object.prototype.hasOwnProperty.call(BASIC_HTML_ENTITIES, lower)
      ? BASIC_HTML_ENTITIES[lower]
      : match;
  });
}

export function extractShareTextAndUrl(raw) {
  const text = String(raw || "").trim();
  if (!text) return { url: "", titleHint: "" };
  const urlRegex = /https?:\/\/[^\s<>"'`]+/gi;
  let match;
  while ((match = urlRegex.exec(text)) !== null) {
    const cleanedUrl = match[0].replace(/[),.;!?\]}>」』】）。，、]+$/g, "");
    const safeUrl = safeExternalUrl(cleanedUrl);
    if (!safeUrl) continue;
    const before = text.slice(0, match.index).replace(/[\s\-–—:|｜/]+$/g, "").trim();
    const after = text.slice(match.index + match[0].length).replace(/^[\s\-–—:|｜/]+/g, "").trim();
    const titleHint = (before || after).replace(/\s+/g, " ").slice(0, 120);
    return { url: safeUrl, titleHint };
  }
  return { url: "", titleHint: "" };
}

// Strip tracking/session params and Outlet color/variant params (variant/frp) while keeping
// unknown store product-identifier params (e.g. saleid, colorid, hinban, jancode, id, sku).
const STRIP_QUERY_PARAM_PREFIXES = ["utm_", "pf_rd_", "pd_rd_", "hsa_", "pk_", "mtm_", "vero_", "oly_"];
const STRIP_QUERY_PARAMS = new Set([
  "variant",
  "frp",
  "fbclid",
  "gclid",
  "gclsrc",
  "dclid",
  "msclkid",
  "yclid",
  "wbraid",
  "gbraid",
  "twclid",
  "ttclid",
  "li_fat_id",
  "fb_action_ids",
  "fb_action_types",
  "fb_source",
  "fb_ref",
  "mc_cid",
  "mc_eid",
  "igshid",
  "igsh",
  "srsltid",
  "rb_clickid",
  "gad_source",
  "gad_campaignid",
  "s_kwcid",
  "_ga",
  "_gl",
  "_hsenc",
  "_hsmi",
  "mkt_tok",
  "ref",
  "ref_",
  "referrer",
  "openexternalbrowser",
  "share_id",
  "shareid",
  "spm",
  "scm",
  "aff",
  "affiliate",
  "tag",
  "linkcode",
  "camp",
  "creative",
  "creativeasin",
  "psc",
  "th",
  "smid",
  "dib",
  "dib_tag",
  "qid",
  "sr",
  "keywords",
  "crid",
  "sprefix",
  "trk",
  "tracking_id",
  "timestamp",
  "ts",
  "nonce",
  "ncid",
  "scid",
]);

function shouldStripQueryParam(lowerKey) {
  return (
    STRIP_QUERY_PARAMS.has(lowerKey) ||
    STRIP_QUERY_PARAM_PREFIXES.some((prefix) => lowerKey.startsWith(prefix))
  );
}

export function canonicalizeProductUrl(raw) {
  const clean = safeExternalUrl(raw);
  if (!clean) return "";
  try {
    const u = new URL(clean);
    const scheme = u.protocol === "http:" ? "https:" : u.protocol;
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    const path = u.pathname.replace(/\/+$/, "") || "/";
    const kept = [];
    for (const [k, v] of u.searchParams.entries()) {
      const lowerKey = k.toLowerCase();
      if (!shouldStripQueryParam(lowerKey) && v.trim()) {
        kept.push([lowerKey, v.trim()]);
      }
    }
    kept.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
    const query = kept.length ? `?${new URLSearchParams(kept).toString()}` : "";
    return `${scheme}//${host}${path}${query}`;
  } catch {
    return clean;
  }
}

export function formatJpy(amount) {
  if (typeof amount !== "number" || Number.isNaN(amount)) return "";
  return `¥${Math.round(amount).toLocaleString("en-US")}`;
}

export function formatTwd(jpyAmount, jpyRate = 0.215) {
  if (typeof jpyAmount !== "number" || Number.isNaN(jpyAmount)) return "";
  const rate = Number(jpyRate) || 0.215;
  return `NT$${Math.round(jpyAmount * rate).toLocaleString("en-US")}`;
}

function getTaipeiDateParts(rawTs) {
  const s = String(rawTs || "").trim();
  if (!s) return null;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const map = {};
  for (const p of parts) {
    if (p.type !== "literal") map[p.type] = p.value;
  }
  if (!map.year || !map.month || !map.day || !map.hour || !map.minute) return null;
  if (map.hour === "24") map.hour = "00";
  return map;
}

export function formatTaipeiDateTime(rawTs) {
  const p = getTaipeiDateParts(rawTs);
  if (!p) return String(rawTs || "").slice(0, 16).replace("T", " ");
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

export function formatTaipeiShortDateTime(rawTs) {
  const p = getTaipeiDateParts(rawTs);
  if (!p) return String(rawTs || "").slice(5, 16).replace("T", " ").replace("-", "/");
  return `${p.month}/${p.day} ${p.hour}:${p.minute}`;
}

export function formatTaipeiShortDate(rawTs) {
  const p = getTaipeiDateParts(rawTs);
  if (!p) return "";
  return `${Number(p.month)}/${Number(p.day)}`;
}

export function optimizeOutletImageUrl(rawUrl, { width = 480 } = {}) {
  const clean = safeExternalUrl(rawUrl);
  if (!clean) return "";
  try {
    const u = new URL(clean);
    const isShopifyCdn =
      u.hostname.toLowerCase() === "cdn.shopify.com" ||
      u.pathname.includes("/cdn/shop/");
    if (isShopifyCdn && width > 0 && !u.searchParams.has("width")) {
      u.searchParams.set("width", String(Math.round(width)));
      return u.toString();
    }
    return clean;
  } catch {
    return clean;
  }
}

export function showToast(message, isError = false) {
  const container = document.getElementById("toast-container");
  if (!container) return;
  const el = document.createElement("div");
  el.className = isError ? "toast toast-error" : "toast";
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => el.remove(), 3400);
}

export async function runWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let nextIdx = 0;
  const count = Math.max(1, Math.min(limit, items.length || 1));

  async function runWorker() {
    while (nextIdx < items.length) {
      const idx = nextIdx;
      nextIdx += 1;
      results[idx] = await worker(items[idx], idx);
    }
  }

  await Promise.all(Array.from({ length: count }, () => runWorker()));
  return results;
}
