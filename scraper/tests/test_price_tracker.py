import json
import tempfile
import unittest
from datetime import timedelta
from pathlib import Path

from config import ScrapeTarget
from models import Product
from price_tracker import compare_and_update_prices, load_price_history
from utils import now_taipei


def _make_product(
    url: str,
    price: int = 20000,
    stock: str = "有庫存",
    category: str = "Men's Bags",
    updated_at: str = "",
) -> Product:
    return Product(
        brand="Michael Kors",
        category=category,
        name=f"Item {url.rsplit('/', 1)[-1]}",
        stock_status=stock,
        sale_price_str=f"¥{price:,}",
        sale_price=price,
        original_price_str="¥50,000",
        url=url,
        updated_at=updated_at or now_taipei().strftime("%Y-%m-%d %H:%M:%S"),
    )


class PriceTrackerTests(unittest.TestCase):
    def test_first_run_and_diff_sorting_and_restock(self):
        with tempfile.TemporaryDirectory() as tmp:
            hist = Path(tmp) / "history.json"
            p1 = _make_product("https://www.michaelkorsoutlet.jp/products/a", price=20000, stock="缺貨")
            p2 = _make_product("https://www.michaelkorsoutlet.jp/products/b", price=30000)
            p3 = _make_product("https://www.michaelkorsoutlet.jp/products/c", price=10000)

            r1 = compare_and_update_prices([p1, p2, p3], hist)
            self.assertTrue(r1.is_first_run)
            self.assertEqual(p1.price_change, "首次紀錄")

            # Run 2: p1 restocks with same price (should NOT increment unchanged_count),
            # p2 drops 20%, p3 drops 50%, p4 is new.
            p1_2 = _make_product("https://www.michaelkorsoutlet.jp/products/a", price=20000, stock="有庫存")
            p2_2 = _make_product("https://www.michaelkorsoutlet.jp/products/b", price=24000)
            p3_2 = _make_product("https://www.michaelkorsoutlet.jp/products/c", price=5000)
            p4_2 = _make_product("https://www.michaelkorsoutlet.jp/products/d", price=15000)

            r2 = compare_and_update_prices([p1_2, p2_2, p3_2, p4_2], hist)
            self.assertFalse(r2.is_first_run)
            self.assertEqual(p1_2.price_change, "補貨")
            self.assertEqual(r2.unchanged_count, 0)
            self.assertEqual(len(r2.restocked_items), 1)
            self.assertEqual(len(r2.new_items), 1)
            # Sorted by diff_percent descending: 50% (c) before 20% (b)
            self.assertEqual([d.url for d in r2.price_drops], [p3_2.url, p2_2.url])

    def test_legacy_coach_query_key_migration_and_retention(self):
        with tempfile.TemporaryDirectory() as tmp:
            hist = Path(tmp) / "coach_history.json"
            recent_ts = (now_taipei() - timedelta(days=2)).strftime("%Y-%m-%d %H:%M:%S")
            old_ts = (now_taipei() - timedelta(days=30)).strftime("%Y-%m-%d %H:%M:%S")

            # Legacy JSON has ?frp=... in keys
            legacy = {
                "https://japan.coachoutlet.com/products/bag/C1.html?frp=C1+BLK": {
                    "brand": "Coach",
                    "category": "Men's Handbags",
                    "name": "Bag 1",
                    "stock_status": "有庫存",
                    "price_num": 25000,
                    "price_str": "¥25,000",
                    "original_price_str": "",
                    "updated_at": recent_ts,
                },
                "https://japan.coachoutlet.com/products/wallet/W1.html?frp=W1+BLK": {
                    "brand": "Coach",
                    "category": "Men's Wallets",
                    "name": "Wallet Failed Cat",
                    "stock_status": "有庫存",
                    "price_num": 12000,
                    "price_str": "¥12,000",
                    "original_price_str": "",
                    "updated_at": old_ts,
                },
                "https://japan.coachoutlet.com/products/expired/E1.html": {
                    "brand": "Coach",
                    "category": "Men's Handbags",
                    "name": "Expired",
                    "stock_status": "有庫存",
                    "price_num": 10000,
                    "price_str": "¥10,000",
                    "original_price_str": "",
                    "updated_at": old_ts,
                },
            }
            hist.write_text(json.dumps(legacy), encoding="utf-8")

            # Now scrape C1 with different frp query, while Men's Wallets failed (empty_targets)
            c1 = Product(
                brand="Coach",
                category="Men's Handbags",
                name="Bag 1",
                stock_status="有庫存",
                sale_price_str="¥20,000",
                sale_price=20000,
                original_price_str="",
                url="https://japan.coachoutlet.com/products/bag/C1.html?frp=C1+BRN",
                updated_at=now_taipei().strftime("%Y-%m-%d %H:%M:%S"),
            )
            failed_target = ScrapeTarget("Coach", "Men's Wallets", "https://japan.coachoutlet.com/shop/mens/wallets", "coach")
            report = compare_and_update_prices([c1], hist, empty_targets=[failed_target], retention_days=14)

            self.assertEqual(len(report.price_drops), 1)
            self.assertEqual(len(report.new_items), 0)

            saved = load_price_history(hist)
            # C1 updated, W1 preserved because Men's Wallets was in empty_targets, E1 expired (>14d)
            self.assertIn("https://japan.coachoutlet.com/products/bag/c1.html", saved)
            self.assertIn("https://japan.coachoutlet.com/products/wallet/w1.html", saved)
            self.assertNotIn("https://japan.coachoutlet.com/products/expired/e1.html", saved)

    def test_previous_override_without_persisting_local_json(self):
        with tempfile.TemporaryDirectory() as tmp:
            hist = Path(tmp) / "should_not_exist.json"
            override = {
                "https://www.michaelkorsoutlet.jp/products/x": {
                    "brand": "Michael Kors",
                    "category": "Men's Bags",
                    "name": "X",
                    "stock_status": "有庫存",
                    "price_num": 30000,
                    "price_str": "¥30,000",
                    "original_price_str": "",
                    "updated_at": now_taipei().strftime("%Y-%m-%d %H:%M:%S"),
                }
            }
            p_x = _make_product("https://www.michaelkorsoutlet.jp/products/x?variant=99", price=20000)
            report = compare_and_update_prices(
                [p_x],
                hist,
                previous_override=override,
                persist_local=False,
            )
            self.assertFalse(report.is_first_run)
            self.assertEqual(len(report.price_drops), 1)
            self.assertFalse(hist.exists())


if __name__ == "__main__":
    unittest.main()
