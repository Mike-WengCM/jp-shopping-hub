"""Telegram and Discord notifications with safe chunking, retry/backoff, and error alerts."""

from collections import Counter
import time

import requests

from config import (
    DISCORD_WEBHOOK_URL,
    ScrapeTarget,
    TELEGRAM_BOT_TOKEN,
    TELEGRAM_CHAT_ID,
    WatchItem,
)
from models import Product
from price_tracker import PriceChangeItem, PriceDiffReport
from utils import canonical_url, format_jpy, get_logger, now_taipei_str

logger = get_logger("notifier")

TELEGRAM_MAX_LEN = 4000
DISCORD_MAX_LEN = 1900


def _stock_tag(stock_status: str, color_label: str = "") -> str:
    parts = []
    if stock_status == "缺貨":
        parts.append("[缺貨]")
    if color_label:
        parts.append(f"[{color_label}]")
    return (" ".join(parts) + " ") if parts else ""


def _match_watch_item(watch: WatchItem, products: list[Product]) -> list[Product]:
    """Match a WatchItem (URL or keyword) against scraped products."""
    q = watch.query.strip()
    if not q:
        return []
    is_url = q.lower().startswith(("http://", "https://"))
    if is_url:
        target_key = canonical_url(q)
        q_lower = q.lower()
        return [
            p
            for p in products
            if canonical_url(p.url) == target_key or q_lower == p.url.strip().lower()
        ]
    q_lower = q.lower()
    return [
        p
        for p in products
        if q_lower in p.name.lower() or q_lower in p.url.lower()
    ]


def _format_change_lines(items: list[PriceChangeItem], label: str, limit: int = 5) -> list[str]:
    """Format price-change items into readable notification lines."""
    lines = [f"\n{label} ({len(items)} 件)："]
    for item in items[:limit]:
        old_str = format_jpy(item.old_price) or "-"
        arrow = "↘" if item.change_type == "drop" else "↗"
        sign = "-" if item.change_type == "drop" else "+"
        tag = _stock_tag(item.stock_status)
        lines.append(
            f"• {tag}[{item.brand}] {item.name}\n"
            f"  現在價格: {item.new_price_str} (原紀錄 {old_str} {arrow} {sign}¥{item.diff_amount:,}, {sign}{item.diff_percent:.1f}%)\n"
            f"  {item.url}"
        )
    if len(items) > limit:
        lines.append(f"  ...其餘 {len(items) - limit} 件請查看 Google 試算表或 CSV。")
    return lines


