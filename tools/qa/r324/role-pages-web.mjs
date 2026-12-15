#!/usr/bin/env node
/*
 * ทุกบทบาทเปิดทุกหน้าในเมนูของตัวเองบนเว็บจริง (รอบที่ 324)
 *
 *   node --env-file=.env.local tools/qa/r324/role-pages-web.mjs
 *
 * รอบที่ 322 ดูแค่หน้าแรกของแต่ละบทบาทกับหน้าที่ต้องถูกกัน
 * รอบนี้เปิดครบทุกหน้าในเมนูของตัวเอง แล้วเก็บ error ที่หลุดออกมาด้วย
 *   - ข้อความ error ใน console ของหน้า
 *   - คำขอที่ตอบ 4xx/5xx (ไม่นับ 401/403 ของหน้าที่กันไว้ตั้งใจ)
 *
 * อ่านอย่างเดียว ไม่กดปุ่มที่เขียนข้อมูล · ยิงล็อกอินบัญชีละครั้งเดียว
 * รหัสอ่านจาก QA_PW ตัวเดียว (เจ้าของยืนยัน 14 ธ.ค. 2569 ว่าทุกบัญชีใช้รหัสเดียวกัน)
 */
import { chromium } from "playwright";

const BASE = process.env.QA_URL || "https://erp-maz.vercel.app";
const PW = process.env.QA_PW ?? "";
if (!PW) { console.error("ต้องมี QA_PW ใน env"); process.exit(2); }

/* หน้าในเมนูของแต่ละบทบาท — อ้าง src/lib/nav.ts */
const CASES = [
  ["thanakorn", "ผู้บริหาร", ["/ceo/home", "/ceo/dashboard", "/ceo/approvals", "/gm/commission", "/ceo/sales", "/ceo/acc", "/ceo/hr", "/ceo/pm"]],
  ["prasert", "ผู้จัดการทั่วไป", ["/gm/dashboard", "/pm/inbox", "/pm/projects", "/pm/reviews", "/gm/calendar", "/gm/performance", "/gm/commission", "/pm/ads", "/approvals"]],
  ["piyawat", "ก่อนการขาย", ["/", "/records", "/presales-dash", "/presales-work", "/my-tasks", "/presales-schedule", "/presales-templates", "/pm/projects", "/leave", "/ot", "/expense", "/payslip"]],
  ["chananchida", "ฝ่ายขาย", ["/", "/records", "/dashboard", "/leads", "/presales", "/quotations", "/deals", "/sales-schedule", "/my-commission", "/leave", "/ot", "/expense", "/payslip"]],
  ["ornanong", "บัญชี", ["/", "/records", "/acc/dashboard", "/acc/quotations", "/acc/billing", "/acc/receipts", "/acc/wht", "/leave", "/ot", "/expense", "/payslip"]],
  ["chanikan", "โปรเจค", ["/", "/records", "/pm/dashboard", "/pm/inbox", "/pm/projects", "/pm/reviews", "/pm/schedule", "/pm/ads", "/my-commission", "/leave", "/ot", "/expense", "/payslip"]],
  ["paweena", "ฝ่ายบุคคล", ["/", "/records", "/hr/dashboard", "/hr/employees", "/hr/timesheet", "/hr/report", "/hr/accounts", "/hr/file-for", "/admin/settings", "/admin/log", "/leave", "/ot", "/expense", "/payslip"]],
  /* นักศึกษาฝึกงานไม่มีค่าจ้าง เมนูจึงตัดโอที เบิกค่าใช้จ่าย และสลิปออก (เจ้าของสั่ง 7 ต.ค. 2569)
     สามหน้านั้นจึงต้องถูกกัน ไม่ใช่หน้าของตัวเอง — ตรวจไว้ท้ายไฟล์ */
  ["nattarika", "ฝึกงาน (กราฟิก)", ["/", "/records", "/my-tasks", "/my-schedule", "/leave"]],
  ["pattarapon", "ทีมงาน (ทดลองงาน)", ["/", "/records", "/my-tasks", "/my-schedule", "/leave", "/ot", "/expense", "/payslip"]],
  ["kamonchanok", "ทีมงาน (ผ่านทดลองงาน)", ["/", "/records", "/my-tasks", "/my-schedule", "/leave", "/ot", "/expense", "/payslip"]],
  ["bunma", "แม่บ้าน", ["/", "/records", "/my-schedule", "/expense", "/leave", "/payslip"]],
];

const BLOCKED = /หน้านี้ไม่ได้อยู่ในเมนูของ|ไม่พบหน้านี้/;

let bad = 0;
const ok = (name, pass, why = "") => {
  if (!pass) bad += 1;
  console.log(`${pass ? "ผ่าน  " : "ไม่ผ่าน"} ${name}${pass ? "" : " — " + why}`);
};

const browser = await chromium.launch();
try {
  for (const [user, label, pages] of CASES) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "th-TH" });
    const page = await ctx.newPage();
    const errs = [];
    page.on("console", (m) => { if (m.type() === "error") errs.push(`console: ${m.text().slice(0, 110)}`); });
    page.on("pageerror", (e) => errs.push(`pageerror: ${String(e.message).slice(0, 110)}`));
    page.on("response", (r) => {
      const s = r.status();
      if (s >= 400 && s !== 401 && s !== 403 && s !== 404) errs.push(`${s} ${r.url().slice(0, 90)}`);
    });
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
      ok(`\n${label} (${user}) เข้าสู่ระบบได้`, inOk, `${res ? res.status() : "ไม่มีคำตอบ"} ${out.reason ?? ""}`);
      if (!inOk) { await ctx.close(); continue; }
      await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 60000 }).catch(() => {});
      errs.length = 0;

      for (const path of pages) {
        const before = errs.length;
        await page.goto(`${BASE}${path}`, { waitUntil: "domcontentloaded", timeout: 60000 });
        /*
         * รอบที่ 340 — เดิมรอ 1.6 วิแบบตายตัว รอบไหนเน็ตช้าจะจับได้ตอนหน้ายังว่าง
         * แล้วรายงานว่า "หน้าแทบว่าง" ทั้งที่หน้าปกติ (เจอกับ /acc/quotations)
         * จึงรอจนเนื้อหาขึ้นจริงแทน ถ้าครบ 15 วิยังว่างค่อยถือว่าไม่ผ่าน
         */
        await page.waitForFunction(() => (document.body.innerText ?? "").length > 300,
                                   null, { timeout: 15000 }).catch(() => {});
        await page.waitForTimeout(1600);
        const text = await page.locator("body").innerText().catch(() => "");
        const blocked = BLOCKED.test(text);
        const mine = errs.slice(before);
        const pass = text.length > 300 && !blocked && mine.length === 0;
        ok(`  ${path.padEnd(22)} (${String(text.length).padStart(5)} ตัวอักษร)`, pass,
           blocked ? "ถูกกันทั้งที่อยู่ในเมนูของตัวเอง"
           : text.length <= 300 ? "หน้าแทบว่าง"
           : mine.join(" | ").slice(0, 150));
      }
    } catch (e) {
      bad += 1;
      console.log(`ไม่ผ่าน ${label} (${user}) — ${String(e.message).split("\n")[0].slice(0, 90)}`);
    } finally {
      await ctx.close();
    }
  }
} finally {
  await browser.close();
}

console.log(bad === 0 ? "\nผ่านทั้งหมด — ทุกบทบาทเปิดทุกหน้าของตัวเองได้ ไม่มี error หลุด" : `\nไม่ผ่าน ${bad} ข้อ`);
process.exit(bad === 0 ? 0 : 1);
