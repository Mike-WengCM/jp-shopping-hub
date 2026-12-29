"""Coach Outlet JP scraper using Playwright (API-first with DOM fallback)."""

import html
import json
import random
import re
import time
import xml.etree.ElementTree as ET
from urllib.parse import parse_qs, quote, urljoin, urlparse

from playwright.sync_api import (
    Error as PlaywrightError,
    Page,
    TimeoutError as PlaywrightTimeoutError,
    sync_playwright,
)

from config import DISCOVERED_URLS_FILES, HEADLESS, TARGETS, ScrapeTarget, WatchItem
from models import Product, ScrapeRunResult
from utils import (
    UrlExclusionFilter,
    canonical_url,
    estimate_discounted_price,
    extract_discount_pct_and_qty,
    format_jpy,
    get_logger,
    is_extra_discount_text,
    is_operational_notice,
    is_promo_candidate,
    load_discovered_urls,
    normalize_fullwidth_text,
    normalize_url,
    now_taipei_str,
    parse_price_int,
    save_discovered_urls,
    strip_html_text,
)

logger = get_logger("scraper")

try:
    from playwright_stealth import Stealth

    def apply_stealth(page: Page) -> None:
        Stealth().apply_stealth_sync(page)

    HAS_STEALTH = True
except ImportError:
    try:
        from playwright_stealth import stealth_sync

        def apply_stealth(page: Page) -> None:
            stealth_sync(page)

        HAS_STEALTH = True
    except ImportError:
        HAS_STEALTH = False


STEALTH_INIT_SCRIPT = """
Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
Object.defineProperty(navigator, 'languages', { get: () => ['ja-JP', 'ja', 'en-US', 'en'] });
Object.defineProperty(navigator, 'plugins', { get: () => [1, 2, 3, 4, 5] });
window.chrome = window.chrome || { runtime: {} };
"""

COACH_SELECTORS: dict[str, str] = {
    "card": "div.product-tile",
    "title": '.product-name a p[data-qa="cm_pdt_link_pt_title"]',
    "link": ".product-name a",
    "sale_price": ".price-wrapper .salePriceWrapper span.salesPrice",
    "original_price": '.price-wrapper .comparablePrice [data-qa="txt_comparable_value_price"]',
}


def human_delay(min_sec: float = 0.8, max_sec: float = 1.6) -> None:
    """Sleep for a randomized duration to mimic human browsing."""
    time.sleep(random.uniform(min_sec, max_sec))


def _wait_page_stable(page: Page, load_timeout: int = 10000, idle_timeout: int = 2500) -> None:
    """Wait for initial load and any immediate client-side redirects to settle."""
    try:
        page.wait_for_load_state("load", timeout=load_timeout)
    except Exception:
        pass
    if idle_timeout > 0:
        try:
            page.wait_for_load_state("networkidle", timeout=idle_timeout)
        except Exception:
            pass


def handle_region_popup(page: Page) -> None:
    """Dismiss region-redirect modal or cookie banner if it appears."""
    popup_selectors = [
        '[role="dialog"] button:has-text("日本")',
        '[role="dialog"] button:has-text("Stay")',
        '[role="dialog"] button:has-text("Continue")',
        '[role="dialog"] button[aria-label*="Close" i]',
        '[role="dialog"] button[aria-label*="閉じる"]',
        '[aria-modal="true"] button[aria-label*="Close" i]',
        '[aria-modal="true"] button.close',
        ".bfx-cc-close",
        "#onetrust-accept-btn-handler",
    ]
    human_delay(0.6, 1.0)
    for selector in popup_selectors:
        try:
            locator = page.locator(selector).first
            if locator.count() > 0 and locator.is_visible(timeout=150):
                logger.info("  偵測到彈窗，點擊關閉: %s", selector)
                locator.click()
                human_delay(0.3, 0.6)
        except Exception:
            continue


def _click_load_more_if_present(page: Page, card_selector: str, prev_count: int) -> bool:
    """Click 'Show More' button on Coach PLP if visible and enabled; wait for new cards."""
    load_more_selectors = [
        'button:has([data-qa="show_moreOnplp"])',
        '[data-qa="show_moreOnplp"]',
        'button:has-text("もっと見せる")',
    ]
    for selector in load_more_selectors:
        try:
            btn = page.locator(selector).first
            if btn.count() > 0 and btn.is_visible(timeout=150) and btn.is_enabled(timeout=150):
                btn.scroll_into_view_if_needed()
                human_delay(0.3, 0.5)
                btn.click()
                logger.info("  點擊「もっと見せる」載入更多商品...")
                try:
                    page.wait_for_function(
                        "([sel, n]) => document.querySelectorAll(sel).length > n",
                        arg=[card_selector, prev_count],
                        timeout=6000,
                    )
                except PlaywrightTimeoutError:
                    pass
                human_delay(0.5, 0.9)
                return True
        except Exception:
            continue
    return False


def scroll_to_load_all_products(page: Page, card_selector: str, max_scrolls: int = 45) -> None:
    """Scroll down incrementally and click 'Show More' until reaching bottom with no new cards."""
    previous_count = 0
    stagnant_rounds = 0

    for scroll_idx in range(1, max_scrolls + 1):
        current_count = page.locator(card_selector).count()
        logger.debug("  第 %d 次捲動檢查，目前已載入: %d 件", scroll_idx, current_count)

        if current_count > previous_count:
            stagnant_rounds = 0
            previous_count = current_count
        else:
            stagnant_rounds += 1
            at_bottom = bool(
                page.evaluate(
                    "() => (window.innerHeight + window.scrollY) >= (document.body.scrollHeight - 100)"
                )
            )
            if (at_bottom and stagnant_rounds >= 2) or stagnant_rounds >= 6:
                break

        if _click_load_more_if_present(page, card_selector, current_count):
            after_count = page.locator(card_selector).count()
            if after_count > previous_count:
                stagnant_rounds = 0
                previous_count = after_count
            continue

        page.evaluate(
            "() => window.scrollBy({ top: Math.floor(window.innerHeight * 0.9), behavior: 'smooth' })"
        )
        human_delay(0.7, 1.2)


def _find_next_page_url(page: Page, base_url: str) -> str:
    """Return absolute URL of the next page if pagination exists, else empty string."""
    next_selectors = [
        'a.pagination__nav-item[rel="next"]',
        'a[rel="next"]',
    ]
    for selector in next_selectors:
        try:
            loc = page.locator(selector).first
            if loc.count() > 0:
                href = (loc.get_attribute("href") or "").strip()
                if href:
                    return urljoin(base_url, href)
        except Exception:
            continue
    return ""


