import { isClipboardReadSupported } from "../imageUtils.js";
import {
  countActiveShoppingSecondaryFilters,
  findSimilarShoppingItems,
  getAllCategories,
  getAllOwners,
  getAllTrips,
  getFilteredShoppingItems,
  getItemImageSrc,
  getOwnerBreakdownSummary,
  getVisibleShoppingItems,
  hasActiveShoppingFilter,
  state,
} from "../state.js";
import { escapeHtml, formatJpy, formatTwd, safeExternalUrl } from "../utils.js";

const TAX_FREE_THRESHOLD_JPY = 5500;

export function renderShoppingSummaryHtml() {
  const jpyRate = state.settings.jpy_rate;
  const visibleItems = getVisibleShoppingItems();
  const pendingAll = visibleItems.filter((i) => !i.is_bought);
  const boughtAll = visibleItems.filter((i) => i.is_bought);
  const pendingJpy = pendingAll.reduce(
    (sum, i) => sum + (Number(i.price_jpy) || 0) * (Number(i.quantity) || 1),
    0
  );
  const boughtJpy = boughtAll.reduce(
    (sum, i) => sum + (Number(i.price_jpy) || 0) * (Number(i.quantity) || 1),
    0
  );
  const privateCount = state.items.filter((i) => Boolean(i.is_private)).length;

  let privacyHtml = "";
  if (privateCount > 0) {
    privacyHtml = state.privateRevealed
      ? `<span class="summary-private-note">含 <strong>${privateCount}</strong> 件 🔒 私密</span><button type="button" id="btn-toggle-private-reveal" class="privacy-reveal-btn is-revealed" title="立即隱藏私密項目">👁️ 隱藏私密</button>`
      : `<button type="button" id="btn-toggle-private-reveal" class="privacy-reveal-btn" title="統計金額目前不含這 ${privateCount} 件私密項目，點擊暫時顯示">🙈 防窺隱藏中・${privateCount} 件（顯示）</button>`;
  }

  return `
    <span>待買 <strong>${pendingAll.length}</strong> 件（${formatJpy(pendingJpy)} / ${formatTwd(pendingJpy, jpyRate)}）</span>
    <span>已買 <strong>${boughtAll.length}</strong> 件（${formatJpy(boughtJpy)} / ${formatTwd(boughtJpy, jpyRate)}）</span>
    ${privacyHtml}
  `;
}

export function renderOwnerBreakdownHtml() {
  const rows = getOwnerBreakdownSummary();
  if (rows.length === 0) return "";
  const jpyRate = state.settings.jpy_rate;

  return `
    <details id="owner-breakdown-details" class="surface owner-breakdown" ${state.ownerBreakdownOpen ? "open" : ""}>
      <summary>
        <span>依對象統計與免稅參考（${rows.length} 位）</span>
      </summary>
      <div class="owner-breakdown-grid">
        ${rows
          .map((r) => {
            const totalJpy = r.pendingJpy + r.boughtJpy;
            const taxDiff = TAX_FREE_THRESHOLD_JPY - r.pendingJpy;
            const taxHint =
              r.pendingJpy >= TAX_FREE_THRESHOLD_JPY
                ? `<span class="tax-badge is-ok">待買已達 ¥5,500 免稅門檻</span>`
                : r.pendingJpy > 0
                ? `<span class="tax-badge">距 ¥5,500 免稅差 ${formatJpy(taxDiff)}</span>`
                : "";
            return `
              <div class="owner-stat-card">
                <div class="owner-stat-head">
                  <strong>${escapeHtml(r.owner)}</strong>
                  <span class="owner-stat-total num">${formatJpy(totalJpy)} / ${formatTwd(totalJpy, jpyRate)}</span>
                </div>
                <div class="owner-stat-line num">
                  <span>待買 ${r.pendingCount} 件 · ${formatJpy(r.pendingJpy)}</span>
                  <span>已買 ${r.boughtCount} 件 · ${formatJpy(r.boughtJpy)}</span>
                </div>
                ${taxHint ? `<div class="owner-stat-tax">${taxHint}</div>` : ""}
              </div>
            `;
          })
          .join("")}
      </div>
    </details>
  `;
}

