"""Michael Kors Outlet JP scraper using the public Shopify JSON endpoints (no browser needed)."""

import re
import time
from urllib.parse import urlparse

import requests

from config import DISCOVERED_URLS_FILES, ScrapeTarget, WatchItem
from models import Product, ScrapeRunResult
from utils import (
    UrlExclusionFilter,
    canonical_url,
    format_jpy,
    get_logger,
    is_promo_candidate,
    load_discovered_urls,
    normalize_url,
    now_taipei_str,
    save_discovered_urls,
)

logger = get_logger("mk_api")

BASE_URL = "https://www.michaelkorsoutlet.jp"
BRAND = "Michael Kors"
PAGE_LIMIT = 250
MAX_PAGES = 20
REQUEST_INTERVAL = 1.5
MAX_RETRY_AFTER = 65
HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    ),
    "Accept-Language": "ja-JP,ja;q=0.9",
}


def _get_json(
    session: requests.Session,
    url: str,
    params: dict | None = None,
    retries: int = 3,
) -> dict | None:
    """GET a JSON document with retry & 429 backoff; return None on 404 or exhausted retries."""
    rate_limit_waits = 0
    for attempt in range(1, retries + 1):
        try:
            resp = session.get(url, params=params, timeout=30)
            if resp.status_code == 404:
                return None
            if resp.status_code == 429:
                retry_after = _to_int(resp.headers.get("Retry-After"))
                wait_sec = min(retry_after, MAX_RETRY_AFTER) if retry_after and retry_after > 0 else 2 * attempt
                logger.warning("請求被限流 429 (%s)，等待 %s 秒後重試 (%d/%d)", url, wait_sec, attempt, retries)
                # One long Retry-After wait recovers transient 60s windows; a second 429 usually means IP cooldown.
                if attempt < retries and rate_limit_waits < 1:
                    rate_limit_waits += 1
                    time.sleep(wait_sec)
                    continue
                return None
            resp.raise_for_status()
            return resp.json()
        except Exception as exc:
            logger.warning("請求失敗 (%s) 第 %d/%d 次: %s", url, attempt, retries, exc)
            if attempt < retries:
                time.sleep(2 * attempt)
    return None


def _to_int(value: object) -> int | None:
    try:
        return int(float(str(value)))
    except (TypeError, ValueError):
        return None


def _js_price(value: object) -> object:
    """`/products/<handle>.js` returns prices multiplied by 100 (int); `.json` returns strings."""
    if isinstance(value, int):
        return value // 100
    return value


def _normalize_image_url(raw: object) -> str:
    """Normalize a Shopify image URL (handles protocol-relative '//' URLs)."""
    if not isinstance(raw, str):
        return ""
    url = raw.strip()
    if not url:
        return ""
    if url.startswith("//"):
        return f"https:{url}"
    return url


def _extract_mk_image_url(prod: dict) -> str:
    """Extract the primary product image URL from Shopify .json or .js payload."""
    images = prod.get("images")
    if isinstance(images, list) and images:
        first = images[0]
        if isinstance(first, dict):
            url = _normalize_image_url(first.get("src") or first.get("url"))
            if url:
                return url
        elif isinstance(first, str):
            url = _normalize_image_url(first)
            if url:
                return url

    featured = prod.get("featured_image")
    if isinstance(featured, dict):
        url = _normalize_image_url(featured.get("src") or featured.get("url"))
        if url:
            return url
    elif isinstance(featured, str):
        url = _normalize_image_url(featured)
        if url:
            return url

    image_obj = prod.get("image")
    if isinstance(image_obj, dict):
        return _normalize_image_url(image_obj.get("src") or image_obj.get("url"))
    return _normalize_image_url(image_obj)


def _extract_variant_image_url(prod: dict, variant: dict | None) -> str:
    """Resolve the image URL for a chosen Shopify variant, falling back to the primary product image."""
    if isinstance(variant, dict):
        featured = variant.get("featured_image")
        if isinstance(featured, dict):
            url = _normalize_image_url(featured.get("src") or featured.get("url"))
            if url:
                return url
        elif isinstance(featured, str):
            url = _normalize_image_url(featured)
            if url:
                return url

        target_image_id = variant.get("image_id")
        target_variant_id = variant.get("id")
        images = prod.get("images")
        if isinstance(images, list):
            for img in images:
                if not isinstance(img, dict):
                    continue
                img_id = img.get("id")
                vids = img.get("variant_ids") or []
                if (target_image_id is not None and img_id == target_image_id) or (
                    target_variant_id is not None and target_variant_id in vids
                ):
                    url = _normalize_image_url(img.get("src") or img.get("url"))
                    if url:
                        return url
    return _extract_mk_image_url(prod)


def _count_color_availability(variants: list[dict]) -> tuple[int | None, int | None]:
    """Count (in_stock_colors, total_colors) grouped by Shopify option1 (color)."""
    if not variants:
        return None, None
    color_groups: dict[str, bool] = {}
    for idx, v in enumerate(variants):
        if not isinstance(v, dict):
            continue
        color_key = str(v.get("option1") or v.get("title") or v.get("id") or idx).strip()
        is_avail = bool(v.get("available"))
        color_groups[color_key] = color_groups.get(color_key, False) or is_avail
    if not color_groups:
        return None, None
    return sum(1 for avail in color_groups.values() if avail), len(color_groups)