def _extract_image_src(candidate: object, base_url: str) -> str:
    """Resolve an image string or object ({src, url, full, thumb}) to an absolute HTTP(S) URL."""
    if isinstance(candidate, str):
        raw = candidate.strip()
        if not raw or raw.startswith("data:"):
            return ""
        if raw.startswith("//"):
            return f"https:{raw}"
        return urljoin(base_url, raw)
    if isinstance(candidate, list):
        for entry in candidate:
            found = _extract_image_src(entry, base_url)
            if found:
                return found
    elif isinstance(candidate, dict):
        for key in ("src", "url", "full", "desktop", "mobile", "thumb", "highRes", "default"):
            if key in candidate:
                found = _extract_image_src(candidate[key], base_url)
                if found:
                    return found
    return ""


def _extract_coach_image_url(prod: dict, base_url: str) -> str:
    """Extract the primary product image URL from Coach /api/get-shop JSON."""
    for container in (prod, prod.get("defaultColor") or {}, prod.get("defaultVariant") or {}):
        if not isinstance(container, dict):
            continue
        for key in ("media", "images", "image", "primaryImage"):
            if key in container:
                found = _extract_image_src(container[key], base_url)
                if found:
                    return found
    return ""


COACH_API_PAGE_SIZE = 200
BLOCKED_RESOURCE_TYPES = frozenset({"image", "font", "media"})
PROMO_CALLOUT_KEYWORDS = (
    "%",
    "％",
    "off",
    "割引",
    "クーポン",
    "セール",
    "限定",
    "点以上",
    "まとめ買い",
    "円引",
    "カート",
    "さらに",
    "対象商品",
)
IGNORED_CALLOUT_LABELS = frozenset({"outlet price", "outlet price badge"})


def _abort_heavy_resources(route) -> None:
    """Block heavy non-essential media/font/image requests while keeping JS/CSS intact for Akamai."""
    if route.request.resource_type in BLOCKED_RESOURCE_TYPES:
        route.abort()
    else:
        route.continue_()


def _to_price_int(value: object) -> int | None:
    """Convert numeric or dict ({value: ...}) price values to int."""
    if isinstance(value, dict):
        value = value.get("value")
    if value is None or isinstance(value, bool):
        return None
    try:
        num = int(float(str(value).replace(",", "").strip()))
        return num if num >= 0 else None
    except (TypeError, ValueError):
        return None


def _norm_variant_id(raw: object) -> str:
    return re.sub(r"[\s\-]+", "", str(raw or "")).upper()


def _strip_html(raw: str) -> str:
    return strip_html_text(raw)


def _extract_callout_raw_text(entry: object) -> str:
    if isinstance(entry, str):
        return entry
    if isinstance(entry, dict):
        msg = entry.get("call-out-message")
        if isinstance(msg, dict):
            content = msg.get("content")
            if isinstance(content, dict):
                found = str(content.get("text") or content.get("spanText") or "")
                if found:
                    return found
        for key in ("promoCallOut", "calloutMsg", "message", "text", "content", "label", "name"):
            val = entry.get(key)
            if isinstance(val, str) and val.strip():
                return val
            if isinstance(val, dict):
                nested = str(val.get("text") or val.get("spanText") or "")
                if nested.strip():
                    return nested
    return ""


def _is_meaningful_promo_callout(clean: str) -> bool:
    if not clean or is_operational_notice(clean):
        return False
    lower = normalize_fullwidth_text(clean).lower()
    if lower in IGNORED_CALLOUT_LABELS:
        return False
    return any(kw in lower for kw in PROMO_CALLOUT_KEYWORDS)


def _extract_promo_callout_text(prod: dict, include_order_level: bool = True) -> str:
    """Extract meaningful extra-discount callout text from Coach promo fields, ignoring generic labels."""
    sources: list[object] = []
    promo_pdp = prod.get("promoPDP")
    if isinstance(promo_pdp, dict):
        sources.extend(promo_pdp.get("promoCallOut") or [])
    picked = prod.get("pickedProps")
    if isinstance(picked, dict):
        pdata = picked.get("promotionData")
        if isinstance(pdata, dict):
            sources.extend(pdata.get("promoCallOutPLP") or [])
            sources.extend(pdata.get("promoCallOut") or [])
            if include_order_level:
                sources.extend(pdata.get("orderLevelPromoCallout") or [])
                for pc in pdata.get("promotionalCallouts") or []:
                    if isinstance(pc, dict):
                        txt = _extract_callout_raw_text(pc)
                        if txt:
                            sources.append(txt)
    promo_plp = prod.get("promoPLP")
    if isinstance(promo_plp, list):
        sources.extend(promo_plp)

    for entry in sources:
        raw_text = _extract_callout_raw_text(entry)
        clean = _strip_html(raw_text)
        if _is_meaningful_promo_callout(clean):
            return clean[:60]
    return ""


def _format_coach_callout_note(callout_text: str, sale_int: int | None) -> str:
    """Append estimated discounted price to a percentage callout without mutating sale_price."""
    clean = normalize_fullwidth_text(callout_text)
    if not clean:
        return ""
    pct, min_qty = extract_discount_pct_and_qty(clean)
    est = estimate_discounted_price(sale_int, discount_pct=pct)
    if pct is not None and est is not None:
        if min_qty >= 2:
            prefix = f"滿{min_qty}件再{pct}%OFF"
        else:
            prefix = f"額外{pct}%OFF"
        return f"{prefix} 約{format_jpy(est)}"
    return clean[:60]


def _extract_coach_order_level_promos_from_api(
    page_data_root: dict,
    base_url: str,
) -> list[dict]:
    """Collect sitewide/order-level extra-discount announcements from Coach /api/get-shop JSON."""
    results: list[dict] = []
    seen: set[str] = set()

    def _add(raw_text: object, url: str = "") -> None:
        clean = normalize_fullwidth_text(_strip_html(str(raw_text or "")))
        if not clean or clean in seen:
            return
        if not is_extra_discount_text(clean):
            return
        seen.add(clean)
        pct, min_qty = extract_discount_pct_and_qty(clean)
        results.append(
            {
                "title": clean[:90],
                "raw_text": clean[:120],
                "scope": "sitewide",
                "discount_pct": pct,
                "min_qty": min_qty,
                "app_only": "アプリ" in clean or "app" in clean.lower(),
                "code": "",
                "ends_at": "",
                "url": url or f"{base_url}/shop/mens/handbags",
            }
        )

    for slot in page_data_root.get("badgingContentSlots") or []:
        _add(_extract_callout_raw_text(slot))

    page_data = page_data_root.get("pageData")
    if isinstance(page_data, dict):
        for prod in page_data.get("products") or []:
            if not isinstance(prod, dict):
                continue
            picked = prod.get("pickedProps")
            pdata = picked.get("promotionData") if isinstance(picked, dict) else None
            if not isinstance(pdata, dict):
                continue
            for entry in pdata.get("orderLevelPromoCallout") or []:
                _add(_extract_callout_raw_text(entry))
    return results


