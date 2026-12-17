import JSZip from "https://esm.sh/jszip@3.10.1";
import { STORAGE_BUCKET } from "./supabaseClient.js";
import { canonicalizeProductUrl, runWithConcurrency } from "./utils.js";

const TRANSFER_CONCURRENCY = 4;
const INSERT_BATCH_SIZE = 50;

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

export async function exportBackupZip(
  supabase,
  items,
  settings,
  onProgress = null,
  { includePrivate = true } = {}
) {
  const zip = new JSZip();
  const imagesFolder = zip.folder("images");
  const targetItems = includePrivate ? items : items.filter((it) => !it.is_private);
  const total = targetItems.length;
  let done = 0;

  onProgress?.({ phase: "export", done: 0, total });

  const exportedItems = await runWithConcurrency(targetItems, TRANSFER_CONCURRENCY, async (item) => {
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
    done += 1;
    onProgress?.({ phase: "export", done, total });
    return {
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
      is_private: Boolean(item.is_private),
      bought_at: item.bought_at || null,
      created_at: item.created_at || null,
    };
  });

  zip.file(
    "shopping_items.json",
    JSON.stringify({ version: 1, exported_at: new Date().toISOString(), items: exportedItems }, null, 2)
  );
  zip.file("settings.json", JSON.stringify(settings || {}, null, 2));

  const blob = await zip.generateAsync({ type: "blob" });
  triggerDownload(blob, `jp-shopping-backup-${todayStamp()}.zip`);
  return exportedItems.length;
}

function buildItemDedupKey(tripName, title, productUrl) {
  const trip = String(tripName || "").trim().toLowerCase();
  const name = String(title || "未命名商品").trim().toLowerCase();
  const urlKey = canonicalizeProductUrl(productUrl) || "";
  return `${trip}||${name}||${urlKey}`;
}

export async function importBackupZip(
  supabase,
  file,
  userId,
  overrideTripName = "",
  onProgress = null,
  existingItems = []
) {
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

  const existingKeys = new Set(
    (existingItems || []).map((it) => buildItemDedupKey(it.trip_name, it.title, it.product_url))
  );
  const itemsToImport = [];
  let skipped = 0;

  for (const row of rawItems) {
    const tripName = overrideTripName.trim() || row.trip_name || "2026 日本行";
    const title = row.title || "未命名商品";
    const key = buildItemDedupKey(tripName, title, row.product_url);
    if (existingKeys.has(key)) {
      skipped += 1;
      continue;
    }
    existingKeys.add(key);
    itemsToImport.push({ ...row, _resolvedTrip: tripName, _resolvedTitle: title });
  }

  const total = itemsToImport.length;
  let done = 0;
  onProgress?.({ phase: "import", done: 0, total });

  const uploadedPaths = [];
  let payloads = [];
  try {
    payloads = await runWithConcurrency(itemsToImport, TRANSFER_CONCURRENCY, async (row) => {
      const isPrivate = Boolean(row.is_private);
      let uploadedPath = "";
      if (row.image_zip_file) {
        const imgFile = zip.file(row.image_zip_file);
        if (imgFile) {
          const blob = await imgFile.async("blob");
          const ext = row.image_zip_file.split(".").pop()?.toLowerCase() || "webp";
          const contentType =
            ext === "png" ? "image/png" : ext === "jpg" || ext === "jpeg" ? "image/jpeg" : "image/webp";
          const prefix = isPrivate ? `private/${userId}` : userId;
          const newPath = `${prefix}/${crypto.randomUUID()}.${ext}`;
          const { error: upErr } = await supabase.storage
            .from(STORAGE_BUCKET)
            .upload(newPath, blob, { contentType, upsert: false });
          if (!upErr) {
            uploadedPath = newPath;
            uploadedPaths.push(newPath);
          }
        }
      }

      done += 1;
      onProgress?.({ phase: "import", done, total });

      const itemPayload = {
        trip_name: row._resolvedTrip,
        title: row._resolvedTitle,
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
      if (isPrivate) itemPayload.is_private = true;
      return itemPayload;
    });

    for (let i = 0; i < payloads.length; i += INSERT_BATCH_SIZE) {
      const chunk = payloads.slice(i, i + INSERT_BATCH_SIZE);
      const { error: insErr } = await supabase.from("jp_shopping_items").insert(chunk);
      if (insErr) throw insErr;
    }
  } catch (err) {
    for (let i = 0; i < uploadedPaths.length; i += 100) {
      const chunk = uploadedPaths.slice(i, i + 100);
      await supabase.storage.from(STORAGE_BUCKET).remove(chunk).catch(() => {});
    }
    throw err;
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

  return { imported: payloads.length, skipped };
}

function csvCell(value) {
  const raw = String(value ?? "");
  const safe = typeof value !== "number" && /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replaceAll('"', '""')}"`;
}

export function exportShoppingCsv(items, jpyRate, { includePrivate = true } = {}) {
  const targetItems = includePrivate ? items : items.filter((it) => !it.is_private);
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
    "可見範圍",
    "備註",
    "商品網址",
    "圖片網址",
    "建立時間",
  ];
  const lines = [headers.map(csvCell).join(",")];
  for (const item of targetItems) {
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
        item.is_private ? "僅自己可見" : "共用",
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
