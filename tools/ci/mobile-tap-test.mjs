#!/usr/bin/env node
/*
 * ปุ่มและช่องกรอกบนมือถือต้องไม่เล็กกว่านิ้ว (รอบที่ 302 · Q5)
 *
 *   node tools/ci/mobile-tap-test.mjs
 *
 * อ่านไฟล์อย่างเดียว ไม่ต่อฐานข้อมูล ไม่เปิดเบราว์เซอร์
 * เทียบกับต้นแบบ dose-erp-maz/mobile แล้วพบว่า
 *   .field-control สูง 38px เตี้ยกว่าปุ่มบนมือถือ (42px) และกว่าต้นแบบ (46px)
 *   ปุ่มแถบเครื่องมือของช่องรายละเอียด (rich-editor) กว้างยาว 36px
 * สองจุดนี้อยู่ที่เดียวแต่ใช้ทั้งระบบ แก้ที่นี่ครั้งเดียวจึงครอบทุกฟอร์ม
 */
import { readFileSync } from "node:fs";

let failed = 0;
const check = (name, ok, why = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name}${ok ? "" : " — " + why}`);
};

const css = readFileSync("src/app/globals.css", "utf8");
const rich = readFileSync("src/components/rich-editor.tsx", "utf8");

/* ── ช่องกรอกมาตรฐาน ── */
check(".field-control จอกว้างยังสูง 38px เท่าเดิม",
  /\.field-control\s*\{[^}]*height:\s*38px/.test(css),
  "ความสูงบนจอกว้างถูกเปลี่ยน ฟอร์มหลายช่องจะสูงเกินไป");

const mobileBlock = css.match(/@media\s*\(max-width:\s*639px\)\s*\{\s*\.field-control\s*\{([^}]*)\}/);
check("มือถือ (≤639px) ช่องกรอกสูงอย่างน้อย 44px",
  Boolean(mobileBlock) && Number((mobileBlock[1].match(/height:\s*(\d+)px/) ?? [])[1] ?? 0) >= 44,
  "ไม่พบกติกามือถือของ .field-control หรือยังเตี้ยกว่า 44px");

/* ── ปุ่มแถบเครื่องมือของช่องรายละเอียด ── */
check("ปุ่มแถบเครื่องมือสูง 44px บนมือถือ และ 36px บนจอกว้าง",
  /h-11[^`]*sm:h-9/.test(rich),
  "rich-editor ยังใช้ h-9 อย่างเดียว ปุ่มจะเหลือ 36px บนมือถือ");
check("ปุ่มไอคอนของแถบเครื่องมือกว้าง 44px บนมือถือ",
  /w-11\s+sm:w-9/.test(rich),
  "ปุ่มไอคอนยังกว้าง 36px บนมือถือ");

console.log(failed === 0 ? "\nปุ่มและช่องกรอกบนมือถือได้ขนาด — ผ่านทุกข้อ" : `\nไม่ผ่าน ${failed} ข้อ`);
process.exit(failed === 0 ? 0 : 1);
