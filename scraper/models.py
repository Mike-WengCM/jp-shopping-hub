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
        }


@dataclass
class ScrapeRunResult:
    """Combined output of a scrape run, including empty targets and discovered promo links."""

    products: list[Product] = field(default_factory=list)
    empty_targets: list[ScrapeTarget] = field(default_factory=list)
    discovered_promos: list[dict[str, str]] = field(default_factory=list)
