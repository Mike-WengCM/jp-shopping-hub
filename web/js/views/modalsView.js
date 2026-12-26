import { isClipboardReadSupported } from "../imageUtils.js";
import { canEditItemPrivacy, getAllCategories, getAllOwners, getItemImageSrc, state } from "../state.js";
import { escapeHtml, formatJpy, formatTwd, safeExternalUrl } from "../utils.js";

const CLOSE_ICON_SVG = `<svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M5 5l10 10M15 5L5 15" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`;

export function renderEditMediaRowHtml() {
  const it = state.editingItem;
  if (!it) return "";
  const preview = state.removeEditImage ? "" : (state.editImagePreview || getItemImageSrc(it));
  const canPaste = isClipboardReadSupported();
  let statusHtml = "";
  if (state.editImageAnalyzing) {
    statusHtml = `<span class="composer-hint">AI 辨識圖片中...</span>`;
  } else if (state.editImageStatusText) {
    const cls = state.editImageStatusIsError ? "composer-meta-status is-error" : "composer-meta-status";
    statusHtml = `<span class="${cls}">${escapeHtml(state.editImageStatusText)}</span>`;
  }

  return `
    <label class="btn" for="edit-file">更換圖片</label>
    <input id="edit-file" type="file" accept="image/*" class="sr-only" />
    ${canPaste ? `<button type="button" class="btn" id="btn-paste-edit-image">貼上圖片</button>` : ""}
    ${
      preview
        ? `
          <div class="preview-thumb-wrap">
            <img src="${escapeHtml(preview)}" alt="商品圖" referrerpolicy="no-referrer" />
            <button type="button" class="preview-clear-btn" id="remove-edit-img" aria-label="移除圖片">×</button>
          </div>
          <button type="button" class="btn btn-ai-scan" id="btn-analyze-edit-image" ${state.editImageAnalyzing ? "disabled" : ""}>
            ${state.editImageAnalyzing ? "辨識中..." : "AI 辨識"}
          </button>
        `
        : `<span class="composer-hint">無圖片</span>`
    }
    ${statusHtml}
  `;
}

