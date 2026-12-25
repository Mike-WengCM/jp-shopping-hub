"""Google Sheets integration: reading scrape config tabs and uploading product/history data."""

from pathlib import Path

import gspread
from google.oauth2.service_account import Credentials

from config import GOOGLE_CREDENTIALS_FILE, GOOGLE_SHEET_ID, ScrapeTarget, WatchItem
from models import Product
from price_tracker import PriceDiffReport
from utils import format_jpy, get_logger, now_taipei_str

logger = get_logger("sheets_uploader")

SCOPES = ["https://www.googleapis.com/auth/spreadsheets"]
LATEST_SHEET_NAMES = {"mk": "最新商品清單-MK", "coach": "最新商品清單-Coach"}
HISTORY_SHEET_NAME = "價格變動紀錄"
TARGETS_SHEET_NAME = "監控網址"
WATCHLIST_SHEET_NAME = "關注商品"
EXCLUDED_URLS_SHEET_NAME = "排除網址"

ENABLED_VALUES = {"TRUE", "1", "YES", "Y", "是", "啟用"}


def _is_enabled(value: object) -> bool:
    return str(value or "").strip().upper() in ENABLED_VALUES


def _infer_site_type(url: str) -> str:
    """Infer scraper site_type from a target URL."""
    lower = url.lower()
    if "coachoutlet" in lower:
        return "coach"
    if "michaelkors" in lower:
        return "michaelkors"
    return ""