def _extract_coach_banner_announcements(page: Page, base_url: str) -> list[dict]:
    """Inspect visible header/promo banners on the already-open Coach page for extra discounts."""
    try:
        candidates = page.evaluate(
            """() => {
                const selectors = [
                    '[class*="promo" i]',
                    '[class*="announcement" i]',
                    '[class*="ticker" i]',
                    '[class*="sitewide" i]',
                    '[data-qa*="promo" i]',
                    '[data-qa*="banner" i]',
                    'header [role="banner"] a',
                ];
                const out = [];
                const seen = new Set();
                for (const sel of selectors) {
                    for (const el of document.querySelectorAll(sel)) {
                        const raw = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
                        if (!raw || raw.length > 140 || seen.has(raw)) continue;
                        seen.add(raw);
                        const a = el.matches('a[href]') ? el : el.querySelector('a[href]');
                        out.push({ text: raw, href: a ? (a.getAttribute('href') || '') : '' });
                    }
                }
                return out.slice(0, 40);
            }"""
        )
    except Exception:
        return []

    results: list[dict] = []
    seen_texts: set[str] = set()
    for row in candidates or []:
        if not isinstance(row, dict):
            continue
        clean = normalize_fullwidth_text(str(row.get("text") or ""))
        if not clean or clean in seen_texts or not is_extra_discount_text(clean):
            continue
        seen_texts.add(clean)
        href = str(row.get("href") or "").strip()
        full_url = urljoin(base_url, href) if href else f"{base_url}/shop/mens/handbags"
        pct, min_qty = extract_discount_pct_and_qty(clean)
        results.append(
            {
                "title": clean[:90],
                "raw_text": clean[:120],
                "scope": "sitewide",
                "discount_pct": pct,
                "min_qty": min_qty,
                "app_only": "アプリ" in clean or "app" in clean.lower(),
                "code": "",
                "ends_at": "",
                "url": full_url,
            }
        )
    return results


def _pick_coach_promo_pricing(prod: dict, selected_color: object) -> dict | None:
    """Select the most specific Coach promoPricing entry for the chosen color."""
    target_keys: set[str] = set()
    if isinstance(selected_color, dict):
        for k in ("vgId", "id"):
            norm = _norm_variant_id(selected_color.get(k))
            if norm:
                target_keys.add(norm)
        master_id = _norm_variant_id(selected_color.get("masterId"))
        color_id = _norm_variant_id(selected_color.get("id"))
        if master_id and color_id:
            target_keys.add(f"{master_id}{color_id}")

    variants_on_sale = prod.get("variantsOnSale")
    if isinstance(variants_on_sale, list) and target_keys:
        for entry in variants_on_sale:
            if not isinstance(entry, dict):
                continue
            eid = _norm_variant_id(entry.get("id"))
            if eid and eid in target_keys and isinstance(entry.get("price"), dict):
                return entry["price"]

    for candidate in (
        prod.get("promotionPrice"),
        (prod.get("promoPDP") or {}).get("promoPricing") if isinstance(prod.get("promoPDP"), dict) else None,
        (prod.get("masterPromotionPrice") or {}).get("price")
        if isinstance(prod.get("masterPromotionPrice"), dict)
        else None,
    ):
        if isinstance(candidate, list) and candidate and isinstance(candidate[0], dict):
            return candidate[0]
        if isinstance(candidate, dict):
            return candidate
    return None


def _extract_coach_pricing(
    prod: dict,
    selected_color: object,
) -> tuple[int | None, int | None, str]:
    """Extract (effective_sale_int, regular_int, promo_note) from Coach /api/get-shop product JSON."""
    prices = prod.get("prices") or (prod.get("defaultVariant") or {}).get("prices") or {}
    sale_int = _to_price_int(prices.get("currentPrice"))
    reg_int = _to_price_int(prices.get("regularPrice"))
    promo_note = ""

    promo_obj = _pick_coach_promo_pricing(prod, selected_color)
    if isinstance(promo_obj, dict):
        list_val = _to_price_int(promo_obj.get("list"))
        sales_val = _to_price_int(promo_obj.get("sales"))
        promo_val = _to_price_int(promo_obj.get("promotionalPrice"))
        promo_pct = _to_price_int(promo_obj.get("promotionDiscPercent"))

        if list_val and (reg_int is None or list_val > reg_int):
            reg_int = list_val
        if sales_val is not None and sale_int is None:
            sale_int = sales_val

        base_sale = sales_val if sales_val is not None else sale_int
        if promo_val and promo_val > 0 and (base_sale is None or promo_val < base_sale):
            sale_int = promo_val
            if reg_int is None or reg_int <= sale_int:
                reg_int = base_sale if (base_sale and base_sale > sale_int) else reg_int
            pct_label = f"額外 {promo_pct}% OFF" if promo_pct and promo_pct > 0 else "額外折扣"
            if base_sale and reg_int and reg_int > base_sale:
                promo_note = f"{pct_label}（原特價 {format_jpy(base_sale)}）"
            else:
                promo_note = pct_label
        elif promo_pct and promo_pct > 0:
            promo_note = f"額外 {promo_pct}% OFF"

    callout_text = _extract_promo_callout_text(prod, include_order_level=True)
    if callout_text:
        formatted_callout = _format_coach_callout_note(callout_text, sale_int)
        if not promo_note:
            promo_note = formatted_callout
        elif is_extra_discount_text(callout_text) and formatted_callout not in promo_note:
            # Also attach conditional multi-buy callouts alongside any unconditional promo price.
            callout_pct, callout_qty = extract_discount_pct_and_qty(callout_text)
            if callout_qty >= 2 or (callout_pct is not None and f"{callout_pct}% OFF" not in promo_note):
                promo_note = f"{promo_note} ｜ {formatted_callout}"

    return sale_int, reg_int, promo_note


