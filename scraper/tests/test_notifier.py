import unittest

from config import ScrapeTarget, WatchItem
from models import Product
from notifier import DISCORD_MAX_LEN, _chunk_lines, _match_watch_item, build_discord_messages
from price_tracker import PriceDiffReport


class NotifierTests(unittest.TestCase):
    def test_chunk_lines_splits_oversized_single_line(self):
        huge = "A" * 4500
        chunks = _chunk_lines([huge, "tail"], DISCORD_MAX_LEN)
        self.assertTrue(all(len(c) <= DISCORD_MAX_LEN for c in chunks))
        self.assertEqual("".join(chunks).replace("\n", ""), huge + "tail")

    def test_match_watch_item_url_and_keyword(self):
        p = Product(
            brand="Coach",
            category="Men's Handbags",
            name="コルトン クロスボディ バッグ",
            stock_status="有庫存",
            sale_price_str="¥29,040",
            sale_price=29040,
            original_price_str="¥48,400",
            url="https://japan.coachoutlet.com/products/colton-crossbody-bag-25/CES86.html?frp=CES86+SV%2FBK",
            updated_at="2026-12-13 09:00:00",
        )
        matched_url = _match_watch_item(
            WatchItem("Colton", "https://japan.coachoutlet.com/products/colton-crossbody-bag-25/CES86.html"),
            [p],
        )
        matched_kw = _match_watch_item(WatchItem("Colton KW", "コルトン"), [p])
        self.assertEqual(len(matched_url), 1)
        self.assertEqual(len(matched_kw), 1)

    def test_build_discord_messages_under_limit(self):
        p = Product(
            brand="Michael Kors",
            category="Men's Bags",
            name="COOPER",
            stock_status="有庫存",
            sale_price_str="¥16,500",
            sale_price=16500,
            original_price_str="¥55,000",
            url="https://www.michaelkorsoutlet.jp/products/1",
            updated_at="2026-12-13 09:00:00",
        )
        report = PriceDiffReport(is_first_run=True, total_count=1)
        msgs = build_discord_messages([p], report, title_label="Michael Kors")
        self.assertEqual(len(msgs), 1)
        self.assertLessEqual(len(msgs[0]), DISCORD_MAX_LEN)

    def test_build_messages_includes_incomplete_safety_and_color_promo(self):
        p = Product(
            brand="Coach",
            category="Men's Handbags",
            name="Colton",
            stock_status="有庫存",
            sale_price_str="¥19,360",
            sale_price=19360,
            original_price_str="¥48,400",
            url="https://japan.coachoutlet.com/products/colton/CFR57.html",
            updated_at="2026-12-25 12:00:00",
            available_colors=2,
            total_colors=3,
            promo_note="額外 20% OFF",
        )
        incomplete = [ScrapeTarget("Coach", "Men's Wallets", "https://japan.coachoutlet.com/shop/mens/wallets", "coach")]
        msgs = build_discord_messages(
            [p],
            PriceDiffReport(is_first_run=False, total_count=1),
            watchlist=[WatchItem("Colton", "colton")],
            incomplete_targets=incomplete,
            deactivation_warning="Coach 待下架 10/10 筆",
        )
        joined = "\n".join(msgs)
        self.assertIn("[2/3色]", joined)
        self.assertIn("額外 20% OFF", joined)
        self.assertIn("僅抓到部分分頁", joined)
        self.assertIn("下架安全閥已觸發", joined)


if __name__ == "__main__":
    unittest.main()
