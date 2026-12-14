#!/usr/bin/env node
/*
 * บทบาทที่เหลืออีก 6 บัญชี — ตรวจบนหน้าจอจริง (รอบที่ 322)
 *
 *   node --env-file=.env.local tools/qa/r322/role-scope-web2.mjs
 *
 * รอบที่ 318 ตรวจไปแล้ว 5 บัญชี (hr · sales · acc · pm · staff หนึ่งคน)
 * รอบนี้เก็บที่เหลือให้ครบทุกบัญชีในระบบ: ceo · gm · ps · staff อีกสองคน · maid
 *
 * บัญชีทั้งหมดเป็นบัญชีตัวอย่างของระบบ ไม่ใช่ของพนักงานจริง
 * เจ้าของระบบยืนยัน 14 ธ.ค. 2569 ว่าทุกบัญชีใช้รหัสเดียวกัน จึงอ่านจาก QA_PW ตัวเดียว
 *
 * อ่านอย่างเดียว ไม่กดปุ่มที่เขียนข้อมูล · ยิงล็อกอินบัญชีละครั้งเดียว ไม่ลองซ้ำ
 * ชั้นนี้ดูว่าเมนูและด่านหน้าจอถูกไหม ส่วนด่านจริงที่กันข้อมูลรั่วอยู่ที่กติกาแถว
 * ซึ่งตรวจครบทั้ง 10 บทบาทแล้วที่ tools/qa/r318/role-scope-db.mjs
 */
import { chromium } from "playwright";

const BASE = process.env.QA_URL || "https://erp-maz.vercel.app";
const PW = process.env.QA_PW ?? "";
if (!PW) { console.error("ต้องมี QA_PW ใน env"); process.exit(2); }

/* บัญชี · ชื่อบทบาท · หน้าของตัวเอง · หน้าที่ต้องถูกกัน (อ้างเมนูใน src/lib/nav.ts) */
const CASES = [
  ["thanakorn",  "ผู้บริหาร",        "/ceo/dashboard",  ["/hr/employees", "/acc/billing"]],
  ["prasert",    "ผู้จัดการทั่วไป",  "/gm/dashboard",   ["/acc/billing", "/hr/payroll"]],
  ["piyawat",    "ก่อนการขาย",       "/presales-work",  ["/hr/timesheet", "/acc/receipts"]],
  /* nattarika เป็นนักศึกษาฝึกงาน (emp_type intern) ไม่ใช่ทีมงานเต็มเวลา
     เมนูจึงไม่มีโอที เบิกค่าใช้จ่าย และสลิปเงินเดือน — ใส่ /ot ไว้เป็นหน้าที่ต้องถูกกัน */
  ["nattarika",  "ฝึกงาน (กราฟิก)",  "/my-tasks",       ["/acc/billing", "/ot"]],
  ["pattarapon", "ทีมงาน (ทดลองงาน)","/my-tasks",       ["/hr/employees", "/gm/dashboard"]],
  /* แม่บ้านไม่มีโอที (เมนู MAID ไม่มี /ot) จึงใส่ไว้เป็นหน้าที่ต้องถูกกันด้วย */
  ["bunma",      "แม่บ้าน",          "/expense",        ["/pm/projects", "/ot"]],
];

const BLOCKED = /หน้านี้ไม่ได้อยู่ในเมนูของ|ไม่พบหน้านี้/;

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
      const blocked1 = BLOCKED.test(t1);
      ok(`  เข้าหน้าของตัวเอง ${mine}`, t1.length > 300 && !blocked1,
         blocked1 ? "ถูกกันทั้งที่เป็นหน้าของตัวเอง" : `เนื้อหา ${t1.length} ตัวอักษร`);

      for (const other of theirs) {
        await page.goto(`${BASE}${other}`, { waitUntil: "domcontentloaded", timeout: 60000 });
        await page.waitForTimeout(1800);
        const t2 = await page.locator("body").innerText().catch(() => "");
        const path = new URL(page.url()).pathname;
        const stopped = BLOCKED.test(t2) || path !== other;
        ok(`  ข้ามไปหน้าที่ไม่ใช่ของตัวเอง ${other} แล้วถูกกัน`, stopped, "เห็นหน้านั้นได้");
      }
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

console.log(bad === 0 ? "\nผ่านทั้งหมด" : `\nไม่ผ่าน ${bad} ข้อ`);
process.exit(bad === 0 ? 0 : 1);
