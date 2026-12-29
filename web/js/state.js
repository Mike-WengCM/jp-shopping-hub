import {
  classifyOutletType,
  DEFAULT_CATEGORIES,
  DEFAULT_SETTINGS,
  normalizeTagList,
  OUTLET_TYPE_ALIASES,
  THEME_KEY,
} from "./constants.js";
import { getCachedSignedImageUrl } from "./supabaseClient.js";
import { canonicalizeProductUrl, safeExternalUrl } from "./utils.js";

export function getInitialTheme() {
  const saved = localStorage.getItem(THEME_KEY);
  if (saved === "dark" || saved === "light") return saved;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  localStorage.setItem(THEME_KEY, theme);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", theme === "dark" ? "#121417" : "#1e3a5f");
}

const BOUGHT_COLLAPSED_KEY = "jp_shop_bought_collapsed_v1";
const PRIVACY_AUTO_HIDE_KEY = "jp_shop_privacy_auto_hide_v1";

function getInitialBoughtCollapsed() {
  try {
    return localStorage.getItem(BOUGHT_COLLAPSED_KEY) === "1";
  } catch {
    return false;
  }
}

export function setBoughtSectionCollapsed(collapsed) {
  state.boughtSectionCollapsed = Boolean(collapsed);
  try {
    localStorage.setItem(BOUGHT_COLLAPSED_KEY, state.boughtSectionCollapsed ? "1" : "0");
  } catch {
    // Ignore storage errors.
  }
}

function getInitialPrivacyAutoHide() {
  try {
    return localStorage.getItem(PRIVACY_AUTO_HIDE_KEY) !== "0";
  } catch {
    return true;
  }
}

export function setPrivacyAutoHide(enabled) {
  state.privacyAutoHide = Boolean(enabled);
  try {
    localStorage.setItem(PRIVACY_AUTO_HIDE_KEY, state.privacyAutoHide ? "1" : "0");
  } catch {
    // Ignore storage errors.
  }
}

const initialPrivacyAutoHide = getInitialPrivacyAutoHide();

