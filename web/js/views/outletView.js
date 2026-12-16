import { classifyOutletType, OUTLET_TYPES } from "../constants.js";
import {
  getAddedOutletUrlSet,
  getFilteredOutletProducts,
  getOutletSyncEntries,
  hasActiveOutletFilter,
  state,
} from "../state.js";
import {
  canonicalizeProductUrl,
  escapeHtml,
  formatJpy,
  formatTwd,
  safeExternalUrl,
} from "../utils.js";

export function renderOutletCard(prod, addedUrlSet) {
  const jpyRate = state.settings.jpy_rate;
  const imgUrl = safeExternalUrl(prod.image_url);
  const extUrl = safeExternalUrl(prod.url);
  const isOut = prod.stock_status !== "有庫存";
  const isAdded = addedUrlSet.has(canonicalizeProductUrl(prod.url));
  const itemType = classifyOutletType(prod);
  const isSlg =
    /slg|wallet/i.test(String(prod.category || "")) ||
    itemType === "皮夾 / 零錢包" ||
    itemType === "卡夾 / 鑰匙包";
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
        ${isAdded ? `<span class="outlet-corner-badge">✓ 已在清單</span>` : ""}
      </button>
      <div class="outlet-body">
        <div class="outlet-meta" title="${escapeHtml(prod.category)}">
          <span>${escapeHtml(prod.brand)} · ${escapeHtml(itemType)}</span>
          ${isOut ? ` · <span class="outlet-stock-out">缺貨</span>` : ""}
        </div>
        <h3 class="outlet-name" title="${escapeHtml(prod.name)}">${escapeHtml(prod.name)}</h3>
        <div class="outlet-pricing num">
          <span class="outlet-sale">${escapeHtml(prod.sale_price_str || formatJpy(prod.sale_price) || "價格洽官網")}</span>
          ${prod.original_price_str ? `<span class="outlet-orig">${escapeHtml(prod.original_price_str)}</span>` : ""}
        </div>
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
            class="btn ${isAdded ? "" : "btn-primary"}"
            data-action="add-outlet"
            data-url-key="${escapeHtml(prod.url_key)}"
            ${state.addingOutletUrl === prod.url_key ? "disabled" : ""}
          >${state.addingOutletUrl === prod.url_key ? "加入中..." : isAdded ? "＋再加 1 件" : "＋清單"}</button>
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

export function renderOutletTab() {
  const products = getFilteredOutletProducts();
  const syncEntries = getOutletSyncEntries();
  const hasFilterOrSort = hasActiveOutletFilter() || state.outletSort !== "default";
  const changeLabels = {
    drop: "降價",
    increase: "漲價",
    restock: "補貨",
    new: "新上架",
  };
  const changeBadgeClasses = {
    drop: "change-badge change-badge-drop",
    increase: "change-badge change-badge-increase",
    restock: "change-badge change-badge-restock",
    new: "change-badge change-badge-new",
  };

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

    <div class="outlet-subbar">
      <div class="nav-segmented" role="tablist" aria-label="Outlet 檢視模式">
        <button type="button" class="nav-tab" id="outlet-products-tab-btn" data-outlet-mode="products" aria-selected="${state.outletMode === "products"}">商品牆 (${products.length})</button>
        <button type="button" class="nav-tab" data-outlet-mode="changes" aria-selected="${state.outletMode === "changes"}">價格異動 (${state.outletChanges.length})</button>
      </div>
      ${
        state.outletMode === "products"
          ? `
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
          `
          : ""
      }
    </div>

    ${
      state.outletMode === "products"
        ? `
          <section class="surface filter-panel" id="outlet-toolbar" aria-label="搜尋與篩選 Outlet 商品">
            <div class="filter-search-wrap">
              <svg class="filter-search-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                <circle cx="9" cy="9" r="5.75" stroke="currentColor" stroke-width="1.75" />
                <path d="M13.5 13.5L17 17" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" />
              </svg>
              <input id="outlet-search" type="search" class="input input-search" placeholder="搜尋名稱、品牌或品項（如背包、皮夾）" value="${escapeHtml(state.outletSearch)}" />
            </div>
            <div class="filter-grid">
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
              <label class="toggle-pill" for="outlet-in-stock">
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
        `
        : `
          ${
            state.outletChanges.length === 0
              ? `<div class="empty-state">尚無價格異動紀錄，爬蟲偵測到降價、漲價、補貨或新上架時會自動顯示於此。</div>`
              : `
                <div class="table-wrap changes-desktop">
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
                          const badgeCls = changeBadgeClasses[c.change_type] || "change-badge";
                          const priceDesc =
                            c.old_price && c.new_price
                              ? `${formatJpy(c.old_price)} → ${formatJpy(c.new_price)}${c.diff_percent ? ` (${c.diff_percent}%)` : ""}`
                              : c.new_price_str || formatJpy(c.new_price) || "-";
                          return `
                            <tr>
                              <td class="num">${escapeHtml(String(c.recorded_at || "").slice(0, 16).replace("T", " "))}</td>
                              <td><span class="${badgeCls}">${escapeHtml(label)}</span></td>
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
                <div class="changes-mobile">
                  ${state.outletChanges
                    .map((c) => {
                      const extUrl = safeExternalUrl(c.url);
                      const label = changeLabels[c.change_type] || c.change_type;
                      const badgeCls = changeBadgeClasses[c.change_type] || "change-badge";
                      const rawTime = String(c.recorded_at || "").slice(5, 16).replace("T", " ").replace("-", "/");
                      const priceDesc =
                        c.old_price && c.new_price
                          ? `${formatJpy(c.old_price)} → ${formatJpy(c.new_price)}${c.diff_percent ? ` (${c.diff_percent}%)` : ""}`
                          : c.new_price_str || formatJpy(c.new_price) || "-";
                      return `
                        <article class="surface change-card">
                          <div class="change-card-top">
                            <span class="${badgeCls}">${escapeHtml(label)}</span>
                            <span class="change-card-brand">${escapeHtml(c.brand)}</span>
                            <span class="change-card-time num">${escapeHtml(rawTime)}</span>
                          </div>
                          <div class="change-card-title">
                            ${extUrl ? `<a href="${escapeHtml(extUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(c.name)}</a>` : escapeHtml(c.name)}
                          </div>
                          <div class="change-card-price num">${escapeHtml(priceDesc)}</div>
                        </article>
                      `;
                    })
                    .join("")}
                </div>
              `
          }
        `
    }
  `;
}
