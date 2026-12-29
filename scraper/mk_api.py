"""Michael Kors Outlet JP scraper using the public Shopify JSON endpoints (no browser needed)."""

from datetime import datetime, timezone
from html.parser import HTMLParser
import json
import re
import time
from urllib.parse import urlparse

import requests

from config import DISCOVERED_URLS_FILES, ScrapeTarget, WatchItem
from models import Product, ScrapeRunResult
from utils import (
    UrlExclusionFilter,
    canonical_url,
    estimate_discounted_price,
    extract_discount_pct_and_qty,
    format_jpy,
    get_logger,
    is_extra_discount_text,
    is_promo_candidate,
    load_discovered_urls,
    normalize_fullwidth_text,
    normalize_url,
    now_taipei_str,
    parse_iso_utc,
    save_discovered_urls,
    strip_html_text,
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


def _get_with_retry(
    session: requests.Session,
    url: str,
    params: dict | None = None,
    retries: int = 3,
    as_json: bool = True,
) -> dict | str | None:
    """GET a JSON or text document with retry & 429 backoff; return None on 404 or exhausted retries."""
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
            return resp.json() if as_json else resp.text
        except Exception as exc:
            logger.warning("請求失敗 (%s) 第 %d/%d 次: %s", url, attempt, retries, exc)
            if attempt < retries:
                time.sleep(2 * attempt)
    return None


def _get_json(
    session: requests.Session,
    url: str,
    params: dict | None = None,
    retries: int = 3,
) -> dict | None:
    """GET a JSON document with retry & 429 backoff; return None on 404 or exhausted retries."""
    data = _get_with_retry(session, url, params=params, retries=retries, as_json=True)
    return data if isinstance(data, dict) else None


def _get_text(
    session: requests.Session,
    url: str,
    retries: int = 3,
) -> str | None:
    """GET an HTML/text document with retry & 429 backoff."""
    data = _get_with_retry(session, url, retries=retries, as_json=False)
    return data if isinstance(data, str) else None


class _AnnouncementBarParser(HTMLParser):
    """Extract (text, href) entries from Shopify .announcement-bar__message elements."""

    def __init__(self) -> None:
        super().__init__()
        self._stack: list[tuple[str, bool]] = []
        self._in_msg = False
        self._msg_depth = 0
        self._buf: list[str] = []
        self._href = ""
        self.messages: list[tuple[str, str]] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attr_map = dict(attrs)
        cls = (attr_map.get("class") or "").split()
        is_msg = "announcement-bar__message" in cls
        if not self._in_msg and is_msg:
            self._in_msg = True
            self._msg_depth = 1
            self._buf = []
            self._href = ""
        elif self._in_msg:
            self._msg_depth += 1
            if tag == "a" and not self._href and attr_map.get("href"):
                self._href = str(attr_map["href"]).strip()
        self._stack.append((tag, is_msg))

    def handle_data(self, data: str) -> None:
        if self._in_msg and data:
            self._buf.append(data)

    def handle_endtag(self, tag: str) -> None:
        if self._in_msg:
            self._msg_depth -= 1
            if self._msg_depth <= 0:
                text = " ".join("".join(self._buf).split()).strip()
                href = self._href
                if href.startswith("/"):
                    href = f"{BASE_URL}{href}"
                if text:
                    self.messages.append((text, href))
                self._in_msg = False
                self._msg_depth = 0
                self._buf = []
                self._href = ""
        if self._stack:
            self._stack.pop()


def parse_mk_announcement_bar(html_text: str) -> list[tuple[str, str]]:
    """Parse announcement bar promo lines from MK homepage HTML."""
    if not html_text or "announcement-bar__message" not in html_text:
        return []
    parser = _AnnouncementBarParser()
    try:
        parser.feed(html_text)
    except Exception:
        return []
    return parser.messages


def _extract_first_href(raw_html: str) -> str:
    match = re.search(r'href=["\'](https?://[^"\']+|/[^"\']+)["\']', raw_html or "", flags=re.IGNORECASE)
    if not match:
        return ""
    href = match.group(1).strip()
    return f"{BASE_URL}{href}" if href.startswith("/") else href


def parse_mk_ruffruff_campaigns(
    html_text: str,
    now_utc: datetime | None = None,
) -> list[dict]:
    """Parse active product-discount campaigns from MK's embedded RuffRuff Order Bonus JSON."""
    if not html_text:
        return []
    match = re.search(
        r'<script[^>]*id=["\']ruffruff-order-bonus-discount-campaigns["\'][^>]*>(.*?)</script>',
        html_text,
        flags=re.IGNORECASE | re.DOTALL,
    )
    if not match:
        return []
    try:
        raw_campaigns = json.loads(match.group(1).strip())
    except Exception as exc:
        logger.warning("解析 MK RuffRuff 活動 JSON 失敗: %s", exc)
        return []
    if not isinstance(raw_campaigns, list):
        return []

    current = now_utc or datetime.now(timezone.utc)
    active: list[dict] = []

    for camp in raw_campaigns:
        if not isinstance(camp, dict):
            continue
        # Always trust campaign-level startsAt/endsAt; display.endsAt can be stale on reused campaigns.
        start_dt = parse_iso_utc(camp.get("startsAt"))
        end_dt = parse_iso_utc(camp.get("endsAt"))
        if start_dt and current < start_dt:
            continue
        if end_dt and current > end_dt:
            continue

        bonus = camp.get("bonus") or {}
        discounts = bonus.get("discounts") if isinstance(bonus, dict) else None
        if not isinstance(discounts, list):
            continue

        discount_info = camp.get("discountInfo") or {}
        display = camp.get("display") or {}
        pm = display.get("productMessage") or {}
        pm_text_obj = pm.get("text") if isinstance(pm, dict) else {}
        raw_pm_html = str((pm_text_obj or {}).get("ja") or "")
        pm_text = normalize_fullwidth_text(strip_html_text(raw_pm_html))
        pm_href = _extract_first_href(raw_pm_html)
        camp_name = normalize_fullwidth_text(str(camp.get("name") or ""))
        title_str = normalize_fullwidth_text(str((discount_info or {}).get("title") or ""))
        combined_text = f"{camp_name} {title_str} {pm_text}"

        min_qty = 1
        for cond in camp.get("conditions") or []:
            if not isinstance(cond, dict):
                continue
            if cond.get("type") == "cartItemQuantity" and cond.get("operator") == "greaterThanOrEqual":
                q = _to_int(cond.get("quantity"))
                if q and q > min_qty:
                    min_qty = q

        app_only = ("アプリ" in combined_text) or bool(re.search(r"\bapp\b", combined_text, flags=re.IGNORECASE))
        method = str((discount_info or {}).get("method") or "").strip().lower()
        code = str((discount_info or {}).get("code") or "").strip()

        # Only show a future end timestamp on the banner (never show stale display.endsAt).
        display_ends_at = ""
        if end_dt:
            display_ends_at = str(camp.get("endsAt") or "").strip()
        else:
            disp_end_raw = str((display or {}).get("endsAt") or "").strip()
            disp_end_dt = parse_iso_utc(disp_end_raw)
            if disp_end_dt and disp_end_dt > current:
                display_ends_at = disp_end_raw

        for disc in discounts:
            if not isinstance(disc, dict) or disc.get("type") != "product":
                continue
            value = disc.get("value") or {}
            if not isinstance(value, dict):
                continue
            val_type = str(value.get("type") or "").strip().lower()
            pct: int | None = None
            fixed_amt: int | None = None
            if val_type == "percentage":
                pct_val = _to_int(value.get("percentage"))
                if pct_val and 0 < pct_val < 90:
                    pct = pct_val
            elif val_type in ("fixedamount", "fixed_amount", "amount"):
                amt_val = _to_int(value.get("fixedAmount"))
                if amt_val and amt_val > 0:
                    fixed_amt = amt_val
            if pct is None and fixed_amt is None:
                continue

            items = disc.get("items") or (pm.get("items") if isinstance(pm, dict) else {}) or {}
            filter_by = str(items.get("filterBy") or "").strip().lower()
            col_ids = {
                str(c.get("id"))
                for c in (items.get("collections") or [])
                if isinstance(c, dict) and c.get("id") is not None
            }
            prod_ids = {
                str(p.get("id"))
                for p in (items.get("products") or [])
                if isinstance(p, dict) and p.get("id") is not None
            }
            exclusions = items.get("exclusions") or {}
            exclude_on_sale = bool(exclusions.get("onSale")) if isinstance(exclusions, dict) else False

            raw_label = pm_text.replace("{{productDiscountedPrice}}", "").replace("(税込)", "")
            raw_label = " ".join(raw_label.replace("✨", "").split()).strip()
            if len(raw_label) > 80:
                raw_label = raw_label[:80]

            active.append(
                {
                    "id": str(camp.get("id") or ""),
                    "name": camp_name,
                    "raw_text": raw_label or camp_name,
                    "discount_pct": pct,
                    "fixed_amount": fixed_amt,
                    "min_qty": min_qty,
                    "app_only": app_only,
                    "method": method,
                    "code": code,
                    "filter_by": filter_by,
                    "collection_ids": col_ids,
                    "product_ids": prod_ids,
                    "exclude_on_sale": exclude_on_sale,
                    "ends_at": display_ends_at,
                    "url": pm_href,
                }
            )
    return active


def _mk_campaign_matches_handles(
    campaign: dict,
    handles: set[str],
    product_id: str,
    col_id_to_handle: dict[str, str],
) -> bool:
    if campaign.get("filter_by") == "all":
        return True
    prod_ids = campaign.get("product_ids") or set()
    if product_id and product_id in prod_ids:
        return True
    target_col_ids = campaign.get("collection_ids") or set()
    if not target_col_ids:
        return False
    target_handles = {col_id_to_handle[cid] for cid in target_col_ids if cid in col_id_to_handle}
    for h in handles:
        if h in target_handles:
            return True
        if "online" in target_handles and (h == "online" or h.startswith("online-")):
            return True
        if "online-mens" in target_handles and h.startswith("online-mens-"):
            return True
    return False


def _format_mk_promo_badge(campaign: dict, sale_price: int | None) -> str:
    pct = campaign.get("discount_pct")
    fixed = campaign.get("fixed_amount")
    min_qty = int(campaign.get("min_qty") or 1)
    app_only = bool(campaign.get("app_only"))

    disc_part = f"{pct}%OFF" if pct else f"折¥{fixed:,}"
    if app_only and min_qty >= 2:
        label = f"App滿{min_qty}件{disc_part}"
    elif app_only:
        label = f"App再{disc_part}"
    elif min_qty >= 2:
        label = f"滿{min_qty}件再{disc_part}"
    else:
        label = f"購物車再{disc_part}"

    est = estimate_discounted_price(sale_price, discount_pct=pct, fixed_amount=fixed)
    if est is not None:
        return f"{label} 約{format_jpy(est)}"
    return label


def _mk_campaign_scope_info(
    campaign: dict,
    col_id_to_handle: dict[str, str],
) -> tuple[str, str]:
    """Return (scope_key, scope_label_zh) for a campaign."""
    if campaign.get("filter_by") == "all":
        return "all", "全館"
    target_handles = [
        col_id_to_handle[cid]
        for cid in sorted(campaign.get("collection_ids") or ())
        if cid in col_id_to_handle
    ]
    if not target_handles:
        return "selected", "指定商品"
    if all(h == "online" or h.startswith("online-") for h in target_handles):
        if any("womens" in h for h in target_handles) and not any("mens" in h or h == "online" for h in target_handles):
            return "online-womens", "線上女款限定"
        return "online", "線上限定品"
    if all("mens" in h for h in target_handles):
        return "mens", "男款專區"
    return target_handles[0], "指定分類"


def apply_mk_promos(
    products: list[Product],
    campaigns: list[dict],
    announcement_bar: list[tuple[str, str]],
    collections: list[dict],
    product_handles: dict[str, set[str]],
    product_ids: dict[str, str],
) -> list[dict]:
    """Annotate MK products with promo_note (without mutating sale_price) and return banner announcements."""
    col_id_to_handle = {
        str(c["id"]): str(c["handle"]).strip()
        for c in (collections or [])
        if isinstance(c, dict) and c.get("id") is not None and c.get("handle")
    }

    sorted_campaigns = sorted(
        campaigns,
        key=lambda c: (
            int(c.get("min_qty") or 1),
            1 if c.get("app_only") else 0,
            -(int(c.get("discount_pct") or 0)),
            -(int(c.get("fixed_amount") or 0)),
        ),
    )

    # 1. Apply structured campaigns to matching products (without changing sale_price!).
    for item in products:
        key = canonical_url(item.url)
        handles = product_handles.get(key) or set()
        pid = product_ids.get(key) or ""
        badges: list[str] = []
        seen_rules: set[tuple] = set()
        for camp in sorted_campaigns:
            if camp.get("exclude_on_sale") and item.original_price_str:
                continue
            if not _mk_campaign_matches_handles(camp, handles, pid, col_id_to_handle):
                continue
            rule_sig = (
                bool(camp.get("app_only")),
                int(camp.get("min_qty") or 1),
                camp.get("discount_pct"),
                camp.get("fixed_amount"),
            )
            if rule_sig in seen_rules:
                continue
            seen_rules.add(rule_sig)
            badges.append(_format_mk_promo_badge(camp, item.sale_price))
        if badges:
            item.promo_note = " ｜ ".join(badges)

    # 2. Build top banner announcements (deduped).
    out_announcements: list[dict] = []
    covered_sigs: set[tuple[int | None, int]] = set()
    seen_titles: set[str] = set()

    for camp in sorted_campaigns:
        scope_key, scope_label = _mk_campaign_scope_info(camp, col_id_to_handle)
        if scope_key == "online-womens":
            continue
        pct = camp.get("discount_pct")
        fixed = camp.get("fixed_amount")
        min_qty = int(camp.get("min_qty") or 1)
        app_only = bool(camp.get("app_only"))
        code = str(camp.get("code") or "").strip()

        disc_str = f"{pct}% OFF" if pct else f"折 ¥{fixed:,}"
        parts = []
        if app_only:
            parts.append("App 限定")
        if min_qty >= 2:
            parts.append(f"滿 {min_qty} 件再 {disc_str}")
        else:
            parts.append(f"購物車再 {disc_str}")
        headline = f"{scope_label}：{''.join(parts) if len(parts) == 1 else ' '.join(parts)}"
        if code:
            headline = f"{headline}（碼 {code}）"
        if headline in seen_titles:
            continue
        seen_titles.add(headline)
        covered_sigs.add((pct, min_qty))

        link_url = str(camp.get("url") or "").strip()
        if not link_url:
            if scope_key == "online":
                link_url = f"{BASE_URL}/collections/online-mens-bags"
            else:
                link_url = f"{BASE_URL}/"

        out_announcements.append(
            {
                "title": headline,
                "raw_text": str(camp.get("raw_text") or ""),
                "scope": scope_key,
                "discount_pct": pct,
                "min_qty": min_qty,
                "app_only": app_only,
                "code": code,
                "ends_at": str(camp.get("ends_at") or ""),
                "url": link_url,
            }
        )

    # Include extra-discount announcement-bar notices not already covered by RuffRuff campaigns.
    for raw_msg, href in announcement_bar:
        if not is_extra_discount_text(raw_msg):
            continue
        pct, min_qty = extract_discount_pct_and_qty(raw_msg)
        if (pct, min_qty) in covered_sigs:
            continue
        norm_msg = normalize_fullwidth_text(raw_msg).rstrip("▸").strip()
        if norm_msg in seen_titles:
            continue
        seen_titles.add(norm_msg)
        # Swap women's link to men's online bags if announcement mentions オンライン.
        link_url = href or f"{BASE_URL}/"
        if "/collections/online-womens" in link_url:
            link_url = f"{BASE_URL}/collections/online-mens-bags"
        out_announcements.append(
            {
                "title": norm_msg,
                "raw_text": norm_msg,
                "scope": "online" if "オンライン" in norm_msg else "sitewide",
                "discount_pct": pct,
                "min_qty": min_qty,
                "app_only": "アプリ" in norm_msg,
                "code": "",
                "ends_at": "",
                "url": link_url,
            }
        )

    return out_announcements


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
    product_handles_out: dict[str, set[str]] | None = None,
    product_ids_out: dict[str, str] | None = None,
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
            # Record collection membership & Shopify product ID even for cross-collection duplicates.
            if key and handle and product_handles_out is not None:
                product_handles_out.setdefault(key, set()).add(handle)
            if key and prod.get("id") is not None and product_ids_out is not None:
                product_ids_out.setdefault(key, str(prod["id"]))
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


def fetch_all_collections(session: requests.Session) -> list[dict]:
    """Fetch MK Shopify collections list once for both promo-ID mapping and discovery."""
    collections: list[dict] = []
    for page in range(1, 6):
        data = _get_json(session, f"{BASE_URL}/collections.json", params={"limit": PAGE_LIMIT, "page": page})
        cols = (data or {}).get("collections") or []
        if not cols:
            break
        collections.extend(c for c in cols if isinstance(c, dict))
        if len(cols) < PAGE_LIMIT:
            break
        time.sleep(REQUEST_INTERVAL)
    return collections


def discover_promo_collections(
    session: requests.Session,
    active_targets: list[ScrapeTarget],
    exclusion_filter: UrlExclusionFilter | None = None,
    all_collections: list[dict] | None = None,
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

    cols = all_collections if all_collections is not None else fetch_all_collections(session)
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
    """Run the full MK scrape via Shopify JSON endpoints plus homepage extra-discount parsing."""
    ex_filter = UrlExclusionFilter(excluded_urls)
    target_list = [t for t in targets if not ex_filter.matches(t.url)]
    skipped_count = len(targets) - len(target_list)
    if skipped_count:
        logger.info("已依排除清單略過 %d 個 MK 監控網址。", skipped_count)

    scraped_at = now_taipei_str()
    result = ScrapeRunResult()
    product_handles: dict[str, set[str]] = {}
    product_ids: dict[str, str] = {}

    with requests.Session() as session:
        session.headers.update(HEADERS)
        result.products, result.empty_targets, result.incomplete_targets = scrape_targets(
            session,
            target_list,
            scraped_at,
            ex_filter,
            product_handles_out=product_handles,
            product_ids_out=product_ids,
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

        # Fetch /collections.json once for both promo collection-ID matching and new-promo discovery.
        all_collections: list[dict] = []
        try:
            all_collections = fetch_all_collections(session)
        except Exception as exc:
            logger.warning("取得 MK 分類清單失敗: %s", exc)

        # Fetch MK homepage HTML once to extract active extra-discount campaigns & announcement bar.
        if result.products:
            time.sleep(REQUEST_INTERVAL)
            try:
                home_html = _get_text(session, f"{BASE_URL}/")
                if home_html:
                    campaigns = parse_mk_ruffruff_campaigns(home_html)
                    announcement_bar = parse_mk_announcement_bar(home_html)
                    result.promo_announcements = apply_mk_promos(
                        result.products,
                        campaigns,
                        announcement_bar,
                        all_collections,
                        product_handles,
                        product_ids,
                    )
                    result.promo_fetch_ok = True
                    tagged_count = sum(1 for p in result.products if p.promo_note)
                    logger.info(
                        "已解析 MK 額外活動：%d 則公告、標記 %d 件商品。",
                        len(result.promo_announcements),
                        tagged_count,
                    )
                else:
                    logger.warning("讀取 MK 首頁活動 HTML 失敗，保留既有活動公告與商品折扣標籤。")
                    result.promo_fetch_ok = False
                    result.promo_announcements = None
            except Exception as exc:
                logger.warning("解析 MK 首頁活動失敗: %s", exc)
                result.promo_fetch_ok = False
                result.promo_announcements = None

        if discover_promos:
            try:
                result.discovered_promos = discover_promo_collections(
                    session, target_list, ex_filter, all_collections=all_collections
                )
            except Exception as exc:
                logger.warning("探索 MK 分類失敗: %s", exc)
    return result