export const state = {
  loading: true,
  theme: getInitialTheme(),
  refreshing: false,
  lastSyncAt: 0,
  session: null,
  activeTab: "shopping", // shopping | outlet | settings
  settings: {
    jpy_rate: DEFAULT_SETTINGS.jpy_rate,
    active_trip: DEFAULT_SETTINGS.active_trip,
    owners: [...DEFAULT_SETTINGS.owners],
    categories: [...DEFAULT_SETTINGS.categories],
  },

  // Settings draft (tag chips + rate/trip)
  settingsDraftRate: String(DEFAULT_SETTINGS.jpy_rate),
  settingsDraftTrip: DEFAULT_SETTINGS.active_trip,
  settingsSyncPendingTrip: true,
  settingsDraftOwners: [...DEFAULT_SETTINGS.owners],
  settingsDraftCategories: [...DEFAULT_SETTINGS.categories],
  settingsOwnerInput: "",
  settingsCategoryInput: "",
  settingsDirty: false,
  savingSettings: false,
  fetchingFxRate: false,

  // Shopping data
  items: [],
  shopSearch: "",
  shopStatusFilter: "all", // all | pending | bought
  shopVisibilityFilter: "all", // all | shared | private
  shopCategoryFilter: "all",
  shopOwnerFilter: "all",
  shopTripFilter: "all",
  shopSort: "default", // default | price_asc | price_desc | category
  shopFiltersMobileOpen: false,
  boughtSectionCollapsed: getInitialBoughtCollapsed(),
  ownerBreakdownOpen: false,
  privacyAutoHide: initialPrivacyAutoHide,
  privateRevealed: !initialPrivacyAutoHide,
  inFlightItemIds: new Set(),

  // Connectivity / offline cache
  isOffline: typeof navigator !== "undefined" ? !navigator.onLine : false,
  usingOfflineCache: false,
  loadAllSeq: 0,

  // Composer state
  composerMobileOpen: false,
  draftTitle: "",
  draftUrl: "",
  draftCategory: DEFAULT_CATEGORIES[0],
  draftOwner: DEFAULT_SETTINGS.owners[0],
  draftPriceJpy: "",
  draftQty: "1",
  draftNote: "",
  draftTrip: "",
  draftPrivate: false,
  draftExtraOpen: false,
  draftCategoryTouched: false,
  draftImageFile: null,
  draftImagePreview: "",
  draftImageUrl: "",
  metaFetching: false,
  metaStatusText: "",
  metaStatusIsError: false,
  metaRequestSeq: 0,
  lastFetchedMetaUrl: "",
  imageAnalyzing: false,
  imageAnalysisIsAuto: false,
  imageStatusText: "",
  imageStatusIsError: false,
  imageAnalysisSeq: 0,
  autoFilledMeta: {
    title: "",
    titleSource: "",
    imageUrl: "",
    imageSource: "",
    priceJpy: "",
    priceSource: "",
    category: "",
    categorySource: "",
    note: "",
    noteSource: "",
  },
  savingDraft: false,

  // Outlet data
  outletMode: "products", // products | changes
  outletProducts: [],
  outletChanges: [],
  outletPromos: { mk: null, coach: null },
  outletBrand: "all",
  outletType: "all",
  outletOnlyInStock: true,
  outletChangeFilter: "all", // all | drop | restock | new
  outletSearch: "",
  outletSort: "default",
  outletFiltersMobileOpen: false,
  outletVisibleLimit: 60,
  outletChangesBrand: "all",
  outletChangesType: "all", // all | drop | restock | new | increase
  outletChangesItemType: "all",
  outletChangesSort: "default", // default | drop_pct | price_asc | price_desc
  outletChangesSearch: "",
  outletChangesOnlyInStock: true,
  outletChangesFiltersMobileOpen: false,
  outletChangesVisibleLimit: 30,
  outletAddPrivate: false,
  lastOutletSyncAt: 0,
  addingOutletUrl: "",

  // Modals
  lightbox: null, // { id, isShoppingItem, isBought, isPrivate, priceJpy, qty, category, ownerName, src, title, note, url }
  editingItem: null,
  editingDraft: null,
  editImageFile: null,
  editImagePreview: "",
  editImageUrl: "",
  removeEditImage: false,
  editMetaFetching: false,
  editMetaRequestSeq: 0,
  editImageAnalyzing: false,
  editImageStatusText: "",
  editImageStatusIsError: false,
  editImageAnalysisSeq: 0,
  editAutoFilledMeta: {
    title: "",
    titleSource: "",
    imageUrl: "",
    imageSource: "",
    priceJpy: "",
    priceSource: "",
    category: "",
    categorySource: "",
    note: "",
    noteSource: "",
  },
  editDeleteConfirmArmed: false,
  savingEdit: false,
  lastFocusBeforeModal: null,

  // Backup busy flags
  backupBusy: false,
  backupStatusText: "",
  exportIncludePrivate: true,
  authError: "",
  authSubmitting: false,
};

export function syncSettingsDraftFromState(force = false) {
  if (!force && state.settingsDirty) return;
  state.settingsDraftRate = String(state.settings.jpy_rate);
  state.settingsDraftTrip = state.settings.active_trip;
  state.settingsDraftOwners = [...state.settings.owners];
  state.settingsDraftCategories = [...state.settings.categories];
  state.settingsOwnerInput = "";
  state.settingsCategoryInput = "";
  state.settingsDirty = false;
}

const DEFAULT_OWNER_KEY_PREFIX = "jp_shop_default_owner_v1_";

export function getSavedDefaultOwner(userId) {
  if (!userId) return "";
  try {
    return localStorage.getItem(`${DEFAULT_OWNER_KEY_PREFIX}${userId}`) || "";
  } catch {
    return "";
  }
}

export function saveDefaultOwner(userId, owner) {
  if (!userId || !owner) return;
  try {
    localStorage.setItem(`${DEFAULT_OWNER_KEY_PREFIX}${userId}`, owner);
  } catch {
    // Ignore storage quota errors.
  }
}

