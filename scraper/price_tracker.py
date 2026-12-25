"""Price comparison, restock detection, and atomic price history persistence."""

import json
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from pathlib import Path

from config import ScrapeTarget
from models import Product
from utils import (
    TZ_TAIPEI,
    atomic_write_json,
    canonical_url,
    get_logger,
    now_taipei,
)

logger = get_logger("price_tracker")

DEFAULT_RETENTION_DAYS = 14


@dataclass
class PriceChangeItem:
    """Represents a product whose price changed, is newly listed, or was restocked."""

    brand: str
    category: str
    name: str
    url: str
    old_price: int | None
    new_price: int | None
    new_price_str: str
    original_price_str: str
    change_type: str  # "drop", "increase", "new", "restock"
    diff_amount: int = 0
    diff_percent: float = 0.0
    stock_status: str = "有庫存"


@dataclass
class PriceDiffReport:
    """Summary of price and stock comparison against the previous scrape."""

    is_first_run: bool
    total_count: int
    unchanged_count: int = 0
    price_drops: list[PriceChangeItem] = field(default_factory=list)
    price_increases: list[PriceChangeItem] = field(default_factory=list)
    new_items: list[PriceChangeItem] = field(default_factory=list)
    restocked_items: list[PriceChangeItem] = field(default_factory=list)


def _parse_timestamp(ts: object) -> datetime | None:
    if not isinstance(ts, str) or not ts.strip():
        return None
    raw = ts.strip()
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M"):
        try:
            return datetime.strptime(raw, fmt).replace(tzinfo=TZ_TAIPEI)
        except ValueError:
            continue
    try:
        iso = raw.replace("Z", "+00:00")
        dt = datetime.fromisoformat(iso)
        if dt.tzinfo is None:
            return dt.replace(tzinfo=TZ_TAIPEI)
        return dt.astimezone(TZ_TAIPEI)
    except ValueError:
        return None


def load_price_history(history_path: Path) -> dict[str, dict]:
    """Load previous product prices keyed by canonical product URL."""
    if not history_path.exists():
        return {}
    try:
        with history_path.open("r", encoding="utf-8") as f:
            data = json.load(f)
            if not isinstance(data, dict):
                return {}
    except Exception as exc:
        logger.warning("讀取價格紀錄失敗 (%s): %s，將重新建立紀錄。", history_path, exc)
        return {}

    normalized: dict[str, dict] = {}
    for raw_url, entry in data.items():
        if not isinstance(raw_url, str) or not isinstance(entry, dict):
            continue
        key = canonical_url(raw_url)
        if not key:
            continue
        existing = normalized.get(key)
        if existing is None or str(entry.get("updated_at", "")) >= str(existing.get("updated_at", "")):
            normalized[key] = entry
    return normalized


def _product_to_history_entry(item: Product) -> dict:
    return {
        "brand": item.brand,
        "category": item.category,
        "name": item.name,
        "stock_status": item.stock_status,
        "price_num": item.sale_price,
        "price_str": item.sale_price_str,
        "original_price_str": item.original_price_str,
        "available_colors": item.available_colors,
        "total_colors": item.total_colors,
        "promo_note": item.promo_note,
        "updated_at": item.updated_at,
    }


def save_price_history(
    products: list[Product],
    history_path: Path,
    previous: dict[str, dict] | None = None,
    empty_targets: list[ScrapeTarget] | None = None,
    incomplete_targets: list[ScrapeTarget] | None = None,
    retention_days: int = DEFAULT_RETENTION_DAYS,
) -> None:
    """Persist product prices keyed by canonical URL, retaining recently seen or failed/incomplete items."""
    history: dict[str, dict] = {}
    protected_categories = {t.category for t in (empty_targets or [])} | {
        t.category for t in (incomplete_targets or [])
    }
    cutoff = now_taipei() - timedelta(days=retention_days)

    for key, entry in (previous or {}).items():
        if entry.get("category") in protected_categories:
            history[key] = entry
            continue
        updated_dt = _parse_timestamp(entry.get("updated_at"))
        if updated_dt is not None and updated_dt >= cutoff:
            history[key] = entry

    for item in products:
        key = canonical_url(item.url)
        if not key:
            continue
        history[key] = _product_to_history_entry(item)

    atomic_write_json(history_path, history)


