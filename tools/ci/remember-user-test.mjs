#!/usr/bin/env node
/*
 * "จดจำอุปกรณ์นี้" ต้องอยู่รอดข้ามการออกจากระบบ (รอบที่ 314)
 *
 *   node tools/ci/remember-user-test.mjs
 *
 * อ่านไฟล์อย่างเดียว
 *
 * เจอจริง 11 ธ.ค. 2569: ถูกตัดเซสชันเพราะทิ้งหน้าจอไว้นาน แล้วช่องชื่อผู้ใช้ว่างเปล่า
 * ทั้งที่ติ๊ก "จดจำอุปกรณ์นี้" ไว้ — เพราะ clearSession ล้างคีย์นั้นทิ้งไปด้วย
 * ตั้งแต่มีการตัดเซสชันอัตโนมัติ (รอบที่ 307) อาการนี้เกิดบ่อยกว่าเดิมมาก
 */
import { readFileSync } from "node:fs";

let failed = 0;
const check = (name, ok, why = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name}${ok ? "" : " — " + why}`);
};

const local = readFileSync("src/lib/local-data.ts", "utf8");
const login = readFileSync("src/components/login-form.tsx", "utf8");

/* ตัดคอมเมนต์ออกก่อน ไม่งั้นชื่อคีย์ที่อยู่ในคำอธิบายจะถูกนับว่าเป็นโค้ด */
const code = local.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const keys = /const SESSION_KEYS = \[([\s\S]*?)\]/.exec(code)?.[1] ?? "";

check("ออกจากระบบแล้วยังจำชื่อผู้ใช้ไว้",
  !/remember-user/.test(keys),
  "clearSession ยังล้างคีย์จดจำอุปกรณ์ ช่องชื่อผู้ใช้จะว่างทุกครั้งที่ถูกตัดเซสชัน");

check("ยังล้างของที่บอกว่าใครใช้อยู่",
  /role\.v1/.test(keys) && /staff-emp/.test(keys),
  "ต้องลืมบทบาทและพนักงานที่เลือกไว้ ไม่งั้นคนถัดไปรับช่วงต่อ");

check('"ล้างข้อมูลทั้งหมดในเครื่องนี้" ยังลบชื่อที่จำไว้ด้วย',
  /PREFIXES\.some\(\(p\) => k\.startsWith\(p\)\)/.test(code),
  "ต้องมีทางลืมทั้งเครื่องสำหรับคนที่ต้องการ");

check("หน้าเข้าสู่ระบบยังไม่เก็บรหัสผ่าน",
  /เก็บแค่ชื่อผู้ใช้ ไม่เก็บรหัสผ่าน/.test(login)
  && !/localStorage\.setItem\([^)]*password/i.test(login),
  "ห้ามเก็บรหัสผ่านลงเครื่องเด็ดขาด");

console.log(failed === 0 ? "\nผลรวม: ผ่านทั้งหมด" : `\nผลรวม: ไม่ผ่าน ${failed} ข้อ`);
process.exit(failed === 0 ? 0 : 1);
