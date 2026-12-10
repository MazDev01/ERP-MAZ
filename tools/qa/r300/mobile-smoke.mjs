#!/usr/bin/env node
/*
 * เปิดเว็บจริงบนขนาดจอมือถือ 390×844 แล้วดูว่าล้นจอหรือกดไม่ได้ตรงไหน (รอบที่ 300 ข้อ 5)
 *
 *   QA_PW=<รหัส> QA_USERS=<ชื่อผู้ใช้คั่นคอมมา> \
 *   QA_PLAYWRIGHT=<ที่อยู่ playwright> node tools/qa/r300/mobile-smoke.mjs --url https://erp-maz.vercel.app
 *
 *   ไม่ใส่ QA_PW/QA_USERS → ทดสอบเฉพาะหน้าที่ไม่ต้องล็อกอิน
 *   --only <ชื่อผู้ใช้>   ทดสอบบัญชีเดียว
 *   --gap <วินาที>        เว้นระหว่างบัญชี กันด่านกันล็อกอินถี่ (ค่าตั้งต้น 20)
 *   --head                เปิดเบราว์เซอร์ให้เห็น
 *
 * อ่านอย่างเดียว — เปิดหน้าดูเท่านั้น ไม่กดปุ่มที่บันทึกอะไร ไม่กรอกฟอร์มอื่น
 * รหัสผ่านและชื่อผู้ใช้อ่านจาก env เสมอ ไม่ฝังในไฟล์ ไม่พิมพ์ออกมา
 *
 * เก็บต่อหน้า: ล้นจอด้านกว้าง · ชิ้นที่กว้างเกินจอ · ปุ่มที่เล็กกว่า 40 พิกเซล
 *              ปุ่มที่ถูกของอื่นทับ · console error · คำขอ 4xx/5xx
 */
const PW_MOD = process.env.QA_PLAYWRIGHT || "playwright";
const pwMod = await import(PW_MOD);
const chromium = pwMod.chromium ?? pwMod.default?.chromium;

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const BASE = (arg("--url") || process.env.QA_URL || "").replace(/\/$/, "");
const PW = process.env.QA_PW;
const ONLY = arg("--only");
const GAP = Number(arg("--gap") ?? 20);
if (!BASE) { console.error("ต้องมี --url"); process.exit(2); }
const USERS = (process.env.QA_USERS ?? "").split(",").map((s) => s.trim()).filter(Boolean);

const OK_STATUS = new Set([401, 403, 429]);
const SKIP_URL = /favicon|\/sw\.js|manifest|_vercel\/insights|\.map$/i;
const KEY_PAGES = ["/records", "/leave", "/ot", "/payslip", "/my-home", "/home", "/profile"];
const VIEW = { width: 390, height: 844 };

/* วัดหน้าเดียว — ทำงานในเบราว์เซอร์ */
const measure = () =>
  // eslint-disable-next-line no-undef
  (() => {
    const vw = window.innerWidth;
    const doc = document.scrollingElement || document.body;
    const over = [];
    for (const el of document.querySelectorAll("body *")) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.width > vw + 2 || r.right > vw + 2) {
        const cs = getComputedStyle(el);
        if (cs.overflowX === "auto" || cs.overflowX === "scroll") continue; /* ตารางที่เลื่อนเองได้ ไม่ถือว่าล้น */
        over.push(`${el.tagName.toLowerCase()}${el.className && typeof el.className === "string" ? "." + el.className.split(" ").slice(0, 2).join(".") : ""} กว้าง ${Math.round(r.width)} ขวาสุด ${Math.round(r.right)}`);
      }
    }
    const small = [];
    const covered = [];
    const tappable = document.querySelectorAll("button, a[href], [role=button], input[type=submit], select, summary");
    for (const el of tappable) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.top < 0 || r.top > window.innerHeight) continue;
      const label = (el.getAttribute("aria-label") || el.textContent || el.tagName).trim().slice(0, 24).replace(/\s+/g, " ");
      if (r.height < 40 || r.width < 40) small.push(`${label} (${Math.round(r.width)}×${Math.round(r.height)})`);
      const mid = document.elementFromPoint(Math.min(vw - 1, r.left + r.width / 2), r.top + r.height / 2);
      if (mid && !el.contains(mid) && !mid.contains(el)) covered.push(label);
    }
    return {
      overflow: Math.round(doc.scrollWidth) > Math.round(vw) + 2 ? `${Math.round(doc.scrollWidth)} > ${vw}` : "",
      wide: [...new Set(over)].slice(0, 6),
      small: [...new Set(small)].slice(0, 8),
      covered: [...new Set(covered)].slice(0, 5),
      tappable: tappable.length,
    };
  })();

const browser = await chromium.launch({ channel: "chrome", headless: !process.argv.includes("--head") });
const out = [];

