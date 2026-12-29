import { classifyOutletType, OUTLET_TYPES } from "../constants.js";
import {
  countActiveOutletChangesSecondaryFilters,
  countActiveOutletSecondaryFilters,
  getActiveOutletPromoAnnouncements,
  getAddedOutletUrlSet,
  getFilteredOutletChanges,
  getFilteredOutletProducts,
  getOutletChangeCurrentStatus,
  getOutletSyncEntries,
  hasActiveOutletChangesFilter,
  hasActiveOutletFilter,
  state,
} from "../state.js";
import {
  canonicalizeProductUrl,
  escapeHtml,
  formatJpy,
  formatTaipeiDateTime,
  formatTaipeiShortDate,
  formatTaipeiShortDateTime,
  formatTwd,
  optimizeOutletImageUrl,
  safeExternalUrl,
} from "../utils.js";

const CHANGE_LABELS = {
  drop: "降價",
  increase: "漲價",
  restock: "補貨",
  new: "新上架",
};

const CHANGE_BADGE_CLASSES = {
  drop: "change-badge change-badge-drop",
  increase: "change-badge change-badge-increase",
  restock: "change-badge change-badge-restock",
  new: "change-badge change-badge-new",
};

function formatChangePriceDesc(c) {
  if (c.old_price && c.new_price) {
    if (c.old_price === c.new_price) {
      return formatJpy(c.new_price);
    }
    const base = `${formatJpy(c.old_price)} → ${formatJpy(c.new_price)}`;
    if (!c.diff_percent) return base;
    if (c.change_type === "increase") return `${base} (+${c.diff_percent}%)`;
    if (c.change_type === "drop") return `${base} (-${c.diff_percent}%)`;
    return base;
  }
  return c.new_price_str || formatJpy(c.new_price) || "-";
}

function isSlgOutletItem(prod, itemType = classifyOutletType(prod)) {
  return (
    /slg|wallet/i.test(String(prod?.category || "")) ||
    itemType === "皮夾 / 零錢包" ||
    itemType === "卡夾 / 鑰匙包"
  );
}

export function renderOutletPromoBannerHtml() {
  const promos = getActiveOutletPromoAnnouncements();
  if (!promos.length) return "";

  return `
    <section class="surface outlet-promo-banner" aria-label="官網目前額外折扣活動">
      <div class="outlet-promo-banner-head">
        <span class="outlet-promo-banner-title">官網額外活動</span>
        <span class="outlet-promo-banner-hint">試算價不覆寫原特價，不影響降價比對</span>
      </div>
      <div class="outlet-promo-banner-list">
        ${promos
          .map((p) => {
            const endLabel = p.endsAt ? formatTaipeiShortDate(p.endsAt) : "";
            return `
              <div class="outlet-promo-banner-item">
                <span class="outlet-promo-brand-pill">${escapeHtml(p.shortBrand)}</span>
                <div class="outlet-promo-banner-body">
                  <span class="outlet-promo-banner-text">${escapeHtml(p.title)}</span>
                  ${endLabel ? `<span class="outlet-promo-banner-end num">至 ${escapeHtml(endLabel)}</span>` : ""}
                  ${p.url ? `<a href="${escapeHtml(p.url)}" target="_blank" rel="noopener noreferrer" class="outlet-promo-banner-link">看活動<span class="ext-link-icon" aria-hidden="true">↗</span></a>` : ""}
                </div>
              </div>
            `;
          })
          .join("")}
      </div>
    </section>
  `;
}

