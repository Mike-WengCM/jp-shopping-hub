import os
from dataclasses import dataclass
from pathlib import Path
from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent
load_dotenv(BASE_DIR / ".env")


@dataclass(frozen=True)
class ScrapeTarget:
    """Configuration for a single category URL to scrape."""

    brand: str
    category: str
    url: str
    site_type: str  # "michaelkors" or "coach"


@dataclass(frozen=True)
class WatchItem:
    """Configuration for a specific product URL or keyword to watch."""

    label: str
    query: str  # product URL or product name keyword


TARGETS: list[ScrapeTarget] = [
    ScrapeTarget(
        brand="Michael Kors",
        category="Men's Bags",
        url="https://www.michaelkorsoutlet.jp/collections/mens-bags",
        site_type="michaelkors",
    ),
    ScrapeTarget(
        brand="Michael Kors",
        category="Men's SLG",
        url="https://www.michaelkorsoutlet.jp/collections/mens-slg",
        site_type="michaelkors",
    ),
    ScrapeTarget(
        brand="Michael Kors",
        category="PP Men's Bags",
        url="https://www.michaelkorsoutlet.jp/collections/pp-mens-bags",
        site_type="michaelkors",
    ),
    ScrapeTarget(
        brand="Michael Kors",
        category="PP Men's SLG",
        url="https://www.michaelkorsoutlet.jp/collections/pp-mens-slg",
        site_type="michaelkors",
    ),
    ScrapeTarget(
        brand="Michael Kors",
        category="Online Men's Bags",
        url="https://www.michaelkorsoutlet.jp/collections/online-mens-bags",
        site_type="michaelkors",
    ),
    ScrapeTarget(
        brand="Michael Kors",
        category="Online Men's SLG",
        url="https://www.michaelkorsoutlet.jp/collections/online-mens-slg",
        site_type="michaelkors",
    ),
    ScrapeTarget(
        brand="Coach",
        category="Men's Handbags",
        url="https://japan.coachoutlet.com/shop/mens/handbags",
        site_type="coach",
    ),
    ScrapeTarget(
        brand="Coach",
        category="Men's Wallets",
        url="https://japan.coachoutlet.com/shop/mens/wallets",
        site_type="coach",
    ),
]

HEADLESS: bool = os.getenv("HEADLESS", "false").strip().lower() == "true"
SCHEDULE_TIME: str = os.getenv("SCHEDULE_TIME", "09:00").strip()

TELEGRAM_BOT_TOKEN: str = os.getenv("TELEGRAM_BOT_TOKEN", "").strip()
TELEGRAM_CHAT_ID: str = os.getenv("TELEGRAM_CHAT_ID", "").strip()
DISCORD_WEBHOOK_URL: str = os.getenv("DISCORD_WEBHOOK_URL", "").strip()

GOOGLE_CREDENTIALS_FILE: Path = BASE_DIR / os.getenv(
    "GOOGLE_CREDENTIALS_FILE", "service_account.json"
).strip()
GOOGLE_SHEET_ID: str = os.getenv("GOOGLE_SHEET_ID", "").strip()

# Each brand keeps its own state files so MK (GitHub Actions) and Coach (local)
# can run independently without git conflicts.
BRAND_KEYS: tuple[str, ...] = ("mk", "coach")
BRAND_SITE_TYPES: dict[str, str] = {"mk": "michaelkors", "coach": "coach"}
BRAND_LABELS: dict[str, str] = {"mk": "Michael Kors", "coach": "Coach"}
BRAND_DOMAINS: dict[str, str] = {"mk": "michaelkorsoutlet", "coach": "coachoutlet"}
OUTPUT_CSVS: dict[str, Path] = {k: BASE_DIR / f"outlet_products_{k}.csv" for k in BRAND_KEYS}
PRICE_HISTORY_FILES: dict[str, Path] = {k: BASE_DIR / f"price_history_{k}.json" for k in BRAND_KEYS}
DISCOVERED_URLS_FILES: dict[str, Path] = {k: BASE_DIR / f"discovered_urls_{k}.json" for k in BRAND_KEYS}
EXCLUDE_URLS: list[str] = [
    u.strip() for u in os.getenv("EXCLUDE_URLS", "").split(",") if u.strip()
]
LOG_FILE: str = os.getenv("LOG_FILE", "").strip()

SUPABASE_URL: str = os.getenv("SUPABASE_URL", "").strip().rstrip("/")
SUPABASE_SERVICE_ROLE_KEY: str = os.getenv("SUPABASE_SERVICE_ROLE_KEY", "").strip()
