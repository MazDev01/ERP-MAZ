#!/usr/bin/env node
/*
 * ถ่ายหน้าตามือถือของเว็บ "ในเครื่อง" โหมดเดโม แล้วเทียบกับต้นแบบทีละหน้า (รอบที่ 302 · Q5)
 *
 *   # เปิดเว็บโหมดเดโม (ไม่มีค่าเชื่อมฐานข้อมูล = ใช้ข้อมูลจำลองในเครื่อง)
 *   NEXT_PUBLIC_SUPABASE_URL= NEXT_PUBLIC_SUPABASE_ANON_KEY= npx next dev -p 3456
 *
 *   QA_PLAYWRIGHT=<ที่อยู่ playwright> node tools/qa/r302/mobile-local.mjs --url http://127.0.0.1:3456
 *
 * ไม่แตะระบบจริงเลย ไม่ต้องใช้รหัสผ่าน ไม่มีข้อมูลคนจริงเข้ามาเกี่ยว
 * เข้าโหมดเดโมด้วยการเลือกบทบาทแล้วกดเข้าโดยไม่กรอกอะไร (ทางนี้ใช้ได้เฉพาะตอนไม่มีหลังบ้าน)
 */
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";

const PW_MOD = process.env.QA_PLAYWRIGHT || "playwright";
const pwMod = await import(PW_MOD);
const chromium = pwMod.chromium ?? pwMod.default?.chromium;

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const BASE = (arg("--url") || "http://127.0.0.1:3456").replace(/\/$/, "");
const ONLY = arg("--only");
const OUT = resolve("tools/out/r302");
const VIEW = { width: 390, height: 844 };

/* [ชื่อต้นแบบ, เส้นทางในเว็บ, บทบาทที่ต้องเข้า, มีไฟล์ css มือถือใน main แล้วหรือยัง] */
const PAGES = [
  ["home-employee", "/my-home", "Team Member", false],
  ["checkin", "/records", "Team Member", false],
  ["attendance", "/records", "Team Member", false],
  ["leave", "/leave", "Team Member", true],
  ["expense", "/expense", "Team Member", false],
  ["my-payslip", "/payslip", "Team Member", false],
  ["my-tasks", "/my-tasks", "Team Member", false],
  ["my-schedule", "/my-schedule", "Team Member", false],
  ["profile-glass", "/profile", "Team Member", true],
  ["notifications", "/notifications", "Team Member", false],
  ["hr-timesheet", "/hr/timesheet", "Human Resources", true],
  ["hr-cycles", "/hr/cycles", "Human Resources", false],
  ["hr-payroll", "/hr/payroll", "Human Resources", false],
  ["hr-payslip", "/hr/payslip", "Human Resources", false],
  ["hr-employees", "/hr/employees", "Human Resources", true],
  ["deals", "/deals", "Sales", true],
  ["lead-detail", "/leads", "Sales", true],
  ["quotations-mobile", "/quotations", "Sales", false],
  ["quotation-new", "/quotations/new", "Sales", false],
  ["billing", "/acc/billing", "Accountant", false],
  ["pm-inbox", "/pm/inbox", "Project Manager", true],
  ["pm-projects", "/pm/projects", "Project Manager", true],
  ["pm-plan", "/pm/plan", "Project Manager", false],
  ["pm-reviews", "/pm/reviews", "Project Manager", false],
  ["pm-schedule", "/pm/schedule", "Project Manager", false],
];

const measure = () =>
  // eslint-disable-next-line no-undef
  (() => {
    const vw = window.innerWidth;
    const doc = document.scrollingElement || document.body;
    const wide = [];
    for (const el of document.querySelectorAll("body *")) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.width > vw + 2 || r.right > vw + 2) {
        const cs = getComputedStyle(el);
        if (cs.overflowX === "auto" || cs.overflowX === "scroll") continue;
        wide.push(`${el.tagName.toLowerCase()}.${String(el.className).split(" ")[0]}`.slice(0, 40));
      }
    }
    let small = 0;
    const tap = document.querySelectorAll("button, a[href], [role=button], input, select, summary");
    for (const el of tap) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.height < 40 || r.width < 40) small += 1;
    }
    let tiny = 0;
    for (const el of document.querySelectorAll("body *"))
      if (el.children.length === 0 && el.textContent.trim() && parseFloat(getComputedStyle(el).fontSize) < 12) tiny += 1;
    return {
      overflow: Math.round(doc.scrollWidth) - Math.round(vw),
      wide: [...new Set(wide)].slice(0, 4),
      small, tiny, tap: tap.length,
      height: Math.round(doc.scrollHeight),
      empty: document.body.innerText.replace(/\s+/g, "").length < 80,
    };
  })();

mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({ channel: "chrome", headless: !process.argv.includes("--head") });
const rows = [];

const roles = [...new Set(PAGES.filter((p) => !ONLY || p[0] === ONLY).map((p) => p[2]))];
for (const role of roles) {
  const ctx = await browser.newContext({
    viewport: VIEW, isMobile: true, hasTouch: true, deviceScaleFactor: 2,
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
  });
  const page = await ctx.newPage();
  const errs = [];
  page.on("pageerror", (e) => errs.push(String(e.message).slice(0, 90)));
  await page.goto(`${BASE}/login`, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForTimeout(2500);
  /* เลือกบทบาทจากดรอปดาวน์ แล้วกดเข้าโดยไม่กรอกอะไร (โหมดเดโม) */
  await page.click('button[aria-haspopup="listbox"]');
  await page.waitForTimeout(300);
  await page.click(`ul[role=listbox] button:has(b:text-is("${role}"))`);
  await page.waitForTimeout(300);
  await page.click('button[type=submit]');
  await page.waitForTimeout(3500);
  if (/\/login/.test(page.url())) {
    rows.push({ page: "(เข้าระบบ)", role, error: "เข้าโหมดเดโมไม่ได้ · " + page.url() });
    await ctx.close();
    continue;
  }
  for (const [name, route, r] of PAGES.filter((p) => p[2] === role && (!ONLY || p[0] === ONLY))) {
    try {
      await page.goto(BASE + route, { waitUntil: "domcontentloaded", timeout: 60000 });
      await page.waitForTimeout(2500);
      const m = await page.evaluate(measure);
      await page.screenshot({ path: `${OUT}/${name}.app.png`, fullPage: true });
      rows.push({ page: name, role: r, route, ...m });
    } catch (e) {
      rows.push({ page: name, role: r, route, error: String(e.message).slice(0, 70) });
    }
  }
  if (errs.length) rows.push({ page: `(ข้อผิดพลาดของ ${role})`, role, error: [...new Set(errs)].slice(0, 3).join(" | ") });
  await ctx.close();
}

await browser.close();
for (const r of rows)
  console.log(
    `${r.page.padEnd(20)} ${String(r.route ?? "").padEnd(16)} ` +
    (r.error ? "ล้ม: " + r.error
      : `ล้นจอ ${String(r.overflow).padStart(4)} · ปุ่มเล็ก ${String(r.small).padStart(3)} · ตัวจิ๋ว ${String(r.tiny).padStart(3)} · กดได้ ${String(r.tap).padStart(3)} · สูง ${String(r.height).padStart(5)}` +
        (r.empty ? " · หน้าว่าง" : "") + (r.wide?.length ? " · กว้างเกิน: " + r.wide.join(", ") : "")),
  );
console.log(`\nภาพอยู่ที่ ${OUT}`);
