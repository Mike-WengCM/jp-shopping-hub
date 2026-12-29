import { exportBackupZip, exportShoppingCsv, importBackupZip } from "./backup.js";
import { DEFAULT_CATEGORIES, parseTagInput } from "./constants.js";
import {
  blobToBase64,
  compressImageFile,
  compressImageForAnalysis,
  extractClipboardImage,
  extractDroppedImage,
  readImageFromClipboard,
} from "./imageUtils.js";
import {
  applyLoadedOutletPromosRow,
  applyLoadedSettings,
  applyTheme,
  canEditItemPrivacy,
  countActiveOutletChangesSecondaryFilters,
  countActiveOutletSecondaryFilters,
  countActiveShoppingSecondaryFilters,
  createEmptyAutoFilledMeta,
  getAllCategories,
  getAllOwners,
  getAllTrips,
  getFilteredOutletChanges,
  getFilteredOutletProducts,
  getFilteredShoppingItems,
  getItemImageSrc,
  getOutletChangeCurrentStatus,
  getOutletProductByUrl,
  hasActiveOutletChangesFilter,
  hasActiveOutletFilter,
  hasActiveShoppingFilter,
  loadOfflineCache,
  resetDraft,
  resetSessionState,
  revokeDraftPreview,
  revokeEditPreview,
  saveDefaultOwner,
  saveOfflineCache,
  setBoughtSectionCollapsed,
  setPrivacyAutoHide,
  sortShoppingItemsList,
  state,
  syncSettingsDraftFromState,
} from "./state.js";
import {
  clearOfflineImageCache,
  clearSignedUrlCache,
  fetchAllPaged,
  forgetSignedImageUrl,
  getCachedSignedImageUrl,
  getRuntimeConfig,
  getSignedImageUrl,
  getSignedImageUrlsBatch,
  getSupabase,
  saveLocalConfig,
  STORAGE_BUCKET,
} from "./supabaseClient.js";
import {
  escapeHtml,
  extractShareTextAndUrl,
  formatJpy,
  formatTaipeiShortDateTime,
  safeExternalUrl,
  showToast,
} from "./utils.js";
import { renderEditMediaRowHtml, renderModals } from "./views/modalsView.js";
import {
  renderOutletChangesResultsHtml,
  renderOutletPromoBannerHtml,
  renderOutletResultsHtml,
  renderOutletTab,
} from "./views/outletView.js";
import { renderSettingsTab, renderTagChipsHtml } from "./views/settingsView.js";
import {
  renderComposerDupWarningHtml,
  renderDraftTwdHintText,
  renderOwnerBreakdownHtml,
  renderShoppingComposerMediaHtml,
  renderShoppingResultsHtml,
  renderShoppingSummaryHtml,
  renderShoppingTab,
} from "./views/shoppingView.js";

let urlMetaTimer = null;
let outletSearchTimer = null;
let outletChangesSearchTimer = null;
let realtimeChannel = null;
let realtimeRefreshTimer = null;
let editDeleteTimer = null;
let lastHiddenAt = 0;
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

function mergeFetchedItemsWithInFlight(fetchedItems) {
  const incoming = Array.isArray(fetchedItems) ? fetchedItems : [];
  if (state.inFlightItemIds.size === 0) return sortShoppingItemsList(incoming);
  const localById = new Map(state.items.map((it) => [it.id, it]));
  const merged = incoming.map((row) => {
    if (!state.inFlightItemIds.has(row.id)) return row;
    const local = localById.get(row.id);
    if (!local) return row;
    return {
      ...row,
      is_bought: local.is_bought,
      bought_at: local.bought_at,
      quantity: local.quantity,
    };
  });
  return sortShoppingItemsList(merged);
}

async function loadAllData({ silent = false, includeOutlet = true } = {}) {
  const supabase = getSupabase();
  if (!supabase || !state.session) return;
  const seq = ++state.loadAllSeq;

  try {
    if (state.isOffline) {
      throw new Error("Offline");
    }
    const shouldFetchOutlet =
      includeOutlet ||
      state.outletProducts.length === 0 ||
      Date.now() - state.lastOutletSyncAt > 5 * 60_000;

    const tasks = [
      supabase
        .from("jp_app_settings")
        .select("key,value")
        .in("key", ["app_config", "outlet_promos_mk", "outlet_promos_coach"]),
      fetchAllPaged(() =>
        supabase
          .from("jp_shopping_items")
          .select("*")
          .order("is_bought", { ascending: true })
          .order("created_at", { ascending: false })
          .order("id", { ascending: true })
      ),
    ];
    if (shouldFetchOutlet) {
      tasks.push(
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
          .limit(300)
      );
    }

    const [settingsRes, itemsRes, outletRes = null, changesRes = null] = await Promise.all(tasks);
    if (seq !== state.loadAllSeq) return;

    if (itemsRes.error && settingsRes.error && (!outletRes || outletRes.error)) {
      throw itemsRes.error;
    }

    if (!settingsRes.error && Array.isArray(settingsRes.data)) {
      const appCfgRow = settingsRes.data.find((r) => r.key === "app_config");
      applyLoadedSettings(appCfgRow?.value && typeof appCfgRow.value === "object" ? appCfgRow.value : null);
      for (const row of settingsRes.data) {
        if (row.key === "outlet_promos_mk" || row.key === "outlet_promos_coach") {
          applyLoadedOutletPromosRow(row.key, row.value);
        }
      }
    } else if (settingsRes.data?.value && typeof settingsRes.data.value === "object") {
      applyLoadedSettings(settingsRes.data.value);
    } else {
      applyLoadedSettings(null);
    }

    if (itemsRes.error) {
      if (!silent) showToast(`讀取購物清單失敗：${itemsRes.error.message}`, true);
    } else {
      state.items = mergeFetchedItemsWithInFlight(itemsRes.data || []);
      await resolveItemImages(state.items);
      if (seq !== state.loadAllSeq) return;
    }

    if (outletRes) {
      if (outletRes.error) {
        if (!silent) showToast(`讀取 Outlet 商品失敗：${outletRes.error.message}`, true);
      } else {
        state.outletProducts = outletRes.data || [];
        state.lastOutletSyncAt = Date.now();
      }
    }

    if (changesRes) {
      if (changesRes.error) {
        if (!silent) showToast(`讀取價格異動失敗：${changesRes.error.message}`, true);
      } else {
        state.outletChanges = changesRes.data || [];
      }
    }
    state.usingOfflineCache = false;
    state.lastSyncAt = Date.now();
    saveOfflineCache(state.session.user.id);
  } catch (err) {
    if (seq !== state.loadAllSeq) return;
    const cached = loadOfflineCache(state.session?.user?.id);
    if (cached) {
      if (cached.settings) applyLoadedSettings(cached.settings);
      state.items = mergeFetchedItemsWithInFlight(Array.isArray(cached.items) ? cached.items : []);
      state.outletProducts = Array.isArray(cached.outletProducts) ? cached.outletProducts : [];
      state.outletChanges = Array.isArray(cached.outletChanges) ? cached.outletChanges : [];
      if (cached.outletPromos && typeof cached.outletPromos === "object") {
        state.outletPromos = {
          mk: cached.outletPromos.mk || null,
          coach: cached.outletPromos.coach || null,
        };
      }
      state.usingOfflineCache = true;
      if (!silent) showToast("目前無法連線，已載入離線快取資料（唯讀）", true);
    } else if (!silent) {
      showToast(`讀取資料失敗：${err?.message || err}`, true);
    }
  }
}

async function refreshOutletSilently() {
  const supabase = getSupabase();
  if (!supabase || !state.session || state.isOffline) return;
  try {
    const [outletRes, changesRes, promosRes] = await Promise.all([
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
        .limit(300),
      supabase
        .from("jp_app_settings")
        .select("key,value")
        .in("key", ["outlet_promos_mk", "outlet_promos_coach"]),
    ]);
    if (!outletRes.error) {
      state.outletProducts = outletRes.data || [];
      state.lastOutletSyncAt = Date.now();
    }
    if (!changesRes.error) {
      state.outletChanges = changesRes.data || [];
    }
    if (!promosRes.error && Array.isArray(promosRes.data)) {
      const seenKeys = new Set();
      for (const row of promosRes.data) {
        if (row.key === "outlet_promos_mk" || row.key === "outlet_promos_coach") {
          seenKeys.add(row.key);
          applyLoadedOutletPromosRow(row.key, row.value);
        }
      }
      for (const k of ["outlet_promos_mk", "outlet_promos_coach"]) {
        if (!seenKeys.has(k)) applyLoadedOutletPromosRow(k, null);
      }
    }
    saveOfflineCache(state.session.user.id);
    if (state.activeTab === "outlet") {
      renderMainShell();
    }
  } catch {
    // Ignore transient background refresh errors.
  }
}

async function refreshShoppingAndSettingsSilently() {
  const supabase = getSupabase();
  if (!supabase || !state.session || state.isOffline) return;
  const seq = state.loadAllSeq;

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
  if (seq !== state.loadAllSeq) return;

  let settingsChanged = false;
  if (settingsRes.data?.value && typeof settingsRes.data.value === "object") {
    const prevJson = JSON.stringify(state.settings);
    applyLoadedSettings(settingsRes.data.value);
    settingsChanged = JSON.stringify(state.settings) !== prevJson;
  }

  if (!itemsRes.error) {
    state.items = mergeFetchedItemsWithInFlight(itemsRes.data || []);
    await resolveItemImages(state.items);
    if (seq !== state.loadAllSeq) return;
  }
  state.usingOfflineCache = false;
  state.lastSyncAt = Date.now();
  saveOfflineCache(state.session.user.id);

  if (state.activeTab === "shopping") {
    if (settingsChanged) {
      updateShoppingComposerPickers();
    }
    updateShoppingSummary();
    updateShoppingFilterSelects();
    updateShoppingResults();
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

async function applyRealtimeItemChange(payload) {
  const evt = payload?.eventType;
  const currentUserId = state.session?.user?.id || "";
  if (evt === "INSERT" && payload.new?.id) {
    const incoming = payload.new;
    if (incoming.is_private && incoming.created_by !== currentUserId) return;
    if (state.items.some((i) => i.id === incoming.id)) return;
    if (incoming.image_path && !getCachedSignedImageUrl(incoming.image_path)) {
      await getSignedImageUrl(incoming.image_path);
    }
    state.items = sortShoppingItemsList([incoming, ...state.items]);
  } else if (evt === "UPDATE" && payload.new?.id) {
    const updated = payload.new;
    if (updated.is_private && updated.created_by !== currentUserId) {
      state.items = state.items.filter((i) => i.id !== updated.id);
    } else {
      if (updated.image_path && !getCachedSignedImageUrl(updated.image_path)) {
        await getSignedImageUrl(updated.image_path);
      }
      const exists = state.items.some((i) => i.id === updated.id);
      state.items = sortShoppingItemsList(
        exists ? state.items.map((i) => (i.id === updated.id ? updated : i)) : [updated, ...state.items]
      );
    }
  } else if (evt === "DELETE" && payload.old?.id) {
    const oldId = payload.old.id;
    state.items = state.items.filter((i) => i.id !== oldId);
    if (state.lightbox?.isShoppingItem && state.lightbox.id === oldId) {
      closeLightboxModal();
      showToast("此商品已被刪除");
    }
  } else {
    scheduleRealtimeRefresh();
    return;
  }

  state.lastSyncAt = Date.now();
  saveOfflineCache(state.session?.user?.id);
  if (state.activeTab === "shopping") {
    updateShoppingSummary();
    updateShoppingFilterSelects();
    updateShoppingResults();
  } else if (state.activeTab === "outlet") {
    updateOutletResults();
  }
}

function applyRealtimeSettingsChange(payload) {
  const row = payload?.new;
  if (row?.key === "outlet_promos_mk" || row?.key === "outlet_promos_coach") {
    const changed = applyLoadedOutletPromosRow(row.key, row.value);
    state.lastSyncAt = Date.now();
    saveOfflineCache(state.session?.user?.id);
    if (changed && state.activeTab === "outlet") {
      const slot = document.getElementById("outlet-promo-banner-slot");
      if (slot) slot.innerHTML = renderOutletPromoBannerHtml();
    }
    return;
  }
  if (row?.key !== "app_config" || !row?.value || typeof row.value !== "object") {
    scheduleRealtimeRefresh();
    return;
  }
  const prevJson = JSON.stringify(state.settings);
  applyLoadedSettings(row.value);
  const changed = JSON.stringify(state.settings) !== prevJson;
  state.lastSyncAt = Date.now();
  saveOfflineCache(state.session?.user?.id);
  if (!changed) return;

  if (state.activeTab === "shopping") {
    updateShoppingComposerPickers();
    updateShoppingSummary();
    updateShoppingFilterSelects();
    updateShoppingResults();
  } else if (state.activeTab === "outlet") {
    updateOutletResults();
  } else if (state.activeTab === "settings" && !state.settingsDirty) {
    renderMainShell();
  }
}

function setupRealtime() {
  const supabase = getSupabase();
  if (!supabase || !state.session || realtimeChannel) return;

  realtimeChannel = supabase
    .channel("jp-shopping-sync")
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "jp_shopping_items" },
      (payload) => {
        applyRealtimeItemChange(payload).catch(() => scheduleRealtimeRefresh());
      }
    )
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "jp_app_settings" },
      (payload) => {
        applyRealtimeSettingsChange(payload);
      }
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

