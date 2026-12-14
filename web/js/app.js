import {
  clearSignedUrlCache,
  getRuntimeConfig,
  getSignedImageUrl,
  getSupabase,
  saveLocalConfig,
  STORAGE_BUCKET,
} from "./supabaseClient.js";
import { compressImageFile, extractClipboardImage } from "./imageUtils.js";
import { exportBackupZip, exportShoppingCsv, importBackupZip } from "./backup.js";

const DEFAULT_CATEGORIES = [
  "藥妝",
  "唐吉訶德",
  "零食超商",
  "電器",
  "伴手禮",
  "Outlet/服飾",
  "其他",
];

const OUTLET_TYPES = [
  "後背包",
  "斜背包 / 胸包",
  "托特包",
  "公事包 / 電腦包",
  "旅行袋 / 行李",
  "皮夾 / 零錢包",
  "卡夾 / 鑰匙包",
  "手拿包 / 收納包",
  "其他包款",
];

const OUTLET_TYPE_ALIASES = {
  "後背包": "後背包 背包 雙肩包 backpack",
  "斜背包 / 胸包": "斜背包 側背包 肩背包 胸包 腰包 郵差包 相機包 crossbody sling shoulder",
  "托特包": "托特包 手提包 tote",
  "公事包 / 電腦包": "公事包 電腦包 商務包 筆電包 brief",
  "旅行袋 / 行李": "旅行袋 行李袋 行李箱 登機箱 波士頓包 duffle",
  "皮夾 / 零錢包": "皮夾 錢包 短夾 長夾 中夾 零錢包 wallet",
  "卡夾 / 鑰匙包": "卡夾 卡片夾 名片夾 證件套 鑰匙包 鑰匙圈 card key",
  "手拿包 / 收納包": "手拿包 收納包 化妝包 pouch clutch",
  "其他包款": "包包 手提包 其他包款 bag",
};

function classifyOutletType(prod) {
  const name = String(prod?.name || "").toLowerCase();
  const cat = String(prod?.category || "").toLowerCase();
  if (/バックパック|リュック|backpack/.test(name)) return "後背包";
  if (/クロスボディ|ショルダー|メッセンジャー|スリング|ボディバッグ|ウエスト|ベルト\s*バッグ|ヒップバッグ|フライト|カメラバッグ|リポーター|サドル|クレセント|ホーボー|パック|crossbody|sling|shoulder/.test(name)) {
    return "斜背包 / 胸包";
  }
  if (/トート|tote/.test(name)) return "托特包";
  if (/ブリーフ|ビジネス|ポートフォリオ|ラップトップ|コミューター|brief/.test(name)) return "公事包 / 電腦包";
  if (/ダッフル|ウィークエンダー|ボストン|キャリー|トラベル|duffle/.test(name)) return "旅行袋 / 行李";
  if (/ウォレット|財布|ビルフォールド|マネークリップ|コイン|wallet/.test(name)) return "皮夾 / 零錢包";
  if (/カード|パスケース|ランヤード|キーケース|キーホルダー|キーリング|名刺|card|key/.test(name)) return "卡夾 / 鑰匙包";
  if (/ポーチ|クラッチ|ドキュメント|pouch|clutch/.test(name)) return "手拿包 / 收納包";
  if (cat.includes("slg") || cat.includes("wallet")) return "皮夾 / 零錢包";
  return "其他包款";
}

const DEFAULT_SETTINGS = {
  jpy_rate: 0.215,
  active_trip: "2026 日本行",
  owners: ["我", "旅伴"],
};

const THEME_KEY = "jp_shop_theme";

function getInitialTheme() {
  const saved = localStorage.getItem(THEME_KEY);
  if (saved === "dark" || saved === "light") return saved;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  localStorage.setItem(THEME_KEY, theme);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", theme === "dark" ? "#121417" : "#1e3a5f");
}

const state = {
  loading: true,
  theme: getInitialTheme(),
  refreshing: false,
  session: null,
  activeTab: "shopping", // shopping | outlet | settings
  settings: { ...DEFAULT_SETTINGS },

  // Shopping data
  items: [],
  signedUrls: {}, // image_path -> signedUrl
  shopSearch: "",
  shopStatusFilter: "all", // all | pending | bought
  shopCategoryFilter: "all",
  shopOwnerFilter: "all",
  shopTripFilter: "all",

  // Composer state
  draftTitle: "",
  draftUrl: "",
  draftCategory: "藥妝",
  draftOwner: "我",
  draftPriceJpy: "",
  draftQty: "1",
  draftNote: "",
  draftTrip: "",
  draftImageFile: null,
  draftImagePreview: "",
  draftImageUrl: "",
  metaFetching: false,
  lastFetchedMetaUrl: "",
  savingDraft: false,

  // Outlet data
  outletMode: "products", // products | changes
  outletProducts: [],
  outletChanges: [],
  outletBrand: "all",
  outletType: "all",
  outletOnlyInStock: true,
  outletChangeFilter: "all", // all | drop | restock | new
  outletSearch: "",
  outletSort: "default",
  addingOutletUrl: "",

  // Modals
  lightbox: null, // { src, title, note, url }
  editingItem: null,
  editImageFile: null,
  editImagePreview: "",
  removeEditImage: false,
  savingEdit: false,

  // Backup busy flags
  backupBusy: false,
  authError: "",
  authSubmitting: false,
};

let urlMetaTimer = null;

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function safeExternalUrl(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  try {
    const u = new URL(s);
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : "";
  } catch {
    return "";
  }
}

function formatJpy(amount) {
  if (typeof amount !== "number" || Number.isNaN(amount)) return "";
  return `¥${Math.round(amount).toLocaleString("en-US")}`;
}

function formatTwd(jpyAmount) {
  if (typeof jpyAmount !== "number" || Number.isNaN(jpyAmount)) return "";
  const rate = Number(state.settings.jpy_rate) || 0.215;
  return `NT$${Math.round(jpyAmount * rate).toLocaleString("en-US")}`;
}

function showToast(message, isError = false) {
  const container = document.getElementById("toast-container");
  if (!container) return;
  const el = document.createElement("div");
  el.className = isError ? "toast toast-error" : "toast";
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => el.remove(), 3400);
}

function revokeDraftPreview() {
  if (state.draftImagePreview && state.draftImagePreview.startsWith("blob:")) {
    URL.revokeObjectURL(state.draftImagePreview);
  }
}

function revokeEditPreview() {
  if (state.editImagePreview && state.editImagePreview.startsWith("blob:")) {
    URL.revokeObjectURL(state.editImagePreview);
  }
}

function resetDraft() {
  revokeDraftPreview();
  state.draftTitle = "";
  state.draftUrl = "";
  state.draftPriceJpy = "";
  state.draftQty = "1";
  state.draftNote = "";
  state.draftImageFile = null;
  state.draftImagePreview = "";
  state.draftImageUrl = "";
  state.metaFetching = false;
  state.lastFetchedMetaUrl = "";
}

async function resolveItemImages(items) {
  const paths = [...new Set(items.map((i) => i.image_path).filter(Boolean))];
  await Promise.all(
    paths.map(async (path) => {
      if (!state.signedUrls[path]) {
        const url = await getSignedImageUrl(path);
        if (url) state.signedUrls[path] = url;
      }
    })
  );
}

function getItemImageSrc(item) {
  if (item.image_path && state.signedUrls[item.image_path]) {
    return state.signedUrls[item.image_path];
  }
  return safeExternalUrl(item.image_url);
}

