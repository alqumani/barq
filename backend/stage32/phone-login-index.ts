// phone-login — Edge Function (DRAFT — البند 2، تصميم §2.3 من خطة Phase 1A.2)
// لا تُنشر قبل اعتماد المالك لتنفيذ البند 2 وقبل إثباتات «تحقق قبل النشر» (§2.3).
//
// قواعد ملزمة مطبقة هنا:
// - POST فقط، CORS على نطاق التطبيق.
// - تطبيع الرقم بنفس قاعدة email_for_phone حرفياً (أرقام فقط ثم مفتاح 962…)
//   قبل التقييد، حتى لا تُتجاوز السقوف بصيغ مختلفة.
// - الفحص والتسجيل ذرّيان عبر register_login_attempt (service role فقط).
// - البريد يُقرأ من profiles بمفتاح service role داخل الدالة فقط، ولا يخرج
//   في أي ردّ: النجاح يعيد الجلسة، والفشل يعيد 401 invalid_credentials فقط.
// - Sb-Forwarded-For يُبنى حصراً من مصدر IP الموثوق الواصل إلى الدالة،
//   ولا يُمرَّر أبداً أي قيمة زوّدها العميل. طلب الرمز بمفتاح sb_secret_…
//   عند توفره (سرّ Edge: SUPABASE_SECRET_KEY) وإلا بمفتاح service role —
//   يُحسم عند إثبات §2.3 قبل النشر.
// - رقم غير مسجل: محاولة وهمية + أرضية زمنية ~400ms لكل فشل، فلا فرق
//   توقيت واضحاً بين مسجل وغير مسجل.
// - النجاح يحذف محاولات (الرقم + IP) فقط.
// - السجلات: phone_key وIP والطابع والنتيجة فقط. يُحظر تسجيل كلمات المرور
//   أو رموز الوصول/التحديث أو أي سرّ مصادقة في أي مسار (§2.3.9).

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
// مفتاح sb_secret_… لآلية Sb-Forwarded-For (§2.3.6-أ): يُقرأ من سرّ مخصص
// SUPABASE_SECRET_KEY إن وُجد، وإلا من السرّ الافتراضي الذي توفره المنصة
// SUPABASE_SECRET_KEYS (أثبت وجوده حياً 2026-12-08 — لا إنشاء يدوياً).
function resolveSecretKey(): string {
  const direct = Deno.env.get("SUPABASE_SECRET_KEY");
  if (direct) return direct;
  const raw = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (!raw) return "";
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      const hit = parsed.find((k) => k?.name === "default") ?? parsed[0];
      return typeof hit?.value === "string" ? hit.value : "";
    }
    if (parsed && typeof parsed === "object") {
      const rec = parsed as Record<string, unknown>;
      if (typeof rec.default === "string") return rec.default;
      for (const v of Object.values(rec)) if (typeof v === "string" && v.startsWith("sb_secret_")) return v;
    }
  } catch { /* fall through */ }
  return "";
}
const SECRET_KEY = resolveSecretKey();
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const APP_ORIGIN = Deno.env.get("APP_ORIGIN") ?? "https://alqumani.github.io";
const FAIL_FLOOR_MS = 400;

// مصدر IP الموثوق: الترويسة التي يضبطها مشغّل الحافة ولا يستطيع العميل
// تزويرها. يُثبَت اسمها تجريبياً قبل النشر (§2.3 «مصدر IP») — لا تُؤخذ أول
// قيمة في x-forwarded-for دون ذلك الإثبات.
const TRUSTED_IP_HEADER = "x-forwarded-for";

function phoneKey(raw: string): string {
  const d = (raw || "").replace(/\D/g, "");
  if (d.startsWith("00")) return d.slice(2);
  if (d.startsWith("962")) return d;
  if (d.startsWith("0")) return "962" + d.slice(1);
  if (d.length === 9 && d.startsWith("7")) return "962" + d;
  return d;
}

function clientIp(req: Request): string {
  const v = req.headers.get(TRUSTED_IP_HEADER) || "";
  // بعد إثبات المصدر الموثوق: القيمة المضبوطة من الحافة هي العنوان الحقيقي.
  return v.split(",")[0].trim() || "unknown";
}

const cors = {
  "Access-Control-Allow-Origin": APP_ORIGIN,
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
};

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json" },
  });
}

async function svc(path: string, init: RequestInit) {
  return fetch(`${SUPABASE_URL}${path}`, {
    ...init,
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      "Content-Type": "application/json",
      ...(init.headers || {}),
    },
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });

  const started = Date.now();
  const fail = async () => {
    const wait = FAIL_FLOOR_MS - (Date.now() - started);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    return json(401, { error: "invalid_credentials" });
  };

  let phone = "", password = "";
  try {
    const body = await req.json();
    phone = String(body?.phone ?? "");
    password = String(body?.password ?? "");
  } catch { return fail(); }
  if (!phone || !password) return fail();

  const key = phoneKey(phone);
  const ip = clientIp(req);
  if (!key) return fail();

  // 1) تقييد ذرّي: فحص + تسجيل في عملية واحدة
  const reg = await svc("/rest/v1/rpc/register_login_attempt", {
    method: "POST",
    body: JSON.stringify({ p_phone: key, p_ip: ip }),
  });
  if (!reg.ok) {
    console.log(JSON.stringify({ ev: "attempt_check_error", phone_key: key, ip }));
    return json(503, { error: "unavailable" });
  }
  const allowed = await reg.json();
  if (allowed !== true) {
    console.log(JSON.stringify({ ev: "attempt_rejected_limit", phone_key: key, ip }));
    return fail();
  }

  // 2) البريد عبر دالة خدمة لا منح لها لأي دور API (في ملف التحضير)
  const prof = await svc("/rest/v1/rpc/email_for_phone_service", {
    method: "POST",
    body: JSON.stringify({ p_phone: key }),
  });
  let email: string | null = null;
  if (prof.ok) {
    const v = await prof.json().catch(() => null);
    email = typeof v === "string" && v ? v : null;
  }

  // 3) طلب الرمز من Auth — للمسجل الحقيقي، ووهمي لغير المسجل
  const tokenHeaders: Record<string, string> = {
    apikey: SECRET_KEY || ANON_KEY,
    "Content-Type": "application/json",
  };
  if (SECRET_KEY) tokenHeaders.Authorization = `Bearer ${SECRET_KEY}`;
  if (ip !== "unknown") tokenHeaders["Sb-Forwarded-For"] = ip;

  const tokenRes = await fetch(
    `${SUPABASE_URL}/auth/v1/token?grant_type=password`,
    {
      method: "POST",
      headers: tokenHeaders,
      body: JSON.stringify({
        email: email ?? `nobody-${key}@invalid.local`,
        password,
      }),
    },
  );

  if (!email || !tokenRes.ok) {
    console.log(JSON.stringify({ ev: "login_failed", phone_key: key, ip }));
    return fail();
  }

  const session = await tokenRes.json();

  // 4) النجاح: حذف محاولات (الرقم + IP) فقط
  await svc(
    `/rest/v1/login_attempts?phone_key=eq.${encodeURIComponent(key)}&ip=eq.${encodeURIComponent(ip)}`,
    { method: "DELETE" },
  );
  console.log(JSON.stringify({ ev: "login_success", phone_key: key, ip }));
  return json(200, session);
});