def _coach_product_to_item(
    prod: dict,
    target: ScrapeTarget,
    base_url: str,
    scraped_at: str,
) -> Product:
    """Convert one item from Coach /api/get-shop JSON into a Product instance."""
    default_color = prod.get("defaultColor") or {}
    color_dicts = [c for c in (prod.get("colors") or []) if isinstance(c, dict)]
    selected_color = default_color
    switched_color = False
    available_colors: int | None = None
    total_colors: int | None = None

    if color_dicts:
        in_stock_colors = [c for c in color_dicts if bool(c.get("orderable"))]
        available_colors = len(in_stock_colors)
        total_colors = len(color_dicts)
        in_stock = bool(in_stock_colors)
        if in_stock and not (isinstance(default_color, dict) and bool(default_color.get("orderable"))):
            selected_color = in_stock_colors[0]
            switched_color = True
    else:
        in_stock = bool((prod.get("inventory") or {}).get("orderable", True))

    if switched_color and isinstance(selected_color, dict) and selected_color.get("url"):
        href = selected_color.get("url")
    else:
        href = prod.get("url") or (default_color.get("url") if isinstance(default_color, dict) else "") or ""
    product_url = urljoin(base_url, href) if href else ""

    sale_int, reg_int, promo_note = _extract_coach_pricing(prod, selected_color)
    orig_str = format_jpy(reg_int) if reg_int and sale_int is not None and reg_int > sale_int else ""

    image_url = ""
    if switched_color and isinstance(selected_color, dict):
        for key in ("media", "images", "image", "primaryImage"):
            if key in selected_color:
                image_url = _extract_image_src(selected_color[key], base_url)
                if image_url:
                    break
    if not image_url:
        image_url = _extract_coach_image_url(prod, base_url)

    return Product(
        brand=target.brand,
        category=target.category,
        name=(prod.get("name") or "").strip(),
        stock_status="有庫存" if in_stock else "缺貨",
        sale_price_str=format_jpy(sale_int),
        sale_price=sale_int,
        original_price_str=orig_str,
        url=product_url,
        updated_at=scraped_at,
        image_url=image_url,
        available_colors=available_colors,
        total_colors=total_colors,
        promo_note=promo_note,
    )


def scrape_coach_api(
    page: Page,
    target: ScrapeTarget,
    scraped_at: str,
    max_pages: int = 20,
    exclusion_filter: UrlExclusionFilter | None = None,
    seen_urls: set[str] | None = None,
    page_size: int = COACH_API_PAGE_SIZE,
    promo_announcements_out: list[dict] | None = None,
) -> tuple[list[Product] | None, int, bool]:
    """Fetch Coach PLP products via /api/get-shop/<path> inside the Playwright session.

    Returns (products_or_none, raw_fetched_count, is_complete). Returns (None, 0, False) if this
    URL is unsupported or page 1 API fails so the caller can fall back to DOM scraping.
    """
    parsed = urlparse(target.url)
    if not parsed.path.startswith("/shop/"):
        return None, 0, False

    base_url = f"{parsed.scheme}://{parsed.netloc}"
    shop_subpath = parsed.path[len("/shop/"):].strip("/")
    if not shop_subpath:
        return None, 0, False

    if urlparse(page.url).netloc != parsed.netloc:
        logger.info("正在開啟 Coach 頁面建立連線: %s", target.url)
        page.goto(target.url, wait_until="domcontentloaded", timeout=60000)
        _wait_page_stable(page)
        handle_region_popup(page)

    logger.info("正在透過 JSON API 取得 [%s - %s]: /api/get-shop/%s", target.brand, target.category, shop_subpath)
    items: list[Product] = []
    seen = seen_urls if seen_urls is not None else set()
    ex_filter = exclusion_filter or UrlExclusionFilter()
    extra_query = f"{parsed.query}&" if parsed.query else ""
    total_fetched = 0
    is_complete = True

    for page_num in range(1, max_pages + 1):
        api_url = f"/api/get-shop/{shop_subpath}?{extra_query}page={page_num}&sz={page_size}"
        resp = None
        for attempt in range(1, 4):
            try:
                resp = page.evaluate(
                    """async (url) => {
                        try {
                            const r = await fetch(url, { credentials: 'same-origin' });
                            const data = r.ok ? await r.json() : null;
                            return { ok: r.ok, status: r.status, data };
                        } catch (e) {
                            return { ok: false, status: 0, error: String(e) };
                        }
                    }""",
                    api_url,
                )
                break
            except PlaywrightError as exc:
                logger.warning("  Coach API 執行環境重整 (第 %d/3 次): %s", attempt, exc)
                _wait_page_stable(page)
                human_delay(0.8, 1.4)

        if not resp or not resp.get("ok") or not isinstance(resp.get("data"), dict):
            status = resp.get("status") if isinstance(resp, dict) else "context_error"
            if page_num == 1:
                logger.warning("  Coach API 回應異常 (status=%s)，改用 DOM 模式爬取。", status)
                return None, 0, False
            logger.warning("  Coach API 第 %d 頁回應異常 (status=%s)，標記為抓取不完整（保護下架狀態）。", page_num, status)
            return items, total_fetched, False

        page_data = resp["data"].get("pageData")
        if not isinstance(page_data, dict):
            if page_num == 1:
                return None, 0, False
            logger.warning("  Coach API 第 %d 頁缺少 pageData，標記為抓取不完整。", page_num)
            return items, total_fetched, False

        if promo_announcements_out is not None and page_num == 1:
            promo_announcements_out.extend(
                _extract_coach_order_level_promos_from_api(resp["data"], base_url)
            )

        raw_products = page_data.get("products") or []
        total_pages = int(page_data.get("totalPages") or 1)
        total_expected = _to_price_int(page_data.get("total"))
        total_fetched += len(raw_products)
        logger.info("  第 %d/%d 頁取得 %d 筆商品", page_num, total_pages, len(raw_products))

        for prod in raw_products:
            item = _coach_product_to_item(prod, target, base_url, scraped_at)
            key = canonical_url(item.url)
            if key and key in seen:
                continue
            if ex_filter.matches(item.url):
                continue
            if key:
                seen.add(key)
            items.append(item)

        if page_num >= total_pages or not raw_products:
            if total_expected is not None and total_fetched < total_expected:
                logger.warning(
                    "  Coach API 回傳總數不符（實得 %d / 預期 %d），標記為抓取不完整。",
                    total_fetched,
                    total_expected,
                )
                is_complete = False
            break
        if page_num == max_pages:
            logger.warning("  Coach API 已達頁數上限 %d/%d，標記為抓取不完整。", page_num, total_pages)
            is_complete = False
            break
        human_delay(0.2, 0.4)

    logger.info("  完成解析 %d 筆不重複商品（分類共 %d 筆，完整=%s）。", len(items), total_fetched, is_complete)
    return items, total_fetched, is_complete


