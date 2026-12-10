#!/usr/bin/env node
/*
 * เปิดเว็บจริงทีละบัญชี แล้วไล่กดทุกเมนูของบทบาทนั้น (รอบที่ 299)
 *
 *   QA_PW=<รหัส> node tools/qa/r299/web-smoke.mjs --url https://erp-maz.vercel.app
 *   เพิ่ม --only <ชื่อผู้ใช้> เพื่อทดสอบบัญชีเดียว · --head เพื่อดูเบราว์เซอร์จริง
 *
 * อ่านอย่างเดียว — เปิดหน้าดูเท่านั้น ไม่กดปุ่มที่บันทึกอะไร ไม่กรอกฟอร์ม
 * รหัสผ่านอ่านจาก env เสมอ ไม่ฝังในไฟล์ และไม่พิมพ์ออกมาในผลลัพธ์
 *
 * เก็บสามอย่างต่อหน้า
 *   ข้อผิดพลาดใน console (error เท่านั้น ไม่นับ warning)
 *   คำขอที่ตอบ 4xx/5xx (ไม่นับ 401/403 ของ API ที่ตั้งใจกัน และไม่นับ 404 ของ favicon)
 *   หน้าที่พังจนวาดไม่ขึ้น (error ของ page)
 *
 * ใช้ Chrome ที่ติดตั้งในเครื่อง ไม่ต้องโหลดเบราว์เซอร์เพิ่ม
 */
/* ที่อยู่ของ playwright ส่งมาทาง env ได้ เผื่อเครื่องที่ไม่ได้ลงไว้ในโปรเจกต์
   (ชุดนี้ไม่ได้อยู่ใน CI จึงไม่เพิ่ม playwright เป็นแพ็กเกจของโปรเจกต์) */
const PW_MOD = process.env.QA_PLAYWRIGHT || "playwright";
const pwMod = await import(PW_MOD);
/* ลงด้วย npm จะได้ CommonJS กลับมา ต้องหยิบจาก default */
const chromium = pwMod.chromium ?? pwMod.default?.chromium;

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const BASE = (arg("--url") || process.env.QA_URL || "").replace(/\/$/, "");
const PW = process.env.QA_PW;
const ONLY = arg("--only");
if (!BASE || !PW) {
  console.error("ต้องมี --url และตัวแปร QA_PW (รหัสผ่านไม่ฝังในสคริปต์)");
  process.exit(2);
}

/* บัญชีที่จะทดสอบ — ส่งมาทาง env เป็นรายชื่อคั่นด้วยคอมมา ไม่ฝังชื่อคนจริงไว้ในไฟล์ */
const USERS = (process.env.QA_USERS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
if (USERS.length === 0) {
  console.error("ต้องตั้ง QA_USERS=ชื่อผู้ใช้คั่นด้วยคอมมา");
  process.exit(2);
}

/* คำขอที่ตอบรหัสกลุ่มนี้ถือว่าปกติ — ระบบตั้งใจปฏิเสธ ไม่ใช่หน้าพัง */
const OK_STATUS = new Set([401, 403, 429]);
const SKIP_URL = /favicon|\/sw\.js|manifest|_vercel\/insights|\.map$/i;

const browser = await chromium.launch({ channel: "chrome", headless: !process.argv.includes("--head") });
const out = [];

for (const user of USERS.filter((u) => !ONLY || u === ONLY)) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const bad = { console: [], net: [], crash: [] };
  let current = "/login";
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    const t = m.text();
    if (SKIP_URL.test(t)) return;
    bad.console.push(`${current} · ${t.slice(0, 120)}`);
  });
  page.on("response", (r) => {
    const s = r.status();
    if (s < 400 || OK_STATUS.has(s) || SKIP_URL.test(r.url())) return;
    bad.net.push(`${current} · ${s} ${r.url().replace(BASE, "").slice(0, 90)}`);
  });
  page.on("pageerror", (e) => bad.crash.push(`${current} · ${String(e.message).slice(0, 120)}`));

  try {
    await page.goto(`${BASE}/login`, { waitUntil: "domcontentloaded", timeout: 45000 });
    await page.fill('input[autocomplete="username"]', user);
    await page.fill('input[type="password"]', PW);
    await page.click('button[type="submit"]');
    await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 45000 });
    await page.waitForTimeout(1200);

    /* เมนูของบทบาทนี้ — อ่านจากแถบเมนูจริง ไม่ใช่รายการที่เขียนไว้เอง */
    const hrefs = await page.$$eval("nav a[href^='/'], aside a[href^='/']", (as) =>
      [...new Set(as.map((a) => a.getAttribute("href")).filter(Boolean))],
    );
    const menu = [...new Set(hrefs)].filter((h) => !h.startsWith("/login")).slice(0, 40);

    for (const href of menu) {
      current = href;
      try {
        await page.goto(BASE + href, { waitUntil: "domcontentloaded", timeout: 45000 });
        await page.waitForTimeout(900);
      } catch (e) {
        bad.crash.push(`${href} · เปิดไม่ขึ้น ${String(e.message).split("\n")[0].slice(0, 80)}`);
      }
    }
    out.push({ user, pages: menu.length, ...bad });
    console.log(`${user.padEnd(14)} เปิด ${String(menu.length).padStart(2)} หน้า · console ${bad.console.length} · network ${bad.net.length} · พัง ${bad.crash.length}`);
  } catch (e) {
    out.push({ user, pages: 0, console: [], net: [], crash: [`ล็อกอินไม่ผ่าน: ${String(e.message).split("\n")[0].slice(0, 90)}`] });
    console.log(`${user.padEnd(14)} ล็อกอินไม่ผ่าน`);
  }
  await ctx.close();
}

await browser.close();

console.log("\n── รายละเอียดที่เจอ ──");
let total = 0;
for (const r of out) {
  const all = [...r.crash.map((x) => "พัง: " + x), ...r.console.map((x) => "console: " + x), ...r.net.map((x) => "network: " + x)];
  total += all.length;
  if (all.length === 0) continue;
  console.log(`\n${r.user}`);
  for (const line of [...new Set(all)].slice(0, 12)) console.log("   " + line);
}
console.log(total === 0 ? "\nไม่พบข้อผิดพลาดเลยทุกบัญชี" : `\nรวมที่ต้องดู ${total} รายการ`);
process.exit(total === 0 ? 0 : 1);
