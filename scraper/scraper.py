"""Coach Outlet JP scraper using Playwright (API-first with DOM fallback)."""

import json
import random
import time
from urllib.parse import urljoin, urlparse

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
    format_jpy,
    get_logger,
    is_promo_candidate,
    load_discovered_urls,
    normalize_url,
    now_taipei_str,
    parse_price_int,
    save_discovered_urls,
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


def _coach_product_to_item(
    prod: dict,
    target: ScrapeTarget,
    base_url: str,
    scraped_at: str,
) -> Product:
    """Convert one item from Coach /api/get-shop JSON into a Product instance."""
    default_color = prod.get("defaultColor") or {}
    colors = prod.get("colors") or []
    selected_color = default_color
    switched_color = False
    if colors:
        in_stock_colors = [c for c in colors if isinstance(c, dict) and bool(c.get("orderable"))]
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

    prices = prod.get("prices") or (prod.get("defaultVariant") or {}).get("prices") or {}
    sale_val = prices.get("currentPrice")
    reg_val = prices.get("regularPrice")
    try:
        sale_int = int(sale_val) if sale_val is not None else None
    except (TypeError, ValueError):
        sale_int = None
    try:
        reg_int = int(reg_val) if reg_val is not None else None
    except (TypeError, ValueError):
        reg_int = None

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
    )


def scrape_coach_api(
    page: Page,
    target: ScrapeTarget,
    scraped_at: str,
    max_pages: int = 20,
    exclusion_filter: UrlExclusionFilter | None = None,
    seen_urls: set[str] | None = None,
) -> tuple[list[Product] | None, int]:
    """Fetch Coach PLP products via /api/get-shop/<path> inside the Playwright session.

    Returns (products_or_none, raw_fetched_count). Returns (None, 0) if this URL is unsupported
    or page 1 API fails so the caller can fall back to DOM scraping.
    """
    parsed = urlparse(target.url)
    if not parsed.path.startswith("/shop/"):
        return None, 0

    base_url = f"{parsed.scheme}://{parsed.netloc}"
    shop_subpath = parsed.path[len("/shop/"):].strip("/")
    if not shop_subpath:
        return None, 0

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

    for page_num in range(1, max_pages + 1):
        api_url = f"/api/get-shop/{shop_subpath}?{extra_query}page={page_num}&sz=32"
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
            logger.warning("  Coach API 回應異常 (status=%s)，改用 DOM 模式爬取。", status)
            return (None, 0) if page_num == 1 else (items, total_fetched)

        page_data = resp["data"].get("pageData")
        if not isinstance(page_data, dict):
            return (None, 0) if page_num == 1 else (items, total_fetched)

        raw_products = page_data.get("products") or []
        total_pages = int(page_data.get("totalPages") or 1)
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
            break
        human_delay(0.2, 0.4)

    logger.info("  完成解析 %d 筆不重複商品（分類共 %d 筆）。", len(items), total_fetched)
    return items, total_fetched


def scrape_target(
    page: Page,
    target: ScrapeTarget,
    scraped_at: str,
    max_pages: int = 20,
    exclusion_filter: UrlExclusionFilter | None = None,
    seen_urls: set[str] | None = None,
) -> tuple[list[Product], int]:
    """Scrape a Coach target URL (API first, DOM fallback). Returns (products, raw_fetched_count)."""
    ex_filter = exclusion_filter or UrlExclusionFilter()
    seen = seen_urls if seen_urls is not None else set()

    api_items, api_fetched = scrape_coach_api(
        page,
        target,
        scraped_at,
        max_pages=max_pages,
        exclusion_filter=ex_filter,
        seen_urls=seen,
    )
    if api_items is not None:
        return api_items, api_fetched

    parsed = urlparse(target.url)
    base_url = f"{parsed.scheme}://{parsed.netloc}"

    items: list[Product] = []
    visited_pages: set[str] = set()
    current_url = target.url
    total_fetched = 0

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
        current_url = next_url
        human_delay(0.6, 1.1)

    logger.info("  完成解析 %d 筆不重複商品（分類共 %d 筆）。", len(items), total_fetched)
    return items, total_fetched


def discover_promo_urls(
    page: Page,
    active_targets: list[ScrapeTarget],
    exclusion_filter: UrlExclusionFilter | None = None,
    brand_key: str = "coach",
) -> list[dict[str, str]]:
    """Scan Coach homepage for new men's bags/wallets links not yet monitored."""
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

    try:
        home_netloc = urlparse(home_url).netloc.lower()
        logger.info("正在探索 [%s] 首頁男性包款／皮夾分類連結: %s", brand, home_url)
        page.goto(home_url, wait_until="domcontentloaded", timeout=45000)
        handle_region_popup(page)
        human_delay(0.8, 1.4)

        raw_links = page.eval_on_selector_all(
            "a[href]",
            "els => els.map(e => ({href: e.getAttribute('href') || '', text: (e.innerText || '').trim()}))",
        )
        home_key = canonical_url(home_url)
        for entry in raw_links:
            href = (entry.get("href") or "").strip()
            text = " ".join((entry.get("text") or "").split())
            if not href or href.startswith(("#", "javascript:", "mailto:", "tel:")):
                continue

            full_url = urljoin(home_url, href)
            parsed = urlparse(full_url)
            if parsed.netloc.lower() != home_netloc:
                continue

            norm = normalize_url(full_url)
            key = canonical_url(norm)
            if key == home_key or ex_filter.matches(norm):
                continue
            if not is_promo_candidate(parsed.path, text):
                continue
            if key in monitored or key in seen_before or key in session_keys:
                continue

            session_keys.add(key)
            session_urls.add(norm)
            newly_discovered.append(
                {
                    "brand": brand,
                    "title": text[:60] if text else parsed.path.strip("/"),
                    "url": norm,
                }
            )
    except Exception as exc:
        logger.warning("  探索首頁失敗 (%s): %s", home_url, exc)

    if newly_discovered:
        save_discovered_urls(saved_urls | session_urls, discovered_file)
        logger.info("共發現 %d 個新的疑似活動/分類連結。", len(newly_discovered))
    else:
        logger.info("本次未發現新的未監控活動連結。")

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


def scrape_watched_product_urls(
    page: Page,
    watchlist: list[WatchItem] | None,
    existing_products: list[Product],
    scraped_at: str,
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
            _wait_page_stable(page, load_timeout=5000, idle_timeout=1500)
            continue

        if not name:
            name = w.label

        price_str = format_jpy(price_num)
        extra_items.append(
            Product(
                brand="Coach",
                category="關注商品直抓",
                name=name,
                stock_status=stock_status,
                sale_price_str=price_str,
                sale_price=price_num,
                original_price_str="",
                url=q,
                updated_at=scraped_at,
                image_url=image_url,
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

        if HAS_STEALTH:
            apply_stealth(page)
            logger.info("已套用 playwright-stealth 反偵測設定。")
        else:
            logger.info("未安裝 playwright-stealth，已使用內建反偵測設定。")

        try:
            for target in target_list:
                try:
                    items, fetched_count = scrape_target(
                        page,
                        target,
                        scraped_at,
                        exclusion_filter=ex_filter,
                        seen_urls=seen_urls,
                    )
                    result.products.extend(items)
                    if fetched_count == 0:
                        result.empty_targets.append(target)
                except Exception as exc:
                    logger.warning("  爬取失敗 (%s): %s", target.url, exc)
                    result.empty_targets.append(target)
                human_delay(1.5, 2.5)

            watched_extras = scrape_watched_product_urls(
                page, watchlist, result.products, scraped_at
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