export function renderModals() {
  let html = "";

  if (state.lightbox) {
    const lb = state.lightbox;
    const ext = safeExternalUrl(lb.url);
    const jpyRate = state.settings.jpy_rate;
    const qty = Math.max(1, Number(lb.qty) || 1);
    const unitPrice = typeof lb.priceJpy === "number" ? lb.priceJpy : null;
    const totalPrice = unitPrice !== null ? unitPrice * qty : null;
    const metaText = [lb.category, lb.ownerName].filter(Boolean).join(" · ");
    const clerkMode = Boolean(lb.clerkMode);
    const zoomed = Boolean(lb.zoomed);

    html += `
      <div class="modal-backdrop" id="lightbox-backdrop">
        <div class="lightbox-card ${clerkMode ? "is-clerk-mode" : ""}" role="dialog" aria-modal="true" aria-labelledby="lightbox-title">
          <div class="modal-header">
            <h2 id="lightbox-title">${escapeHtml(lb.title)}</h2>
            <button type="button" class="btn btn-ghost modal-close-btn" id="close-lightbox" aria-label="關閉" title="關閉">${CLOSE_ICON_SVG}</button>
          </div>
          ${
            lb.src
              ? `<div class="lightbox-img-wrap ${zoomed ? "is-zoomed" : ""}" id="lightbox-img-wrap"><img id="lightbox-img" src="${escapeHtml(lb.src)}" alt="${escapeHtml(lb.title)}" referrerpolicy="no-referrer" /></div>`
              : `<div class="empty-state">此項目沒有圖片</div>`
          }
          ${
            clerkMode
              ? `<p class="lightbox-clerk-hint">店員純淨檢視：已隱藏價格、備註與操作鈕（點擊圖片可放大／還原）</p>`
              : `
                ${
                  metaText || totalPrice !== null || lb.isPrivate
                    ? `
                      <div class="lightbox-meta-row">
                        <span class="lightbox-meta-tag">
                          ${lb.isPrivate ? `<span class="private-badge" style="margin-right:6px;">🔒 僅自己可見</span>` : ""}
                          ${escapeHtml(metaText)}
                        </span>
                        ${
                          totalPrice !== null
                            ? `<span class="lightbox-price num">數量 ${qty} · ${formatJpy(totalPrice)}${qty > 1 ? `（單 ${formatJpy(unitPrice)}）` : ""} · 約 ${formatTwd(totalPrice, jpyRate)}</span>`
                            : lb.isShoppingItem
                            ? `<span class="lightbox-meta-tag num">數量 ${qty}</span>`
                            : ""
                        }
                      </div>
                    `
                    : ""
                }
                ${lb.note ? `<p class="lightbox-note">${escapeHtml(lb.note)}</p>` : ""}
              `
          }
          <div class="lightbox-actions">
            ${
              !clerkMode && lb.isShoppingItem && lb.id
                ? `
                  <button
                    type="button"
                    class="check-btn ${lb.isBought ? "checked" : ""}"
                    data-action="lightbox-toggle-bought"
                    data-id="${escapeHtml(lb.id)}"
                    ${state.inFlightItemIds.has(lb.id) ? "disabled" : ""}
                  >${lb.isBought ? "✓ 已買到" : "標記已買"}</button>
                `
                : ""
            }
            ${!clerkMode && ext ? `<a href="${escapeHtml(ext)}" target="_blank" rel="noopener noreferrer" class="btn">開啟商品原網址</a>` : ""}
            ${
              lb.src
                ? `<button type="button" class="btn btn-clerk-toggle" id="btn-lightbox-clerk-mode" aria-pressed="${clerkMode ? "true" : "false"}">${clerkMode ? "返回詳情" : "店員大圖模式"}</button>`
                : ""
            }
          </div>
        </div>
      </div>
    `;
  }

  if (state.editingItem && state.editingDraft) {
    const draft = state.editingDraft;
    const categories = [...new Set([...getAllCategories(), draft.category].filter(Boolean))];
    const owners = getAllOwners();
    const hasCustomOwner = Boolean(draft.owner_name && !state.settings.owners.includes(draft.owner_name));

    html += `
      <div class="modal-backdrop" id="edit-backdrop">
        <div class="modal-card modal-card-edit" id="edit-modal-card" role="dialog" aria-modal="true" aria-labelledby="edit-modal-title">
          <div class="modal-header">
            <h2 id="edit-modal-title">編輯商品</h2>
            <button type="button" class="btn btn-ghost modal-close-btn" id="close-edit" aria-label="關閉編輯" title="關閉">${CLOSE_ICON_SVG}</button>
          </div>
          <form id="edit-form" class="modal-edit-form">
            <div class="modal-scroll-body">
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
              <div class="edit-triple-grid">
                <div>
                  <label class="field-label" for="edit-category">分類</label>
                  <select id="edit-category" name="category" class="select">
                    ${categories.map((c) => `<option value="${escapeHtml(c)}" ${draft.category === c ? "selected" : ""}>${escapeHtml(c)}</option>`).join("")}
                  </select>
                </div>
                <div>
                  <label class="field-label" for="edit-price">日幣單價</label>
                  <input id="edit-price" name="price_jpy" type="number" inputmode="numeric" min="0" step="1" class="input" value="${escapeHtml(draft.price_jpy)}" />
                </div>
                <div>
                  <label class="field-label" for="edit-qty">數量</label>
                  <input id="edit-qty" name="quantity" type="number" inputmode="numeric" min="1" step="1" class="input" value="${escapeHtml(draft.quantity)}" />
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
                <details class="inline-owner-custom" ${hasCustomOwner ? "open" : ""}>
                  <summary>自訂其他對象（選填）</summary>
                  <input id="edit-owner" name="owner_name" type="text" class="input" placeholder="自行輸入對象名稱" value="${escapeHtml(draft.owner_name)}" />
                </details>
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
                ${
                  canEditItemPrivacy(state.editingItem)
                    ? `
                      <label class="toggle-pill" for="edit-private">
                        <input id="edit-private" name="is_private" type="checkbox" ${draft.is_private ? "checked" : ""} />
                        <span>🔒 僅自己可見（旅伴看不到此商品與圖片）</span>
                      </label>
                    `
                    : `<p class="help-text" style="margin-top:0;">此商品為旅伴建立的共用項目，無法設為個人私密。</p>`
                }
              </div>
              <div class="field-group" style="margin-bottom:4px;">
                <label class="field-label" for="edit-file">商品圖片</label>
                <div class="composer-media-row" id="edit-media-row" style="margin-top:0;">
                  ${renderEditMediaRowHtml()}
                </div>
                <p class="help-text composer-hint-desktop">支援 Ctrl+V 貼上或拖曳圖片至此替換。</p>
              </div>
              <div class="modal-delete-zone">
                <button
                  type="button"
                  id="btn-edit-delete-item"
                  class="btn ${state.editDeleteConfirmArmed ? "btn-danger-solid" : "btn-danger"}"
                  style="width:100%;"
                  ${state.savingEdit ? "disabled" : ""}
                >
                  ${state.editDeleteConfirmArmed ? "再點一次確認刪除" : "刪除商品"}
                </button>
              </div>
            </div>
            <div class="modal-footer-actions">
              <button type="submit" id="btn-save-edit" class="btn btn-primary" ${state.savingEdit ? "disabled" : ""}>
                ${state.savingEdit ? "儲存中..." : "儲存變更"}
              </button>
            </div>
          </form>
        </div>
      </div>
    `;
  }

  return html;
}
