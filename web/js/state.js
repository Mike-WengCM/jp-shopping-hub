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

  // Shopping data
  items: [],
  shopSearch: "",
  shopStatusFilter: "all", // all | pending | bought
  shopCategoryFilter: "all",
  shopOwnerFilter: "all",
  shopTripFilter: "all",
  shopSort: "default", // default | price_asc | price_desc | category
  inFlightItemIds: new Set(),

  // Connectivity / offline cache
  isOffline: typeof navigator !== "undefined" ? !navigator.onLine : false,
  usingOfflineCache: false,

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
  draftExtraOpen: false,
  draftImageFile: null,
  draftImagePreview: "",
  draftImageUrl: "",
  metaFetching: false,
  metaStatusText: "",
  metaStatusIsError: false,
  metaRequestSeq: 0,
  lastFetchedMetaUrl: "",
  autoFilledMeta: { title: "", imageUrl: "", priceJpy: "" },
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
  outletVisibleLimit: 60,
  lastOutletSyncAt: 0,
  addingOutletUrl: "",

  // Modals
  lightbox: null, // { src, title, note, url }
  editingItem: null,
  editingDraft: null,
  editImageFile: null,
  editImagePreview: "",
  removeEditImage: false,
  editMetaFetching: false,
  editAutoFilledMeta: { title: "", imageUrl: "", priceJpy: "" },
  savingEdit: false,
  lastFocusBeforeModal: null,

  // Backup busy flags
  backupBusy: false,
  backupStatusText: "",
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
  state.draftImageFile = null;
  state.draftImagePreview = "";
  state.draftImageUrl = "";
  state.metaFetching = false;
  state.metaStatusText = "";
  state.metaStatusIsError = false;
  state.metaRequestSeq += 1;
  state.lastFetchedMetaUrl = "";
  state.autoFilledMeta = { title: "", imageUrl: "", priceJpy: "" };
}

export function resetSessionState() {
  resetDraft();
  revokeEditPreview();
  state.session = null;
  state.items = [];
  state.outletProducts = [];
  state.outletChanges = [];
  state.inFlightItemIds = new Set();
  state.usingOfflineCache = false;
  state.lightbox = null;
  state.editingItem = null;
  state.editingDraft = null;
  state.editImageFile = null;
  state.editImagePreview = "";
  state.removeEditImage = false;
  state.editMetaFetching = false;
  state.savingEdit = false;
  state.savingDraft = false;
  state.lastFocusBeforeModal = null;
  state.draftTrip = "";
  state.settingsDirty = false;
  state.lastSyncAt = 0;
  state.lastOutletSyncAt = 0;
}

export function getItemImageSrc(item) {
  if (item?.image_path) {
    const signed = getCachedSignedImageUrl(item.image_path);
    if (signed) return signed;
  }
  return safeExternalUrl(item?.image_url);
}

export function getAllCategories() {
  return [...new Set([...state.settings.categories, ...state.items.map((i) => i.category).filter(Boolean)])];
}

export function getAllOwners() {
  return [...new Set([...state.settings.owners, ...state.items.map((i) => i.owner_name).filter(Boolean)])];
}

export function getAllTrips() {
  return [...new Set([state.settings.active_trip, ...state.items.map((i) => i.trip_name).filter(Boolean)])];
}

export function hasActiveShoppingFilter() {
  return Boolean(
    state.shopSearch.trim() ||
      state.shopStatusFilter !== "all" ||
      state.shopCategoryFilter !== "all" ||
      state.shopOwnerFilter !== "all" ||
      state.shopTripFilter !== "all"
  );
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
  const filtered = state.items.filter((item) => {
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
  return sortShoppingItemsList(filtered);
}

const OFFLINE_CACHE_PREFIX = "jp_shop_offline_cache_v1_";

export function saveOfflineCache(userId) {
  if (!userId) return;
  try {
    const payload = {
      savedAt: Date.now(),
      settings: state.settings,
      items: state.items,
      outletProducts: state.outletProducts,
      outletChanges: state.outletChanges,
    };
    localStorage.setItem(`${OFFLINE_CACHE_PREFIX}${userId}`, JSON.stringify(payload));
  } catch {
    // Ignore localStorage quota exceeded errors.
  }
}

export function loadOfflineCache(userId) {
  if (!userId) return null;
  try {
    const raw = localStorage.getItem(`${OFFLINE_CACHE_PREFIX}${userId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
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

export function getAddedOutletUrlSet() {
  const set = new Set();
  for (const item of state.items) {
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
