#!/usr/bin/env node
/*
 * ข้อ 1 รอบที่ 290 — ทุกเส้นทางใน src/app/api ต้องถามว่าใครเรียกก่อนทำงาน
 *
 * ชุดนี้ "เขียน" (ล็อกอิน ตัวนับด่านอัตรา) จึงยิงได้เฉพาะเซิร์ฟเวอร์ที่ต่อสแตกในเครื่อง
 * มีด่านกันไว้ตอนเริ่ม ถ้าร่องรอยไม่ขึ้นในฐานข้อมูลในเครื่องจะหยุดทันที
 *
 *   APP_URL=http://127.0.0.1:3290 TESTPW=... node tools/qa/r290/route-auth.mjs
 *
 * ไม่ฝังรหัสผ่าน — อ่านจาก TESTPW
 */
import postgres from "postgres";
import { localStack } from "../r277/local-stack.mjs";

const need = (k) => { const v = process.env[k]; if (!v) { console.error(`ต้องตั้ง ${k} ก่อน (ชื่อผู้ใช้ไม่ฝังในสคริปต์)`); process.exit(2); } return v; };

const BASE = process.env.APP_URL ?? "http://127.0.0.1:3290";
const PW = process.env.TESTPW;
if (!PW) { console.error("ต้องตั้ง TESTPW (รหัสของบัญชีทดสอบในสแตกในเครื่อง)"); process.exit(2); }
const { db: DB } = localStack();
const sql = postgres(DB, { max: 1, prepare: false, onnotice: () => {} });

