#!/usr/bin/env node
/*
 * ลงวันหยุดบริษัทปี พ.ศ. 2570 (ค.ศ. 2027) — จากโปสเตอร์ที่เจ้าของส่งมา 11 ธ.ค. 2569
 *
 *   node --env-file=.env.local tools/qa/r312/holidays-2570.mjs --dry   ดูอย่างเดียว
 *   node --env-file=.env.local tools/qa/r312/holidays-2570.mjs         ลงจริง
 *
 * ตรวจวันในสัปดาห์ของทุกวันก่อนเขียน ถ้าไม่ตรงกับโปสเตอร์จะหยุดทันที
 * ไม่ทับของเดิม — วันที่ไหนมีอยู่แล้วข้ามไป (เผื่อฝ่ายบุคคลลงเองไปก่อนแล้ว)
 */
import postgres from "postgres";

const DRY = process.argv.includes("--dry");
const TH_DOW = ["อา.", "จ.", "อ.", "พ.", "พฤ.", "ศ.", "ส."];

/* วันที่ · วันในสัปดาห์ที่โปสเตอร์เขียนไว้ · ชื่อ */
const DAYS = [
  ["2027-01-01", "ศ.",  "วันขึ้นปีใหม่"],
  ["2027-02-22", "จ.",  "วันหยุดชดเชยวันมาฆบูชา"],
  ["2027-04-06", "อ.",  "วันจักรี"],
  ["2027-04-13", "อ.",  "วันสงกรานต์"],
  ["2027-04-14", "พ.",  "วันสงกรานต์"],
  ["2027-04-15", "พฤ.", "วันสงกรานต์"],
  ["2027-05-03", "จ.",  "วันหยุดชดเชยวันแรงงาน"],
  ["2027-05-20", "พฤ.", "วันวิสาขบูชา"],
  ["2027-07-19", "จ.",  "วันหยุดชดเชยวันอาสาฬหบูชา"],
  ["2027-08-12", "พฤ.", "วันแม่แห่งชาติ"],
  /* สองวันนี้ตัวหนังสือในโปสเตอร์เบลอ อ่านได้แค่ "สลับวันหยุด…" — ฝ่ายบุคคลแก้ชื่อทีหลังได้ */
  ["2027-12-29", "พ.",  "วันหยุดสิ้นปี"],
  ["2027-12-30", "พฤ.", "วันหยุดสิ้นปี"],
  ["2027-12-31", "ศ.",  "วันสิ้นปี"],
];

let bad = 0;
for (const [iso, dow, name] of DAYS) {
  const real = TH_DOW[new Date(`${iso}T00:00:00Z`).getUTCDay()];
  const ok = real === dow;
  if (!ok) bad += 1;
  console.log(`${ok ? "ตรง  " : "ไม่ตรง"} ${iso} ${real}${ok ? "" : ` (โปสเตอร์เขียน ${dow})`}  ${name}`);
}
if (bad) { console.error(`\nหยุด — วันในสัปดาห์ไม่ตรง ${bad} วัน ไม่เขียนอะไรทั้งนั้น`); process.exit(1); }
console.log(`\nครบ ${DAYS.length} วัน วันในสัปดาห์ตรงกับโปสเตอร์ทุกวัน`);

const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false, onnotice: () => {} });
const have = (await sql`select on_date::text d from public.holidays where on_date >= date '2027-01-01' and on_date <= date '2027-12-31'`)
  .map((r) => r.d);
console.log(`ปี 2570 ในฐานข้อมูลตอนนี้มี ${have.length} วัน`);

const add = DAYS.filter(([iso]) => !have.includes(iso));
if (!add.length) { console.log("มีครบแล้ว ไม่ต้องเพิ่ม"); await sql.end(); process.exit(0); }
console.log(`จะเพิ่ม ${add.length} วัน`);

if (DRY) { console.log("โหมดดูอย่างเดียว ไม่ได้เขียน"); await sql.end(); process.exit(0); }

await sql.begin(async (tx) => {
  for (const [iso, , name] of add) {
    await tx`insert into public.holidays (on_date, name, note)
             values (${iso}::date, ${name}, 'ลงจากโปสเตอร์วันหยุดประจำปี 2570 ของบริษัท')
             on conflict (on_date) do nothing`;
  }
});
const after = (await sql`select on_date::text d, name from public.holidays
  where on_date >= date '2027-01-01' and on_date <= date '2027-12-31' order by on_date`);
console.log(`\nลงแล้ว · ปี 2570 มี ${after.length} วัน`);
console.log(after.map((r) => `  ${r.d}  ${r.name}`).join("\n"));
await sql.end();
