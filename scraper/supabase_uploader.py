"""Supabase REST synchronization for Outlet products, price history, and staleness checks."""

from datetime import datetime, timedelta
from typing import Iterable

import requests

from config import BRAND_LABELS, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_URL, ScrapeTarget
from models import Product
from price_tracker import PriceChangeItem, PriceDiffReport, _parse_timestamp
from utils import canonical_url, get_logger, now_taipei

logger = get_logger("supabase_uploader")

BATCH_SIZE = 100
DEACTIVATE_CHUNK_SIZE = 15
FETCH_PAGE_SIZE = 1000
PRICE_CHANGE_RETENTION_DAYS = 90
HISTORY_RETENTION_DAYS = 14
MAX_DEACTIVATE_RATIO = 0.40
MIN_ACTIVE_FOR_RATIO_CHECK = 10

OPTIONAL_PRODUCT_COLUMNS = ("available_colors", "total_colors", "promo_note")
CORE_HISTORY_SELECT = (
    "url_key,brand,category,name,stock_status,sale_price,sale_price_str,"
    "original_price_str,is_active,updated_at,synced_at,url"
)


def _chunked(items: list, size: int) -> Iterable[list]:
    for idx in range(0, len(items), size):
        yield items[idx : idx + size]


def _product_to_supabase_row(item: Product, include_optional: bool = True) -> dict:
    row = {
        "url_key": canonical_url(item.url),
        "brand": item.brand,
        "category": item.category,
        "name": item.name,
        "image_url": item.image_url,
        "stock_status": item.stock_status,
        "sale_price": item.sale_price,
        "sale_price_str": item.sale_price_str,
        "original_price_str": item.original_price_str,
        "price_change": item.price_change,
        "url": item.url,
        "is_active": True,
        "updated_at": item.updated_at,
        "synced_at": now_taipei().isoformat(),
    }
    if include_optional:
        row["available_colors"] = item.available_colors
        row["total_colors"] = item.total_colors
        row["promo_note"] = item.promo_note
    return row


def _is_missing_optional_column_error(resp: requests.Response) -> bool:
    if resp.status_code != 400:
        return False
    body = (getattr(resp, "text", "") or "").lower()
    if "pgrst204" in body or "column" in body:
        return any(col in body for col in OPTIONAL_PRODUCT_COLUMNS)
    return False


def _change_to_supabase_row(
    change: PriceChangeItem,
    image_lookup: dict[str, str],
    recorded_at: str,
) -> dict:
    key = canonical_url(change.url)
    return {
        "brand": change.brand,
        "category": change.category,
        "change_type": change.change_type,
        "name": change.name,
        "image_url": image_lookup.get(key, ""),
        "old_price": change.old_price,
        "new_price": change.new_price,
        "new_price_str": change.new_price_str,
        "diff_amount": change.diff_amount,
        "diff_percent": round(float(change.diff_percent), 2),
        "stock_status": change.stock_status,
        "url": change.url,
        "recorded_at": recorded_at,
    }


