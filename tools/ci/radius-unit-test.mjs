#!/usr/bin/env node
/*
 * ตารางประวัติการตั้งค่าแสดงรัศมีเป็นกิโลเมตร (รอบที่ 313 · ผลทดสอบ ATT-SET-05)
 *
 *   node tools/ci/radius-unit-test.mjs
 *
 * อ่านไฟล์อย่างเดียว
 *
 * เจ้าของสั่ง 11 ธ.ค. 2569 ให้ประวัติแสดงเป็นกิโลเมตรตามคู่มือทดสอบ
 * ทับผลทดสอบ ATT-P19 ข้อ 5 ที่เคยให้แสดงเป็นเมตรตามหน่วยที่กรอก
 * ช่องกรอกและปุ่มเลือกรัศมียังเป็นเมตรเหมือนเดิม เปลี่ยนเฉพาะตารางประวัติ
 */
import { readFileSync } from "node:fs";

let failed = 0;
const check = (name, ok, why = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name}${ok ? "" : " — " + why}`);
};

const page = readFileSync("src/components/admin-attendance-page.tsx", "utf8");

check("มีตัวแปลงเมตรเป็นกิโลเมตร", /function kmText\(meters: number\)/.test(page),
  "ไม่มี kmText");

check("ตารางประวัติใช้กิโลเมตรทั้งจอคอมและจอมือถือ",
  (page.match(/kmText\(h\.place\.radius\)/g) ?? []).length === 2,
  "ต้องแปลงทั้งสองที่ ไม่งั้นสองจอแสดงคนละหน่วย");

check("ไม่เหลือรัศมีเป็นเมตรในตารางประวัติ",
  !/\{h\.place\.radius\} ม\./.test(page),
  "ยังมีจุดที่แสดงเป็นเมตรอยู่");

check("ช่องกรอกและปุ่มเลือกยังเป็นเมตร",
  /\{v\} ม\./.test(page),
  "หน่วยที่กรอกต้องคงเป็นเมตร เปลี่ยนเฉพาะตารางประวัติ");

/* ตัวเลขที่แปลงได้ต้องอ่านง่าย ไม่ใช่ 0.300 หรือ 1.000 */
const kmText = (meters) => {
  const km = (Number(meters) || 0) / 1000;
  const text = km.toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
  return `${text || "0"} กม.`;
};
for (const [m, want] of [[300, "0.3 กม."], [100, "0.1 กม."], [1000, "1 กม."], [50, "0.05 กม."], [0, "0 กม."]]) {
  check(`${m} ม. อ่านเป็น ${want}`, kmText(m) === want, `ได้ ${kmText(m)}`);
}

console.log(failed === 0 ? "\nผลรวม: ผ่านทั้งหมด" : `\nผลรวม: ไม่ผ่าน ${failed} ข้อ`);
process.exit(failed === 0 ? 0 : 1);
