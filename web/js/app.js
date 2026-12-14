import { exportBackupZip, exportShoppingCsv, importBackupZip } from "./backup.js";
import { DEFAULT_CATEGORIES, parseTagInput } from "./constants.js";
import { compressImageFile, extractClipboardImage } from "./imageUtils.js";
import {
  applyLoadedSettings,
  applyTheme,
  getAllCategories,
  getAllOwners,
  getAllTrips,
  getFilteredOutletProducts,
  getFilteredShoppingItems,
  getItemImageSrc,
  resetDraft,
  resetSessionState,
  revokeDraftPreview,
  revokeEditPreview,
  state,
  syncSettingsDraftFromState,
} from "./state.js";
import {
  clearSignedUrlCache,
  fetchAllPaged,
  getCachedSignedImageUrl,
  getRuntimeConfig,
  getSignedImageUrl,
  getSignedImageUrlsBatch,
  getSupabase,
  saveLocalConfig,
  STORAGE_BUCKET,
} from "./supabaseClient.js";
import { escapeHtml, safeExternalUrl, showToast } from "./utils.js";
import { renderEditMediaRowHtml, renderModals } from "./views/modalsView.js";
import { renderOutletResultsHtml, renderOutletTab } from "./views/outletView.js";
import { renderSettingsTab, renderTagChipsHtml } from "./views/settingsView.js";
import {
  renderDraftTwdHintText,
  renderShoppingComposerMediaHtml,
  renderShoppingResultsHtml,
  renderShoppingSummaryHtml,
  renderShoppingTab,
} from "./views/shoppingView.js";

let urlMetaTimer = null;
let realtimeChannel = null;
let realtimeRefreshTimer = null;
let eventsBound = false;

async function resolveItemImages(items) {
  const paths = [...new Set((items || []).map((i) => i.image_path).filter(Boolean))];
  if (paths.length === 0) return false;
  return getSignedImageUrlsBatch(paths);
}

async function ensureItemImageFresh(item) {
  if (!item?.image_path) return getItemImageSrc(item);
  const cached = getCachedSignedImageUrl(item.image_path);
  if (cached) return cached;
  return (await getSignedImageUrl(item.image_path)) || safeExternalUrl(item.image_url);
}

async function loadAllData({ silent = false } = {}) {
  const supabase = getSupabase();
  if (!supabase || !state.session) return;

  const [settingsRes, itemsRes, outletRes, changesRes] = await Promise.all([
    supabase.from("jp_app_settings").select("value").eq("key", "app_config").maybeSingle(),
    fetchAllPaged(() =>
      supabase
        .from("jp_shopping_items")
        .select("*")
        .order("is_bought", { ascending: true })
        .order("created_at", { ascending: false })
        .order("id", { ascending: true })
    ),
    fetchAllPaged(() =>
      supabase
        .from("jp_outlet_products")
        .select("*")
        .eq("is_active", true)
        .order("brand", { ascending: true })
        .order("sale_price", { ascending: true, nullsFirst: false })
        .order("url_key", { ascending: true })
    ),
    supabase
      .from("jp_outlet_price_changes")
      .select("*")
      .order("recorded_at", { ascending: false })
      .limit(120),
  ]);

  if (settingsRes.data?.value && typeof settingsRes.data.value === "object") {
    applyLoadedSettings(settingsRes.data.value);
  } else {
    applyLoadedSettings(null);
  }

  if (itemsRes.error) {
    if (!silent) showToast(`讀取購物清單失敗：${itemsRes.error.message}`, true);
  } else {
    state.items = itemsRes.data || [];
    await resolveItemImages(state.items);
  }

  if (outletRes.error) {
    if (!silent) showToast(`讀取 Outlet 商品失敗：${outletRes.error.message}`, true);
  } else {
    state.outletProducts = outletRes.data || [];
  }

  if (!changesRes.error) {
    state.outletChanges = changesRes.data || [];
  }
  state.lastSyncAt = Date.now();
}

