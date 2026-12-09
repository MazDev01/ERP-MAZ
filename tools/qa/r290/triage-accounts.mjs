#!/usr/bin/env node
/*
 * ข้อ 1 ต่อ — เจาะสามเส้นทางที่ชุดตารางขึ้นว่าน่าสงสัย
 * อยากรู้ว่าเป็นช่องโหว่สิทธิ์จริง หรือเป็นแค่ลำดับการตรวจ (ตรวจรูปแบบข้อมูลก่อนตรวจตัวตน)
 *
 *   APP_URL=... TESTPW=... node tools/qa/r290/triage-accounts.mjs
 *
 * ชุดนี้เขียนฐานข้อมูล (ล็อกบัญชีเพื่อทดสอบ แล้วคืนค่าเดิม) — สแตกในเครื่องเท่านั้น
 */
import postgres from "postgres";
import { localStack } from "../r277/local-stack.mjs";

const need = (k) => { const v = process.env[k]; if (!v) { console.error(`ต้องตั้ง ${k} ก่อน (ชื่อผู้ใช้ไม่ฝังในสคริปต์)`); process.exit(2); } return v; };
const TARGET = need("QA_LOCK_TARGET");

const BASE = process.env.APP_URL ?? "http://127.0.0.1:3290";
const PW = process.env.TESTPW;
if (!PW) { console.error("ต้องตั้ง TESTPW"); process.exit(2); }
const { db: DB } = localStack();
const sql = postgres(DB, { max: 1, prepare: false, onnotice: () => {} });
const same = { origin: BASE, "sec-fetch-site": "same-origin" };
const call = (method, path, body, cookie) => fetch(BASE + path, {
  method, headers: { "content-type": "application/json", ...same, ...(cookie ? { cookie } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body), redirect: "manual",
});
const signIn = async (u) => {
  const r = await call("POST", "/api/login", { username: u, password: PW });
  return (r.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
};
const show = async (label, r) => {
  let body = ""; try { body = JSON.stringify(await r.json()).slice(0, 180); } catch { body = "(ไม่ใช่ JSON)"; }
  console.log(`  ${label}: ${r.status} ${body}`);
};

try {
  await sql`delete from public.api_rate`;
  await sql`delete from public.login_tries`;
  const staff = await signIn(need("QA_STAFF"));
  const hr = await signIn(need("QA_HR"));
  
  console.log("\n1. เปลี่ยนรหัสของตัวเอง — ส่งรหัสที่แข็งพอ ไม่ล็อกอิน");
  await show("ไม่ล็อกอิน", await call("POST", "/api/accounts/password", { password: "Zq7!khrueangMai", current: "mai-ru" }));
  await show("staff (ไม่ส่งรหัสเดิม)", await call("POST", "/api/accounts/password", { password: "Zq7!khrueangMai", current: "mai-ru" }, staff));

  console.log("\n2. ปลดล็อกบัญชี — ส่ง employeeId จริง");
  await show("ไม่ล็อกอิน", await call("POST", "/api/accounts/unlock", { username: TARGET, reason: "ทดสอบรอบที่ 290" }));
  await show("staff", await call("POST", "/api/accounts/unlock", { username: TARGET, reason: "ทดสอบรอบที่ 290" }, staff));
  await show("ฝ่ายบุคคล", await call("POST", "/api/accounts/unlock", { username: TARGET, reason: "ทดสอบรอบที่ 290" }, hr));

  console.log("\n3. ดูบัญชีที่ถูกล็อก — ล็อกบัญชีหนึ่งใบไว้จริงก่อนถาม");
  const before = await sql`select username, locked_until, lock_level from public.user_accounts where username = ${TARGET}`;
  await sql`update public.user_accounts set locked_until = now() + interval '10 minutes', lock_level = 2 where username = ${TARGET}`;
  try {
    await show("ไม่ล็อกอิน", await call("GET", "/api/accounts/unlock", undefined, ""));
    await show("staff", await call("GET", "/api/accounts/unlock", undefined, staff));
    await show("ฝ่ายบุคคล", await call("GET", "/api/accounts/unlock", undefined, hr));
  } finally {
    /* คืนค่าเดิมทุกครั้ง */
    const b = before[0];
    await sql`update public.user_accounts set locked_until = ${b?.locked_until ?? null}, lock_level = ${b?.lock_level ?? 0} where username = ${TARGET}`;
    console.log("  (คืนสถานะล็อกของบัญชีทดสอบกลับแล้ว)");
  }
} finally {
  await sql.end();
}
