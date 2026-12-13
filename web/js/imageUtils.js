/**
 * Compress an image File/Blob in the browser to WebP (fallback JPEG) under maxEdge px.
 */
export async function compressImageFile(file, maxEdge = 1000, quality = 0.82) {
  const bitmap = await createImageBitmap(file);
  try {
    const { width, height } = bitmap;
    const scale = Math.min(1, maxEdge / Math.max(width, height));
    const targetW = Math.max(1, Math.round(width * scale));
    const targetH = Math.max(1, Math.round(height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("瀏覽器不支援圖片壓縮");
    ctx.drawImage(bitmap, 0, 0, targetW, targetH);

    const webpBlob = await new Promise((resolve) =>
      canvas.toBlob((blob) => resolve(blob), "image/webp", quality)
    );
    if (webpBlob && webpBlob.type === "image/webp") {
      return { blob: webpBlob, ext: "webp", contentType: "image/webp" };
    }

    const jpegBlob = await new Promise((resolve) =>
      canvas.toBlob((blob) => resolve(blob), "image/jpeg", quality)
    );
    if (!jpegBlob) throw new Error("圖片轉換失敗");
    return { blob: jpegBlob, ext: "jpg", contentType: "image/jpeg" };
  } finally {
    bitmap.close();
  }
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