function formatPrivacyDbError(err) {
  const msg = String(err?.message || err || "");
  if (msg.includes("is_private") || msg.includes("schema cache")) {
    return "資料庫尚未新增 is_private 欄位，請先至 Supabase SQL Editor 執行最新 schema.sql";
  }
  return msg;
}

async function uploadCompressedImage(file, { isPrivate = false } = {}) {
  const supabase = getSupabase();
  const userId = state.session?.user?.id;
  if (!supabase || !userId) throw new Error("尚未登入");
  const { blob, ext, contentType } = await compressImageFile(file);
  const prefix = isPrivate ? `private/${userId}` : userId;
  const path = `${prefix}/${crypto.randomUUID()}.${ext}`;
  const { error } = await supabase.storage
    .from(STORAGE_BUCKET)
    .upload(path, blob, { contentType, upsert: false });
  if (error) throw error;
  await getSignedImageUrl(path);
  return path;
}

async function moveStorageImageForPrivacy(currentPath, targetIsPrivate) {
  const supabase = getSupabase();
  const userId = state.session?.user?.id;
  if (!supabase || !userId || !currentPath) return currentPath;
  const currentlyPrivate = currentPath.startsWith("private/");
  if (currentlyPrivate === Boolean(targetIsPrivate)) return currentPath;

  const fileName = currentPath.split("/").pop();
  if (!fileName) return currentPath;
  const nextPath = targetIsPrivate ? `private/${userId}/${fileName}` : `${userId}/${fileName}`;

  const { error: moveErr } = await supabase.storage
    .from(STORAGE_BUCKET)
    .move(currentPath, nextPath);
  if (!moveErr) {
    await getSignedImageUrl(nextPath);
    return nextPath;
  }

  // Fallback: copy via download + upload + remove if move fails.
  const { data: blob, error: dlErr } = await supabase.storage
    .from(STORAGE_BUCKET)
    .download(currentPath);
  if (dlErr || !blob) throw moveErr || dlErr;
  const { error: upErr } = await supabase.storage
    .from(STORAGE_BUCKET)
    .upload(nextPath, blob, { contentType: blob.type || "image/webp", upsert: false });
  if (upErr) throw upErr;
  await supabase.storage.from(STORAGE_BUCKET).remove([currentPath]).catch(() => {});
  await getSignedImageUrl(nextPath);
  return nextPath;
}

function guardOnline() {
  if (state.isOffline) {
    showToast("目前為離線狀態，恢復連線後才能新增或修改資料", true);
    return false;
  }
  return true;
}

function syncDraftRefetchBtn() {
  const btn = document.getElementById("btn-refetch-meta");
  if (!btn) return;
  btn.disabled = state.metaFetching || !safeExternalUrl(state.draftUrl);
  btn.textContent = state.metaFetching ? "讀取中" : "重抓";
}

function syncEditFetchBtn() {
  const btn = document.getElementById("btn-edit-fetch-meta");
  if (!btn) return;
  btn.disabled = state.editMetaFetching || !safeExternalUrl(state.editingDraft?.product_url);
  btn.textContent = state.editMetaFetching ? "讀取中" : "讀取";
}

function canAutoFillField(
  currentVal,
  trackedVal,
  trackedSource,
  incomingSource,
  { allowUpgradeFrom = [] } = {}
) {
  if (!currentVal) return true;
  if (!trackedVal || currentVal !== trackedVal) return false;
  return trackedSource === incomingSource || allowUpgradeFrom.includes(trackedSource);
}

function shouldAdoptResolvedUrl(originalUrl, resolvedUrl) {
  const cleanResolved = safeExternalUrl(resolvedUrl);
  if (!cleanResolved || cleanResolved === originalUrl) return "";
  try {
    const u = new URL(cleanResolved);
    // Avoid overwriting a product link with login/error redirects.
    if (/\/(login|signin|sign-in|sign_in|ap\/signin|auth|error)\b/i.test(u.pathname)) {
      return "";
    }
    return cleanResolved;
  } catch {
    return "";
  }
}

function getEdgeFunctionHttpStatus(error) {
  const status = Number(error?.context?.status);
  return Number.isFinite(status) && status > 0 ? status : 0;
}

function formatMetaFetchError(data, error) {
  if (error) {
    const status = getEdgeFunctionHttpStatus(error);
    if (status === 401) return "登入狀態已失效，請重新登入後再試";
    if (status === 404) return "尚未部署 fetch-url-meta 函式，無法自動讀取網址";
    if (status >= 500) return `網址讀取服務異常（HTTP ${status}），請稍後重試`;
    return "無法連線至網址讀取服務，可按「重抓」或手動填寫";
  }
  if (data?.message) return String(data.message);
  return "無法自動讀取該網頁資訊，可按「重抓」或手動填寫";
}

function formatImageAnalyzeError(data, error, { auto = false } = {}) {
  if (error) {
    const status = getEdgeFunctionHttpStatus(error);
    if (status === 401) return "登入狀態已失效，請重新登入後再試";
    if (status === 404) return auto ? "" : "尚未部署 analyze-product-image 函式";
    if (status >= 500) return `AI 辨識服務異常（HTTP ${status}），請稍後重試`;
    return "連線 AI 辨識服務失敗，可稍後重試或手動填寫";
  }
  if (data?.error_code === "not_configured") {
    return auto ? "" : "尚未設定 GEMINI_API_KEY，無法使用 AI 辨識";
  }
  return String(data?.message || "未辨識出可用商品資訊，可手動填寫");
}

function clearStaleAutoFilledDraftFields() {
  const isUrlSourced = (src) => src === "url" || src === "share";
  if (
    isUrlSourced(state.autoFilledMeta.titleSource) &&
    state.autoFilledMeta.title &&
    state.draftTitle.trim() === state.autoFilledMeta.title
  ) {
    state.draftTitle = "";
    const titleEl = document.getElementById("draft-title");
    if (titleEl && titleEl.value.trim() === state.autoFilledMeta.title) titleEl.value = "";
    state.autoFilledMeta.title = "";
    state.autoFilledMeta.titleSource = "";
  }
  if (
    !state.draftImageFile &&
    isUrlSourced(state.autoFilledMeta.imageSource) &&
    state.autoFilledMeta.imageUrl &&
    state.draftImageUrl === state.autoFilledMeta.imageUrl
  ) {
    state.draftImageUrl = "";
    state.autoFilledMeta.imageUrl = "";
    state.autoFilledMeta.imageSource = "";
  }
  if (
    isUrlSourced(state.autoFilledMeta.priceSource) &&
    state.autoFilledMeta.priceJpy &&
    state.draftPriceJpy.trim() === state.autoFilledMeta.priceJpy
  ) {
    state.draftPriceJpy = "";
    const priceEl = document.getElementById("draft-price");
    if (priceEl && priceEl.value.trim() === state.autoFilledMeta.priceJpy) priceEl.value = "";
    state.autoFilledMeta.priceJpy = "";
    state.autoFilledMeta.priceSource = "";
    updateDraftTwdHint();
  }
}

async function handleFetchUrlMeta(rawUrl, { force = false } = {}) {
  const cleanUrl = safeExternalUrl(rawUrl);
  if (!cleanUrl || (!force && cleanUrl === state.lastFetchedMetaUrl)) return;
  if (state.isOffline) return;
  const supabase = getSupabase();
  if (!supabase) return;

  const urlChanged = Boolean(state.lastFetchedMetaUrl && cleanUrl !== state.lastFetchedMetaUrl);
  const reqSeq = ++state.metaRequestSeq;
  state.lastFetchedMetaUrl = cleanUrl;
  state.metaFetching = true;
  state.metaStatusText = "";
  state.metaStatusIsError = false;
  updateComposerMediaRow();
  syncDraftRefetchBtn();

  try {
    const { data, error } = await supabase.functions.invoke("fetch-url-meta", {
      body: { url: cleanUrl },
    });
    if (reqSeq !== state.metaRequestSeq || safeExternalUrl(state.draftUrl) !== cleanUrl) {
      return;
    }

    const canReplaceTitle = canAutoFillField(
      state.draftTitle.trim(),
      state.autoFilledMeta.title,
      state.autoFilledMeta.titleSource,
      "url",
      { allowUpgradeFrom: ["share"] }
    );
    const canReplaceImage =
      !state.draftImageFile &&
      canAutoFillField(
        state.draftImageUrl,
        state.autoFilledMeta.imageUrl,
        state.autoFilledMeta.imageSource,
        "url",
        { allowUpgradeFrom: ["share"] }
      );
    const canReplacePrice = canAutoFillField(
      state.draftPriceJpy.trim(),
      state.autoFilledMeta.priceJpy,
      state.autoFilledMeta.priceSource,
      "url",
      { allowUpgradeFrom: ["share"] }
    );

    if (!error && data && data.ok) {
      const filled = [];
      const expandedUrl = shouldAdoptResolvedUrl(cleanUrl, data.resolved_url);
      if (expandedUrl) {
        state.draftUrl = expandedUrl;
        state.lastFetchedMetaUrl = expandedUrl;
        const urlEl = document.getElementById("draft-url");
        if (urlEl) urlEl.value = expandedUrl;
        filled.push("已展開短網址");
      }

      if (canReplaceTitle) {
        const nextTitle = String(data.title || "").trim();
        if (nextTitle) {
          state.draftTitle = nextTitle;
          state.autoFilledMeta.title = nextTitle;
          state.autoFilledMeta.titleSource = "url";
          const titleEl = document.getElementById("draft-title");
          if (titleEl) titleEl.value = nextTitle;
          filled.push("標題");
        } else if (urlChanged && state.autoFilledMeta.titleSource === "url") {
          state.draftTitle = "";
          state.autoFilledMeta.title = "";
          state.autoFilledMeta.titleSource = "";
          const titleEl = document.getElementById("draft-title");
          if (titleEl) titleEl.value = "";
        }
      }
      if (canReplaceImage) {
        const safeImg = safeExternalUrl(data.image_url);
        if (safeImg) {
          state.draftImageUrl = safeImg;
          state.autoFilledMeta.imageUrl = safeImg;
          state.autoFilledMeta.imageSource = "url";
          filled.push("封面圖");
        } else if (urlChanged && state.autoFilledMeta.imageSource === "url") {
          state.draftImageUrl = "";
          state.autoFilledMeta.imageUrl = "";
          state.autoFilledMeta.imageSource = "";
        }
      }
      if (canReplacePrice) {
        if (typeof data.price_jpy === "number" && data.price_jpy > 0) {
          const nextPrice = String(data.price_jpy);
          state.draftPriceJpy = nextPrice;
          state.autoFilledMeta.priceJpy = nextPrice;
          state.autoFilledMeta.priceSource = "url";
          const priceEl = document.getElementById("draft-price");
          if (priceEl) priceEl.value = nextPrice;
          updateDraftTwdHint();
          filled.push(`日幣 ¥${data.price_jpy.toLocaleString("en-US")}`);
        } else if (urlChanged && state.autoFilledMeta.priceSource === "url") {
          state.draftPriceJpy = "";
          state.autoFilledMeta.priceJpy = "";
          state.autoFilledMeta.priceSource = "";
          const priceEl = document.getElementById("draft-price");
          if (priceEl) priceEl.value = "";
          updateDraftTwdHint();
        }
      }
      const httpImgHint =
        data.image_insecure && state.draftImageUrl.startsWith("http://")
          ? "（封面圖為 http，可能被瀏覽器擋下）"
          : "";
      state.metaStatusText = filled.length
        ? `已帶入：${filled.join("、")}${httpImgHint}`
        : `已讀取網頁，但未偵測到可自動帶入的標題或圖片${httpImgHint}`;
      state.metaStatusIsError = false;
      updateComposerDupWarning();
    } else {
      if (urlChanged) clearStaleAutoFilledDraftFields();
      if (data && (data.error_code === "http_error" || data.error_code === "no_metadata")) {
        const expandedUrl = shouldAdoptResolvedUrl(cleanUrl, data.resolved_url);
        if (expandedUrl) {
          state.draftUrl = expandedUrl;
          state.lastFetchedMetaUrl = expandedUrl;
          const urlEl = document.getElementById("draft-url");
          if (urlEl) urlEl.value = expandedUrl;
          updateComposerDupWarning();
        }
      }
      state.metaStatusText = formatMetaFetchError(data, error);
      state.metaStatusIsError = true;
    }
  } catch {
    if (reqSeq === state.metaRequestSeq) {
      if (urlChanged) clearStaleAutoFilledDraftFields();
      state.metaStatusText = "讀取網址失敗，仍可直接儲存網址";
      state.metaStatusIsError = true;
    }
  } finally {
    if (reqSeq === state.metaRequestSeq) {
      state.metaFetching = false;
      updateComposerMediaRow();
      syncDraftRefetchBtn();
    }
  }
}

