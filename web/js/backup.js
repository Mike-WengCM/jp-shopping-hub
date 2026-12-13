import JSZip from "https://esm.sh/jszip@3.10.1";
import { STORAGE_BUCKET } from "./supabaseClient.js";

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function todayStamp() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export async function exportBackupZip(supabase, items, settings) {
  const zip = new JSZip();
  const imagesFolder = zip.folder("images");
  const exportedItems = [];

  for (const item of items) {
    let zipImageName = "";
    if (item.image_path) {
      const { data, error } = await supabase.storage
        .from(STORAGE_BUCKET)
        .download(item.image_path);
      if (!error && data) {
        const safeName = item.image_path.replaceAll("/", "_");
        imagesFolder.file(safeName, data);
        zipImageName = `images/${safeName}`;
      }
    }
    exportedItems.push({
      trip_name: item.trip_name,
      title: item.title,
      image_zip_file: zipImageName,
      image_url: item.image_url || "",
      product_url: item.product_url || "",
      category: item.category || "其他",
      price_jpy: item.price_jpy ?? null,
      quantity: item.quantity || 1,
      owner_name: item.owner_name || "",
      note: item.note || "",
      is_bought: Boolean(item.is_bought),
      bought_at: item.bought_at || null,
      created_at: item.created_at || null,
    });
  }

  zip.file(
    "shopping_items.json",
    JSON.stringify({ version: 1, exported_at: new Date().toISOString(), items: exportedItems }, null, 2)
  );
  zip.file("settings.json", JSON.stringify(settings || {}, null, 2));

  const blob = await zip.generateAsync({ type: "blob" });
  triggerDownload(blob, `jp-shopping-backup-${todayStamp()}.zip`);
  return exportedItems.length;
}

export async function importBackupZip(supabase, file, userId, overrideTripName = "") {
  const zip = await JSZip.loadAsync(file);
  const itemsEntry = zip.file("shopping_items.json");
  if (!itemsEntry) {
    throw new Error("備份檔內找不到 shopping_items.json");
  }

  const parsed = JSON.parse(await itemsEntry.async("text"));
  const rawItems = Array.isArray(parsed) ? parsed : parsed.items;
  if (!Array.isArray(rawItems)) {
    throw new Error("shopping_items.json 格式不正確");
  }

  let restoredCount = 0;
  for (const row of rawItems) {
    let uploadedPath = "";
    if (row.image_zip_file) {
      const imgFile = zip.file(row.image_zip_file);
      if (imgFile) {
        const blob = await imgFile.async("blob");
        const ext = row.image_zip_file.split(".").pop()?.toLowerCase() || "webp";
        const contentType = ext === "png" ? "image/png" : ext === "jpg" || ext === "jpeg" ? "image/jpeg" : "image/webp";
        const newPath = `${userId}/${crypto.randomUUID()}.${ext}`;
        const { error: upErr } = await supabase.storage
          .from(STORAGE_BUCKET)
          .upload(newPath, blob, { contentType, upsert: false });
        if (!upErr) {
          uploadedPath = newPath;
        }
      }
    }

    const insertPayload = {
      trip_name: overrideTripName.trim() || row.trip_name || "2026 日本行",
      title: row.title || "未命名商品",
      image_path: uploadedPath,
      image_url: row.image_url || "",
      product_url: row.product_url || "",
      category: row.category || "其他",
      price_jpy: typeof row.price_jpy === "number" ? row.price_jpy : null,
      quantity: Math.max(1, Number(row.quantity) || 1),
      owner_name: row.owner_name || "",
      note: row.note || "",
      is_bought: Boolean(row.is_bought),
      bought_at: row.is_bought ? (row.bought_at || new Date().toISOString()) : null,
      created_by: userId,
    };

    const { error: insErr } = await supabase.from("jp_shopping_items").insert(insertPayload);
    if (insErr) throw insErr;
    restoredCount += 1;
  }

  const settingsEntry = zip.file("settings.json");
  if (settingsEntry) {
    try {
      const settingsVal = JSON.parse(await settingsEntry.async("text"));
      if (settingsVal && typeof settingsVal === "object") {
        await supabase.from("jp_app_settings").upsert({
          key: "app_config",
          value: settingsVal,
        });
      }
    } catch {
      // Non-fatal if settings.json is skipped
    }
  }

  return restoredCount;
}

function csvCell(value) {
  const str = String(value ?? "");
  return `"${str.replaceAll('"', '""')}"`;
}

export function exportShoppingCsv(items, jpyRate) {
  const headers = [
    "旅程",
    "商品名稱",
    "分類",
    "誰要買",
    "數量",
    "日幣單價",
    "日幣小計",
    "約略台幣",
    "購買狀態",
    "備註",
    "商品網址",
    "圖片網址",
    "建立時間",
  ];
  const lines = [headers.map(csvCell).join(",")];
  for (const item of items) {
    const qty = Math.max(1, Number(item.quantity) || 1);
    const unit = typeof item.price_jpy === "number" ? item.price_jpy : "";
    const subJpy = typeof item.price_jpy === "number" ? item.price_jpy * qty : "";
    const twd = typeof subJpy === "number" ? Math.round(subJpy * jpyRate) : "";
    lines.push(
      [
        item.trip_name,
        item.title,
        item.category,
        item.owner_name,
        qty,
        unit,
        subJpy,
        twd,
        item.is_bought ? "已購買" : "待購買",
        item.note,
        item.product_url,
        item.image_url,
        item.created_at,
      ]
        .map(csvCell)
        .join(",")
    );
  }
  const csvContent = "\uFEFF" + lines.join("\r\n");
  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  triggerDownload(blob, `jp-shopping-list-${todayStamp()}.csv`);
}