const same = { origin: BASE, "sec-fetch-site": "same-origin" };
const call = (method, path, body, cookie) =>
  fetch(BASE + path, {
    method,
    headers: { "content-type": "application/json", ...same, ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "manual",
  });

async function signIn(username) {
  const r = await call("POST", "/api/login", { username, password: PW });
  const raw = r.headers.getSetCookie?.() ?? [];
  const jar = raw.map((c) => c.split(";")[0]).join("; ");
  return { ok: r.status === 200, jar };
}

/*
 * แต่ละแถว: วิธี, เส้นทาง, เนื้อคำขอ, คำอธิบาย
 * "ผ่าน" ของชุดนี้คือ 401/403 เมื่อไม่ควรมีสิทธิ์ และไม่ใช่ 401/403 เมื่อควรมี
 */
const ROUTES = [
  ["GET",    "/api/backup",            undefined, "ดาวน์โหลดไฟล์สำรองทั้งบริษัท", { hr: true, ceo: true }],
  ["POST",   "/api/accounts",          { action: "create", employeeId: "00000000-0000-0000-0000-000000000000" }, "สร้างบัญชีผู้ใช้", { hr: true }],
  ["PATCH",  "/api/accounts",          { employeeId: "00000000-0000-0000-0000-000000000000" }, "แก้บัญชีผู้ใช้", { hr: true }],
  ["DELETE", "/api/accounts",          { employeeId: "00000000-0000-0000-0000-000000000000" }, "ลบบัญชีผู้ใช้", { hr: true }],
  ["POST",   "/api/accounts/reset",    { employeeId: "00000000-0000-0000-0000-000000000000", tempPassword: "Qx9#reset!train" }, "รีเซ็ตรหัสผ่านคนอื่น", { hr: true }],
  ["POST",   "/api/accounts/password", { newPassword: "Qx9#own!train" }, "เปลี่ยนรหัสของตัวเอง", { any: true }],
  ["POST",   "/api/accounts/unlock",   { employeeId: "00000000-0000-0000-0000-000000000000" }, "ปลดล็อกบัญชี", { hr: true }],
  ["GET",    "/api/accounts/unlock",   undefined, "ดูบัญชีที่ถูกล็อก", { hr: true }],
  ["POST",   "/api/line/test",         { to: "x" }, "ยิงข้อความ LINE ทดสอบ", { hr: true, ceo: true }],
  ["POST",   "/api/push/send",         { title: "t", body: "b" }, "ยิงแจ้งเตือนเข้าเครื่องคนอื่น", { any: true }],
  ["POST",   "/api/push/notify",       { title: "t", body: "b" }, "ยิงแจ้งเตือนของตัวเอง", { any: true }],
  ["GET",    "/api/push/key",          undefined, "ขอกุญแจสาธารณะของแจ้งเตือน", { open: true }],
  ["POST",   "/api/push/hook",         { kind: "x" }, "ทางที่ฐานข้อมูลเรียกเข้ามา (ใช้กุญแจลับ)", {}],
  ["POST",   "/api/ocr/bill",          { path: "x" }, "อ่านบิลด้วย OCR", { any: true }],
  ["POST",   "/api/drive/session",     { pj: "x" }, "ขอสิทธิ์อัปไฟล์ขึ้น Drive", { any: true }],
  ["POST",   "/api/drive/link",        { pj: "x" }, "ขอลิงก์โฟลเดอร์ Drive", { any: true }],
  ["POST",   "/api/line/webhook",      { events: [] }, "ทางที่ LINE เรียกเข้ามา (ใช้ลายเซ็น)", {}],
  ["GET",    "/api/review/[token]",    undefined, "เปิดลิงก์ตรวจงานของลูกค้า", { open: true }],
];

let pass = 0, fail = 0;
const rows = [];

try {
  /* ด่านกันยิงผิดเครื่อง */
  await sql`delete from public.login_tries`;
  await call("POST", "/api/login", { username: "qa-r290-ไม่มีจริง", password: "x" }).catch(() => {});
  const [probe] = await sql`select count(*)::int n from public.login_tries`;
  if (probe.n === 0) {
    console.error(`เซิร์ฟเวอร์ที่ ${BASE} ไม่ได้ต่อสแตกในเครื่อง — หยุด`);
    process.exit(2);
  }
  await sql`delete from public.api_rate`;
  await sql`delete from public.login_tries`;

  const who = {
    "ไม่ล็อกอิน": { jar: "" },
    "staff": await signIn(need("QA_STAFF")),
    "ฝ่ายขาย": await signIn(need("QA_SALES")),
    "แม่บ้าน": await signIn(need("QA_OTHER")),
  };
  for (const [name, w] of Object.entries(who)) {
    if (name !== "ไม่ล็อกอิน" && !w.ok) { console.error(`ล็อกอิน ${name} ไม่สำเร็จ — รหัสใน TESTPW ถูกไหม`); process.exit(2); }
  }

  console.log(`\nยิง ${ROUTES.length} เส้นทาง × ${Object.keys(who).length} สถานะผู้เรียก\n`);
  const pad = (s, n) => String(s) + " ".repeat(Math.max(0, n - [...String(s)].length));
  console.log("  " + pad("เส้นทาง", 30) + Object.keys(who).map((k) => pad(k, 14)).join(""));

  for (const [method, path, body, label, expect] of ROUTES) {
    const real = path.replace("[token]", "r290-ไม่มีลิงก์นี้");
    const got = {}, note = {};
    for (const [name, w] of Object.entries(who)) {
      const r = await call(method, real, body, w.jar);
      let why = "";
      try { const j = await r.json(); why = String(j.reason ?? j.error ?? (Array.isArray(j) ? `รายการ ${j.length} แถว` : (j.ok === true ? "ok" : ""))); } catch { why = ""; }
      got[name] = r.status;
      note[name] = why;
    }
    /* ควรถูกปฏิเสธไหม — บทบาทที่ไม่อยู่ใน expect ต้องได้ 401/403 */
    const allowed = (name) => {
      if (expect.open) return true;                        /* เปิดให้ทุกคนตามออกแบบ */
      if (name === "ไม่ล็อกอิน") return false;
      if (expect.any) return true;
      if (name === "staff") return Boolean(expect.staff);
      if (name === "ฝ่ายขาย") return Boolean(expect.sales);
      if (name === "แม่บ้าน") return Boolean(expect.maid);
      return false;
    };
    const bad = [];
    for (const [name, code] of Object.entries(got)) {
      /* 429 = ด่านอัตราปฏิเสธ ก็คือไม่ได้ทำงานให้ จึงนับว่าปฏิเสธ
         400 ที่มาพร้อมเหตุผลเรื่องสิทธิ์ก็นับว่าปฏิเสธ แต่ 400 เพราะข้อมูลไม่ถูกไม่นับ */
      const why = note[name] ?? "";
      const rightsWord = /not_hr|not_allowed|no_right|not_self|no_account|no_session|not_signed_in|forbidden/.test(why);
      const denied = code === 401 || code === 403 || code === 429 || (code === 400 && rightsWord);
      if (!allowed(name) && !denied) bad.push(`${name}=${code}${why ? ":" + why : ""}`);
    }
    if (bad.length) { fail++; } else { pass++; }
    rows.push({ method, path, label, got, note, bad });
    console.log("  " + pad(`${method} ${path}`, 30) + Object.keys(who).map((k) => pad(got[k] + (bad.some((b) => b.startsWith(k)) ? " ←" : ""), 14)).join(""));
  }

  console.log("\nสรุป");
  for (const r of rows) {
    const mark = r.bad.length ? "น่าสงสัย" : "ผ่าน    ";
    console.log(`  ${mark} ${r.method} ${r.path} · ${r.label}`);
    console.log("           " + Object.keys(r.got).map((k) => `${k}=${r.got[k]}${r.note[k] ? "(" + r.note[k] + ")" : ""}`).join(" · "));
    if (r.bad.length) console.log("           ไม่ถูกปฏิเสธ: " + r.bad.join(", "));
  }
  console.log(`\nผ่าน ${pass} · น่าสงสัย ${fail} (จาก ${ROUTES.length} เส้นทาง)`);
} finally {
  await sql.end();
}
process.exit(fail ? 1 : 0);
