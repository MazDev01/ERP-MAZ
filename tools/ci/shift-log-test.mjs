#!/usr/bin/env node
/*
 * เปลี่ยนกะเฉพาะบทบาทแล้วต้องมีร่องรอยในประวัติการตั้งค่า (รอบที่ 311 · ผลทดสอบ ATT-SET-06)
 *
 *   node tools/ci/shift-log-test.mjs
 *
 * อ่านไฟล์อย่างเดียว ไม่ต่อฐานข้อมูล
 *
 * ของเดิมเทียบเฉพาะช่องเดี่ยวใน SCHED_LABEL ส่วน schedule.shifts เป็นวัตถุซ้อน
 * ฝ่ายบุคคลจึงเปลี่ยนเวลาเข้างานของคนกลุ่มหนึ่งได้โดยประวัติการตั้งค่าว่างเปล่า
 * ไม่มีใครรู้ว่าใครเปลี่ยนกะของบทบาทไหนเป็นอะไร
 */
import { readFileSync } from "node:fs";

let failed = 0;
const check = (name, ok, why = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name}${ok ? "" : " — " + why}`);
};

const page = readFileSync("src/components/admin-attendance-page.tsx", "utf8");
const set = readFileSync("src/lib/system-settings.ts", "utf8");

check("มีตัวอธิบายการเปลี่ยนกะเฉพาะบทบาท",
  /function describeShifts\(/.test(page),
  "ไม่มี describeShifts");

check("ประวัติของหมวดเวลาทำงานรวมการเปลี่ยนกะด้วย",
  /function describeSched[\s\S]{0,400}describeShifts\(a, b\)/.test(page),
  "describeSched ไม่ได้เรียก describeShifts ประวัติจะยังว่างเหมือนเดิม");

check("บอกชื่อบทบาทเป็นภาษาคน ไม่ใช่รหัส",
  /describeShifts[\s\S]{0,700}roleName\(k\)/.test(page),
  "ขึ้นเป็น maid แทน แม่บ้าน คนอ่านประวัติไม่รู้ว่าใคร");

check("บอกค่าเดิมและค่าใหม่",
  /describeShifts[\s\S]{0,700}\$\{at\(fa, k\)\} → \$\{at\(fb, k\)\}/.test(page),
  "ไม่บอกว่าเปลี่ยนจากอะไรเป็นอะไร");

check("แยกกรณีตั้งกะใหม่และเลิกใช้กะ",
  /ตั้งกะของ/.test(page) && /เลิกใช้กะของ/.test(page),
  "สามกรณีนี้ต้องอ่านออกต่างกัน ไม่งั้นเลิกใช้กะจะดูเหมือนเปลี่ยนเวลา");

check("ไม่เหลือตัวบันทึกกะที่ไม่มีใครเรียกแล้ว",
  !/export function saveRoleShift\(/.test(set),
  "saveRoleShift ยังอยู่ทั้งที่ไม่มีใครเรียกตั้งแต่ 1 ธ.ค. 2569");

console.log(failed === 0 ? "\nผลรวม: ผ่านทั้งหมด" : `\nผลรวม: ไม่ผ่าน ${failed} ข้อ`);
process.exit(failed === 0 ? 0 : 1);