async function refreshShoppingAndSettingsSilently() {
  const supabase = getSupabase();
  if (!supabase || !state.session) return;

  const [settingsRes, itemsRes] = await Promise.all([
    supabase.from("jp_app_settings").select("value").eq("key", "app_config").maybeSingle(),
    fetchAllPaged(() =>
      supabase
        .from("jp_shopping_items")
        .select("*")
        .order("is_bought", { ascending: true })
        .order("created_at", { ascending: false })
        .order("id", { ascending: true })
    ),
  ]);

  let settingsChanged = false;
  if (settingsRes.data?.value && typeof settingsRes.data.value === "object") {
    const prevJson = JSON.stringify(state.settings);
    applyLoadedSettings(settingsRes.data.value);
    settingsChanged = JSON.stringify(state.settings) !== prevJson;
  }

  if (!itemsRes.error) {
    state.items = itemsRes.data || [];
    await resolveItemImages(state.items);
  }
  state.lastSyncAt = Date.now();

  if (state.activeTab === "shopping") {
    if (settingsChanged) {
      updateShoppingComposerPickers();
    }
    updateShoppingSummary();
    updateShoppingResults();
    updateShoppingFilterSelects();
  } else if (state.activeTab === "outlet") {
    updateOutletResults();
  } else if (state.activeTab === "settings" && !state.settingsDirty && settingsChanged) {
    renderMainShell();
  }
}

function scheduleRealtimeRefresh() {
  clearTimeout(realtimeRefreshTimer);
  realtimeRefreshTimer = setTimeout(() => {
    refreshShoppingAndSettingsSilently().catch(() => {});
  }, 450);
}

function setupRealtime() {
  const supabase = getSupabase();
  if (!supabase || !state.session || realtimeChannel) return;

  realtimeChannel = supabase
    .channel("jp-shopping-sync")
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "jp_shopping_items" },
      () => scheduleRealtimeRefresh()
    )
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "jp_app_settings" },
      () => scheduleRealtimeRefresh()
    )
    .subscribe();
}

