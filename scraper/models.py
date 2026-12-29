"""Shared data models used across scrapers, price tracker, uploaders, and notifiers."""

from dataclasses import dataclass, field

from config import ScrapeTarget


@dataclass
class Product:
    """Normalized product record produced by all brand scrapers."""

    brand: str
    category: str
    name: str
    stock_status: str
    sale_price_str: str
    sale_price: int | None
    original_price_str: str
    url: str
    updated_at: str
    price_change: str = ""
    image_url: str = ""
    available_colors: int | None = None
    total_colors: int | None = None
    promo_note: str = ""

    @property
    def color_stock_label(self) -> str:
        """Return compact color availability label like '2/3色', or '' for single-color/unknown."""
        if self.total_colors is None or self.total_colors <= 1 or self.available_colors is None:
            return ""
        return f"{self.available_colors}/{self.total_colors}色"

    def to_sheet_row(self) -> list[str]:
        """Return fields ordered for the Google Sheets product worksheet."""
        return [
            self.brand,
            self.category,
            self.name,
            self.stock_status,
            self.sale_price_str,
            self.original_price_str,
            self.price_change,
            self.url,
            self.updated_at,
            self.color_stock_label,
            self.promo_note,
        ]

    def to_csv_dict(self) -> dict[str, str]:
        """Return fields keyed by Chinese CSV column headers."""
        return {
            "品牌": self.brand,
            "來源分類": self.category,
            "商品名稱": self.name,
            "庫存狀態": self.stock_status,
            "特價價格": self.sale_price_str,
            "原價": self.original_price_str,
            "價格變動": self.price_change,
            "商品連結": self.url,
            "更新時間": self.updated_at,
            "有貨色數": self.color_stock_label,
            "額外折扣": self.promo_note,
        }


@dataclass
class ScrapeRunResult:
    """Combined output of a scrape run, including completeness metadata and discovered promo links."""

    products: list[Product] = field(default_factory=list)
    empty_targets: list[ScrapeTarget] = field(default_factory=list)
    incomplete_targets: list[ScrapeTarget] = field(default_factory=list)
    failed_watched_keys: set[str] = field(default_factory=set)
    discovered_promos: list[dict[str, str]] = field(default_factory=list)
    promo_announcements: list[dict] | None = None
    promo_fetch_ok: bool = True
