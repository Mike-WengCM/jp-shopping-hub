import csv
import tempfile
import unittest
from pathlib import Path

from models import Product
from utils import (
    UrlExclusionFilter,
    canonical_url,
    is_promo_candidate,
    normalize_url,
    parse_price_int,
    save_to_csv,
)


class UtilsTests(unittest.TestCase):
    def test_url_normalization_and_canonical(self):
        url = "https://Japan.CoachOutlet.com/products/bag/CCF08.html/?frp=CCF08+BLK#top"
        self.assertEqual(
            normalize_url(url),
            "https://japan.coachoutlet.com/products/bag/CCF08.html",
        )
        self.assertEqual(
            canonical_url(url),
            "https://japan.coachoutlet.com/products/bag/ccf08.html",
        )

    def test_exclusion_filter(self):
        filt = UrlExclusionFilter(
            [
                "https://www.michaelkorsoutlet.jp/collections/womens-bags/",
                "sample-exclude",
            ]
        )
        self.assertTrue(filt.matches("https://www.michaelkorsoutlet.jp/collections/womens-bags?page=2"))
        self.assertTrue(filt.matches("https://japan.coachoutlet.com/products/sample-exclude/123.html"))
        self.assertFalse(filt.matches("https://www.michaelkorsoutlet.jp/collections/mens-bags"))

    def test_parse_price_int(self):
        self.assertEqual(parse_price_int("¥21,120"), 21120)
        self.assertEqual(parse_price_int(""), None)

    def test_is_promo_candidate(self):
        self.assertTrue(is_promo_candidate("/collections/mens-new-bags", "メンズ バッグ"))
        self.assertFalse(is_promo_candidate("/collections/womens-bags", "ウィメンズ バッグ"))
        self.assertFalse(is_promo_candidate("/collections/mens-shoes", "メンズ シューズ"))

    def test_save_to_csv(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "out.csv"
            products = [
                Product(
                    brand="Coach",
                    category="Men's Handbags",
                    name="テストバッグ",
                    stock_status="有庫存",
                    sale_price_str="¥20,000",
                    sale_price=20000,
                    original_price_str="¥50,000",
                    url="https://japan.coachoutlet.com/products/test/C1.html",
                    updated_at="2026-12-13 09:00:00",
                    price_change="首次紀錄",
                )
            ]
            save_to_csv(products, out)
            with out.open("r", encoding="utf-8-sig", newline="") as f:
                rows = list(csv.DictReader(f))
            self.assertEqual(len(rows), 1)
            self.assertEqual(rows[0]["商品名稱"], "テストバッグ")
            self.assertEqual(rows[0]["價格變動"], "首次紀錄")


if __name__ == "__main__":
    unittest.main()