class GoogleSheetsClient:
    """Reusable Google Sheets client that caches authentication within a run."""

    def __init__(
        self,
        credentials_file: Path = GOOGLE_CREDENTIALS_FILE,
        sheet_id: str = GOOGLE_SHEET_ID,
    ) -> None:
        self.credentials_file = credentials_file
        self.sheet_id = sheet_id
        self._spreadsheet: gspread.Spreadsheet | None = None

    @property
    def is_configured(self) -> bool:
        return bool(self.sheet_id and self.credentials_file.exists())

    def get_spreadsheet(self) -> gspread.Spreadsheet | None:
        """Authorize and open the configured Google Spreadsheet once, or return None."""
        if self._spreadsheet is not None:
            return self._spreadsheet
        if not self.is_configured:
            return None
        creds = Credentials.from_service_account_file(str(self.credentials_file), scopes=SCOPES)
        client = gspread.authorize(creds)
        self._spreadsheet = client.open_by_key(self.sheet_id)
        return self._spreadsheet

    @staticmethod
    def _get_or_create_worksheet(
        spreadsheet: gspread.Spreadsheet, title: str, rows: int = 1000, cols: int = 10
    ) -> gspread.Worksheet:
        try:
            return spreadsheet.worksheet(title)
        except gspread.WorksheetNotFound:
            return spreadsheet.add_worksheet(title=title, rows=rows, cols=cols)

    def load_targets(self, default_targets: list[ScrapeTarget]) -> list[ScrapeTarget]:
        """Load enabled scrape targets from Google Sheets, seeding the worksheet on first run."""
        if not self.is_configured:
            return default_targets

        try:
            spreadsheet = self.get_spreadsheet()
            if spreadsheet is None:
                return default_targets

            try:
                ws = spreadsheet.worksheet(TARGETS_SHEET_NAME)
            except gspread.WorksheetNotFound:
                ws = spreadsheet.add_worksheet(
                    title=TARGETS_SHEET_NAME, rows=max(len(default_targets) + 20, 50), cols=4
                )
                rows = [["TRUE", t.brand, t.category, t.url] for t in default_targets]
                ws.update(range_name="A1", values=[["啟用", "品牌", "分類", "網址"], *rows])
                logger.info("已於 Google 試算表建立「%s」分頁並寫入預設網址。", TARGETS_SHEET_NAME)
                return default_targets

            records = ws.get_all_records()
            loaded: list[ScrapeTarget] = []
            for row in records:
                if not _is_enabled(row.get("啟用", "")):
                    continue
                url = str(row.get("網址", "")).strip()
                if not url:
                    continue
                site_type = _infer_site_type(url)
                if not site_type:
                    logger.warning("  略過無法辨識網站類型的網址: %s", url)
                    continue
                brand = str(row.get("品牌", "")).strip() or (
                    "Coach" if site_type == "coach" else "Michael Kors"
                )
                category = str(row.get("分類", "")).strip() or url.rstrip("/").split("/")[-1]
                loaded.append(ScrapeTarget(brand=brand, category=category, url=url, site_type=site_type))

            if not loaded:
                logger.info("「%s」無已啟用網址，改用 config.py 預設清單。", TARGETS_SHEET_NAME)
                return default_targets

            logger.info("已從 Google 試算表「%s」載入 %d 個監控網址。", TARGETS_SHEET_NAME, len(loaded))
            return loaded
        except Exception as exc:
            logger.warning("讀取「%s」失敗 (%s)，改用 config.py 預設清單。", TARGETS_SHEET_NAME, exc)
            return default_targets

    def load_watchlist(self) -> list[WatchItem]:
        """Load enabled watched products/keywords from Google Sheets, creating the sheet if missing."""
        if not self.is_configured:
            return []

        try:
            spreadsheet = self.get_spreadsheet()
            if spreadsheet is None:
                return []

            try:
                ws = spreadsheet.worksheet(WATCHLIST_SHEET_NAME)
            except gspread.WorksheetNotFound:
                ws = spreadsheet.add_worksheet(title=WATCHLIST_SHEET_NAME, rows=50, cols=3)
                ws.update(
                    range_name="A1",
                    values=[
                        ["啟用", "備註名稱", "商品連結或關鍵字"],
                        ["FALSE", "範例（改為 TRUE 即可追蹤）", "https://www.michaelkorsoutlet.jp/products/範例商品"],
                    ],
                )
                logger.info("已於 Google 試算表建立「%s」分頁（可填入欲追蹤的商品連結或名稱關鍵字）。", WATCHLIST_SHEET_NAME)
                return []

            records = ws.get_all_records()
            items: list[WatchItem] = []
            for row in records:
                if not _is_enabled(row.get("啟用", "")):
                    continue
                query = str(row.get("商品連結或關鍵字", "")).strip()
                if not query:
                    continue
                label = str(row.get("備註名稱", "")).strip() or query
                items.append(WatchItem(label=label, query=query))

            if items:
                logger.info("已從 Google 試算表「%s」載入 %d 個關注商品。", WATCHLIST_SHEET_NAME, len(items))
            return items
        except Exception as exc:
            logger.warning("讀取「%s」失敗 (%s)，略過關注清單。", WATCHLIST_SHEET_NAME, exc)
            return []

    def load_excluded_urls(self, default_excluded: list[str] | None = None) -> set[str]:
        """Load enabled excluded URLs from Google Sheets (merged with default_excluded)."""
        excluded: set[str] = {u.strip() for u in (default_excluded or []) if u.strip()}
        if not self.is_configured:
            return excluded

        try:
            spreadsheet = self.get_spreadsheet()
            if spreadsheet is None:
                return excluded

            try:
                ws = spreadsheet.worksheet(EXCLUDED_URLS_SHEET_NAME)
            except gspread.WorksheetNotFound:
                ws = spreadsheet.add_worksheet(title=EXCLUDED_URLS_SHEET_NAME, rows=50, cols=3)
                ws.update(
                    range_name="A1",
                    values=[
                        ["啟用", "備註", "排除網址"],
                        ["FALSE", "範例（可填分類網址或單一商品網址，改 TRUE 生效）", "https://www.michaelkorsoutlet.jp/collections/範例分類"],
                    ],
                )
                logger.info("已於 Google 試算表建立「%s」分頁。", EXCLUDED_URLS_SHEET_NAME)
                return excluded

            records = ws.get_all_records()
            sheet_count = 0
            for row in records:
                if not _is_enabled(row.get("啟用", "")):
                    continue
                url = str(row.get("排除網址", "") or row.get("網址", "")).strip()
                if url:
                    excluded.add(url)
                    sheet_count += 1

            if sheet_count:
                logger.info("已從 Google 試算表「%s」載入 %d 個排除網址。", EXCLUDED_URLS_SHEET_NAME, sheet_count)
            return excluded
        except Exception as exc:
            logger.warning("讀取「%s」失敗 (%s)，僅使用預設排除清單。", EXCLUDED_URLS_SHEET_NAME, exc)
            return excluded

    def upload_products(self, products: list[Product], report: PriceDiffReport, brand_key: str) -> bool:
        """Upload full product list (in-place update) and price-change log to Google Sheets."""
        if not self.is_configured:
            logger.info(
                "未設定 GOOGLE_SHEET_ID 或找不到憑證檔 (%s)，跳過 Google 試算表上傳。",
                self.credentials_file,
            )
            return False

        try:
            spreadsheet = self.get_spreadsheet()
            if spreadsheet is None:
                return False

            # 1. Overwrite this brand's latest product list without clearing first so failures don't blank the sheet
            latest_name = LATEST_SHEET_NAMES[brand_key]
            ws_latest = self._get_or_create_worksheet(
                spreadsheet, latest_name, rows=max(len(products) + 20, 200), cols=11
            )
            headers = [
                "品牌",
                "來源分類",
                "商品名稱",
                "庫存狀態",
                "特價價格",
                "原價",
                "價格變動",
                "商品連結",
                "更新時間",
                "有貨色數",
                "額外折扣",
            ]
            rows = [p.to_sheet_row() for p in products]
            all_values = [headers, *rows]
            prev_row_count = ws_latest.row_count

            ws_latest.update(
                range_name="A1",
                values=all_values,
                value_input_option="USER_ENTERED",
            )
            if prev_row_count > len(all_values):
                ws_latest.batch_clear([f"A{len(all_values) + 1}:K{prev_row_count}"])

            logger.info("已上傳 %d 筆商品至 Google 試算表「%s」。", len(rows), latest_name)

            # 2. Append price drops & increases to history worksheet
            changes = report.price_drops + report.price_increases
            if changes:
                ws_history = self._get_or_create_worksheet(spreadsheet, HISTORY_SHEET_NAME, rows=1000, cols=8)
                if not ws_history.row_values(1):
                    ws_history.append_row(
                        ["紀錄時間", "品牌", "來源分類", "商品名稱", "變動類型", "舊價格", "新價格", "商品連結"]
                    )
                now_str = now_taipei_str()
                change_rows = [
                    [
                        now_str,
                        c.brand,
                        c.category,
                        c.name,
                        "降價" if c.change_type == "drop" else "漲價",
                        format_jpy(c.old_price),
                        c.new_price_str,
                        c.url,
                    ]
                    for c in changes
                ]
                ws_history.append_rows(change_rows, value_input_option="USER_ENTERED")
                logger.info("已追加 %d 筆價格異動至「%s」。", len(change_rows), HISTORY_SHEET_NAME)

            return True
        except Exception as exc:
            logger.error("上傳 Google 試算表失敗: %s", exc, exc_info=True)
            return False


def load_targets_from_google_sheets(default_targets: list[ScrapeTarget]) -> list[ScrapeTarget]:
    return GoogleSheetsClient().load_targets(default_targets)


def load_watchlist_from_google_sheets() -> list[WatchItem]:
    return GoogleSheetsClient().load_watchlist()


def load_excluded_urls_from_google_sheets(default_excluded: list[str] | None = None) -> set[str]:
    return GoogleSheetsClient().load_excluded_urls(default_excluded)


def upload_to_google_sheets(products: list[Product], report: PriceDiffReport, brand_key: str) -> bool:
    return GoogleSheetsClient().upload_products(products, report, brand_key)