def _build_report_lines(
    products: list[Product],
    report: PriceDiffReport,
    empty_targets: list[ScrapeTarget] | None = None,
    discovered_promos: list[dict[str, str]] | None = None,
    watchlist: list[WatchItem] | None = None,
    title_label: str = "",
    incomplete_targets: list[ScrapeTarget] | None = None,
    deactivation_warning: str = "",
) -> list[str]:
    """Build report lines shared by Telegram and Discord notifications."""
    now_str = now_taipei_str("%Y-%m-%d %H:%M")
    brand_counts = Counter(f"{p.brand} / {p.category}" for p in products)
    out_of_stock_count = sum(1 for p in products if p.stock_status == "缺貨")

    lines: list[str] = [
        f"🛍️ Outlet 爬蟲日報{f' – {title_label}' if title_label else ''} ({now_str})",
        f"總商品數：{report.total_count} 件（缺貨：{out_of_stock_count} 件）",
        (
            f"📉 降價：{len(report.price_drops)} 件｜"
            f"📈 漲價：{len(report.price_increases)} 件｜"
            f"🆕 新上架：{len(report.new_items)} 件｜"
            f"🔄 補貨：{len(report.restocked_items)} 件"
        ),
        "",
        "📊 各分類抓取筆數：",
    ]
    for label, count in brand_counts.items():
        lines.append(f"  - {label}: {count} 件")

    if report.is_first_run:
        lines.append("\nℹ️ 本次為首次建立價格基準，下次執行將自動比對漲/降價與補貨。")

    if watchlist:
        lines.append(f"\n⭐ 關注商品追蹤 ({len(watchlist)} 項)：")
        for w in watchlist:
            matched = _match_watch_item(w, products)
            if not matched:
                lines.append(f"• [未在目前清單中找到] {w.label}")
                continue
            for p in matched[:3]:
                tag = _stock_tag(p.stock_status, p.color_stock_label)
                change = p.price_change or "無變動"
                orig = f" (原價 {p.original_price_str})" if p.original_price_str else ""
                promo = f"｜{p.promo_note}" if p.promo_note else ""
                lines.append(
                    f"• {tag}[{p.brand}] {p.name}\n"
                    f"  現在價格: {p.sale_price_str}{orig}{promo}｜變動: {change}\n"
                    f"  {p.url}"
                )

    if report.restocked_items:
        lines.append(f"\n🔄 補貨通知 ({len(report.restocked_items)} 件，顯示前 15 筆)：")
        for item in report.restocked_items[:15]:
            lines.append(f"• [{item.brand}] {item.name} — 現在價格: {item.new_price_str}\n  {item.url}")
        if len(report.restocked_items) > 15:
            lines.append(f"  ...其餘 {len(report.restocked_items) - 15} 件請查看 Google 試算表或 CSV。")

    if report.price_drops:
        lines.extend(_format_change_lines(report.price_drops, "📉 降價通知"))

    if report.price_increases:
        lines.extend(_format_change_lines(report.price_increases, "📈 漲價通知"))

    if report.new_items:
        lines.append(f"\n🆕 新上架商品 ({len(report.new_items)} 件，顯示前 5 筆)：")
        for item in report.new_items[:5]:
            tag = _stock_tag(item.stock_status)
            lines.append(f"• {tag}[{item.brand}] {item.name} — 現在價格: {item.new_price_str}\n  {item.url}")
        if len(report.new_items) > 5:
            lines.append(f"  ...其餘 {len(report.new_items) - 5} 件請查看 Google 試算表或 CSV。")

    if incomplete_targets:
        lines.append("\n⚠️ 以下監控網址僅抓到部分分頁（已自動略過該分類下架標記）：")
        for t in incomplete_targets:
            lines.append(f"  - [{t.brand} / {t.category}] {t.url}")

    if deactivation_warning:
        lines.append(f"\n🛡️ 下架安全閥已觸發：{deactivation_warning}")

    if empty_targets:
        lines.append("\n⚠️ 以下監控網址未抓到商品（可能活動已結束或下架，請確認是否從「監控網址」移除）：")
        for t in empty_targets:
            lines.append(f"  - [{t.brand} / {t.category}] {t.url}")

    if discovered_promos:
        lines.append("\n🔍 官網探索到疑似新活動／分類連結（若需追蹤可加入 Google 試算表「監控網址」）：")
        for p in discovered_promos:
            lines.append(f"  - [{p['brand']}] {p['title']}: {p['url']}")

    return lines


def _split_oversized_line(line: str, max_len: int) -> list[str]:
    """Split a single string exceeding max_len at newline or character boundaries."""
    parts: list[str] = []
    remaining = line
    while len(remaining) > max_len:
        split_at = remaining.rfind("\n", 0, max_len)
        if split_at <= 0:
            split_at = max_len
        parts.append(remaining[:split_at].rstrip("\n"))
        remaining = remaining[split_at:].lstrip("\n")
    if remaining:
        parts.append(remaining)
    return parts


def _chunk_lines(lines: list[str], max_len: int) -> list[str]:
    """Group lines into message chunks strictly within max_len characters."""
    chunks: list[str] = []
    current_chunk: list[str] = []
    current_len = 0

    for raw_line in lines:
        sub_lines = _split_oversized_line(raw_line, max_len) if len(raw_line) > max_len else [raw_line]
        for line in sub_lines:
            separator = 1 if current_chunk else 0
            if current_len + separator + len(line) > max_len and current_chunk:
                chunks.append("\n".join(current_chunk))
                current_chunk = [line]
                current_len = len(line)
            else:
                current_chunk.append(line)
                current_len += separator + len(line)

    if current_chunk:
        chunks.append("\n".join(current_chunk))

    return chunks