async function handleEditFetchMeta() {
  if (!guardOnline()) return;
  const draft = state.editingDraft;
  const editing = state.editingItem;
  if (!draft || !editing) return;
  const editingId = editing.id;
  const { url: extractedUrl, titleHint } = extractShareTextAndUrl(draft.product_url);
  const cleanUrl = extractedUrl || safeExternalUrl(draft.product_url);
  if (!cleanUrl) {
    showToast("請先輸入有效的 http(s) 商品網址", true);
    return;
  }
  if (extractedUrl && extractedUrl !== draft.product_url) {
    draft.product_url = extractedUrl;
    const urlInput = document.getElementById("edit-url");
    if (urlInput) urlInput.value = extractedUrl;
    if (!draft.title.trim() && titleHint) {
      draft.title = titleHint;
      state.editAutoFilledMeta.title = titleHint;
      state.editAutoFilledMeta.titleSource = "share";
      const titleInput = document.getElementById("edit-title");
      if (titleInput) titleInput.value = titleHint;
    }
  }

  const supabase = getSupabase();
  if (!supabase) return;

  const urlChangedFromOriginal = safeExternalUrl(editing.product_url) !== cleanUrl;
  const reqSeq = ++state.editMetaRequestSeq;
  state.editMetaFetching = true;
  syncEditFetchBtn();
  try {
    const { data, error } = await supabase.functions.invoke("fetch-url-meta", {
      body: { url: cleanUrl },
    });
    if (
      reqSeq !== state.editMetaRequestSeq ||
      !state.editingDraft ||
      !state.editingItem ||
      state.editingItem.id !== editingId
    ) {
      return;
    }
    if (!error && data && data.ok) {
      const filled = [];
      const expandedUrl = shouldAdoptResolvedUrl(cleanUrl, data.resolved_url);
      if (expandedUrl && safeExternalUrl(draft.product_url) === cleanUrl) {
        draft.product_url = expandedUrl;
        const urlInput = document.getElementById("edit-url");
        if (urlInput) urlInput.value = expandedUrl;
        filled.push("已展開短網址");
      }

      const curTitle = String(draft.title || "").trim();
      const canReplaceTitle =
        canAutoFillField(
          curTitle,
          state.editAutoFilledMeta.title,
          state.editAutoFilledMeta.titleSource,
          "url",
          { allowUpgradeFrom: ["share"] }
        ) ||
        (urlChangedFromOriginal && curTitle === String(editing.title || "").trim());
      if (canReplaceTitle && data.title) {
        draft.title = String(data.title).trim();
        state.editAutoFilledMeta.title = draft.title;
        state.editAutoFilledMeta.titleSource = "url";
        const titleInput = document.getElementById("edit-title");
        if (titleInput) titleInput.value = draft.title;
        filled.push("標題");
      }

      const curPrice = String(draft.price_jpy ?? "").trim();
      const canReplacePrice =
        canAutoFillField(
          curPrice,
          state.editAutoFilledMeta.priceJpy,
          state.editAutoFilledMeta.priceSource,
          "url",
          { allowUpgradeFrom: ["share"] }
        ) ||
        (urlChangedFromOriginal && curPrice === String(editing.price_jpy ?? "").trim());
      if (canReplacePrice && typeof data.price_jpy === "number" && data.price_jpy > 0) {
        draft.price_jpy = String(data.price_jpy);
        state.editAutoFilledMeta.priceJpy = draft.price_jpy;
        state.editAutoFilledMeta.priceSource = "url";
        const priceInput = document.getElementById("edit-price");
        if (priceInput) priceInput.value = draft.price_jpy;
        filled.push(`日幣 ¥${data.price_jpy.toLocaleString("en-US")}`);
      }

      const canReplaceImage =
        !state.editImageFile &&
        (!state.editImagePreview ||
          state.removeEditImage ||
          canAutoFillField(
            state.editImagePreview,
            state.editAutoFilledMeta.imageUrl,
            state.editAutoFilledMeta.imageSource,
            "url",
            { allowUpgradeFrom: ["share"] }
          ) ||
          (urlChangedFromOriginal &&
            !editing.image_path &&
            state.editImagePreview === safeExternalUrl(editing.image_url)));
      if (canReplaceImage && data.image_url) {
        const safeImg = safeExternalUrl(data.image_url);
        if (safeImg) {
          state.editImageFile = null;
          state.editImagePreview = safeImg;
          state.editImageUrl = safeImg;
          state.editAutoFilledMeta.imageUrl = safeImg;
          state.editAutoFilledMeta.imageSource = "url";
          state.removeEditImage = false;
          updateEditMediaRow();
          filled.push("封面圖");
        }
      }
      const httpImgHint =
        data.image_insecure && state.editImageUrl.startsWith("http://")
          ? "（封面圖為 http，可能被擋下）"
          : "";
      showToast(
        filled.length
          ? `已帶入：${filled.join("、")}${httpImgHint}`
          : "已讀取網頁（現有欄位皆已有內容）"
      );
    } else {
      showToast(formatMetaFetchError(data, error), true);
    }
  } catch {
    if (reqSeq === state.editMetaRequestSeq && state.editingItem?.id === editingId) {
      showToast("讀取網址時發生錯誤", true);
    }
  } finally {
    if (reqSeq === state.editMetaRequestSeq) {
      state.editMetaFetching = false;
      syncEditFetchBtn();
    }
  }
}

async function handleSaveDraft(e) {
  e.preventDefault();
  if (!guardOnline()) return;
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

  let uploadedPath = "";
  try {
    const isPrivate = Boolean(state.draftPrivate);
    let imagePath = "";
    if (state.draftImageFile) {
      imagePath = await uploadCompressedImage(state.draftImageFile, { isPrivate });
      uploadedPath = imagePath;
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
    if (isPrivate) {
      payload.is_private = true;
    }

    const { data, error } = await supabase
      .from("jp_shopping_items")
      .insert(payload)
      .select()
      .single();
    if (error) throw error;

    state.items = sortShoppingItemsList([data, ...state.items]);
    saveOfflineCache(state.session.user.id);
    resetDraft();
    clearComposerInputsDom();
    syncDraftRefetchBtn();
    updateComposerMediaRow();
    updateComposerDupWarning();
    updateDraftTwdHint();
    syncComposerDraftBadge();
    updateShoppingSummary();
    updateShoppingFilterSelects();
    updateShoppingResults();
    if (isPrivate && !state.privateRevealed) {
      showToast("已加入購物清單（🔒 目前為防窺隱藏狀態，點「防窺隱藏中」即可查看）");
    } else {
      showToast(isPrivate ? "已加入購物清單（🔒 僅自己可見）" : "已加入購物清單");
    }
  } catch (err) {
    if (uploadedPath) {
      await supabase.storage.from(STORAGE_BUCKET).remove([uploadedPath]).catch(() => {});
    }
    showToast(`新增失敗：${formatPrivacyDbError(err)}`, true);
  } finally {
    state.savingDraft = false;
    syncDraftSubmitBtn();
  }
}

async function handleToggleBought(itemId) {
  if (!guardOnline() || state.inFlightItemIds.has(itemId)) return;
  const item = state.items.find((i) => i.id === itemId);
  if (!item) return;
  const supabase = getSupabase();
  if (!supabase) return;

  const prevBought = item.is_bought;
  const prevBoughtAt = item.bought_at;
  const nextBought = !prevBought;
  const boughtAt = nextBought ? new Date().toISOString() : null;

  state.inFlightItemIds.add(itemId);
  item.is_bought = nextBought;
  item.bought_at = boughtAt;
  if (state.lightbox?.isShoppingItem && state.lightbox.id === itemId) {
    state.lightbox.isBought = nextBought;
    renderModalRoot();
  }
  state.items = sortShoppingItemsList(state.items);
  updateShoppingSummary();
  updateShoppingResults();

  try {
    const { error } = await supabase
      .from("jp_shopping_items")
      .update({ is_bought: nextBought, bought_at: boughtAt })
      .eq("id", itemId);
    if (error) throw error;
    saveOfflineCache(state.session?.user?.id);
  } catch (err) {
    item.is_bought = prevBought;
    item.bought_at = prevBoughtAt;
    if (state.lightbox?.isShoppingItem && state.lightbox.id === itemId) {
      state.lightbox.isBought = prevBought;
    }
    state.items = sortShoppingItemsList(state.items);
    showToast(`更新失敗：${err.message || err}`, true);
  } finally {
    state.inFlightItemIds.delete(itemId);
    if (state.lightbox?.isShoppingItem && state.lightbox.id === itemId) {
      renderModalRoot();
    }
    updateShoppingSummary();
    updateShoppingResults();
  }
}

async function handleChangeQuantity(itemId, delta) {
  if (!guardOnline() || state.inFlightItemIds.has(itemId)) return;
  const item = state.items.find((i) => i.id === itemId);
  if (!item) return;
  const prevQty = Math.max(1, Number(item.quantity) || 1);
  const nextQty = Math.max(1, prevQty + delta);
  if (nextQty === prevQty) return;
  const supabase = getSupabase();
  if (!supabase) return;

  state.inFlightItemIds.add(itemId);
  item.quantity = nextQty;
  updateShoppingSummary();
  updateShoppingResults();

  try {
    const { error } = await supabase
      .from("jp_shopping_items")
      .update({ quantity: nextQty })
      .eq("id", itemId);
    if (error) throw error;
    saveOfflineCache(state.session?.user?.id);
  } catch (err) {
    item.quantity = prevQty;
    showToast(`數量更新失敗：${err.message || err}`, true);
  } finally {
    state.inFlightItemIds.delete(itemId);
    updateShoppingSummary();
    updateShoppingResults();
  }
}

async function deleteShoppingItemById(itemId, { skipConfirm = false } = {}) {
  if (!guardOnline() || state.inFlightItemIds.has(itemId)) return false;
  const item = state.items.find((i) => i.id === itemId);
  if (!item) return false;
  if (!skipConfirm && !window.confirm(`確定要刪除「${item.title}」嗎？`)) return false;

  const supabase = getSupabase();
  if (!supabase) return false;
  state.inFlightItemIds.add(itemId);
  updateShoppingResults();

  try {
    const { error } = await supabase.from("jp_shopping_items").delete().eq("id", itemId);
    if (error) throw error;
    if (item.image_path) {
      await supabase.storage.from(STORAGE_BUCKET).remove([item.image_path]).catch(() => {});
      forgetSignedImageUrl(item.image_path);
    }
    state.items = state.items.filter((i) => i.id !== itemId);
    saveOfflineCache(state.session?.user?.id);
    updateShoppingSummary();
    updateShoppingFilterSelects();
    updateShoppingResults();
    showToast("已刪除商品");
    return true;
  } catch (err) {
    showToast(`刪除失敗：${err.message || err}`, true);
    return false;
  } finally {
    state.inFlightItemIds.delete(itemId);
    updateShoppingResults();
  }
}

function isCoarsePointerDevice() {
  return Boolean(window.matchMedia?.("(pointer: coarse)").matches);
}

async function prepareImageAnalysisPayload(file, imageUrl) {
  const categories = state.settings.categories.slice(0, 30);
  if (file) {
    // Keep tall mobile screenshots sharper so small kanji & JPY price tags stay legible for Vision AI.
    const { blob, contentType } = await compressImageForAnalysis(file, 0.84);
    const base64 = await blobToBase64(blob);
    return { image_base64: base64, mime_type: contentType, categories };
  }
  const cleanUrl = safeExternalUrl(imageUrl);
  if (cleanUrl) {
    return { image_url: cleanUrl, categories };
  }
  return null;
}

function syncDraftCategoryPickersDom() {
  document.querySelectorAll("[data-pick-category]").forEach((btn) => {
    btn.setAttribute("aria-pressed", btn.dataset.pickCategory === state.draftCategory ? "true" : "false");
  });
}

function syncDraftExtraOpenDom() {
  const details = document.getElementById("composer-extra");
  if (details && state.draftExtraOpen) {
    details.open = true;
  }
}

async function handleAnalyzeDraftImage({ auto = false } = {}) {
  const hasSource = Boolean(state.draftImageFile || safeExternalUrl(state.draftImageUrl));
  if (!hasSource) return;

  if (state.isOffline) {
    if (!auto) showToast("目前為離線狀態，無法使用 AI 圖片辨識", true);
    return;
  }

  if (auto && state.draftPrivate) {
    state.imageStatusText = "私密項目不自動雲端辨識，需要時可點「AI 辨識」";
    state.imageStatusIsError = false;
    updateComposerMediaRow();
    return;
  }

  const supabase = getSupabase();
  if (!supabase) return;

  const reqSeq = ++state.imageAnalysisSeq;
  state.imageAnalyzing = true;
  state.imageAnalysisIsAuto = Boolean(auto);
  state.imageStatusText = "";
  state.imageStatusIsError = false;
  updateComposerMediaRow();

  try {
    const payload = await prepareImageAnalysisPayload(state.draftImageFile, state.draftImageUrl);
    if (!payload || reqSeq !== state.imageAnalysisSeq) return;
    // Re-check privacy right before network upload in case the user toggled it during compression.
    if (auto && state.draftPrivate) {
      state.imageStatusText = "私密項目不自動雲端辨識，需要時可點「AI 辨識」";
      state.imageStatusIsError = false;
      return;
    }

    const { data, error } = await supabase.functions.invoke("analyze-product-image", {
      body: payload,
    });
    if (reqSeq !== state.imageAnalysisSeq) return;

    if (error || !data?.ok) {
      state.imageStatusText = formatImageAnalyzeError(data, error, { auto });
      state.imageStatusIsError = Boolean(error) || (data?.error_code !== "not_configured" ? Boolean(data?.error_code) : !auto);
      return;
    }

    const filled = [];
    const curTitle = state.draftTitle.trim();
    const canReplaceTitle = canAutoFillField(
      curTitle,
      state.autoFilledMeta.title,
      state.autoFilledMeta.titleSource,
      "ai"
    );
    if (canReplaceTitle && data.title) {
      const nextTitle = String(data.title).trim();
      state.draftTitle = nextTitle;
      state.autoFilledMeta.title = nextTitle;
      state.autoFilledMeta.titleSource = "ai";
      const titleEl = document.getElementById("draft-title");
      if (titleEl) titleEl.value = nextTitle;
      filled.push("名稱");
    }

    const nextCategory = String(data.category || "").trim();
    const canReplaceCategory =
      Boolean(nextCategory) &&
      state.settings.categories.includes(nextCategory) &&
      (!state.draftCategoryTouched ||
        (state.autoFilledMeta.categorySource === "ai" &&
          Boolean(state.autoFilledMeta.category) &&
          state.draftCategory === state.autoFilledMeta.category));
    if (canReplaceCategory && state.draftCategory !== nextCategory) {
      state.draftCategory = nextCategory;
      state.autoFilledMeta.category = nextCategory;
      state.autoFilledMeta.categorySource = "ai";
      syncDraftCategoryPickersDom();
      filled.push(`分類（${nextCategory}）`);
    }

    const curPrice = state.draftPriceJpy.trim();
    const canReplacePrice = canAutoFillField(
      curPrice,
      state.autoFilledMeta.priceJpy,
      state.autoFilledMeta.priceSource,
      "ai"
    );
    if (canReplacePrice && typeof data.price_jpy === "number" && data.price_jpy > 0) {
      const nextPrice = String(data.price_jpy);
      state.draftPriceJpy = nextPrice;
      state.autoFilledMeta.priceJpy = nextPrice;
      state.autoFilledMeta.priceSource = "ai";
      const priceEl = document.getElementById("draft-price");
      if (priceEl) priceEl.value = nextPrice;
      updateDraftTwdHint();
      state.draftExtraOpen = true;
      syncDraftExtraOpenDom();
      filled.push(`日幣 ¥${data.price_jpy.toLocaleString("en-US")}`);
    }

    const curNote = state.draftNote.trim();
    const canReplaceNote = canAutoFillField(
      curNote,
      state.autoFilledMeta.note,
      state.autoFilledMeta.noteSource,
      "ai"
    );
    if (canReplaceNote && data.note) {
      const nextNote = String(data.note).trim();
      state.draftNote = nextNote;
      state.autoFilledMeta.note = nextNote;
      state.autoFilledMeta.noteSource = "ai";
      const noteEl = document.getElementById("draft-note");
      if (noteEl) noteEl.value = nextNote;
      state.draftExtraOpen = true;
      syncDraftExtraOpenDom();
      filled.push("備註");
    }

    updateComposerDupWarning();
    syncComposerDraftBadge();
    state.imageStatusText = filled.length
      ? `AI 已補齊：${filled.join("、")}`
      : "AI 已辨識（現有欄位皆已有內容）";
    state.imageStatusIsError = false;
  } catch {
    if (reqSeq === state.imageAnalysisSeq) {
      state.imageStatusText = "AI 辨識失敗，可點「AI 辨識」重試或手動填寫";
      state.imageStatusIsError = true;
    }
  } finally {
    if (reqSeq === state.imageAnalysisSeq) {
      state.imageAnalyzing = false;
      state.imageAnalysisIsAuto = false;
      updateComposerMediaRow();
    }
  }
}

async function handleAnalyzeEditImage() {
  if (!guardOnline()) return;
  const draft = state.editingDraft;
  const editing = state.editingItem;
  if (!draft || !editing) return;
  const editingId = editing.id;
  const imgUrl = state.removeEditImage ? "" : (state.editImageUrl || state.editImagePreview || getItemImageSrc(editing));
  if (!state.editImageFile && !safeExternalUrl(imgUrl)) {
    showToast("請先附上商品圖片再進行辨識", true);
    return;
  }

  const supabase = getSupabase();
  if (!supabase) return;

  const reqSeq = ++state.editImageAnalysisSeq;
  state.editImageAnalyzing = true;
  state.editImageStatusText = "";
  state.editImageStatusIsError = false;
  updateEditMediaRow();

  try {
    const payload = await prepareImageAnalysisPayload(state.editImageFile, imgUrl);
    if (
      !payload ||
      reqSeq !== state.editImageAnalysisSeq ||
      !state.editingDraft ||
      state.editingItem?.id !== editingId
    ) {
      return;
    }

    const { data, error } = await supabase.functions.invoke("analyze-product-image", {
      body: payload,
    });
    if (
      reqSeq !== state.editImageAnalysisSeq ||
      !state.editingDraft ||
      state.editingItem?.id !== editingId
    ) {
      return;
    }

    if (error || !data?.ok) {
      state.editImageStatusText = formatImageAnalyzeError(data, error, { auto: false });
      state.editImageStatusIsError = true;
      return;
    }

    const filled = [];
    const curTitle = String(state.editingDraft.title || "").trim();
    const canReplaceTitle =
      curTitle === "未命名商品" ||
      canAutoFillField(
        curTitle,
        state.editAutoFilledMeta.title,
        state.editAutoFilledMeta.titleSource,
        "ai"
      );
    if (canReplaceTitle && data.title) {
      const nextTitle = String(data.title).trim();
      state.editingDraft.title = nextTitle;
      state.editAutoFilledMeta.title = nextTitle;
      state.editAutoFilledMeta.titleSource = "ai";
      const el = document.getElementById("edit-title");
      if (el) el.value = nextTitle;
      filled.push("名稱");
    }

    const nextCategory = String(data.category || "").trim();
    const curCat = String(state.editingDraft.category || "").trim();
    const canReplaceCat =
      Boolean(nextCategory) &&
      state.settings.categories.includes(nextCategory) &&
      (!curCat ||
        curCat === "其他" ||
        (state.editAutoFilledMeta.categorySource === "ai" &&
          Boolean(state.editAutoFilledMeta.category) &&
          curCat === state.editAutoFilledMeta.category));
    if (canReplaceCat && curCat !== nextCategory) {
      state.editingDraft.category = nextCategory;
      state.editAutoFilledMeta.category = nextCategory;
      state.editAutoFilledMeta.categorySource = "ai";
      const el = document.getElementById("edit-category");
      if (el) el.value = nextCategory;
      filled.push(`分類（${nextCategory}）`);
    }

    const curPrice = String(state.editingDraft.price_jpy ?? "").trim();
    const canReplacePrice = canAutoFillField(
      curPrice,
      state.editAutoFilledMeta.priceJpy,
      state.editAutoFilledMeta.priceSource,
      "ai"
    );
    if (canReplacePrice && typeof data.price_jpy === "number" && data.price_jpy > 0) {
      const nextPrice = String(data.price_jpy);
      state.editingDraft.price_jpy = nextPrice;
      state.editAutoFilledMeta.priceJpy = nextPrice;
      state.editAutoFilledMeta.priceSource = "ai";
      const el = document.getElementById("edit-price");
      if (el) el.value = nextPrice;
      filled.push(`日幣 ¥${data.price_jpy.toLocaleString("en-US")}`);
    }

    const curNote = String(state.editingDraft.note || "").trim();
    const canReplaceNote = canAutoFillField(
      curNote,
      state.editAutoFilledMeta.note,
      state.editAutoFilledMeta.noteSource,
      "ai"
    );
    if (canReplaceNote && data.note) {
      const nextNote = String(data.note).trim();
      state.editingDraft.note = nextNote;
      state.editAutoFilledMeta.note = nextNote;
      state.editAutoFilledMeta.noteSource = "ai";
      const el = document.getElementById("edit-note");
      if (el) el.value = nextNote;
      filled.push("備註");
    }

    state.editImageStatusText = filled.length
      ? `AI 已補齊：${filled.join("、")}`
      : "AI 已辨識（現有欄位皆已有內容）";
    state.editImageStatusIsError = false;
  } catch {
    if (reqSeq === state.editImageAnalysisSeq && state.editingItem?.id === editingId) {
      state.editImageStatusText = "AI 辨識失敗，請稍後再試";
      state.editImageStatusIsError = true;
    }
  } finally {
    if (reqSeq === state.editImageAnalysisSeq) {
      state.editImageAnalyzing = false;
      updateEditMediaRow();
    }
  }
}

async function openEditModal(item) {
  clearTimeout(editDeleteTimer);
  state.lastFocusBeforeModal = document.activeElement instanceof HTMLElement ? document.activeElement : null;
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
    is_private: Boolean(item.is_private),
  };
  state.editImageFile = null;
  state.editImagePreview = await ensureItemImageFresh(item);
  state.editImageUrl = "";
  state.removeEditImage = false;
  state.editMetaFetching = false;
  state.editMetaRequestSeq += 1;
  state.editImageAnalyzing = false;
  state.editImageStatusText = "";
  state.editImageStatusIsError = false;
  state.editImageAnalysisSeq += 1;
  state.editAutoFilledMeta = createEmptyAutoFilledMeta();
  state.editDeleteConfirmArmed = false;
  renderModalRoot();
  if (!isCoarsePointerDevice()) {
    requestAnimationFrame(() => document.getElementById("edit-title")?.focus());
  }
}

