import { decodeBasicHtmlEntities, safeExternalUrl } from "./utils.js";

const IMAGE_EXT_MAP = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/heic": "heic",
  "image/heif": "heif",
};

async function loadImageSource(file) {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file);
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        cleanup: () => bitmap.close(),
      };
    } catch {
      // Fallback to HTMLImageElement for formats/blobs unsupported by createImageBitmap.
    }
  }

  const objUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("圖片無法讀取"));
      el.src = objUrl;
    });
    return {
      source: img,
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      cleanup: () => URL.revokeObjectURL(objUrl),
    };
  } catch (err) {
    URL.revokeObjectURL(objUrl);
    throw err;
  }
}

function drawResizedCanvas(source, targetW, targetH, fillBg = "") {
  const canvas = document.createElement("canvas");
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("瀏覽器不支援圖片壓縮");
  if (fillBg) {
    ctx.fillStyle = fillBg;
    ctx.fillRect(0, 0, targetW, targetH);
  }
  ctx.drawImage(source, 0, 0, targetW, targetH);
  return canvas;
}

/**
 * Compress an image File/Blob in the browser to WebP (fallback JPEG) under maxEdge px.
 */
export async function compressImageFile(file, maxEdge = 1000, quality = 0.82) {
  const loaded = await loadImageSource(file);
  try {
    const { source, width, height } = loaded;
    const scale = Math.min(1, maxEdge / Math.max(width, height));
    const targetW = Math.max(1, Math.round(width * scale));
    const targetH = Math.max(1, Math.round(height * scale));

    const webpCanvas = drawResizedCanvas(source, targetW, targetH);
    const webpBlob = await new Promise((resolve) =>
      webpCanvas.toBlob((blob) => resolve(blob), "image/webp", quality)
    );
    if (webpBlob && webpBlob.type === "image/webp") {
      return { blob: webpBlob, ext: "webp", contentType: "image/webp" };
    }

    // JPEG does not support alpha transparency; paint white background first.
    const jpegCanvas = drawResizedCanvas(source, targetW, targetH, "#ffffff");
    const jpegBlob = await new Promise((resolve) =>
      jpegCanvas.toBlob((blob) => resolve(blob), "image/jpeg", quality)
    );
    if (!jpegBlob) throw new Error("圖片轉換失敗");
    return { blob: jpegBlob, ext: "jpg", contentType: "image/jpeg" };
  } finally {
    loaded.cleanup();
  }
}

/**
 * Compress an image File/Blob for Vision AI analysis, keeping tall phone screenshots legible.
 */
export async function compressImageForAnalysis(file, quality = 0.84) {
  const loaded = await loadImageSource(file);
  try {
    const { source, width, height } = loaded;
    const longEdge = Math.max(width, height);
    const shortEdge = Math.min(width, height);
    const aspect = shortEdge > 0 ? longEdge / shortEdge : 1;
    // Tall screenshots (e.g. 1290x2796) become blurry if clamped to 1000px long edge.
    const maxLong = aspect >= 1.6 ? 2048 : 1280;
    const maxShort = 1280;
    const scale = Math.min(1, maxLong / Math.max(1, longEdge), maxShort / Math.max(1, shortEdge));
    const targetW = Math.max(1, Math.round(width * scale));
    const targetH = Math.max(1, Math.round(height * scale));

    const webpCanvas = drawResizedCanvas(source, targetW, targetH);
    const webpBlob = await new Promise((resolve) =>
      webpCanvas.toBlob((blob) => resolve(blob), "image/webp", quality)
    );
    if (webpBlob && webpBlob.type === "image/webp") {
      return { blob: webpBlob, ext: "webp", contentType: "image/webp" };
    }

    const jpegCanvas = drawResizedCanvas(source, targetW, targetH, "#ffffff");
    const jpegBlob = await new Promise((resolve) =>
      jpegCanvas.toBlob((blob) => resolve(blob), "image/jpeg", quality)
    );
    if (!jpegBlob) throw new Error("圖片轉換失敗");
    return { blob: jpegBlob, ext: "jpg", contentType: "image/jpeg" };
  } finally {
    loaded.cleanup();
  }
}

/**
 * Convert a Blob/File to raw base64 string (without data URL prefix).
 */
export function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || "");
      const idx = result.indexOf(",");
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.onerror = () => reject(new Error("圖片編碼失敗"));
    reader.readAsDataURL(blob);
  });
}