export function renderShoppingComposerMediaHtml() {
  const previewSrc = state.draftImagePreview || safeExternalUrl(state.draftImageUrl);
  const canPaste = isClipboardReadSupported();
  let statusHtml = "";
  if (state.metaFetching) {
    statusHtml += `<span class="composer-hint">正在讀取網址商品資訊...</span>`;
  } else if (state.metaStatusText) {
    const cls = state.metaStatusIsError ? "composer-meta-status is-error" : "composer-meta-status";
    statusHtml += `<span class="${cls}">${escapeHtml(state.metaStatusText)}</span>`;
  }

  if (state.imageAnalyzing) {
    statusHtml += `<span class="composer-hint">AI 辨識圖片中...</span>`;
  } else if (state.imageStatusText) {
    const cls = state.imageStatusIsError ? "composer-meta-status is-error" : "composer-meta-status";
    statusHtml += `<span class="${cls}">${escapeHtml(state.imageStatusText)}</span>`;
  }

  return `
    <label class="btn" for="draft-file">
      選擇圖片 / 手機拍照
    </label>
    <input id="draft-file" type="file" accept="image/*" class="sr-only" />
    ${canPaste ? `<button type="button" class="btn" id="btn-paste-draft-image">貼上圖片</button>` : ""}
    ${
      previewSrc
        ? `
          <div class="preview-thumb-wrap">
            <img src="${escapeHtml(previewSrc)}" alt="預覽圖" referrerpolicy="no-referrer" />
            <button type="button" class="preview-clear-btn" id="clear-draft-image" aria-label="移除圖片">×</button>
          </div>
          <button type="button" class="btn btn-ai-scan" id="btn-analyze-draft-image" ${state.imageAnalyzing ? "disabled" : ""}>
            ${state.imageAnalyzing ? "辨識中..." : "AI 辨識"}
          </button>
        `
        : `<span class="composer-hint composer-hint-desktop">也可 Ctrl+V 貼圖或拖曳圖片至此</span>`
    }
    ${statusHtml}
  `;
}

export function renderComposerDupWarningHtml() {
  const matches = findSimilarShoppingItems({
    title: state.draftTitle,
    productUrl: state.draftUrl,
  });
  if (matches.length === 0) return "";
  const summary = matches
    .map(({ item }) => {
      const status = item.is_bought ? "已買" : "待買";
      const owner = item.owner_name ? `・${item.owner_name}` : "";
      const qty = Math.max(1, Number(item.quantity) || 1);
      return `「${item.title}」（${status}${owner} ×${qty}）`;
    })
    .join("、");
  return `
    <div class="alert-box alert-warn composer-dup-warning" role="status">
      提醒：清單中已有相似商品 ${escapeHtml(summary)}，請留意是否重複加入。
    </div>
  `;
}

export function renderDraftTwdHintText() {
  const draftJpyNum = Number(state.draftPriceJpy);
  const draftQtyNum = Math.max(1, parseInt(state.draftQty, 10) || 1);
  if (state.draftPriceJpy.trim() !== "" && Number.isFinite(draftJpyNum) && draftJpyNum > 0) {
    return ` · 約 ${formatTwd(draftJpyNum * draftQtyNum, state.settings.jpy_rate)}`;
  }
  return "";
}

