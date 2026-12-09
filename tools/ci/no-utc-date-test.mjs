#!/usr/bin/env node
/*
 * ชุดทดสอบ "ห้ามเอาวันของ UTC มาใช้เป็นวันของงาน" (รอบที่ 293)
 *
 *   node tools/ci/no-utc-date-test.mjs
 *
 * ไม่ต้องใช้ฐานข้อมูล — อ่านไฟล์ในโค้ดอย่างเดียว
 *
 * ที่มา: `new Date().toISOString().slice(0, 10)` ให้ "วันของ UTC"
 * เวลาไทยเร็วกว่า UTC 7 ชั่วโมง ตั้งแต่เที่ยงคืนถึงเกือบเจ็ดโมงเช้า
 * สองอย่างนี้จึงเป็นคนละวัน ใบที่ปฏิเสธตอนตีหนึ่งจะถูกบันทึกว่าเป็นของวันก่อนหน้า
 * แล้วรายงานรายวันกับการนับวันยืนราคาเคลื่อนไปทั้งใบ
 *
 * ของที่ถูกต้องคือ todayIso() ใน src/lib/format.ts ซึ่งคิดจากเวลาไทย
 * หรือเลื่อนเวลาเองก่อนตัด เช่น new Date(Date.now() + 7 * 3_600_000)
 *
 * ชุดนี้ต้องแดงกับโค้ดเดิม (พบ 3 จุด) และเขียวกับโค้ดใหม่
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = "src";
/* จับเฉพาะ "เวลานี้" ที่ไม่ได้เลื่อนโซนเวลาก่อนตัดเอาแค่วัน */
const BAD = [
  /new Date\(\)\.toISOString\(\)\.slice\(\s*0\s*,\s*10\s*\)/,
  /new Date\(\)\.toISOString\(\)\.split\(["']T["']\)\s*\[\s*0\s*\]/,
  /new Date\(Date\.now\(\)\)\.toISOString\(\)\.slice\(\s*0\s*,\s*10\s*\)/,
];

const files = [];
(function walk(dir) {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) walk(p);
    else if (/\.(ts|tsx)$/.test(p)) files.push(p);
  }
})(ROOT);

const hits = [];
for (const f of files) {
  const lines = readFileSync(f, "utf8").split(/\r?\n/);
  lines.forEach((line, i) => {
    const code = line.replace(/\/\*.*?\*\//g, "");
    if (/^\s*(\/\/|\*)/.test(code)) return; /* คอมเมนต์ไม่นับ */
    if (BAD.some((re) => re.test(code))) hits.push(`${f}:${i + 1} ${line.trim().slice(0, 90)}`);
  });
}

console.log(`ไฟล์ที่ตรวจ ${files.length} ไฟล์`);
if (hits.length) {
  console.log(`ไม่ผ่าน พบการใช้วันของ UTC ${hits.length} จุด`);
  for (const h of hits) console.log("   " + h);
  console.log("\nแก้เป็น todayIso() จาก src/lib/format.ts (คิดจากเวลาไทย)");
  process.exit(1);
}
console.log("ผ่าน  ไม่มีจุดที่เอาวันของ UTC มาใช้เป็นวันของงาน");
