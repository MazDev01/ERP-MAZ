#!/usr/bin/env node
/*
 * ฝั่งหน้าเว็บของสามข้อที่เจ้าของตัดสินในตั๋ว #53 (รอบที่ 308)
 *
 *   node tools/ci/pay-decisions-web-test.mjs
 *
 * อ่านไฟล์อย่างเดียว ไม่ต่อฐานข้อมูล
 * สองฝั่งต้องคิดเหมือนกัน ไม่งั้นสลิปกับหน้าคำนวณได้ตัวเลขไม่ตรงกัน
 */
import { readFileSync } from "node:fs";

let failed = 0;
const check = (name, ok, why = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name}${ok ? "" : " — " + why}`);
};

const hr = readFileSync("src/lib/hr-data.ts", "utf8");
const store = readFileSync("src/lib/leave-store.ts", "utf8");
const dialog = readFileSync("src/components/leave-dialog.tsx", "utf8");
const set = readFileSync("src/lib/system-settings.ts", "utf8");

/* ── ข้อ 4 · ปัดเศษประกันสังคมเป็นบาท ── */
check("หน้าเว็บปัดเงินสมทบเป็นบาท",
  /export function ssAmountOf[\s\S]{0,200}Math\.round\(ssBaseOf/.test(hr),
  "ยังปัดสองตำแหน่ง ตัวเลขจะไม่ตรงกับที่ฐานข้อมูลคิด");

check("ไม่เหลือ round2 ในสูตรเงินสมทบ",
  !/export function ssAmountOf[\s\S]{0,200}round2\(ssBaseOf/.test(hr),
  "ยังเรียก round2 อยู่");

/* ── ข้อ 5 · ค่าน้ำมันรถยนต์ ── */
check("ค่าตั้งต้นค่าน้ำมันในหน้าเว็บเป็น 5 บาท/กม.",
  /fuelPerKm:\s*5\b/.test(set),
  "ค่าตั้งต้นไม่ใช่ 5 — จะไม่ตรงกับค่าสำรองในฐานข้อมูล");

/* ── ข้อ 6 · พักร้อนหลังพ้นทดลองงาน ── */
check("มีตัวบอกวันแรกที่ใช้สิทธิ์ได้",
  /export function rightsStartOf\(/.test(store),
  "ไม่มี rightsStartOf");

check("ตัวบอกวันนั้นดูจาก fromProbat และวันพ้นทดลองงาน",
  /rightsStartOf[\s\S]{0,400}fromProbat/.test(store) && /rightsStartOf[\s\S]{0,400}probEnd\(/.test(store),
  "ไม่ได้อ่าน fromProbat หรือไม่ได้ใช้ probEnd");

check("กล่องยื่นใบลากั้นวันที่ก่อนมีสิทธิ์",
  /rightsStartOf\(type\)/.test(dialog) && /from < rightsFrom/.test(dialog),
  "กล่องยื่นไม่ได้กั้น ผู้ใช้จะถูกเซิร์ฟเวอร์ปฏิเสธหลังกดส่ง");

check("กั้นแล้วบอกวันที่เริ่มใช้สิทธิ์ได้ ไม่ใช่ปฏิเสธเปล่า",
  /เริ่มใช้สิทธิ์ได้ตั้งแต่/.test(dialog) && /blocked = true/.test(dialog),
  "ปฏิเสธโดยไม่บอกว่าใช้ได้เมื่อไร");

console.log(failed === 0 ? "\nผลรวม: ผ่านทั้งหมด" : `\nผลรวม: ไม่ผ่าน ${failed} ข้อ`);
process.exit(failed === 0 ? 0 : 1);
