#!/usr/bin/env node
/*
 * พิสูจน์ว่าตัวแยกผลของ tryInsert แยก "ถูกกัน" ออกจาก "เทสต์พัง" ได้จริง
 *
 *   node tools/ci/try-insert-proof.mjs --url <ฐานข้อมูลทดสอบ>
 *
 * ใช้ฟังก์ชันตัวเดียวกับที่ชุดทดสอบใช้ (tools/ci/try-insert.mjs) ไม่ใช่สำเนา
 * ห้ามรันกับฐานข้อมูลจริง — สคริปต์ปฏิเสธที่อยู่บนคลาวด์
 */
import postgres from "postgres";
import { tryInsert } from "./try-insert.mjs";

const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const URL_IN = arg("--url") || process.env.DB_URL;
if (!URL_IN) { console.error("ต้องบอกที่อยู่ฐานข้อมูลทดสอบ: --url <...>"); process.exit(2); }
if (/supabase\.co|pooler\.supabase\.com/.test(URL_IN)) {
  console.error("ปฏิเสธ: ที่อยู่นี้เป็นฐานข้อมูลบนคลาวด์ สคริปต์นี้ใช้กับฐานข้อมูลทดสอบเท่านั้น");
  process.exit(2);
}

const sql = postgres(URL_IN, { max: 1, prepare: false, onnotice: () => {} });
let failed = 0;
const want = (name, got, expect) => {
  const ok = got === expect;
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน " : "ไม่ผ่าน"} ${name.padEnd(46)} ได้ ${got} · ต้องได้ ${expect}`);
};
const kindOf = (r) => (r.broken ? `เทสต์พัง(${r.code})` : r.ok ? "ใส่ได้" : `ถูกกัน(${r.code})`);

const ot = (emp) => `insert into public.ot_requests (employee_id, work_date, start_min, end_min, hours, reason, status)
  values ('${emp}', (current_date + 30)::date, 1080, 1200, 2, 'พิสูจน์ตัวแยกผล', 'pending')`;

try {
  const who = await sql`select a.username, a.user_id, e.id as emp
      from public.user_accounts a join public.employees e on e.id = a.employee_id
     where a.username in ('qa-sales','qa-intern')`;
  const u = Object.fromEntries(who.map((r) => [r.username, r]));
  if (!u["qa-sales"] || !u["qa-intern"]) throw new Error("ไม่พบบัญชีจำลอง qa-sales / qa-intern");

  await sql.begin(async (tx) => {
    want("1. ใบโอทีของฝ่ายขาย — ต้องใส่ได้",
      kindOf(await tryInsert(tx, u["qa-sales"].user_id, ot(u["qa-sales"].emp))), "ใส่ได้");
    want("2. ใบโอทีของฝึกงาน — ต้องถูกกันด้วยกติกาแถว",
      kindOf(await tryInsert(tx, u["qa-intern"].user_id, ot(u["qa-intern"].emp))), "ถูกกัน(42501)");
    want("3. ชื่อคอลัมน์ผิด — ต้องเป็นเทสต์พัง ไม่ใช่ถูกกัน",
      kindOf(await tryInsert(tx, u["qa-intern"].user_id, ot(u["qa-intern"].emp).replace("work_date", "work_dates"))),
      "เทสต์พัง(42703)");
    throw new Error("__rollback__");
  }).catch((e) => { if (e.message !== "__rollback__") throw e; });

  /* ธุรกรรมอ่านอย่างเดียว — ทุกช่องต้องเป็นเทสต์พัง ไม่ใช่ถูกกัน */
  await sql.begin(async (tx) => {
    await tx.unsafe("set transaction read only");
    want("4. ธุรกรรมอ่านอย่างเดียว — ต้องเป็นเทสต์พัง",
      kindOf(await tryInsert(tx, u["qa-sales"].user_id, ot(u["qa-sales"].emp))), "เทสต์พัง(25006)");
    throw new Error("__rollback__");
  }).catch((e) => { if (e.message !== "__rollback__") throw e; });

  /*
   * ธุรกรรมเสียมาก่อน (25P02) — postgres.js จะล้มธุรกรรมทั้งก้อนทันทีที่คำสั่งพลาด
   * จึงสร้างสถานะนี้ผ่านฐานข้อมูลตรง ๆ ไม่ได้ ตรวจกฎด้วยตัวปลอมที่โยน 25P02 ออกมาแทน
   */
  const fakeTx = (code, message) => ({
    savepoint: async () => { const e = new Error(message); e.code = code; throw e; },
  });
  want("5. ธุรกรรมเสียมาก่อน 25P02 — ต้องเป็นเทสต์พัง",
    kindOf(await tryInsert(fakeTx("25P02", "current transaction is aborted"), "x", "select 1")),
    "เทสต์พัง(25P02)");
  want("6. ทริกเกอร์ raise P0001 — ต้องเป็นเทสต์พัง",
    kindOf(await tryInsert(fakeTx("P0001", "no_workday"), "x", "select 1")),
    "เทสต์พัง(P0001)");
  want("7. 42501 เท่านั้นที่นับว่าถูกกัน",
    kindOf(await tryInsert(fakeTx("42501", "new row violates row-level security policy"), "x", "select 1")),
    "ถูกกัน(42501)");

  /* ไม่เหลือใบทดสอบค้างไว้ */
  const [left] = await sql`select count(*)::int c from public.ot_requests where reason = 'พิสูจน์ตัวแยกผล'`;
  want("8. ไม่มีใบทดสอบค้างในฐานข้อมูล", left.c, 0);
} catch (e) {
  failed += 1;
  console.log(`ไม่ผ่าน สคริปต์พิสูจน์ล้มกลางคัน → ${e.code || ""} ${e.message}`);
} finally {
  await sql.end();
}

console.log(failed === 0 ? "\nผลรวม: ผ่านทั้งหมด" : `\nผลรวม: ไม่ผ่าน ${failed} ข้อ`);
process.exit(failed === 0 ? 0 : 1);