function closeEditModal() {
  clearTimeout(editDeleteTimer);
  revokeEditPreview();
  state.editingItem = null;
  state.editingDraft = null;
  state.editImageFile = null;
  state.editImagePreview = "";
  state.editImageUrl = "";
  state.removeEditImage = false;
  state.editMetaFetching = false;
  state.editMetaRequestSeq += 1;
  state.editImageAnalyzing = false;
  state.editImageStatusText = "";
  state.editImageStatusIsError = false;
  state.editImageAnalysisSeq += 1;
  state.editAutoFilledMeta = createEmptyAutoFilledMeta();
  state.editDeleteConfirmArmed = false;
  renderModalRoot();
  const prev = state.lastFocusBeforeModal;
  state.lastFocusBeforeModal = null;
  if (prev && prev.isConnected) prev.focus();
}

async function openItemLightbox(item) {
  state.lastFocusBeforeModal = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const src = await ensureItemImageFresh(item);
  state.lightbox = {
    id: item.id,
    isShoppingItem: true,
    isBought: Boolean(item.is_bought),
    isPrivate: Boolean(item.is_private),
    priceJpy: typeof item.price_jpy === "number" ? item.price_jpy : null,
    qty: Math.max(1, Number(item.quantity) || 1),
    category: item.category || "",
    ownerName: item.owner_name || "",
    src,
    title: item.title,
    note: item.note,
    url: item.product_url,
  };
  renderModalRoot();
  requestAnimationFrame(() => document.getElementById("close-lightbox")?.focus());
}

function closeLightboxModal() {
  state.lightbox = null;
  renderModalRoot();
  const prev = state.lastFocusBeforeModal;
  state.lastFocusBeforeModal = null;
  if (prev && prev.isConnected) prev.focus();
}