export function renderShoppingItemCard(item) {
  const jpyRate = state.settings.jpy_rate;
  const imgSrc = getItemImageSrc(item);
  const extUrl = safeExternalUrl(item.product_url);
  const qty = Math.max(1, Number(item.quantity) || 1);
  const busy = state.inFlightItemIds.has(item.id);
  const unitJpy = typeof item.price_jpy === "number" ? item.price_jpy : null;
  const totalJpy = unitJpy !== null ? unitJpy * qty : null;
  const metaParts = [item.category || "其他"];
  if (item.owner_name) metaParts.push(item.owner_name);
  if (item.trip_name) metaParts.push(item.trip_name);

  return `
    <article class="item-card ${item.is_bought ? "is-bought" : ""} ${item.is_private ? "is-private" : ""}" data-item-id="${escapeHtml(item.id)}">
      <button type="button" class="item-thumb-btn" data-action="lightbox" data-id="${escapeHtml(item.id)}" aria-label="放大查看 ${escapeHtml(item.title)}">
        ${
          imgSrc
            ? `<img src="${escapeHtml(imgSrc)}" alt="${escapeHtml(item.title)}" loading="lazy" referrerpolicy="no-referrer" />`
            : `<span class="thumb-placeholder">無圖片</span>`
        }
      </button>
      <div class="item-body">
        <div class="item-title-row">
          <h3 class="item-title">${escapeHtml(item.title)}</h3>
          ${item.is_private ? `<span class="private-badge" title="只有您的帳號看得到">🔒 僅自己</span>` : ""}
        </div>
        <p class="item-meta">${escapeHtml(metaParts.join(" · "))}</p>
        <div class="item-price-row">
          ${
            totalJpy !== null
              ? `<div class="item-price-group"><p class="item-price num">${formatJpy(totalJpy)}</p><div class="item-price-sub num">${qty > 1 ? `<span class="item-price-unit">單 ${formatJpy(unitJpy)}</span>` : ""}<span class="item-price-twd">約 ${formatTwd(totalJpy, jpyRate)}</span></div></div>`
              : `<span class="item-price-empty">未填金額</span>`
          }
          <div class="qty-stepper" role="group" aria-label="調整數量">
            <button type="button" class="qty-step-btn" data-action="qty-dec" data-id="${escapeHtml(item.id)}" aria-label="減少數量" ${qty <= 1 || busy ? "disabled" : ""}>−</button>
            <span class="qty-step-val num">數量 ${qty}</span>
            <button type="button" class="qty-step-btn" data-action="qty-inc" data-id="${escapeHtml(item.id)}" aria-label="增加數量" ${busy ? "disabled" : ""}>＋</button>
          </div>
        </div>
        ${item.note ? `<p class="item-note">${escapeHtml(item.note)}</p>` : ""}
      </div>
      <div class="item-actions">
        <button type="button" class="check-btn ${item.is_bought ? "checked" : ""}" data-action="toggle-bought" data-id="${escapeHtml(item.id)}" ${busy ? "disabled" : ""}>
          ${item.is_bought ? "✓ 已買到" : "標記已買"}
        </button>
        <button type="button" class="btn btn-ghost" data-action="edit-item" data-id="${escapeHtml(item.id)}">編輯</button>
        ${extUrl ? `<a href="${escapeHtml(extUrl)}" target="_blank" rel="noopener noreferrer" class="btn btn-ghost">原網址</a>` : ""}
      </div>
    </article>
  `;
}