async function loadAllData() {
  const supabase = getSupabase();
  if (!supabase || !state.session) return;

  const [settingsRes, itemsRes, outletRes, changesRes] = await Promise.all([
    supabase.from("jp_app_settings").select("value").eq("key", "app_config").maybeSingle(),
    supabase
      .from("jp_shopping_items")
      .select("*")
      .order("is_bought", { ascending: true })
      .order("created_at", { ascending: false }),
    supabase
      .from("jp_outlet_products")
      .select("*")
      .eq("is_active", true)
      .order("brand", { ascending: true })
      .order("sale_price", { ascending: true, nullsFirst: false }),
    supabase
      .from("jp_outlet_price_changes")
      .select("*")
      .order("recorded_at", { ascending: false })
      .limit(120),
  ]);

  if (settingsRes.data?.value && typeof settingsRes.data.value === "object") {
    const val = settingsRes.data.value;
    state.settings = {
      jpy_rate: Number(val.jpy_rate) || DEFAULT_SETTINGS.jpy_rate,
      active_trip: String(val.active_trip || DEFAULT_SETTINGS.active_trip),
      owners: Array.isArray(val.owners) && val.owners.length ? val.owners : DEFAULT_SETTINGS.owners,
    };
    if (!state.draftOwner) state.draftOwner = state.settings.owners[0] || "我";
    if (!state.draftTrip) state.draftTrip = state.settings.active_trip;
  }

  if (itemsRes.error) {
    showToast(`讀取購物清單失敗：${itemsRes.error.message}`, true);
  } else {
    state.items = itemsRes.data || [];
    await resolveItemImages(state.items);
  }

  if (outletRes.error) {
    showToast(`讀取 Outlet 商品失敗：${outletRes.error.message}`, true);
  } else {
    state.outletProducts = outletRes.data || [];
  }
  if (!changesRes.error) {
    state.outletChanges = changesRes.data || [];
  }
}

async function uploadCompressedImage(file) {
  const supabase = getSupabase();
  const userId = state.session?.user?.id;
  if (!supabase || !userId) throw new Error("尚未登入");
  const { blob, ext, contentType } = await compressImageFile(file);
  const path = `${userId}/${crypto.randomUUID()}.${ext}`;
  const { error } = await supabase.storage
    .from(STORAGE_BUCKET)
    .upload(path, blob, { contentType, upsert: false });
  if (error) throw error;
  const signed = await getSignedImageUrl(path);
  if (signed) state.signedUrls[path] = signed;
  return path;
}

async function handleFetchUrlMeta(rawUrl) {
  const cleanUrl = safeExternalUrl(rawUrl);
  if (!cleanUrl || cleanUrl === state.lastFetchedMetaUrl) return;
  const supabase = getSupabase();
  if (!supabase) return;

  state.lastFetchedMetaUrl = cleanUrl;
  state.metaFetching = true;
  render();

  try {
    const { data, error } = await supabase.functions.invoke("fetch-url-meta", {
      body: { url: cleanUrl },
    });
    if (!error && data && data.ok) {
      if (!state.draftTitle.trim() && data.title) {
        state.draftTitle = String(data.title).trim();
      }
      if (!state.draftImageFile && !state.draftImageUrl && data.image_url) {
        const safeImg = safeExternalUrl(data.image_url);
        if (safeImg) state.draftImageUrl = safeImg;
      }
      if (!state.draftPriceJpy && typeof data.price_jpy === "number" && data.price_jpy > 0) {
        state.draftPriceJpy = String(data.price_jpy);
      }
    }
  } catch {
    // Graceful fallback: user still has the URL saved even if metadata fetch fails.
  } finally {
    state.metaFetching = false;
    render();
  }
}

async function handleSaveDraft(e) {
  e.preventDefault();
  const title = state.draftTitle.trim();
  const productUrl = safeExternalUrl(state.draftUrl);
  const hasAnyContent = Boolean(
    title || productUrl || state.draftImageFile || state.draftImageUrl
  );
  if (!hasAnyContent) {
    showToast("請至少輸入商品名稱、貼上網址，或附上一張圖片", true);
    return;
  }

  const supabase = getSupabase();
  if (!supabase || !state.session) return;

  state.savingDraft = true;
  render();

  try {
    let imagePath = "";
    if (state.draftImageFile) {
      imagePath = await uploadCompressedImage(state.draftImageFile);
    }

    const parsedPrice = Number(state.draftPriceJpy);
    const priceJpy =
      state.draftPriceJpy.trim() !== "" && Number.isFinite(parsedPrice) && parsedPrice >= 0
        ? Math.round(parsedPrice)
        : null;
    const qty = Math.max(1, parseInt(state.draftQty, 10) || 1);

    const payload = {
      trip_name: state.draftTrip.trim() || state.settings.active_trip || "2026 日本行",
      title: title || (productUrl ? new URL(productUrl).hostname.replace(/^www\./, "") : "未命名商品"),
      image_path: imagePath,
      image_url: imagePath ? "" : state.draftImageUrl,
      product_url: productUrl,
      category: state.draftCategory || "其他",
      price_jpy: priceJpy,
      quantity: qty,
      owner_name: state.draftOwner || "",
      note: state.draftNote.trim(),
      is_bought: false,
      created_by: state.session.user.id,
    };

    const { data, error } = await supabase
      .from("jp_shopping_items")
      .insert(payload)
      .select()
      .single();
    if (error) throw error;

    state.items.unshift(data);
    resetDraft();
    showToast("已加入購物清單");
  } catch (err) {
    showToast(`新增失敗：${err.message || err}`, true);
  } finally {
    state.savingDraft = false;
    render();
  }
}

async function handleToggleBought(itemId) {
  const item = state.items.find((i) => i.id === itemId);
  if (!item) return;
  const supabase = getSupabase();
  if (!supabase) return;

  const nextBought = !item.is_bought;
  const boughtAt = nextBought ? new Date().toISOString() : null;
  const { error } = await supabase
    .from("jp_shopping_items")
    .update({ is_bought: nextBought, bought_at: boughtAt })
    .eq("id", itemId);
  if (error) {
    showToast(`更新失敗：${error.message}`, true);
    return;
  }
  item.is_bought = nextBought;
  item.bought_at = boughtAt;
  render();
}

async function handleDeleteItem(itemId) {
  const item = state.items.find((i) => i.id === itemId);
  if (!item) return;
  if (!window.confirm(`確定要刪除「${item.title}」嗎？`)) return;

  const supabase = getSupabase();
  if (!supabase) return;
  const { error } = await supabase.from("jp_shopping_items").delete().eq("id", itemId);
  if (error) {
    showToast(`刪除失敗：${error.message}`, true);
    return;
  }
  if (item.image_path) {
    await supabase.storage.from(STORAGE_BUCKET).remove([item.image_path]).catch(() => {});
  }
  state.items = state.items.filter((i) => i.id !== itemId);
  showToast("已刪除商品");
  render();
}

function openEditModal(item) {
  revokeEditPreview();
  state.editingItem = { ...item };
  state.editImageFile = null;
  state.editImagePreview = getItemImageSrc(item);
  state.removeEditImage = false;
  render();
}

async function handleSaveEdit(e) {
  e.preventDefault();
  const editing = state.editingItem;
  if (!editing) return;
  const supabase = getSupabase();
  if (!supabase) return;

  state.savingEdit = true;
  render();

  try {
    let nextImagePath = editing.image_path || "";
    let nextImageUrl = editing.image_url || "";

    if (state.removeEditImage) {
      if (nextImagePath) {
        await supabase.storage.from(STORAGE_BUCKET).remove([nextImagePath]).catch(() => {});
      }
      nextImagePath = "";
      nextImageUrl = "";
    }

    if (state.editImageFile) {
      const oldPath = nextImagePath;
      nextImagePath = await uploadCompressedImage(state.editImageFile);
      nextImageUrl = "";
      if (oldPath) {
        await supabase.storage.from(STORAGE_BUCKET).remove([oldPath]).catch(() => {});
      }
    }

    const form = e.target;
    const title = form.querySelector('[name="title"]').value.trim() || "未命名商品";
    const productUrl = safeExternalUrl(form.querySelector('[name="product_url"]').value);
    const category = form.querySelector('[name="category"]').value;
    const ownerName = form.querySelector('[name="owner_name"]').value.trim();
    const rawPrice = form.querySelector('[name="price_jpy"]').value.trim();
    const priceJpy = rawPrice !== "" && Number.isFinite(Number(rawPrice)) ? Math.round(Number(rawPrice)) : null;
    const quantity = Math.max(1, parseInt(form.querySelector('[name="quantity"]').value, 10) || 1);
    const tripName = form.querySelector('[name="trip_name"]').value.trim() || state.settings.active_trip;
    const note = form.querySelector('[name="note"]').value.trim();

    const updates = {
      title,
      product_url: productUrl,
      category,
      owner_name: ownerName,
      price_jpy: priceJpy,
      quantity,
      trip_name: tripName,
      note,
      image_path: nextImagePath,
      image_url: nextImageUrl,
    };

    const { data, error } = await supabase
      .from("jp_shopping_items")
      .update(updates)
      .eq("id", editing.id)
      .select()
      .single();
    if (error) throw error;

    state.items = state.items.map((it) => (it.id === editing.id ? data : it));
    revokeEditPreview();
    state.editingItem = null;
    showToast("已儲存修改");
  } catch (err) {
    showToast(`儲存失敗：${err.message || err}`, true);
  } finally {
    state.savingEdit = false;
    render();
  }
}