def scrape_target(
    page: Page,
    target: ScrapeTarget,
    scraped_at: str,
    max_pages: int = 20,
    exclusion_filter: UrlExclusionFilter | None = None,
    seen_urls: set[str] | None = None,
    promo_announcements_out: list[dict] | None = None,
) -> tuple[list[Product], int, bool]:
    """Scrape a Coach target URL (API first, DOM fallback). Returns (products, raw_fetched_count, is_complete)."""
    ex_filter = exclusion_filter or UrlExclusionFilter()
    seen = seen_urls if seen_urls is not None else set()

    api_items, api_fetched, api_complete = scrape_coach_api(
        page,
        target,
        scraped_at,
        max_pages=max_pages,
        exclusion_filter=ex_filter,
        seen_urls=seen,
        promo_announcements_out=promo_announcements_out,
    )
    if api_items is not None:
        return api_items, api_fetched, api_complete

    parsed = urlparse(target.url)
    base_url = f"{parsed.scheme}://{parsed.netloc}"

    items: list[Product] = []
    visited_pages: set[str] = set()
    current_url = target.url
    total_fetched = 0
    is_complete = True

    for page_num in range(1, max_pages + 1):
        if current_url in visited_pages:
            break
        visited_pages.add(current_url)

        page_label = f" (第 {page_num} 頁)" if page_num > 1 else ""
        logger.info("正在爬取 [%s - %s]%s: %s", target.brand, target.category, page_label, current_url)
        page.goto(current_url, wait_until="domcontentloaded", timeout=60000)
        if page_num == 1:
            handle_region_popup(page)

        try:
            page.wait_for_selector(COACH_SELECTORS["card"], timeout=25000)
        except PlaywrightTimeoutError:
            logger.warning("  警告: 等待商品卡片超時 (%s)，可能無商品或被阻擋。", current_url)
            is_complete = False
            break

        human_delay(0.5, 1.0)
        scroll_to_load_all_products(page, COACH_SELECTORS["card"])

        raw_cards = page.eval_on_selector_all(
            COACH_SELECTORS["card"],
            """(cards, cfg) => {
                const txt = (el, sel) => {
                    const node = el.querySelector(sel);
                    return node ? (node.innerText || node.textContent || '').trim() : '';
                };
                return cards.map(card => {
                    const linkNode = card.querySelector(cfg.link);
                    const href = linkNode ? (linkNode.getAttribute('href') || '') : '';
                    const name = txt(card, cfg.title) || (linkNode ? (linkNode.innerText || '').trim() : '');
                    const salePrice = txt(card, cfg.sale_price);
                    const originalPrice = txt(card, cfg.original_price);
                    const cls = (card.getAttribute('class') || '').toLowerCase();
                    const fullText = ((card.innerText || '') + ' ' + (card.textContent || '')).trim();
                    const soldOut = cls.includes('sold-out') || cls.includes('out-of-stock')
                        || fullText.includes('在庫なし')
                        || !!card.querySelector('[alt*="在庫なし"], [aria-label*="在庫なし"]');
                    const imgNode = card.querySelector('img');
                    const imageSrc = imgNode ? (imgNode.getAttribute('src') || imgNode.getAttribute('data-src') || '') : '';
                    return { href, name, salePrice, originalPrice, soldOut, imageSrc };
                });
            }""",
            COACH_SELECTORS,
        )
        total_fetched += len(raw_cards)
        logger.info("  本頁共載入 %d 筆商品，開始解析...", len(raw_cards))

        for row in raw_cards:
            href = row.get("href") or ""
            product_url = urljoin(base_url, href) if href else ""
            key = canonical_url(product_url)

            if key and key in seen:
                continue
            if ex_filter.matches(product_url):
                continue
            if key:
                seen.add(key)

            sale_price_str = row.get("salePrice") or ""
            sale_int = parse_price_int(sale_price_str)
            orig_str = row.get("originalPrice") or ""
            orig_int = parse_price_int(orig_str)
            clean_orig = orig_str if (orig_int and sale_int is not None and orig_int > sale_int) else ""

            items.append(
                Product(
                    brand=target.brand,
                    category=target.category,
                    name=row.get("name") or "",
                    stock_status="缺貨" if row.get("soldOut") else "有庫存",
                    sale_price_str=sale_price_str,
                    sale_price=sale_int,
                    original_price_str=clean_orig,
                    url=product_url,
                    updated_at=scraped_at,
                    image_url=_extract_image_src(row.get("imageSrc") or "", base_url),
                )
            )

        next_url = _find_next_page_url(page, base_url)
        if not next_url or next_url in visited_pages:
            break
        if page_num == max_pages:
            logger.warning("  DOM 模式已達頁數上限 %d，仍有下一頁，標記為抓取不完整。", max_pages)
            is_complete = False
            break
        current_url = next_url
        human_delay(0.6, 1.1)

    logger.info("  完成解析 %d 筆不重複商品（分類共 %d 筆，完整=%s）。", len(items), total_fetched, is_complete)
    return items, total_fetched, is_complete


def _is_subpath_of_monitored(candidate_key: str, monitored_keys: set[str]) -> bool:
    return any(candidate_key.startswith(f"{m}/") for m in monitored_keys if m)


def _parse_sitemap_locs(xml_text: str) -> list[str]:
    """Extract all <loc> URLs from a sitemap XML document (namespace-agnostic)."""
    if not xml_text or "<" not in xml_text:
        return []
    try:
        root = ET.fromstring(xml_text)
    except ET.ParseError:
        return []
    locs: list[str] = []
    for elem in root.iter():
        tag = elem.tag.split("}")[-1].lower()
        if tag == "loc" and elem.text and elem.text.strip():
            locs.append(elem.text.strip())
    return locs


