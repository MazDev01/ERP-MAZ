#!/usr/bin/env node
/*
 * วันหยุดต้องมีต้นทางเดียว — ตาราง holidays (รอบที่ 319)
 *
 *   node tools/ci/holiday-source-test.mjs
 *
 * อ่านไฟล์อย่างเดียว
 *
 * วันหยุดเก็บสองที่
 *   ตาราง holidays            ฐานข้อมูลใช้คิดวันทำงาน วันลา และอัตราโอทีวันหยุด
 *   system_settings.holidays  หน้าจอและสูตรฝั่งเว็บใช้
 *
 * เจอจริง 14 ธ.ค. 2569: ลงวันหยุดปี 2570 ลงตารางอย่างเดียว ก้อนตั้งค่าว่างเปล่า
 * หน้าจอจึงถือว่า 1 ม.ค. 2570 เป็นวันทำงาน หักวันลาและขึ้นว่าขาดงานผิด
 * และอันตรายกว่านั้น syncHolidays ลบวันในตารางที่ไม่มีในก้อนตั้งค่าทิ้ง
 * ฝ่ายบุคคลกดแก้หน้าวันหยุดครั้งเดียว วันหยุดทั้งปีหายได้
 */
import { readFileSync } from "node:fs";

let failed = 0;
const check = (name, ok, why = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name}${ok ? "" : " — " + why}`);
};

const set = readFileSync("src/lib/system-settings.ts", "utf8");
const cat = readFileSync("src/lib/supabase/catalog.ts", "utf8");

check("ตอนโหลดค่าตั้งค่า ดึงวันหยุดจากตารางมาทับ",
  /fetchHolidays\(\)/.test(set),
  "ไม่ได้เรียก fetchHolidays ก้อนตั้งค่าจะดริฟต์จากตารางได้อีก");

check("ทับเฉพาะเมื่ออ่านตารางได้จริง",
  /days && Object\.keys\(days\)\.length/.test(set),
  "อ่านตารางพลาดแล้วไปล้างวันหยุดในเครื่องทิ้ง จะร้ายกว่าเดิม");

check("ทำแบบเดียวกับเพดานประกันสังคม",
  /ssCeiling: bands/.test(set) && /holidays: days/.test(set),
  "สองเรื่องนี้ต้องใช้วิธีเดียวกัน ไม่งั้นคนอ่านโค้ดสับสน");

check("ยังมีตัวซิงก์กลับไปที่ตารางเวลาแก้บนหน้าจอ",
  /export async function syncHolidays/.test(cat) && /syncHolidays\(/.test(set),
  "แก้บนหน้าจอแล้วตารางไม่ตาม ฐานข้อมูลจะคิดวันทำงานผิด");

check("fetchHolidays ถูกใช้งานจริง ไม่ใช่โค้ดตาย",
  /export async function fetchHolidays/.test(cat) && /fetchHolidays/.test(set),
  "เคยมีอยู่แต่ไม่มีใครเรียกมาตั้งแต่ต้น");

console.log(failed === 0 ? "\nผลรวม: ผ่านทั้งหมด" : `\nผลรวม: ไม่ผ่าน ${failed} ข้อ`);
process.exit(failed === 0 ? 0 : 1);