def compare_and_update_prices(
    products: list[Product],
    history_path: Path | None,
    empty_targets: list[ScrapeTarget] | None = None,
    incomplete_targets: list[ScrapeTarget] | None = None,
    retention_days: int = DEFAULT_RETENTION_DAYS,
    previous_override: dict[str, dict] | None = None,
    persist_local: bool = True,
) -> PriceDiffReport:
    """Compare current products with previous history, annotate each product, and optionally save local JSON."""
    if previous_override is not None:
        previous = {
            canonical_url(k): v
            for k, v in previous_override.items()
            if isinstance(k, str) and isinstance(v, dict) and canonical_url(k)
        }
    elif history_path is not None:
        previous = load_price_history(history_path)
    else:
        previous = {}
    is_first_run = len(previous) == 0

    report = PriceDiffReport(is_first_run=is_first_run, total_count=len(products))

    for item in products:
        key = canonical_url(item.url)
        new_price = item.sale_price
        new_stock = item.stock_status

        prev_entry = previous.get(key)
        if prev_entry is None:
            item.price_change = "首次紀錄" if is_first_run else "新上架"
            if not is_first_run:
                report.new_items.append(
                    PriceChangeItem(
                        brand=item.brand,
                        category=item.category,
                        name=item.name,
                        url=item.url,
                        old_price=None,
                        new_price=new_price,
                        new_price_str=item.sale_price_str,
                        original_price_str=item.original_price_str,
                        change_type="new",
                        stock_status=new_stock,
                    )
                )
            continue

        old_stock = prev_entry.get("stock_status")
        is_restocked = old_stock == "缺貨" and new_stock == "有庫存"
        if is_restocked:
            report.restocked_items.append(
                PriceChangeItem(
                    brand=item.brand,
                    category=item.category,
                    name=item.name,
                    url=item.url,
                    old_price=prev_entry.get("price_num"),
                    new_price=new_price,
                    new_price_str=item.sale_price_str,
                    original_price_str=item.original_price_str,
                    change_type="restock",
                    stock_status=new_stock,
                )
            )

        old_price = prev_entry.get("price_num")
        if old_price is None or new_price is None or old_price == new_price:
            if is_restocked:
                item.price_change = "補貨"
            else:
                item.price_change = "無變動"
                report.unchanged_count += 1
            continue

        diff = new_price - old_price
        pct = (diff / old_price * 100) if old_price > 0 else 0.0

        if diff < 0:
            label = f"降價 -¥{abs(diff):,} ({pct:.1f}%)"
            item.price_change = f"補貨 / {label}" if is_restocked else label
            report.price_drops.append(
                PriceChangeItem(
                    brand=item.brand,
                    category=item.category,
                    name=item.name,
                    url=item.url,
                    old_price=old_price,
                    new_price=new_price,
                    new_price_str=item.sale_price_str,
                    original_price_str=item.original_price_str,
                    change_type="drop",
                    diff_amount=abs(diff),
                    diff_percent=abs(pct),
                    stock_status=new_stock,
                )
            )
        else:
            label = f"漲價 +¥{diff:,} (+{pct:.1f}%)"
            item.price_change = f"補貨 / {label}" if is_restocked else label
            report.price_increases.append(
                PriceChangeItem(
                    brand=item.brand,
                    category=item.category,
                    name=item.name,
                    url=item.url,
                    old_price=old_price,
                    new_price=new_price,
                    new_price_str=item.sale_price_str,
                    original_price_str=item.original_price_str,
                    change_type="increase",
                    diff_amount=diff,
                    diff_percent=pct,
                    stock_status=new_stock,
                )
            )

    report.price_drops.sort(key=lambda c: (c.diff_percent, c.diff_amount), reverse=True)
    report.price_increases.sort(key=lambda c: (c.diff_percent, c.diff_amount), reverse=True)

    if persist_local and history_path is not None:
        save_price_history(
            products,
            history_path,
            previous=previous,
            empty_targets=empty_targets,
            incomplete_targets=incomplete_targets,
            retention_days=retention_days,
        )
    return report