async function handleAddOutletToList(outletUrlKey) {
  const prod = state.outletProducts.find((p) => p.url_key === outletUrlKey);
  if (!prod) return;
  const supabase = getSupabase();
  if (!supabase || !state.session) return;

  state.addingOutletUrl = outletUrlKey;
  render();
  try {
    const payload = {
      trip_name: state.settings.active_trip || "2026 日本行",
      title: `${prod.brand}｜${prod.name}`,
      image_path: "",
      image_url: safeExternalUrl(prod.image_url),
      product_url: safeExternalUrl(prod.url),
      category: "Outlet/服飾",
      price_jpy: typeof prod.sale_price === "number" ? prod.sale_price : null,
      quantity: 1,
      owner_name: state.draftOwner || state.settings.owners[0] || "",
      note: prod.category ? `分類：${prod.category}` : "",
      is_bought: false,
      created_by: state.session.user.id,
    };
    const { data, error } = await supabase
      .from("jp_shopping_items")
      .insert(payload)
      .select()
      .single();
    if (error) throw error;
    state.items.unshift(data);
    showToast(`已將「${prod.name}」加入購物清單`);
  } catch (err) {
    showToast(`加入失敗：${err.message || err}`, true);
  } finally {
    state.addingOutletUrl = "";
    render();
  }
}

async function handleSaveSettings(e) {
  e.preventDefault();
  const form = e.target;
  const jpyRate = Number(form.querySelector('[name="jpy_rate"]').value);
  const activeTrip = form.querySelector('[name="active_trip"]').value.trim() || "2026 日本行";
  const rawOwners = form.querySelector('[name="owners"]').value;
  const owners = rawOwners
    .split(/[,，]/)
    .map((s) => s.trim())
    .filter(Boolean);

  const nextSettings = {
    jpy_rate: Number.isFinite(jpyRate) && jpyRate > 0 ? jpyRate : 0.215,
    active_trip: activeTrip,
    owners: owners.length ? owners : ["我", "旅伴"],
  };

  const supabase = getSupabase();
  if (!supabase) return;

  const { error } = await supabase
    .from("jp_app_settings")
    .upsert({ key: "app_config", value: nextSettings });
  if (error) {
    showToast(`儲存設定失敗：${error.message}`, true);
    return;
  }
  state.settings = nextSettings;
  state.draftTrip = nextSettings.active_trip;
  if (!nextSettings.owners.includes(state.draftOwner)) {
    state.draftOwner = nextSettings.owners[0];
  }
  showToast("全站設定已更新並同步給旅伴");
  render();
}

function getFilteredShoppingItems() {
  const kw = state.shopSearch.trim().toLowerCase();
  return state.items.filter((item) => {
    if (state.shopStatusFilter === "pending" && item.is_bought) return false;
    if (state.shopStatusFilter === "bought" && !item.is_bought) return false;
    if (state.shopCategoryFilter !== "all" && item.category !== state.shopCategoryFilter) return false;
    if (state.shopOwnerFilter !== "all" && item.owner_name !== state.shopOwnerFilter) return false;
    if (state.shopTripFilter !== "all" && item.trip_name !== state.shopTripFilter) return false;
    if (kw) {
      const text = `${item.title} ${item.note} ${item.category} ${item.owner_name}`.toLowerCase();
      if (!text.includes(kw)) return false;
    }
    return true;
  });
}

function getFilteredOutletProducts() {
  const kw = state.outletSearch.trim().toLowerCase();
  const filtered = state.outletProducts.filter((p) => {
    const itemType = classifyOutletType(p);
    if (state.outletBrand !== "all" && p.brand !== state.outletBrand) return false;
    if (state.outletType !== "all" && itemType !== state.outletType) return false;
    if (state.outletOnlyInStock && p.stock_status !== "有庫存") return false;
    if (state.outletChangeFilter === "drop" && !String(p.price_change).includes("降價")) return false;
    if (state.outletChangeFilter === "restock" && !String(p.price_change).includes("補貨")) return false;
    if (state.outletChangeFilter === "new" && !String(p.price_change).includes("新上架")) return false;
    if (kw) {
      const aliases = OUTLET_TYPE_ALIASES[itemType] || "";
      const text = `${p.brand} ${p.category} ${itemType} ${aliases} ${p.name} ${p.price_change}`.toLowerCase();
      if (!text.includes(kw)) return false;
    }
    return true;
  });

  if (state.outletSort === "price_asc") {
    filtered.sort((a, b) => (a.sale_price ?? 9e9) - (b.sale_price ?? 9e9));
  } else if (state.outletSort === "price_desc") {
    filtered.sort((a, b) => (b.sale_price ?? -1) - (a.sale_price ?? -1));
  } else if (state.outletSort === "updated") {
    filtered.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
  }
  return filtered;
}

function renderLoginScreen() {
  const cfg = getRuntimeConfig();
  const needsConfig = !cfg.url || !cfg.anonKey;

  const themeToggleLabel = state.theme === "dark" ? "淺色模式" : "深色模式";

  return `
    <div class="auth-shell">
      <div class="surface auth-panel">
        <div class="auth-brand">
          <div class="auth-brand-left">
            <img src="./icon.svg" alt="" class="brand-mark" />
            <span class="brand-wordmark">日本購物清單</span>
          </div>
          <button type="button" id="btn-toggle-theme" class="btn btn-ghost" aria-label="切換深淺色模式">${themeToggleLabel}</button>
        </div>
        <h1>旅伴共用清單登入</h1>
        <p class="auth-desc">登入後即可同步查看與編輯日本購物清單，以及 Michael Kors / Coach Outlet 最新價格與圖片。</p>
        ${state.authError ? `<div class="alert-box alert-error">${escapeHtml(state.authError)}</div>` : ""}
        ${needsConfig ? `<div class="alert-box alert-info">尚未偵測到 Supabase 連線設定，請先展開下方「連線設定」填入專案 URL 與 Anon Key。</div>` : ""}

        <form id="login-form">
          <div class="field-group">
            <label class="field-label" for="login-email">Email</label>
            <input id="login-email" name="email" type="email" class="input" required autocomplete="email" placeholder="companion@example.com" />
          </div>
          <div class="field-group">
            <label class="field-label" for="login-password">密碼</label>
            <input id="login-password" name="password" type="password" class="input" required autocomplete="current-password" placeholder="請輸入密碼" />
          </div>
          <button type="submit" class="btn btn-primary" style="width:100%" ${state.authSubmitting || needsConfig ? "disabled" : ""}>
            ${state.authSubmitting ? "登入中..." : "登入"}
          </button>
        </form>

        <details class="config-details" ${needsConfig ? "open" : ""}>
          <summary>連線設定（初次架設或本機預覽用）</summary>
          <form id="config-form" style="margin-top:12px">
            <div class="field-group">
              <label class="field-label" for="cfg-url">Supabase Project URL</label>
              <input id="cfg-url" name="url" type="url" class="input" value="${escapeHtml(cfg.url)}" placeholder="https://xxxxx.supabase.co" />
            </div>
            <div class="field-group">
              <label class="field-label" for="cfg-key">Supabase Anon Key</label>
              <input id="cfg-key" name="anonKey" type="text" class="input" value="${escapeHtml(cfg.anonKey)}" placeholder="eyJhbGciOi..." />
            </div>
            <button type="submit" class="btn" style="width:100%">儲存連線設定</button>
            <p class="help-text">設定會儲存在這台裝置的瀏覽器中；若已透過 GitHub Pages Secrets 自動注入則不需填寫。</p>
          </form>
        </details>
      </div>
    </div>
  `;
}