function teardownRealtime() {
  clearTimeout(realtimeRefreshTimer);
  realtimeRefreshTimer = null;
  if (realtimeChannel) {
    const supabase = getSupabase();
    supabase?.removeChannel(realtimeChannel).catch(() => {});
    realtimeChannel = null;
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
  await getSignedImageUrl(path);
  return path;
}

async function handleFetchUrlMeta(rawUrl) {
  const cleanUrl = safeExternalUrl(rawUrl);
  if (!cleanUrl || cleanUrl === state.lastFetchedMetaUrl) return;
  const supabase = getSupabase();
  if (!supabase) return;

  state.lastFetchedMetaUrl = cleanUrl;
  state.metaFetching = true;
  updateComposerMediaRow();

  try {
    const { data, error } = await supabase.functions.invoke("fetch-url-meta", {
      body: { url: cleanUrl },
    });
    if (!error && data && data.ok) {
      if (!state.draftTitle.trim() && data.title) {
        state.draftTitle = String(data.title).trim();
        const titleEl = document.getElementById("draft-title");
        if (titleEl && !titleEl.value.trim()) titleEl.value = state.draftTitle;
      }
      if (!state.draftImageFile && !state.draftImageUrl && data.image_url) {
        const safeImg = safeExternalUrl(data.image_url);
        if (safeImg) state.draftImageUrl = safeImg;
      }
      if (!state.draftPriceJpy && typeof data.price_jpy === "number" && data.price_jpy > 0) {
        state.draftPriceJpy = String(data.price_jpy);
        const priceEl = document.getElementById("draft-price");
        if (priceEl && !priceEl.value) priceEl.value = state.draftPriceJpy;
        updateDraftTwdHint();
      }
    }
  } catch {
    // Graceful fallback: user still has the URL saved even if metadata fetch fails.
  } finally {
    state.metaFetching = false;
    updateComposerMediaRow();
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
  syncDraftSubmitBtn();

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
      category: state.draftCategory || state.settings.categories[0] || "其他",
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
    clearComposerInputsDom();
    updateComposerMediaRow();
    updateDraftTwdHint();
    updateShoppingSummary();
    updateShoppingFilterSelects();
    updateShoppingResults();
    showToast("已加入購物清單");
  } catch (err) {
    showToast(`新增失敗：${err.message || err}`, true);
  } finally {
    state.savingDraft = false;
    syncDraftSubmitBtn();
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
  updateShoppingSummary();
  updateShoppingResults();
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
  updateShoppingSummary();
  updateShoppingFilterSelects();
  updateShoppingResults();
  showToast("已刪除商品");
}

async function openEditModal(item) {
  revokeEditPreview();
  state.editingItem = { ...item };
  state.editingDraft = {
    title: item.title || "",
    product_url: item.product_url || "",
    category: item.category || state.settings.categories[0] || "其他",
    owner_name: item.owner_name || "",
    price_jpy: item.price_jpy ?? "",
    quantity: String(item.quantity || 1),
    trip_name: item.trip_name || "",
    note: item.note || "",
  };
  state.editImageFile = null;
  state.editImagePreview = await ensureItemImageFresh(item);
  state.removeEditImage = false;
  renderModalRoot();
}

function closeEditModal() {
  revokeEditPreview();
  state.editingItem = null;
  state.editingDraft = null;
  state.editImageFile = null;
  state.editImagePreview = "";
  state.removeEditImage = false;
  renderModalRoot();
}

async function openItemLightbox(item) {
  const src = await ensureItemImageFresh(item);
  state.lightbox = {
    src,
    title: item.title,
    note: item.note,
    url: item.product_url,
  };
  renderModalRoot();
}

async function handleSaveEdit(e) {
  e.preventDefault();
  const editing = state.editingItem;
  const draft = state.editingDraft;
  if (!editing || !draft) return;
  const supabase = getSupabase();
  if (!supabase) return;

  state.savingEdit = true;
  const submitBtn = document.getElementById("btn-save-edit");
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = "儲存中...";
  }

  let newlyUploadedPath = "";
  try {
    let nextImagePath = editing.image_path || "";
    let nextImageUrl = editing.image_url || "";
    let oldPathToDelete = "";

    if (state.removeEditImage) {
      if (nextImagePath) oldPathToDelete = nextImagePath;
      nextImagePath = "";
      nextImageUrl = "";
    }

    if (state.editImageFile) {
      newlyUploadedPath = await uploadCompressedImage(state.editImageFile);
      if (nextImagePath) oldPathToDelete = nextImagePath;
      nextImagePath = newlyUploadedPath;
      nextImageUrl = "";
    }

    const title = String(draft.title || "").trim() || "未命名商品";
    const productUrl = safeExternalUrl(draft.product_url);
    const category = draft.category || state.settings.categories[0] || "其他";
    const ownerName = String(draft.owner_name || "").trim();
    const rawPrice = String(draft.price_jpy ?? "").trim();
    const parsedPrice = Number(rawPrice);
    const priceJpy =
      rawPrice !== "" && Number.isFinite(parsedPrice) && parsedPrice >= 0
        ? Math.round(parsedPrice)
        : null;
    const quantity = Math.max(1, parseInt(draft.quantity, 10) || 1);
    const tripName = String(draft.trip_name || "").trim() || state.settings.active_trip;
    const note = String(draft.note || "").trim();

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

    if (oldPathToDelete && oldPathToDelete !== nextImagePath) {
      await supabase.storage.from(STORAGE_BUCKET).remove([oldPathToDelete]).catch(() => {});
    }

    state.items = state.items.map((it) => (it.id === editing.id ? data : it));
    closeEditModal();
    updateShoppingSummary();
    updateShoppingFilterSelects();
    updateShoppingResults();
    showToast("已儲存修改");
  } catch (err) {
    if (newlyUploadedPath) {
      await supabase.storage.from(STORAGE_BUCKET).remove([newlyUploadedPath]).catch(() => {});
    }
    showToast(`儲存失敗：${err.message || err}`, true);
  } finally {
    state.savingEdit = false;
    const btn = document.getElementById("btn-save-edit");
    if (btn) {
      btn.disabled = false;
      btn.textContent = "儲存變更";
    }
  }
}

async function handleAddOutletToList(outletUrlKey) {
  const prod = state.outletProducts.find((p) => p.url_key === outletUrlKey);
  if (!prod) return;
  const supabase = getSupabase();
  if (!supabase || !state.session) return;

  state.addingOutletUrl = outletUrlKey;
  updateOutletResults();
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
    updateOutletResults();
  }
}

function getTagGroupArray(group) {
  return group === "categories" ? state.settingsDraftCategories : state.settingsDraftOwners;
}

function setTagGroupArray(group, next) {
  if (group === "categories") state.settingsDraftCategories = next;
  else state.settingsDraftOwners = next;
}

function updateSettingsTagsDom(group) {
  const container = document.getElementById(`tag-chips-${group}`);
  if (container) {
    container.innerHTML = renderTagChipsHtml(group, getTagGroupArray(group));
  }
}

function addTagsToGroup(group, rawText) {
  const additions = parseTagInput(rawText);
  if (additions.length === 0) return false;

  const current = getTagGroupArray(group);
  const merged = [...current];
  let added = 0;
  for (const tag of additions) {
    if (!merged.includes(tag)) {
      merged.push(tag);
      added += 1;
    }
  }
  setTagGroupArray(group, merged);
  if (group === "categories") state.settingsCategoryInput = "";
  else state.settingsOwnerInput = "";

  const inputEl = document.getElementById(`tag-input-${group}`);
  if (inputEl) inputEl.value = "";
  state.settingsDirty = true;
  updateSettingsTagsDom(group);
  return added > 0;
}

