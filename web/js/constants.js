export const DEFAULT_CATEGORIES = [
  "藥妝",
  "唐吉訶德",
  "零食超商",
  "電器",
  "伴手禮",
  "Outlet/服飾",
  "其他",
];

export const OUTLET_TYPES = [
  "後背包",
  "斜背包 / 胸包",
  "托特包",
  "公事包 / 電腦包",
  "旅行袋 / 行李",
  "皮夾 / 零錢包",
  "卡夾 / 鑰匙包",
  "手拿包 / 收納包",
  "其他包款",
];

export const OUTLET_TYPE_ALIASES = {
  "後背包": "後背包 背包 雙肩包 backpack",
  "斜背包 / 胸包": "斜背包 側背包 肩背包 胸包 腰包 郵差包 相機包 crossbody sling shoulder",
  "托特包": "托特包 手提包 tote",
  "公事包 / 電腦包": "公事包 電腦包 商務包 筆電包 brief",
  "旅行袋 / 行李": "旅行袋 行李袋 行李箱 登機箱 波士頓包 duffle",
  "皮夾 / 零錢包": "皮夾 錢包 短夾 長夾 中夾 零錢包 wallet",
  "卡夾 / 鑰匙包": "卡夾 卡片夾 名片夾 證件套 鑰匙包 鑰匙圈 card key",
  "手拿包 / 收納包": "手拿包 收納包 化妝包 pouch clutch",
  "其他包款": "包包 手提包 其他包款 bag",
};

export const DEFAULT_SETTINGS = {
  jpy_rate: 0.215,
  active_trip: "2026 日本行",
  owners: ["我", "旅伴"],
  categories: [...DEFAULT_CATEGORIES],
};

export const THEME_KEY = "jp_shop_theme";

export function classifyOutletType(prod) {
  const name = String(prod?.name || "").toLowerCase();
  const cat = String(prod?.category || "").toLowerCase();
  if (/バックパック|リュック|backpack/.test(name)) return "後背包";
  if (/クロスボディ|ショルダー|メッセンジャー|スリング|ボディバッグ|ウエスト|ベルト\s*バッグ|ヒップバッグ|フライト|カメラバッグ|リポーター|サドル|クレセント|ホーボー|パック|crossbody|sling|shoulder/.test(name)) {
    return "斜背包 / 胸包";
  }
  if (/トート|tote/.test(name)) return "托特包";
  if (/ブリーフ|ビジネス\s*バッグ|ポートフォリオ|ラップトップ|コミューター|brief/.test(name)) {
    return "公事包 / 電腦包";
  }
  if (/ダッフル|ウィークエンダー|ボストン|キャリー\s*オン|キャリー\s*ケース|スーツケース|トラベル\s*(?:バッグ|ダッフル)|duffle/.test(name)) {
    return "旅行袋 / 行李";
  }
  if (/ビジネス\s*カード/.test(name)) return "卡夾 / 鑰匙包";
  if (/ウォレット|財布|ビルフォールド|ビルフォード|マネー\s*クリップ|コイン|wallet/.test(name)) {
    return "皮夾 / 零錢包";
  }
  if (/カード\s*ケース|カード|パス\s*ケース|ランヤード|キー\s*ケース|キー\s*ホルダー|キー\s*リング|名刺|card|key/.test(name)) {
    return "卡夾 / 鑰匙包";
  }
  if (/ポーチ|クラッチ|ドキュメント|オーガナイザー|pouch|clutch/.test(name)) {
    return "手拿包 / 收納包";
  }
  if (cat.includes("slg") || cat.includes("wallet")) return "皮夾 / 零錢包";
  return "其他包款";
}

export function parseTagInput(raw) {
  const parts = String(raw || "")
    .split(/[,，、;；]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return [...new Set(parts)];
}

export function normalizeTagList(input, fallback) {
  let list = [];
  if (Array.isArray(input)) {
    list = input.flatMap((entry) => parseTagInput(entry));
  } else if (typeof input === "string") {
    list = parseTagInput(input);
  }
  const deduped = [...new Set(list)];
  return deduped.length ? deduped : [...fallback];
}
