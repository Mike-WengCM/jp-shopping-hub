const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const IMAGE_FETCH_TIMEOUT_MS = 7000;
const GEMINI_TIMEOUT_MS = 18_000;
const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";
const ALLOWED_MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/heic",
  "image/heif",
  "image/gif",
]);

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" },
  });
}

function isBlockedHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().trim().replace(/\.+$/, "");
  if (!lower || lower === "localhost" || lower.endsWith(".local") || lower.endsWith(".internal")) {
    return true;
  }
  if (lower.startsWith("[") || lower.includes(":")) return true;
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(lower);
  if (ipv4Match) {
    const [a, b, c] = [Number(ipv4Match[1]), Number(ipv4Match[2]), Number(ipv4Match[3])];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a === 169 && b === 254) return true; // link-local
    if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // IETF / TEST-NET-1
    if (a === 192 && b === 168) return true; // RFC1918
    if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
    if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
    if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
    if (a >= 224) return true; // multicast & reserved
  }
  return false;
}

function normalizeMimeType(raw: string): string {
  const lower = String(raw || "").split(";")[0].trim().toLowerCase();
  if (lower === "image/jpg") return "image/jpeg";
  return lower;
}

function arrayBufferToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

async function readBytesWithLimit(resp: Response, maxBytes: number): Promise<Uint8Array | null> {
  if (!resp.body) {
    const buf = await resp.arrayBuffer();
    if (buf.byteLength === 0 || buf.byteLength > maxBytes) return null;
    return new Uint8Array(buf);
  }
  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done || !value) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  if (total === 0) return null;
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

async function fetchImageFromUrl(
  rawUrl: string
): Promise<{ base64: string; mimeType: string } | { errorCode: string; message: string }> {
  let current: URL;
  try {
    current = new URL(rawUrl);
  } catch {
    return { errorCode: "invalid_image_url", message: "圖片網址格式不正確" };
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), IMAGE_FETCH_TIMEOUT_MS);

  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      if (!["http:", "https:"].includes(current.protocol) || isBlockedHostname(current.hostname)) {
        return { errorCode: "blocked_image_url", message: "不允許存取此圖片網址" };
      }
      const resp = await fetch(current.toString(), {
        signal: controller.signal,
        redirect: "manual",
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
          "Accept": "image/webp,image/png,image/jpeg,image/*;q=0.8",
        },
      });
      if (resp.status >= 300 && resp.status < 400) {
        const loc = resp.headers.get("location");
        await resp.body?.cancel().catch(() => {});
        if (!loc) {
          return { errorCode: "image_fetch_failed", message: "無法下載該圖片網址" };
        }
        current = new URL(loc, current);
        continue;
      }
      if (!resp.ok) {
        await resp.body?.cancel().catch(() => {});
        return { errorCode: "image_fetch_failed", message: "圖片網址無法下載" };
      }
      const mimeType = normalizeMimeType(resp.headers.get("content-type") ?? "");
      if (!ALLOWED_MIME_TYPES.has(mimeType)) {
        await resp.body?.cancel().catch(() => {});
        return { errorCode: "unsupported_mime", message: "該網址不是支援的圖片格式" };
      }
      const bytes = await readBytesWithLimit(resp, MAX_IMAGE_BYTES);
      if (!bytes) {
        return { errorCode: "image_too_large", message: "圖片過大或內容為空" };
      }
      return { base64: arrayBufferToBase64(bytes), mimeType };
    }
    return { errorCode: "image_fetch_failed", message: "圖片網址重導向次數過多" };
  } catch {
    return { errorCode: "image_fetch_failed", message: "下載圖片網址逾時或失敗" };
  } finally {
    clearTimeout(timeoutId);
  }
}

async function verifySupabaseUser(
  supabaseUrl: string,
  supabaseAnonKey: string,
  authHeader: string
): Promise<boolean> {
  try {
    const resp = await fetch(`${supabaseUrl.replace(/\/+$/, "")}/auth/v1/user`, {
      method: "GET",
      headers: {
        apikey: supabaseAnonKey,
        Authorization: authHeader,
      },
    });
    if (!resp.ok) {
      await resp.body?.cancel().catch(() => {});
      return false;
    }
    const user = (await resp.json()) as { id?: string } | null;
    return Boolean(user?.id);
  } catch {
    return false;
  }
}

function sanitizeCategories(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const cleaned = String(item ?? "").trim().slice(0, 40);
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
    if (out.length >= 30) break;
  }
  return out;
}

function sanitizeBase64Payload(raw: string): string {
  const trimmed = String(raw || "").trim();
  const dataUrlMatch = /^data:[^;]+;base64,(.+)$/is.exec(trimmed);
  return (dataUrlMatch ? dataUrlMatch[1] : trimmed).replace(/\s+/g, "");
}