def _fetch_text_in_page(page: Page, url: str) -> tuple[int, str]:
    resp = page.evaluate(
        """async (u) => {
            try {
                const r = await fetch(u, { credentials: 'same-origin' });
                const text = r.ok ? await r.text() : '';
                return { status: r.status, text };
            } catch (e) {
                return { status: 0, text: '' };
            }
        }""",
        url,
    )
    if not isinstance(resp, dict):
        return 0, ""
    return int(resp.get("status") or 0), str(resp.get("text") or "")


def _discover_coach_urls_from_sitemap(page: Page, home_url: str) -> list[tuple[str, str]]:
    """Fetch Coach /sitemap_index.xml -> category sitemap and return [(path, url), ...]."""
    home_netloc = urlparse(home_url).netloc.lower()
    if urlparse(page.url).netloc.lower() != home_netloc:
        page.goto(home_url, wait_until="domcontentloaded", timeout=45000)
        _wait_page_stable(page)
        handle_region_popup(page)

    status, index_xml = _fetch_text_in_page(page, "/sitemap_index.xml")
    cat_sitemap_urls: list[str] = []
    if status == 200 and index_xml:
        for loc in _parse_sitemap_locs(index_xml):
            if "category" in loc.lower():
                parsed_loc = urlparse(loc)
                if parsed_loc.netloc.lower() == home_netloc:
                    cat_sitemap_urls.append(parsed_loc.path)
    if not cat_sitemap_urls:
        cat_sitemap_urls = ["/sitemap_2-category.xml"]

    results: list[tuple[str, str]] = []
    for sm_path in cat_sitemap_urls:
        sm_status, sm_xml = _fetch_text_in_page(page, sm_path)
        if sm_status != 200 or not sm_xml:
            continue
        for loc in _parse_sitemap_locs(sm_xml):
            parsed_loc = urlparse(loc)
            if parsed_loc.netloc.lower() != home_netloc:
                continue
            results.append((parsed_loc.path, loc))
    return results


def discover_promo_urls(
    page: Page,
    active_targets: list[ScrapeTarget],
    exclusion_filter: UrlExclusionFilter | None = None,
    brand_key: str = "coach",
) -> list[dict[str, str]]:
    """Discover new Coach men's bag/wallet category URLs via sitemap_index.xml with homepage fallback."""
    home_url = "https://japan.coachoutlet.com/"
    brand = "Coach"
    discovered_file = DISCOVERED_URLS_FILES[brand_key]
    monitored = {canonical_url(t.url) for t in active_targets}
    saved_urls = load_discovered_urls(discovered_file)
    seen_before = {canonical_url(u) for u in saved_urls}
    ex_filter = exclusion_filter or UrlExclusionFilter()

    newly_discovered: list[dict[str, str]] = []
    session_keys: set[str] = set()
    session_urls: set[str] = set()
    home_netloc = urlparse(home_url).netloc.lower()
    home_key = canonical_url(home_url)

    def _consider_candidate(full_url: str, label: str) -> None:
        parsed = urlparse(full_url)
        if parsed.netloc.lower() != home_netloc:
            return
        norm = normalize_url(full_url)
        key = canonical_url(norm)
        if key == home_key or ex_filter.matches(norm):
            return
        if _is_subpath_of_monitored(key, monitored):
            return
        if not is_promo_candidate(parsed.path, label):
            return
        if key in monitored or key in seen_before or key in session_keys:
            return
        session_keys.add(key)
        session_urls.add(norm)
        newly_discovered.append(
            {
                "brand": brand,
                "title": label[:60] if label else parsed.path.strip("/"),
                "url": norm,
            }
        )

    sitemap_used = False
    try:
        logger.info("正在透過 [%s] sitemap_index.xml 探索新男性包款／皮夾分類...", brand)
        sitemap_entries = _discover_coach_urls_from_sitemap(page, home_url)
        if sitemap_entries:
            sitemap_used = True
            # Prefer shallower category paths so top-level promo collections surface before sub-facets.
            sitemap_entries.sort(key=lambda pair: (pair[0].count("/"), pair[0]))
            for path, loc in sitemap_entries:
                _consider_candidate(loc, path.strip("/"))
    except Exception as exc:
        logger.warning("  讀取 Coach sitemap 失敗，改用首頁連結探索: %s", exc)

    if not sitemap_used:
        try:
            logger.info("正在探索 [%s] 首頁男性包款／皮夾分類連結: %s", brand, home_url)
            page.goto(home_url, wait_until="domcontentloaded", timeout=45000)
            handle_region_popup(page)
            human_delay(0.8, 1.4)

            raw_links = page.eval_on_selector_all(
                "a[href]",
                "els => els.map(e => ({href: e.getAttribute('href') || '', text: (e.innerText || '').trim()}))",
            )
            for entry in raw_links:
                href = (entry.get("href") or "").strip()
                text = " ".join((entry.get("text") or "").split())
                if not href or href.startswith(("#", "javascript:", "mailto:", "tel:")):
                    continue
                _consider_candidate(urljoin(home_url, href), text)
        except Exception as exc:
            logger.warning("  探索首頁失敗 (%s): %s", home_url, exc)

    if newly_discovered:
        save_discovered_urls(saved_urls | session_urls, discovered_file)
        logger.info("共發現 %d 個新的疑似活動/分類連結（來源=%s）。", len(newly_discovered), "sitemap" if sitemap_used else "homepage")
    else:
        logger.info("本次未發現新的未監控活動連結（來源=%s）。", "sitemap" if sitemap_used else "homepage")

    return newly_discovered[:15]


def _extract_product_from_json_ld(raw_scripts: list[str]) -> tuple[str, int | None, str]:
    """Extract (name, price_int, stock_status) from JSON-LD scripts on a product page."""
    name = ""
    price_num: int | None = None
    stock_status = "有庫存"

    for raw in raw_scripts:
        if not raw or not raw.strip():
            continue
        try:
            data = json.loads(raw)
        except Exception:
            continue

        candidates = data if isinstance(data, list) else [data]
        for obj in candidates:
            if not isinstance(obj, dict):
                continue
            obj_type = str(obj.get("@type", ""))
            if obj_type not in ("Product", "ProductGroup"):
                continue

            if not name and obj.get("name"):
                name = str(obj["name"]).strip()

            offer = obj.get("offers")
            if not offer and isinstance(obj.get("hasVariant"), list) and obj["hasVariant"]:
                variant = obj["hasVariant"][0]
                if isinstance(variant, dict):
                    if not name and variant.get("name"):
                        name = str(variant["name"]).strip()
                    offer = variant.get("offers")

            if isinstance(offer, list) and offer:
                offer = offer[0]
            if isinstance(offer, dict):
                if offer.get("price") is not None and price_num is None:
                    price_num = parse_price_int(str(offer["price"]))
                avail = str(offer.get("availability", "")).lower()
                if "outofstock" in avail:
                    stock_status = "缺貨"
                elif "instock" in avail:
                    stock_status = "有庫存"

            if name and price_num is not None:
                return name, price_num, stock_status

    return name, price_num, stock_status