export function applyLoadedSettings(rawValue) {
  const val = rawValue && typeof rawValue === "object" ? rawValue : {};
  const jpyRate = Number(val.jpy_rate);
  const activeTrip = String(val.active_trip || "").trim() || DEFAULT_SETTINGS.active_trip;
  const owners = normalizeTagList(val.owners, DEFAULT_SETTINGS.owners);
  const categories = normalizeTagList(val.categories, DEFAULT_CATEGORIES);

  state.settings = {
    jpy_rate: Number.isFinite(jpyRate) && jpyRate > 0 ? jpyRate : DEFAULT_SETTINGS.jpy_rate,
    active_trip: activeTrip,
    owners,
    categories,
  };

  const savedOwner = getSavedDefaultOwner(state.session?.user?.id);
  if (savedOwner && owners.includes(savedOwner)) {
    state.draftOwner = savedOwner;
  } else if (!owners.includes(state.draftOwner)) {
    state.draftOwner = owners[0];
  }
  if (!categories.includes(state.draftCategory)) {
    state.draftCategory = categories[0];
  }
  if (!state.draftTrip) {
    state.draftTrip = activeTrip;
  }
  syncSettingsDraftFromState(false);
}

export function revokeDraftPreview() {
  if (state.draftImagePreview && state.draftImagePreview.startsWith("blob:")) {
    URL.revokeObjectURL(state.draftImagePreview);
  }
}

export function revokeEditPreview() {
  if (state.editImagePreview && state.editImagePreview.startsWith("blob:")) {
    URL.revokeObjectURL(state.editImagePreview);
  }
}

export function resetDraft() {
  revokeDraftPreview();
  state.draftTitle = "";
  state.draftUrl = "";
  state.draftPriceJpy = "";
  state.draftQty = "1";
  state.draftNote = "";
  state.draftPrivate = false;
  state.draftCategoryTouched = false;
  state.draftImageFile = null;
  state.draftImagePreview = "";
  state.draftImageUrl = "";
  state.metaFetching = false;
  state.metaStatusText = "";
  state.metaStatusIsError = false;
  state.metaRequestSeq += 1;
  state.lastFetchedMetaUrl = "";
  state.imageAnalyzing = false;
  state.imageAnalysisIsAuto = false;
  state.imageStatusText = "";
  state.imageStatusIsError = false;
  state.imageAnalysisSeq += 1;
  state.autoFilledMeta = createEmptyAutoFilledMeta();
}

export function createEmptyAutoFilledMeta() {
  return {
    title: "",
    titleSource: "",
    imageUrl: "",
    imageSource: "",
    priceJpy: "",
    priceSource: "",
    category: "",
    categorySource: "",
    note: "",
    noteSource: "",
  };
}

export function resetSessionState() {
  resetDraft();
  revokeEditPreview();
  state.session = null;
  state.items = [];
  state.outletProducts = [];
  state.outletChanges = [];
  state.outletPromos = { mk: null, coach: null };
  state.inFlightItemIds = new Set();
  state.usingOfflineCache = false;
  state.loadAllSeq += 1;
  state.lightbox = null;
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
  state.savingEdit = false;
  state.savingDraft = false;
  state.lastFocusBeforeModal = null;
  state.draftTrip = "";
  state.outletAddPrivate = false;
  state.shopVisibilityFilter = "all";
  state.privateRevealed = !state.privacyAutoHide;
  state.settingsDirty = false;
  state.lastSyncAt = 0;
  state.lastOutletSyncAt = 0;
}

export function getItemImageSrc(item) {
  if (item?.image_path) {
    const signed = getCachedSignedImageUrl(item.image_path, {
      allowExpired: Boolean(state.isOffline || state.usingOfflineCache),
    });
    if (signed) return signed;
  }
  return safeExternalUrl(item?.image_url);
}

export function getVisibleShoppingItems() {
  return state.privateRevealed ? state.items : state.items.filter((i) => !i.is_private);
}

export function getAllCategories() {
  return [...new Set([...state.settings.categories, ...getVisibleShoppingItems().map((i) => i.category).filter(Boolean)])];
}

export function getAllOwners() {
  return [...new Set([...state.settings.owners, ...getVisibleShoppingItems().map((i) => i.owner_name).filter(Boolean)])];
}

