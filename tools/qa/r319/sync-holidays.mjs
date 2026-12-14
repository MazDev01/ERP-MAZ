#!/usr/bin/env node
/*
 * ซิงก์วันหยุดจากตารางเข้าก้อนค่าตั้งค่า (รอบที่ 319)
 *
 *   node --env-file=.env.local tools/qa/r319/sync-holidays.mjs --dry
 *   node --env-file=.env.local tools/qa/r319/sync-holidays.mjs
 *
 * ที่มา: วันหยุดเก็บสองที่ ตาราง holidays (ฐานข้อมูลใช้คิดเงินและ OT)
 * กับ system_settings.holidays (หน้าจอและสูตรฝั่งเว็บใช้) ซึ่งหลุดจากกัน
 *
 * ⚠️ เร่งด่วน: syncHolidays ลบวันในตารางที่ไม่มีในก้อนค่าตั้งค่าทิ้ง
 * ถ้าฝ่ายบุคคลกดแก้หน้าวันหยุดก่อนซิงก์ วันหยุดปี 2570 จะหายทั้ง 13 วัน
 *
 * ทิศทาง: ตาราง → ค่าตั้งค่า (ตารางคือของที่ฐานข้อมูลใช้จริง ถือเป็นต้นทาง)
 * เขียนในธุรกรรมเดียว ไม่ลบอะไรทั้งนั้น มีแต่เติมของที่ขาด
 */
import postgres from "postgres";

const DRY = process.argv.includes("--dry");
const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false, onnotice: () => {} });

const table = Object.fromEntries(
  (await sql`select on_date::text d, name from public.holidays order by on_date`).map((r) => [r.d, r.name]),
);
const settings = (await sql`select coalesce(data -> 'holidays', '{}'::jsonb) h from public.system_settings limit 1`)[0].h;

const missing = Object.keys(table).filter((d) => !(d in settings));
const extra = Object.keys(settings).filter((d) => !(d in table));
const diff = Object.keys(table).filter((d) => d in settings && settings[d] !== table[d]);

console.log(`ตาราง holidays ${Object.keys(table).length} วัน · ค่าตั้งค่า ${Object.keys(settings).length} วัน`);
console.log(`ขาดในค่าตั้งค่า ${missing.length} วัน${missing.length ? ": " + missing.join(" · ") : ""}`);
console.log(`มีในค่าตั้งค่าแต่ไม่มีในตาราง ${extra.length} วัน${extra.length ? ": " + extra.join(" · ") : ""}`);
console.log(`ชื่อไม่ตรงกัน ${diff.length} วัน${diff.length ? ": " + diff.join(" · ") : ""}`);

if (!missing.length && !extra.length && !diff.length) {
  console.log("\nสองที่ตรงกันแล้ว ไม่ต้องทำอะไร");
  await sql.end();
  process.exit(0);
}
if (DRY) { console.log("\nโหมดดูอย่างเดียว ไม่ได้เขียน"); await sql.end(); process.exit(0); }

/* รวมสองฝั่ง — ตารางชนะเมื่อชื่อไม่ตรง เพราะเป็นของที่ฐานข้อมูลใช้คิดเงินจริง */
const merged = { ...settings, ...table };
await sql.begin(async (tx) => {
  await tx`update public.system_settings set data = jsonb_set(data, '{holidays}', ${sql.json(merged)}::jsonb)`;
});

const after = (await sql`select coalesce(data -> 'holidays', '{}'::jsonb) h from public.system_settings limit 1`)[0].h;
const still = Object.keys(table).filter((d) => !(d in after));
console.log(`\nซิงก์แล้ว · ค่าตั้งค่ามี ${Object.keys(after).length} วัน · ยังขาด ${still.length} วัน`);
console.log(`ปี 2570 ในค่าตั้งค่า: ${Object.keys(after).filter((d) => d.startsWith("2027")).length} วัน`);
await sql.end();
process.exit(still.length ? 1 : 0);
