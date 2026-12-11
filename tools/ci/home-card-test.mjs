#!/usr/bin/env node
/*
 * การ์ด "ต้องทำ" และแถวสลิปบนหน้าแรกมือถือ ต้องไม่หลอกตา (รอบที่ 301)
 *
 *   node tools/ci/home-card-test.mjs
 *
 * ที่มา: web-smoke จอมือถือรอบที่ 300 บนระบบจริง
 *   1. หน้าแรกของฝ่ายบุคคลขึ้น "เลย 1319 / 1043 / 1014 วัน"
 *      ตัวเลขคือวันเริ่มงานของพนักงาน (E11, E10, E12) ไม่ใช่กำหนดส่งเอกสาร
 *      เพราะการ์ดอ่านช่อง date ที่มีไว้เรียงลำดับ ไปแสดงเป็นกำหนดส่ง
 *   2. แถว "สลิปค่าจ้างรอบพฤศจิกายน" ขึ้นทั้งที่ระบบจริงไม่มีสลิปแม้รอบเดียว
 *      เพราะป้ายรอบคิดจาก "เดือนก่อนหน้าเดือนนี้" ตรง ๆ ไม่ได้ถามว่าเผยแพร่แล้วหรือยัง
 *
 * เทสต์นี้อ่านซอร์สจริง ไม่ต้องมีฐานข้อมูล · แดงกับโค้ดเดิมทั้งสองข้อ
 */
import { readFileSync } from "node:fs";

let failed = 0;
const check = (name, got, want) => {
  const ok = String(got) === String(want);
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(56)} ได้ ${String(got).padEnd(8)} ต้องได้ ${want}`);
};
const read = (p) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");

const home = read("src/components/mobile-home.tsx");
const notif = read("src/lib/notifications.ts");

/* ── ข้อ 1 · ป้าย "อีก/เลย N วัน" ต้องมาจากช่องกำหนดส่ง ไม่ใช่ช่องเรียงลำดับ ── */
check("Notice มีช่อง due แยกจาก date", /\n\s*due\?:\s*string;/.test(notif), true);
check("การ์ดอ่านป้ายจาก n.due", /dueText\(n\.due\)/.test(home), true);
check("การ์ดไม่อ่านป้ายจาก n.date อีก", /dueText\(n\.date\)/.test(home), false);
check("ไม่มีกำหนดจริงแล้วไม่ขึ้นป้ายเลย", /\{dueText\(n\.due\) && \(/.test(home), true);

/* เรื่องที่ไม่มีกำหนดจริงต้องไม่มีช่อง due — เอกสารพนักงานยังไม่ครบคือตัวที่พลาดรอบที่แล้ว */
const hrDoc = notif.slice(notif.indexOf('group: "เอกสารพนักงานยังไม่ครบ"'));
const hrDocBlock = hrDoc.slice(0, hrDoc.indexOf("});"));
check("การ์ดเอกสารพนักงานไม่มีกำหนดส่ง", /due:/.test(hrDocBlock), false);
check("การ์ดเอกสารพนักงานยังเรียงลำดับด้วยวันเริ่มงาน", /date:\s*e\.startedAt/.test(hrDocBlock), true);

/* เรื่องที่มีกำหนดจริงต้องมี due — ครบกำหนดทดลองงานเป็นตัวแทนของกลุ่มนี้ */
const prob = notif.slice(notif.indexOf('group: "ครบกำหนดทดลองงาน"'));
check("การ์ดครบกำหนดทดลองงานมีกำหนดส่ง", /due:\s*end,/.test(prob.slice(0, prob.indexOf("});"))), true);

/* ช่อง due ต้องถูกใส่ไว้หลายเรื่อง ไม่ใช่ใส่ที่เดียวแล้วจบ (ใบเสนอราคา ใบแจ้งหนี้ งาน ทดลองงาน ฯลฯ) */
const dueCount = (notif.match(/^\s*due:\s/gm) ?? []).length;
check("เรื่องที่มีกำหนดจริงใส่ due ครบหลายจุด", dueCount >= 6, true);

/* ── ข้อ 2 · แถวสลิปต้องอ่านจากรอบที่เผยแพร่แล้ว ── */
check("แถวสลิปไม่คิดรอบจากเดือนก่อนหน้าแล้ว",
  /now\.getMonth\(\) === 0 \? now\.getFullYear\(\) - 1/.test(home), false);
check("แถวสลิปอ่านรอบที่เผยแพร่แล้วจากที่เก็บฝ่ายบุคคล",
  /sp\.dayPublished\s*:\s*sp\.published/.test(home), true);
check("แถวสลิปอ่านบรรทัดสลิปของตัวเองจากฐานข้อมูลด้วย",
  /useMySlipLines\(\)/.test(home), true);
check("ไม่มีรอบที่เผยแพร่แล้วก็ไม่ขึ้นแถวนี้",
  /policy\.type !== "intern" && slipMonth !== ""/.test(home), true);
check("แยกกลุ่มจ่ายรายวัน/รายเดือนตอนหารอบ",
  /policy\.type === "probat"/.test(home) && /\(x\.group === "day"\) === day/.test(home), true);

console.log(failed === 0 ? "\nหน้าแรกมือถือบอกตามจริงแล้ว" : `\nไม่ผ่าน ${failed} ข้อ`);
process.exit(failed === 0 ? 0 : 1);