function extractInteractionOutputText(payload: Record<string, unknown>): string {
  if (typeof payload.output_text === "string" && payload.output_text.trim()) {
    return payload.output_text.trim();
  }
  const steps = payload.steps;
  if (Array.isArray(steps)) {
    const chunks: string[] = [];
    for (let i = steps.length - 1; i >= 0; i -= 1) {
      const step = steps[i] as Record<string, unknown> | null;
      if (!step || step.type !== "model_output") {
        if (chunks.length > 0) break;
        continue;
      }
      const content = step.content;
      if (!Array.isArray(content)) continue;
      const stepTexts: string[] = [];
      for (const item of content) {
        if (item && typeof item === "object" && (item as Record<string, unknown>).type === "text") {
          const text = String((item as Record<string, unknown>).text ?? "");
          if (text) stepTexts.push(text);
        }
      }
      if (stepTexts.length > 0) chunks.unshift(...stepTexts);
    }
    if (chunks.length > 0) return chunks.join("").trim();
  }
  return "";
}

function parseJsonResult(rawText: string): Record<string, unknown> | null {
  const cleaned = rawText.trim();
  if (!cleaned) return null;
  try {
    const parsed = JSON.parse(cleaned);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(cleaned);
    if (fenced) {
      try {
        const parsed = JSON.parse(fenced[1].trim());
        return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
      } catch {
        return null;
      }
    }
    return null;
  }
}