async function handleSaveEdit(e) {
  e.preventDefault();
  if (!guardOnline()) return;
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

  const prevPrivate = Boolean(editing.is_private);
  const nextPrivate = canEditItemPrivacy(editing) ? Boolean(draft.is_private) : prevPrivate;

  let newlyUploadedPath = "";
  let movedFromPath = "";
  let movedToPath = "";
  try {
    let nextImagePath = editing.image_path || "";
    let nextImageUrl = editing.image_url || "";
    let oldPathToDelete = "";

    if (state.removeEditImage) {
      if (nextImagePath) oldPathToDelete = nextImagePath;
      nextImagePath = "";
      nextImageUrl = "";
    } else if (state.editImageFile) {
      newlyUploadedPath = await uploadCompressedImage(state.editImageFile, { isPrivate: nextPrivate });
      if (nextImagePath) oldPathToDelete = nextImagePath;
      nextImagePath = newlyUploadedPath;
      nextImageUrl = "";
    } else if (state.editImageUrl) {
      if (nextImagePath) oldPathToDelete = nextImagePath;
      nextImagePath = "";
      nextImageUrl = state.editImageUrl;
    } else if (nextImagePath && nextPrivate !== prevPrivate) {
      movedFromPath = nextImagePath;
      movedToPath = await moveStorageImageForPrivacy(nextImagePath, nextPrivate);
      nextImagePath = movedToPath;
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
    if (nextPrivate !== prevPrivate) {
      updates.is_private = nextPrivate;
    }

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

    state.items = sortShoppingItemsList(state.items.map((it) => (it.id === editing.id ? data : it)));
    saveOfflineCache(state.session?.user?.id);
    closeEditModal();
    updateShoppingSummary();
    updateShoppingFilterSelects();
    updateShoppingResults();
    if (nextPrivate && !prevPrivate && !state.privateRevealed) {
      showToast("已設為「🔒 僅自己可見」並進入防窺隱藏");
    } else {
      showToast("已儲存修改");
    }
  } catch (err) {
    if (newlyUploadedPath) {
      await supabase.storage.from(STORAGE_BUCKET).remove([newlyUploadedPath]).catch(() => {});
    }
    if (movedFromPath && movedToPath && movedFromPath !== movedToPath) {
      await moveStorageImageForPrivacy(movedToPath, prevPrivate).catch(() => {});
    }
    showToast(`儲存失敗：${formatPrivacyDbError(err)}`, true);
  } finally {
    state.savingEdit = false;
    const btn = document.getElementById("btn-save-edit");
    if (btn) {
      btn.disabled = false;
      btn.textContent = "儲存變更";
    }
  }
}

async function insertOutletItemToShoppingList({
  busyKey,
  brand,
  name,
  imageUrl,
  productUrl,
  category,
  salePrice,
  onDone,
}) {
  if (!guardOnline()) return;
  const supabase = getSupabase();
  if (!supabase || !state.session) return;

  state.addingOutletUrl = busyKey;
  onDone();
  try {
    const ownerName = state.draftOwner || state.settings.owners[0] || "";
    const isPrivate = Boolean(state.outletAddPrivate);
    const payload = {
      trip_name: state.settings.active_trip || "2026 日本行",
      title: `${brand}｜${name}`,
      image_path: "",
      image_url: safeExternalUrl(imageUrl),
      product_url: safeExternalUrl(productUrl),
      category: "Outlet/服飾",
      price_jpy: typeof salePrice === "number" ? salePrice : null,
      quantity: 1,
      owner_name: ownerName,
      note: category ? `分類：${category}` : "",
      is_bought: false,
      created_by: state.session.user.id,
    };
    if (isPrivate) {
      payload.is_private = true;
    }
    const { data, error } = await supabase
      .from("jp_shopping_items")
      .insert(payload)
      .select()
      .single();
    if (error) throw error;
    state.items = sortShoppingItemsList([data, ...state.items]);
    saveOfflineCache(state.session.user.id);
    const notes = [ownerName, isPrivate ? "🔒 僅自己" : ""].filter(Boolean).join("・");
    if (isPrivate && !state.privateRevealed) {
      showToast(`已私密加入「${name}」（目前隱藏中，點頁首「防窺隱藏中」可查看）`);
    } else {
      showToast(`已將「${name}」加入購物清單${notes ? `（${notes}）` : ""}`);
    }
  } catch (err) {
    showToast(`加入失敗：${formatPrivacyDbError(err)}`, true);
  } finally {
    state.addingOutletUrl = "";
    onDone();
  }
}

async function handleAddOutletToList(outletUrlKey) {
  const prod = state.outletProducts.find((p) => p.url_key === outletUrlKey);
  if (!prod) return;
  await insertOutletItemToShoppingList({
    busyKey: outletUrlKey,
    brand: prod.brand,
    name: prod.name,
    imageUrl: prod.image_url,
    productUrl: prod.url,
    category: prod.category,
    salePrice: prod.sale_price,
    onDone: updateOutletResults,
  });
}

async function handleAddOutletChangeToList(changeId) {
  const ch = state.outletChanges.find((c) => String(c.id) === String(changeId));
  if (!ch) return;
  const matched = getOutletProductByUrl(ch.url);
  await insertOutletItemToShoppingList({
    busyKey: `change:${ch.id}`,
    brand: ch.brand || matched?.brand || "",
    name: ch.name || matched?.name || "",
    imageUrl: ch.image_url || matched?.image_url || "",
    productUrl: ch.url || matched?.url || "",
    category: ch.category || matched?.category || "",
    salePrice: typeof ch.new_price === "number" ? ch.new_price : matched?.sale_price ?? null,
    onDone: updateOutletChangesResults,
  });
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
  if (!guardOnline()) return;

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

  const prevTrip = state.settings.active_trip;

  try {
    const { error } = await supabase
      .from("jp_app_settings")
      .upsert({ key: "app_config", value: nextSettings });
    if (error) throw error;

    let syncedPendingCount = 0;
    if (activeTrip !== prevTrip && state.settingsSyncPendingTrip) {
      const pendingToSync = state.items.filter((it) => !it.is_bought && it.trip_name !== activeTrip);
      if (pendingToSync.length > 0) {
        const { error: syncErr } = await supabase
          .from("jp_shopping_items")
          .update({ trip_name: activeTrip })
          .eq("is_bought", false);
        if (syncErr) throw syncErr;

        state.items = state.items.map((it) =>
          it.is_bought ? it : { ...it, trip_name: activeTrip }
        );
        syncedPendingCount = pendingToSync.length;
      }
      if (state.shopTripFilter === prevTrip) {
        state.shopTripFilter = activeTrip;
      }
    }

    state.settingsDirty = false;
    applyLoadedSettings(nextSettings);
    state.draftTrip = state.settings.active_trip;
    syncSettingsDraftFromState(true);
    saveOfflineCache(state.session?.user?.id);
    const syncNote =
      syncedPendingCount > 0
        ? `（已同步更新 ${syncedPendingCount} 筆待購買商品旅程）`
        : "";
    showToast(`全站設定已更新並同步給旅伴${syncNote}`);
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

function renderTopbarRefreshContent(refreshing) {
  return `
    <svg class="topbar-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path d="M16 10a6 6 0 1 1-1.76-4.24" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" />
      <path d="M16 4.5v3.25h-3.25" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" />
    </svg>
    <span class="topbar-action-label">${refreshing ? "同步中..." : "重新整理"}</span>
  `;
}

function renderTopbarThemeContent(theme) {
  const isDark = theme === "dark";
  const label = isDark ? "淺色" : "深色";
  const icon = isDark
    ? `<svg class="topbar-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true"><circle cx="10" cy="10" r="3.5" stroke="currentColor" stroke-width="1.75" /><path d="M10 2.5v1.75M10 15.75v1.75M2.5 10h1.75M15.75 10h1.75M4.7 4.7l1.25 1.25M14.05 14.05l1.25 1.25M15.3 4.7l-1.25 1.25M5.95 14.05L4.7 15.3" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" /></svg>`
    : `<svg class="topbar-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M15.8 12.6A6.2 6.2 0 0 1 7.4 4.2a6.2 6.2 0 1 0 8.4 8.4Z" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round" /></svg>`;
  return `${icon}<span class="topbar-action-label">${label}</span>`;
}

function renderShellHtml() {
  const email = state.session?.user?.email || "";
  let mainHtml = "";
  if (state.activeTab === "shopping") mainHtml = renderShoppingTab();
  else if (state.activeTab === "outlet") mainHtml = renderOutletTab();
  else mainHtml = renderSettingsTab();

  const lastSyncText = state.lastSyncAt > 0
    ? `（最後同步 ${formatTaipeiShortDateTime(new Date(state.lastSyncAt).toISOString())}）`
    : "";
  const offlineBanner =
    state.isOffline || state.usingOfflineCache
      ? `<div class="offline-banner" role="status">目前為離線／快取唯讀模式，顯示上次同步的資料${lastSyncText}；恢復連線後將自動同步。</div>`
      : "";

  return `
    <header class="topbar">
      <div class="topbar-inner">
        <div class="brand-wordmark">
          <img src="./icon.svg" alt="" class="brand-mark" />
          <span>日本購物清單</span>
        </div>

        <nav class="nav-segmented" aria-label="主要功能分頁">
          <button type="button" class="nav-tab" data-tab="shopping" ${state.activeTab === "shopping" ? 'aria-current="page"' : ""}>購物清單</button>
          <button type="button" class="nav-tab" data-tab="outlet" ${state.activeTab === "outlet" ? 'aria-current="page"' : ""}>Outlet 追蹤</button>
          <button type="button" class="nav-tab" data-tab="settings" ${state.activeTab === "settings" ? 'aria-current="page"' : ""}>設定與備份</button>
        </nav>

        <div class="topbar-actions">
          <span class="user-label" title="${escapeHtml(email)}">${escapeHtml(email)}</span>
          <button type="button" id="btn-refresh-data" class="btn btn-ghost topbar-icon-btn" aria-label="重新整理資料" title="重新整理" ${state.refreshing ? "disabled" : ""}>${renderTopbarRefreshContent(state.refreshing)}</button>
          <button type="button" id="btn-toggle-theme" class="btn btn-ghost topbar-icon-btn" aria-label="切換深淺色模式" title="切換深淺色模式">${renderTopbarThemeContent(state.theme)}</button>
          <button type="button" id="btn-logout" data-action="logout" class="btn btn-ghost topbar-logout-btn">登出</button>
        </div>
      </div>
    </header>
    <main class="container">${offlineBanner}${mainHtml}</main>
    <button
      type="button"
      id="btn-scroll-top"
      class="scroll-top-btn ${state.activeTab === "shopping" && !state.composerMobileOpen ? "has-fab" : ""}"
      aria-label="回到頂部"
      title="回到頂部"
    >↑</button>
  `;
}

function syncScrollTopBtn() {
  const btn = document.getElementById("btn-scroll-top");
  if (!btn) return;
  btn.classList.toggle("is-visible", window.scrollY > 360);
  btn.classList.toggle("has-fab", state.activeTab === "shopping" && !state.composerMobileOpen);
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
  syncScrollTopBtn();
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
  syncScrollTopBtn();
  bindGlobalEventsOnce();
}

function togglePrivateReveal(forceVal = null) {
  const next = typeof forceVal === "boolean" ? forceVal : !state.privateRevealed;
  state.privateRevealed = next;
  if (!next) {
    if (state.lightbox?.isPrivate) closeLightboxModal();
    if (state.editingItem?.is_private) closeEditModal();
  }
  if (state.activeTab === "shopping") {
    updateShoppingSummary();
    updateShoppingFilterSelects();
    updateShoppingResults();
    updateComposerDupWarning();
  } else if (state.activeTab === "outlet") {
    updateOutletResults();
  }
}

function updateShoppingSummary() {
  const el = document.getElementById("shopping-summary");
  if (el) el.innerHTML = renderShoppingSummaryHtml();
  const breakdownEl = document.getElementById("owner-breakdown-panel");
  if (breakdownEl) breakdownEl.innerHTML = renderOwnerBreakdownHtml();
}

function updateComposerDupWarning() {
  const el = document.getElementById("composer-dup-warning");
  if (el) el.innerHTML = renderComposerDupWarningHtml();
}

function syncFilterSelectActiveStates() {
  const pairs = [
    ["shop-status-filter", state.shopStatusFilter !== "all"],
    ["shop-visibility-filter", state.shopVisibilityFilter !== "all"],
    ["shop-cat-filter", state.shopCategoryFilter !== "all"],
    ["shop-owner-filter", state.shopOwnerFilter !== "all"],
    ["shop-trip-filter", state.shopTripFilter !== "all"],
    ["shop-sort", state.shopSort !== "default"],
    ["outlet-brand", state.outletBrand !== "all"],
    ["outlet-type", state.outletType !== "all"],
    ["outlet-change-filter", state.outletChangeFilter !== "all"],
    ["outlet-sort", state.outletSort !== "default"],
    ["outlet-changes-type", state.outletChangesType !== "all"],
    ["outlet-changes-brand", state.outletChangesBrand !== "all"],
    ["outlet-changes-item-type", state.outletChangesItemType !== "all"],
    ["outlet-changes-sort", state.outletChangesSort !== "default"],
  ];
  for (const [id, active] of pairs) {
    document.getElementById(id)?.classList.toggle("is-active", active);
  }
}

function syncShopMobileFilterUi() {
  const grid = document.getElementById("shopping-filter-grid");
  const toggleBtn = document.getElementById("btn-toggle-shop-filters");
  const count = countActiveShoppingSecondaryFilters();
  if (grid) grid.classList.toggle("is-open", state.shopFiltersMobileOpen);
  if (toggleBtn) {
    toggleBtn.setAttribute("aria-expanded", state.shopFiltersMobileOpen ? "true" : "false");
    toggleBtn.classList.toggle("is-active", count > 0);
    toggleBtn.textContent = `${count > 0 ? `篩選 (${count})` : "篩選 / 排序"} ${state.shopFiltersMobileOpen ? "▴" : "▾"}`;
  }
  document.querySelectorAll("[data-shop-quick-status]").forEach((btn) => {
    btn.setAttribute("aria-pressed", btn.dataset.shopQuickStatus === state.shopStatusFilter ? "true" : "false");
  });
}

function syncOutletMobileFilterUi() {
  const grid = document.getElementById("outlet-filter-grid");
  const toggleBtn = document.getElementById("btn-toggle-outlet-filters");
  const count = countActiveOutletSecondaryFilters();
  if (grid) grid.classList.toggle("is-open", state.outletFiltersMobileOpen);
  if (toggleBtn) {
    toggleBtn.setAttribute("aria-expanded", state.outletFiltersMobileOpen ? "true" : "false");
    toggleBtn.classList.toggle("is-active", count > 0);
    toggleBtn.textContent = `${count > 0 ? `篩選 (${count})` : "篩選 / 排序"} ${state.outletFiltersMobileOpen ? "▴" : "▾"}`;
  }
}

function syncOutletChangesMobileFilterUi() {
  const grid = document.getElementById("outlet-changes-filter-grid");
  const toggleBtn = document.getElementById("btn-toggle-outlet-changes-filters");
  const count = countActiveOutletChangesSecondaryFilters();
  if (grid) grid.classList.toggle("is-open", state.outletChangesFiltersMobileOpen);
  if (toggleBtn) {
    toggleBtn.setAttribute("aria-expanded", state.outletChangesFiltersMobileOpen ? "true" : "false");
    toggleBtn.classList.toggle("is-active", count > 0);
    toggleBtn.textContent = `${count > 0 ? `篩選 (${count})` : "篩選 / 排序"} ${state.outletChangesFiltersMobileOpen ? "▴" : "▾"}`;
  }
  document.querySelectorAll("[data-outlet-change-quick]").forEach((btn) => {
    btn.setAttribute("aria-pressed", btn.dataset.outletChangeQuick === state.outletChangesType ? "true" : "false");
  });
}

function syncComposerMobileState() {
  const composer = document.getElementById("shopping-composer");
  const toggleBtn = document.getElementById("btn-toggle-composer");
  const fabBtn = document.getElementById("btn-fab-add");
  if (composer) composer.classList.toggle("is-open", state.composerMobileOpen);
  if (toggleBtn) {
    toggleBtn.setAttribute("aria-expanded", state.composerMobileOpen ? "true" : "false");
    toggleBtn.textContent = state.composerMobileOpen ? "收合 ▴" : "＋ 新增商品 ▾";
  }
  if (fabBtn) {
    fabBtn.classList.toggle("is-hidden", state.composerMobileOpen);
  }
  syncScrollTopBtn();
}

function syncComposerDraftBadge() {
  const composer = document.getElementById("shopping-composer");
  const headLeft = composer?.querySelector(".composer-head-left");
  const hasDraft = Boolean(
    state.draftTitle.trim() || state.draftUrl.trim() || state.draftImageFile || state.draftImageUrl
  );
  if (composer) composer.classList.toggle("has-draft", hasDraft);
  if (!headLeft) return;
  let badge = headLeft.querySelector(".composer-draft-badge");
  if (hasDraft && !badge) {
    badge = document.createElement("span");
    badge.className = "composer-draft-badge";
    badge.textContent = "編輯中";
    headLeft.appendChild(badge);
  } else if (!hasDraft && badge) {
    badge.remove();
  }
}

function updateShoppingResults() {
  const container = document.getElementById("shopping-results");
  if (!container) return;
  container.innerHTML = renderShoppingResultsHtml(getFilteredShoppingItems());
  updateResetShopFiltersBtn();
  syncFilterSelectActiveStates();
  syncShopMobileFilterUi();
}

function updateResetShopFiltersBtn() {
  const active = hasActiveShoppingFilter() || state.shopSort !== "default";
  const btn = document.getElementById("btn-reset-shop-filters");
  if (btn) btn.hidden = !active;
  const footer = document.getElementById("shop-filter-footer");
  if (footer) footer.hidden = !active;
}

function resetShoppingFilters() {
  state.shopSearch = "";
  state.shopStatusFilter = "all";
  state.shopVisibilityFilter = "all";
  state.shopCategoryFilter = "all";
  state.shopOwnerFilter = "all";
  state.shopTripFilter = "all";
  state.shopSort = "default";

  const map = {
    "shop-search": "",
    "shop-status-filter": "all",
    "shop-visibility-filter": "all",
    "shop-cat-filter": "all",
    "shop-owner-filter": "all",
    "shop-trip-filter": "all",
    "shop-sort": "default",
  };
  for (const [id, val] of Object.entries(map)) {
    const el = document.getElementById(id);
    if (el) el.value = val;
  }
  updateShoppingResults();
}

function updateResetOutletFiltersBtn() {
  const btn = document.getElementById("btn-reset-outlet-filters");
  if (btn) {
    btn.hidden = !(hasActiveOutletFilter() || state.outletSort !== "default");
  }
}

function resetOutletFilters() {
  state.outletSearch = "";
  state.outletBrand = "all";
  state.outletType = "all";
  state.outletChangeFilter = "all";
  state.outletSort = "default";
  state.outletOnlyInStock = true;
  state.outletVisibleLimit = 60;

  const map = {
    "outlet-search": "",
    "outlet-brand": "all",
    "outlet-type": "all",
    "outlet-change-filter": "all",
    "outlet-sort": "default",
  };
  for (const [id, val] of Object.entries(map)) {
    const el = document.getElementById(id);
    if (el) el.value = val;
  }
  for (const cbId of ["outlet-in-stock", "outlet-in-stock-mobile"]) {
    const stockCb = document.getElementById(cbId);
    if (stockCb) stockCb.checked = true;
  }
  updateOutletResults();
}

function updateOutletChangesResults() {
  const container = document.getElementById("outlet-changes-results");
  if (container) {
    container.innerHTML = renderOutletChangesResultsHtml();
  }
  const filtered = getFilteredOutletChanges();
  const tabBtn = document.getElementById("outlet-changes-tab-btn");
  if (tabBtn) tabBtn.textContent = `價格異動 (${filtered.length})`;
  const active = hasActiveOutletChangesFilter();
  const btn = document.getElementById("btn-reset-outlet-changes-filters");
  if (btn) btn.hidden = !active;
  const footer = document.getElementById("outlet-changes-filter-footer");
  if (footer) {
    footer.hidden = false;
    footer.classList.toggle("has-reset", active);
  }
  syncFilterSelectActiveStates();
  syncOutletChangesMobileFilterUi();
}

function resetOutletChangesFilters() {
  state.outletChangesSearch = "";
  state.outletChangesBrand = "all";
  state.outletChangesType = "all";
  state.outletChangesItemType = "all";
  state.outletChangesSort = "default";
  state.outletChangesOnlyInStock = true;
  state.outletChangesVisibleLimit = 30;
  const map = {
    "outlet-changes-search": "",
    "outlet-changes-brand": "all",
    "outlet-changes-type": "all",
    "outlet-changes-item-type": "all",
    "outlet-changes-sort": "default",
  };
  for (const [id, val] of Object.entries(map)) {
    const el = document.getElementById(id);
    if (el) el.value = val;
  }
  for (const cbId of ["outlet-changes-in-stock", "outlet-changes-in-stock-mobile"]) {
    const stockCb = document.getElementById(cbId);
    if (stockCb) stockCb.checked = true;
  }
  updateOutletChangesResults();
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

  const allTrips = getAllTrips();
  let tripSel = document.getElementById("shop-trip-filter");
  if (allTrips.length > 1) {
    if (!tripSel) {
      const filterGrid = document.getElementById("shopping-filter-grid");
      const sortSel = document.getElementById("shop-sort");
      if (filterGrid) {
        tripSel = document.createElement("select");
        tripSel.id = "shop-trip-filter";
        tripSel.className = `select filter-select ${state.shopTripFilter !== "all" ? "is-active" : ""}`;
        tripSel.setAttribute("aria-label", "旅程篩選");
        filterGrid.insertBefore(tripSel, sortSel || null);
      }
    }
    if (tripSel) {
      tripSel.innerHTML = [
        `<option value="all" ${state.shopTripFilter === "all" ? "selected" : ""}>全部旅程</option>`,
        ...allTrips.map(
          (t) => `<option value="${escapeHtml(t)}" ${state.shopTripFilter === t ? "selected" : ""}>${escapeHtml(t)}</option>`
        ),
      ].join("");
    }
  } else if (tripSel) {
    tripSel.remove();
    state.shopTripFilter = "all";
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
  const privateEl = document.getElementById("draft-private");
  if (privateEl) privateEl.checked = false;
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
  updateResetOutletFiltersBtn();
  syncFilterSelectActiveStates();
  syncOutletMobileFilterUi();
}

function applyDraftImageFile(file, toastMessage = "") {
  if (!file) return;
  revokeDraftPreview();
  state.draftImageFile = file;
  state.draftImagePreview = URL.createObjectURL(file);
  state.imageAnalysisSeq += 1;
  state.imageStatusText = "";
  state.imageStatusIsError = false;
  if (!state.composerMobileOpen) {
    state.composerMobileOpen = true;
    syncComposerMobileState();
  }
  updateComposerMediaRow();
  syncComposerDraftBadge();
  if (toastMessage) showToast(toastMessage);
  handleAnalyzeDraftImage({ auto: true });
}

function applyEditImageFile(file, toastMessage = "") {
  if (!file) return;
  revokeEditPreview();
  state.editImageFile = file;
  state.editImagePreview = URL.createObjectURL(file);
  state.editImageUrl = "";
  state.removeEditImage = false;
  state.editImageAnalysisSeq += 1;
  state.editImageStatusText = "";
  state.editImageStatusIsError = false;
  updateEditMediaRow();
  if (toastMessage) showToast(toastMessage);
}

// IMPORTANT: keep navigator.clipboard.read() synchronous on click for iOS Safari activation.
function handleClipboardPasteButtonClick(mode) {
  const readPromise = readImageFromClipboard();
  readPromise.then((result) => {
    if (result.status === "ok" && result.file) {
      if (mode === "edit") {
        if (!state.editingItem) return;
        applyEditImageFile(result.file, "已貼上剪貼簿圖片，按「儲存變更」即可套用");
      } else {
        applyDraftImageFile(result.file, "已貼上剪貼簿圖片，按「＋ 加入清單」即可儲存");
      }
      return;
    }

    if (result.status === "url" && result.imageUrl) {
      if (mode === "edit") {
        if (!state.editingItem) return;
        revokeEditPreview();
        state.editImageFile = null;
        state.editImagePreview = result.imageUrl;
        state.editImageUrl = result.imageUrl;
        state.removeEditImage = false;
        updateEditMediaRow();
        showToast("已貼上剪貼簿圖片網址，按「儲存變更」即可套用");
      } else {
        revokeDraftPreview();
        state.draftImageFile = null;
        state.draftImagePreview = "";
        state.draftImageUrl = result.imageUrl;
        state.imageAnalysisSeq += 1;
        state.imageStatusText = "";
        state.imageStatusIsError = false;
        if (!state.composerMobileOpen) {
          state.composerMobileOpen = true;
          syncComposerMobileState();
        }
        updateComposerMediaRow();
        syncComposerDraftBadge();
        showToast("已貼上剪貼簿圖片網址，按「＋ 加入清單」即可儲存");
        handleAnalyzeDraftImage({ auto: true });
      }
      return;
    }

    if (result.status === "denied") {
      showToast("未取得剪貼簿權限，請在瀏覽器提示中允許「貼上」，或改用「選擇圖片」", true);
    } else if (result.status === "unsupported") {
      showToast("此瀏覽器不支援直接讀取剪貼簿，請改用「選擇圖片」或外部瀏覽器開啟", true);
    } else {
      showToast("剪貼簿內沒有可讀取的圖片，請先拷貝圖片或截圖再試", true);
    }
  });
}

async function handleFetchFxRate() {
  if (!guardOnline() || state.fetchingFxRate) return;
  state.fetchingFxRate = true;
  const btn = document.getElementById("btn-fetch-fx-rate");
  if (btn) {
    btn.disabled = true;
    btn.textContent = "查詢中...";
  }
  try {
    let twdRate = null;
    try {
      const res = await fetch("https://open.er-api.com/v6/latest/JPY");
      if (res.ok) {
        const json = await res.json();
        const r = Number(json?.rates?.TWD);
        if (Number.isFinite(r) && r > 0) twdRate = r;
      }
    } catch {
      // Fallback below.
    }
    if (twdRate === null) {
      const res2 = await fetch("https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/jpy.json");
      if (res2.ok) {
        const json2 = await res2.json();
        const r2 = Number(json2?.jpy?.twd);
        if (Number.isFinite(r2) && r2 > 0) twdRate = r2;
      }
    }
    if (twdRate === null) throw new Error("無法取得即時匯率");

    const rounded = twdRate.toFixed(3);
    state.settingsDraftRate = rounded;
    state.settingsDirty = true;
    const input = document.getElementById("set-rate");
    if (input) input.value = rounded;
    showToast(`已帶入參考匯率 1 JPY ≈ ${rounded} TWD（請記得按儲存設定）`);
  } catch (err) {
    showToast(`取得匯率失敗：${err?.message || err}`, true);
  } finally {
    state.fetchingFxRate = false;
    const b = document.getElementById("btn-fetch-fx-rate");
    if (b) {
      b.disabled = false;
      b.textContent = "即時匯率";
    }
  }
}

async function consumePendingWebShare() {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (url.searchParams.get("shared") !== "1") return;
  url.searchParams.delete("shared");
  const cleanSearch = url.searchParams.toString();
  window.history.replaceState(null, "", `${url.pathname}${cleanSearch ? `?${cleanSearch}` : ""}${url.hash}`);

  if (!("caches" in window)) return;
  try {
    const cache = await caches.open("jp-shop-share-tmp");
    const metaRes = await cache.match("./__shared_meta__.json");
    if (!metaRes) return;
    const meta = await metaRes.json();
    const imgRes = meta?.hasFile ? await cache.match("./__shared_image__") : null;
    let sharedFile = null;
    if (imgRes) {
      const blob = await imgRes.blob();
      if (blob && blob.size > 0) {
        sharedFile = new File([blob], meta.fileName || `shared-${Date.now()}.png`, {
          type: blob.type || "image/png",
        });
      }
    }
    await cache.delete("./__shared_meta__");
    await cache.delete("./__shared_image__");

    if (!state.session) return;
    state.activeTab = "shopping";
    state.composerMobileOpen = true;

    const combinedText = [meta.title, meta.text, meta.url].filter(Boolean).join(" ").trim();
    const { url: extractedUrl, titleHint } = extractShareTextAndUrl(combinedText);
    const resolvedTitle = titleHint || String(meta.title || "").trim();

    if (extractedUrl) {
      state.draftUrl = extractedUrl;
    }
    if (resolvedTitle && !state.draftTitle.trim()) {
      state.draftTitle = resolvedTitle;
      state.autoFilledMeta.title = resolvedTitle;
      state.autoFilledMeta.titleSource = "share";
    }
    if (sharedFile) {
      revokeDraftPreview();
      state.draftImageFile = sharedFile;
      state.draftImagePreview = URL.createObjectURL(sharedFile);
    }

    renderMainShell();
    if (extractedUrl) {
      handleFetchUrlMeta(extractedUrl);
    }
    if (sharedFile) {
      handleAnalyzeDraftImage({ auto: true });
    }
    showToast(sharedFile ? "已帶入分享的圖片" : "已帶入分享的商品資訊");
  } catch {
    // Ignore malformed shared payload.
  }
}

async function handleExportZip() {
  const supabase = getSupabase();
  if (!supabase || state.backupBusy) return;
  state.backupBusy = true;
  state.backupStatusText = "準備匯出...";
  renderMainShell();
  try {
    const count = await exportBackupZip(
      supabase,
      state.items,
      state.settings,
      ({ done, total }) => {
        state.backupStatusText = `匯出中 (${done}/${total})...`;
        const btn = document.getElementById("btn-export-zip");
        if (btn) btn.textContent = state.backupStatusText;
      },
      { includePrivate: state.exportIncludePrivate }
    );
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
  if (!guardOnline()) return;
  const supabase = getSupabase();
  if (!supabase) return;
  const overrideTrip = document.getElementById("import-trip-override")?.value || "";
  state.backupBusy = true;
  state.backupStatusText = "讀取備份檔...";
  renderMainShell();
  try {
    const { imported, skipped } = await importBackupZip(
      supabase,
      file,
      state.session.user.id,
      overrideTrip,
      ({ done, total }) => {
        state.backupStatusText = `還原中 (${done}/${total})...`;
        const lbl = document.querySelector('label[for="input-import-zip"]');
        if (lbl) lbl.textContent = state.backupStatusText;
      },
      state.items
    );
    state.settingsDirty = false;
    await loadAllData();
    const skipNote = skipped > 0 ? `（略過 ${skipped} 筆重複商品）` : "";
    showToast(`已成功還原 ${imported} 筆商品與圖片${skipNote}`);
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
    if (e.target.id === "lightbox-img" && state.lightbox) {
      state.lightbox.zoomed = !state.lightbox.zoomed;
      document.getElementById("lightbox-img-wrap")?.classList.toggle("is-zoomed", Boolean(state.lightbox.zoomed));
      return;
    }

    const target = e.target.closest("button, [data-action]");
    if (!target) {
      if (e.target.id === "lightbox-backdrop") {
        closeLightboxModal();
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
      if (state.session) {
        target.innerHTML = renderTopbarThemeContent(state.theme);
      } else {
        target.textContent = state.theme === "dark" ? "淺色模式" : "深色模式";
      }
      return;
    }

    if (target.id === "btn-refresh-data") {
      state.refreshing = true;
      target.disabled = true;
      target.innerHTML = renderTopbarRefreshContent(true);
      try {
        await loadAllData({ includeOutlet: state.activeTab === "outlet" });
        showToast("已重新同步最新資料");
      } finally {
        state.refreshing = false;
        renderMainShell();
      }
      return;
    }

    if (target.id === "btn-logout" || target.dataset.action === "logout") {
      teardownRealtime();
      const supabase = getSupabase();
      if (supabase) await supabase.auth.signOut();
      clearSignedUrlCache();
      await clearOfflineImageCache();
      resetSessionState();
      render();
      return;
    }

    if (target.id === "btn-toggle-composer") {
      state.composerMobileOpen = !state.composerMobileOpen;
      syncComposerMobileState();
      return;
    }

    if (target.id === "btn-fab-add") {
      state.composerMobileOpen = true;
      syncComposerMobileState();
      const composer = document.getElementById("shopping-composer");
      composer?.scrollIntoView({ behavior: "smooth", block: "start" });
      setTimeout(() => document.getElementById("draft-title")?.focus(), 220);
      return;
    }

    if (target.id === "btn-paste-draft-image") {
      handleClipboardPasteButtonClick("draft");
      return;
    }

    if (target.id === "btn-paste-edit-image") {
      handleClipboardPasteButtonClick("edit");
      return;
    }

    if (target.id === "btn-analyze-draft-image") {
      handleAnalyzeDraftImage({ auto: false });
      return;
    }

    if (target.id === "btn-analyze-edit-image") {
      handleAnalyzeEditImage();
      return;
    }

    if (target.id === "clear-draft-image") {
      revokeDraftPreview();
      state.draftImageFile = null;
      state.draftImagePreview = "";
      state.draftImageUrl = "";
      state.autoFilledMeta.imageUrl = "";
      state.autoFilledMeta.imageSource = "";
      state.imageAnalysisSeq += 1;
      state.imageAnalyzing = false;
      state.imageAnalysisIsAuto = false;
      state.imageStatusText = "";
      state.imageStatusIsError = false;
      const fileEl = document.getElementById("draft-file");
      if (fileEl) fileEl.value = "";
      updateComposerMediaRow();
      syncComposerDraftBadge();
      return;
    }

    if (target.id === "btn-refetch-meta") {
      handleFetchUrlMeta(state.draftUrl, { force: true });
      return;
    }

    if (target.id === "btn-edit-fetch-meta") {
      handleEditFetchMeta();
      return;
    }

    if (target.id === "btn-toggle-shop-filters") {
      state.shopFiltersMobileOpen = !state.shopFiltersMobileOpen;
      syncShopMobileFilterUi();
      return;
    }

    if (target.id === "btn-scroll-top") {
      window.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }

    if (target.id === "btn-toggle-outlet-filters") {
      state.outletFiltersMobileOpen = !state.outletFiltersMobileOpen;
      syncOutletMobileFilterUi();
      return;
    }

    if (target.id === "btn-toggle-outlet-changes-filters") {
      state.outletChangesFiltersMobileOpen = !state.outletChangesFiltersMobileOpen;
      syncOutletChangesMobileFilterUi();
      return;
    }

    if (target.dataset.outletChangeQuick) {
      state.outletChangesType = target.dataset.outletChangeQuick;
      state.outletChangesVisibleLimit = 30;
      const sel = document.getElementById("outlet-changes-type");
      if (sel) sel.value = state.outletChangesType;
      updateOutletChangesResults();
      return;
    }

    if (target.dataset.shopQuickStatus) {
      state.shopStatusFilter = target.dataset.shopQuickStatus;
      const sel = document.getElementById("shop-status-filter");
      if (sel) sel.value = state.shopStatusFilter;
      updateShoppingResults();
      return;
    }

    if (target.id === "btn-toggle-bought-section") {
      setBoughtSectionCollapsed(!state.boughtSectionCollapsed);
      updateShoppingResults();
      return;
    }

    if (target.id === "btn-toggle-private-reveal") {
      togglePrivateReveal();
      return;
    }

    if (target.id === "btn-reveal-private-empty") {
      togglePrivateReveal(true);
      return;
    }

    if (target.id === "btn-reset-shop-filters") {
      resetShoppingFilters();
      return;
    }

    if (target.id === "btn-reset-outlet-filters") {
      resetOutletFilters();
      return;
    }

    if (target.id === "btn-reset-outlet-changes-filters") {
      resetOutletChangesFilters();
      return;
    }

    if (target.id === "btn-fetch-fx-rate") {
      handleFetchFxRate();
      return;
    }

    if (target.dataset.editPickOwner && state.editingDraft) {
      const picked = target.dataset.editPickOwner;
      state.editingDraft.owner_name = picked;
      const inputEl = document.getElementById("edit-owner");
      if (inputEl) inputEl.value = picked;
      document.querySelectorAll("[data-edit-pick-owner]").forEach((btn) => {
        btn.setAttribute("aria-pressed", btn.dataset.editPickOwner === picked ? "true" : "false");
      });
      return;
    }

    if (target.id === "btn-outlet-load-more") {
      state.outletVisibleLimit += 60;
      updateOutletResults();
      return;
    }

    if (target.id === "btn-outlet-changes-load-more") {
      state.outletChangesVisibleLimit += 30;
      updateOutletChangesResults();
      return;
    }

    if (target.id === "btn-outlet-changes-show-all") {
      state.outletChangesVisibleLimit = Math.max(30, getFilteredOutletChanges().length);
      updateOutletChangesResults();
      return;
    }

    if (target.dataset.pickCategory) {
      state.draftCategory = target.dataset.pickCategory;
      state.draftCategoryTouched = true;
      syncDraftCategoryPickersDom();
      return;
    }

    if (target.dataset.pickOwner) {
      state.draftOwner = target.dataset.pickOwner;
      saveDefaultOwner(state.session?.user?.id, state.draftOwner);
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
      exportShoppingCsv(state.items, Number(state.settings.jpy_rate) || 0.215, {
        includePrivate: state.exportIncludePrivate,
      });
      showToast("已下載 CSV 檔案");
      return;
    }

    if (target.id === "close-lightbox") {
      closeLightboxModal();
      return;
    }

    if (target.id === "btn-lightbox-clerk-mode" && state.lightbox) {
      state.lightbox.clerkMode = !state.lightbox.clerkMode;
      state.lightbox.zoomed = false;
      renderModalRoot();
      requestAnimationFrame(() => document.getElementById("btn-lightbox-clerk-mode")?.focus());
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
      state.editImageUrl = "";
      state.removeEditImage = true;
      state.editImageAnalysisSeq += 1;
      state.editImageAnalyzing = false;
      state.editImageStatusText = "";
      state.editImageStatusIsError = false;
      updateEditMediaRow();
      return;
    }

    if (target.id === "btn-edit-delete-item" && state.editingItem) {
      if (!state.editDeleteConfirmArmed) {
        state.editDeleteConfirmArmed = true;
        target.textContent = "再點一次確認刪除";
        target.classList.remove("btn-danger");
        target.classList.add("btn-danger-solid");
        clearTimeout(editDeleteTimer);
        editDeleteTimer = setTimeout(() => {
          state.editDeleteConfirmArmed = false;
          const delBtn = document.getElementById("btn-edit-delete-item");
          if (delBtn) {
            delBtn.textContent = "刪除商品";
            delBtn.classList.remove("btn-danger-solid");
            delBtn.classList.add("btn-danger");
          }
        }, 3500);
        return;
      }
      clearTimeout(editDeleteTimer);
      const targetId = state.editingItem.id;
      const ok = await deleteShoppingItemById(targetId, { skipConfirm: true });
      if (ok) closeEditModal();
      return;
    }

    const action = target.dataset.action;
    if (action === "retry-img") {
      e.preventDefault();
      e.stopPropagation();
      const src = safeExternalUrl(target.dataset.imgSrc);
      if (!src) return;
      const fallback = safeExternalUrl(target.dataset.fallbackSrc || src);
      const nextImg = document.createElement("img");
      if (target.dataset.imgId) nextImg.id = target.dataset.imgId;
      nextImg.src = src;
      nextImg.alt = target.dataset.imgAlt || "";
      nextImg.loading = "eager";
      nextImg.referrerPolicy = "no-referrer";
      if (fallback) nextImg.dataset.fallbackSrc = fallback;
      nextImg.dataset.retryCount = "1";
      target.replaceWith(nextImg);
      return;
    }
    if (action === "toggle-bought" || action === "lightbox-toggle-bought") {
      handleToggleBought(target.dataset.id);
      return;
    }
    if (action === "qty-inc") {
      handleChangeQuantity(target.dataset.id, 1);
      return;
    }
    if (action === "qty-dec") {
      handleChangeQuantity(target.dataset.id, -1);
      return;
    }
    if (action === "delete-item") {
      deleteShoppingItemById(target.dataset.id);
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
    if (action === "add-outlet-change") {
      handleAddOutletChangeToList(target.dataset.changeId);
      return;
    }
    if (action === "change-lightbox") {
      const ch = state.outletChanges.find((c) => String(c.id) === String(target.dataset.changeId));
      if (!ch) return;
      const current = getOutletChangeCurrentStatus(ch);
      const matched = current.matchedProd;
      const priceText =
        ch.old_price && ch.new_price
          ? (ch.old_price === ch.new_price
              ? formatJpy(ch.new_price)
              : `${formatJpy(ch.old_price)} → ${formatJpy(ch.new_price)}`)
          : ch.new_price_str || formatJpy(ch.new_price) || "";
      state.lastFocusBeforeModal = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      state.lightbox = {
        src: safeExternalUrl(matched?.image_url || ch.image_url),
        title: `${ch.brand}｜${ch.name}`,
        note: [priceText, current.label].filter(Boolean).join(" · "),
        url: ch.url || matched?.url,
      };
      renderModalRoot();
      requestAnimationFrame(() => document.getElementById("close-lightbox")?.focus());
      return;
    }
    if (action === "outlet-lightbox") {
      const prod = state.outletProducts.find((p) => p.url_key === target.dataset.urlKey);
      if (!prod) return;
      const colorStock =
        typeof prod.total_colors === "number" &&
        prod.total_colors > 1 &&
        typeof prod.available_colors === "number"
          ? `${prod.available_colors}/${prod.total_colors} 色有貨`
          : "";
      const noteParts = [
        prod.sale_price_str || "",
        prod.stock_status,
        colorStock,
        String(prod.promo_note || "").trim(),
      ].filter(Boolean);
      state.lastFocusBeforeModal = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      state.lightbox = {
        src: safeExternalUrl(prod.image_url),
        title: `${prod.brand}｜${prod.name}`,
        note: noteParts.join(" · "),
        url: prod.url,
      };
      renderModalRoot();
      requestAnimationFrame(() => document.getElementById("close-lightbox")?.focus());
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
    if (
      e.target.id === "shop-search" ||
      e.target.id === "outlet-search" ||
      e.target.id === "outlet-changes-search"
    ) {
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
      state.outletVisibleLimit = 60;
      clearTimeout(outletSearchTimer);
      updateOutletResults();
    } else if (e.target.id === "outlet-changes-search") {
      delete e.target.dataset.composing;
      state.outletChangesSearch = e.target.value;
      state.outletChangesVisibleLimit = 30;
      clearTimeout(outletChangesSearchTimer);
      updateOutletChangesResults();
    }
  });

  root.addEventListener("input", (e) => {
    const el = e.target;
    if (el.id === "draft-title") {
      // If a companion pastes a share text or URL into the title field, move the URL over and fetch metadata.
      const { url: extractedUrl, titleHint } = extractShareTextAndUrl(el.value);
      if (extractedUrl && !state.draftUrl.trim()) {
        state.draftUrl = extractedUrl;
        const urlEl = document.getElementById("draft-url");
        if (urlEl) urlEl.value = extractedUrl;
        el.value = titleHint;
        state.draftTitle = titleHint;
        if (titleHint) {
          state.autoFilledMeta.title = titleHint;
          state.autoFilledMeta.titleSource = "share";
        }
        syncDraftRefetchBtn();
        clearTimeout(urlMetaTimer);
        urlMetaTimer = setTimeout(() => handleFetchUrlMeta(extractedUrl), 300);
      } else {
        state.draftTitle = el.value;
      }
      syncComposerDraftBadge();
      updateComposerDupWarning();
    } else if (el.id === "draft-url") {
      const { url: extractedUrl, titleHint } = extractShareTextAndUrl(el.value);
      if (extractedUrl && extractedUrl !== el.value.trim()) {
        el.value = extractedUrl;
        const canReplaceTitle = canAutoFillField(
          state.draftTitle.trim(),
          state.autoFilledMeta.title,
          state.autoFilledMeta.titleSource,
          "share"
        );
        if (canReplaceTitle && titleHint) {
          state.draftTitle = titleHint;
          state.autoFilledMeta.title = titleHint;
          state.autoFilledMeta.titleSource = "share";
          const titleEl = document.getElementById("draft-title");
          if (titleEl) titleEl.value = titleHint;
        }
      }
      state.draftUrl = el.value;
      syncComposerDraftBadge();
      syncDraftRefetchBtn();
      updateComposerDupWarning();
      clearTimeout(urlMetaTimer);
      const clean = safeExternalUrl(state.draftUrl);
      if (clean) {
        urlMetaTimer = setTimeout(() => handleFetchUrlMeta(clean), 450);
      } else {
        state.metaRequestSeq += 1;
        clearStaleAutoFilledDraftFields();
        state.lastFetchedMetaUrl = "";
        if (state.metaStatusText) {
          state.metaStatusText = "";
          state.metaStatusIsError = false;
        }
        updateComposerMediaRow();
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
      state.outletVisibleLimit = 60;
      clearTimeout(outletSearchTimer);
      outletSearchTimer = setTimeout(() => updateOutletResults(), 160);
    } else if (el.id === "outlet-changes-search") {
      if (el.dataset.composing === "1" || e.isComposing) return;
      state.outletChangesSearch = el.value;
      state.outletChangesVisibleLimit = 30;
      clearTimeout(outletChangesSearchTimer);
      outletChangesSearchTimer = setTimeout(() => updateOutletChangesResults(), 160);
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
      state.editingDraft[el.name] = el.type === "checkbox" ? el.checked : el.value;
      if (el.name === "product_url") syncEditFetchBtn();
      if (el.name === "owner_name") {
        document.querySelectorAll("[data-edit-pick-owner]").forEach((btn) => {
          btn.setAttribute("aria-pressed", btn.dataset.editPickOwner === el.value ? "true" : "false");
        });
      }
    }
  });

  root.addEventListener("change", (e) => {
    const el = e.target;
    if (el.id === "draft-file") {
      const file = el.files?.[0];
      if (!file) return;
      applyDraftImageFile(file);
    } else if (el.id === "edit-file") {
      const file = el.files?.[0];
      if (!file) return;
      applyEditImageFile(file);
    } else if (el.id === "input-import-zip") {
      const file = el.files?.[0];
      el.value = "";
      if (file) handleImportZip(file);
    } else if (el.id === "shop-status-filter") {
      state.shopStatusFilter = el.value;
      updateShoppingResults();
    } else if (el.id === "shop-visibility-filter") {
      state.shopVisibilityFilter = el.value;
      updateShoppingResults();
    } else if (el.id === "draft-private") {
      state.draftPrivate = el.checked;
      if (el.checked && state.imageAnalyzing && state.imageAnalysisIsAuto) {
        state.imageAnalysisSeq += 1;
        state.imageAnalyzing = false;
        state.imageAnalysisIsAuto = false;
        state.imageStatusText = "私密項目不自動雲端辨識，需要時可點「AI 辨識」";
        state.imageStatusIsError = false;
        updateComposerMediaRow();
      }
    } else if (el.id === "outlet-add-private") {
      state.outletAddPrivate = el.checked;
    } else if (el.id === "export-include-private") {
      state.exportIncludePrivate = el.checked;
    } else if (el.id === "set-privacy-auto-hide") {
      setPrivacyAutoHide(el.checked);
      if (!el.checked && !state.privateRevealed) {
        togglePrivateReveal(true);
      }
      showToast(el.checked ? "已啟用防窺模式（重開／離開逾 2 分鐘自動隱藏）" : "已關閉自動防窺隱藏");
    } else if (el.id === "shop-cat-filter") {
      state.shopCategoryFilter = el.value;
      updateShoppingResults();
    } else if (el.id === "shop-owner-filter") {
      state.shopOwnerFilter = el.value;
      updateShoppingResults();
    } else if (el.id === "shop-trip-filter") {
      state.shopTripFilter = el.value;
      updateShoppingResults();
    } else if (el.id === "shop-sort") {
      state.shopSort = el.value;
      updateShoppingResults();
    } else if (el.id === "outlet-brand") {
      state.outletBrand = el.value;
      state.outletVisibleLimit = 60;
      updateOutletResults();
    } else if (el.id === "outlet-type") {
      state.outletType = el.value;
      state.outletVisibleLimit = 60;
      updateOutletResults();
    } else if (el.id === "outlet-change-filter") {
      state.outletChangeFilter = el.value;
      state.outletVisibleLimit = 60;
      updateOutletResults();
    } else if (el.id === "outlet-sort") {
      state.outletSort = el.value;
      state.outletVisibleLimit = 60;
      updateOutletResults();
    } else if (el.id === "outlet-in-stock" || el.id === "outlet-in-stock-mobile") {
      state.outletOnlyInStock = el.checked;
      state.outletVisibleLimit = 60;
      const other = document.getElementById(
        el.id === "outlet-in-stock" ? "outlet-in-stock-mobile" : "outlet-in-stock"
      );
      if (other) other.checked = el.checked;
      updateOutletResults();
    } else if (el.id === "outlet-changes-type") {
      state.outletChangesType = el.value;
      state.outletChangesVisibleLimit = 30;
      updateOutletChangesResults();
    } else if (el.id === "outlet-changes-brand") {
      state.outletChangesBrand = el.value;
      state.outletChangesVisibleLimit = 30;
      updateOutletChangesResults();
    } else if (el.id === "outlet-changes-item-type") {
      state.outletChangesItemType = el.value;
      state.outletChangesVisibleLimit = 30;
      updateOutletChangesResults();
    } else if (el.id === "outlet-changes-in-stock" || el.id === "outlet-changes-in-stock-mobile") {
      state.outletChangesOnlyInStock = el.checked;
      state.outletChangesVisibleLimit = 30;
      const other = document.getElementById(
        el.id === "outlet-changes-in-stock" ? "outlet-changes-in-stock-mobile" : "outlet-changes-in-stock"
      );
      if (other) other.checked = el.checked;
      updateOutletChangesResults();
    } else if (el.id === "outlet-changes-sort") {
      state.outletChangesSort = el.value;
      state.outletChangesVisibleLimit = 30;
      updateOutletChangesResults();
    } else if (el.id === "outlet-default-owner") {
      state.draftOwner = el.value;
      saveDefaultOwner(state.session?.user?.id, state.draftOwner);
    } else if (el.id === "set-sync-pending-trip") {
      state.settingsSyncPendingTrip = el.checked;
    } else if (el.closest("#edit-form") && state.editingDraft && el.name) {
      state.editingDraft[el.name] = el.type === "checkbox" ? el.checked : el.value;
      if (el.name === "product_url") syncEditFetchBtn();
      if (el.name === "owner_name") {
        document.querySelectorAll("[data-edit-pick-owner]").forEach((btn) => {
          btn.setAttribute("aria-pressed", btn.dataset.editPickOwner === el.value ? "true" : "false");
        });
      }
    }
  });

  // <details> toggle and <img error> do not bubble, so capture phase is required.
  root.addEventListener(
    "toggle",
    (e) => {
      if (e.target.id === "composer-extra") {
        state.draftExtraOpen = Boolean(e.target.open);
      } else if (e.target.id === "owner-breakdown-details") {
        state.ownerBreakdownOpen = Boolean(e.target.open);
      }
    },
    true
  );

  const findDropZone = (target) => {
    if (!(target instanceof Element)) return null;
    return target.closest("#edit-modal-card, #shopping-composer");
  };

  root.addEventListener("dragover", (e) => {
    const zone = findDropZone(e.target);
    if (!zone) return;
    if (!e.dataTransfer?.types?.includes("Files")) return;
    e.preventDefault();
    zone.classList.add("is-dragover");
  });

  root.addEventListener("dragleave", (e) => {
    const zone = findDropZone(e.target);
    if (!zone) return;
    if (e.relatedTarget instanceof Node && zone.contains(e.relatedTarget)) return;
    zone.classList.remove("is-dragover");
  });

  root.addEventListener("drop", (e) => {
    const zone = findDropZone(e.target);
    if (!zone) return;
    zone.classList.remove("is-dragover");
    const imgFile = extractDroppedImage(e);
    if (!imgFile) return;
    e.preventDefault();
    if (zone.id === "edit-modal-card" && state.editingItem) {
      applyEditImageFile(imgFile, "已拖曳替換圖片，按「儲存變更」即可套用");
    } else if (zone.id === "shopping-composer") {
      applyDraftImageFile(imgFile, "已拖曳加入圖片，按「＋ 加入清單」即可儲存");
    }
  });

  root.addEventListener(
    "error",
    (e) => {
      const img = e.target;
      if (!(img instanceof HTMLImageElement)) return;
      if (!img.closest(".item-thumb-btn, .outlet-img-btn, .change-thumb-btn, .preview-thumb-wrap, .lightbox-card")) return;

      const origSrc = safeExternalUrl(img.dataset.fallbackSrc || img.currentSrc || img.src);
      const currentSrc = safeExternalUrl(img.currentSrc || img.src);
      const isChangeThumb = Boolean(img.closest(".change-thumb-btn"));

      // Auto-retry once (falling back to unresized original URL if CDN width param failed, or brief delay for flaky mobile networks).
      if (img.dataset.retryCount !== "1" && origSrc) {
        img.dataset.retryCount = "1";
        let retrySrc = origSrc;
        if (origSrc === currentSrc) {
          try {
            const u = new URL(currentSrc);
            u.searchParams.set("_r", "1");
            retrySrc = u.toString();
          } catch {
            retrySrc = currentSrc;
          }
        }
        setTimeout(() => {
          if (!img.isConnected) return;
          img.src = retrySrc;
        }, 800);
        return;
      }

      const placeholder = document.createElement("span");
      if (isChangeThumb) {
        placeholder.className = "thumb-placeholder";
        placeholder.textContent = "無圖";
      } else if (origSrc) {
        placeholder.className = "thumb-placeholder is-retryable";
        placeholder.textContent = "圖片無法載入\n點擊重試";
        placeholder.dataset.action = "retry-img";
        placeholder.dataset.imgSrc = origSrc;
        placeholder.dataset.fallbackSrc = origSrc;
        placeholder.dataset.imgAlt = img.alt || "";
        if (img.id) placeholder.dataset.imgId = img.id;
      } else {
        placeholder.className = "thumb-placeholder";
        placeholder.textContent = "圖片無法載入";
      }
      img.replaceWith(placeholder);
    },
    true
  );
}

window.addEventListener("scroll", syncScrollTopBtn, { passive: true });

window.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (state.lightbox) {
    closeLightboxModal();
  } else if (state.editingItem && !state.savingEdit) {
    closeEditModal();
  }
});

window.addEventListener("paste", (e) => {
  if (!state.session || state.lightbox) return;
  const imgFile = extractClipboardImage(e);
  if (!imgFile) return;

  if (state.editingItem) {
    applyEditImageFile(imgFile, "已貼上剪貼簿圖片，按「儲存變更」即可套用");
    return;
  }

  if (state.activeTab !== "shopping") return;
  applyDraftImageFile(imgFile, "已貼上剪貼簿圖片，按「＋ 加入清單」即可儲存");
});

window.addEventListener("online", () => {
  state.isOffline = false;
  if (state.session) {
    loadAllData({ silent: true }).then(() => renderMainShell());
  } else {
    renderMainShell();
  }
});

window.addEventListener("offline", () => {
  state.isOffline = true;
  if (state.session) renderMainShell();
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") {
    lastHiddenAt = Date.now();
    return;
  }
  if (document.visibilityState !== "visible" || !state.session) return;

  if (
    state.privacyAutoHide &&
    state.privateRevealed &&
    lastHiddenAt > 0 &&
    Date.now() - lastHiddenAt >= 2 * 60_000
  ) {
    togglePrivateReveal(false);
  }
  lastHiddenAt = 0;

  if (state.isOffline) return;
  const stale = Date.now() - state.lastSyncAt > 30_000;
  const hasExpiredImg = state.items.some((i) => i.image_path && !getCachedSignedImageUrl(i.image_path));
  if (stale || hasExpiredImg) {
    refreshShoppingAndSettingsSilently().catch(() => {});
  }
  if (state.activeTab === "outlet" && Date.now() - state.lastOutletSyncAt > 5 * 60_000) {
    refreshOutletSilently().catch(() => {});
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
  if (state.session) {
    await consumePendingWebShare();
  }

  supabase.auth.onAuthStateChange((_event, session) => {
    const prevId = state.session?.user?.id || null;
    const nextId = session?.user?.id || null;
    state.session = session;
    if (nextId && nextId !== prevId) {
      loadAllData().then(async () => {
        setupRealtime();
        render();
        await consumePendingWebShare();
      });
    } else if (!nextId && prevId) {
      teardownRealtime();
      clearSignedUrlCache();
      clearOfflineImageCache();
      resetSessionState();
      render();
    }
  });
}

bootstrap();