function renderShoppingItemCard(item) {
  const imgSrc = getItemImageSrc(item);
  const extUrl = safeExternalUrl(item.product_url);
  const qty = Math.max(1, Number(item.quantity) || 1);
  const totalJpy = typeof item.price_jpy === "number" ? item.price_jpy * qty : null;
  const metaParts = [item.category || "其他"];
  if (item.owner_name) metaParts.push(item.owner_name);
  if (qty > 1) metaParts.push(`數量 ${qty}`);
  if (item.trip_name) metaParts.push(item.trip_name);

  return `
    <article class="item-card ${item.is_bought ? "is-bought" : ""}" data-item-id="${escapeHtml(item.id)}">
      <button type="button" class="item-thumb-btn" data-action="lightbox" data-id="${escapeHtml(item.id)}" aria-label="放大查看 ${escapeHtml(item.title)}">
        ${
          imgSrc
            ? `<img src="${escapeHtml(imgSrc)}" alt="${escapeHtml(item.title)}" loading="lazy" referrerpolicy="no-referrer" />`
            : `<span class="thumb-placeholder">無圖片</span>`
        }
      </button>
      <div class="item-body">
        <h3 class="item-title">${escapeHtml(item.title)}</h3>
        <p class="item-meta">${escapeHtml(metaParts.join(" · "))}</p>
        ${
          totalJpy !== null
            ? `<p class="item-price num">${formatJpy(totalJpy)}<span class="item-price-twd num">約 ${formatTwd(totalJpy)}</span></p>`
            : ""
        }
        ${item.note ? `<p class="item-note">${escapeHtml(item.note)}</p>` : ""}
        <div class="item-actions">
          <button type="button" class="check-btn ${item.is_bought ? "checked" : ""}" data-action="toggle-bought" data-id="${escapeHtml(item.id)}">
            ${item.is_bought ? "✓ 已買到" : "標記已買"}
          </button>
          <button type="button" class="btn btn-ghost" data-action="edit-item" data-id="${escapeHtml(item.id)}">編輯</button>
          ${extUrl ? `<a href="${escapeHtml(extUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-ghost">原網址</a>` : ""}
          <button type="button" class="btn btn-ghost" data-action="delete-item" data-id="${escapeHtml(item.id)}" style="color:var(--danger)">刪除</button>
        </div>
      </div>
    </article>
  `;
}

function renderShoppingTab() {
  const allTrips = [...new Set([state.settings.active_trip, ...state.items.map((i) => i.trip_name).filter(Boolean)])];
  const allOwners = [...new Set([...state.settings.owners, ...state.items.map((i) => i.owner_name).filter(Boolean)])];

  const pendingAll = state.items.filter((i) => !i.is_bought);
  const boughtAll = state.items.filter((i) => i.is_bought);
  const pendingJpy = pendingAll.reduce((sum, i) => sum + (Number(i.price_jpy) || 0) * (Number(i.quantity) || 1), 0);
  const boughtJpy = boughtAll.reduce((sum, i) => sum + (Number(i.price_jpy) || 0) * (Number(i.quantity) || 1), 0);

  const filtered = getFilteredShoppingItems();

  const previewSrc = state.draftImagePreview || safeExternalUrl(state.draftImageUrl);
  const draftJpyNum = Number(state.draftPriceJpy);
  const draftQtyNum = Math.max(1, parseInt(state.draftQty, 10) || 1);
  const draftTwdHint =
    state.draftPriceJpy.trim() !== "" && Number.isFinite(draftJpyNum) && draftJpyNum > 0
      ? `約 ${formatTwd(draftJpyNum * draftQtyNum)}`
      : "";

  return `
    <div class="page-header">
      <h1 class="page-title">日本購物清單</h1>
      <div class="summary-line num">
        <span>待買 <strong>${pendingAll.length}</strong> 件（${formatJpy(pendingJpy)} / ${formatTwd(pendingJpy)}）</span>
        <span>已買 <strong>${boughtAll.length}</strong> 件（${formatJpy(boughtJpy)} / ${formatTwd(boughtJpy)}）</span>
      </div>
    </div>

    <section class="surface composer" aria-label="快速新增商品">
      <div class="composer-head">
        <h2>隨手記一筆</h2>
        <span class="composer-hint">只填名稱、只貼網址、或直接 Ctrl+V 貼截圖／拍照都能存</span>
      </div>

      <form id="composer-form">
        <div class="composer-grid">
          <div class="composer-inputs">
            <input
              id="draft-title"
              type="text"
              class="input"
              placeholder="商品名稱（例如：EVE 止痛藥 藍色）"
              value="${escapeHtml(state.draftTitle)}"
            />
            <input
              id="draft-url"
              type="url"
              class="input"
              placeholder="貼上商品網址（自動抓標題與封面圖）"
              value="${escapeHtml(state.draftUrl)}"
            />
          </div>
          <button type="submit" class="btn btn-primary" ${state.savingDraft ? "disabled" : ""}>
            ${state.savingDraft ? "儲存中..." : "＋ 加入清單"}
          </button>
        </div>

        <div class="composer-media-row">
          <label class="btn" for="draft-file">
            選擇圖片 / 手機拍照
          </label>
          <input id="draft-file" type="file" accept="image/*" class="sr-only" />
          ${state.metaFetching ? `<span class="composer-hint">正在讀取網址商品資訊...</span>` : ""}
          ${
            previewSrc
              ? `
                <div class="preview-thumb-wrap">
                  <img src="${escapeHtml(previewSrc)}" alt="預覽圖" referrerpolicy="no-referrer" />
                  <button type="button" class="preview-clear-btn" id="clear-draft-image" aria-label="移除圖片">×</button>
                </div>
              `
              : `<span class="composer-hint">也可直接在頁面按 Ctrl+V 貼上截圖</span>`
          }
        </div>

        <div class="tag-picker" role="group" aria-label="商品分類">
          ${DEFAULT_CATEGORIES.map(
            (cat) => `
              <button
                type="button"
                class="tag-option"
                data-pick-category="${escapeHtml(cat)}"
                aria-pressed="${state.draftCategory === cat ? "true" : "false"}"
              >${escapeHtml(cat)}</button>
            `
          ).join("")}
        </div>

        <div class="tag-picker" role="group" aria-label="誰要買">
          ${allOwners
            .map(
              (owner) => `
                <button
                  type="button"
                  class="tag-option"
                  data-pick-owner="${escapeHtml(owner)}"
                  aria-pressed="${state.draftOwner === owner ? "true" : "false"}"
                >${escapeHtml(owner)}</button>
              `
            )
            .join("")}
        </div>

        <details class="composer-extra">
          <summary>展開更多細節（日幣價格、數量、備註、旅程 — 選填）</summary>
          <div class="extra-grid">
            <div>
              <label class="field-label" for="draft-price">日幣單價（¥）${draftTwdHint ? ` · ${draftTwdHint}` : ""}</label>
              <input id="draft-price" type="number" min="0" step="1" class="input" placeholder="例如：1500" value="${escapeHtml(state.draftPriceJpy)}" />
            </div>
            <div>
              <label class="field-label" for="draft-qty">數量</label>
              <input id="draft-qty" type="number" min="1" step="1" class="input" value="${escapeHtml(state.draftQty)}" />
            </div>
            <div>
              <label class="field-label" for="draft-trip">旅程標籤</label>
              <input id="draft-trip" type="text" class="input" value="${escapeHtml(state.draftTrip || state.settings.active_trip)}" />
            </div>
            <div>
              <label class="field-label" for="draft-note">備註（色號 / 尺寸 / 代購對象）</label>
              <input id="draft-note" type="text" class="input" placeholder="例如：M 號黑色、幫媽媽買" value="${escapeHtml(state.draftNote)}" />
            </div>
          </div>
        </details>
      </form>
    </section>

    <div class="toolbar">
      <input id="shop-search" type="search" class="input input-search" placeholder="搜尋商品名稱或備註..." value="${escapeHtml(state.shopSearch)}" />
      <select id="shop-status-filter" class="select select-compact" aria-label="購買狀態">
        <option value="all" ${state.shopStatusFilter === "all" ? "selected" : ""}>全部狀態</option>
        <option value="pending" ${state.shopStatusFilter === "pending" ? "selected" : ""}>只看未買</option>
        <option value="bought" ${state.shopStatusFilter === "bought" ? "selected" : ""}>只看已買</option>
      </select>
      <select id="shop-cat-filter" class="select select-compact" aria-label="分類篩選">
        <option value="all" ${state.shopCategoryFilter === "all" ? "selected" : ""}>全部分類</option>
        ${DEFAULT_CATEGORIES.map(
          (c) => `<option value="${escapeHtml(c)}" ${state.shopCategoryFilter === c ? "selected" : ""}>${escapeHtml(c)}</option>`
        ).join("")}
      </select>
      <select id="shop-owner-filter" class="select select-compact" aria-label="對象篩選">
        <option value="all" ${state.shopOwnerFilter === "all" ? "selected" : ""}>所有人</option>
        ${allOwners.map(
          (o) => `<option value="${escapeHtml(o)}" ${state.shopOwnerFilter === o ? "selected" : ""}>${escapeHtml(o)}</option>`
        ).join("")}
      </select>
      ${
        allTrips.length > 1
          ? `
            <select id="shop-trip-filter" class="select select-compact" aria-label="旅程篩選">
              <option value="all" ${state.shopTripFilter === "all" ? "selected" : ""}>全部旅程</option>
              ${allTrips.map(
                (t) => `<option value="${escapeHtml(t)}" ${state.shopTripFilter === t ? "selected" : ""}>${escapeHtml(t)}</option>`
              ).join("")}
            </select>
          `
          : ""
      }
    </div>

    <div id="shopping-results">
      ${renderShoppingResultsHtml(filtered)}
    </div>
  `;
}