export function extractClipboardImage(event) {
  const items = event.clipboardData?.items;
  if (!items) return null;
  for (const item of items) {
    if (item.type.startsWith("image/")) {
      return item.getAsFile();
    }
  }
  return null;
}

export function extractDroppedImage(event) {
  const files = event.dataTransfer?.files;
  if (!files || !files.length) return null;
  for (const file of files) {
    if (file.type.startsWith("image/")) {
      return file;
    }
  }
  return null;
}

export function isClipboardReadSupported() {
  return (
    typeof navigator !== "undefined" &&
    Boolean(navigator.clipboard) &&
    typeof navigator.clipboard.read === "function"
  );
}

const KNOWN_IMAGE_CDN_HOSTS = [
  "pbs.twimg.com",
  "cdninstagram.com",
  "fbcdn.net",
  "googleusercontent.com",
  "im.uniqlo.com",
  "image.uniqlo.com",
  "tshop.r10s.jp",
  "item-shopping.c.yimg.jp",
  "m.media-amazon.com",
  "images-fe.ssl-images-amazon.com",
];

function isLikelyImageUrl(rawUrl) {
  const safe = safeExternalUrl(rawUrl);
  if (!safe) return "";
  try {
    const u = new URL(safe);
    if (/\.(png|jpe?g|webp|gif|avif|bmp)$/i.test(u.pathname)) {
      return safe;
    }
    const fmt = (u.searchParams.get("format") || u.searchParams.get("fm") || "").toLowerCase();
    if (/^(png|jpe?g|webp|gif|avif|bmp)$/.test(fmt)) {
      return safe;
    }
    const host = u.hostname.toLowerCase();
    if (KNOWN_IMAGE_CDN_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) {
      return safe;
    }
  } catch {
    return "";
  }
  return "";
}

function extractImgSrcFromHtml(html) {
  const m = /<img[^>]+src=["']([^"']+)["']/i.exec(String(html || ""));
  if (!m) return "";
  return safeExternalUrl(decodeBasicHtmlEntities(m[1]));
}

/**
 * Must be invoked directly from a user click gesture so iOS Safari preserves activation.
 */
export async function readImageFromClipboard() {
  if (!isClipboardReadSupported()) {
    return { status: "unsupported", file: null, imageUrl: "" };
  }

  let readPromise;
  try {
    // Call synchronously before awaiting anything to preserve iOS transient user activation.
    readPromise = navigator.clipboard.read();
  } catch (err) {
    const denied = err?.name === "NotAllowedError" || err?.name === "SecurityError";
    return { status: denied ? "denied" : "error", file: null, imageUrl: "" };
  }

  let items;
  try {
    items = await readPromise;
  } catch (err) {
    const denied = err?.name === "NotAllowedError" || err?.name === "SecurityError";
    return { status: denied ? "denied" : "error", file: null, imageUrl: "" };
  }

  if (!Array.isArray(items) || items.length === 0) {
    return { status: "empty", file: null, imageUrl: "" };
  }

  for (const item of items) {
    const imageType = (item.types || []).find((t) => t.startsWith("image/"));
    if (imageType) {
      try {
        const blob = await item.getType(imageType);
        if (blob && blob.size > 0) {
          const ext = IMAGE_EXT_MAP[imageType] || "png";
          const file = new File([blob], `clipboard-${Date.now()}.${ext}`, {
            type: blob.type || imageType,
          });
          return { status: "ok", file, imageUrl: "" };
        }
      } catch {
        return { status: "error", file: null, imageUrl: "" };
      }
    }
  }

  for (const item of items) {
    if ((item.types || []).includes("text/html")) {
      try {
        const htmlBlob = await item.getType("text/html");
        const html = await htmlBlob.text();
        const imgUrl = extractImgSrcFromHtml(html);
        if (imgUrl) {
          return { status: "url", file: null, imageUrl: imgUrl };
        }
      } catch {
        // Ignore and try text/plain.
      }
    }
    if ((item.types || []).includes("text/plain")) {
      try {
        const txtBlob = await item.getType("text/plain");
        const txt = (await txtBlob.text()).trim();
        const imgUrl = isLikelyImageUrl(txt);
        if (imgUrl) {
          return { status: "url", file: null, imageUrl: imgUrl };
        }
      } catch {
        // Ignore.
      }
    }
  }

  return { status: "empty", file: null, imageUrl: "" };
}