def build_telegram_messages(
    products: list[Product],
    report: PriceDiffReport,
    empty_targets: list[ScrapeTarget] | None = None,
    discovered_promos: list[dict[str, str]] | None = None,
    watchlist: list[WatchItem] | None = None,
    title_label: str = "",
    incomplete_targets: list[ScrapeTarget] | None = None,
    deactivation_warning: str = "",
) -> list[str]:
    """Build one or more Telegram messages respecting the 4096-char limit."""
    return _chunk_lines(
        _build_report_lines(
            products,
            report,
            empty_targets,
            discovered_promos,
            watchlist,
            title_label,
            incomplete_targets=incomplete_targets,
            deactivation_warning=deactivation_warning,
        ),
        TELEGRAM_MAX_LEN,
    )


def build_discord_messages(
    products: list[Product],
    report: PriceDiffReport,
    empty_targets: list[ScrapeTarget] | None = None,
    discovered_promos: list[dict[str, str]] | None = None,
    watchlist: list[WatchItem] | None = None,
    title_label: str = "",
    incomplete_targets: list[ScrapeTarget] | None = None,
    deactivation_warning: str = "",
) -> list[str]:
    """Build one or more Discord messages respecting the 2000-char limit."""
    return _chunk_lines(
        _build_report_lines(
            products,
            report,
            empty_targets,
            discovered_promos,
            watchlist,
            title_label,
            incomplete_targets=incomplete_targets,
            deactivation_warning=deactivation_warning,
        ),
        DISCORD_MAX_LEN,
    )


def _extract_retry_after(resp: requests.Response, default: float) -> float:
    header = resp.headers.get("Retry-After")
    if header:
        try:
            return max(float(header), 0.5)
        except ValueError:
            pass
    try:
        body = resp.json()
        if isinstance(body, dict):
            val = body.get("retry_after") or (body.get("parameters") or {}).get("retry_after")
            if val is not None:
                return max(float(val), 0.5)
    except Exception:
        pass
    return default


def _post_with_retry(
    session: requests.Session,
    url: str,
    payload: dict,
    channel: str,
    idx: int,
    total: int,
    max_retries: int = 3,
) -> bool:
    for attempt in range(1, max_retries + 1):
        try:
            resp = session.post(url, json=payload, timeout=15)
            if resp.status_code == 429:
                wait = _extract_retry_after(resp, 1.5 * attempt)
                logger.warning("%s 通知觸發限流 429 (%d/%d)，%.1f 秒後重試。", channel, idx, total, wait)
                time.sleep(wait)
                continue
            resp.raise_for_status()
            logger.info("已發送 %s 通知 (%d/%d)。", channel, idx, total)
            return True
        except Exception as exc:
            logger.warning("發送 %s 通知失敗 (%d/%d, 第 %d/%d 次): %s", channel, idx, total, attempt, max_retries, exc)
            if attempt < max_retries:
                time.sleep(1.5 * attempt)
    return False


def _send_telegram_texts(messages: list[str]) -> bool:
    if not TELEGRAM_BOT_TOKEN or not TELEGRAM_CHAT_ID:
        logger.info("未設定 TELEGRAM_BOT_TOKEN 或 TELEGRAM_CHAT_ID，跳過 Telegram 通知。")
        return False

    api_url = f"https://api.telegram.org/bot{TELEGRAM_BOT_TOKEN}/sendMessage"
    all_ok = True
    with requests.Session() as session:
        for idx, text in enumerate(messages, start=1):
            ok = _post_with_retry(
                session,
                api_url,
                {
                    "chat_id": TELEGRAM_CHAT_ID,
                    "text": text,
                    "disable_web_page_preview": True,
                },
                "Telegram",
                idx,
                len(messages),
            )
            if not ok:
                all_ok = False
    return all_ok


