"""Main CLI and daily scheduler entry point for Michael Kors & Coach Outlet scrapers."""

import argparse
import sys
import time

import schedule

from config import (
    BRAND_DOMAINS,
    BRAND_KEYS,
    BRAND_LABELS,
    BRAND_SITE_TYPES,
    EXCLUDE_URLS,
    OUTPUT_CSVS,
    PRICE_HISTORY_FILES,
    SCHEDULE_TIME,
    TARGETS,
    ScrapeTarget,
    WatchItem,
)
from notifier import (
    send_discord_notification,
    send_error_notification,
    send_telegram_notification,
    send_warning_notification,
)
from price_tracker import PriceDiffReport, compare_and_update_prices
from sheets_uploader import GoogleSheetsClient
from supabase_uploader import SupabaseUploader
from utils import canonical_url, get_logger, now_taipei, now_taipei_str, save_to_csv, setup_logging

logger = get_logger("main")


def _filter_watchlist(watchlist: list[WatchItem], brand_key: str) -> list[WatchItem]:
    """Keep keyword watch items plus URL watch items that belong to this brand's site."""
    domain = BRAND_DOMAINS[brand_key]
    kept = []
    for w in watchlist:
        q = w.query.strip().lower()
        if q.startswith(("http://", "https://")) and domain not in q:
            continue
        kept.append(w)
    return kept


def check_stale_brand(brand_key: str, stale_hours: float = 36.0) -> None:
    """Alert if a brand's latest Supabase sync timestamp is missing or older than stale_hours."""
    uploader = SupabaseUploader()
    if not uploader.is_configured:
        logger.info("未設定 Supabase，略過 [%s] 同步逾期檢查。", BRAND_LABELS[brand_key])
        return

    label = BRAND_LABELS[brand_key]
    latest_dt = uploader.get_brand_latest_synced_at(brand_key)
    if latest_dt is None:
        msg = f"在 Supabase 找不到 {label} 的上架中商品或同步時間，請確認排程是否正常執行。"
        logger.warning("%s", msg)
        send_warning_notification(f"{label} 同步檢查", msg)
        return

    age_hours = (now_taipei() - latest_dt).total_seconds() / 3600.0
    if age_hours > stale_hours:
        msg = (
            f"{label} 已超過 {age_hours:.1f} 小時未更新（門檻 {stale_hours:.0f} 小時），"
            f"最後同步時間：{latest_dt.strftime('%Y-%m-%d %H:%M')} (台灣時間)。\n"
            "請確認本機電腦或 Windows 工作排程器是否正常執行。"
        )
        logger.warning("%s", msg)
        send_warning_notification(f"{label} 逾時未更新", msg)
    else:
        logger.info(
            "[%s] 同步狀態正常：距今 %.1f 小時（最後同步 %s）。",
            label,
            age_hours,
            latest_dt.strftime("%Y-%m-%d %H:%M"),
        )


def run_job(
    brand_key: str,
    sheets_client: GoogleSheetsClient | None = None,
    shared_targets: list[ScrapeTarget] | None = None,
    shared_excluded_urls: set[str] | None = None,
    shared_watchlist: list[WatchItem] | None = None,
) -> bool:
    """Execute one full scrape for a single brand: compare prices, export CSV, upload Sheets/Supabase, notify."""
    label = BRAND_LABELS[brand_key]
    client = sheets_client or GoogleSheetsClient()
    uploader = SupabaseUploader()
    logger.info("========== 開始執行 %s 爬蟲任務 (%s) ==========", label, now_taipei_str())

    all_targets = shared_targets if shared_targets is not None else client.load_targets(TARGETS)
    targets = [t for t in all_targets if t.site_type == BRAND_SITE_TYPES[brand_key]]
    excluded_urls = (
        shared_excluded_urls
        if shared_excluded_urls is not None
        else client.load_excluded_urls(EXCLUDE_URLS)
    )
    raw_watchlist = shared_watchlist if shared_watchlist is not None else client.load_watchlist()
    watchlist = _filter_watchlist(raw_watchlist, brand_key)

    if brand_key == "mk":
        from mk_api import run_mk_scraper

        result = run_mk_scraper(
            targets=targets,
            discover_promos=True,
            excluded_urls=excluded_urls,
            watchlist=watchlist,
        )
    else:
        from scraper import run_scrapers_with_meta

        result = run_scrapers_with_meta(
            targets=targets,
            discover_promos=True,
            excluded_urls=excluded_urls,
            watchlist=watchlist,
            brand_key=brand_key,
        )
    products = result.products

    if not products:
        logger.warning("%s 本次未取得任何商品資料，略過 CSV 與試算表上傳。", label)
        if result.empty_targets or result.incomplete_targets or result.discovered_promos:
            empty_report = PriceDiffReport(is_first_run=False, total_count=0)
            kwargs = {
                "empty_targets": result.empty_targets,
                "discovered_promos": result.discovered_promos,
                "watchlist": watchlist,
                "title_label": label,
                "incomplete_targets": result.incomplete_targets,
            }
            send_telegram_notification([], empty_report, **kwargs)
            send_discord_notification([], empty_report, **kwargs)
        return True

    # If homepage/banner promo fetch failed transiently, keep existing promo_note values instead of wiping them.
    if not result.promo_fetch_ok and uploader.is_configured:
        prev_promos = uploader.load_existing_promo_notes(brand_key)
        restored = 0
        for item in products:
            if not item.promo_note:
                prev_note = prev_promos.get(canonical_url(item.url), "")
                if prev_note:
                    item.promo_note = prev_note
                    restored += 1
        if restored:
            logger.info("%s 已保留 %d 件商品既有的額外折扣標籤（活動來源暫時無法讀取）。", label, restored)

    # Prefer Supabase as the single source of truth for price history; fall back to local JSON only if unavailable.
    sb_history = uploader.load_price_history(brand_key) if uploader.is_configured else None
    using_sb_history = sb_history is not None
    if uploader.is_configured and not using_sb_history:
        logger.warning("%s 無法從 Supabase 取得歷史基準，暫時改用本機 JSON 紀錄。", label)

    report = compare_and_update_prices(
        products,
        PRICE_HISTORY_FILES[brand_key],
        empty_targets=result.empty_targets,
        incomplete_targets=result.incomplete_targets,
        previous_override=sb_history,
        persist_local=not using_sb_history,
    )
    save_to_csv(products, OUTPUT_CSVS[brand_key])
    client.upload_products(products, report, brand_key)
    supabase_ok = True
    try:
        uploader.sync_run(
            products,
            report,
            brand_key,
            empty_targets=result.empty_targets,
            incomplete_targets=result.incomplete_targets,
            failed_watched_keys=result.failed_watched_keys,
        )
        if result.promo_announcements is not None:
            uploader.sync_promo_announcements(brand_key, result.promo_announcements)
    except Exception as exc:
        supabase_ok = False
        logger.warning("%s Supabase 同步失敗（不影響試算表與通知）: %s", label, exc)
        send_error_notification(f"{label} (Supabase 同步)", str(exc))

    notify_kwargs = {
        "empty_targets": result.empty_targets,
        "discovered_promos": result.discovered_promos,
        "watchlist": watchlist,
        "title_label": label,
        "incomplete_targets": result.incomplete_targets,
        "deactivation_warning": uploader.last_deactivation_warning,
    }
    send_telegram_notification(products, report, **notify_kwargs)
    send_discord_notification(products, report, **notify_kwargs)
    logger.info("========== %s 爬蟲任務執行完成 ==========", label)
    return supabase_ok