export function getAllTrips() {
  return [...new Set([state.settings.active_trip, ...getVisibleShoppingItems().map((i) => i.trip_name).filter(Boolean)])];
}

export function canEditItemPrivacy(item) {
  const userId = state.session?.user?.id;
  if (!userId || !item) return false;
  return item.created_by === userId;
}

export function hasActiveShoppingFilter() {
  return Boolean(
    state.shopSearch.trim() ||
      state.shopStatusFilter !== "all" ||
      state.shopVisibilityFilter !== "all" ||
      state.shopCategoryFilter !== "all" ||
      state.shopOwnerFilter !== "all" ||
      state.shopTripFilter !== "all"
  );
}

export function countActiveShoppingSecondaryFilters() {
  let n = 0;
  if (state.shopVisibilityFilter !== "all") n += 1;
  if (state.shopCategoryFilter !== "all") n += 1;
  if (state.shopOwnerFilter !== "all") n += 1;
  if (state.shopTripFilter !== "all") n += 1;
  if (state.shopSort !== "default") n += 1;
  return n;
}

export function getOwnerBreakdownSummary() {
  const ownersOrder = [...getAllOwners(), ""];
  const map = new Map();
  for (const name of ownersOrder) {
    map.set(name, {
      owner: name || "未指定對象",
      pendingCount: 0,
      pendingJpy: 0,
      boughtCount: 0,
      boughtJpy: 0,
    });
  }

  for (const item of getVisibleShoppingItems()) {
    const key = String(item.owner_name || "").trim();
    if (!map.has(key)) {
      map.set(key, {
        owner: key || "未指定對象",
        pendingCount: 0,
        pendingJpy: 0,
        boughtCount: 0,
        boughtJpy: 0,
      });
    }
    const row = map.get(key);
    const qty = Math.max(1, Number(item.quantity) || 1);
    const sub = (Number(item.price_jpy) || 0) * qty;
    if (item.is_bought) {
      row.boughtCount += 1;
      row.boughtJpy += sub;
    } else {
      row.pendingCount += 1;
      row.pendingJpy += sub;
    }
  }

  return [...map.values()].filter((r) => r.pendingCount > 0 || r.boughtCount > 0);
}

export function findSimilarShoppingItems({ title = "", productUrl = "", excludeId = "" } = {}) {
  const cleanUrlKey = canonicalizeProductUrl(productUrl);
  const normTitle = String(title || "").trim().toLowerCase().replace(/\s+/g, " ");
  if (!cleanUrlKey && normTitle.length < 2) return [];

  const matches = [];
  for (const item of getVisibleShoppingItems()) {
    if (excludeId && item.id === excludeId) continue;
    const itemUrlKey = canonicalizeProductUrl(item.product_url);
    const urlHit = Boolean(cleanUrlKey && itemUrlKey && cleanUrlKey === itemUrlKey);
    const itemTitle = String(item.title || "").trim().toLowerCase().replace(/\s+/g, " ");
    const titleHit =
      normTitle.length >= 2 &&
      itemTitle.length >= 2 &&
      (itemTitle === normTitle ||
        (normTitle.length >= 4 && (itemTitle.includes(normTitle) || normTitle.includes(itemTitle))));
    if (urlHit || titleHit) {
      matches.push({ item, reason: urlHit ? "url" : "title" });
    }
  }
  return matches.slice(0, 3);
}

export function sortShoppingItemsList(items) {
  const list = [...items];
  list.sort((a, b) => {
    if (Boolean(a.is_bought) !== Boolean(b.is_bought)) {
      return a.is_bought ? 1 : -1;
    }
    if (state.shopSort === "price_asc") {
      const pa = typeof a.price_jpy === "number" ? a.price_jpy * Math.max(1, Number(a.quantity) || 1) : 9e12;
      const pb = typeof b.price_jpy === "number" ? b.price_jpy * Math.max(1, Number(b.quantity) || 1) : 9e12;
      if (pa !== pb) return pa - pb;
    } else if (state.shopSort === "price_desc") {
      const pa = typeof a.price_jpy === "number" ? a.price_jpy * Math.max(1, Number(a.quantity) || 1) : -1;
      const pb = typeof b.price_jpy === "number" ? b.price_jpy * Math.max(1, Number(b.quantity) || 1) : -1;
      if (pa !== pb) return pb - pa;
    } else if (state.shopSort === "category") {
      const cmp = String(a.category || "其他").localeCompare(String(b.category || "其他"), "zh-Hant");
      if (cmp !== 0) return cmp;
    }
    const ta = String(a.created_at || "");
    const tb = String(b.created_at || "");
    if (ta !== tb) return tb.localeCompare(ta);
    return String(a.id || "").localeCompare(String(b.id || ""));
  });
  return list;
}

