#!/usr/bin/env node
/*
 * ตัวหารของสูตรคิดเงินต้องเป็นไปตามที่เจ้าของตัดสิน (รอบที่ 315 · #53 ข้อ 1 และ 2)
 *
 *   node tools/ci/late-divisor-test.mjs
 *
 * อ่านไฟล์อย่างเดียว
 *
 * เจ้าของตัดสิน 11 ธ.ค. 2569 ว่าคงของเดิมตามที่ฝ่ายบุคคลตอบ
 *   มาสาย   หารด้วยจำนวนวันทำงานต่อเดือน (ตั้งต้น 22)
 *   ขาดงาน  หารด้วย 30
 *   ค่าล่วงเวลา หารด้วย 30
 * ตัวหารคนละตัวโดยตั้งใจ ห้ามไปทำให้เท่ากัน
 *
 * ชุดนี้มีเพราะคอมเมนต์ของสูตรหักมาสายเคยเขียนว่า "เงินเดือน ÷ 30 ÷ 8 ÷ 60"
 * ซึ่งไม่ตรงกับโค้ด ใครแก้ตามคอมเมนต์ยอดหักจะเพี้ยนทันที (แก้ 14 ธ.ค. 2569)
 */
import { readFileSync } from "node:fs";

let failed = 0;
const check = (name, ok, why = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name}${ok ? "" : " — " + why}`);
};

const hr = readFileSync("src/lib/hr-data.ts", "utf8");
const body = (name) => {
  const i = hr.indexOf(`export function ${name}(`);
  return i < 0 ? "" : hr.slice(i, hr.indexOf("\n}", i));
};

/* ── ตัวเลขในโค้ด ── */
check("ค่าแรงรายวันหารด้วยจำนวนวันทำงานที่ตั้งค่าได้",
  /workDaysPerMonth \|\| 22/.test(body("dailyRateIn")),
  "dailyRateIn ต้องหารด้วย rates.workDaysPerMonth ไม่ใช่เลขตายตัว");

check("หักมาสายคิดจากค่าแรงรายวัน ไม่ใช่หาร 30",
  /const perDay = dailyRateIn\(e, c\)/.test(body("lateDeduction"))
  && !/HR_OT_DIVISOR\.days/.test(body("lateDeduction")),
  "มาสายต้องหาร 22 ตามที่เจ้าของตัดสิน (#53 ข้อ 2)");

check("หักมาสายหารชั่วโมงทำงานต่อวัน ไม่ใช่เลข 8 ตายตัว",
  /perDay \/ HR_OT_DIVISOR\.hours \/ 60/.test(body("lateDeduction")),
  "ต้องใช้ HR_OT_DIVISOR.hours ซึ่งคิดจากเวลาทำงานที่ตั้งไว้");

check("ค่าล่วงเวลารายชั่วโมงยังหารด้วย 30",
  /base \/ HR_OT_DIVISOR\.days \/ HR_OT_DIVISOR\.hours/.test(body("hourly")),
  "ค่าล่วงเวลาต้องหาร 30 ตามที่เจ้าของตัดสิน (#53 ข้อ 1)");

check("ตัวหารวันของค่าล่วงเวลาและขาดงานเป็น 30",
  /days: 30,/.test(hr), "HR_OT_DIVISOR.days ต้องเป็น 30");

/* ── คอมเมนต์ต้องไม่ขัดกับโค้ด ── */
const doc = hr.slice(hr.indexOf("เงินที่หักเพราะมาสาย"), hr.indexOf("export function lateDeduction("));
check("คอมเมนต์ของสูตรหักมาสายไม่เขียนว่าหาร 30",
  !/เงินเดือน ÷ 30 ÷ 8 ÷ 60/.test(doc),
  "คอมเมนต์เก่ากลับมาแล้ว — คนแก้ตามจะทำให้ยอดหักเพี้ยน");

check("คอมเมนต์บอกว่าหารด้วยจำนวนวันทำงานต่อเดือน",
  /จำนวนวันทำงานต่อเดือน/.test(doc),
  "คอมเมนต์ต้องบอกตัวหารที่ใช้จริง");

check("คอมเมนต์เตือนว่าตัวหารคนละตัวโดยตั้งใจ",
  /ห้ามไปทำให้เท่ากัน/.test(doc),
  "ไม่งั้นคนถัดไปจะ \"แก้\" ให้เท่ากันแล้วผิดคำตัดสินของเจ้าของ");

console.log(failed === 0 ? "\nผลรวม: ผ่านทั้งหมด" : `\nผลรวม: ไม่ผ่าน ${failed} ข้อ`);
process.exit(failed === 0 ? 0 : 1);