export function renderOutletCard(prod, addedUrlSet) {
  const jpyRate = state.settings.jpy_rate;
  const imgUrl = safeExternalUrl(prod.image_url);
  const thumbUrl = imgUrl ? optimizeOutletImageUrl(imgUrl, { width: 480 }) : "";
  const extUrl = safeExternalUrl(prod.url);
  const isOut = prod.stock_status !== "有庫存";
  const isAdded = addedUrlSet.has(canonicalizeProductUrl(prod.url));
  const itemType = classifyOutletType(prod);
  const isSlg = isSlgOutletItem(prod, itemType);
  const changeText = String(prod.price_change || "");
  const changeClass = changeText.includes("降價")
    ? "outlet-change-drop"
    : changeText.includes("補貨") || changeText.includes("新上架")
    ? "outlet-change-restock"
    : "outlet-change-neutral";
  const hasColorCounts =
    typeof prod.total_colors === "number" &&
    prod.total_colors > 1 &&
    typeof prod.available_colors === "number";
  const colorStockText = hasColorCounts
    ? `${prod.available_colors}/${prod.total_colors} 色有貨`
    : "";
  const promoParts = String(prod.promo_note || "")
    .split(/\s*｜\s*/)
    .map((s) => s.trim())
    .filter(Boolean);

  return `
    <article class="outlet-card">
      <button type="button" class="outlet-img-btn ${isSlg ? "is-slg" : ""}" data-action="outlet-lightbox" data-url-key="${escapeHtml(prod.url_key)}" aria-label="放大查看 ${escapeHtml(prod.name)}">
        ${
          thumbUrl
            ? `<img src="${escapeHtml(thumbUrl)}" data-fallback-src="${escapeHtml(imgUrl)}" alt="${escapeHtml(prod.name)}" loading="lazy" referrerpolicy="no-referrer" />`
            : `<span class="thumb-placeholder">暫無圖片</span>`
        }
        ${isAdded ? `<span class="outlet-corner-badge">✓ 已在清單</span>` : ""}
      </button>
      <div class="outlet-body">
        <div class="outlet-meta" title="${escapeHtml(prod.category)}">
          <span class="outlet-meta-brand">${escapeHtml(prod.brand)}</span>
          <span class="outlet-meta-type">${escapeHtml(itemType)}</span>
          ${isOut ? `<span class="outlet-meta-stock outlet-stock-out">缺貨</span>` : colorStockText ? `<span class="outlet-meta-stock outlet-color-stock">${escapeHtml(colorStockText)}</span>` : ""}
        </div>
        <h3 class="outlet-name" title="${escapeHtml(prod.name)}">${escapeHtml(prod.name)}</h3>
        <div class="outlet-pricing num">
          <span class="outlet-sale">${escapeHtml(prod.sale_price_str || formatJpy(prod.sale_price) || "價格洽官網")}</span>
          ${prod.original_price_str ? `<span class="outlet-orig">${escapeHtml(prod.original_price_str)}</span>` : ""}
        </div>
        ${
          promoParts.length
            ? `<div class="outlet-promo-list">${promoParts
                .map((part) => {
                  const m = /^(.*?)\s+(約¥[\d,]+)$/.exec(part);
                  if (m) {
                    return `<div class="outlet-promo-badge num"><span class="promo-label">${escapeHtml(m[1])}</span><span class="promo-est">${escapeHtml(m[2])}</span></div>`;
                  }
                  return `<div class="outlet-promo-badge num">${escapeHtml(part)}</div>`;
                })
                .join("")}</div>`
            : ""
        }
        ${
          typeof prod.sale_price === "number"
            ? `<div class="outlet-meta num">約 ${formatTwd(prod.sale_price, jpyRate)}</div>`
            : ""
        }
        ${changeText ? `<div class="${changeClass}">${escapeHtml(changeText)}</div>` : ""}
        <div class="outlet-actions">
          ${extUrl ? `<a href="${escapeHtml(extUrl)}" target="_blank" rel="noopener noreferrer" class="btn">看官網</a>` : ""}
          <button
            type="button"
            class="btn ${isAdded || isOut ? "" : "btn-primary"}"
            data-action="add-outlet"
            data-url-key="${escapeHtml(prod.url_key)}"
            ${state.addingOutletUrl === prod.url_key ? "disabled" : ""}
          >${state.addingOutletUrl === prod.url_key ? "加入中..." : isAdded ? "＋再加 1 件" : isOut ? "＋候補" : "＋清單"}</button>
        </div>
      </div>
    </article>
  `;
}

export function renderOutletResultsHtml(products) {
  if (products.length === 0) {
    return `<div class="empty-state">目前尚無符合的 Outlet 商品資料（可調整篩選條件或確認爬蟲已同步）。</div>`;
  }
  const addedUrlSet = getAddedOutletUrlSet();
  const limit = Math.max(60, Number(state.outletVisibleLimit) || 60);
  const visible = products.slice(0, limit);
  const remaining = products.length - visible.length;

  return `
    <div class="outlet-grid">${visible.map((p) => renderOutletCard(p, addedUrlSet)).join("")}</div>
    ${
      remaining > 0
        ? `
          <div class="outlet-load-more">
            <button type="button" id="btn-outlet-load-more" class="btn">
              載入更多商品（已顯示 ${visible.length} / ${products.length} 件，還有 ${remaining} 件）
            </button>
          </div>
        `
        : ""
    }
  `;
}