export function getFilteredShoppingItems() {
  const kw = state.shopSearch.trim().toLowerCase();
  const filtered = getVisibleShoppingItems().filter((item) => {
    if (state.shopStatusFilter === "pending" && item.is_bought) return false;
    if (state.shopStatusFilter === "bought" && !item.is_bought) return false;
    if (state.shopVisibilityFilter === "shared" && item.is_private) return false;
    if (state.shopVisibilityFilter === "private" && !item.is_private) return false;
    if (state.shopCategoryFilter !== "all" && item.category !== state.shopCategoryFilter) return false;
    if (state.shopOwnerFilter !== "all" && item.owner_name !== state.shopOwnerFilter) return false;
    if (state.shopTripFilter !== "all" && item.trip_name !== state.shopTripFilter) return false;
    if (kw) {
      const text = `${item.title} ${item.note} ${item.category} ${item.owner_name}`.toLowerCase();
      if (!text.includes(kw)) return false;
    }
    return true;
  });
  return sortShoppingItemsList(filtered);
}

const OFFLINE_LEGACY_V1_PREFIX = "jp_shop_offline_cache_v1_";
const OFFLINE_ITEMS_PREFIX = "jp_shop_offline_items_v2_";
const OFFLINE_OUTLET_PREFIX = "jp_shop_offline_outlet_v2_";

export function saveOfflineCache(userId) {
  if (!userId) return;
  const savedAt = Date.now();
  // Persist critical shopping list & settings independently from large Outlet catalog.
  try {
    const itemsPayload = {
      savedAt,
      settings: state.settings,
      items: state.items,
    };
    localStorage.setItem(`${OFFLINE_ITEMS_PREFIX}${userId}`, JSON.stringify(itemsPayload));
    localStorage.removeItem(`${OFFLINE_LEGACY_V1_PREFIX}${userId}`);
  } catch {
    // Ignore localStorage quota exceeded errors.
  }

  try {
    const outletPayload = {
      savedAt,
      outletProducts: state.outletProducts,
      outletChanges: state.outletChanges,
      outletPromos: state.outletPromos,
    };
    localStorage.setItem(`${OFFLINE_OUTLET_PREFIX}${userId}`, JSON.stringify(outletPayload));
  } catch {
    // Outlet catalog may exceed quota on small browsers; shopping cache remains intact.
  }
}