function renderShoppingResultsHtml(filtered) {
  const pendingFiltered = filtered.filter((i) => !i.is_bought);
  const boughtFiltered = filtered.filter((i) => i.is_bought);
  if (filtered.length === 0) {
    return `<div class="empty-state">目前沒有符合條件的商品，從上方「隨手記一筆」或「Outlet 追蹤」新增吧！</div>`;
  }
  return `
    ${
      pendingFiltered.length > 0
        ? `
          <h2 class="section-heading">待購買 (${pendingFiltered.length})</h2>
          <div class="shopping-grid">${pendingFiltered.map(renderShoppingItemCard).join("")}</div>
        `
        : ""
    }
    ${
      boughtFiltered.length > 0
        ? `
          <h2 class="section-heading">已購買 (${boughtFiltered.length})</h2>
          <div class="shopping-grid">${boughtFiltered.map(renderShoppingItemCard).join("")}</div>
        `
        : ""
    }
  `;
}

function renderOutletCard(prod) {
  const imgUrl = safeExternalUrl(prod.image_url);
  const extUrl = safeExternalUrl(prod.url);
  const isOut = prod.stock_status !== "有庫存";
  const itemType = classifyOutletType(prod);
  const isSlg = /slg|wallet/i.test(String(prod.category || "")) || itemType === "皮夾 / 零錢包" || itemType === "卡夾 / 鑰匙包";
  const changeText = String(prod.price_change || "");
  const changeClass = changeText.includes("降價")
    ? "outlet-change-drop"
    : changeText.includes("補貨") || changeText.includes("新上架")
    ? "outlet-change-restock"
    : "outlet-change-neutral";

  return `
    <article class="outlet-card">
      <button type="button" class="outlet-img-btn ${isSlg ? "is-slg" : ""}" data-action="outlet-lightbox" data-url-key="${escapeHtml(prod.url_key)}" aria-label="放大查看 ${escapeHtml(prod.name)}">
        ${
          imgUrl
            ? `<img src="${escapeHtml(imgUrl)}" alt="${escapeHtml(prod.name)}" loading="lazy" referrerpolicy="no-referrer" />`
            : `<span class="thumb-placeholder">暫無圖片</span>`
        }
      </button>
      <div class="outlet-body">
        <div class="outlet-meta" title="${escapeHtml(prod.category)}">
          <span>${escapeHtml(prod.brand)} · ${escapeHtml(itemType)}</span>
          ${isOut ? ` · <span class="outlet-stock-out">缺貨</span>` : ""}
        </div>
        <h3 class="outlet-name">${escapeHtml(prod.name)}</h3>
        <div class="outlet-pricing num">
          <span class="outlet-sale">${escapeHtml(prod.sale_price_str || formatJpy(prod.sale_price) || "價格洽官網")}</span>
          ${prod.original_price_str ? `<span class="outlet-orig">${escapeHtml(prod.original_price_str)}</span>` : ""}
        </div>
        ${
          typeof prod.sale_price === "number"
            ? `<div class="outlet-meta num">約 ${formatTwd(prod.sale_price)}</div>`
            : ""
        }
        ${changeText ? `<div class="${changeClass}">${escapeHtml(changeText)}</div>` : ""}
        <div class="outlet-actions">
          ${extUrl ? `<a href="${escapeHtml(extUrl)}" target="_blank" rel="noopener noreferrer" class="btn">看官網</a>` : ""}
          <button
            type="button"
            class="btn btn-primary"
            data-action="add-outlet"
            data-url-key="${escapeHtml(prod.url_key)}"
            ${state.addingOutletUrl === prod.url_key ? "disabled" : ""}
          >${state.addingOutletUrl === prod.url_key ? "加入中..." : "＋清單"}</button>
        </div>
      </div>
    </article>
  `;
}

