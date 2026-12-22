import unittest

from config import ScrapeTarget
from scraper import _coach_product_to_item


class CoachProductMappingTests(unittest.TestCase):
    def setUp(self) -> None:
        self.target = ScrapeTarget(
            brand="Coach",
            category="Men's Handbags",
            url="https://japan.coachoutlet.com/shop/mens/handbags",
            site_type="coach",
        )

    def test_switches_to_in_stock_color_when_default_out_of_stock(self) -> None:
        prod = {
            "name": "Test Bag",
            "url": "/products/test-bag/ABC.html?frp=ABC+BLK",
            "prices": {"currentPrice": 33000, "regularPrice": 55000},
            "defaultColor": {
                "url": "/products/test-bag/ABC.html?frp=ABC+BLK",
                "orderable": False,
                "image": {"src": "https://img.example.com/blk.jpg"},
            },
            "colors": [
                {
                    "url": "/products/test-bag/ABC.html?frp=ABC+BLK",
                    "orderable": False,
                    "image": {"src": "https://img.example.com/blk.jpg"},
                },
                {
                    "url": "/products/test-bag/ABC.html?frp=ABC+BRN",
                    "orderable": True,
                    "image": {"src": "https://img.example.com/brn.jpg"},
                },
            ],
        }

        item = _coach_product_to_item(prod, self.target, "https://japan.coachoutlet.com", "2026-12-22 20:30:00")
        self.assertEqual(item.stock_status, "有庫存")
        self.assertEqual(item.url, "https://japan.coachoutlet.com/products/test-bag/ABC.html?frp=ABC+BRN")
        self.assertEqual(item.image_url, "https://img.example.com/brn.jpg")

    def test_keeps_default_url_when_default_in_stock(self) -> None:
        prod = {
            "name": "Test Bag",
            "url": "/products/test-bag/ABC.html?frp=ABC+BLK",
            "prices": {"currentPrice": 33000, "regularPrice": 55000},
            "defaultColor": {
                "url": "/products/test-bag/ABC.html?frp=ABC+BLK",
                "orderable": True,
            },
            "colors": [
                {"url": "/products/test-bag/ABC.html?frp=ABC+BLK", "orderable": True},
                {"url": "/products/test-bag/ABC.html?frp=ABC+BRN", "orderable": True},
            ],
            "image": {"src": "https://img.example.com/blk.jpg"},
        }

        item = _coach_product_to_item(prod, self.target, "https://japan.coachoutlet.com", "2026-12-22 20:30:00")
        self.assertEqual(item.stock_status, "有庫存")
        self.assertEqual(item.url, "https://japan.coachoutlet.com/products/test-bag/ABC.html?frp=ABC+BLK")
        self.assertEqual(item.image_url, "https://img.example.com/blk.jpg")

    def test_marks_out_of_stock_when_no_color_orderable(self) -> None:
        prod = {
            "name": "Sold Out Bag",
            "url": "/products/sold-out/XYZ.html?frp=XYZ+BLK",
            "prices": {"currentPrice": 20000},
            "defaultColor": {
                "url": "/products/sold-out/XYZ.html?frp=XYZ+BLK",
                "orderable": False,
            },
            "colors": [
                {"url": "/products/sold-out/XYZ.html?frp=XYZ+BLK", "orderable": False},
            ],
            "image": {"src": "https://img.example.com/xyz.jpg"},
        }

        item = _coach_product_to_item(prod, self.target, "https://japan.coachoutlet.com", "2026-12-22 20:30:00")
        self.assertEqual(item.stock_status, "缺貨")
        self.assertEqual(item.url, "https://japan.coachoutlet.com/products/sold-out/XYZ.html?frp=XYZ+BLK")
        self.assertEqual(item.image_url, "https://img.example.com/xyz.jpg")


if __name__ == "__main__":
    unittest.main()
