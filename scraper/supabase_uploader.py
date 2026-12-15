"""Supabase REST synchronization for Outlet products and price change history."""

from datetime import timedelta
from typing import Iterable

import requests

from config import BRAND_LABELS, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_URL
from models import Product
from price_tracker import PriceChangeItem, PriceDiffReport
from utils import canonical_url, get_logger, now_taipei

logger = get_logger("supabase_uploader")

BATCH_SIZE = 100
DEACTIVATE_CHUNK_SIZE = 15
FETCH_PAGE_SIZE = 1000
PRICE_CHANGE_RETENTION_DAYS = 90


def _chunked(items: list, size: int) -> Iterable[list]:
    for idx in range(0, len(items), size):
        yield items[idx : idx + size]


def _product_to_supabase_row(item: Product) -> dict:
    return {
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

    def _fetch_active_keys(self, session: requests.Session, brand_label: str) -> set[str]:
        endpoint = f"{self.supabase_url}/rest/v1/jp_outlet_products"
        keys: set[str] = set()
        offset = 0
        while True:
            resp = session.get(
                endpoint,
                headers=self._headers(),
                params={
                    "brand": f"eq.{brand_label}",
                    "is_active": "eq.true",
                    "select": "url_key",
                    "order": "url_key.asc",
                    "limit": str(FETCH_PAGE_SIZE),
                    "offset": str(offset),
                },
                timeout=20,
            )
            resp.raise_for_status()
            rows = resp.json()
            if not isinstance(rows, list) or not rows:
                break
            for r in rows:
                if isinstance(r, dict) and r.get("url_key"):
                    keys.add(str(r["url_key"]))
            if len(rows) < FETCH_PAGE_SIZE:
                break
            offset += FETCH_PAGE_SIZE
        return keys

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
    ) -> bool:
        """Upsert latest products, deactivate stale items, and append price changes."""
        if not self.is_configured:
            logger.info("未設定 SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY，略過 Supabase 同步。")
            return False

        brand_label = BRAND_LABELS[brand_key]
        deduped_rows: dict[str, dict] = {}
        image_lookup: dict[str, str] = {}

        for item in products:
            key = canonical_url(item.url)
            if not key:
                continue
            deduped_rows[key] = _product_to_supabase_row(item)
            if item.image_url:
                image_lookup[key] = item.image_url

        rows = list(deduped_rows.values())
        if not rows:
            return False

        session = self._get_session()
        own_session = self._session is None
        try:
            existing_active = self._fetch_active_keys(session, brand_label)
            stale_keys = sorted(existing_active - set(deduped_rows.keys()))

            products_endpoint = f"{self.supabase_url}/rest/v1/jp_outlet_products"
            for chunk in _chunked(rows, BATCH_SIZE):
                resp = session.post(
                    products_endpoint,
                    headers=self._headers(prefer="resolution=merge-duplicates,return=minimal"),
                    params={"on_conflict": "url_key"},
                    json=chunk,
                    timeout=30,
                )
                resp.raise_for_status()

            if stale_keys:
                self._deactivate_stale_products(session, stale_keys)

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
                len(rows),
                len(stale_keys),
                len(change_rows),
            )
            return True
        finally:
            if own_session:
                session.close()