function normalizePriceJpy(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const num = typeof raw === "number" ? raw : Number(String(raw).replace(/[,¥円\s]/g, ""));
  if (!Number.isFinite(num)) return null;
  const rounded = Math.round(num);
  if (rounded <= 0 || rounded > 10_000_000) return null;
  return rounded;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return jsonResponse({ ok: false, error_code: "method_not_allowed", message: "Method not allowed" }, 405);
  }

  const authHeader = req.headers.get("Authorization") ?? "";
  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  if (!authHeader || !supabaseUrl || !supabaseAnonKey) {
    return jsonResponse({ ok: false, error_code: "unauthorized", message: "Unauthorized" }, 401);
  }

  const isAuthenticated = await verifySupabaseUser(supabaseUrl, supabaseAnonKey, authHeader);
  if (!isAuthenticated) {
    return jsonResponse({ ok: false, error_code: "unauthorized", message: "Unauthorized" }, 401);
  }

  const geminiApiKey = (Deno.env.get("GEMINI_API_KEY") ?? "").trim();
  if (!geminiApiKey) {
    return jsonResponse({
      ok: false,
      error_code: "not_configured",
      message: "尚未設定 GEMINI_API_KEY，略過圖片 AI 辨識",
    });
  }

  const geminiModel = (Deno.env.get("GEMINI_MODEL") ?? "").trim() || DEFAULT_GEMINI_MODEL;

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse({ ok: false, error_code: "invalid_json", message: "Invalid JSON body" }, 400);
  }

  const categories = sanitizeCategories(body?.categories);
  const rawBase64 = typeof body?.image_base64 === "string" ? body.image_base64 : "";
  const rawMime = typeof body?.mime_type === "string" ? body.mime_type : "";
  const rawImageUrl = typeof body?.image_url === "string" ? body.image_url.trim() : "";

  let imageBase64 = "";
  let mimeType = "";

  if (rawBase64) {
    imageBase64 = sanitizeBase64Payload(rawBase64);
    mimeType = normalizeMimeType(rawMime || "image/webp");
    if (!ALLOWED_MIME_TYPES.has(mimeType)) {
      return jsonResponse({ ok: false, error_code: "unsupported_mime", message: "不支援的圖片格式" });
    }
    const approxBytes = Math.floor((imageBase64.length * 3) / 4);
    if (!imageBase64 || approxBytes > MAX_IMAGE_BYTES) {
      return jsonResponse({ ok: false, error_code: "image_too_large", message: "圖片過大，無法進行 AI 辨識" });
    }
  } else if (rawImageUrl) {
    const fetched = await fetchImageFromUrl(rawImageUrl);
    if ("errorCode" in fetched) {
      return jsonResponse({ ok: false, error_code: fetched.errorCode, message: fetched.message });
    }
    imageBase64 = fetched.base64;
    mimeType = fetched.mimeType;
  } else {
    return jsonResponse({ ok: false, error_code: "missing_image", message: "未提供圖片資料" });
  }

  const categorySchema =
    categories.length > 0
      ? {
          type: "string",
          enum: [...categories, ""],
          description: "從允許的分類清單中挑選出最適合的一項；若完全無法判斷則回傳空字串。",
        }
      : {
          type: "string",
          description: "商品分類，無法判斷則回傳空字串。",
        };

  const responseSchema = {
    type: "object",
    properties: {
      title: {
        type: "string",
        description: "台灣習慣的繁體中文簡潔商品名稱＋關鍵規格/容量/錠數（例如：EVE A錠 止痛藥 60錠）。無法辨識則回傳空字串。",
      },
      category: categorySchema,
      price_jpy: {
        type: ["integer", "null"],
        description: "只有當圖片中明確出現日幣價格（¥ / 円 / 税込 / 税抜）時才填寫整數金額；若圖中無明確日幣標價、或只有台幣/美金/其他幣別，請務必填 null，絕對不要猜測市價。",
      },
      note: {
        type: "string",
        description: "精簡實用的找貨備註（例如日文原名關鍵字、色號、尺寸、口味、建議購買店家如唐吉訶德/松本清，若同時看到多個價格或含稅/未稅差異也可簡註）。無額外資訊則回傳空字串。",
      },
    },
    required: ["title", "category", "price_jpy", "note"],
  };

  const systemInstruction = [
    "你是日本旅遊購物清單的圖片辨識助手，會收到商品包裝照、店內價牌、日本網購截圖、或 IG/Threads/Dcard 推薦截圖。",
    "請辨識出「最主要的一個目標商品」，並以繁體中文（台灣用語）輸出精簡且可直接存入購物清單的 JSON。",
    "規則：",
    "1. title：盡量包含品牌/品名＋關鍵規格（容量、錠數、入數、尺寸），不要包含社群貼文的廢話或表情符號；若是日文商品，翻成台灣常見叫法（例如「アリナミンEXプラス」→「合利他命 EX PLUS」），可保留英文型號。",
    "2. category：必須完全符合提供的分類清單；若沒有適合的或無法判斷則留空字串。",
    "3. price_jpy：嚴格遵守「有看到明確日幣價格才填」，優先採用含稅（税込）單價；圖片沒有明確日幣數字時一律回傳 null，絕對不可自行估算。",
    "4. note：補充在店裡找貨有幫助的資訊（日文原名、色號、尺寸、限定口味、截圖提到的店名等），保持精簡（建議 60 字內），不要重複 title 已寫完的內容。",
    "5. 若圖片完全與商品無關或模糊到無法辨識，title 與 note 回傳空字串、price_jpy 回傳 null。",
  ].join("\n");

  const promptText =
    categories.length > 0
      ? `請辨識這張圖片中的日本購物目標商品，並依規定格式補齊欄位。\n可用分類清單：${categories.join("、")}`
      : "請辨識這張圖片中的日本購物目標商品，並依規定格式補齊欄位。";

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), GEMINI_TIMEOUT_MS);

  try {
    const resp = await fetch("https://generativelanguage.googleapis.com/v1beta/interactions", {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": geminiApiKey,
        "Api-Revision": "2026-05-20",
      },
      body: JSON.stringify({
        model: geminiModel,
        store: false,
        system_instruction: systemInstruction,
        input: [
          { type: "text", text: promptText },
          {
            type: "image",
            data: imageBase64,
            mime_type: mimeType,
          },
        ],
        response_format: {
          type: "text",
          mime_type: "application/json",
          schema: responseSchema,
        },
      }),
    });

    if (resp.status === 429) {
      await resp.body?.cancel().catch(() => {});
      return jsonResponse({
        ok: false,
        error_code: "quota_exceeded",
        message: "AI 辨識額度暫時已達上限，請稍後再試或手動輸入",
      });
    }

    if (!resp.ok) {
      await resp.body?.cancel().catch(() => {});
      return jsonResponse({
        ok: false,
        error_code: "gemini_error",
        http_status: resp.status,
        message: `AI 辨識服務暫時無法使用（HTTP ${resp.status}）`,
      });
    }

    const resultPayload = (await resp.json()) as Record<string, unknown>;
    const rawOutputText = extractInteractionOutputText(resultPayload);
    const parsed = parseJsonResult(rawOutputText);
    if (!parsed) {
      return jsonResponse({
        ok: false,
        error_code: "parse_error",
        message: "未能解析 AI 辨識結果，請重試或手動填寫",
      });
    }

    const title = String(parsed.title ?? "").trim().slice(0, 100);
    const rawCat = String(parsed.category ?? "").trim();
    const category = categories.length === 0 || categories.includes(rawCat) ? rawCat : "";
    const priceJpy = normalizePriceJpy(parsed.price_jpy);
    const note = String(parsed.note ?? "").trim().slice(0, 160);

    return jsonResponse({
      ok: Boolean(title || category || priceJpy !== null || note),
      title,
      category,
      price_jpy: priceJpy,
      note,
      model: geminiModel,
    });
  } catch (err) {
    const isAbort = err instanceof Error && err.name === "AbortError";
    return jsonResponse({
      ok: false,
      error_code: isAbort ? "timeout" : "network_error",
      message: isAbort ? "AI 辨識逾時，可點擊「AI 辨識」重試" : "連線 AI 辨識服務失敗",
    });
  } finally {
    clearTimeout(timeoutId);
  }
});
