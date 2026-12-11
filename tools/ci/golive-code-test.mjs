#!/usr/bin/env node
/*
 * สองข้อของด่านก่อนเปิดใช้จริงที่แก้ด้วยโค้ดได้ (รอบที่ 307 · ตั๋ว #27 ข้อ 3 และ 7)
 *
 *   node tools/ci/golive-code-test.mjs
 *
 * อ่านไฟล์อย่างเดียว ไม่ต่อฐานข้อมูล ไม่เปิดเบราว์เซอร์
 * (tools/golive-check.mjs ตรวจสองข้อนี้ด้วย แต่ต้องมีฐานข้อมูลและรายการรหัสที่หลุด
 *  ชุดนี้จึงยืนด้วยตัวเองใน CI ไว้กันของเดิมกลับมา)
 *
 * 1. รหัสผ่านโหมดเดโมเคยเขียนไว้ตรง ๆ ในหน้าล็อกอิน รหัสจึงติดไปใน bundle
 *    ที่ใครเปิดดูจากเบราว์เซอร์ก็อ่านได้ ต้องอ่านจาก env และไม่ตั้ง = เข้าไม่ได้
 *
 * 2. เดิมปิดแท็บเท่านั้นที่ออกจากระบบ เครื่องที่ใช้ร่วมกันเปิดค้างได้ทั้งวัน
 *    ต้องตัดเซสชันเมื่อทิ้งไว้นาน และบอกผู้ใช้ว่าถูกตัดเพราะอะไร
 */
import { readFileSync } from "node:fs";

let failed = 0;
const check = (name, ok, why = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name}${ok ? "" : " — " + why}`);
};

const login = readFileSync("src/components/login-form.tsx", "utf8");
const local = readFileSync("src/lib/local-data.ts", "utf8");
const shell = readFileSync("src/components/app-shell.tsx", "utf8");

/* ── 1. ไม่มีรหัสผ่านเขียนตรง ๆ ในหน้าล็อกอิน ── */
check("รหัสเดโมอ่านจาก env ไม่เขียนในไฟล์",
  /const DEMO_PASSWORD = process\.env\.NEXT_PUBLIC_DEMO_PASSWORD/.test(login),
  "DEMO_PASSWORD ไม่ได้อ่านจาก env — ค่าจะติดไปใน bundle");

check("ไม่มีรหัสเป็นข้อความตรง ๆ ในหน้าล็อกอิน",
  !/const DEMO_PASSWORD\s*=\s*["'`]/.test(login),
  "ยังมีค่ารหัสเขียนไว้ในไฟล์");

check("ไม่ตั้ง env แล้วเข้าโหมดเดโมไม่ได้",
  /if \(!DEMO_PASSWORD \|\| password !== DEMO_PASSWORD\)/.test(login),
  "รหัสว่างจะเทียบผ่าน ใครกดเข้าสู่ระบบด้วยช่องว่างก็เข้าได้");

/* ── 2. ตัดเซสชันเมื่อไม่ได้ใช้งาน ── */
check("มีเวลาตัดเซสชันเป็นตัวเลขในโค้ด",
  /export const SESSION_IDLE_MS = \d/.test(local),
  "ไม่มี SESSION_IDLE_MS");

check("จดเวลาใช้งานล่าสุดและถามได้ว่าหมดอายุหรือยัง",
  /export function touchSession\(\)/.test(local) && /export function sessionExpired\(\)/.test(local),
  "ขาด touchSession หรือ sessionExpired");

check("เข้าสู่ระบบแล้วเริ่มนับเวลาใหม่",
  /export function signIn\(\)\s*\{\s*touchSession\(\);/.test(local.replace(/\r/g, "")),
  "signIn ไม่ได้จดเวลา เซสชันแรกจะไม่มีจุดเริ่มนับ");

check("ออกจากระบบแล้วลบเวลาที่จดไว้",
  /removeItem\(SEEN_KEY\)/.test(local),
  "clearSession ไม่ลบ SEEN_KEY — คนถัดไปรับช่วงเวลาเดิมไปนับต่อ");

check("เซสชันหมดอายุแล้วล้างแล้วพาไปหน้าเข้าสู่ระบบ",
  /sessionExpired\(\)/.test(shell) && /clearSession\(\)/.test(shell) && /\/login\?idle=1/.test(shell),
  "เปลือกหน้าจอไม่ได้ตัดเซสชัน หรือไม่ได้บอกเหตุผ่าน ?idle=1");

check("ถามเป็นช่วง ๆ และถามทันทีที่กลับมาเปิดแท็บ",
  /setInterval\(kick/.test(shell) && /visibilitychange/.test(shell),
  "ใช้ตัวจับเวลาเดียวจะเพี้ยนเมื่อเครื่องหลับหรือแท็บถูกพัก");

check("ยังใช้งานอยู่แล้วไม่ถูกตัด",
  /addEventListener\(m, touchSession/.test(shell),
  "ไม่ได้จดเวลาจากการขยับของผู้ใช้ — คนที่กำลังพิมพ์งานจะถูกเตะออก");

check("หน้าล็อกอินบอกเหตุว่าถูกตัดเพราะทิ้งไว้นาน",
  /MSG_IDLE/.test(login) && /idle.*===\s*"1"/.test(login),
  "ผู้ใช้จะเห็นแค่หน้าล็อกอินเปล่า ไม่รู้ว่าเกิดอะไรขึ้น");

console.log(failed === 0 ? "\nผลรวม: ผ่านทั้งหมด" : `\nผลรวม: ไม่ผ่าน ${failed} ข้อ`);
process.exit(failed === 0 ? 0 : 1);
