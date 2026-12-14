#!/usr/bin/env node
/*
 * หมวดตั้งค่าที่เก็บสองที่ต้องตรงกัน (รอบที่ 325)
 *
 *   node --env-file=.env.local tools/qa/r325/catalog-drift.mjs
 *
 * ที่มา: บั๊กวันหยุดเมื่อ 14 ธ.ค. 2569 (รอบที่ 319)
 * วันหยุดเก็บทั้งในตาราง holidays และในก้อน system_settings
 * ตอนบันทึก หน้าเว็บส่งก้อนของตัวเองขึ้นไปทั้งชุด แล้ว "ลบของที่ไม่มีในชุดใหม่"
 * ถ้าก้อนเก่ากว่าตาราง การกดบันทึกครั้งเดียวจะลบแถวที่ก้อนไม่รู้จักทิ้งหมด
 *
 * หมวดที่เก็บสองที่แบบเดียวกันมีสี่หมวด (src/lib/system-settings.ts → mirror)
 *   holidays  → ตาราง holidays            · pull() ทับจากตารางแล้ว (รอบที่ 319)
 *   ssCeiling → ตาราง ss_wage_bands        · pull() ทับจากตารางแล้ว (รอบที่ 300)
 *   leave     → ตาราง leave_types          · ยังไม่ทับ — ชุดนี้คอยเฝ้า
 *   posRoute  → ตาราง approval_routes_pos  · ยังไม่ทับ — ชุดนี้คอยเฝ้า
 *
 * สองหมวดหลังตอนนี้ตรงกันอยู่ ชุดนี้จึงเป็นตัวเฝ้า ไม่ใช่ตัวแก้
 * ถ้าวันไหนมีคนเขียนตารางตรง ๆ (เช่น migration เพิ่มประเภทการลา) ชุดนี้จะแดงก่อนที่ HR จะกดบันทึกแล้วของหาย
 *
 * อ่านอย่างเดียว ไม่เขียนอะไรเลย
 */
import postgres from "postgres";

const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false, onnotice: () => {} });
let bad = 0;
const ok = (name, pass, why = "") => {
  if (!pass) bad += 1;
  console.log(`${pass ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(50)}${pass ? "" : " — " + why}`);
};

const blob = (await sql`select data from public.system_settings limit 1`)[0]?.data ?? {};

/* ── ประเภทการลา ── */
const types = await sql`select code, active, default_days from public.leave_types order by sort`;
const inBlob = new Map((blob.leave ?? []).map((q) => [q.type, q]));
const activeTable = types.filter((t) => t.active).map((t) => t.code);
const missing = activeTable.filter((c) => !inBlob.has(c));
ok(`ประเภทการลาที่ใช้งานอยู่ ${activeTable.length} แบบ อยู่ในก้อนตั้งค่าครบ`, missing.length === 0,
   `ก้อนตั้งค่าไม่มี ${missing.join(" ")} — กดบันทึกหมวดการลาแล้วจะถูกปิดทิ้ง`);

const wrongDays = activeTable.filter((c) => {
  const q = inBlob.get(c);
  return q && Math.round(Number(q.days)) !== Math.round(Number(types.find((t) => t.code === c).default_days));
});
ok("จำนวนวันของแต่ละประเภทตรงกันสองที่", wrongDays.length === 0, `ไม่ตรง: ${wrongDays.join(" ")}`);

const extra = [...inBlob.keys()].filter((c) => !types.some((t) => t.code === c));
ok("ก้อนตั้งค่าไม่มีประเภทที่ตารางไม่รู้จัก", extra.length === 0, `เกินมา: ${extra.join(" ")}`);

/* ── ชั้นทับสายอนุมัติรายตำแหน่ง ── */
const routes = await sql`select kind, pos_key, approver_role from public.approval_routes_pos`;
const pos = blob.posRoute ?? {};
const fromBlob = new Set();
for (const [key, byKind] of Object.entries(pos)) {
  for (const kind of ["leave", "ot", "expense"]) {
    if (byKind?.[kind]) fromBlob.add(`${kind}|${key}|${byKind[kind]}`);
  }
}
const fromTable = new Set(routes.map((r) => `${r.kind}|${r.pos_key}|${r.approver_role}`));
const onlyTable = [...fromTable].filter((x) => !fromBlob.has(x));
const onlyBlob = [...fromBlob].filter((x) => !fromTable.has(x));
ok(`ชั้นทับสายอนุมัติในตาราง ${fromTable.size} แถว อยู่ในก้อนตั้งค่าครบ`, onlyTable.length === 0,
   `มีแต่ในตาราง: ${onlyTable.join(" · ")} — กดบันทึกหมวดสายอนุมัติแล้วจะถูกลบ`);
ok("ก้อนตั้งค่าไม่มีชั้นทับที่ตารางไม่มี", onlyBlob.length === 0, `มีแต่ในก้อน: ${onlyBlob.join(" · ")}`);

/* ── สองหมวดที่แก้ไปแล้ว ยังต้องตรงกันอยู่ ── */
const days = await sql`select on_date, name from public.holidays`;
const hBlob = blob.holidays ?? {};
const hTable = Object.fromEntries(days.map((d) => [d.on_date.toISOString().slice(0, 10), d.name]));
const hDiff = [...new Set([...Object.keys(hTable), ...Object.keys(hBlob)])].filter((k) => hTable[k] !== hBlob[k]);
ok(`วันหยุด ${Object.keys(hTable).length} วัน ตรงกันสองที่`, hDiff.length === 0, `ต่างกัน ${hDiff.length} วัน: ${hDiff.slice(0, 6).join(" ")}`);

const bands = await sql`select * from public.ss_wage_bands`;
ok(`ช่วงเพดานประกันสังคม ${bands.length} ช่วง มีอยู่จริงในตาราง`, bands.length > 0,
   "ตารางว่าง สลิปจะคิดเพดานจากค่าตั้งต้น");

await sql.end();
console.log(bad === 0 ? "\nทุกหมวดที่เก็บสองที่ตรงกันหมด" : `\nไม่ผ่าน ${bad} ข้อ — แก้ให้ตรงก่อนให้ใครกดบันทึกหมวดนั้น`);
process.exit(bad === 0 ? 0 : 1);
