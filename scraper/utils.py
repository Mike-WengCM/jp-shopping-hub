"""Shared utilities: logging, Taipei timezone, URL normalization, exclusion filtering, and atomic I/O."""

import csv
import html
import io
import json
import logging
import os
import re
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterable
from urllib.parse import urlparse
from zoneinfo import ZoneInfo

from config import LOG_FILE
from models import Product

try:
    TZ_TAIPEI: timezone | ZoneInfo = ZoneInfo("Asia/Taipei")
except Exception:
    # Windows Python without tzdata package falls back to fixed UTC+8 (Taiwan observes no DST).
    TZ_TAIPEI = timezone(timedelta(hours=8), name="Asia/Taipei")

CSV_FIELDNAMES: list[str] = [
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

PROMO_EXCLUDE_SUBSTRINGS: tuple[str, ...] = (
    "/products/",
    "/cart",
    "/account",
    "/login",
    "/search",
    "/pages/",
    "/customer",
    "/help",
    "/store",
    "/wishlist",
    ".html",
    "womens",
    "women",
    "apparel",
    "shoes",
    "accessories",
    "watches",
    "jewelry",
    "belts",
    "caps",
    "clothing",
)
PROMO_EXCLUDE_TEXT: tuple[str, ...] = (
    "ウィメンズ",
    "レディース",
    "ウェア",
    "シューズ",
    "アクセサリー",
    "時計",
    "ジュエリー",
    "ベルト",
    "帽子",
)
PROMO_MEN_PATH_KEYWORDS: tuple[str, ...] = ("mens", "/men/", "/men-")
PROMO_TARGET_PATH_KEYWORDS: tuple[str, ...] = (
    "bag",
    "bags",
    "handbag",
    "backpack",
    "wallet",
    "slg",
    "pouch",
    "card-case",
)
PROMO_TARGET_TEXT_KEYWORDS: tuple[str, ...] = (
    "メンズ －バッグ",
    "メンズ－バッグ",
    "メンズ－財布・小物",
    "メンズ－財布＆革小物",
    "バッグ",
    "バックパック",
    "財布",
    "小物",
    "革小物",
)

_LOGGING_CONFIGURED = False


def setup_logging(level: int = logging.INFO) -> logging.Logger:
    """Configure root logger for stdout (and optional LOG_FILE) once."""
    global _LOGGING_CONFIGURED
    root = logging.getLogger("outlet_scraper")
    if _LOGGING_CONFIGURED:
        return root

    root.setLevel(level)
    formatter = logging.Formatter(
        fmt="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
        datefmt="%Y-%m-%d %H:%M:%S",
    )

    console_handler = logging.StreamHandler()
    console_handler.setFormatter(formatter)
    root.addHandler(console_handler)

    if LOG_FILE:
        log_path = Path(LOG_FILE)
        log_path.parent.mkdir(parents=True, exist_ok=True)
        file_handler = logging.FileHandler(log_path, encoding="utf-8")
        file_handler.setFormatter(formatter)
        root.addHandler(file_handler)

    root.propagate = False
    _LOGGING_CONFIGURED = True
    return root


def get_logger(name: str) -> logging.Logger:
    """Return a child logger under the application namespace."""
    setup_logging()
    return logging.getLogger(f"outlet_scraper.{name}")


def now_taipei() -> datetime:
    """Return current datetime in Asia/Taipei (UTC+8)."""
    return datetime.now(TZ_TAIPEI)


def now_taipei_str(fmt: str = "%Y-%m-%d %H:%M:%S") -> str:
    """Return formatted current timestamp in Asia/Taipei."""
    return now_taipei().strftime(fmt)


def format_jpy(price: int | None) -> str:
    """Format an integer JPY price like '¥16,500', or '' if None."""
    return f"¥{price:,}" if price is not None else ""


def parse_price_int(price_text: str) -> int | None:
    """Extract numeric integer value from a formatted price string like '¥21,120'."""
    digits = re.sub(r"[^\d]", "", price_text or "")
    return int(digits) if digits else None


_FULLWIDTH_PROMO_TRANS = str.maketrans("０１２３４５６７８９％＋", "0123456789%+")
_OPERATIONAL_NOTICE_KEYWORDS: tuple[str, ...] = (
    "年末年始",
    "休業",
    "発送",
    "配送遅延",
    "メンテナンス",
    "重要なお知らせ",
    "システム",
    "お詫び",
    "カスタマーサービス",
)
_EXTRA_DISCOUNT_KEYWORDS: tuple[str, ...] = (
    "さらに",
    "カートで",
    "カート内",
    "点以上",
    "まとめ買い",
    "クーポン",
    "アプリ限定",
    "円引き",
    "buy 2",
    "buy2",
    "extra",
    "code",
)


def normalize_fullwidth_text(text: str) -> str:
    """Convert full-width digits, %, and + signs to ASCII and collapse whitespace."""
    return " ".join((text or "").translate(_FULLWIDTH_PROMO_TRANS).split()).strip()


def strip_html_text(raw: str) -> str:
    """Strip HTML tags, unescape entities, and normalize whitespace."""
    cleaned = re.sub(r"<[^>]+>", " ", raw or "")
    cleaned = html.unescape(cleaned)
    return " ".join(cleaned.split()).strip()


def is_operational_notice(text: str) -> bool:
    """Return True for holiday/shipping/maintenance notices that are not promotions."""
    return any(kw in (text or "") for kw in _OPERATIONAL_NOTICE_KEYWORDS)


def is_extra_discount_text(text: str) -> bool:
    """Return True when promo text looks like an extra/checkout/multi-buy discount."""
    norm = normalize_fullwidth_text(text)
    if not norm or is_operational_notice(norm):
        return False
    lower = norm.lower()
    has_discount_word = any(kw in lower for kw in _EXTRA_DISCOUNT_KEYWORDS)
    has_pct_or_off = bool(re.search(r"\d+\s*%\s*off|off\s*\d+\s*%", lower))
    return has_discount_word and (has_pct_or_off or "割引" in norm or "円引" in norm or "点以上" in norm)


def extract_discount_pct_and_qty(text: str) -> tuple[int | None, int]:
    """Parse (discount_pct_or_none, min_qty) from promo text (supports full-width Japanese)."""
    norm = normalize_fullwidth_text(text)
    pct_match = re.search(r"(\d{1,2})\s*%\s*(?:off|OFF|割引)?", norm, flags=re.IGNORECASE)
    pct = int(pct_match.group(1)) if pct_match and 0 < int(pct_match.group(1)) < 90 else None
    qty_match = re.search(r"(\d+)\s*点以上", norm)
    if not qty_match:
        qty_match = re.search(r"\bbuy\s*(\d+)\b", norm, flags=re.IGNORECASE)
    min_qty = int(qty_match.group(1)) if qty_match and int(qty_match.group(1)) >= 1 else 1
    return pct, min_qty


def estimate_discounted_price(price: int | None, discount_pct: int | None = None, fixed_amount: int | None = None) -> int | None:
    """Compute estimated post-discount JPY price without mutating the base sale_price."""
    if price is None or price <= 0:
        return None
    if discount_pct is not None and 0 < discount_pct < 100:
        return max(0, int(round(price * (100 - discount_pct) / 100)))
    if fixed_amount is not None and fixed_amount > 0:
        return max(0, int(price - fixed_amount))
    return None


def parse_iso_utc(raw: object) -> datetime | None:
    """Parse an ISO-8601 timestamp string into a UTC-aware datetime, or None."""
    if not isinstance(raw, str) or not raw.strip():
        return None
    try:
        dt = datetime.fromisoformat(raw.strip().replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except ValueError:
        return None


def normalize_url(url: str) -> str:
    """Strip query/fragment and trailing slash, lowering scheme and netloc."""
    raw = (url or "").strip()
    if not raw:
        return ""
    parsed = urlparse(raw)
    if not parsed.scheme or not parsed.netloc:
        return raw
    clean_path = parsed.path.rstrip("/") or "/"
    return f"{parsed.scheme.lower()}://{parsed.netloc.lower()}{clean_path}"


def canonical_url(url: str) -> str:
    """Return lowercase normalized URL for consistent deduplication, matching, and history keys."""
    return normalize_url(url).lower()


class UrlExclusionFilter:
    """Pre-compiled URL exclusion matcher supporting exact normalized URLs and substring rules."""

    def __init__(self, excluded_urls: Iterable[str] | None = None) -> None:
        exact: set[str] = set()
        substrings: list[str] = []
        for entry in excluded_urls or ():
            clean = (entry or "").strip().lower()
            if not clean:
                continue
            if clean.startswith(("http://", "https://")):
                exact.add(clean)
                exact.add(canonical_url(clean))
            else:
                substrings.append(clean)
        self._exact = frozenset(exact)
        self._substrings = tuple(substrings)

    def __bool__(self) -> bool:
        return bool(self._exact or self._substrings)

    def matches(self, url: str) -> bool:
        if not url or not self:
            return False
        raw_lower = url.strip().lower()
        if raw_lower in self._exact or canonical_url(url) in self._exact:
            return True
        return any(sub in raw_lower for sub in self._substrings)


def is_promo_candidate(path: str, title: str) -> bool:
    """Return True if a collection/category path & title look like a men's bag/wallet promo."""
    lower_path = path.lower()
    if any(ex in lower_path for ex in PROMO_EXCLUDE_SUBSTRINGS):
        return False
    if any(ex in title for ex in PROMO_EXCLUDE_TEXT):
        return False
    is_mens = any(kw in lower_path for kw in PROMO_MEN_PATH_KEYWORDS) or "メンズ" in title
    is_target = any(kw in lower_path for kw in PROMO_TARGET_PATH_KEYWORDS) or any(
        kw in title for kw in PROMO_TARGET_TEXT_KEYWORDS
    )
    return is_mens and is_target


def atomic_write_text(path: Path, content: str, encoding: str = "utf-8") -> None:
    """Write text atomically using a temporary file in the same directory."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=f".{path.name}.", suffix=".tmp", dir=str(path.parent))
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "w", encoding=encoding, newline="") as f:
            f.write(content)
        os.replace(tmp_path, path)
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise


def atomic_write_json(path: Path, data: Any) -> None:
    """Serialize data as UTF-8 JSON and write atomically."""
    atomic_write_text(path, json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


def load_discovered_urls(path: Path) -> set[str]:
    """Load previously discovered promo URLs (normalized) from JSON."""
    if not path.exists():
        return set()
    try:
        with path.open("r", encoding="utf-8") as f:
            data = json.load(f)
            return {normalize_url(u) for u in data if isinstance(u, str)} if isinstance(data, list) else set()
    except Exception:
        return set()


def save_discovered_urls(urls: set[str], path: Path) -> None:
    """Atomically save discovered promo URLs to JSON."""
    logger = get_logger("utils")
    try:
        atomic_write_json(path, sorted(urls))
    except Exception as exc:
        logger.warning("儲存探索紀錄失敗 (%s): %s", path, exc)


def save_to_csv(products: list[Product], output_path: Path) -> None:
    """Write scraped products atomically to a UTF-8 BOM CSV file."""
    logger = get_logger("utils")
    buf = io.StringIO()
    writer = csv.DictWriter(buf, fieldnames=CSV_FIELDNAMES, extrasaction="ignore")
    writer.writeheader()
    writer.writerows(p.to_csv_dict() for p in products)
    atomic_write_text(output_path, buf.getvalue(), encoding="utf-8-sig")
    logger.info("已成功輸出 %d 筆商品至 CSV: %s", len(products), output_path)
