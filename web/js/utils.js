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

export function extractShareTextAndUrl(raw) {
  const text = String(raw || "").trim();
  if (!text) return { url: "", titleHint: "" };
  const match = /https?:\/\/[^\s<>"'`]+/i.exec(text);
  if (!match) return { url: "", titleHint: "" };
  const cleanedUrl = match[0].replace(/[),.;!?\]}>」』】）。，、]+$/g, "");
  const safeUrl = safeExternalUrl(cleanedUrl);
  if (!safeUrl) return { url: "", titleHint: "" };

  const before = text.slice(0, match.index).replace(/[\s\-–—:|｜/]+$/g, "").trim();
  const after = text.slice(match.index + match[0].length).replace(/^[\s\-–—:|｜/]+/g, "").trim();
  const titleHint = (before || after).replace(/\s+/g, " ").slice(0, 120);
  return { url: safeUrl, titleHint };
}

export function canonicalizeProductUrl(raw) {
  const clean = safeExternalUrl(raw);
  if (!clean) return "";
  try {
    const u = new URL(clean);
    const path = u.pathname.replace(/\/+$/, "") || "/";
    return `${u.protocol}//${u.hostname.toLowerCase()}${path}`;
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
