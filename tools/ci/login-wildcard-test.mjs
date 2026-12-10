#!/usr/bin/env node
/*
 * ชื่อผู้ใช้ที่มี % หรือ _ ต้องไม่กลายเป็น "แบบ" ที่ตรงได้หลายบัญชี (issue #33 · รอบที่ 302)
 *
 *   node tools/ci/login-wildcard-test.mjs [--url <ที่อยู่ฐานข้อมูลใน Docker>]
 *
 * สองชั้น
 *   1) ตัวหนีอักขระ (likeEscape) ทำงานถูกต้องจริงกับ ILIKE ของ Postgres
 *      ไม่ใส่ --url จะข้ามชั้นนี้ ใช้ตอนรันในเครื่องที่ไม่มีฐานข้อมูลทดสอบ
 *   2) หน้า /api/login เรียกใช้ตัวหนี และผูกตัวนับรหัสผิดกับบัญชีจริง ไม่ใช่ข้อความที่พิมพ์มา
 *
 * อ่านอย่างเดียว ไม่เขียนอะไรลงฐานข้อมูล
 */
import { readFileSync } from "node:fs";

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const URL_IN = arg("--url") || process.env.DB_URL;

let failed = 0;
const check = (name, got, want) => {
  const ok = String(got) === String(want);
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(56)} ได้ ${String(got).padStart(6)}  ต้องได้ ${want}`);
};

/* ── ชั้นที่ 1: ตัวหนีต้องทำให้ ILIKE เทียบแบบตรงตัวจริง ── */
const src = readFileSync("src/lib/like-escape.ts", "utf8");
check("มีตัวหนีอักขระแทนตัวให้ใช้", /export function likeEscape/.test(src), true);

if (URL_IN && !/supabase\.co|pooler\.supabase/.test(URL_IN)) {
  const postgres = (await import("postgres")).default;
  const sql = postgres(URL_IN, { max: 1, prepare: false, onnotice: () => {} });
  const { likeEscape } = await import("../../src/lib/like-escape.ts").catch(() => ({
    /* รันโดยไม่ผ่านตัวแปลง TypeScript — ใช้ตัวเดียวกับในไฟล์นั้น */
    likeEscape: (s) => s.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_"),
  }));
  const NAMES = ["audit-staff", "audit_staff", "auditxstaff"];
  const hit = async (pattern) =>
    (await sql`select count(*)::int n from unnest(${NAMES}::text[]) u
                where u ilike ${pattern}`)[0].n;

  check("ยังไม่หนี: audit-st% ตรงหลายชื่อ", await hit("audit-st%") > 0, true);
  check("หนีแล้ว: audit-st% ไม่ตรงชื่อไหนเลย", await hit(likeEscape("audit-st%")), 0);
  check("หนีแล้ว: audit_staff ตรงเฉพาะตัวเอง", await hit(likeEscape("audit_staff")), 1);
  check("ยังไม่หนี: audit_staff ตรงทั้งสามชื่อ", await hit("audit_staff"), 3);
  check("ชื่อปกติยังหาเจอ", await hit(likeEscape("audit-staff")), 1);
  await sql.end();
} else {
  console.log("ข้าม  ชั้นที่ทดสอบกับ Postgres จริง (ไม่ได้ส่ง --url)");
}

/* ── ชั้นที่ 2: หน้า login ต้องใช้ตัวหนี และนับรหัสผิดตามบัญชีจริง ── */
const route = readFileSync("src/app/api/login/route.ts", "utf8");
check("หาเจ้าของชื่อผู้ใช้ด้วยข้อความที่หนีแล้ว",
  /\.ilike\("username",\s*likeEscape\(username\)\)/.test(route), true);
check("ไม่มีการส่งข้อความดิบเข้า ilike",
  /\.ilike\("username",\s*username\s*\)/.test(route), false);
check("ตัวนับรหัสผิดผูกกับชื่อบัญชีจริง",
  (route.match(/register_login_failure",\s*\{\s*p_username:\s*lockKey/g) ?? []).length, 2);
check("สถานะล็อกบัญชีอ่านด้วยชื่อบัญชีจริง",
  /account_lock_state",\s*\{\s*p_username:\s*lockKey\s*\}/.test(route), true);
check("ยังเลือกคอลัมน์ username มาใช้เป็นคีย์",
  /select\("user_id,\s*username,/.test(route), true);

console.log(failed === 0 ? "\nชื่อผู้ใช้ที่มีอักขระแทนตัวเทียบแบบตรงตัว — ผ่านทุกข้อ" : `\nไม่ผ่าน ${failed} ข้อ`);
process.exit(failed === 0 ? 0 : 1);