async function run(label, pages, login) {
  const ctx = await browser.newContext({ viewport: VIEW, isMobile: true, hasTouch: true, deviceScaleFactor: 3,
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1" });
  const page = await ctx.newPage();
  let current = "/";
  const bad = { console: [], net: [], crash: [], layout: [] };
  page.on("console", (m) => { if (m.type() === "error" && !SKIP_URL.test(m.text())) bad.console.push(`${current} · ${m.text().slice(0, 110)}`); });
  page.on("response", (r) => { const s = r.status(); if (s >= 400 && !OK_STATUS.has(s) && !SKIP_URL.test(r.url())) bad.net.push(`${current} · ${s} ${r.url().replace(BASE, "").slice(0, 80)}`); });
  page.on("pageerror", (e) => bad.crash.push(`${current} · ${String(e.message).slice(0, 110)}`));

  let menu = pages;
  try {
    if (login) {
      current = "/login";
      await page.goto(`${BASE}/login`, { waitUntil: "domcontentloaded", timeout: 45000 });
      await page.waitForTimeout(800);
      const first = await page.evaluate(measure);
      if (first.overflow || first.wide.length || first.small.length) bad.layout.push({ page: "/login", ...first });
      await page.fill('input[autocomplete="username"]', login.user);
      await page.fill('input[type="password"]', login.pw);
      await page.click('button[type="submit"]');
      await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 45000 });
      await page.waitForTimeout(1500);
      const hrefs = await page.$$eval("nav a[href^='/'], aside a[href^='/'], header a[href^='/']", (as) =>
        [...new Set(as.map((a) => a.getAttribute("href")).filter(Boolean))]);
      menu = [...new Set([...hrefs.filter((h) => !h.startsWith("/login")), ...KEY_PAGES])].slice(0, 42);
    }
    for (const href of menu) {
      current = href;
      try {
        const res = await page.goto(BASE + href, { waitUntil: "domcontentloaded", timeout: 45000 });
        if (res && res.status() === 404) continue;
        await page.waitForTimeout(1100);
        if (!login && new URL(page.url()).pathname.startsWith("/login") && href !== "/login") continue;
        const m = await page.evaluate(measure);
        if (m.overflow || m.wide.length || m.small.length || m.covered.length) bad.layout.push({ page: href, ...m });
      } catch (e) {
        bad.crash.push(`${href} · เปิดไม่ขึ้น ${String(e.message).split("\n")[0].slice(0, 70)}`);
      }
    }
    out.push({ label, pages: menu.length, ...bad });
    console.log(`${label.padEnd(16)} เปิด ${String(menu.length).padStart(2)} หน้า · ล้นจอ/ปุ่มเล็ก ${String(bad.layout.length).padStart(2)} หน้า · console ${bad.console.length} · network ${bad.net.length} · พัง ${bad.crash.length}`);
  } catch (e) {
    out.push({ label, pages: 0, console: [], net: [], crash: [`ล็อกอินไม่ผ่าน: ${String(e.message).split("\n")[0].slice(0, 80)}`], layout: [] });
    console.log(`${label.padEnd(16)} ล็อกอินไม่ผ่าน`);
  }
  await ctx.close();
}

if (!PW || USERS.length === 0) {
  console.log("ไม่มี QA_PW/QA_USERS — ทดสอบเฉพาะหน้าที่ไม่ต้องล็อกอิน");
  await run("ไม่ล็อกอิน", ["/login", "/install", "/offline", "/set-password"], null);
} else {
  const list = USERS.filter((u) => !ONLY || u === ONLY);
  for (let i = 0; i < list.length; i += 1) {
    await run(list[i], null, { user: list[i], pw: PW });
    if (i < list.length - 1 && GAP > 0) await new Promise((r) => setTimeout(r, GAP * 1000));
  }
}
await browser.close();

console.log("\n── รายละเอียด ──");
let total = 0;
for (const r of out) {
  const hard = [...r.crash.map((x) => "พัง: " + x), ...r.console.map((x) => "console: " + x), ...r.net.map((x) => "network: " + x)];
  total += hard.length + r.layout.length;
  if (!hard.length && !r.layout.length) continue;
  console.log(`\n${r.label}`);
  for (const line of [...new Set(hard)].slice(0, 10)) console.log("   " + line);
  for (const l of r.layout.slice(0, 12)) {
    const bits = [];
    if (l.overflow) bits.push(`เลื่อนออกด้านข้างได้ (${l.overflow})`);
    if (l.wide.length) bits.push(`ชิ้นที่กว้างเกินจอ: ${l.wide.join(" | ")}`);
    if (l.small.length) bits.push(`ปุ่มเล็กกว่า 40 px: ${l.small.join(" | ")}`);
    if (l.covered.length) bits.push(`ปุ่มถูกของอื่นทับ: ${l.covered.join(" | ")}`);
    console.log(`   ${l.page} · ${bits.join(" · ")}`);
  }
}
console.log(total === 0 ? "\nจอมือถือไม่พบปัญหา" : `\nรวมที่ต้องดู ${total} รายการ`);
process.exit(total === 0 ? 0 : 1);
