/*
 * ข้อ 3 — /api/backup เรียกแบบไม่ login, เป็น staff, เป็น gm
 * ดูแค่สถานะ HTTP และชื่อกุญแจของ JSON ที่ได้กลับมา ไม่บันทึกเนื้อหา
 *
 * บัญชีที่ใช้ทดสอบส่งมาเป็น argument ไม่ฝังไว้ในไฟล์
 *   node tools/qa/r271/q3.mjs staff=<อีเมล> gm=<อีเมล> hr=<อีเมล> ceo=<อีเมล>
 *
 * ต้องมี SUPABASE_URL, SUPABASE_ANON_KEY (อ่านจาก .env.local) และ BASE (ค่าปริยาย production)
 */
import { readFileSync } from "node:fs";

const env = {};
for (const line of readFileSync(new URL("../../../.env.local", import.meta.url), "utf8").split(/\r?\n/)) {
  const m = /^([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line.trim());
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
}
const URL_ = env.NEXT_PUBLIC_SUPABASE_URL;
const ANON = env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const REF = new URL(URL_).hostname.split(".")[0];
const BASE = process.env.BASE || "https://erp-maz.vercel.app";
const PW = process.env.TESTPW || "maz1234";

/* บทบาท=อีเมล ที่ส่งมาทาง argument — ไม่ฝังชื่อบัญชีจริงไว้ในไฟล์ */
const accounts = process.argv.slice(2)
  .map((a) => /^([a-zA-Z0-9_ ]+)=(.+)$/.exec(a))
  .filter(Boolean)
  .map((m) => [m[1].trim(), m[2].trim()]);
if (!accounts.length) {
  console.error("ต้องบอกบัญชีที่จะทดสอบ เช่น  node tools/qa/r271/q3.mjs staff=<อีเมล> gm=<อีเมล>");
  process.exit(2);
}

async function login(email) {
  const r = await fetch(`${URL_}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: ANON, "content-type": "application/json" },
    body: JSON.stringify({ email, password: PW }),
  });
  const j = await r.json();
  if (!j.access_token) return { err: `${r.status} ${j.error_code || j.msg || j.error || ""}` };
  return { session: j };
}

function cookie(session) {
  const payload = {
    access_token: session.access_token,
    refresh_token: session.refresh_token,
    expires_at: Math.floor(Date.now() / 1000) + (session.expires_in ?? 3600),
    expires_in: session.expires_in,
    token_type: "bearer",
    user: session.user,
  };
  const v = "base64-" + Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  /* @supabase/ssr ตัด cookie เป็นท่อน ๆ ถ้ายาวเกิน 3180 ตัว */
  if (v.length <= 3180) return [`sb-${REF}-auth-token=${v}`];
  const parts = [];
  for (let i = 0, k = 0; i < v.length; i += 3180, k += 1) parts.push(`sb-${REF}-auth-token.${k}=${v.slice(i, i + 3180)}`);
  return parts;
}

async function call(label, cookies) {
  const r = await fetch(`${BASE}/api/backup`, {
    headers: cookies ? { cookie: cookies.join("; ") } : {},
    redirect: "manual",
  });
  const ct = r.headers.get("content-type") || "";
  let keys = "(ไม่ใช่ JSON)";
  let shape = "";
  if (ct.includes("json")) {
    const j = await r.json();
    keys = Object.keys(j).join(", ");
    if (j.tables) shape = ` · tables มี ${Object.keys(j.tables).length} ตาราง · rows=${j.rows}`;
    if (j.reason) shape = ` · reason=${j.reason}`;
  } else {
    await r.arrayBuffer();
  }
  console.log(`${label.padEnd(26)} HTTP ${r.status} ${ct.split(";")[0].padEnd(18)} keys: ${keys}${shape}`);
}

(async () => {
  console.log(`ยิงไปที่ ${BASE}/api/backup\n`);
  await call("ไม่ได้ login", null);
  for (const [who, user] of accounts) {
    const { session, err } = await login(user);
    if (err) { console.log(`${who.padEnd(26)} login ไม่ผ่าน: ${err}`); continue; }
    await call(who, cookie(session));
  }
})();