def _extract_image_from_json_ld(raw_scripts: list[str], base_url: str) -> str:
    """Extract primary product image URL from JSON-LD scripts if present."""
    for raw in raw_scripts:
        if not raw or not raw.strip():
            continue
        try:
            data = json.loads(raw)
        except Exception:
            continue
        candidates = data if isinstance(data, list) else [data]
        for obj in candidates:
            if not isinstance(obj, dict):
                continue
            if str(obj.get("@type", "")) not in ("Product", "ProductGroup"):
                continue
            img = _extract_image_src(obj.get("image"), base_url)
            if img:
                return img
    return ""


def _extract_vg_id_from_coach_url(url: str) -> str:
    """Convert a Coach ?frp=CEF41+SV%2FBK query parameter into /api/inventory vgId ('CEF41-SV/BK')."""
    parsed = urlparse(url or "")
    qs = parse_qs(parsed.query)
    frp_values = qs.get("frp") or []
    if frp_values:
        frp = frp_values[0].strip()
        parts = frp.split(None, 1)
        if len(parts) == 2:
            return f"{parts[0]}-{parts[1]}"
        return frp.replace(" ", "-")
    return ""


def _extract_pdp_pricing_from_scripts(raw_scripts: list[str]) -> tuple[int | None, int | None, str]:
    """Extract (regular_int, promo_sale_int, promo_note) from Next.js __next_f pricingInfo scripts."""
    if not raw_scripts:
        return None, None, ""
    merged = "\n".join(s for s in raw_scripts if s)
    unescaped = merged.replace('\\"', '"')

    reg_int: int | None = None
    sale_val: int | None = None
    promo_val: int | None = None
    promo_pct: int | None = None

    block_match = re.search(
        r'"pricingInfo"\s*:\s*\[\s*(\{.*?\})\s*\]',
        unescaped,
        flags=re.DOTALL,
    )
    if block_match:
        snippet = block_match.group(1)
        list_m = re.search(r'"list"\s*:\s*\{\s*"value"\s*:\s*(\d+)', snippet)
        sales_m = re.search(r'"sales"\s*:\s*\{\s*"value"\s*:\s*(\d+)', snippet)
        promo_obj_m = re.search(r'"promotionalPrice"\s*:\s*\{\s*"value"\s*:\s*(\d+)', snippet)
        promo_num_m = re.search(r'"promotionalPrice"\s*:\s*(\d+)', snippet)
        pdisc_m = re.search(r'"promotionDiscPercent"\s*:\s*(\d+)', snippet)

        if list_m:
            reg_int = int(list_m.group(1))
        if sales_m:
            sale_val = int(sales_m.group(1))
        if promo_obj_m:
            promo_val = int(promo_obj_m.group(1))
        elif promo_num_m:
            promo_val = int(promo_num_m.group(1))
        if pdisc_m:
            promo_pct = int(pdisc_m.group(1))

    promo_note = ""
    effective_promo: int | None = None
    if promo_val and promo_val > 0 and (sale_val is None or promo_val < sale_val):
        effective_promo = promo_val
        pct_label = f"額外 {promo_pct}% OFF" if promo_pct and promo_pct > 0 else "額外折扣"
        if sale_val and reg_int and reg_int > sale_val:
            promo_note = f"{pct_label}（原特價 {format_jpy(sale_val)}）"
        else:
            promo_note = pct_label
    elif promo_pct and promo_pct > 0:
        promo_note = f"額外 {promo_pct}% OFF"

    return reg_int, effective_promo, promo_note


def _fetch_coach_variant_stock(page: Page, vg_id: str) -> str | None:
    """Query Coach /api/inventory?vgId=... inside the browser session for color-specific stock."""
    if not vg_id:
        return None
    inv_url = f"/api/inventory?vgId={quote(vg_id, safe='')}"
    try:
        resp = page.evaluate(
            """async (u) => {
                try {
                    const r = await fetch(u, { credentials: 'same-origin' });
                    if (!r.ok) return null;
                    return await r.json();
                } catch (e) {
                    return null;
                }
            }""",
            inv_url,
        )
    except Exception:
        return None

    if not isinstance(resp, dict):
        return None
    inv = resp.get("inventory")
    if not isinstance(inv, dict):
        return None

    target_norm = _norm_variant_id(vg_id)
    for list_key in ("variantInventoryData", "variationGroupInventoryData"):
        entries = inv.get(list_key)
        if isinstance(entries, list):
            for entry in entries:
                if not isinstance(entry, dict):
                    continue
                if _norm_variant_id(entry.get("id")) == target_norm and "orderable" in entry:
                    return "有庫存" if bool(entry.get("orderable")) else "缺貨"

    info = inv.get("inventoryInfo")
    if isinstance(info, dict) and "orderable" in info:
        return "有庫存" if bool(info.get("orderable")) else "缺貨"
    return None