export function renderOutletChangesResultsHtml() {
  if (state.outletChanges.length === 0) {
    return `<div class="empty-state">尚無價格異動紀錄，爬蟲偵測到降價、漲價、補貨或新上架時會自動顯示於此。</div>`;
  }

  const changes = getFilteredOutletChanges();
  if (changes.length === 0) {
    const emptyMsg = state.outletChangesOnlyInStock
      ? "沒有符合篩選且目前有庫存的異動紀錄（可取消勾選「只看目前有庫存」查看已缺貨／下架的歷史紀錄，或點「清除篩選」）。"
      : "沒有符合篩選條件的異動紀錄，可點「清除篩選」查看全部。";
    return `<div class="empty-state">${emptyMsg}</div>`;
  }

  const jpyRate = state.settings.jpy_rate;
  const addedUrlSet = getAddedOutletUrlSet();
  const limit = Math.max(30, Number(state.outletChangesVisibleLimit) || 30);
  const visibleChanges = changes.slice(0, limit);
  const remaining = changes.length - visibleChanges.length;

  const desktopRows = visibleChanges
    .map((c) => {
      const extUrl = safeExternalUrl(c.url);
      const current = getOutletChangeCurrentStatus(c);
      const matchedProd = current.matchedProd;
      const origThumbUrl = safeExternalUrl(matchedProd?.image_url || c.image_url);
      const thumbUrl = origThumbUrl ? optimizeOutletImageUrl(origThumbUrl, { width: 160 }) : "";
      const isSlg = isSlgOutletItem(matchedProd || c);
      const isAdded = addedUrlSet.has(canonicalizeProductUrl(c.url));
      const busyKey = `change:${c.id}`;
      const isRestockStale = c.change_type === "restock" && !current.isAvailable;
      const label = isRestockStale ? "曾補貨" : (CHANGE_LABELS[c.change_type] || c.change_type);
      const badgeCls = isRestockStale
        ? "change-badge change-badge-stale"
        : (CHANGE_BADGE_CLASSES[c.change_type] || "change-badge");
      const statusBadgeHtml = !current.isAvailable
        ? `<span class="change-status-pill">${escapeHtml(current.label)}</span>`
        : "";
      const twdHtml =
        typeof c.new_price === "number"
          ? `<div class="outlet-meta num">約 ${formatTwd(c.new_price, jpyRate)}</div>`
          : "";
      const priceDesc = formatChangePriceDesc(c);

      return `
        <tr class="${current.isAvailable ? "" : "is-stale"}">
          <td class="num">${escapeHtml(formatTaipeiDateTime(c.recorded_at))}</td>
          <td>
            <div class="change-badge-stack">
              <span class="${badgeCls}">${escapeHtml(label)}</span>
              ${statusBadgeHtml}
            </div>
          </td>
          <td>${escapeHtml(c.brand)}</td>
          <td>
            <div class="change-item-cell">
              <button type="button" class="change-thumb-btn ${isSlg ? "is-slg" : ""}" data-action="change-lightbox" data-change-id="${escapeHtml(c.id)}" aria-label="放大查看 ${escapeHtml(c.name)}">
                ${
                  thumbUrl
                    ? `<img src="${escapeHtml(thumbUrl)}" data-fallback-src="${escapeHtml(origThumbUrl)}" alt="${escapeHtml(c.name)}" loading="lazy" referrerpolicy="no-referrer" />`
                    : `<span class="thumb-placeholder">無圖</span>`
                }
              </button>
              <div class="change-item-name">
                ${extUrl ? `<a href="${escapeHtml(extUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(c.name)}<span class="ext-link-icon" aria-hidden="true">↗</span></a>` : escapeHtml(c.name)}
              </div>
            </div>
          </td>
          <td class="num">
            <div>${escapeHtml(priceDesc)}</div>
            ${twdHtml}
          </td>
          <td>
            <button
              type="button"
              class="btn btn-compact ${isAdded || !current.isAvailable ? "" : "btn-primary"}"
              data-action="add-outlet-change"
              data-change-id="${escapeHtml(c.id)}"
              ${state.addingOutletUrl === busyKey ? "disabled" : ""}
            >${state.addingOutletUrl === busyKey ? "加入中..." : isAdded ? "＋再加" : "＋清單"}</button>
          </td>
        </tr>
      `;
    })
    .join("");

  const mobileCards = visibleChanges
    .map((c) => {
      const extUrl = safeExternalUrl(c.url);
      const current = getOutletChangeCurrentStatus(c);
      const matchedProd = current.matchedProd;
      const origThumbUrl = safeExternalUrl(matchedProd?.image_url || c.image_url);
      const thumbUrl = origThumbUrl ? optimizeOutletImageUrl(origThumbUrl, { width: 160 }) : "";
      const isSlg = isSlgOutletItem(matchedProd || c);
      const isAdded = addedUrlSet.has(canonicalizeProductUrl(c.url));
      const busyKey = `change:${c.id}`;
      const isRestockStale = c.change_type === "restock" && !current.isAvailable;
      const label = isRestockStale ? "曾補貨" : (CHANGE_LABELS[c.change_type] || c.change_type);
      const badgeCls = isRestockStale
        ? "change-badge change-badge-stale"
        : (CHANGE_BADGE_CLASSES[c.change_type] || "change-badge");
      const statusBadgeHtml = !current.isAvailable
        ? `<span class="change-status-pill">${escapeHtml(current.label)}</span>`
        : "";
      const shortBrand = c.brand === "Michael Kors" ? "MK" : c.brand;
      const rawTime = formatTaipeiShortDateTime(c.recorded_at);
      const formattedPriceDesc = formatChangePriceDesc(c);
      const twdText = typeof c.new_price === "number" ? `約 ${formatTwd(c.new_price, jpyRate)}` : "";

      return `
        <article class="surface change-card ${current.isAvailable ? "" : "is-stale"}">
          <button type="button" class="change-thumb-btn ${isSlg ? "is-slg" : ""}" data-action="change-lightbox" data-change-id="${escapeHtml(c.id)}" aria-label="放大查看 ${escapeHtml(c.name)}">
            ${
              thumbUrl
                ? `<img src="${escapeHtml(thumbUrl)}" data-fallback-src="${escapeHtml(origThumbUrl)}" alt="${escapeHtml(c.name)}" loading="lazy" referrerpolicy="no-referrer" />`
                : `<span class="thumb-placeholder">無圖</span>`
            }
          </button>
          <div class="change-card-info">
            <div class="change-card-meta">
              <span class="${badgeCls}">${escapeHtml(label)}</span>
              ${statusBadgeHtml}
              <span class="change-card-brand">${escapeHtml(shortBrand)}</span>
              <span class="change-card-time num">${escapeHtml(rawTime)}</span>
            </div>
            <div class="change-card-title">
              ${extUrl ? `<a href="${escapeHtml(extUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(c.name)}<span class="ext-link-icon" aria-hidden="true">↗</span></a>` : escapeHtml(c.name)}
            </div>
            <div class="change-card-price-row num">
              <span class="change-card-price">${escapeHtml(formattedPriceDesc)}</span>
              ${twdText ? `<span class="change-card-twd">${escapeHtml(twdText)}</span>` : ""}
            </div>
          </div>
          <button
            type="button"
            class="btn btn-compact change-card-add ${isAdded || !current.isAvailable ? "" : "btn-primary"}"
            data-action="add-outlet-change"
            data-change-id="${escapeHtml(c.id)}"
            ${state.addingOutletUrl === busyKey ? "disabled" : ""}
          >${state.addingOutletUrl === busyKey ? "..." : isAdded ? "＋再加" : "＋清單"}</button>
        </article>
      `;
    })
    .join("");

  const loadMoreHtml =
    remaining > 0
      ? `
        <div class="outlet-load-more">
          <button type="button" id="btn-outlet-changes-load-more" class="btn">
            載入更多異動（已顯示 ${visibleChanges.length} / ${changes.length} 筆，還有 ${remaining} 筆）
          </button>
          <button type="button" id="btn-outlet-changes-show-all" class="btn btn-ghost">
            顯示全部
          </button>
        </div>
      `
      : "";

  return `
    <div class="table-wrap changes-desktop">
      <table class="data-table">
        <thead>
          <tr>
            <th>時間</th>
            <th>類型</th>
            <th>品牌</th>
            <th>商品</th>
            <th>價格變化</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>${desktopRows}</tbody>
      </table>
    </div>
    <div class="changes-mobile">${mobileCards}</div>
    ${loadMoreHtml}
  `;
}

export function renderOutletTab() {
  const products = getFilteredOutletProducts();
  const filteredChanges = getFilteredOutletChanges();
  const syncEntries = getOutletSyncEntries();
  const hasFilterOrSort = hasActiveOutletFilter() || state.outletSort !== "default";
  const secondaryFilterCount = countActiveOutletSecondaryFilters();
  const hasChangesFilter = hasActiveOutletChangesFilter();
  const changesSecondaryFilterCount = countActiveOutletChangesSecondaryFilters();

  const syncHtml = syncEntries.length
    ? `
      <div class="sync-pills" aria-label="各品牌最近更新時間">
        <span class="sync-label">最近更新</span>
        ${syncEntries
          .map(
            (entry) => `
              <span class="sync-pill" title="${escapeHtml(`${entry.brand} ${entry.fullTs}`)}">
                <span class="sync-dot" aria-hidden="true"></span>
                <span>${escapeHtml(entry.shortBrand)}</span>
                <span class="num">${escapeHtml(entry.shortTs)}</span>
              </span>
            `
          )
          .join("")}
      </div>
    `
    : `<span class="sync-pill">尚未同步</span>`;

  return `
    <div class="page-header">
      <h1 class="page-title">Outlet 價格追蹤</h1>
      <div class="summary-line outlet-summary-line num">
        <span>追蹤商品 <strong>${state.outletProducts.length}</strong> 件</span>
        ${syncHtml}
      </div>
    </div>

    <div id="outlet-promo-banner-slot">${renderOutletPromoBannerHtml()}</div>

    <div class="outlet-subbar">
      <div class="nav-segmented" role="tablist" aria-label="Outlet 檢視模式">
        <button type="button" role="tab" class="nav-tab" id="outlet-products-tab-btn" data-outlet-mode="products" aria-selected="${state.outletMode === "products"}" aria-controls="outlet-products-panel">商品牆 (${products.length})</button>
        <button type="button" role="tab" class="nav-tab" id="outlet-changes-tab-btn" data-outlet-mode="changes" aria-selected="${state.outletMode === "changes"}" aria-controls="outlet-changes-panel">價格異動 (${filteredChanges.length})</button>
      </div>
      <div class="outlet-subbar-controls">
        <label class="toggle-pill outlet-private-toggle" for="outlet-add-private" title="開啟後從 Outlet 加入清單會設為僅自己可見">
          <input id="outlet-add-private" type="checkbox" ${state.outletAddPrivate ? "checked" : ""} />
          <span>🔒 私密加入</span>
        </label>
        <label class="outlet-owner-control" for="outlet-default-owner">
          <span>＋清單歸屬</span>
          <select id="outlet-default-owner" class="select filter-select select-compact" aria-label="Outlet 加入購物清單對象">
            ${state.settings.owners
              .map(
                (o) =>
                  `<option value="${escapeHtml(o)}" ${state.draftOwner === o ? "selected" : ""}>${escapeHtml(o)}</option>`
              )
              .join("")}
          </select>
        </label>
      </div>
    </div>

    ${
      state.outletMode === "products"
        ? `
          <div id="outlet-products-panel" role="tabpanel" aria-labelledby="outlet-products-tab-btn">
          <section class="surface filter-panel" id="outlet-toolbar" aria-label="搜尋與篩選 Outlet 商品">
            <div class="filter-search-wrap">
              <svg class="filter-search-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                <circle cx="9" cy="9" r="5.75" stroke="currentColor" stroke-width="1.75" />
                <path d="M13.5 13.5L17 17" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" />
              </svg>
              <input id="outlet-search" type="search" class="input input-search" placeholder="搜尋名稱、品牌或品項（如背包、皮夾）" value="${escapeHtml(state.outletSearch)}" />
            </div>

            <div class="filter-mobile-bar">
              <label class="toggle-pill" for="outlet-in-stock-mobile">
                <input id="outlet-in-stock-mobile" type="checkbox" ${state.outletOnlyInStock ? "checked" : ""} />
                <span>只看有庫存</span>
              </label>
              <button
                type="button"
                id="btn-toggle-outlet-filters"
                class="btn filter-mobile-toggle ${secondaryFilterCount > 0 ? "is-active" : ""}"
                aria-expanded="${state.outletFiltersMobileOpen ? "true" : "false"}"
                aria-controls="outlet-filter-grid"
              >
                ${secondaryFilterCount > 0 ? `篩選 (${secondaryFilterCount})` : "篩選 / 排序"} ${state.outletFiltersMobileOpen ? "▴" : "▾"}
              </button>
            </div>

            <div class="filter-grid ${state.outletFiltersMobileOpen ? "is-open" : ""}" id="outlet-filter-grid">
              <select id="outlet-brand" class="select filter-select ${state.outletBrand !== "all" ? "is-active" : ""}" aria-label="品牌">
                <option value="all" ${state.outletBrand === "all" ? "selected" : ""}>全部品牌</option>
                <option value="Michael Kors" ${state.outletBrand === "Michael Kors" ? "selected" : ""}>Michael Kors</option>
                <option value="Coach" ${state.outletBrand === "Coach" ? "selected" : ""}>Coach</option>
              </select>
              <select id="outlet-type" class="select filter-select ${state.outletType !== "all" ? "is-active" : ""}" aria-label="品項分類">
                <option value="all" ${state.outletType === "all" ? "selected" : ""}>全部品項</option>
                ${OUTLET_TYPES.map(
                  (t) => `<option value="${escapeHtml(t)}" ${state.outletType === t ? "selected" : ""}>${escapeHtml(t)}</option>`
                ).join("")}
              </select>
              <select id="outlet-change-filter" class="select filter-select ${state.outletChangeFilter !== "all" ? "is-active" : ""}" aria-label="異動篩選">
                <option value="all" ${state.outletChangeFilter === "all" ? "selected" : ""}>全部狀態</option>
                <option value="drop" ${state.outletChangeFilter === "drop" ? "selected" : ""}>只看降價</option>
                <option value="restock" ${state.outletChangeFilter === "restock" ? "selected" : ""}>只看補貨</option>
                <option value="new" ${state.outletChangeFilter === "new" ? "selected" : ""}>只看新上架</option>
              </select>
              <select id="outlet-sort" class="select filter-select ${state.outletSort !== "default" ? "is-active" : ""}" aria-label="排序">
                <option value="default" ${state.outletSort === "default" ? "selected" : ""}>預設排序</option>
                <option value="price_asc" ${state.outletSort === "price_asc" ? "selected" : ""}>價格由低到高</option>
                <option value="price_desc" ${state.outletSort === "price_desc" ? "selected" : ""}>價格由高到低</option>
                <option value="updated" ${state.outletSort === "updated" ? "selected" : ""}>最新更新</option>
              </select>
            </div>
            <div class="filter-footer">
              <label class="toggle-pill filter-desktop-stock" for="outlet-in-stock">
                <input id="outlet-in-stock" type="checkbox" ${state.outletOnlyInStock ? "checked" : ""} />
                <span>只看有庫存</span>
              </label>
              <button
                type="button"
                id="btn-reset-outlet-filters"
                class="btn btn-ghost filter-reset-btn"
                ${hasFilterOrSort ? "" : "hidden"}
              >清除篩選</button>
            </div>
          </section>

          <div id="outlet-results">
            ${renderOutletResultsHtml(products)}
          </div>
          </div>
        `
        : `
          <div id="outlet-changes-panel" role="tabpanel" aria-labelledby="outlet-changes-tab-btn">
          <section class="surface filter-panel" id="outlet-changes-toolbar" aria-label="篩選價格異動">
            <div class="filter-search-wrap">
              <svg class="filter-search-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                <circle cx="9" cy="9" r="5.75" stroke="currentColor" stroke-width="1.75" />
                <path d="M13.5 13.5L17 17" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" />
              </svg>
              <input id="outlet-changes-search" type="search" class="input input-search" placeholder="搜尋商品、品牌或品項（如背包、皮夾）" value="${escapeHtml(state.outletChangesSearch)}" />
            </div>
            <div class="filter-mobile-bar">
              <div class="quick-status-pills" role="group" aria-label="快速異動類型篩選">
                <button type="button" class="quick-chip" data-outlet-change-quick="all" aria-pressed="${state.outletChangesType === "all" ? "true" : "false"}">全部</button>
                <button type="button" class="quick-chip" data-outlet-change-quick="drop" aria-pressed="${state.outletChangesType === "drop" ? "true" : "false"}">降價</button>
                <button type="button" class="quick-chip" data-outlet-change-quick="restock" aria-pressed="${state.outletChangesType === "restock" ? "true" : "false"}">補貨</button>
              </div>
              <button
                type="button"
                id="btn-toggle-outlet-changes-filters"
                class="btn filter-mobile-toggle ${changesSecondaryFilterCount > 0 ? "is-active" : ""}"
                aria-expanded="${state.outletChangesFiltersMobileOpen ? "true" : "false"}"
                aria-controls="outlet-changes-filter-grid"
              >
                ${changesSecondaryFilterCount > 0 ? `篩選 (${changesSecondaryFilterCount})` : "篩選 / 排序"} ${state.outletChangesFiltersMobileOpen ? "▴" : "▾"}
              </button>
            </div>
            <div class="filter-mobile-stock-row">
              <label class="toggle-pill" for="outlet-changes-in-stock-mobile">
                <input id="outlet-changes-in-stock-mobile" type="checkbox" ${state.outletChangesOnlyInStock ? "checked" : ""} />
                <span>只看目前有庫存</span>
              </label>
            </div>
            <div class="filter-grid ${state.outletChangesFiltersMobileOpen ? "is-open" : ""}" id="outlet-changes-filter-grid">
              <select id="outlet-changes-type" class="select filter-select ${state.outletChangesType !== "all" ? "is-active" : ""}" aria-label="異動類型">
                <option value="all" ${state.outletChangesType === "all" ? "selected" : ""}>全部異動</option>
                <option value="drop" ${state.outletChangesType === "drop" ? "selected" : ""}>只看降價</option>
                <option value="restock" ${state.outletChangesType === "restock" ? "selected" : ""}>只看補貨</option>
                <option value="new" ${state.outletChangesType === "new" ? "selected" : ""}>只看新上架</option>
                <option value="increase" ${state.outletChangesType === "increase" ? "selected" : ""}>只看漲價</option>
              </select>
              <select id="outlet-changes-brand" class="select filter-select ${state.outletChangesBrand !== "all" ? "is-active" : ""}" aria-label="品牌篩選">
                <option value="all" ${state.outletChangesBrand === "all" ? "selected" : ""}>全部品牌</option>
                <option value="Michael Kors" ${state.outletChangesBrand === "Michael Kors" ? "selected" : ""}>Michael Kors</option>
                <option value="Coach" ${state.outletChangesBrand === "Coach" ? "selected" : ""}>Coach</option>
              </select>
              <select id="outlet-changes-item-type" class="select filter-select ${state.outletChangesItemType !== "all" ? "is-active" : ""}" aria-label="品項分類">
                <option value="all" ${state.outletChangesItemType === "all" ? "selected" : ""}>全部品項</option>
                ${OUTLET_TYPES.map(
                  (t) => `<option value="${escapeHtml(t)}" ${state.outletChangesItemType === t ? "selected" : ""}>${escapeHtml(t)}</option>`
                ).join("")}
              </select>
              <select id="outlet-changes-sort" class="select filter-select ${state.outletChangesSort !== "default" ? "is-active" : ""}" aria-label="異動排序">
                <option value="default" ${state.outletChangesSort === "default" ? "selected" : ""}>最新異動</option>
                <option value="drop_pct" ${state.outletChangesSort === "drop_pct" ? "selected" : ""}>降幅最大</option>
                <option value="price_asc" ${state.outletChangesSort === "price_asc" ? "selected" : ""}>價格由低到高</option>
                <option value="price_desc" ${state.outletChangesSort === "price_desc" ? "selected" : ""}>價格由高到低</option>
              </select>
            </div>
            <div class="filter-footer ${hasChangesFilter ? "has-reset" : ""}" id="outlet-changes-filter-footer">
              <label class="toggle-pill filter-desktop-stock" for="outlet-changes-in-stock">
                <input id="outlet-changes-in-stock" type="checkbox" ${state.outletChangesOnlyInStock ? "checked" : ""} />
                <span>只看目前有庫存</span>
              </label>
              <button
                type="button"
                id="btn-reset-outlet-changes-filters"
                class="btn btn-ghost filter-reset-btn"
                ${hasChangesFilter ? "" : "hidden"}
              >清除篩選</button>
            </div>
          </section>

          <div id="outlet-changes-results">
            ${renderOutletChangesResultsHtml()}
          </div>
          </div>
        `
    }
  `;
}
