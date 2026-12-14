#!/usr/bin/env node
/*
 * ยกเลิกใบลาที่ชุดทดสอบสร้างค้างไว้ ด้วยการกดปุ่มบนหน้าจริง (รอบที่ 317)
 *
 *   node --env-file=.env.local tools/qa/r317/cancel-leftover.mjs
 *
 * ยกเลิกผ่านหน้าจอ ไม่แก้ฐานข้อมูลตรง ๆ จะได้เดินตามกติกาของระบบทุกขั้น
 * ตรวจผลจากฐานข้อมูลตอนจบ ไม่เชื่อข้อความบนหน้าจอ (รอบก่อนอ่านผิดเพราะชื่อแท็บ)
 */
import { chromium } from "playwright";
import postgres from "postgres";

const BASE = process.env.QA_URL || "https://erp-maz.vercel.app";
const MARK = "ทดสอบระบบด้วยสคริปต์";
const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false, onnotice: () => {} });

const left = await sql`select no from public.leave_requests
  where reason like ${MARK + "%"} and status not in ('cancelled', 'ยกเลิก')`;
if (!left.length) { console.log("ไม่มีใบค้าง ไม่ต้องทำอะไร"); await sql.end(); process.exit(0); }
console.log("ใบที่ต้องยกเลิก:", left.map((r) => r.no).join(" · "));

const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1440, height: 980 }, locale: "th-TH" })).newPage();
try {
  await page.goto(`${BASE}/login`, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForFunction(() => {
    const b = [...document.querySelectorAll("button")].find((x) => /เข้าสู่ระบบ/.test(x.textContent ?? ""));
    return b && !b.disabled && !/กำลังเตรียม/.test(b.textContent ?? "");
  }, null, { timeout: 60000 });
  await page.getByPlaceholder("ชื่อผู้ใช้").fill(process.env.QA_USER ?? "");
  await page.getByPlaceholder("รหัสผ่าน").fill(process.env.QA_PW ?? "");
  await page.getByRole("button", { name: /เข้าสู่ระบบ/ }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 60000 });

  for (const { no } of left) {
    await page.goto(`${BASE}/leave?find=${encodeURIComponent(no)}`, { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForTimeout(2000);
    /* แถวของใบนี้ แล้วหาปุ่มยกเลิกภายในแถว ไม่ใช่ปุ่มแรกของทั้งหน้า */
    const row = page.locator("li, tr, div").filter({ hasText: no }).last();
    const btn = row.getByRole("button", { name: /^ยกเลิก/ }).first();
    if (!(await btn.count())) { console.log(`  ${no}: ไม่เจอปุ่มยกเลิกในแถว`); continue; }
    await btn.click();
    await page.waitForTimeout(900);
    const why = page.locator("textarea").last();
    if (await why.count()) await why.fill("ทดสอบระบบ ยกเลิกตามแผน");
    const confirm = page.getByRole("button", { name: /ยืนยันยกเลิกใบลา/ });
    if (await confirm.count()) { await confirm.click(); await page.waitForTimeout(2500); }
    else console.log(`  ${no}: ไม่เจอปุ่มยืนยัน`);
  }
} finally {
  await browser.close();
}

/* ตรวจจากฐานข้อมูล ไม่เชื่อหน้าจอ */
const after = await sql`select no, status, cancel_why from public.leave_requests where reason like ${MARK + "%"}`;
let bad = 0;
for (const r of after) {
  const done = ["cancelled", "ยกเลิก"].includes(r.status);
  if (!done) bad += 1;
  console.log(`${done ? "ผ่าน  " : "ไม่ผ่าน"} ${r.no} · สถานะ ${r.status}${r.cancel_why ? " · " + r.cancel_why : ""}`);
}
await sql.end();
console.log(bad === 0 ? "\nผลรวม: ยกเลิกใบที่ค้างครบแล้ว" : `\nผลรวม: ยังค้าง ${bad} ใบ`);
process.exit(bad === 0 ? 0 : 1);
