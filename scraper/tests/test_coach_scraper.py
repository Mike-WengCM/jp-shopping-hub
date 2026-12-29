import unittest
from unittest.mock import MagicMock, patch

from config import ScrapeTarget
from scraper import (
    _coach_product_to_item,
    _extract_coach_order_level_promos_from_api,
    _extract_pdp_pricing_from_scripts,
    _extract_promo_callout_text,
    _extract_vg_id_from_coach_url,
    _is_subpath_of_monitored,
    _parse_sitemap_locs,
    scrape_coach_api,
)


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
        self.assertEqual(item.available_colors, 0)
        self.assertEqual(item.total_colors, 1)

    def test_tracks_color_counts_and_extra_promo_price(self) -> None:
        prod = {
            "name": "Promo Bag",
            "url": "/products/promo-bag/ABC.html?frp=ABC+BLK",
            "prices": {"currentPrice": 24000, "regularPrice": 60000},
            "defaultColor": {
                "id": "BLK",
                "vgId": "ABC-BLK",
                "orderable": True,
                "url": "/products/promo-bag/ABC.html?frp=ABC+BLK",
            },
            "colors": [
                {"id": "BLK", "vgId": "ABC-BLK", "orderable": True},
                {"id": "BRN", "vgId": "ABC-BRN", "orderable": True},
                {"id": "NAV", "vgId": "ABC-NAV", "orderable": False},
            ],
            "variantsOnSale": [
                {
                    "id": "ABC-BLK",
                    "price": {
                        "list": {"value": 60000},
                        "sales": {"value": 24000},
                        "promotionalPrice": {"value": 19200},
                        "promotionDiscPercent": 20,
                    },
                }
            ],
        }
        item = _coach_product_to_item(prod, self.target, "https://japan.coachoutlet.com", "2026-12-25 12:00:00")
        self.assertEqual(item.sale_price, 19200)
        self.assertEqual(item.sale_price_str, "¥19,200")
        self.assertEqual(item.original_price_str, "¥60,000")
        self.assertEqual(item.available_colors, 2)
        self.assertEqual(item.total_colors, 3)
        self.assertEqual(item.color_stock_label, "2/3色")
        self.assertIn("額外 20% OFF", item.promo_note)
        self.assertIn("¥24,000", item.promo_note)

    def test_callout_ignores_generic_outlet_price_and_keeps_promo(self) -> None:
        generic = {
            "promoPDP": {
                "promoCallOut": [
                    {"call-out-message": {"content": {"text": "<p><span>OUTLET PRICE</span></p>"}}}
                ]
            }
        }
        self.assertEqual(_extract_promo_callout_text(generic), "")

        promo = {
            "promoPDP": {
                "promoCallOut": [
                    {"call-out-message": {"content": {"text": "<p>カートでさらに<b>20%OFF</b></p>"}}}
                ]
            }
        }
        self.assertEqual(_extract_promo_callout_text(promo), "カートでさらに 20%OFF")

    def test_pdp_helpers_vg_id_and_pricing_info(self) -> None:
        self.assertEqual(
            _extract_vg_id_from_coach_url(
                "https://japan.coachoutlet.com/products/ethan-large-brief/CEF41.html?frp=CEF41+SV%2FBK"
            ),
            "CEF41-SV/BK",
        )
        script = (
            'self.__next_f.push([1,"{\\"pricingInfo\\":[{\\"list\\":{\\"value\\":48400,'
            '\\"currency\\":\\"JPY\\"},\\"promotionalPrice\\":{\\"value\\":15488},'
            '\\"markdownDiscPercent\\":60,\\"promotionDiscPercent\\":20,'
            '\\"sales\\":{\\"value\\":19360,\\"currency\\":\\"JPY\\"}}]}"])'
        )
        reg, promo, note = _extract_pdp_pricing_from_scripts([script])
        self.assertEqual(reg, 48400)
        self.assertEqual(promo, 15488)
        self.assertIn("額外 20% OFF", note)

    def test_sitemap_parsing_and_subpath_filter(self) -> None:
        xml = (
            '<?xml version="1.0" encoding="UTF-8"?>'
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'
            '<url><loc>https://japan.coachoutlet.com/shop/clearance/mens/bags</loc></url>'
            '<url><loc>https://japan.coachoutlet.com/shop/mens/handbags/backpacks</loc></url>'
            '</urlset>'
        )
        locs = _parse_sitemap_locs(xml)
        self.assertEqual(len(locs), 2)
        monitored = {"https://japan.coachoutlet.com/shop/mens/handbags"}
        self.assertTrue(_is_subpath_of_monitored(locs[1].lower(), monitored))
        self.assertFalse(_is_subpath_of_monitored(locs[0].lower(), monitored))

    def test_scrape_coach_api_marks_partial_page_failure_incomplete(self) -> None:
        page = MagicMock()
        page.url = "https://japan.coachoutlet.com/shop/mens/handbags"
        page1 = {
            "ok": True,
            "status": 200,
            "data": {
                "pageData": {
                    "totalPages": 2,
                    "total": 2,
                    "products": [
                        {
                            "name": "Bag 1",
                            "url": "/products/bag-1/A1.html",
                            "prices": {"currentPrice": 20000},
                            "colors": [{"orderable": True}],
                        }
                    ],
                }
            },
        }
        page2 = {"ok": False, "status": 500, "data": None}
        page.evaluate.side_effect = [page1, page2]

        with patch("scraper.human_delay"):
            items, fetched, complete = scrape_coach_api(page, self.target, "2026-12-25 12:00:00")

        self.assertIsNotNone(items)
        self.assertEqual(len(items or []), 1)
        self.assertEqual(fetched, 1)
        self.assertFalse(complete)
        self.assertIn("sz=200", page.evaluate.call_args_list[0].args[1])

    def test_coach_order_level_multi_buy_promo_keeps_base_price(self) -> None:
        prod = {
            "name": "Multi Buy Bag",
            "url": "/products/multi/M1.html?frp=M1+BLK",
            "prices": {"currentPrice": 20000, "regularPrice": 50000},
            "defaultColor": {"id": "BLK", "orderable": True, "url": "/products/multi/M1.html?frp=M1+BLK"},
            "colors": [{"id": "BLK", "orderable": True}],
            "pickedProps": {
                "promotionData": {
                    "orderLevelPromoCallout": ["２点以上購入でさらに２０％OFF"],
                    "promotionalCallouts": [{"name": "Outlet price Badge"}],
                }
            },
        }
        item = _coach_product_to_item(prod, self.target, "https://japan.coachoutlet.com", "2026-12-29 21:00:00")
        self.assertEqual(item.sale_price, 20000)
        self.assertEqual(item.promo_note, "滿2件再20%OFF 約¥16,000")

        announcements = _extract_coach_order_level_promos_from_api(
            {"badgingContentSlots": [], "pageData": {"products": [prod]}},
            "https://japan.coachoutlet.com",
        )
        self.assertEqual(len(announcements), 1)
        self.assertEqual(announcements[0]["discount_pct"], 20)
        self.assertEqual(announcements[0]["min_qty"], 2)


if __name__ == "__main__":
    unittest.main()