function renderOutletTab() {
  const products = getFilteredOutletProducts();
  const latestSync = state.outletProducts[0]?.updated_at || "尚未同步";
  const changeLabels = {
    drop: "降價",
    increase: "漲價",
    restock: "補貨",
    new: "新上架",
  };

  return `
    <div class="page-header">
      <h1 class="page-title">Outlet 價格追蹤</h1>
      <div class="summary-line num">
        <span>追蹤商品 <strong>${state.outletProducts.length}</strong> 件</span>
        <span>最近更新：${escapeHtml(latestSync)}</span>
      </div>
    </div>

    <div class="toolbar">
      <div class="nav-segmented" role="tablist" aria-label="Outlet 檢視模式">
        <button type="button" class="nav-tab" id="outlet-products-tab-btn" data-outlet-mode="products" aria-selected="${state.outletMode === "products"}">商品牆 (${products.length})</button>
        <button type="button" class="nav-tab" data-outlet-mode="changes" aria-selected="${state.outletMode === "changes"}">價格異動紀錄 (${state.outletChanges.length})</button>
      </div>
    </div>

    ${
      state.outletMode === "products"
        ? `
          <div class="toolbar">
            <input id="outlet-search" type="search" class="input input-search" placeholder="搜尋名稱或中文品項（例如：背包、皮夾、托特）..." value="${escapeHtml(state.outletSearch)}" />
            <select id="outlet-brand" class="select select-compact" aria-label="品牌">
              <option value="all" ${state.outletBrand === "all" ? "selected" : ""}>全部品牌</option>
              <option value="Michael Kors" ${state.outletBrand === "Michael Kors" ? "selected" : ""}>Michael Kors</option>
              <option value="Coach" ${state.outletBrand === "Coach" ? "selected" : ""}>Coach</option>
            </select>
            <select id="outlet-type" class="select select-compact" aria-label="品項分類">
              <option value="all" ${state.outletType === "all" ? "selected" : ""}>全部品項</option>
              ${OUTLET_TYPES.map(
                (t) => `<option value="${escapeHtml(t)}" ${state.outletType === t ? "selected" : ""}>${escapeHtml(t)}</option>`
              ).join("")}
            </select>
            <select id="outlet-change-filter" class="select select-compact" aria-label="異動篩選">
              <option value="all" ${state.outletChangeFilter === "all" ? "selected" : ""}>全部狀態</option>
              <option value="drop" ${state.outletChangeFilter === "drop" ? "selected" : ""}>只看降價</option>
              <option value="restock" ${state.outletChangeFilter === "restock" ? "selected" : ""}>只看補貨</option>
              <option value="new" ${state.outletChangeFilter === "new" ? "selected" : ""}>只看新上架</option>
            </select>
            <select id="outlet-sort" class="select select-compact" aria-label="排序">
              <option value="default" ${state.outletSort === "default" ? "selected" : ""}>預設排序</option>
              <option value="price_asc" ${state.outletSort === "price_asc" ? "selected" : ""}>價格由低到高</option>
              <option value="price_desc" ${state.outletSort === "price_desc" ? "selected" : ""}>價格由高到低</option>
              <option value="updated" ${state.outletSort === "updated" ? "selected" : ""}>最新更新</option>
            </select>
            <label style="display:inline-flex;align-items:center;gap:6px;font-size:var(--text-sm);cursor:pointer;">
              <input id="outlet-in-stock" type="checkbox" ${state.outletOnlyInStock ? "checked" : ""} />
              只看有庫存
            </label>
          </div>

          <div id="outlet-results">
            ${renderOutletResultsHtml(products)}
          </div>
        `
        : `
          ${
            state.outletChanges.length === 0
              ? `<div class="empty-state">尚無價格異動紀錄，爬蟲偵測到降價、漲價、補貨或新上架時會自動顯示於此。</div>`
              : `
                <div class="table-wrap">
                  <table class="data-table">
                    <thead>
                      <tr>
                        <th>時間</th>
                        <th>類型</th>
                        <th>品牌</th>
                        <th>商品</th>
                        <th>價格變化</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${state.outletChanges
                        .map((c) => {
                          const extUrl = safeExternalUrl(c.url);
                          const label = changeLabels[c.change_type] || c.change_type;
                          const priceDesc =
                            c.old_price && c.new_price
                              ? `${formatJpy(c.old_price)} → ${formatJpy(c.new_price)} (${c.diff_percent ? `${c.diff_percent}%` : ""})`
                              : c.new_price_str || formatJpy(c.new_price) || "-";
                          return `
                            <tr>
                              <td class="num">${escapeHtml(String(c.recorded_at || "").slice(0, 16).replace("T", " "))}</td>
                              <td>${escapeHtml(label)}</td>
                              <td>${escapeHtml(c.brand)}</td>
                              <td>${extUrl ? `<a href="${escapeHtml(extUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(c.name)}</a>` : escapeHtml(c.name)}</td>
                              <td class="num">${escapeHtml(priceDesc)}</td>
                            </tr>
                          `;
                        })
                        .join("")}
                    </tbody>
                  </table>
                </div>
              `
          }
        `
    }
  `;
}

function renderSettingsTab() {
  return `
    <div class="page-header">
      <h1 class="page-title">設定與資料備份</h1>
    </div>

    <div class="settings-grid">
      <section class="surface settings-card">
        <h2>旅程與匯率設定</h2>
        <p class="help-text">這裡的設定會同步給所有登入的旅伴。</p>
        <form id="settings-form" style="margin-top:14px">
          <div class="field-group">
            <label class="field-label" for="set-rate">日幣換算台幣匯率（JPY → TWD）</label>
            <input id="set-rate" name="jpy_rate" type="number" step="0.001" min="0.01" class="input" value="${escapeHtml(state.settings.jpy_rate)}" required />
          </div>
          <div class="field-group">
            <label class="field-label" for="set-trip">預設旅程名稱</label>
            <input id="set-trip" name="active_trip" type="text" class="input" value="${escapeHtml(state.settings.active_trip)}" required />
          </div>
          <div class="field-group">
            <label class="field-label" for="set-owners">快速對象標籤（逗號分隔）</label>
            <input id="set-owners" name="owners" type="text" class="input" value="${escapeHtml((state.settings.owners || []).join("、"))}" />
          </div>
          <button type="submit" class="btn btn-primary">儲存設定</button>
        </form>
      </section>

      <section class="surface settings-card">
        <h2>備份與資源釋出</h2>
        <p class="help-text">
          回國後若想暫停或刪除 Supabase 專案以釋出免費額度，可先匯出完整 ZIP（含所有上傳圖片與清單 JSON），下次出國重建資料庫後一鍵匯入即可。
        </p>
        <div class="backup-actions">
          <button type="button" id="btn-export-zip" class="btn btn-primary" ${state.backupBusy ? "disabled" : ""}>
            ${state.backupBusy ? "處理中..." : "一鍵匯出完整備份（ZIP 含圖片）"}
          </button>
          <button type="button" id="btn-export-csv" class="btn">
            匯出試算表格式（CSV）
          </button>
          <div style="margin-top:8px;padding-top:12px;border-top:1px solid var(--border);">
            <label class="field-label" for="import-trip-override">還原時覆蓋旅程名稱（選填，留空則保留原旅程名稱）</label>
            <input id="import-trip-override" type="text" class="input" style="margin:6px 0 10px;" placeholder="例如：2027 東京行" />
            <label class="btn" for="input-import-zip" style="width:100%;">
              從 ZIP 備份檔還原清單與圖片
            </label>
            <input id="input-import-zip" type="file" accept=".zip" class="sr-only" />
          </div>
        </div>
      </section>
    </div>
  `;
}

function renderModals() {
  let html = "";

  if (state.lightbox) {
    const lb = state.lightbox;
    const ext = safeExternalUrl(lb.url);
    html += `
      <div class="modal-backdrop" id="lightbox-backdrop">
        <div class="lightbox-card" role="dialog" aria-modal="true" aria-label="放大商品圖片">
          <div class="modal-header">
            <h2>${escapeHtml(lb.title)}</h2>
            <button type="button" class="btn btn-ghost" id="close-lightbox">關閉</button>
          </div>
          ${lb.src ? `<img src="${escapeHtml(lb.src)}" alt="${escapeHtml(lb.title)}" referrerpolicy="no-referrer" />` : `<div class="empty-state">此項目沒有圖片</div>`}
          ${lb.note ? `<p style="margin:0;color:var(--text-muted);">${escapeHtml(lb.note)}</p>` : ""}
          ${ext ? `<a href="${escapeHtml(ext)}" target="_blank" rel="noopener noreferrer" class="btn" style="align-self:flex-start;">開啟商品原網址</a>` : ""}
        </div>
      </div>
    `;
  }

  if (state.editingItem) {
    const it = state.editingItem;
    const preview = state.removeEditImage ? "" : (state.editImagePreview || getItemImageSrc(it));
    html += `
      <div class="modal-backdrop" id="edit-backdrop">
        <div class="modal-card" role="dialog" aria-modal="true" aria-label="編輯商品">
          <div class="modal-header">
            <h2>編輯商品</h2>
            <button type="button" class="btn btn-ghost" id="close-edit">取消</button>
          </div>
          <form id="edit-form">
            <div class="field-group">
              <label class="field-label">商品名稱</label>
              <input name="title" type="text" class="input" value="${escapeHtml(it.title)}" required />
            </div>
            <div class="field-group">
              <label class="field-label">商品網址</label>
              <input name="product_url" type="url" class="input" value="${escapeHtml(it.product_url || "")}" />
            </div>
            <div class="extra-grid" style="margin-bottom:14px;">
              <div>
                <label class="field-label">分類</label>
                <select name="category" class="select">
                  ${DEFAULT_CATEGORIES.map((c) => `<option value="${escapeHtml(c)}" ${it.category === c ? "selected" : ""}>${escapeHtml(c)}</option>`).join("")}
                </select>
              </div>
              <div>
                <label class="field-label">誰要買</label>
                <input name="owner_name" type="text" class="input" value="${escapeHtml(it.owner_name || "")}" />
              </div>
              <div>
                <label class="field-label">日幣單價</label>
                <input name="price_jpy" type="number" min="0" step="1" class="input" value="${it.price_jpy ?? ""}" />
              </div>
              <div>
                <label class="field-label">數量</label>
                <input name="quantity" type="number" min="1" step="1" class="input" value="${it.quantity || 1}" />
              </div>
            </div>
            <div class="field-group">
              <label class="field-label">旅程標籤</label>
              <input name="trip_name" type="text" class="input" value="${escapeHtml(it.trip_name || "")}" />
            </div>
            <div class="field-group">
              <label class="field-label">備註</label>
              <textarea name="note" class="textarea">${escapeHtml(it.note || "")}</textarea>
            </div>
            <div class="field-group">
              <label class="field-label">商品圖片</label>
              <div class="composer-media-row" style="margin-top:0;">
                <label class="btn" for="edit-file">更換圖片</label>
                <input id="edit-file" type="file" accept="image/*" class="sr-only" />
                ${
                  preview
                    ? `
                      <div class="preview-thumb-wrap">
                        <img src="${escapeHtml(preview)}" alt="商品圖" referrerpolicy="no-referrer" />
                        <button type="button" class="preview-clear-btn" id="remove-edit-img" aria-label="移除圖片">×</button>
                      </div>
                    `
                    : `<span class="composer-hint">無圖片</span>`
                }
              </div>
            </div>
            <button type="submit" class="btn btn-primary" style="width:100%" ${state.savingEdit ? "disabled" : ""}>
              ${state.savingEdit ? "儲存中..." : "儲存變更"}
            </button>
          </form>
        </div>
      </div>
    `;
  }

  return html;
}