def _send_discord_texts(messages: list[str]) -> bool:
    if not DISCORD_WEBHOOK_URL:
        logger.info("未設定 DISCORD_WEBHOOK_URL，跳過 Discord 通知。")
        return False

    all_ok = True
    with requests.Session() as session:
        for idx, text in enumerate(messages, start=1):
            ok = _post_with_retry(
                session,
                DISCORD_WEBHOOK_URL,
                {
                    "content": text,
                    # SUPPRESS_EMBEDS (1 << 2) prevents URL previews from cluttering the channel
                    "flags": 4,
                },
                "Discord",
                idx,
                len(messages),
            )
            if not ok:
                all_ok = False
            if idx < len(messages):
                time.sleep(0.5)
    return all_ok


def send_telegram_notification(
    products: list[Product],
    report: PriceDiffReport,
    empty_targets: list[ScrapeTarget] | None = None,
    discovered_promos: list[dict[str, str]] | None = None,
    watchlist: list[WatchItem] | None = None,
    title_label: str = "",
    incomplete_targets: list[ScrapeTarget] | None = None,
    deactivation_warning: str = "",
) -> bool:
    """Send scrape summary and price alerts via Telegram Bot API."""
    if not TELEGRAM_BOT_TOKEN or not TELEGRAM_CHAT_ID:
        logger.info("未設定 TELEGRAM_BOT_TOKEN 或 TELEGRAM_CHAT_ID，跳過 Telegram 通知。")
        return False
    messages = build_telegram_messages(
        products,
        report,
        empty_targets,
        discovered_promos,
        watchlist,
        title_label,
        incomplete_targets=incomplete_targets,
        deactivation_warning=deactivation_warning,
    )
    return _send_telegram_texts(messages)


def send_discord_notification(
    products: list[Product],
    report: PriceDiffReport,
    empty_targets: list[ScrapeTarget] | None = None,
    discovered_promos: list[dict[str, str]] | None = None,
    watchlist: list[WatchItem] | None = None,
    title_label: str = "",
    incomplete_targets: list[ScrapeTarget] | None = None,
    deactivation_warning: str = "",
) -> bool:
    """Send scrape summary and price alerts via Discord Webhook."""
    if not DISCORD_WEBHOOK_URL:
        logger.info("未設定 DISCORD_WEBHOOK_URL，跳過 Discord 通知。")
        return False
    messages = build_discord_messages(
        products,
        report,
        empty_targets,
        discovered_promos,
        watchlist,
        title_label,
        incomplete_targets=incomplete_targets,
        deactivation_warning=deactivation_warning,
    )
    return _send_discord_texts(messages)


def send_warning_notification(title: str, message: str) -> None:
    """Best-effort warning alert to Telegram and Discord (e.g. stale brand sync or safety breaker)."""
    text = (
        f"⚠️ Outlet 監控提醒 – {title} ({now_taipei_str('%Y-%m-%d %H:%M')})\n"
        f"{message[:1200]}"
    )
    if TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID:
        _send_telegram_texts(_chunk_lines([text], TELEGRAM_MAX_LEN))
    if DISCORD_WEBHOOK_URL:
        _send_discord_texts(_chunk_lines([text], DISCORD_MAX_LEN))


def send_error_notification(brand_label: str, error_msg: str) -> None:
    """Best-effort error alert to Telegram and Discord when a scrape job crashes."""
    text = (
        f"❌ Outlet 爬蟲執行失敗 – {brand_label} ({now_taipei_str('%Y-%m-%d %H:%M')})\n"
        f"錯誤訊息：{error_msg[:800]}"
    )
    if TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID:
        _send_telegram_texts(_chunk_lines([text], TELEGRAM_MAX_LEN))
    if DISCORD_WEBHOOK_URL:
        _send_discord_texts(_chunk_lines([text], DISCORD_MAX_LEN))