def _product_to_item(prod: dict, brand: str, category: str, scraped_at: str) -> Product:
    """Convert a Shopify product JSON object into a Product instance."""
    variants = [v for v in (prod.get("variants") or []) if isinstance(v, dict)]
    in_stock_variants = [v for v in variants if v.get("available")]
    in_stock = bool(in_stock_variants)
    available_colors, total_colors = _count_color_availability(variants)

    # Prefer in-stock variants when computing lowest price & link so a sold-out cheaper variant doesn't mislead.
    price_pool = in_stock_variants if in_stock_variants else variants
    chosen_variant: dict | None = None
    if price_pool:
        chosen_variant = min(
            price_pool,
            key=lambda v: _to_int(v.get("price")) if _to_int(v.get("price")) is not None else 10**12,
        )

    prices = [p for p in (_to_int(v.get("price")) for v in price_pool) if p is not None]
    compare = [p for p in (_to_int(v.get("compare_at_price")) for v in price_pool) if p]
    price = min(prices) if prices else None
    original = max(compare) if compare else None
    orig_str = format_jpy(original) if original and price is not None and original > price else ""

    handle = str(prod.get("handle") or "")
    product_url = f"{BASE_URL}/products/{handle}"
    if in_stock and isinstance(chosen_variant, dict) and chosen_variant.get("id"):
        product_url = f"{product_url}?variant={chosen_variant['id']}"

    return Product(
        brand=brand,
        category=category,
        name=(prod.get("title") or "").strip(),
        stock_status="有庫存" if in_stock else "缺貨",
        sale_price_str=format_jpy(price),
        sale_price=price,
        original_price_str=orig_str,
        url=product_url,
        updated_at=scraped_at,
        image_url=_extract_variant_image_url(prod, chosen_variant),
        available_colors=available_colors,
        total_colors=total_colors,
    )


def _collection_handle(url: str) -> str:
    match = re.search(r"/collections/([^/?#]+)", urlparse(url).path)
    return match.group(1) if match else ""


def _product_handle(url: str) -> str:
    path = urlparse(url).path
    if "/products/" not in path.lower():
        return ""
    idx = path.lower().index("/products/") + len("/products/")
    return path[idx:].strip("/").split("/")[0]


def fetch_collection(session: requests.Session, handle: str) -> tuple[list[dict], bool]:
    """Fetch every product object of a collection. Returns (products, is_complete)."""
    products: list[dict] = []
    is_complete = True
    for page in range(1, MAX_PAGES + 1):
        data = _get_json(
            session,
            f"{BASE_URL}/collections/{handle}/products.json",
            params={"limit": PAGE_LIMIT, "page": page},
        )
        if data is None:
            logger.warning("  collection %s 第 %d 頁請求失敗，標記為抓取不完整。", handle, page)
            is_complete = False
            break
        batch = data.get("products") or []
        if not batch:
            break
        products.extend(batch)
        if len(batch) < PAGE_LIMIT:
            break
        if page == MAX_PAGES:
            logger.warning("  collection %s 已達頁數上限 %d，標記為抓取不完整。", handle, MAX_PAGES)
            is_complete = False
            break
        time.sleep(REQUEST_INTERVAL)
    return products, is_complete


def scrape_targets(
    session: requests.Session,
    targets: list[ScrapeTarget],
    scraped_at: str,
    exclusion_filter: UrlExclusionFilter | None = None,
) -> tuple[list[Product], list[ScrapeTarget], list[ScrapeTarget]]:
    """Scrape all MK collection targets. Returns (products, empty_targets, incomplete_targets)."""
    items: list[Product] = []
    empty: list[ScrapeTarget] = []
    incomplete: list[ScrapeTarget] = []
    seen: set[str] = set()
    ex_filter = exclusion_filter or UrlExclusionFilter()

    for target in targets:
        handle = _collection_handle(target.url)
        logger.info("正在取得 [%s - %s] (collection: %s)", target.brand, target.category, handle or "?")
        if handle:
            raw, is_complete = fetch_collection(session, handle)
        else:
            raw, is_complete = [], False
        count = 0
        fetched = len(raw)
        for prod in raw:
            item = _product_to_item(prod, target.brand, target.category, scraped_at)
            key = canonical_url(item.url)
            if key in seen or ex_filter.matches(item.url):
                continue
            seen.add(key)
            items.append(item)
            count += 1
        logger.info("  完成 %d 筆不重複商品（分類共 %d 筆，完整=%s）。", count, fetched, is_complete)
        if fetched == 0:
            empty.append(target)
        elif not is_complete:
            incomplete.append(target)
        time.sleep(REQUEST_INTERVAL)
    return items, empty, incomplete