function renderShell() {
  const email = state.session?.user?.email || "";
  let mainHtml = "";
  if (state.activeTab === "shopping") mainHtml = renderShoppingTab();
  else if (state.activeTab === "outlet") mainHtml = renderOutletTab();
  else mainHtml = renderSettingsTab();

  return `
    <header class="topbar">
      <div class="topbar-inner">
        <div class="brand-wordmark">
          <img src="./icon.svg" alt="" class="brand-mark" />
          <span>日本購物清單</span>
        </div>

        <nav class="nav-segmented" role="tablist" aria-label="主要功能分頁">
          <button type="button" class="nav-tab" data-tab="shopping" aria-selected="${state.activeTab === "shopping"}">購物清單</button>
          <button type="button" class="nav-tab" data-tab="outlet" aria-selected="${state.activeTab === "outlet"}">Outlet 追蹤</button>
          <button type="button" class="nav-tab" data-tab="settings" aria-selected="${state.activeTab === "settings"}">設定與備份</button>
        </nav>

        <div class="topbar-actions">
          <span class="user-label" title="${escapeHtml(email)}">${escapeHtml(email)}</span>
          <button type="button" id="btn-refresh-data" class="btn btn-ghost" ${state.refreshing ? "disabled" : ""}>${state.refreshing ? "同步中..." : "重新整理"}</button>
          <button type="button" id="btn-toggle-theme" class="btn btn-ghost" aria-label="切換深淺色模式">${state.theme === "dark" ? "淺色" : "深色"}</button>
          <button type="button" id="btn-logout" class="btn btn-ghost">登出</button>
        </div>
      </div>
    </header>
    <main class="container">${mainHtml}</main>
    ${renderModals()}
  `;
}

function bindEvents() {
  // Login & config events
  const loginForm = document.getElementById("login-form");
  if (loginForm) {
    loginForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const supabase = getSupabase();
      if (!supabase) return;
      const email = loginForm.querySelector('[name="email"]').value.trim();
      const password = loginForm.querySelector('[name="password"]').value;
      state.authError = "";
      state.authSubmitting = true;
      render();
      const { data, error } = await supabase.auth.signInWithPassword({ email, password });
      state.authSubmitting = false;
      if (error) {
        state.authError = "帳號或密碼錯誤，請再試一次。";
        render();
        return;
      }
      state.session = data.session;
      await loadAllData();
      render();
    });
  }

  const configForm = document.getElementById("config-form");
  if (configForm) {
    configForm.addEventListener("submit", (e) => {
      e.preventDefault();
      const url = configForm.querySelector('[name="url"]').value;
      const anonKey = configForm.querySelector('[name="anonKey"]').value;
      saveLocalConfig(url, anonKey);
      showToast("已儲存連線設定");
      render();
    });
  }

  // Top nav
  document.querySelectorAll("[data-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeTab = btn.dataset.tab;
      render();
    });
  });

  document.getElementById("btn-toggle-theme")?.addEventListener("click", () => {
    state.theme = state.theme === "dark" ? "light" : "dark";
    applyTheme(state.theme);
    render();
  });

  document.getElementById("btn-refresh-data")?.addEventListener("click", async () => {
    state.refreshing = true;
    render();
    try {
      await loadAllData();
      showToast("已重新同步最新資料");
    } finally {
      state.refreshing = false;
      render();
    }
  });

  document.getElementById("btn-logout")?.addEventListener("click", async () => {
    const supabase = getSupabase();
    if (supabase) await supabase.auth.signOut();
    clearSignedUrlCache();
    state.session = null;
    state.items = [];
    state.outletProducts = [];
    state.outletChanges = [];
    render();
  });

  // Composer inputs
  document.getElementById("draft-title")?.addEventListener("input", (e) => {
    state.draftTitle = e.target.value;
  });
  document.getElementById("draft-url")?.addEventListener("input", (e) => {
    state.draftUrl = e.target.value;
    clearTimeout(urlMetaTimer);
    const val = e.target.value.trim();
    if (val.startsWith("http://") || val.startsWith("https://")) {
      urlMetaTimer = setTimeout(() => handleFetchUrlMeta(val), 450);
    }
  });
  document.getElementById("draft-price")?.addEventListener("input", (e) => {
    state.draftPriceJpy = e.target.value;
  });
  document.getElementById("draft-qty")?.addEventListener("input", (e) => {
    state.draftQty = e.target.value;
  });
  document.getElementById("draft-trip")?.addEventListener("input", (e) => {
    state.draftTrip = e.target.value;
  });
  document.getElementById("draft-note")?.addEventListener("input", (e) => {
    state.draftNote = e.target.value;
  });
  document.getElementById("draft-file")?.addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    revokeDraftPreview();
    state.draftImageFile = file;
    state.draftImagePreview = URL.createObjectURL(file);
    render();
  });
  document.getElementById("clear-draft-image")?.addEventListener("click", () => {
    revokeDraftPreview();
    state.draftImageFile = null;
    state.draftImagePreview = "";
    state.draftImageUrl = "";
    render();
  });

  document.querySelectorAll("[data-pick-category]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.draftCategory = btn.dataset.pickCategory;
      render();
    });
  });
  document.querySelectorAll("[data-pick-owner]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.draftOwner = btn.dataset.pickOwner;
      render();
    });
  });

  document.getElementById("composer-form")?.addEventListener("submit", handleSaveDraft);

  // Shopping filters (IME-safe partial DOM update)
  const shopSearchEl = document.getElementById("shop-search");
  if (shopSearchEl) {
    let composing = false;
    shopSearchEl.addEventListener("compositionstart", () => {
      composing = true;
    });
    shopSearchEl.addEventListener("compositionend", (e) => {
      composing = false;
      state.shopSearch = e.target.value;
      updateShoppingResults();
    });
    shopSearchEl.addEventListener("input", (e) => {
      if (composing || e.isComposing) return;
      state.shopSearch = e.target.value;
      updateShoppingResults();
    });
  }
  document.getElementById("shop-status-filter")?.addEventListener("change", (e) => {
    state.shopStatusFilter = e.target.value;
    render();
  });
  document.getElementById("shop-cat-filter")?.addEventListener("change", (e) => {
    state.shopCategoryFilter = e.target.value;
    render();
  });
  document.getElementById("shop-owner-filter")?.addEventListener("change", (e) => {
    state.shopOwnerFilter = e.target.value;
    render();
  });
  document.getElementById("shop-trip-filter")?.addEventListener("change", (e) => {
    state.shopTripFilter = e.target.value;
    render();
  });

  bindShoppingResultEvents();

  // Outlet controls (IME-safe partial DOM update)
  document.querySelectorAll("[data-outlet-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.outletMode = btn.dataset.outletMode;
      render();
    });
  });
  const outletSearchEl = document.getElementById("outlet-search");
  if (outletSearchEl) {
    let composing = false;
    outletSearchEl.addEventListener("compositionstart", () => {
      composing = true;
    });
    outletSearchEl.addEventListener("compositionend", (e) => {
      composing = false;
      state.outletSearch = e.target.value;
      updateOutletResults();
    });
    outletSearchEl.addEventListener("input", (e) => {
      if (composing || e.isComposing) return;
      state.outletSearch = e.target.value;
      updateOutletResults();
    });
  }
  document.getElementById("outlet-brand")?.addEventListener("change", (e) => {
    state.outletBrand = e.target.value;
    render();
  });
  document.getElementById("outlet-type")?.addEventListener("change", (e) => {
    state.outletType = e.target.value;
    render();
  });
  document.getElementById("outlet-change-filter")?.addEventListener("change", (e) => {
    state.outletChangeFilter = e.target.value;
    render();
  });
  document.getElementById("outlet-sort")?.addEventListener("change", (e) => {
    state.outletSort = e.target.value;
    render();
  });
  document.getElementById("outlet-in-stock")?.addEventListener("change", (e) => {
    state.outletOnlyInStock = e.target.checked;
    render();
  });
  bindOutletResultEvents();

  // Settings & backup
  document.getElementById("settings-form")?.addEventListener("submit", handleSaveSettings);
  document.getElementById("btn-export-zip")?.addEventListener("click", async () => {
    const supabase = getSupabase();
    if (!supabase) return;
    state.backupBusy = true;
    render();
    try {
      const count = await exportBackupZip(supabase, state.items, state.settings);
      showToast(`已匯出 ${count} 筆商品與圖片至 ZIP 備份檔`);
    } catch (err) {
      showToast(`匯出失敗：${err.message || err}`, true);
    } finally {
      state.backupBusy = false;
      render();
    }
  });
  document.getElementById("btn-export-csv")?.addEventListener("click", () => {
    exportShoppingCsv(state.items, Number(state.settings.jpy_rate) || 0.215);
    showToast("已下載 CSV 檔案");
  });
  document.getElementById("input-import-zip")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file || !state.session) return;
    const supabase = getSupabase();
    if (!supabase) return;
    const overrideTrip = document.getElementById("import-trip-override")?.value || "";
    state.backupBusy = true;
    render();
    try {
      const count = await importBackupZip(supabase, file, state.session.user.id, overrideTrip);
      await loadAllData();
      showToast(`已成功還原 ${count} 筆商品與圖片`);
    } catch (err) {
      showToast(`還原失敗：${err.message || err}`, true);
    } finally {
      state.backupBusy = false;
      render();
    }
  });

  // Modals
  document.getElementById("close-lightbox")?.addEventListener("click", () => {
    state.lightbox = null;
    render();
  });
  document.getElementById("lightbox-backdrop")?.addEventListener("click", (e) => {
    if (e.target.id === "lightbox-backdrop") {
      state.lightbox = null;
      render();
    }
  });
  document.getElementById("close-edit")?.addEventListener("click", () => {
    revokeEditPreview();
    state.editingItem = null;
    render();
  });
  document.getElementById("edit-backdrop")?.addEventListener("click", (e) => {
    if (e.target.id === "edit-backdrop") {
      revokeEditPreview();
      state.editingItem = null;
      render();
    }
  });
  document.getElementById("edit-file")?.addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    revokeEditPreview();
    state.editImageFile = file;
    state.editImagePreview = URL.createObjectURL(file);
    state.removeEditImage = false;
    render();
  });
  document.getElementById("remove-edit-img")?.addEventListener("click", () => {
    revokeEditPreview();
    state.editImageFile = null;
    state.editImagePreview = "";
    state.removeEditImage = true;
    render();
  });
  document.getElementById("edit-form")?.addEventListener("submit", handleSaveEdit);
}

