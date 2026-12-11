#!/usr/bin/env node
/*
 * ฝั่งหน้าเว็บของค่าน้ำมันแยกตามประเภทรถ (รอบที่ 309 · #53 ข้อ 5)
 *
 *   node tools/ci/bike-fuel-web-test.mjs
 *
 * อ่านไฟล์อย่างเดียว · สองฝั่งต้องคิดเหมือนกัน ไม่งั้นยอดบนจอไม่ตรงกับที่จ่ายจริง
 */
import { readFileSync } from "node:fs";

let failed = 0;
const check = (name, ok, why = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name}${ok ? "" : " — " + why}`);
};

const data = readFileSync("src/lib/expense-data.ts", "utf8");
const set = readFileSync("src/lib/system-settings.ts", "utf8");
const page = readFileSync("src/components/expense-page.tsx", "utf8");
const mob = readFileSync("src/components/expense-mobile.tsx", "utf8");
const sb = readFileSync("src/lib/supabase/expense.ts", "utf8");
const rates = readFileSync("src/components/admin-rates-page.tsx", "utf8");

check("ค่าตั้งต้นมอเตอร์ไซค์ 2.5 บาท/กม.",
  /fuelPerKmBike:\s*2\.5\b/.test(set), "ไม่มีค่าตั้งต้น fuelPerKmBike 2.5");

check("อัตราเลือกตามประเภทรถ ไม่ใช่ค่าเดียวทั้งระบบ",
  /fuelRate\s*=\s*\(v: Vehicle[^)]*\)[\s\S]{0,160}fuelPerKmBike[\s\S]{0,60}fuelPerKm\b/.test(data),
  "fuelRate ยังคืนค่าเดียว");

check("ไม่ระบุประเภทคิดเป็นรถยนต์",
  /fuelRate\s*=\s*\(v: Vehicle = "car"/.test(data),
  "ใบเก่าที่ไม่มีประเภทรถจะคิดผิด");

check("ยอดต่อแถวและยอดรวมรับประเภทรถ",
  /export function fuelAmount\(row: FuelRow, v: Vehicle/.test(data)
  && /export function fuelTotal\(rows: FuelRow\[\], v: Vehicle/.test(data),
  "fuelAmount หรือ fuelTotal ยังไม่รับประเภทรถ");

check("ยอดรวมของทั้งใบใช้ประเภทรถของใบนั้น",
  /claimParts[\s\S]{0,200}fuelTotal\(claim\.fuel, claim\.vehicle/.test(data)
  && /claimTotal[\s\S]{0,200}fuelTotal\(claim\.fuel, claim\.vehicle/.test(data),
  "claimParts หรือ claimTotal ยังคิดเป็นรถยนต์เสมอ");

check("หน้าใบเบิกมีช่องเลือกประเภทรถ",
  /id="vehicle"/.test(page) && /setClaimField\(month, "vehicle"/.test(page),
  "ไม่มีช่องเลือก ผู้ใช้เปลี่ยนประเภทรถไม่ได้");

check("ช่องเลือกบอกอัตราของแต่ละประเภทให้เห็น",
  /fuelRate\("car"\)/.test(page) && /fuelRate\("bike"\)/.test(page),
  "ผู้ใช้ต้องเดาเองว่าเลือกแล้วได้กิโลละเท่าไร");

check("ใบที่ยื่นแล้วยังเห็นว่าเป็นรถประเภทไหน",
  /VEHICLE_LABEL\[vehicle\]/.test(page),
  "ใบที่ล็อกแล้วไม่บอกประเภทรถ ผู้อนุมัติตรวจยอดไม่ได้");

check("จอมือถือคิดตามประเภทรถเหมือนจอคอม",
  /fuelTotal\(claim\.fuel, claim\.vehicle/.test(mob) && /fuelAmount\(row, vehicle\)/.test(mob),
  "สองจอจะได้ยอดไม่ตรงกัน");

check("อ่านและส่งประเภทรถกับฐานข้อมูล",
  /vehicle: row\.vehicle === "bike"/.test(sb) && /p_vehicle: claim\.vehicle/.test(sb),
  "ไม่ได้อ่านหรือไม่ได้ส่ง vehicle");

check("หน้าตั้งค่าอัตราแก้ค่าน้ำมันมอเตอร์ไซค์ได้",
  /key: "fuelPerKmBike"/.test(rates),
  "ฝ่ายบุคคลแก้อัตราเองไม่ได้ ต้องมาแก้โค้ด");

console.log(failed === 0 ? "\nผลรวม: ผ่านทั้งหมด" : `\nผลรวม: ไม่ผ่าน ${failed} ข้อ`);
process.exit(failed === 0 ? 0 : 1);
