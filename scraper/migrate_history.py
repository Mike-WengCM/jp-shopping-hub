"""一次性工具：把舊版單一 price_history.json 依品牌拆成 price_history_mk.json / price_history_coach.json。

用法：python migrate_history.py [舊檔路徑，預設 price_history.json]
已存在的新檔案不會被覆蓋。
"""

import json
import sys
from pathlib import Path

from config import BRAND_DOMAINS, PRICE_HISTORY_FILES

src = Path(sys.argv[1] if len(sys.argv) > 1 else "price_history.json")
data = json.loads(src.read_text(encoding="utf-8"))
for key, dest in PRICE_HISTORY_FILES.items():
    part = {u: v for u, v in data.items() if BRAND_DOMAINS[key] in u}
    if dest.exists():
        print(f"略過 {dest.name}（已存在）")
        continue
    dest.write_text(json.dumps(part, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"已寫入 {dest.name}：{len(part)} 筆")
