from datetime import timedelta
import unittest
from unittest.mock import MagicMock

from config import ScrapeTarget
from models import Product
from price_tracker import PriceChangeItem, PriceDiffReport
from supabase_uploader import SupabaseUploader
from utils import now_taipei


class SupabaseUploaderTests(unittest.TestCase):
    def test_sync_skips_when_unconfigured(self):
        uploader = SupabaseUploader(supabase_url="", service_role_key="")
        self.assertFalse(uploader.is_configured)
        ok = uploader.sync_run([], PriceDiffReport(is_first_run=True, total_count=0), "mk")
        self.assertFalse(ok)

    def test_sync_upserts_products_deactivates_stale_and_logs_changes(self):
        session = MagicMock()

        get_resp = MagicMock()
        get_resp.json.return_value = [
            {"url_key": "https://www.michaelkorsoutlet.jp/products/bag-1"},
            {"url_key": "https://www.michaelkorsoutlet.jp/products/old-removed"},
        ]
        session.get.return_value = get_resp

        post_resp = MagicMock()
        session.post.return_value = post_resp

        patch_resp = MagicMock()
        session.patch.return_value = patch_resp

        uploader = SupabaseUploader(
            supabase_url="https://demo.supabase.co",
            service_role_key="service-secret",
            session=session,
        )

        products = [
            Product(
                brand="Michael Kors",
                category="Men's Bags",
                name="Bag 1",
                stock_status="有庫存",
                sale_price_str="¥15,000",
                sale_price=15000,
                original_price_str="¥30,000",
                url="https://www.michaelkorsoutlet.jp/products/bag-1?variant=1",
                updated_at="2026-12-13 09:00:00",
                price_change="降價 -¥5,000 (-25.0%)",
                image_url="https://cdn.example.com/bag-1.jpg",
            )
        ]
        report = PriceDiffReport(
            is_first_run=False,
            total_count=1,
            price_drops=[
                PriceChangeItem(
                    brand="Michael Kors",
                    category="Men's Bags",
                    name="Bag 1",
                    url="https://www.michaelkorsoutlet.jp/products/bag-1",
                    old_price=20000,
                    new_price=15000,
                    new_price_str="¥15,000",
                    original_price_str="¥30,000",
                    change_type="drop",
                    diff_amount=5000,
                    diff_percent=25.0,
                )
            ],
        )

        ok = uploader.sync_run(products, report, "mk")
        self.assertTrue(ok)
        self.assertEqual(session.get.call_count, 1)
        self.assertEqual(session.post.call_count, 2)
        self.assertEqual(session.patch.call_count, 1)
        self.assertEqual(session.delete.call_count, 1)

        delete_call = session.delete.call_args_list[0]
        self.assertIn("jp_outlet_price_changes", delete_call.args[0])
        self.assertTrue(delete_call.kwargs["params"]["recorded_at"].startswith("lt."))

        products_call = session.post.call_args_list[0]
        self.assertIn("jp_outlet_products", products_call.args[0])
        self.assertEqual(
            products_call.kwargs["json"][0]["url_key"],
            "https://www.michaelkorsoutlet.jp/products/bag-1",
        )
        self.assertEqual(
            products_call.kwargs["json"][0]["image_url"],
            "https://cdn.example.com/bag-1.jpg",
        )

        patch_call = session.patch.call_args_list[0]
        self.assertIn("old-removed", patch_call.kwargs["params"]["url_key"])
        self.assertEqual(patch_call.kwargs["json"], {"is_active": False})

        changes_call = session.post.call_args_list[1]
        self.assertIn("jp_outlet_price_changes", changes_call.args[0])
        self.assertEqual(
            changes_call.kwargs["json"][0]["image_url"],
            "https://cdn.example.com/bag-1.jpg",
        )

    def test_deactivate_stale_products_uses_small_chunks(self):
        session = MagicMock()
        uploader = SupabaseUploader(
            supabase_url="https://demo.supabase.co",
            service_role_key="service-secret",
            session=session,
        )
        stale = [f"https://example.com/products/item-{i}" for i in range(32)]
        uploader._deactivate_stale_products(session, stale)
        self.assertEqual(session.patch.call_count, 3)

    def test_fetch_active_keys_paginates_beyond_1000_rows(self):
        session = MagicMock()
        page1 = MagicMock()
        page1.json.return_value = [{"url_key": f"https://example.com/p/{i}"} for i in range(1000)]
        page2 = MagicMock()
        page2.json.return_value = [{"url_key": "https://example.com/p/1000"}]
        session.get.side_effect = [page1, page2]

        uploader = SupabaseUploader(
            supabase_url="https://demo.supabase.co",
            service_role_key="service-secret",
            session=session,
        )
        keys = uploader._fetch_active_keys(session, "Coach")
        self.assertEqual(len(keys), 1001)
        self.assertEqual(session.get.call_count, 2)
        self.assertEqual(session.get.call_args_list[0].kwargs["params"]["offset"], "0")
        self.assertEqual(session.get.call_args_list[1].kwargs["params"]["offset"], "1000")

    def test_skips_deactivation_for_incomplete_targets_and_failed_watched_keys(self):
        session = MagicMock()
        get_resp = MagicMock()
        get_resp.json.return_value = [
            {"url_key": "https://japan.coachoutlet.com/products/bag-1", "category": "Men's Handbags"},
            {"url_key": "https://japan.coachoutlet.com/products/wallet-1", "category": "Men's Wallets"},
            {"url_key": "https://japan.coachoutlet.com/products/watched-1", "category": "關注商品直抓"},
            {"url_key": "https://japan.coachoutlet.com/products/old-bag", "category": "Men's Handbags"},
        ]
        session.get.return_value = get_resp
        session.post.return_value = MagicMock(status_code=201)
        session.patch.return_value = MagicMock(status_code=204)

        uploader = SupabaseUploader("https://demo.supabase.co", "service-secret", session=session)
        incomplete = [ScrapeTarget("Coach", "Men's Wallets", "https://japan.coachoutlet.com/shop/mens/wallets", "coach")]
        products = [
            Product(
                brand="Coach",
                category="Men's Handbags",
                name="Bag 1",
                stock_status="有庫存",
                sale_price_str="¥20,000",
                sale_price=20000,
                original_price_str="",
                url="https://japan.coachoutlet.com/products/bag-1",
                updated_at="2026-12-25 12:00:00",
            )
        ]
        uploader.sync_run(
            products,
            PriceDiffReport(is_first_run=False, total_count=1),
            "coach",
            incomplete_targets=incomplete,
            failed_watched_keys={"https://japan.coachoutlet.com/products/watched-1"},
        )
        self.assertEqual(session.patch.call_count, 1)
        patched_param = session.patch.call_args_list[0].kwargs["params"]["url_key"]
        self.assertIn("old-bag", patched_param)
        self.assertNotIn("wallet-1", patched_param)
        self.assertNotIn("watched-1", patched_param)

    def test_safety_breaker_blocks_mass_deactivation(self):
        session = MagicMock()
        get_resp = MagicMock()
        get_resp.json.return_value = [
            {"url_key": f"https://www.michaelkorsoutlet.jp/products/p-{i}", "category": "Men's Bags"}
            for i in range(10)
        ]
        session.get.return_value = get_resp
        session.post.return_value = MagicMock(status_code=201)

        uploader = SupabaseUploader("https://demo.supabase.co", "service-secret", session=session)
        products = [
            Product(
                brand="Michael Kors",
                category="Men's Bags",
                name="P0",
                stock_status="有庫存",
                sale_price_str="¥10,000",
                sale_price=10000,
                original_price_str="",
                url="https://www.michaelkorsoutlet.jp/products/p-0",
                updated_at="2026-12-25 12:00:00",
            )
        ]
        uploader.sync_run(products, PriceDiffReport(is_first_run=False, total_count=1), "mk")
        self.assertEqual(session.patch.call_count, 0)
        self.assertIn("9/10", uploader.last_deactivation_warning)

    def test_upsert_falls_back_when_optional_columns_missing(self):
        session = MagicMock()
        get_resp = MagicMock()
        get_resp.json.return_value = []
        session.get.return_value = get_resp

        missing_col_resp = MagicMock()
        missing_col_resp.status_code = 400
        missing_col_resp.text = '{"code":"PGRST204","message":"Could not find the \'available_colors\' column"}'
        ok_resp = MagicMock()
        ok_resp.status_code = 201
        session.post.side_effect = [missing_col_resp, ok_resp]

        uploader = SupabaseUploader("https://demo.supabase.co", "service-secret", session=session)
        products = [
            Product(
                brand="Coach",
                category="Men's Handbags",
                name="Bag 1",
                stock_status="有庫存",
                sale_price_str="¥20,000",
                sale_price=20000,
                original_price_str="",
                url="https://japan.coachoutlet.com/products/bag-1",
                updated_at="2026-12-25 12:00:00",
                available_colors=2,
                total_colors=3,
                promo_note="額外 20% OFF",
            )
        ]
        ok = uploader.sync_run(products, PriceDiffReport(is_first_run=False, total_count=1), "coach")
        self.assertTrue(ok)
        self.assertEqual(session.post.call_count, 2)
        retry_row = session.post.call_args_list[1].kwargs["json"][0]
        self.assertNotIn("available_colors", retry_row)
        self.assertNotIn("total_colors", retry_row)
        self.assertNotIn("promo_note", retry_row)

    def test_load_price_history_and_latest_synced_at(self):
        recent = (now_taipei() - timedelta(days=1)).strftime("%Y-%m-%d %H:%M:%S")
        old = (now_taipei() - timedelta(days=30)).strftime("%Y-%m-%d %H:%M:%S")
        session = MagicMock()
        resp = MagicMock()
        resp.json.return_value = [
            {
                "url_key": "https://japan.coachoutlet.com/products/a",
                "brand": "Coach",
                "category": "Men's Handbags",
                "name": "A",
                "stock_status": "有庫存",
                "sale_price": 20000,
                "sale_price_str": "¥20,000",
                "original_price_str": "",
                "is_active": True,
                "updated_at": old,
                "synced_at": "2026-12-25T04:00:00+00:00",
            },
            {
                "url_key": "https://japan.coachoutlet.com/products/b",
                "brand": "Coach",
                "category": "Men's Handbags",
                "name": "B",
                "stock_status": "缺貨",
                "sale_price": 15000,
                "sale_price_str": "¥15,000",
                "original_price_str": "",
                "is_active": False,
                "updated_at": recent,
            },
            {
                "url_key": "https://japan.coachoutlet.com/products/c",
                "brand": "Coach",
                "category": "Men's Handbags",
                "name": "C",
                "stock_status": "缺貨",
                "sale_price": 10000,
                "sale_price_str": "¥10,000",
                "original_price_str": "",
                "is_active": False,
                "updated_at": old,
            },
        ]
        session.get.return_value = resp
        uploader = SupabaseUploader("https://demo.supabase.co", "service-secret", session=session)

        hist = uploader.load_price_history("coach", retention_days=14)
        self.assertIsNotNone(hist)
        assert hist is not None
        self.assertIn("https://japan.coachoutlet.com/products/a", hist)
        self.assertIn("https://japan.coachoutlet.com/products/b", hist)
        self.assertNotIn("https://japan.coachoutlet.com/products/c", hist)

        latest = uploader.get_brand_latest_synced_at("coach")
        self.assertIsNotNone(latest)
        assert latest is not None
        self.assertEqual(latest.hour, 12)

    def test_sync_promo_announcements_and_load_existing_promo_notes(self):
        session = MagicMock()
        post_resp = MagicMock()
        session.post.return_value = post_resp
        get_resp = MagicMock()
        get_resp.json.return_value = [
            {"url_key": "https://www.michaelkorsoutlet.jp/products/a", "promo_note": "購物車再15%OFF 約¥8,500"},
            {"url_key": "https://www.michaelkorsoutlet.jp/products/b", "promo_note": ""},
        ]
        session.get.return_value = get_resp

        uploader = SupabaseUploader("https://demo.supabase.co", "service-secret", session=session)
        ok = uploader.sync_promo_announcements("mk", [{"title": "線上限定品：購物車再 15% OFF"}])
        self.assertTrue(ok)
        call = session.post.call_args_list[0]
        self.assertIn("jp_app_settings", call.args[0])
        self.assertEqual(call.kwargs["params"]["on_conflict"], "key")
        self.assertEqual(call.kwargs["json"]["key"], "outlet_promos_mk")
        self.assertEqual(len(call.kwargs["json"]["value"]["announcements"]), 1)

        notes = uploader.load_existing_promo_notes("mk")
        self.assertEqual(notes, {"https://www.michaelkorsoutlet.jp/products/a": "購物車再15%OFF 約¥8,500"})


if __name__ == "__main__":
    unittest.main()
