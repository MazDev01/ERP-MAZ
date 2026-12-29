#!/usr/bin/env node
/*
 * ชุดทดสอบ "ผ่อน CHECK ของคีย์รอบจ่าย" (ME-P15 เฟสที่ 2 · รอบที่ 560)
 *
 *   node tools/ci/week-key-constraints-test.mjs --url <ที่อยู่ฐานข้อมูลทดสอบ>
 *
 * ยืนยันว่า หลัง migration รอบ 560:
 *   1) นิยาม constraint จริงของ month ทุกตารางรับ 'YYYY-MM-DD' (มี (-\d{2})? ต่อท้าย)
 *      และมี constraint month เหลือตารางละ 1 ตัวเท่านั้น (ของเก่าถูกลบจริง)
 *   2) นิยาม pay_group ทุกตารางมี 'week' แล้ว
 *   3) พิสูจน์เชิงพฤติกรรม: insert คีย์สัปดาห์ + กลุ่ม 'week' ลง pay_periods ได้
 *      ส่วนคีย์เสีย/กลุ่มเสีย ยังถูกปัดตก
 * ทุกการเขียนอยู่ในทรานแซกชันที่ roll back เสมอ ไม่มีข้อมูลค้างในฐาน
 */
import postgres from "postgres";

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const URL_IN = arg("--url") || process.env.DB_URL || process.env.DBURL;
if (!URL_IN) { console.error("ต้องบอกที่อยู่ฐานข้อมูล: --url <...> หรือ DB_URL"); process.exit(2); }
const sql = postgres(URL_IN, { max: 1, prepare: false, onnotice: () => {} });

let failed = 0;
const ok = (name, cond, extra) => {
  if (!cond) failed += 1;
  console.log(`${cond ? "ผ่าน  " : "ไม่ผ่าน"} ${name}${extra && !cond ? "  → " + extra : ""}`);
};

/* รันบอดีในทรานแซกชันแล้ว roll back เสมอ (โยน sentinel ปิดท้าย) */
const rollback = async (fn) => {
  try { await sql.begin(async (q) => { await fn(q); throw new Error("__RB__"); }); }
  catch (e) { if (e.message !== "__RB__") throw e; }
};
/* คาดว่าสำเร็จ: บอดีต้องไม่โยน (ถ้าโยนคือ constraint ปัดตก = ตก) */
const expectOk = async (name, fn) => {
  try { await rollback(fn); ok(name, true); }
  catch (e) { ok(name, false, e.message); }
};
/* คาดว่าถูกปัด: บอดีต้องโยน (insert ที่ควรผิด constraint) */
const expectFail = async (name, fn) => {
  try { await rollback(fn); ok(name, false, "ไม่ควรเข้าได้แต่เข้าได้"); }
  catch { ok(name, true); }
};

const WK = "2026-12-28"; // วันจันทร์ต้นสัปดาห์ = คีย์รอบสัปดาห์
const MONTH_TABLES = ["pay_periods", "payruns", "pay_extras", "pay_adjusts", "pay_approvals", "payslips", "payslip_lines"];
const GROUP_TABLES = ["pay_periods", "payruns", "pay_approvals", "payslips", "payslip_lines"];

try {
  // 1) นิยาม constraint month — ต้องมีตัวเดียว และรับวันต่อท้าย
  for (const t of MONTH_TABLES) {
    const rows = await sql`
      select pg_get_constraintdef(oid) as def
      from pg_constraint
      where conrelid = ${"public." + t}::regclass and contype = 'c'
        and pg_get_constraintdef(oid) like '%month ~%'`;
    ok(`${t} · มี constraint month ตัวเดียว`, rows.length === 1, `พบ ${rows.length} ตัว`);
    const def = rows.map((r) => r.def).join(" | ");
    ok(`${t} · month รับคีย์สัปดาห์ (YYYY-MM-DD)`, def.includes("(-\\d{2})?"), def);
  }

  // 2) นิยาม constraint pay_group — ต้องมี 'week'
  for (const t of GROUP_TABLES) {
    const rows = await sql`
      select pg_get_constraintdef(oid) as def
      from pg_constraint
      where conrelid = ${"public." + t}::regclass and contype = 'c'
        and pg_get_constraintdef(oid) like '%pay_group%'`;
    const def = rows.map((r) => r.def).join(" | ");
    ok(`${t} · pay_group มีกลุ่ม 'week'`, def.includes("'week'"), def);
  }

  // 3) พิสูจน์เชิงพฤติกรรมบน pay_periods (ไม่ต้องพึ่ง FK)
  await expectOk("insert รอบสัปดาห์ (คีย์ YYYY-MM-DD + กลุ่ม week) ลง pay_periods ได้",
    (q) => q`insert into public.pay_periods (month, pay_group) values (${WK}, 'week')`);
  await expectOk("insert คีย์รายเดือนเดิมยังเข้าได้",
    (q) => q`insert into public.pay_periods (month, pay_group) values ('2026-12', 'month')`);
  await expectFail("คีย์เดือนผิดรูป ('2026-1') ยังถูกปัด",
    (q) => q`insert into public.pay_periods (month, pay_group) values ('2026-1', 'month')`);
  await expectFail("คีย์วันผิดรูป ('2026-12-3') ยังถูกปัด",
    (q) => q`insert into public.pay_periods (month, pay_group) values ('2026-12-3', 'week')`);
  await expectFail("กลุ่มจ่ายนอกรายการ ('zzz') ยังถูกปัด",
    (q) => q`insert into public.pay_periods (month, pay_group) values (${WK}, 'zzz')`);
} catch (e) {
  console.error("เทสต์ล้ม:", e.message);
  failed += 1;
} finally {
  await sql.end({ timeout: 5 });
}

console.log(failed ? `\nไม่ผ่าน ${failed} ข้อ` : "\nผ่านทั้งหมด");
process.exit(failed ? 1 : 0);