function removeTagFromGroup(group, value) {
  const current = getTagGroupArray(group);
  const next = current.filter((t) => t !== value);
  setTagGroupArray(group, next);
  state.settingsDirty = true;
  updateSettingsTagsDom(group);
}

function resetTagGroup(group) {
  if (group === "categories") {
    state.settingsDraftCategories = [...DEFAULT_CATEGORIES];
    state.settingsDirty = true;
    updateSettingsTagsDom("categories");
    showToast("已恢復預設分類（請按「儲存設定」套用）");
  }
}

async function handleSaveSettings(e) {
  e.preventDefault();

  // Flush any pending un-submitted text typed in the tag inputs.
  if (state.settingsOwnerInput.trim()) {
    addTagsToGroup("owners", state.settingsOwnerInput);
  }
  if (state.settingsCategoryInput.trim()) {
    addTagsToGroup("categories", state.settingsCategoryInput);
  }

  const jpyRate = Number(state.settingsDraftRate);
  const activeTrip = state.settingsDraftTrip.trim() || "2026 日本行";
  const owners = [...new Set(state.settingsDraftOwners.map((s) => s.trim()).filter(Boolean))];
  const categories = [...new Set(state.settingsDraftCategories.map((s) => s.trim()).filter(Boolean))];

  if (owners.length === 0) {
    showToast("請至少保留 1 個快速對象標籤", true);
    return;
  }
  if (categories.length === 0) {
    showToast("請至少保留 1 個商品分類標籤", true);
    return;
  }

  const nextSettings = {
    jpy_rate: Number.isFinite(jpyRate) && jpyRate > 0 ? jpyRate : 0.215,
    active_trip: activeTrip,
    owners,
    categories,
  };

  const supabase = getSupabase();
  if (!supabase) return;

  state.savingSettings = true;
  const saveBtn = document.getElementById("btn-save-settings");
  if (saveBtn) {
    saveBtn.disabled = true;
    saveBtn.textContent = "儲存中...";
  }

  try {
    const { error } = await supabase
      .from("jp_app_settings")
      .upsert({ key: "app_config", value: nextSettings });
    if (error) throw error;

    state.settingsDirty = false;
    applyLoadedSettings(nextSettings);
    state.draftTrip = state.settings.active_trip;
    syncSettingsDraftFromState(true);
    showToast("全站設定已更新並同步給旅伴");
    renderMainShell();
  } catch (err) {
    showToast(`儲存設定失敗：${err.message || err}`, true);
  } finally {
    state.savingSettings = false;
    const btn = document.getElementById("btn-save-settings");
    if (btn) {
      btn.disabled = false;
      btn.textContent = "儲存設定";
    }
  }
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

function renderShellHtml() {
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
  `;
}

function syncModalBodyLock() {
  const hasModal = Boolean(state.lightbox || state.editingItem);
  document.body.classList.toggle("modal-open", hasModal);
}

function renderModalRoot() {
  const modalRoot = document.getElementById("modal-root");
  if (!modalRoot) return;
  modalRoot.innerHTML = state.session ? renderModals() : "";
  syncModalBodyLock();
}

function renderMainShell() {
  const shellRoot = document.getElementById("app-shell");
  if (!shellRoot) {
    render();
    return;
  }
  shellRoot.innerHTML = state.session ? renderShellHtml() : renderLoginScreen();
}

function render() {
  const root = document.getElementById("app");
  if (!root) return;
  if (state.loading) {
    root.innerHTML = `<div class="boot-screen"><p>載入日本購物清單中...</p></div>`;
    syncModalBodyLock();
    return;
  }
  root.innerHTML = `
    <div id="app-shell">${state.session ? renderShellHtml() : renderLoginScreen()}</div>
    <div id="modal-root">${state.session ? renderModals() : ""}</div>
  `;
  syncModalBodyLock();
  bindGlobalEventsOnce();
}

function updateShoppingSummary() {
  const el = document.getElementById("shopping-summary");
  if (el) el.innerHTML = renderShoppingSummaryHtml();
}

function updateShoppingResults() {
  const container = document.getElementById("shopping-results");
  if (!container) return;
  container.innerHTML = renderShoppingResultsHtml(getFilteredShoppingItems());
}

function updateShoppingFilterSelects() {
  const catSel = document.getElementById("shop-cat-filter");
  if (catSel) {
    const allCats = getAllCategories();
    catSel.innerHTML = [
      `<option value="all" ${state.shopCategoryFilter === "all" ? "selected" : ""}>全部分類</option>`,
      ...allCats.map(
        (c) => `<option value="${escapeHtml(c)}" ${state.shopCategoryFilter === c ? "selected" : ""}>${escapeHtml(c)}</option>`
      ),
    ].join("");
  }
  const ownerSel = document.getElementById("shop-owner-filter");
  if (ownerSel) {
    const allOwners = getAllOwners();
    ownerSel.innerHTML = [
      `<option value="all" ${state.shopOwnerFilter === "all" ? "selected" : ""}>所有人</option>`,
      ...allOwners.map(
        (o) => `<option value="${escapeHtml(o)}" ${state.shopOwnerFilter === o ? "selected" : ""}>${escapeHtml(o)}</option>`
      ),
    ].join("");
  }
  const tripSel = document.getElementById("shop-trip-filter");
  if (tripSel) {
    const allTrips = getAllTrips();
    tripSel.innerHTML = [
      `<option value="all" ${state.shopTripFilter === "all" ? "selected" : ""}>全部旅程</option>`,
      ...allTrips.map(
        (t) => `<option value="${escapeHtml(t)}" ${state.shopTripFilter === t ? "selected" : ""}>${escapeHtml(t)}</option>`
      ),
    ].join("");
  }
}

function updateShoppingComposerPickers() {
  const catPicker = document.getElementById("composer-category-picker");
  if (catPicker) {
    catPicker.innerHTML = state.settings.categories
      .map(
        (cat) => `
          <button
            type="button"
            class="tag-option"
            data-pick-category="${escapeHtml(cat)}"
            aria-pressed="${state.draftCategory === cat ? "true" : "false"}"
          >${escapeHtml(cat)}</button>
        `
      )
      .join("");
  }
  const ownerPicker = document.getElementById("composer-owner-picker");
  if (ownerPicker) {
    ownerPicker.innerHTML = state.settings.owners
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
      .join("");
  }
}

function updateComposerMediaRow() {
  const el = document.getElementById("composer-media-row");
  if (el) el.innerHTML = renderShoppingComposerMediaHtml();
}

function updateDraftTwdHint() {
  const el = document.getElementById("draft-twd-hint");
  if (el) el.textContent = renderDraftTwdHintText();
}

function syncDraftSubmitBtn() {
  const btn = document.getElementById("btn-save-draft");
  if (!btn) return;
  btn.disabled = state.savingDraft;
  btn.textContent = state.savingDraft ? "儲存中..." : "＋ 加入清單";
}

function clearComposerInputsDom() {
  const ids = ["draft-title", "draft-url", "draft-price", "draft-note"];
  for (const id of ids) {
    const el = document.getElementById(id);
    if (el) el.value = "";
  }
  const qtyEl = document.getElementById("draft-qty");
  if (qtyEl) qtyEl.value = "1";
  const fileEl = document.getElementById("draft-file");
  if (fileEl) fileEl.value = "";
}

function updateEditMediaRow() {
  const el = document.getElementById("edit-media-row");
  if (el) el.innerHTML = renderEditMediaRowHtml();
}

function updateOutletResults() {
  const container = document.getElementById("outlet-results");
  if (!container) return;
  const products = getFilteredOutletProducts();
  container.innerHTML = renderOutletResultsHtml(products);
  const tabBtn = document.getElementById("outlet-products-tab-btn");
  if (tabBtn) tabBtn.textContent = `商品牆 (${products.length})`;
}

async function handleExportZip() {
  const supabase = getSupabase();
  if (!supabase || state.backupBusy) return;
  state.backupBusy = true;
  state.backupStatusText = "準備匯出...";
  renderMainShell();
  try {
    const count = await exportBackupZip(supabase, state.items, state.settings, ({ done, total }) => {
      state.backupStatusText = `匯出中 (${done}/${total})...`;
      const btn = document.getElementById("btn-export-zip");
      if (btn) btn.textContent = state.backupStatusText;
    });
    showToast(`已匯出 ${count} 筆商品與圖片至 ZIP 備份檔`);
  } catch (err) {
    showToast(`匯出失敗：${err.message || err}`, true);
  } finally {
    state.backupBusy = false;
    state.backupStatusText = "";
    renderMainShell();
  }
}

async function handleImportZip(file) {
  if (!file || !state.session || state.backupBusy) return;
  const supabase = getSupabase();
  if (!supabase) return;
  const overrideTrip = document.getElementById("import-trip-override")?.value || "";
  state.backupBusy = true;
  state.backupStatusText = "讀取備份檔...";
  renderMainShell();
  try {
    const count = await importBackupZip(
      supabase,
      file,
      state.session.user.id,
      overrideTrip,
      ({ done, total }) => {
        state.backupStatusText = `還原中 (${done}/${total})...`;
        const lbl = document.querySelector('label[for="input-import-zip"]');
        if (lbl) lbl.textContent = state.backupStatusText;
      }
    );
    state.settingsDirty = false;
    await loadAllData();
    showToast(`已成功還原 ${count} 筆商品與圖片`);
  } catch (err) {
    showToast(`還原失敗：${err.message || err}`, true);
  } finally {
    state.backupBusy = false;
    state.backupStatusText = "";
    renderMainShell();
  }
}

function bindGlobalEventsOnce() {
  if (eventsBound) return;
  const root = document.getElementById("app");
  if (!root) return;
  eventsBound = true;

  root.addEventListener("click", async (e) => {
    const target = e.target.closest("button, [data-action]");
    if (!target) {
      if (e.target.id === "lightbox-backdrop") {
        state.lightbox = null;
        renderModalRoot();
      } else if (e.target.id === "edit-backdrop") {
        closeEditModal();
      }
      return;
    }

    if (target.dataset.tab) {
      if (state.activeTab !== target.dataset.tab) {
        state.activeTab = target.dataset.tab;
        if (state.activeTab === "settings") {
          syncSettingsDraftFromState(false);
        }
        renderMainShell();
      }
      return;
    }

    if (target.id === "btn-toggle-theme") {
      state.theme = state.theme === "dark" ? "light" : "dark";
      applyTheme(state.theme);
      target.textContent = state.session
        ? state.theme === "dark"
          ? "淺色"
          : "深色"
        : state.theme === "dark"
        ? "淺色模式"
        : "深色模式";
      return;
    }

    if (target.id === "btn-refresh-data") {
      state.refreshing = true;
      target.disabled = true;
      target.textContent = "同步中...";
      try {
        await loadAllData();
        showToast("已重新同步最新資料");
      } finally {
        state.refreshing = false;
        renderMainShell();
      }
      return;
    }

    if (target.id === "btn-logout") {
      teardownRealtime();
      const supabase = getSupabase();
      if (supabase) await supabase.auth.signOut();
      clearSignedUrlCache();
      resetSessionState();
      render();
      return;
    }

    if (target.id === "clear-draft-image") {
      revokeDraftPreview();
      state.draftImageFile = null;
      state.draftImagePreview = "";
      state.draftImageUrl = "";
      const fileEl = document.getElementById("draft-file");
      if (fileEl) fileEl.value = "";
      updateComposerMediaRow();
      return;
    }

    if (target.dataset.pickCategory) {
      state.draftCategory = target.dataset.pickCategory;
      document.querySelectorAll("[data-pick-category]").forEach((btn) => {
        btn.setAttribute("aria-pressed", btn.dataset.pickCategory === state.draftCategory ? "true" : "false");
      });
      return;
    }

    if (target.dataset.pickOwner) {
      state.draftOwner = target.dataset.pickOwner;
      document.querySelectorAll("[data-pick-owner]").forEach((btn) => {
        btn.setAttribute("aria-pressed", btn.dataset.pickOwner === state.draftOwner ? "true" : "false");
      });
      return;
    }

    if (target.dataset.outletMode) {
      state.outletMode = target.dataset.outletMode;
      renderMainShell();
      return;
    }

    if (target.dataset.tagRemove) {
      removeTagFromGroup(target.dataset.tagRemove, target.dataset.tagValue);
      return;
    }

    if (target.dataset.tagAdd) {
      const group = target.dataset.tagAdd;
      const inputEl = document.getElementById(`tag-input-${group}`);
      if (inputEl) {
        addTagsToGroup(group, inputEl.value);
        inputEl.focus();
      }
      return;
    }

    if (target.dataset.tagReset) {
      resetTagGroup(target.dataset.tagReset);
      return;
    }

    if (target.id === "btn-export-zip") {
      handleExportZip();
      return;
    }

    if (target.id === "btn-export-csv") {
      exportShoppingCsv(state.items, Number(state.settings.jpy_rate) || 0.215);
      showToast("已下載 CSV 檔案");
      return;
    }

    if (target.id === "close-lightbox") {
      state.lightbox = null;
      renderModalRoot();
      return;
    }

    if (target.id === "close-edit") {
      closeEditModal();
      return;
    }

    if (target.id === "remove-edit-img") {
      revokeEditPreview();
      state.editImageFile = null;
      state.editImagePreview = "";
      state.removeEditImage = true;
      updateEditMediaRow();
      return;
    }

    const action = target.dataset.action;
    if (action === "toggle-bought") {
      handleToggleBought(target.dataset.id);
      return;
    }
    if (action === "delete-item") {
      handleDeleteItem(target.dataset.id);
      return;
    }
    if (action === "edit-item") {
      const item = state.items.find((i) => i.id === target.dataset.id);
      if (item) openEditModal(item);
      return;
    }
    if (action === "lightbox") {
      const item = state.items.find((i) => i.id === target.dataset.id);
      if (item) openItemLightbox(item);
      return;
    }
    if (action === "add-outlet") {
      handleAddOutletToList(target.dataset.urlKey);
      return;
    }
    if (action === "outlet-lightbox") {
      const prod = state.outletProducts.find((p) => p.url_key === target.dataset.urlKey);
      if (!prod) return;
      state.lightbox = {
        src: safeExternalUrl(prod.image_url),
        title: `${prod.brand}｜${prod.name}`,
        note: `${prod.sale_price_str || ""} · ${prod.stock_status}`,
        url: prod.url,
      };
      renderModalRoot();
    }
  });

  root.addEventListener("submit", async (e) => {
    const form = e.target;
    if (form.id === "login-form") {
      e.preventDefault();
      const supabase = getSupabase();
      if (!supabase) return;
      const email = form.querySelector('[name="email"]').value.trim();
      const password = form.querySelector('[name="password"]').value;
      state.authError = "";
      state.authSubmitting = true;
      renderMainShell();
      const { data, error } = await supabase.auth.signInWithPassword({ email, password });
      state.authSubmitting = false;
      if (error) {
        state.authError = "帳號或密碼錯誤，請再試一次。";
        renderMainShell();
        return;
      }
      state.session = data.session;
      await loadAllData();
      setupRealtime();
      render();
      return;
    }

    if (form.id === "config-form") {
      e.preventDefault();
      const url = form.querySelector('[name="url"]').value;
      const anonKey = form.querySelector('[name="anonKey"]').value;
      saveLocalConfig(url, anonKey);
      showToast("已儲存連線設定");
      renderMainShell();
      return;
    }

    if (form.id === "composer-form") {
      handleSaveDraft(e);
      return;
    }

    if (form.id === "edit-form") {
      handleSaveEdit(e);
      return;
    }

    if (form.id === "settings-form") {
      handleSaveSettings(e);
    }
  });

  root.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && e.target.dataset?.tagInput) {
      e.preventDefault();
      addTagsToGroup(e.target.dataset.tagInput, e.target.value);
    }
  });

  root.addEventListener("compositionstart", (e) => {
    if (e.target.id === "shop-search" || e.target.id === "outlet-search") {
      e.target.dataset.composing = "1";
    }
  });

  root.addEventListener("compositionend", (e) => {
    if (e.target.id === "shop-search") {
      delete e.target.dataset.composing;
      state.shopSearch = e.target.value;
      updateShoppingResults();
    } else if (e.target.id === "outlet-search") {
      delete e.target.dataset.composing;
      state.outletSearch = e.target.value;
      updateOutletResults();
    }
  });

  root.addEventListener("input", (e) => {
    const el = e.target;
    if (el.id === "draft-title") {
      state.draftTitle = el.value;
    } else if (el.id === "draft-url") {
      state.draftUrl = el.value;
      clearTimeout(urlMetaTimer);
      const val = el.value.trim();
      if (val.startsWith("http://") || val.startsWith("https://")) {
        urlMetaTimer = setTimeout(() => handleFetchUrlMeta(val), 450);
      }
    } else if (el.id === "draft-price") {
      state.draftPriceJpy = el.value;
      updateDraftTwdHint();
    } else if (el.id === "draft-qty") {
      state.draftQty = el.value;
      updateDraftTwdHint();
    } else if (el.id === "draft-trip") {
      state.draftTrip = el.value;
    } else if (el.id === "draft-note") {
      state.draftNote = el.value;
    } else if (el.id === "shop-search") {
      if (el.dataset.composing === "1" || e.isComposing) return;
      state.shopSearch = el.value;
      updateShoppingResults();
    } else if (el.id === "outlet-search") {
      if (el.dataset.composing === "1" || e.isComposing) return;
      state.outletSearch = el.value;
      updateOutletResults();
    } else if (el.id === "set-rate") {
      state.settingsDraftRate = el.value;
      state.settingsDirty = true;
    } else if (el.id === "set-trip") {
      state.settingsDraftTrip = el.value;
      state.settingsDirty = true;
    } else if (el.dataset?.tagInput === "owners") {
      state.settingsOwnerInput = el.value;
      state.settingsDirty = true;
    } else if (el.dataset?.tagInput === "categories") {
      state.settingsCategoryInput = el.value;
      state.settingsDirty = true;
    } else if (el.closest("#edit-form") && state.editingDraft && el.name) {
      state.editingDraft[el.name] = el.value;
    }
  });

  root.addEventListener("change", (e) => {
    const el = e.target;
    if (el.id === "draft-file") {
      const file = el.files?.[0];
      if (!file) return;
      revokeDraftPreview();
      state.draftImageFile = file;
      state.draftImagePreview = URL.createObjectURL(file);
      updateComposerMediaRow();
    } else if (el.id === "edit-file") {
      const file = el.files?.[0];
      if (!file) return;
      revokeEditPreview();
      state.editImageFile = file;
      state.editImagePreview = URL.createObjectURL(file);
      state.removeEditImage = false;
      updateEditMediaRow();
    } else if (el.id === "input-import-zip") {
      const file = el.files?.[0];
      el.value = "";
      if (file) handleImportZip(file);
    } else if (el.id === "shop-status-filter") {
      state.shopStatusFilter = el.value;
      updateShoppingResults();
    } else if (el.id === "shop-cat-filter") {
      state.shopCategoryFilter = el.value;
      updateShoppingResults();
    } else if (el.id === "shop-owner-filter") {
      state.shopOwnerFilter = el.value;
      updateShoppingResults();
    } else if (el.id === "shop-trip-filter") {
      state.shopTripFilter = el.value;
      updateShoppingResults();
    } else if (el.id === "outlet-brand") {
      state.outletBrand = el.value;
      updateOutletResults();
    } else if (el.id === "outlet-type") {
      state.outletType = el.value;
      updateOutletResults();
    } else if (el.id === "outlet-change-filter") {
      state.outletChangeFilter = el.value;
      updateOutletResults();
    } else if (el.id === "outlet-sort") {
      state.outletSort = el.value;
      updateOutletResults();
    } else if (el.id === "outlet-in-stock") {
      state.outletOnlyInStock = el.checked;
      updateOutletResults();
    } else if (el.closest("#edit-form") && state.editingDraft && el.name) {
      state.editingDraft[el.name] = el.value;
    }
  });

  // <details> toggle does not bubble, so capture phase is required.
  root.addEventListener(
    "toggle",
    (e) => {
      if (e.target.id === "composer-extra") {
        state.draftExtraOpen = Boolean(e.target.open);
      }
    },
    true
  );
}

window.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (state.lightbox) {
    state.lightbox = null;
    renderModalRoot();
  } else if (state.editingItem && !state.savingEdit) {
    closeEditModal();
  }
});

window.addEventListener("paste", (e) => {
  if (!state.session || state.activeTab !== "shopping" || state.editingItem || state.lightbox) return;
  const imgFile = extractClipboardImage(e);
  if (!imgFile) return;
  revokeDraftPreview();
  state.draftImageFile = imgFile;
  state.draftImagePreview = URL.createObjectURL(imgFile);
  showToast("已貼上剪貼簿圖片，按「＋ 加入清單」即可儲存");
  updateComposerMediaRow();
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible" || !state.session) return;
  const stale = Date.now() - state.lastSyncAt > 30_000;
  const hasExpiredImg = state.items.some((i) => i.image_path && !getCachedSignedImageUrl(i.image_path));
  if (stale || hasExpiredImg) {
    refreshShoppingAndSettingsSilently().catch(() => {});
  }
});

async function bootstrap() {
  if (
    "serviceWorker" in navigator &&
    (location.protocol === "https:" ||
      location.hostname === "localhost" ||
      location.hostname === "127.0.0.1")
  ) {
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
    setupRealtime();
  }
  state.loading = false;
  render();

  supabase.auth.onAuthStateChange((_event, session) => {
    const prevId = state.session?.user?.id || null;
    const nextId = session?.user?.id || null;
    state.session = session;
    if (nextId && nextId !== prevId) {
      loadAllData().then(() => {
        setupRealtime();
        render();
      });
    } else if (!nextId && prevId) {
      teardownRealtime();
      clearSignedUrlCache();
      resetSessionState();
      render();
    }
  });
}

bootstrap();
