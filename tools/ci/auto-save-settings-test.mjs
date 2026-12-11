#!/usr/bin/env node
/*
 * หน้าตั้งค่าบันทึกเองเมื่อหยุดแก้ (รอบที่ 311 · เจ้าของสั่ง 11 ธ.ค. 2569)
 *
 *   node tools/ci/auto-save-settings-test.mjs
 *
 * อ่านไฟล์อย่างเดียว · ของเดิมทุกหน้าเป็นร่าง + ปุ่มบันทึก
 *
 * สามหน้ายังกดเองโดยตั้งใจ เพราะบันทึกของที่ไม่ใช่ค่าตั้งค่าไปพร้อมกัน
 *   เวลาทำงานและจุดลงเวลา  พิกัดอยู่คนละตาราง และมีช่องวันที่เริ่มใช้ค่าใหม่
 *   การลา                   สิทธิ์วันลารายคนเก็บคนละที่
 *   ตำแหน่งและสายอนุมัติ    บันทึกแล้วต้องส่งสายอนุมัติขึ้นฐานข้อมูลต่ออีกขั้น
 */
import { readFileSync } from "node:fs";

let failed = 0;
const check = (name, ok, why = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name}${ok ? "" : " — " + why}`);
};
const read = (f) => readFileSync(f, "utf8");

const ui = read("src/components/admin-ui.tsx");
const sett = read("src/lib/system-settings.ts");

/* ── ตัวกลาง ── */
check("ฮุกร่างบันทึกเองเมื่อหยุดแก้",
  /useEffect\([\s\S]{0,400}setTimeout\([\s\S]{0,200}void save\(\)/.test(ui),
  "ไม่มีตัวบันทึกเองในฮุก");

check("หน่วงก่อนเขียน ไม่เขียนทุกตัวอักษร",
  /void save\(\)[\s\S]{0,120}\}, 900\)/.test(ui),
  "ไม่มีการหน่วง ประวัติการตั้งค่าจะท่วมและค่ากลางทางจะถูกเขียน");

check("ค่าที่ยังกรอกไม่ถูกไม่ถูกเขียนขึ้นฐานข้อมูล",
  /if \(!auto \|\| !dirty \|\| invalid\(draft\)\) return;/.test(ui),
  "ไม่ได้กันค่าที่ยังไม่ถูกต้อง");

check("เขียนไม่ผ่านแล้วไม่วนเขียนซ้ำไม่จบ",
  /tried\.current === now/.test(ui),
  "ไม่มีตัวกันเขียนซ้ำค่าเดิม");

check("ปิดบันทึกเองได้สำหรับหน้าที่มีลำดับของตัวเอง",
  /auto = true,/.test(ui),
  "ไม่มีสวิตช์ปิด");

check("การเขียนค่าตั้งค่าเรียงคิวทีละก้อน",
  /let queue: Promise<unknown>/.test(sett) && /queue = mine\.catch/.test(sett),
  "สองหมวดที่บันทึกเองพร้อมกันจะเขียนทับกัน (ATT-P10)");

/* ── หน้าที่ต้องบันทึกเอง ── */
for (const [f, label] of [
  ["company", "ข้อมูลบริษัท"],
  ["doc-numbers", "เลขที่เอกสาร"],
  ["holidays", "วันหยุดบริษัท"],
  ["options", "ตัวเลือกในรายการ"],
  ["rates", "อัตราและภาษี"],
]) {
  const src = read(`src/components/admin-${f}-page.tsx`);
  /* ดูเฉพาะก้อน <SaveBar … /> ไม่ใช่ทั้งไฟล์ — คอมโพเนนต์อื่นในหน้าเดียวกันก็มี onSave ของตัวเอง */
  const from = src.indexOf("<SaveBar");
  const bar = src.slice(from, src.indexOf("/>", from) + 2);
  check(`${label} ไม่มีปุ่มบันทึกแล้ว`, !/onSave=/.test(bar),
    "ยังส่ง onSave เข้าแถบ ปุ่มจะยังโผล่");
  check(`${label} บอกสถานะกำลังบันทึก`, /saving=/.test(bar),
    "ผู้ใช้ไม่รู้ว่าระบบเขียนให้แล้วหรือยัง");
}

/* ── หน้าที่ยังกดเองโดยตั้งใจ ── */
for (const [f, label] of [
  ["attendance", "เวลาทำงานและจุดลงเวลา"],
  ["leave", "การลา"],
  ["positions", "ตำแหน่งและสายอนุมัติ"],
]) {
  const src = read(`src/components/admin-${f}-page.tsx`);
  check(`${label} ปิดบันทึกเองไว้`, /, false\);/.test(src),
    "หมวดนี้จะถูกบันทึกเองทั้งที่ยังเขียนของอย่างอื่นไม่เสร็จ");
}

console.log(failed === 0 ? "\nผลรวม: ผ่านทั้งหมด" : `\nผลรวม: ไม่ผ่าน ${failed} ข้อ`);
process.exit(failed === 0 ? 0 : 1);
