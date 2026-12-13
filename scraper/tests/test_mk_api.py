import unittest
from unittest.mock import MagicMock, patch

from config import WatchItem
from mk_api import _get_json, _js_price, _product_handle, _product_to_item, fetch_watched_products


class MkApiTests(unittest.TestCase):
    def test_product_to_item_prefers_in_stock_variant_price(self):
        prod = {
            "title": "Test Bag",
            "handle": "test-bag",
            "images": [{"src": "//cdn.shopify.com/s/files/test-bag.jpg"}],
            "variants": [
                {"price": "10000", "compare_at_price": "30000", "available": False},
                {"price": "15000", "compare_at_price": "40000", "available": True},
                {"price": "18000", "compare_at_price": "40000", "available": True},
            ],
        }
        item = _product_to_item(prod, "Michael Kors", "Men's Bags", "2026-12-13 09:00:00")
        self.assertEqual(item.stock_status, "有庫存")
        self.assertEqual(item.sale_price, 15000)
        self.assertEqual(item.sale_price_str, "¥15,000")
        self.assertEqual(item.original_price_str, "¥40,000")
        self.assertEqual(item.url, "https://www.michaelkorsoutlet.jp/products/test-bag")
        self.assertEqual(item.image_url, "https://cdn.shopify.com/s/files/test-bag.jpg")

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


if __name__ == "__main__":
    unittest.main()
