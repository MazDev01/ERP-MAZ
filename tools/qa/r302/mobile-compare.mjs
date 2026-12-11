#!/usr/bin/env node
/*
 * เทียบหน้าตามือถือทีละหน้า: mockup (ต้นแบบ) กับเว็บจริง 390×844 (รอบที่ 302 · Q5)
 *
 *   QA_PLAYWRIGHT=<ที่อยู่ playwright> QA_PW=<รหัส> QA_USER=<ชื่อผู้ใช้> \
 *   node tools/qa/r302/mobile-compare.mjs --url https://erp-maz.vercel.app --role hr
 *
 *   --mock-only     เก็บแต่ภาพต้นแบบ ไม่ต้องล็อกอิน
 *   --role <ชื่อ>    เลือกกลุ่มหน้าตามบทบาท (staff hr pm sales acc ทุกกลุ่ม = all)
 *
 * อ่านอย่างเดียว — เปิดหน้าดูและถ่ายภาพเท่านั้น ไม่กดปุ่มที่บันทึก
 * รหัสผ่านและชื่อผู้ใช้อ่านจาก env เสมอ ไม่ฝังในไฟล์ ไม่พิมพ์ออกมา
 *
 * ผลลัพธ์: tools/out/r302/<หน้า>.mock.png และ <หน้า>.app.png + สรุปตัวเลขที่วัดได้
 */
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";

const PW_MOD = process.env.QA_PLAYWRIGHT || "playwright";
const pwMod = await import(PW_MOD);
const chromium = pwMod.chromium ?? pwMod.default?.chromium;

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const BASE = (arg("--url") || process.env.QA_URL || "https://erp-maz.vercel.app").replace(/\/$/, "");
const MOCK_ONLY = process.argv.includes("--mock-only");
const ROLE = arg("--role") || "all";
const OUT = resolve("tools/out/r302");
const MOCKDIR = resolve("dose-erp-maz/mobile");
const VIEW = { width: 390, height: 844 };

/* ต้นแบบมือถือ ↔ หน้าในเว็บจริง ↔ บทบาทที่เข้าได้ */
const PAGES = [
  ["home-employee", "/my-home", "staff"],
  ["home-sales", "/dashboard", "sales"],
  ["home-pm", "/pm/dashboard", "pm"],
  ["checkin", "/records", "staff"],
  ["attendance", "/records", "staff"],
  ["leave", "/leave", "staff"],
  ["expense", "/expense", "staff"],
  ["my-payslip", "/payslip", "staff"],
  ["my-tasks", "/my-tasks", "staff"],
  ["my-schedule", "/my-schedule", "staff"],
  ["profile-glass", "/profile", "staff"],
  ["notifications", "/notifications", "staff"],
  ["hr-timesheet", "/hr/timesheet", "hr"],
  ["hr-cycles", "/hr/cycles", "hr"],
  ["hr-payroll", "/hr/payroll", "hr"],
  ["hr-payslip", "/hr/payslip", "hr"],
  ["hr-employees", "/hr/employees", "hr"],
  ["deals", "/deals", "sales"],
  ["lead-detail", "/leads", "sales"],
  ["quotations-mobile", "/quotations", "sales"],
  ["quotation-new", "/quotations/new", "sales"],
  ["billing", "/acc/billing", "acc"],
  ["pm-inbox", "/pm/inbox", "pm"],
  ["pm-projects", "/pm/projects", "pm"],
  ["pm-project", "/pm/projects", "pm"],
  ["pm-plan", "/pm/plan", "pm"],
  ["pm-reviews", "/pm/reviews", "pm"],
  ["pm-schedule", "/pm/schedule", "pm"],
];

/* วัดสิ่งที่ตาดูออกยาก: ล้นจอ · ชิ้นที่กว้างเกิน · ปุ่มเล็ก · ความสูงทั้งหน้า */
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
    /* ตัวอักษรที่เล็กกว่า 12px อ่านบนมือถือลำบาก */
    let tiny = 0;
    for (const el of document.querySelectorAll("body *"))
      if (el.children.length === 0 && el.textContent.trim() && parseFloat(getComputedStyle(el).fontSize) < 12) tiny += 1;
    return {
      overflow: Math.round(doc.scrollWidth) - Math.round(vw),
      wide: [...new Set(wide)].slice(0, 4),
      small,
      tiny,
      tap: tap.length,
      height: Math.round(doc.scrollHeight),
    };
  })();

mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({ channel: "chrome", headless: !process.argv.includes("--head") });
const ctx = await browser.newContext({
  viewport: VIEW, isMobile: true, hasTouch: true, deviceScaleFactor: 2,
  userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
});
const page = await ctx.newPage();
const rows = [];
const want = PAGES.filter((p) => ROLE === "all" || p[2] === ROLE);

/* ── ต้นแบบ ── */
for (const [name] of want) {
  try {
    await page.goto("file:///" + MOCKDIR.replace(/\\/g, "/") + "/" + name + ".html", { waitUntil: "load", timeout: 30000 });
    await page.waitForTimeout(400);
    const m = await page.evaluate(measure);
    await page.screenshot({ path: `${OUT}/${name}.mock.png`, fullPage: true });
    rows.push({ page: name, where: "ต้นแบบ", ...m });
  } catch (e) {
    rows.push({ page: name, where: "ต้นแบบ", error: String(e.message).slice(0, 60) });
  }
}

/* ── เว็บจริง ── */
if (!MOCK_ONLY) {
  const USER = process.env.QA_USER;
  const PW = process.env.QA_PW;
  if (!USER || !PW) { console.error("ต้องมี QA_USER และ QA_PW ใน env"); process.exit(2); }
  await page.goto(`${BASE}/login`, { waitUntil: "domcontentloaded", timeout: 45000 });
  await page.waitForTimeout(1200);
  await page.fill('input[name=username], input[autocomplete="username"]', USER);
  await page.fill('input[type=password]', PW);
  await page.click('button[type=submit]');
  await page.waitForTimeout(4000);
  if (/\/login/.test(page.url())) { console.error("ล็อกอินไม่ผ่าน"); process.exit(1); }
  for (const [name, route] of want) {
    try {
      await page.goto(BASE + route, { waitUntil: "domcontentloaded", timeout: 45000 });
      await page.waitForTimeout(2500);
      const m = await page.evaluate(measure);
      await page.screenshot({ path: `${OUT}/${name}.app.png`, fullPage: true });
      rows.push({ page: name, where: "เว็บจริง", route, ...m });
    } catch (e) {
      rows.push({ page: name, where: "เว็บจริง", route, error: String(e.message).slice(0, 60) });
    }
  }
}

await browser.close();
for (const r of rows)
  console.log(
    `${r.page.padEnd(20)} ${r.where.padEnd(8)} ` +
    (r.error ? "ล้ม: " + r.error
      : `ล้นจอ ${String(r.overflow).padStart(4)} · ปุ่มเล็ก ${String(r.small).padStart(3)} · ตัวจิ๋ว ${String(r.tiny).padStart(3)} · กดได้ ${String(r.tap).padStart(3)} · สูง ${String(r.height).padStart(5)}` +
        (r.wide?.length ? " · กว้างเกิน: " + r.wide.join(", ") : "")),
  );
console.log(`\nภาพอยู่ที่ ${OUT}`);