def _fetch_single_product(session: requests.Session, handle: str) -> tuple[dict | None, bool]:
    """Fetch a single Shopify product, preferring .js (has stock status) over .json."""
    js_data = _get_json(session, f"{BASE_URL}/products/{handle}.js")
    if isinstance(js_data, dict):
        return js_data, True
    json_data = _get_json(session, f"{BASE_URL}/products/{handle}.json")
    if isinstance(json_data, dict):
        prod = json_data.get("product", json_data)
        if isinstance(prod, dict):
            return prod, False
    return None, False


def fetch_watched_products(
    session: requests.Session,
    watchlist: list[WatchItem] | None,
    existing: list[Product],
    scraped_at: str,
    failed_keys: set[str] | None = None,
) -> list[Product]:
    """Directly fetch watched MK product URLs that were not found in the category listings."""
    extras: list[Product] = []
    seen = {canonical_url(p.url) for p in existing if p.url}

    for w in watchlist or []:
        q = w.query.strip()
        if "michaelkorsoutlet" not in q.lower() or "/products/" not in q.lower():
            continue
        handle = _product_handle(q)
        if not handle:
            continue
        canonical_product_url = f"{BASE_URL}/products/{handle}"
        key = canonical_url(canonical_product_url)
        if key in seen:
            continue

        logger.info("正在直抓未出現在分類清單的關注商品: %s", canonical_product_url)
        prod, is_js = _fetch_single_product(session, handle)
        if not prod:
            logger.warning("  直抓關注商品失敗: %s", canonical_product_url)
            if failed_keys is not None and key:
                failed_keys.add(key)
            continue

        if is_js and isinstance(prod.get("variants"), list):
            for v in prod["variants"]:
                v["price"] = _js_price(v.get("price"))
                v["compare_at_price"] = _js_price(v.get("compare_at_price"))
        prod.setdefault("handle", handle)

        item = _product_to_item(prod, BRAND, "關注商品直抓", scraped_at)
        extras.append(item)
        seen.add(key)
        logger.info("  直抓成功: %s | %s | %s", item.name, item.sale_price_str, item.stock_status)
        time.sleep(REQUEST_INTERVAL)
    return extras


def discover_promo_collections(
    session: requests.Session,
    active_targets: list[ScrapeTarget],
    exclusion_filter: UrlExclusionFilter | None = None,
) -> list[dict[str, str]]:
    """Find new men's bag/wallet collections via /collections.json that are not monitored yet."""
    discovered_file = DISCOVERED_URLS_FILES["mk"]
    monitored = {canonical_url(t.url) for t in active_targets}
    seen_before = {canonical_url(u) for u in load_discovered_urls(discovered_file)}
    saved_urls = load_discovered_urls(discovered_file)
    ex_filter = exclusion_filter or UrlExclusionFilter()

    session_seen: set[str] = set()
    session_urls: set[str] = set()
    found: list[dict[str, str]] = []

    for page in range(1, 6):
        data = _get_json(session, f"{BASE_URL}/collections.json", params={"limit": PAGE_LIMIT, "page": page})
        cols = (data or {}).get("collections") or []
        if not cols:
            break
        for col in cols:
            handle = col.get("handle", "")
            title = (col.get("title") or "").strip()
            norm = normalize_url(f"{BASE_URL}/collections/{handle}")
            key = canonical_url(norm)
            path = f"/collections/{handle}"

            if ex_filter.matches(norm):
                continue
            if not is_promo_candidate(path, title):
                continue
            if key in monitored or key in seen_before or key in session_seen:
                continue

            session_seen.add(key)
            session_urls.add(norm)
            found.append({"brand": BRAND, "title": title[:60] or handle, "url": norm})
        if len(cols) < PAGE_LIMIT:
            break
        time.sleep(REQUEST_INTERVAL)

    if found:
        save_discovered_urls(saved_urls | session_urls, discovered_file)
        logger.info("共發現 %d 個新的疑似活動/分類連結。", len(found))
    else:
        logger.info("本次未發現新的未監控活動連結。")
    return found[:15]


def run_mk_scraper(
    targets: list[ScrapeTarget],
    discover_promos: bool = True,
    excluded_urls: set[str] | None = None,
    watchlist: list[WatchItem] | None = None,
) -> ScrapeRunResult:
    """Run the full MK scrape via Shopify JSON endpoints."""
    ex_filter = UrlExclusionFilter(excluded_urls)
    target_list = [t for t in targets if not ex_filter.matches(t.url)]
    skipped_count = len(targets) - len(target_list)
    if skipped_count:
        logger.info("已依排除清單略過 %d 個 MK 監控網址。", skipped_count)

    scraped_at = now_taipei_str()
    result = ScrapeRunResult()

    with requests.Session() as session:
        session.headers.update(HEADERS)
        result.products, result.empty_targets, result.incomplete_targets = scrape_targets(
            session, target_list, scraped_at, ex_filter
        )
        result.products.extend(
            fetch_watched_products(
                session,
                watchlist,
                result.products,
                scraped_at,
                failed_keys=result.failed_watched_keys,
            )
        )
        if discover_promos:
            try:
                result.discovered_promos = discover_promo_collections(session, target_list, ex_filter)
            except Exception as exc:
                logger.warning("探索 MK 分類失敗: %s", exc)
    return result
