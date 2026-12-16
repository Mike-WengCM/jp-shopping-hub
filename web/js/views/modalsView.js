import { getAllCategories, getAllOwners, getItemImageSrc, state } from "../state.js";
import { escapeHtml, safeExternalUrl } from "../utils.js";

export function renderEditMediaRowHtml() {
  const it = state.editingItem;
  if (!it) return "";
  const preview = state.removeEditImage ? "" : (state.editImagePreview || getItemImageSrc(it));
  return `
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
  `;
}

export function renderModals() {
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

  if (state.editingItem && state.editingDraft) {
    const draft = state.editingDraft;
    const categories = [...new Set([...getAllCategories(), draft.category].filter(Boolean))];
    const owners = getAllOwners();

    html += `
      <div class="modal-backdrop" id="edit-backdrop">
        <div class="modal-card" role="dialog" aria-modal="true" aria-label="編輯商品">
          <div class="modal-header">
            <h2>編輯商品</h2>
            <button type="button" class="btn btn-ghost" id="close-edit">取消</button>
          </div>
          <form id="edit-form">
            <div class="field-group">
              <label class="field-label" for="edit-title">商品名稱</label>
              <input id="edit-title" name="title" type="text" class="input" value="${escapeHtml(draft.title)}" required />
            </div>
            <div class="field-group">
              <label class="field-label" for="edit-url">商品網址</label>
              <div class="url-input-row">
                <input id="edit-url" name="product_url" type="text" inputmode="url" class="input" value="${escapeHtml(draft.product_url)}" />
                <button type="button" id="btn-edit-fetch-meta" class="btn url-fetch-btn" ${state.editMetaFetching || !safeExternalUrl(draft.product_url) ? "disabled" : ""}>
                  ${state.editMetaFetching ? "讀取中" : "讀取"}
                </button>
              </div>
            </div>
            <div class="extra-grid" style="margin-bottom:14px;">
              <div>
                <label class="field-label" for="edit-category">分類</label>
                <select id="edit-category" name="category" class="select">
                  ${categories.map((c) => `<option value="${escapeHtml(c)}" ${draft.category === c ? "selected" : ""}>${escapeHtml(c)}</option>`).join("")}
                </select>
              </div>
              <div>
                <label class="field-label" for="edit-price">日幣單價</label>
                <input id="edit-price" name="price_jpy" type="number" min="0" step="1" class="input" value="${escapeHtml(draft.price_jpy)}" />
              </div>
              <div>
                <label class="field-label" for="edit-qty">數量</label>
                <input id="edit-qty" name="quantity" type="number" min="1" step="1" class="input" value="${escapeHtml(draft.quantity)}" />
              </div>
            </div>
            <div class="field-group">
              <label class="field-label" for="edit-owner">誰要買</label>
              <div class="tag-picker" id="edit-owner-picker" role="group" aria-label="選擇誰要買" style="margin-top:0;">
                ${owners
                  .map(
                    (o) => `
                      <button
                        type="button"
                        class="tag-option"
                        data-edit-pick-owner="${escapeHtml(o)}"
                        aria-pressed="${draft.owner_name === o ? "true" : "false"}"
                      >${escapeHtml(o)}</button>
                    `
                  )
                  .join("")}
              </div>
              <input id="edit-owner" name="owner_name" type="text" class="input" placeholder="點上方標籤或自行輸入對象" value="${escapeHtml(draft.owner_name)}" />
            </div>
            <div class="field-group">
              <label class="field-label" for="edit-trip">旅程標籤</label>
              <input id="edit-trip" name="trip_name" type="text" class="input" value="${escapeHtml(draft.trip_name)}" />
            </div>
            <div class="field-group">
              <label class="field-label" for="edit-note">備註</label>
              <textarea id="edit-note" name="note" class="textarea">${escapeHtml(draft.note)}</textarea>
            </div>
            <div class="field-group">
              <label class="field-label" for="edit-file">商品圖片</label>
              <div class="composer-media-row" id="edit-media-row" style="margin-top:0;">
                ${renderEditMediaRowHtml()}
              </div>
              <p class="help-text composer-hint-desktop">支援 Ctrl+V 直接貼上截圖替換圖片。</p>
            </div>
            <button type="submit" id="btn-save-edit" class="btn btn-primary" style="width:100%" ${state.savingEdit ? "disabled" : ""}>
              ${state.savingEdit ? "儲存中..." : "儲存變更"}
            </button>
          </form>
        </div>
      </div>
    `;
  }

  return html;
}
