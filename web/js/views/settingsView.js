import { state } from "../state.js";
import { escapeHtml } from "../utils.js";

export function renderTagChipsHtml(group, tags) {
  if (!tags.length) {
    return `<span class="composer-hint">目前沒有標籤，請先新增至少 1 個</span>`;
  }
  return tags
    .map(
      (tag) => `
        <span class="tag-chip">
          <span>${escapeHtml(tag)}</span>
          <button
            type="button"
            class="tag-chip-remove"
            data-tag-remove="${escapeHtml(group)}"
            data-tag-value="${escapeHtml(tag)}"
            aria-label="移除標籤 ${escapeHtml(tag)}"
          >×</button>
        </span>
      `
    )
    .join("");
}

function renderTagEditor({ group, label, hint, tags, inputValue, placeholder, allowReset = false }) {
  return `
    <div class="field-group tag-editor" data-tag-group="${escapeHtml(group)}">
      <div class="tag-editor-head">
        <label class="field-label" for="tag-input-${escapeHtml(group)}">${escapeHtml(label)}</label>
        ${
          allowReset
            ? `<button type="button" class="btn btn-ghost tag-reset-btn" data-tag-reset="${escapeHtml(group)}">恢復預設</button>`
            : ""
        }
      </div>
      <div class="tag-chips" id="tag-chips-${escapeHtml(group)}">
        ${renderTagChipsHtml(group, tags)}
      </div>
      <div class="tag-add-row">
        <input
          id="tag-input-${escapeHtml(group)}"
          type="text"
          class="input"
          data-tag-input="${escapeHtml(group)}"
          placeholder="${escapeHtml(placeholder)}"
          value="${escapeHtml(inputValue)}"
        />
        <button type="button" class="btn" data-tag-add="${escapeHtml(group)}">＋ 新增</button>
      </div>
      ${hint ? `<p class="help-text">${escapeHtml(hint)}</p>` : ""}
    </div>
  `;
}

export function renderSettingsTab() {
  const email = state.session?.user?.email || "";
  const exportLabel = state.backupBusy
    ? state.backupStatusText || "處理中..."
    : "一鍵匯出完整備份（ZIP 含圖片）";

  return `
    <div class="page-header">
      <h1 class="page-title">設定與資料備份</h1>
    </div>

    <div class="settings-grid">
      <section class="surface settings-card">
        <h2>旅程、標籤與匯率設定</h2>
        <p class="help-text">這裡的設定會同步給所有登入的旅伴。編輯完標籤後記得按下方「儲存設定」。</p>
        <form id="settings-form" style="margin-top:14px">
          <div class="field-group">
            <label class="field-label" for="set-rate">日幣換算台幣匯率（JPY → TWD）</label>
            <div class="url-input-row">
              <input id="set-rate" name="jpy_rate" type="number" inputmode="decimal" step="0.001" min="0.01" class="input" value="${escapeHtml(state.settingsDraftRate)}" required />
              <button type="button" id="btn-fetch-fx-rate" class="btn url-fetch-btn" ${state.fetchingFxRate ? "disabled" : ""}>
                ${state.fetchingFxRate ? "查詢中..." : "即時匯率"}
              </button>
            </div>
          </div>
          <div class="field-group">
            <label class="field-label" for="set-trip">預設旅程名稱</label>
            <input id="set-trip" name="active_trip" type="text" class="input" value="${escapeHtml(state.settingsDraftTrip)}" required />
            <label style="display:inline-flex;align-items:center;gap:6px;margin-top:4px;font-size:var(--text-sm);color:var(--text-muted);cursor:pointer;">
              <input id="set-sync-pending-trip" type="checkbox" ${state.settingsSyncPendingTrip ? "checked" : ""} />
              變更旅程名稱時，同步更新所有「待購買」商品的旅程標籤（不影響已購買紀錄）
            </label>
          </div>

          ${renderTagEditor({
            group: "owners",
            label: "快速對象標籤（誰要買）",
            hint: "點 × 可移除；輸入後按 Enter 或「＋ 新增」（也支援逗號／頓號一次貼上多個）。",
            tags: state.settingsDraftOwners,
            inputValue: state.settingsOwnerInput,
            placeholder: "輸入名字（例如：媽媽、同事）",
          })}

          ${renderTagEditor({
            group: "categories",
            label: "商品分類標籤",
            hint: "可自訂常買分類；既有的商品分類仍會保留。",
            tags: state.settingsDraftCategories,
            inputValue: state.settingsCategoryInput,
            placeholder: "輸入分類（例如：免稅菸酒、服飾）",
            allowReset: true,
          })}

          <button type="submit" id="btn-save-settings" class="btn btn-primary settings-save-btn" ${state.savingSettings ? "disabled" : ""}>
            ${state.savingSettings ? "儲存中..." : "儲存設定"}
          </button>
        </form>
      </section>

      <section class="surface settings-card">
        <h2>備份與資源釋出</h2>
        <p class="help-text">
          回國後若想暫停或刪除 Supabase 專案以釋出免費額度，可先匯出完整 ZIP（含所有上傳圖片與清單 JSON），下次出國重建資料庫後一鍵匯入即可。
        </p>
        <div class="backup-actions">
          <label class="backup-option-check" for="export-include-private">
            <input id="export-include-private" type="checkbox" ${state.exportIncludePrivate ? "checked" : ""} />
            <span>匯出時包含「🔒 僅自己可見」項目（傳給旅伴前可取消勾選）</span>
          </label>
          <button type="button" id="btn-export-zip" class="btn btn-primary" ${state.backupBusy ? "disabled" : ""}>
            ${escapeHtml(exportLabel)}
          </button>
          <button type="button" id="btn-export-csv" class="btn" ${state.backupBusy ? "disabled" : ""}>
            匯出試算表格式（CSV）
          </button>
          <div style="margin-top:8px;padding-top:12px;border-top:1px solid var(--border);">
            <label class="field-label" for="import-trip-override">還原時覆蓋旅程名稱（選填，留空則保留原旅程名稱）</label>
            <input id="import-trip-override" type="text" class="input" style="margin:6px 0 10px;" placeholder="例如：2027 東京行" ${state.backupBusy ? "disabled" : ""} />
            <label class="btn ${state.backupBusy ? "is-disabled" : ""}" for="input-import-zip" style="width:100%;">
              ${state.backupBusy && state.backupStatusText ? escapeHtml(state.backupStatusText) : "從 ZIP 備份檔還原清單與圖片"}
            </label>
            <input id="input-import-zip" type="file" accept=".zip" class="sr-only" ${state.backupBusy ? "disabled" : ""} />
          </div>
        </div>
      </section>

      <section class="surface settings-card settings-account-card">
        <h2>帳號與裝置狀態</h2>
        <p class="help-text">目前登入帳號：<strong>${escapeHtml(email || "已登入")}</strong></p>
        <p class="help-text">「＋清單歸屬」預設對象會儲存在這台裝置上，不會干擾其他旅伴的預設選項。</p>
        <label class="backup-option-check" for="set-privacy-auto-hide" style="margin-top:10px;">
          <input id="set-privacy-auto-hide" type="checkbox" ${state.privacyAutoHide ? "checked" : ""} />
          <span>防窺模式：開啟或離開超過 2 分鐘回來時，自動隱藏「🔒 僅自己可見」項目（變更會即時自動儲存）</span>
        </label>
        <div class="backup-actions">
          <button type="button" class="btn btn-danger" data-action="logout">登出此帳號</button>
        </div>
      </section>
    </div>
  `;
}