export function renderShoppingResultsHtml(filtered) {
  const jpyRate = state.settings.jpy_rate;
  const pendingFiltered = filtered.filter((i) => !i.is_bought);
  const boughtFiltered = filtered.filter((i) => i.is_bought);
  const showFilterSubtotal = hasActiveShoppingFilter() && getVisibleShoppingItems().length > 0;

  let subtotalBar = "";
  if (showFilterSubtotal) {
    const fPendingJpy = pendingFiltered.reduce(
      (sum, i) => sum + (Number(i.price_jpy) || 0) * (Number(i.quantity) || 1),
      0
    );
    const fBoughtJpy = boughtFiltered.reduce(
      (sum, i) => sum + (Number(i.price_jpy) || 0) * (Number(i.quantity) || 1),
      0
    );
    const fTotalJpy = fPendingJpy + fBoughtJpy;
    subtotalBar = `
      <div class="filter-summary num">
        <span>篩選小計：<strong>${filtered.length}</strong> 件（合計 ${formatJpy(fTotalJpy)} / ${formatTwd(fTotalJpy, jpyRate)}）</span>
        <span>未買 ${pendingFiltered.length} 件 ${formatJpy(fPendingJpy)} · 已買 ${boughtFiltered.length} 件 ${formatJpy(fBoughtJpy)}</span>
      </div>
    `;
  }

  if (filtered.length === 0) {
    if (
      state.shopVisibilityFilter === "private" &&
      !state.privateRevealed &&
      state.items.some((i) => i.is_private)
    ) {
      return `${subtotalBar}<div class="empty-state"><p style="margin:0 0 12px;">「🔒 僅自己可見」項目目前為防窺隱藏狀態。</p><button type="button" class="btn btn-primary" id="btn-reveal-private-empty">顯示僅自己可見項目</button></div>`;
    }
    return `${subtotalBar}<div class="empty-state">目前沒有符合條件的商品，從上方「隨手記一筆」或「Outlet 追蹤」新增吧！</div>`;
  }

  return `
    ${subtotalBar}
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
          <div class="section-heading-row">
            <button
              type="button"
              id="btn-toggle-bought-section"
              class="section-collapse-btn"
              aria-expanded="${state.boughtSectionCollapsed ? "false" : "true"}"
            >
              <span>已購買 (${boughtFiltered.length})</span>
              <span class="section-collapse-chevron" aria-hidden="true">${state.boughtSectionCollapsed ? "▸" : "▾"}</span>
            </button>
          </div>
          ${
            state.boughtSectionCollapsed
              ? ""
              : `<div class="shopping-grid">${boughtFiltered.map(renderShoppingItemCard).join("")}</div>`
          }
        `
        : ""
    }
  `;
}

export function renderShoppingTab() {
  const allTrips = getAllTrips();
  const allOwners = getAllOwners();
  const allCategories = getAllCategories();
  const filtered = getFilteredShoppingItems();
  const hasFilterOrSort = hasActiveShoppingFilter() || state.shopSort !== "default";
  const secondaryFilterCount = countActiveShoppingSecondaryFilters();
  const hasDraft = Boolean(
    state.draftTitle.trim() || state.draftUrl.trim() || state.draftImageFile || state.draftImageUrl
  );

  return `
    <div class="page-header shopping-page-header">
      <h1 class="page-title shopping-page-title">日本購物清單</h1>
      <div class="summary-line num" id="shopping-summary">
        ${renderShoppingSummaryHtml()}
      </div>
    </div>

    <div id="owner-breakdown-panel">
      ${renderOwnerBreakdownHtml()}
    </div>

    <section class="surface composer ${state.composerMobileOpen ? "is-open" : ""} ${hasDraft ? "has-draft" : ""}" id="shopping-composer" aria-label="快速新增商品">
      <div class="composer-head">
        <div class="composer-head-left">
          <h2>隨手記一筆</h2>
          ${hasDraft ? `<span class="composer-draft-badge">編輯中</span>` : ""}
        </div>
        <span class="composer-hint composer-hint-desktop">只填名稱、貼網址、貼上／拖曳圖片或拍照都能存</span>
        <button
          type="button"
          id="btn-toggle-composer"
          class="btn btn-ghost composer-toggle-btn"
          aria-expanded="${state.composerMobileOpen ? "true" : "false"}"
          aria-controls="composer-body"
        >${state.composerMobileOpen ? "收合 ▴" : "＋ 新增商品 ▾"}</button>
      </div>

      <div class="composer-body" id="composer-body">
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
              <div class="url-input-row">
                <input
                  id="draft-url"
                  type="text"
                  inputmode="url"
                  class="input"
                  placeholder="貼上商品網址或分享文字（自動抓圖）"
                  value="${escapeHtml(state.draftUrl)}"
                />
                <button type="button" id="btn-refetch-meta" class="btn url-fetch-btn" ${state.metaFetching || !safeExternalUrl(state.draftUrl) ? "disabled" : ""}>
                  ${state.metaFetching ? "讀取中" : "重抓"}
                </button>
              </div>
            </div>
            <button type="submit" id="btn-save-draft" class="btn btn-primary" ${state.savingDraft ? "disabled" : ""}>
              ${state.savingDraft ? "儲存中..." : "＋ 加入清單"}
            </button>
          </div>

          <div class="composer-price-qty-row">
            <div>
              <label class="field-label" for="draft-price">日幣單價（¥）<span id="draft-twd-hint">${renderDraftTwdHintText()}</span></label>
              <input id="draft-price" type="number" inputmode="numeric" min="0" step="1" class="input" placeholder="例如：1500（選填）" value="${escapeHtml(state.draftPriceJpy)}" />
            </div>
            <div>
              <label class="field-label" for="draft-qty">數量</label>
              <input id="draft-qty" type="number" inputmode="numeric" min="1" step="1" class="input" value="${escapeHtml(state.draftQty)}" />
            </div>
          </div>

          <div id="composer-dup-warning">
            ${renderComposerDupWarningHtml()}
          </div>

          <div class="composer-media-row" id="composer-media-row">
            ${renderShoppingComposerMediaHtml()}
          </div>

          <div class="picker-block">
            <span class="picker-label">商品分類</span>
            <div class="tag-picker" id="composer-category-picker" role="group" aria-label="商品分類">
              ${state.settings.categories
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
                .join("")}
            </div>
          </div>

          <div class="picker-block">
            <span class="picker-label">誰要買</span>
            <div class="tag-picker" id="composer-owner-picker" role="group" aria-label="誰要買">
              ${state.settings.owners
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
          </div>

          <div class="composer-privacy-row">
            <label class="toggle-pill" for="draft-private">
              <input id="draft-private" type="checkbox" ${state.draftPrivate ? "checked" : ""} />
              <span>🔒 僅自己可見（旅伴看不到此項目與圖片）</span>
            </label>
          </div>

          <details id="composer-extra" class="composer-extra" ${state.draftExtraOpen ? "open" : ""}>
            <summary>更多細節（旅程標籤、備註）</summary>
            <div class="extra-grid">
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
      </div>
    </section>

    <section class="surface filter-panel" id="shopping-toolbar" aria-label="搜尋與篩選購物清單">
      <div class="filter-search-wrap">
        <svg class="filter-search-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <circle cx="9" cy="9" r="5.75" stroke="currentColor" stroke-width="1.75" />
          <path d="M13.5 13.5L17 17" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" />
        </svg>
        <input id="shop-search" type="search" class="input input-search" placeholder="搜尋商品名稱或備註..." value="${escapeHtml(state.shopSearch)}" />
      </div>

      <div class="filter-mobile-bar">
        <div class="quick-status-pills" role="group" aria-label="快速狀態篩選">
          <button type="button" class="quick-chip" data-shop-quick-status="all" aria-pressed="${state.shopStatusFilter === "all" ? "true" : "false"}">全部</button>
          <button type="button" class="quick-chip" data-shop-quick-status="pending" aria-pressed="${state.shopStatusFilter === "pending" ? "true" : "false"}">未買</button>
          <button type="button" class="quick-chip" data-shop-quick-status="bought" aria-pressed="${state.shopStatusFilter === "bought" ? "true" : "false"}">已買</button>
        </div>
        <button
          type="button"
          id="btn-toggle-shop-filters"
          class="btn filter-mobile-toggle ${secondaryFilterCount > 0 ? "is-active" : ""}"
          aria-expanded="${state.shopFiltersMobileOpen ? "true" : "false"}"
          aria-controls="shopping-filter-grid"
        >
          ${secondaryFilterCount > 0 ? `篩選 (${secondaryFilterCount})` : "篩選 / 排序"} ${state.shopFiltersMobileOpen ? "▴" : "▾"}
        </button>
      </div>

      <div class="filter-grid ${state.shopFiltersMobileOpen ? "is-open" : ""}" id="shopping-filter-grid">
        <select id="shop-status-filter" class="select filter-select filter-select-status ${state.shopStatusFilter !== "all" ? "is-active" : ""}" aria-label="購買狀態">
          <option value="all" ${state.shopStatusFilter === "all" ? "selected" : ""}>全部狀態</option>
          <option value="pending" ${state.shopStatusFilter === "pending" ? "selected" : ""}>只看未買</option>
          <option value="bought" ${state.shopStatusFilter === "bought" ? "selected" : ""}>只看已買</option>
        </select>
        <select id="shop-visibility-filter" class="select filter-select ${state.shopVisibilityFilter !== "all" ? "is-active" : ""}" aria-label="可見範圍">
          <option value="all" ${state.shopVisibilityFilter === "all" ? "selected" : ""}>全部可見範圍</option>
          <option value="shared" ${state.shopVisibilityFilter === "shared" ? "selected" : ""}>只看旅伴共用</option>
          <option value="private" ${state.shopVisibilityFilter === "private" ? "selected" : ""}>只看僅自己可見</option>
        </select>
        <select id="shop-cat-filter" class="select filter-select ${state.shopCategoryFilter !== "all" ? "is-active" : ""}" aria-label="分類篩選">
          <option value="all" ${state.shopCategoryFilter === "all" ? "selected" : ""}>全部分類</option>
          ${allCategories
            .map(
              (c) => `<option value="${escapeHtml(c)}" ${state.shopCategoryFilter === c ? "selected" : ""}>${escapeHtml(c)}</option>`
            )
            .join("")}
        </select>
        <select id="shop-owner-filter" class="select filter-select ${state.shopOwnerFilter !== "all" ? "is-active" : ""}" aria-label="對象篩選">
          <option value="all" ${state.shopOwnerFilter === "all" ? "selected" : ""}>所有人</option>
          ${allOwners
            .map(
              (o) => `<option value="${escapeHtml(o)}" ${state.shopOwnerFilter === o ? "selected" : ""}>${escapeHtml(o)}</option>`
            )
            .join("")}
        </select>
        ${
          allTrips.length > 1
            ? `
              <select id="shop-trip-filter" class="select filter-select ${state.shopTripFilter !== "all" ? "is-active" : ""}" aria-label="旅程篩選">
                <option value="all" ${state.shopTripFilter === "all" ? "selected" : ""}>全部旅程</option>
                ${allTrips
                  .map(
                    (t) => `<option value="${escapeHtml(t)}" ${state.shopTripFilter === t ? "selected" : ""}>${escapeHtml(t)}</option>`
                  )
                  .join("")}
              </select>
            `
            : ""
        }
        <select id="shop-sort" class="select filter-select ${state.shopSort !== "default" ? "is-active" : ""}" aria-label="排序方式">
          <option value="default" ${state.shopSort === "default" ? "selected" : ""}>最新加入</option>
          <option value="price_asc" ${state.shopSort === "price_asc" ? "selected" : ""}>金額由低到高</option>
          <option value="price_desc" ${state.shopSort === "price_desc" ? "selected" : ""}>金額由高到低</option>
          <option value="category" ${state.shopSort === "category" ? "selected" : ""}>依分類整理</option>
        </select>
      </div>
      <div class="filter-footer" id="shop-filter-footer" ${hasFilterOrSort ? "" : "hidden"}>
        <button
          type="button"
          id="btn-reset-shop-filters"
          class="btn btn-ghost filter-reset-btn"
          ${hasFilterOrSort ? "" : "hidden"}
        >清除篩選</button>
      </div>
    </section>

    <div id="shopping-results">
      ${renderShoppingResultsHtml(filtered)}
    </div>

    <button
      type="button"
      id="btn-fab-add"
      class="fab-add-btn ${state.composerMobileOpen ? "is-hidden" : ""}"
      aria-label="新增購物項目"
      title="新增商品"
    >＋</button>
  `;
}