export function loadOfflineCache(userId) {
  if (!userId) return null;
  let itemsData = null;
  let outletData = null;

  try {
    const rawItems = localStorage.getItem(`${OFFLINE_ITEMS_PREFIX}${userId}`);
    if (rawItems) {
      const parsed = JSON.parse(rawItems);
      if (parsed && typeof parsed === "object") itemsData = parsed;
    }
  } catch {
    // Ignore malformed cache.
  }

  try {
    const rawOutlet = localStorage.getItem(`${OFFLINE_OUTLET_PREFIX}${userId}`);
    if (rawOutlet) {
      const parsed = JSON.parse(rawOutlet);
      if (parsed && typeof parsed === "object") outletData = parsed;
    }
  } catch {
    // Ignore malformed cache.
  }

  if (itemsData || outletData) {
    return {
      savedAt: itemsData?.savedAt || outletData?.savedAt || 0,
      settings: itemsData?.settings || null,
      items: Array.isArray(itemsData?.items) ? itemsData.items : [],
      outletProducts: Array.isArray(outletData?.outletProducts) ? outletData.outletProducts : [],
      outletChanges: Array.isArray(outletData?.outletChanges) ? outletData.outletChanges : [],
      outletPromos:
        outletData?.outletPromos && typeof outletData.outletPromos === "object"
          ? { mk: outletData.outletPromos.mk || null, coach: outletData.outletPromos.coach || null }
          : { mk: null, coach: null },
    };
  }

  try {
    const rawLegacy = localStorage.getItem(`${OFFLINE_LEGACY_V1_PREFIX}${userId}`);
    if (!rawLegacy) return null;
    const parsed = JSON.parse(rawLegacy);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

export function getFilteredOutletProducts() {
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
    filtered.sort((a, b) => String(b.updated_at || "").localeCompare(String(a.updated_at || "")));
  }
  return filtered;
}

export function hasActiveOutletFilter() {
  return Boolean(
    state.outletSearch.trim() ||
      state.outletBrand !== "all" ||
      state.outletType !== "all" ||
      state.outletChangeFilter !== "all" ||
      !state.outletOnlyInStock
  );
}

export function countActiveOutletSecondaryFilters() {
  let n = 0;
  if (state.outletBrand !== "all") n += 1;
  if (state.outletType !== "all") n += 1;
  if (state.outletChangeFilter !== "all") n += 1;
  if (state.outletSort !== "default") n += 1;
  return n;
}

export function getOutletProductByUrl(rawUrl) {
  const key = canonicalizeProductUrl(rawUrl);
  if (!key) return null;
  return state.outletProducts.find((p) => canonicalizeProductUrl(p.url) === key) || null;
}

export function getOutletChangeCurrentStatus(change) {
  const matchedProd = getOutletProductByUrl(change?.url);
  if (!matchedProd) {
    return {
      matchedProd: null,
      status: "inactive",
      label: "目前已下架",
      isAvailable: false,
    };
  }
  if (matchedProd.stock_status !== "有庫存") {
    return {
      matchedProd,
      status: "out_of_stock",
      label: "目前已缺貨",
      isAvailable: false,
    };
  }
  return {
    matchedProd,
    status: "in_stock",
    label: "有庫存",
    isAvailable: true,
  };
}

export function getFilteredOutletChanges() {
  const kw = state.outletChangesSearch.trim().toLowerCase();
  const filtered = state.outletChanges.filter((c) => {
    const current = getOutletChangeCurrentStatus(c);
    const matchedProd = current.matchedProd;
    const itemType = classifyOutletType(matchedProd || c);
    if (state.outletChangesOnlyInStock && !current.isAvailable) return false;
    if (state.outletChangesBrand !== "all" && c.brand !== state.outletChangesBrand) return false;
    if (state.outletChangesType !== "all" && c.change_type !== state.outletChangesType) return false;
    if (state.outletChangesItemType !== "all" && itemType !== state.outletChangesItemType) return false;
    if (kw) {
      const aliases = OUTLET_TYPE_ALIASES[itemType] || "";
      const text = `${c.brand} ${c.category} ${itemType} ${aliases} ${c.name} ${c.change_type}`.toLowerCase();
      if (!text.includes(kw)) return false;
    }
    return true;
  });

  if (state.outletChangesSort === "drop_pct") {
    filtered.sort((a, b) => {
      const aDrop = a.change_type === "drop" ? 1 : 0;
      const bDrop = b.change_type === "drop" ? 1 : 0;
      if (aDrop !== bDrop) return bDrop - aDrop;
      const pctDiff = (Number(b.diff_percent) || 0) - (Number(a.diff_percent) || 0);
      if (pctDiff !== 0) return pctDiff;
      const amtDiff = (Number(b.diff_amount) || 0) - (Number(a.diff_amount) || 0);
      if (amtDiff !== 0) return amtDiff;
      return String(b.recorded_at || "").localeCompare(String(a.recorded_at || ""));
    });
  } else if (state.outletChangesSort === "price_asc") {
    filtered.sort((a, b) => (a.new_price ?? 9e9) - (b.new_price ?? 9e9));
  } else if (state.outletChangesSort === "price_desc") {
    filtered.sort((a, b) => (b.new_price ?? -1) - (a.new_price ?? -1));
  }

  return filtered;
}

export function hasActiveOutletChangesFilter() {
  return Boolean(
    state.outletChangesSearch.trim() ||
      state.outletChangesBrand !== "all" ||
      state.outletChangesType !== "all" ||
      state.outletChangesItemType !== "all" ||
      state.outletChangesSort !== "default" ||
      !state.outletChangesOnlyInStock
  );
}

export function countActiveOutletChangesSecondaryFilters() {
  let n = 0;
  if (state.outletChangesBrand !== "all") n += 1;
  if (state.outletChangesItemType !== "all") n += 1;
  if (state.outletChangesSort !== "default") n += 1;
  if (state.outletChangesType === "new" || state.outletChangesType === "increase") n += 1;
  return n;
}

export function getAddedOutletUrlSet() {
  const set = new Set();
  for (const item of getVisibleShoppingItems()) {
    const key = canonicalizeProductUrl(item.product_url);
    if (key) set.add(key);
  }
  return set;
}

function formatShortSyncTimestamp(rawTs) {
  const ts = String(rawTs || "").trim();
  if (!ts) return "";
  const m = /^(\d{4})-(\d{2})-(\d{2})[T\s](\d{2}):(\d{2})/.exec(ts);
  if (!m) return ts;
  const [, , month, day, hour, minute] = m;
  return `${Number(month)}/${Number(day)} ${hour}:${minute}`;
}

export function getOutletSyncEntries() {
  if (!state.outletProducts.length) return [];
  const byBrand = new Map();
  let overallLatest = "";
  for (const prod of state.outletProducts) {
    const ts = String(prod.updated_at || "").trim();
    if (!ts) continue;
    if (ts > overallLatest) overallLatest = ts;
    const brand = String(prod.brand || "").trim();
    if (brand && ts > (byBrand.get(brand) || "")) {
      byBrand.set(brand, ts);
    }
  }
  if (!overallLatest) return [];
  return [...byBrand.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([brand, ts]) => ({
      brand,
      shortBrand: brand === "Michael Kors" ? "MK" : brand,
      fullTs: ts,
      shortTs: formatShortSyncTimestamp(ts),
    }));
}

export function getOutletLastSyncSummary() {
  const entries = getOutletSyncEntries();
  if (!entries.length) return "尚未同步";
  if (entries.length === 1) return entries[0].fullTs;
  return entries.map((e) => `${e.shortBrand} ${e.fullTs}`).join(" · ");
}

export function applyLoadedOutletPromosRow(key, rawValue) {
  const brandKey =
    key === "outlet_promos_mk" ? "mk" : key === "outlet_promos_coach" ? "coach" : "";
  if (!brandKey) return false;
  const nextVal = rawValue && typeof rawValue === "object" ? rawValue : null;
  const prevJson = JSON.stringify(state.outletPromos[brandKey] || null);
  const nextJson = JSON.stringify(nextVal);
  state.outletPromos = { ...state.outletPromos, [brandKey]: nextVal };
  return prevJson !== nextJson;
}

export function getActiveOutletPromoAnnouncements() {
  const nowMs = Date.now();
  const out = [];
  for (const brandKey of ["mk", "coach"]) {
    const doc = state.outletPromos?.[brandKey];
    if (!doc || !Array.isArray(doc.announcements)) continue;
    const brand = String(doc.brand || (brandKey === "mk" ? "Michael Kors" : "Coach"));
    const shortBrand = brandKey === "mk" ? "MK" : "Coach";
    const updatedAt = String(doc.updated_at || "").trim();
    for (const entry of doc.announcements) {
      if (!entry || typeof entry !== "object") continue;
      const title = String(entry.title || entry.raw_text || "").trim();
      if (!title) continue;
      const endsAt = String(entry.ends_at || "").trim();
      if (endsAt) {
        const endMs = Date.parse(endsAt);
        if (Number.isFinite(endMs) && nowMs > endMs) continue;
      }
      out.push({
        brandKey,
        brand,
        shortBrand,
        title,
        rawText: String(entry.raw_text || "").trim(),
        scope: String(entry.scope || "").trim(),
        appOnly: Boolean(entry.app_only),
        code: String(entry.code || "").trim(),
        endsAt,
        url: safeExternalUrl(entry.url),
        updatedAt,
      });
    }
  }
  return out;
}
