from datetime import datetime, timezone
import json
import unittest
from unittest.mock import MagicMock, patch

from config import WatchItem
from mk_api import (
    _get_json,
    _js_price,
    _product_handle,
    _product_to_item,
    apply_mk_promos,
    fetch_collection,
    fetch_watched_products,
    parse_mk_announcement_bar,
    parse_mk_ruffruff_campaigns,
)


class MkApiTests(unittest.TestCase):
    def test_product_to_item_prefers_in_stock_variant_price_link_and_image(self):
        prod = {
            "title": "Test Bag",
            "handle": "test-bag",
            "images": [
                {"id": 10, "src": "//cdn.shopify.com/s/files/default.jpg", "variant_ids": [1]},
                {"id": 20, "src": "//cdn.shopify.com/s/files/in-stock.jpg", "variant_ids": [2]},
            ],
            "variants": [
                {"id": 1, "option1": "BLACK", "price": "10000", "compare_at_price": "30000", "available": False, "image_id": 10},
                {"id": 2, "option1": "BROWN", "price": "15000", "compare_at_price": "40000", "available": True, "image_id": 20},
                {"id": 3, "option1": "NAVY", "price": "18000", "compare_at_price": "40000", "available": True},
            ],
        }
        item = _product_to_item(prod, "Michael Kors", "Men's Bags", "2026-12-13 09:00:00")
        self.assertEqual(item.stock_status, "有庫存")
        self.assertEqual(item.sale_price, 15000)
        self.assertEqual(item.sale_price_str, "¥15,000")
        self.assertEqual(item.original_price_str, "¥40,000")
        self.assertEqual(item.url, "https://www.michaelkorsoutlet.jp/products/test-bag?variant=2")
        self.assertEqual(item.image_url, "https://cdn.shopify.com/s/files/in-stock.jpg")
        self.assertEqual(item.available_colors, 2)
        self.assertEqual(item.total_colors, 3)
        self.assertEqual(item.color_stock_label, "2/3色")

    def test_fetch_collection_marks_incomplete_on_api_failure(self):
        with patch("mk_api._get_json", return_value=None):
            products, complete = fetch_collection(None, "mens-bags")  # type: ignore[arg-type]
        self.assertEqual(products, [])
        self.assertFalse(complete)

    def test_fetch_watched_products_records_failed_keys(self):
        watch = [WatchItem(label="W", query="https://www.michaelkorsoutlet.jp/products/missing-bag")]
        failed: set[str] = set()
        with patch("mk_api._fetch_single_product", return_value=(None, False)):
            extras = fetch_watched_products(None, watch, [], "2026-12-13 09:00:00", failed_keys=failed)  # type: ignore[arg-type]
        self.assertEqual(extras, [])
        self.assertIn("https://www.michaelkorsoutlet.jp/products/missing-bag", failed)

    def test_product_to_item_all_sold_out_fallback(self):
        prod = {
            "title": "Sold Out Bag",
            "handle": "sold-out-bag",
            "variants": [
                {"price": "12000", "compare_at_price": "12000", "available": False},
            ],
        }
        item = _product_to_item(prod, "Michael Kors", "Men's Bags", "2026-12-13 09:00:00")
        self.assertEqual(item.stock_status, "缺貨")
        self.assertEqual(item.sale_price, 12000)
        self.assertEqual(item.original_price_str, "")

    def test_js_price_and_handle_extraction(self):
        self.assertEqual(_js_price(1650000), 16500)
        self.assertEqual(_js_price("16500"), "16500")
        self.assertEqual(
            _product_handle("https://www.michaelkorsoutlet.jp/products/37f2lcol6j1/?variant=123"),
            "37f2lcol6j1",
        )

    def test_fetch_watched_products_normalizes_url(self):
        js_payload = {
            "title": "Watched Bag",
            "variants": [{"price": 2200000, "compare_at_price": 5500000, "available": True}],
        }
        watch = [WatchItem(label="W", query="https://www.michaelkorsoutlet.jp/products/abc123?variant=99")]
        with patch("mk_api._get_json", return_value=js_payload), patch("mk_api.time.sleep"):
            extras = fetch_watched_products(None, watch, [], "2026-12-13 09:00:00")  # type: ignore[arg-type]
        self.assertEqual(len(extras), 1)
        self.assertEqual(extras[0].url, "https://www.michaelkorsoutlet.jp/products/abc123")
        self.assertEqual(extras[0].sale_price, 22000)

    def test_get_json_retries_429_once_then_stops(self):
        resp_429 = MagicMock()
        resp_429.status_code = 429
        resp_429.headers = {"Retry-After": "60"}
        session = MagicMock()
        session.get.return_value = resp_429

        with patch("mk_api.time.sleep") as mock_sleep:
            res = _get_json(session, "https://example.com/test.json", retries=3)

        self.assertIsNone(res)
        self.assertEqual(session.get.call_count, 2)
        mock_sleep.assert_called_once_with(60)

    def test_parse_and_apply_mk_ruffruff_promos_and_announcements(self):
        campaigns_json = [
            {
                "id": "expired-1",
                "name": "アプリ限定20%OFF",
                "startsAt": "2026-12-22T09:00:00Z",
                "endsAt": "2026-12-28T03:30:00Z",
                "discountInfo": {"method": "code", "code": "APP20"},
                "conditions": [],
                "bonus": {
                    "discounts": [
                        {
                            "type": "product",
                            "items": {"filterBy": "collection", "collections": [{"id": "497383669988"}]},
                            "value": {"type": "percentage", "percentage": "20"},
                        }
                    ]
                },
                "display": {"productMessage": {"text": {"ja": "<p>expired</p>"}}},
            },
            {
                "id": "active-app-buy2",
                "name": "アプリ限定BUY2GET20%OFF",
                "startsAt": "2026-12-28T00:00:00Z",
                "endsAt": "",
                "discountInfo": {"method": "code", "code": "APP20WIN"},
                "conditions": [{"type": "cartItemQuantity", "operator": "greaterThanOrEqual", "quantity": 2}],
                "bonus": {
                    "discounts": [
                        {
                            "type": "product",
                            "items": {"filterBy": "collection", "collections": [{"id": "497383669988"}]},
                            "value": {"type": "percentage", "percentage": "20"},
                        }
                    ]
                },
                "display": {
                    "endsAt": "2027-01-07T15:00:00Z",
                    "productMessage": {
                        "text": {
                            "ja": '<p>✨アプリ限定２点以上購入で20％OFF✨<br>クーポン適用価格 {{productDiscountedPrice}} (税込)</p><p><a href="https://yappli.plus/mkoutlet_ol-promo">DL</a></p>'
                        }
                    },
                },
            },
            {
                "id": "active-online-15",
                "name": "ONLINE 15%OFF",
                "startsAt": "2026-12-28T01:00:00Z",
                "endsAt": "",
                "discountInfo": {"method": "automatic", "title": "ONLINE 15%OFF"},
                "conditions": [],
                "bonus": {
                    "discounts": [
                        {
                            "type": "product",
                            "items": {"filterBy": "collection", "collections": [{"id": "497383669988"}]},
                            "value": {"type": "percentage", "percentage": "15"},
                        }
                    ]
                },
                "display": {
                    # Stale display.endsAt must be ignored when campaign endsAt is blank.
                    "endsAt": "2026-12-03T00:00:00Z",
                    "productMessage": {"text": {"ja": "<p>今ならオンライン限定品が15%OFF（自動適用）</p>"}},
                },
            },
        ]
        html = (
            '<html><body>'
            '<div class="announcement-bar__message"><a href="/blogs/news/20261225">【お知らせ】年末年始の発送および休業</a></div>'
            '<div class="announcement-bar__message"><a href="/collections/online-womens">再値下げ！＜オンライン限定品＞今ならカートでさらに15%OFF ▸</a></div>'
            '<div class="announcement-bar__message"><a href="/collections/sale">＜最大75%OFF＞WINTER SALE開催中 ▸</a></div>'
            f'<script id="ruffruff-order-bonus-discount-campaigns" type="application/json">{json.dumps(campaigns_json, ensure_ascii=False)}</script>'
            '</body></html>'
        )
        now = datetime(2026, 12, 29, 13, 0, tzinfo=timezone.utc)
        campaigns = parse_mk_ruffruff_campaigns(html, now_utc=now)
        self.assertEqual(len(campaigns), 2)
        by_id = {c["id"]: c for c in campaigns}
        self.assertEqual(by_id["active-online-15"]["ends_at"], "")
        self.assertEqual(by_id["active-app-buy2"]["ends_at"], "2027-01-07T15:00:00Z")
        self.assertEqual(by_id["active-app-buy2"]["min_qty"], 2)
        self.assertTrue(by_id["active-app-buy2"]["app_only"])

        bar = parse_mk_announcement_bar(html)
        self.assertEqual(len(bar), 3)

        online_bag = _product_to_item(
            {
                "id": 111,
                "title": "EDISON",
                "handle": "33s5medm2l1",
                "variants": [{"id": 1, "price": "29040", "compare_at_price": "69300", "available": True}],
            },
            "Michael Kors",
            "Online Men's Bags",
            "2026-12-29 21:00:00",
        )
        store_bag = _product_to_item(
            {
                "id": 222,
                "title": "REGULAR",
                "handle": "reg-bag",
                "variants": [{"id": 2, "price": "20000", "compare_at_price": "50000", "available": True}],
            },
            "Michael Kors",
            "Men's Bags",
            "2026-12-29 21:00:00",
        )
        collections = [{"id": 497383669988, "handle": "online", "title": "すべて - オンラインセール"}]
        product_handles = {
            "https://www.michaelkorsoutlet.jp/products/33s5medm2l1": {"mens-bags", "online-mens-bags"},
            "https://www.michaelkorsoutlet.jp/products/reg-bag": {"mens-bags"},
        }
        product_ids = {
            "https://www.michaelkorsoutlet.jp/products/33s5medm2l1": "111",
            "https://www.michaelkorsoutlet.jp/products/reg-bag": "222",
        }

        announcements = apply_mk_promos(
            [online_bag, store_bag],
            campaigns,
            bar,
            collections,
            product_handles,
            product_ids,
        )
        # Base sale_price must NOT be mutated.
        self.assertEqual(online_bag.sale_price, 29040)
        self.assertEqual(online_bag.promo_note, "購物車再15%OFF 約¥24,684 ｜ App滿2件20%OFF 約¥23,232")
        self.assertEqual(store_bag.promo_note, "")
        # Announcement bar 15% is deduped with active-online-15, and operational/general sale notices excluded.
        self.assertEqual(len(announcements), 2)
        self.assertIn("購物車再 15% OFF", announcements[0]["title"])
        self.assertIn("APP20WIN", announcements[1]["title"])


if __name__ == "__main__":
    unittest.main()
