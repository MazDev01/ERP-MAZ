#!/usr/bin/env node
/*
 * ตารางอ้างอิงต้องทิ้งร่องรอยไว้เสมอ (รอบที่ 338)
 *
 *   node tools/ci/ref-audit-test.mjs --url <ฐานข้อมูลทดสอบ>
 *   node tools/ci/ref-audit-test.mjs --url <ฐานจริง> --allow-prod
 *
 * อ่านอย่างเดียว ไม่เขียนอะไรเลย
 *
 * ที่มา: ค่าตั้งค่าระบบมี touch_settings() ลงประวัติให้เอง แต่ตารางอ้างอิง
 * ที่คุมทั้งระบบ (วันหยุด เวลาทำงาน สายอนุมัติ สิทธิ์การยื่น ฯลฯ) ไม่มีอะไรลงให้
 * ประวัติมาจากหน้าเว็บเรียก log_setting() แยกต่างหากแบบยิงแล้วไม่รอผล
 * ยิง UPDATE เข้า PostgREST ตรง ๆ จึงไม่เหลือร่องรอยเลยสักบรรทัด
 */
import postgres from "postgres";

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const url = arg("--url") || process.env.DB_URL || process.env.DBURL || process.env.DATABASE_URL;
if (!url) { console.error("ต้องบอกที่อยู่ฐานข้อมูล: --url <...>"); process.exit(2); }
if (/supabase\.co|pooler\.supabase/.test(url) && !process.argv.includes("--allow-prod")) {
  console.error("นี่คือฐานจริง — ใส่ --allow-prod มาเองถ้าตั้งใจ (ชุดนี้อ่านอย่างเดียว)");
  process.exit(2);
}

/* ตารางที่ค่าในนั้นมีผลกับทั้งบริษัท ไม่ใช่ของคนใดคนหนึ่ง */
const TABLES = [
  "holidays", "leave_types", "work_hours", "approval_routes",
  "approval_routes_pos", "expense_kind_routes", "request_rights", "work_areas",
];

const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
let failed = 0;
const ok = (name, pass, got = "") => {
  if (!pass) failed += 1;
  console.log(`${pass ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(52)}${got ? " " + got : ""}`);
};

const [fn] = await sql`select pg_get_functiondef(p.oid) d from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname = 'audit_ref_change'`;
const def = fn?.d ?? "";
ok("มีฟังก์ชันลงร่องรอยของตารางอ้างอิง", def !== "", def ? "audit_ref_change" : "ไม่มีฟังก์ชันนี้");
ok("เก็บค่าก่อนและหลังไว้ทั้งคู่", /'before'/.test(def) && /'after'/.test(def), "");
ok("ลงใน audit_log ซึ่งปลอมและลบไม่ได้", /insert into public\.audit_log/.test(def), "");
ok("อ่านสิทธิ์คนทำได้จริง (security definer)",
   /SECURITY DEFINER/i.test(def) && /SET search_path TO ''/i.test(def), "");

const trg = await sql`select c.relname, t.tgname, pg_get_triggerdef(t.oid) d
  from pg_trigger t
  join pg_class c on c.oid = t.tgrelid
  join pg_proc p on p.oid = t.tgfoid
 where p.proname = 'audit_ref_change' and not t.tgisinternal`;
const have = new Set(trg.map((r) => r.relname));
for (const t of TABLES) {
  const one = trg.find((r) => r.relname === t);
  /* pg_get_triggerdef เรียงเหตุการณ์เอง (INSERT OR DELETE OR UPDATE) ไม่ตามที่สั่ง — ดูทีละคำ */
  const full = Boolean(one) && /AFTER/i.test(one.d)
    && ["INSERT", "UPDATE", "DELETE"].every((e) => new RegExp(`\\b${e}\\b`, "i").test(one.d));
  ok(`${t.padEnd(20)} มีทริกเกอร์ลงร่องรอยครบทั้งเพิ่ม/แก้/ลบ`, full,
     one ? one.tgname : "ไม่มี");
}
ok("ไม่มีตารางอ้างอิงตกหล่น", TABLES.every((t) => have.has(t)),
   `${have.size}/${TABLES.length} ตาราง`);

/* audit_log ต้องเขียนเองไม่ได้ — ถ้ามีวันไหนไป GRANT ให้ ร่องรอยจะปลอมได้ */
const grants = await sql`select distinct privilege_type from information_schema.column_privileges
  where table_schema = 'public' and table_name = 'audit_log' and grantee in ('authenticated', 'anon')`;
const bad = grants.map((g) => g.privilege_type).filter((p) => p !== "SELECT");
ok("ผู้ใช้ที่ล็อกอินเขียน audit_log เองไม่ได้", bad.length === 0, bad.join(",") || "อ่านได้อย่างเดียว");

await sql.end();
console.log(failed === 0 ? "\nผ่าน: แก้ตารางอ้างอิงแล้วมีร่องรอยเสมอ" : `\nไม่ผ่าน ${failed} ข้อ`);
process.exit(failed === 0 ? 0 : 1);
