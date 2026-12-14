import {
  getAllCategories,
  getAllOwners,
  getAllTrips,
  getFilteredShoppingItems,
  getItemImageSrc,
  hasActiveShoppingFilter,
  state,
} from "../state.js";
import { escapeHtml, formatJpy, formatTwd, safeExternalUrl } from "../utils.js";

export function renderShoppingSummaryHtml() {
  const jpyRate = state.settings.jpy_rate;
  const pendingAll = state.items.filter((i) => !i.is_bought);
  const boughtAll = state.items.filter((i) => i.is_bought);
  const pendingJpy = pendingAll.reduce(
    (sum, i) => sum + (Number(i.price_jpy) || 0) * (Number(i.quantity) || 1),
    0
  );
  const boughtJpy = boughtAll.reduce(
    (sum, i) => sum + (Number(i.price_jpy) || 0) * (Number(i.quantity) || 1),
    0
  );

  return `
    <span>待買 <strong>${pendingAll.length}</strong> 件（${formatJpy(pendingJpy)} / ${formatTwd(pendingJpy, jpyRate)}）</span>
    <span>已買 <strong>${boughtAll.length}</strong> 件（${formatJpy(boughtJpy)} / ${formatTwd(boughtJpy, jpyRate)}）</span>
  `;
}

export function renderShoppingComposerMediaHtml() {
  const previewSrc = state.draftImagePreview || safeExternalUrl(state.draftImageUrl);
  return `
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
            ? `<p class="item-price num">${formatJpy(totalJpy)}<span class="item-price-twd num">約 ${formatTwd(totalJpy, jpyRate)}</span></p>`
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

export function renderShoppingResultsHtml(filtered) {
  const jpyRate = state.settings.jpy_rate;
  const pendingFiltered = filtered.filter((i) => !i.is_bought);
  const boughtFiltered = filtered.filter((i) => i.is_bought);
  const showFilterSubtotal = hasActiveShoppingFilter() && state.items.length > 0;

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
          <h2 class="section-heading">已購買 (${boughtFiltered.length})</h2>
          <div class="shopping-grid">${boughtFiltered.map(renderShoppingItemCard).join("")}</div>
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

  return `
    <div class="page-header">
      <h1 class="page-title">日本購物清單</h1>
      <div class="summary-line num" id="shopping-summary">
        ${renderShoppingSummaryHtml()}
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
          <button type="submit" id="btn-save-draft" class="btn btn-primary" ${state.savingDraft ? "disabled" : ""}>
            ${state.savingDraft ? "儲存中..." : "＋ 加入清單"}
          </button>
        </div>

        <div class="composer-media-row" id="composer-media-row">
          ${renderShoppingComposerMediaHtml()}
        </div>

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

        <details id="composer-extra" class="composer-extra" ${state.draftExtraOpen ? "open" : ""}>
          <summary>展開更多細節（日幣價格、數量、備註、旅程 — 選填）</summary>
          <div class="extra-grid">
            <div>
              <label class="field-label" for="draft-price">日幣單價（¥）<span id="draft-twd-hint">${renderDraftTwdHintText()}</span></label>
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
        ${allCategories
          .map(
            (c) => `<option value="${escapeHtml(c)}" ${state.shopCategoryFilter === c ? "selected" : ""}>${escapeHtml(c)}</option>`
          )
          .join("")}
      </select>
      <select id="shop-owner-filter" class="select select-compact" aria-label="對象篩選">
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
            <select id="shop-trip-filter" class="select select-compact" aria-label="旅程篩選">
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
    </div>

    <div id="shopping-results">
      ${renderShoppingResultsHtml(filtered)}
    </div>
  `;
}