function renderOutletResultsHtml(products) {
  if (products.length === 0) {
    return `<div class="empty-state">目前尚無符合的 Outlet 商品資料（可調整篩選條件或確認爬蟲已同步）。</div>`;
  }
  return `<div class="outlet-grid">${products.map(renderOutletCard).join("")}</div>`;
}

function bindShoppingResultEvents() {
  const container = document.getElementById("shopping-results");
  if (!container) return;
  container.querySelectorAll('[data-action="toggle-bought"]').forEach((btn) => {
    btn.addEventListener("click", () => handleToggleBought(btn.dataset.id));
  });
  container.querySelectorAll('[data-action="delete-item"]').forEach((btn) => {
    btn.addEventListener("click", () => handleDeleteItem(btn.dataset.id));
  });
  container.querySelectorAll('[data-action="edit-item"]').forEach((btn) => {
    btn.addEventListener("click", () => {
      const item = state.items.find((i) => i.id === btn.dataset.id);
      if (item) openEditModal(item);
    });
  });
  container.querySelectorAll('[data-action="lightbox"]').forEach((btn) => {
    btn.addEventListener("click", () => {
      const item = state.items.find((i) => i.id === btn.dataset.id);
      if (!item) return;
      state.lightbox = {
        src: getItemImageSrc(item),
        title: item.title,
        note: item.note,
        url: item.product_url,
      };
      render();
    });
  });
}

function bindOutletResultEvents() {
  const container = document.getElementById("outlet-results");
  if (!container) return;
  container.querySelectorAll('[data-action="add-outlet"]').forEach((btn) => {
    btn.addEventListener("click", () => handleAddOutletToList(btn.dataset.urlKey));
  });
  container.querySelectorAll('[data-action="outlet-lightbox"]').forEach((btn) => {
    btn.addEventListener("click", () => {
      const prod = state.outletProducts.find((p) => p.url_key === btn.dataset.urlKey);
      if (!prod) return;
      state.lightbox = {
        src: safeExternalUrl(prod.image_url),
        title: `${prod.brand}｜${prod.name}`,
        note: `${prod.sale_price_str || formatJpy(prod.sale_price)} · ${prod.stock_status}`,
        url: prod.url,
      };
      render();
    });
  });
}

function updateShoppingResults() {
  const container = document.getElementById("shopping-results");
  if (!container) return;
  container.innerHTML = renderShoppingResultsHtml(getFilteredShoppingItems());
  bindShoppingResultEvents();
}

function updateOutletResults() {
  const container = document.getElementById("outlet-results");
  if (!container) return;
  const products = getFilteredOutletProducts();
  container.innerHTML = renderOutletResultsHtml(products);
  const tabBtn = document.getElementById("outlet-products-tab-btn");
  if (tabBtn) tabBtn.textContent = `商品牆 (${products.length})`;
  bindOutletResultEvents();
}

function render() {
  const root = document.getElementById("app");
  if (!root) return;
  if (state.loading) {
    root.innerHTML = `<div class="boot-screen"><p>載入中...</p></div>`;
    return;
  }
  root.innerHTML = state.session ? renderShell() : renderLoginScreen();
  bindEvents();
}

// Allow Ctrl+V image paste anywhere when signed in on shopping tab
window.addEventListener("paste", (e) => {
  if (!state.session || state.activeTab !== "shopping" || state.editingItem || state.lightbox) return;
  const imgFile = extractClipboardImage(e);
  if (!imgFile) return;
  revokeDraftPreview();
  state.draftImageFile = imgFile;
  state.draftImagePreview = URL.createObjectURL(imgFile);
  showToast("已貼上剪貼簿圖片，按「＋ 加入清單」即可儲存");
  render();
});

async function bootstrap() {
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost" || location.hostname === "127.0.0.1")) {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }

  const supabase = getSupabase();
  if (!supabase) {
    state.loading = false;
    render();
    return;
  }

  const { data } = await supabase.auth.getSession();
  state.session = data?.session || null;
  if (state.session) {
    await loadAllData();
  }
  state.loading = false;
  render();

  supabase.auth.onAuthStateChange((_event, session) => {
    const prevId = state.session?.user?.id || null;
    const nextId = session?.user?.id || null;
    state.session = session;
    if (nextId && nextId !== prevId) {
      loadAllData().then(render);
    } else if (!nextId && prevId) {
      render();
    }
  });
}

bootstrap();
