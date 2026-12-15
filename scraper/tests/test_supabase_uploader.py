import unittest
from unittest.mock import MagicMock

from models import Product
from price_tracker import PriceChangeItem, PriceDiffReport
from supabase_uploader import SupabaseUploader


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


if __name__ == "__main__":
    unittest.main()