class SupabaseUploader:
    """Syncs scraped Outlet products and price changes to Supabase via PostgREST."""

    def __init__(
        self,
        supabase_url: str = SUPABASE_URL,
        service_role_key: str = SUPABASE_SERVICE_ROLE_KEY,
        session: requests.Session | None = None,
    ) -> None:
        self.supabase_url = (supabase_url or "").strip().rstrip("/")
        self.service_role_key = (service_role_key or "").strip()
        self._session = session
        self.last_deactivation_warning: str = ""

    @property
    def is_configured(self) -> bool:
        return bool(self.supabase_url and self.service_role_key)

    def _headers(self, prefer: str = "return=minimal") -> dict[str, str]:
        return {
            "apikey": self.service_role_key,
            "Authorization": f"Bearer {self.service_role_key}",
            "Content-Type": "application/json",
            "Prefer": prefer,
        }

    def _get_session(self) -> requests.Session:
        if self._session is not None:
            return self._session
        return requests.Session()

    def _fetch_brand_rows(
        self,
        session: requests.Session,
        brand_label: str,
        active_only: bool = True,
        select: str = "url_key,category",
    ) -> list[dict]:
        endpoint = f"{self.supabase_url}/rest/v1/jp_outlet_products"
        rows_out: list[dict] = []
        offset = 0
        while True:
            params: dict[str, str] = {
                "brand": f"eq.{brand_label}",
                "select": select,
                "order": "url_key.asc",
                "limit": str(FETCH_PAGE_SIZE),
                "offset": str(offset),
            }
            if active_only:
                params["is_active"] = "eq.true"
            resp = session.get(
                endpoint,
                headers=self._headers(),
                params=params,
                timeout=20,
            )
            resp.raise_for_status()
            rows = resp.json()
            if not isinstance(rows, list) or not rows:
                break
            rows_out.extend(r for r in rows if isinstance(r, dict) and r.get("url_key"))
            if len(rows) < FETCH_PAGE_SIZE:
                break
            offset += FETCH_PAGE_SIZE
        return rows_out

    def _fetch_active_keys(self, session: requests.Session, brand_label: str) -> set[str]:
        rows = self._fetch_brand_rows(session, brand_label, active_only=True, select="url_key")
        return {str(r["url_key"]) for r in rows if r.get("url_key")}

    def load_price_history(
        self,
        brand_key: str,
        retention_days: int = HISTORY_RETENTION_DAYS,
    ) -> dict[str, dict] | None:
        """Load previous product snapshot from Supabase as the single source of truth.

        Returns None when Supabase is unconfigured or the request fails so callers can
        fall back to local JSON without treating a transient outage as a first run.
        """
        if not self.is_configured:
            return None
        brand_label = BRAND_LABELS[brand_key]
        cutoff = now_taipei() - timedelta(days=retention_days)
        session = self._get_session()
        own_session = self._session is None
        try:
            rows = self._fetch_brand_rows(
                session,
                brand_label,
                active_only=False,
                select=CORE_HISTORY_SELECT,
            )
            history: dict[str, dict] = {}
            for r in rows:
                key = canonical_url(str(r.get("url_key") or r.get("url") or ""))
                if not key:
                    continue
                is_active = bool(r.get("is_active", True))
                updated_dt = _parse_timestamp(r.get("updated_at")) or _parse_timestamp(
                    r.get("synced_at")
                )
                if not is_active and (updated_dt is None or updated_dt < cutoff):
                    continue
                history[key] = {
                    "brand": str(r.get("brand") or brand_label),
                    "category": str(r.get("category") or ""),
                    "name": str(r.get("name") or ""),
                    "stock_status": str(r.get("stock_status") or "有庫存"),
                    "price_num": r.get("sale_price"),
                    "price_str": str(r.get("sale_price_str") or ""),
                    "original_price_str": str(r.get("original_price_str") or ""),
                    "updated_at": str(r.get("updated_at") or ""),
                }
            logger.info(
                "已從 Supabase 載入 [%s] 歷史基準：%d 筆商品。",
                brand_label,
                len(history),
            )
            return history
        except Exception as exc:
            logger.warning("從 Supabase 載入 [%s] 歷史基準失敗: %s", brand_label, exc)
            return None
        finally:
            if own_session:
                session.close()

    def get_brand_latest_synced_at(self, brand_key: str) -> datetime | None:
        """Return the latest synced_at (or updated_at) timestamp in Taipei tz for a brand."""
        if not self.is_configured:
            return None
        brand_label = BRAND_LABELS[brand_key]
        endpoint = f"{self.supabase_url}/rest/v1/jp_outlet_products"
        session = self._get_session()
        own_session = self._session is None
        try:
            resp = session.get(
                endpoint,
                headers=self._headers(),
                params={
                    "brand": f"eq.{brand_label}",
                    "is_active": "eq.true",
                    "select": "synced_at,updated_at",
                    "order": "synced_at.desc",
                    "limit": "1",
                },
                timeout=20,
            )
            resp.raise_for_status()
            rows = resp.json()
            if not isinstance(rows, list) or not rows:
                return None
            first = rows[0]
            return _parse_timestamp(first.get("synced_at")) or _parse_timestamp(first.get("updated_at"))
        except Exception as exc:
            logger.warning("查詢 [%s] 最新同步時間失敗: %s", brand_label, exc)
            return None
        finally:
            if own_session:
                session.close()

    def _deactivate_stale_products(
        self, session: requests.Session, stale_keys: list[str]
    ) -> None:
        if not stale_keys:
            return
        endpoint = f"{self.supabase_url}/rest/v1/jp_outlet_products"
        for chunk in _chunked(stale_keys, DEACTIVATE_CHUNK_SIZE):
            in_list = ",".join(f'"{k.replace(chr(34), "")}"' for k in chunk)
            resp = session.patch(
                endpoint,
                headers=self._headers(),
                params={"url_key": f"in.({in_list})"},
                json={"is_active": False},
                timeout=20,
            )
            resp.raise_for_status()

    def _upsert_product_chunks(
        self,
        session: requests.Session,
        endpoint: str,
        items: list[Product],
    ) -> bool:
        """Upsert products with optional color/promo columns, retrying with core columns if unmigrated."""
        include_optional = True
        deduped_full: dict[str, dict] = {}
        for item in items:
            key = canonical_url(item.url)
            if key:
                deduped_full[key] = _product_to_supabase_row(item, include_optional=True)

        chunks = list(_chunked(list(deduped_full.values()), BATCH_SIZE))
        for idx, chunk in enumerate(chunks):
            payload = chunk
            if not include_optional:
                payload = [
                    {k: v for k, v in row.items() if k not in OPTIONAL_PRODUCT_COLUMNS}
                    for row in chunk
                ]
            resp = session.post(
                endpoint,
                headers=self._headers(prefer="resolution=merge-duplicates,return=minimal"),
                params={"on_conflict": "url_key"},
                json=payload,
                timeout=30,
            )
            if idx == 0 and include_optional and _is_missing_optional_column_error(resp):
                logger.warning(
                    "Supabase 尚未新增選用欄位 (%s)，請至 SQL Editor 執行最新 supabase/schema.sql；本次自動退回相容欄位寫入。",
                    ", ".join(OPTIONAL_PRODUCT_COLUMNS),
                )
                include_optional = False
                core_payload = [
                    {k: v for k, v in row.items() if k not in OPTIONAL_PRODUCT_COLUMNS}
                    for row in chunk
                ]
                resp = session.post(
                    endpoint,
                    headers=self._headers(prefer="resolution=merge-duplicates,return=minimal"),
                    params={"on_conflict": "url_key"},
                    json=core_payload,
                    timeout=30,
                )
            resp.raise_for_status()
        return include_optional

    def _prune_old_price_changes(
        self,
        session: requests.Session,
        retention_days: int = PRICE_CHANGE_RETENTION_DAYS,
    ) -> None:
        if retention_days <= 0:
            return
        cutoff = (now_taipei() - timedelta(days=retention_days)).isoformat()
        endpoint = f"{self.supabase_url}/rest/v1/jp_outlet_price_changes"
        try:
            resp = session.delete(
                endpoint,
                headers=self._headers(),
                params={"recorded_at": f"lt.{cutoff}"},
                timeout=20,
            )
            resp.raise_for_status()
        except Exception as exc:
            logger.warning("清理超過 %d 天價格異動紀錄失敗（不影響本次同步）: %s", retention_days, exc)

    def sync_run(
        self,
        products: list[Product],
        report: PriceDiffReport,
        brand_key: str,
        empty_targets: list[ScrapeTarget] | None = None,
        incomplete_targets: list[ScrapeTarget] | None = None,
        failed_watched_keys: set[str] | None = None,
    ) -> bool:
        """Upsert latest products, safely deactivate stale items, and append price changes."""
        self.last_deactivation_warning = ""
        if not self.is_configured:
            logger.info("未設定 SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY，略過 Supabase 同步。")
            return False

        brand_label = BRAND_LABELS[brand_key]
        deduped_items: dict[str, Product] = {}
        image_lookup: dict[str, str] = {}

        for item in products:
            key = canonical_url(item.url)
            if not key:
                continue
            deduped_items[key] = item
            if item.image_url:
                image_lookup[key] = item.image_url

        if not deduped_items:
            return False

        protected_categories = {t.category for t in (empty_targets or [])} | {
            t.category for t in (incomplete_targets or [])
        }
        protected_keys = {canonical_url(k) for k in (failed_watched_keys or ()) if canonical_url(k)}

        session = self._get_session()
        own_session = self._session is None
        try:
            existing_rows = self._fetch_brand_rows(
                session,
                brand_label,
                active_only=True,
                select="url_key,category",
            )
            current_keys = set(deduped_items.keys())
            eligible_active_keys: set[str] = set()
            stale_candidates: list[str] = []
            skipped_protected = 0

            for row in existing_rows:
                key = str(row["url_key"])
                cat = str(row.get("category") or "")
                if cat in protected_categories or key in protected_keys:
                    if key not in current_keys:
                        skipped_protected += 1
                    continue
                eligible_active_keys.add(key)
                if key not in current_keys:
                    stale_candidates.append(key)

            stale_keys = sorted(stale_candidates)
            deactivated_count = 0

            products_endpoint = f"{self.supabase_url}/rest/v1/jp_outlet_products"
            self._upsert_product_chunks(session, products_endpoint, list(deduped_items.values()))

            # Safety breaker: pause deactivation if >40% of eligible active items vanished unexpectedly.
            eligible_count = len(eligible_active_keys)
            if stale_keys:
                ratio = len(stale_keys) / eligible_count if eligible_count else 0.0
                if eligible_count >= MIN_ACTIVE_FOR_RATIO_CHECK and ratio > MAX_DEACTIVATE_RATIO:
                    self.last_deactivation_warning = (
                        f"{brand_label} 待下架 {len(stale_keys)}/{eligible_count} 筆 "
                        f"({ratio * 100:.1f}% > {MAX_DEACTIVATE_RATIO * 100:.0f}%)，"
                        "已暫停自動下架標記，請檢查網站是否改版或抓漏。"
                    )
                    logger.warning("%s", self.last_deactivation_warning)
                else:
                    self._deactivate_stale_products(session, stale_keys)
                    deactivated_count = len(stale_keys)

            if skipped_protected:
                logger.info(
                    "已依分類完整度／關注失敗保護略過 %d 筆 [%s] 下架標記。",
                    skipped_protected,
                    brand_label,
                )

            recorded_at = now_taipei().isoformat()
            change_items = [
                *report.price_drops,
                *report.price_increases,
                *report.restocked_items,
                *report.new_items,
            ]
            change_rows = [
                _change_to_supabase_row(c, image_lookup, recorded_at) for c in change_items
            ]
            if change_rows:
                changes_endpoint = f"{self.supabase_url}/rest/v1/jp_outlet_price_changes"
                for chunk in _chunked(change_rows, BATCH_SIZE):
                    resp = session.post(
                        changes_endpoint,
                        headers=self._headers(),
                        json=chunk,
                        timeout=30,
                    )
                    resp.raise_for_status()

            self._prune_old_price_changes(session)

            logger.info(
                "已同步至 Supabase [%s]：%d 筆商品、%d 筆下架標記、%d 筆價格異動。",
                brand_label,
                len(deduped_items),
                deactivated_count,
                len(change_rows),
            )
            return True
        finally:
            if own_session:
                session.close()

    def load_existing_promo_notes(self, brand_key: str) -> dict[str, str]:
        """Load current promo_note values keyed by url_key (used to avoid wiping notes on transient failures)."""
        if not self.is_configured:
            return {}
        brand_label = BRAND_LABELS[brand_key]
        session = self._get_session()
        own_session = self._session is None
        try:
            rows = self._fetch_brand_rows(
                session,
                brand_label,
                active_only=True,
                select="url_key,promo_note",
            )
            return {
                str(r["url_key"]): str(r.get("promo_note") or "")
                for r in rows
                if r.get("url_key") and r.get("promo_note")
            }
        except Exception as exc:
            logger.warning("載入 [%s] 既有額外折扣標籤失敗: %s", brand_label, exc)
            return {}
        finally:
            if own_session:
                session.close()

    def sync_promo_announcements(
        self,
        brand_key: str,
        announcements: list[dict],
    ) -> bool:
        """Persist brand-level extra discount announcements in jp_app_settings (no schema migration needed)."""
        if not self.is_configured:
            return False
        brand_label = BRAND_LABELS[brand_key]
        endpoint = f"{self.supabase_url}/rest/v1/jp_app_settings"
        payload = {
            "key": f"outlet_promos_{brand_key}",
            "value": {
                "brand": brand_label,
                "brand_key": brand_key,
                "updated_at": now_taipei().strftime("%Y-%m-%d %H:%M:%S"),
                "announcements": list(announcements or []),
            },
        }
        session = self._get_session()
        own_session = self._session is None
        try:
            resp = session.post(
                endpoint,
                headers=self._headers(prefer="resolution=merge-duplicates,return=minimal"),
                params={"on_conflict": "key"},
                json=payload,
                timeout=20,
            )
            resp.raise_for_status()
            logger.info(
                "已同步 [%s] 額外活動公告至 Supabase：%d 則。",
                brand_label,
                len(announcements or []),
            )
            return True
        except Exception as exc:
            logger.warning("同步 [%s] 額外活動公告失敗: %s", brand_label, exc)
            return False
        finally:
            if own_session:
                session.close()