def run_brands(brand_keys: list[str]) -> bool:
    """Run requested brands using a shared Sheets client; return True if all succeeded."""
    client = GoogleSheetsClient()
    shared_targets = client.load_targets(TARGETS)
    shared_excluded_urls = client.load_excluded_urls(EXCLUDE_URLS)
    shared_watchlist = client.load_watchlist()

    all_ok = True
    for key in brand_keys:
        try:
            job_ok = run_job(
                key,
                sheets_client=client,
                shared_targets=shared_targets,
                shared_excluded_urls=shared_excluded_urls,
                shared_watchlist=shared_watchlist,
            )
            if not job_ok:
                all_ok = False
        except Exception as exc:  # one brand failing must not block the other
            all_ok = False
            logger.exception("%s 任務失敗: %s", BRAND_LABELS[key], exc)
            send_error_notification(BRAND_LABELS[key], str(exc))
    return all_ok


def main() -> None:
    setup_logging()
    parser = argparse.ArgumentParser(description="Coach & Michael Kors Outlet 日本官網爬蟲與價格通知")
    parser.add_argument(
        "--brand",
        choices=[*BRAND_KEYS, "all"],
        default="all",
        help="mk=Michael Kors（Shopify JSON，不需瀏覽器）、coach=Coach（需 Playwright，建議在地端執行）、all=兩者（預設）",
    )
    parser.add_argument(
        "--once",
        action="store_true",
        help="立即執行一次後結束（適合搭配 Windows 工作排程器或單次測試）",
    )
    parser.add_argument(
        "--run-now",
        action="store_true",
        help="啟動排程前先立即執行一次，之後維持每日定時執行",
    )
    parser.add_argument(
        "--check-stale",
        choices=list(BRAND_KEYS),
        default=None,
        help="檢查指定品牌在 Supabase 的最新同步時間，若超過 --stale-hours 小時則發送提醒通知",
    )
    parser.add_argument(
        "--stale-hours",
        type=float,
        default=36.0,
        help="配合 --check-stale 使用的逾時小時數（預設 36）",
    )
    args = parser.parse_args()
    brand_keys = list(BRAND_KEYS) if args.brand == "all" else [args.brand]

    if args.once:
        ok = run_brands(brand_keys)
        if args.check_stale:
            check_stale_brand(args.check_stale, stale_hours=args.stale_hours)
        if not ok:
            sys.exit(1)
        return

    if args.run_now:
        run_brands(brand_keys)
        if args.check_stale:
            check_stale_brand(args.check_stale, stale_hours=args.stale_hours)

    schedule.every().day.at(SCHEDULE_TIME).do(run_brands, brand_keys)
    logger.info("已啟動每日定時爬蟲，將在每天 %s 自動執行（按 Ctrl+C 可停止）。", SCHEDULE_TIME)

    while True:
        schedule.run_pending()
        time.sleep(30)


if __name__ == "__main__":
    main()
