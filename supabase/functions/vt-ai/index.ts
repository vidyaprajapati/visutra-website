// VISUTRA — AI helper (Google Gemini). Deploy name: vt-ai (verify_jwt = true).
// Secrets: GEMINI_API_KEY (required), GEMINI_MODEL (optional, default gemini-3.1-flash-lite), VT_AI_DAILY_LIMIT (optional, default 30).
import { createClient } from "jsr:@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const PROMPTS: Record<string, string> = {
  bill: `You read a supplier purchase bill / invoice photo from India. Return ONLY JSON:
{"supplierName":string,"supplierGstin":string,"invoiceNo":string,"date":"YYYY-MM-DD" or "","items":[{"name":string,"qty":number,"unit":string,"rate":number,"gstRate":number,"hsn":string}],"total":number}
Rules: rate = price per unit as printed (before or after GST exactly as printed); gstRate is the GST percent for that line (0 if unknown); numbers must be plain numbers; use "" or 0 when a value is not visible; never invent items.`,
  product: `You look at ONE product photo for an Indian home-appliance-cover / textile / packaging business. Return ONLY JSON:
{"product":string,"variant":string,"description":string,"colour":string,"size":string,"unit":string}
Rules: product = short generic name (e.g. "Washing Machine Cover"); variant = size/colour/type that tells this SKU apart (e.g. "Top load 7 kg - Blue"); description = one or two plain sentences a supplier must know (material, size, colour, print); unit = one of PCS, KG, MTR, ROLL, SET, BOX; use "" when unknown; never invent sizes that are not visible or printed.`,
};

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  try {
    const url = Deno.env.get("SUPABASE_URL")!, anon = Deno.env.get("SUPABASE_ANON_KEY")!, svc = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const auth = req.headers.get("Authorization") || "";
    const userClient = createClient(url, anon, { global: { headers: { Authorization: auth } } });
    const { data: u, error: ue } = await userClient.auth.getUser();
    if (ue || !u?.user) return json({ error: "Please log in again." }, 401);

    const key = Deno.env.get("GEMINI_API_KEY");
    if (!key) return json({ error: "AI is not set up yet (GEMINI_API_KEY missing)." }, 503);

    const body = await req.json();
    const task = String(body.task || ""), mime = String(body.mime || "image/jpeg"), image = String(body.image || "");
    if (!PROMPTS[task]) return json({ error: "Unknown task." }, 400);
    if (!/^image\/(jpeg|png|webp)$/.test(mime)) return json({ error: "Only JPEG, PNG or WebP images." }, 400);
    if (!image || image.length > 6_000_000) return json({ error: "Image missing or too large." }, 400);

    const limit = parseInt(Deno.env.get("VT_AI_DAILY_LIMIT") || "30", 10);
    const admin = createClient(url, svc);
    const { data: used, error: be } = await admin.rpc("vt_ai_bump", { p_uid: u.user.id, p_limit: limit });
    if (be) return json({ error: "Usage counter not ready (run supabase/ai-usage.sql)." }, 500);
    if (used === -1) return json({ error: `Daily AI limit reached (${limit}). Try again tomorrow.` }, 429);

    const model = Deno.env.get("GEMINI_MODEL") || "gemini-3.1-flash-lite";
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        contents: [{ parts: [{ text: PROMPTS[task] }, { inline_data: { mime_type: mime, data: image } }] }],
        generationConfig: { temperature: 0.1, responseMimeType: "application/json" },
      }),
    });
    if (!r.ok) {
      const t = await r.text();
      return json({ error: r.status === 429 ? "AI is busy (free limit). Try again in a minute." : "AI error " + r.status, detail: t.slice(0, 300) }, 502);
    }
    const g = await r.json();
    const text = g?.candidates?.[0]?.content?.parts?.map((p: { text?: string }) => p.text || "").join("") || "";
    let out: unknown;
    try { out = JSON.parse(text.replace(/^```json|```$/g, "").trim()); } catch { return json({ error: "AI answer could not be read. Try a clearer photo." }, 502); }
    return json({ ok: true, task, data: out, usedToday: used, limit });
  } catch (e) {
    return json({ error: String((e as Error).message || e) }, 500);
  }
});
