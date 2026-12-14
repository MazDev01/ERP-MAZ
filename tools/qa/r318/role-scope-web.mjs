#!/usr/bin/env node
/*
 * ทุกบทบาทเห็นเฉพาะหน้าของตัวเอง — ตรวจบนหน้าจอจริง (รอบที่ 318)
 *
 *   node --env-file=.env.local tools/qa/r318/role-scope-web.mjs
 *
 * บัญชีทั้งหมดเป็นบัญชีตัวอย่างของระบบ ไม่ใช่ของพนักงานจริง
 * เจ้าของระบบยืนยัน 14 ธ.ค. 2569 ว่าทุกบัญชีใช้รหัสเดียวกัน จึงอ่านจาก QA_PW ตัวเดียว
 *
 * อ่านอย่างเดียว ไม่กดปุ่มที่เขียนข้อมูล · ยิงล็อกอินบัญชีละครั้งเดียว ไม่ลองซ้ำ
 * ชั้นนี้ดูว่าเมนูและด่านหน้าจอถูกไหม ส่วนด่านจริงที่กันข้อมูลรั่วอยู่ที่กติกาแถว
 * ซึ่งตรวจแยกไว้แล้วที่ tools/qa/r318/role-scope-db.mjs
 */
import { chromium } from "playwright";

const BASE = process.env.QA_URL || "https://erp-maz.vercel.app";
const PW = process.env.QA_PW ?? "";
if (!PW) { console.error("ต้องมี QA_PW ใน env"); process.exit(2); }

/* บัญชีตัวอย่าง · ชื่อฝ่าย · หน้าของตัวเอง · หน้าของฝ่ายอื่นที่ต้องถูกกัน */
const CASES = [
  ["paweena", "ฝ่ายบุคคล", "/hr/timesheet", "/pm/projects"],
  ["chananchida", "ฝ่ายขาย", "/leads", "/hr/timesheet"],
  ["ornanong", "บัญชี", "/acc/billing", "/hr/payroll"],
  ["chanikan", "โปรเจค", "/pm/projects", "/acc/billing"],
  ["kamonchanok", "ทีมงาน", "/records", "/hr/payroll"],
];

let bad = 0;
const ok = (name, pass, why = "") => {
  if (!pass) bad += 1;
  console.log(`${pass ? "ผ่าน  " : "ไม่ผ่าน"} ${name}${pass ? "" : " — " + why}`);
};

const browser = await chromium.launch();
try {
  for (const [user, label, mine, theirs] of CASES) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "th-TH" });
    const page = await ctx.newPage();
    try {
      await page.goto(`${BASE}/login`, { waitUntil: "domcontentloaded", timeout: 60000 });
      await page.waitForFunction(() => {
        const b = [...document.querySelectorAll("button")].find((x) => /เข้าสู่ระบบ/.test(x.textContent ?? ""));
        return b && !b.disabled && !/กำลังเตรียม/.test(b.textContent ?? "");
      }, null, { timeout: 60000 });
      await page.getByPlaceholder("ชื่อผู้ใช้").fill(user);
      await page.getByPlaceholder("รหัสผ่าน").fill(PW);
      const call = page.waitForResponse((r) => r.url().includes("/api/login"), { timeout: 30000 }).catch(() => null);
      await page.getByRole("button", { name: /เข้าสู่ระบบ/ }).click();
      const res = await call;
      const out = res ? await res.json().catch(() => ({})) : {};
      const inOk = Boolean(res) && res.status() === 200 && out.ok !== false;
      ok(`${label} (${user}) เข้าสู่ระบบได้`, inOk,
         `${res ? res.status() : "ไม่มีคำตอบ"} ${out.reason ?? ""} — ยิงครั้งเดียว ไม่ลองซ้ำ`);
      if (!inOk) { await ctx.close(); continue; }
      await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 60000 }).catch(() => {});

      await page.goto(`${BASE}${mine}`, { waitUntil: "domcontentloaded", timeout: 60000 });
      await page.waitForTimeout(1800);
      const t1 = await page.locator("body").innerText().catch(() => "");
      const blocked1 = /หน้านี้ไม่ได้อยู่ในเมนูของ|ไม่พบหน้านี้/.test(t1);
      ok(`  เข้าหน้าของตัวเอง ${mine}`, t1.length > 300 && !blocked1,
         blocked1 ? "ถูกกันทั้งที่เป็นหน้าของตัวเอง" : `เนื้อหา ${t1.length} ตัวอักษร`);

      await page.goto(`${BASE}${theirs}`, { waitUntil: "domcontentloaded", timeout: 60000 });
      await page.waitForTimeout(1800);
      const t2 = await page.locator("body").innerText().catch(() => "");
      const path = new URL(page.url()).pathname;
      const stopped = /หน้านี้ไม่ได้อยู่ในเมนูของ|ไม่พบหน้านี้/.test(t2) || path !== theirs;
      ok(`  ข้ามไปหน้าฝ่ายอื่น ${theirs} แล้วถูกกัน`, stopped, "เห็นหน้าของฝ่ายอื่นได้");
    } catch (e) {
      bad += 1;
      console.log(`ไม่ผ่าน ${label} (${user}) — ${String(e.message).split("\n")[0].slice(0, 80)}`);
    } finally {
      await ctx.close();
    }
  }
} finally {
  await browser.close();
}
console.log(bad === 0 ? "\nผลรวม: ทุกบทบาทเข้าหน้าของตัวเองได้ และถูกกันเมื่อข้ามฝ่าย" : `\nผลรวม: ไม่ผ่าน ${bad} ข้อ`);
process.exit(bad === 0 ? 0 : 1);