def scrape_watched_product_urls(
    page: Page,
    watchlist: list[WatchItem] | None,
    existing_products: list[Product],
    scraped_at: str,
    failed_keys: set[str] | None = None,
) -> list[Product]:
    """Directly fetch any watched Coach product URL that was not found in category listings."""
    if not watchlist:
        return []

    existing_keys = {canonical_url(p.url) for p in existing_products if p.url}
    extra_items: list[Product] = []

    for w in watchlist:
        q = w.query.strip()
        if not q.lower().startswith(("http://", "https://")) or "coachoutlet" not in q.lower():
            continue
        key = canonical_url(q)
        if key in existing_keys:
            continue

        logger.info("正在直抓未出現在分類清單的關注商品: %s", q)
        name = ""
        price_num: int | None = None
        reg_num: int | None = None
        promo_note = ""
        stock_status = "有庫存"
        image_url = ""
        last_exc: Exception | None = None

        for attempt in range(1, 4):
            try:
                page.goto(q, wait_until="domcontentloaded", timeout=45000)
                _wait_page_stable(page)
                human_delay(0.8, 1.5)

                raw_scripts = page.eval_on_selector_all(
                    'script[type="application/ld+json"]',
                    "els => els.map(e => e.textContent || '')",
                )
                name, price_num, stock_status = _extract_product_from_json_ld(raw_scripts)
                image_url = _extract_image_from_json_ld(raw_scripts, "https://japan.coachoutlet.com")

                next_scripts = page.eval_on_selector_all(
                    "script",
                    "els => els.map(e => e.textContent || '').filter(t => t.includes('pricingInfo'))",
                )
                reg_num, promo_price, promo_note = _extract_pdp_pricing_from_scripts(next_scripts)
                if promo_price is not None:
                    if reg_num is None and price_num is not None and price_num > promo_price:
                        reg_num = price_num
                    price_num = promo_price

                vg_id = _extract_vg_id_from_coach_url(q)
                if vg_id:
                    api_stock = _fetch_coach_variant_stock(page, vg_id)
                    if api_stock:
                        stock_status = api_stock

                if not name:
                    h1 = page.locator("h1").first
                    if h1.count() > 0:
                        name = h1.inner_text().strip()
                last_exc = None
                break
            except PlaywrightError as exc:
                last_exc = exc
                logger.warning("  頁面重整或導向中斷，準備重試 (%d/3): %s", attempt, exc)
                _wait_page_stable(page)
                human_delay(1.0, 1.8)
            except Exception as exc:
                last_exc = exc
                break

        if last_exc is not None:
            logger.warning("  直抓關注商品失敗 (%s): %s", q, last_exc)
            if failed_keys is not None and key:
                failed_keys.add(key)
            _wait_page_stable(page, load_timeout=5000, idle_timeout=1500)
            continue

        if not name:
            name = w.label

        price_str = format_jpy(price_num)
        orig_str = format_jpy(reg_num) if reg_num and price_num is not None and reg_num > price_num else ""
        extra_items.append(
            Product(
                brand="Coach",
                category="關注商品直抓",
                name=name,
                stock_status=stock_status,
                sale_price_str=price_str,
                sale_price=price_num,
                original_price_str=orig_str,
                url=q,
                updated_at=scraped_at,
                image_url=image_url,
                promo_note=promo_note,
            )
        )
        existing_keys.add(key)
        logger.info("  直抓成功: [Coach] %s | %s | %s", name, price_str, stock_status)

    return extra_items


def run_scrapers_with_meta(
    targets: list[ScrapeTarget] | None = None,
    discover_promos: bool = True,
    excluded_urls: set[str] | None = None,
    watchlist: list[WatchItem] | None = None,
    brand_key: str = "coach",
) -> ScrapeRunResult:
    """Run Playwright across the given Coach targets and optionally discover promo links."""
    raw_targets = targets if targets is not None else [t for t in TARGETS if t.site_type == "coach"]
    ex_filter = UrlExclusionFilter(excluded_urls)
    target_list = [t for t in raw_targets if not ex_filter.matches(t.url)]
    skipped_count = len(raw_targets) - len(target_list)
    if skipped_count:
        logger.info("已依排除清單略過 %d 個監控網址。", skipped_count)

    scraped_at = now_taipei_str()
    result = ScrapeRunResult()
    if not target_list and not watchlist and not discover_promos:
        return result

    seen_urls: set[str] = set()

    with sync_playwright() as p:
        browser = p.chromium.launch(
            headless=HEADLESS,
            args=[
                "--disable-blink-features=AutomationControlled",
                "--no-sandbox",
                "--disable-dev-shm-usage",
                "--start-maximized",
            ],
            ignore_default_args=["--enable-automation"],
        )
        context = browser.new_context(
            viewport={"width": 1440, "height": 900},
            locale="ja-JP",
            timezone_id="Asia/Tokyo",
            user_agent=(
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                "AppleWebKit/537.36 (KHTML, like Gecko) "
                "Chrome/131.0.0.0 Safari/537.36"
            ),
        )
        context.add_init_script(STEALTH_INIT_SCRIPT)
        page = context.new_page()
        page.route("**/*", _abort_heavy_resources)

        if HAS_STEALTH:
            apply_stealth(page)
            logger.info("已套用 playwright-stealth 反偵測設定與輕量化資源過濾（阻擋圖片/字型/媒體）。")
        else:
            logger.info("未安裝 playwright-stealth，已使用內建反偵測設定與輕量化資源過濾。")

        try:
            collected_promos: list[dict] = []
            coach_banner_checked = False
            any_target_succeeded = False
            for target in target_list:
                try:
                    items, fetched_count, is_complete = scrape_target(
                        page,
                        target,
                        scraped_at,
                        exclusion_filter=ex_filter,
                        seen_urls=seen_urls,
                        promo_announcements_out=collected_promos,
                    )
                    result.products.extend(items)
                    if fetched_count > 0:
                        any_target_succeeded = True
                    if not coach_banner_checked and "coachoutlet.com" in urlparse(page.url).netloc.lower():
                        coach_banner_checked = True
                        collected_promos.extend(
                            _extract_coach_banner_announcements(page, "https://japan.coachoutlet.com")
                        )
                    if fetched_count == 0:
                        result.empty_targets.append(target)
                    elif not is_complete:
                        result.incomplete_targets.append(target)
                except Exception as exc:
                    logger.warning("  爬取失敗 (%s): %s", target.url, exc)
                    result.empty_targets.append(target)
                human_delay(1.5, 2.5)

            if any_target_succeeded or coach_banner_checked:
                deduped_promos: list[dict] = []
                seen_promo_sigs: set[tuple] = set()
                for promo in collected_promos:
                    sig = (
                        promo.get("discount_pct"),
                        int(promo.get("min_qty") or 1),
                        str(promo.get("title") or "").strip(),
                    )
                    if sig in seen_promo_sigs:
                        continue
                    seen_promo_sigs.add(sig)
                    deduped_promos.append(promo)
                result.promo_announcements = deduped_promos
                result.promo_fetch_ok = True
                logger.info("已解析 Coach 額外活動公告：%d 則。", len(deduped_promos))
            else:
                result.promo_announcements = None
                result.promo_fetch_ok = False

            watched_extras = scrape_watched_product_urls(
                page,
                watchlist,
                result.products,
                scraped_at,
                failed_keys=result.failed_watched_keys,
            )
            result.products.extend(watched_extras)

            if discover_promos:
                result.discovered_promos = discover_promo_urls(
                    page, target_list, exclusion_filter=ex_filter, brand_key=brand_key
                )
        finally:
            context.close()
            browser.close()

    return result
