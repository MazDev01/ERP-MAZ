#!/usr/bin/env node
/*
 * กดปุ่มจริงบนเว็บจริง — ชุดแรก: เข้าสู่ระบบและเดินดูหน้าจอ (รอบที่ 317)
 *
 *   node --env-file=.env.local tools/qa/r317/click-login.mjs
 *
 * ชุดนี้ยังไม่เขียนข้อมูลอะไร แค่กรอกฟอร์มเข้าสู่ระบบและเปิดหน้าต่าง ๆ
 * ใช้พิสูจน์ว่าเบราว์เซอร์จริงใช้งานได้ ก่อนจะไปชุดที่เขียนข้อมูล
 *
 * รหัสอ่านจาก env ไม่ฝังในไฟล์ ไม่พิมพ์ออกมา · ยิงล็อกอินครั้งเดียว
 */
import { chromium } from "playwright";

const BASE = process.env.QA_URL || "https://erp-maz.vercel.app";
const USER = process.env.QA_USER ?? "", PW = process.env.QA_PW ?? "";
if (!USER || !PW) { console.error("ต้องมี QA_USER และ QA_PW ใน env"); process.exit(2); }

let bad = 0;
const ok = (name, pass, why = "") => {
  if (!pass) bad += 1;
  console.log(`${pass ? "ผ่าน  " : "ไม่ผ่าน"} ${name}${pass ? "" : " — " + why}`);
};

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "th-TH" });
const page = await ctx.newPage();

/* เก็บ error ของเบราว์เซอร์ไว้ดูด้วย — หน้าอาจดูปกติแต่พังเงียบ ๆ ข้างใน */
const errors = [];
page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 120)));
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 120)); });

try {
  await page.goto(`${BASE}/login`, { waitUntil: "domcontentloaded", timeout: 60000 });
  ok("เปิดหน้าเข้าสู่ระบบได้", await page.locator("text=เข้าสู่ระบบเพื่อใช้งาน ERP MAZ").count() > 0);

  ok("ไม่มีดรอปดาวน์เลือกบทบาทแล้ว", await page.locator("text=Sign in as").count() === 0,
     "ของที่ถอดไปแล้วกลับมา");

  /*
   * ต้องรอให้หน้า hydrate ก่อน ไม่งั้นปุ่มยังไม่มีใครรับคลิก
   * (หน้านี้มีฉากสามมิติ ช่วงก่อน hydrate ยาวกว่าหน้าอื่น — คอมเมนต์ใน login-form.tsx)
   */
  const btn = page.getByRole("button", { name: /เข้าสู่ระบบ/ });
  await page.waitForFunction(() => {
    const b = [...document.querySelectorAll("button")].find((x) => /เข้าสู่ระบบ/.test(x.textContent ?? ""));
    return b && !b.disabled && !/กำลังเตรียม/.test(b.textContent ?? "");
  }, null, { timeout: 60000 }).catch(() => {});

  await page.getByPlaceholder("ชื่อผู้ใช้").fill(USER);
  await page.getByPlaceholder("รหัสผ่าน").fill(PW);

  /* ดูคำตอบของ /api/login ด้วย จะได้รู้ว่าไม่เข้าเพราะอะไร */
  const call = page.waitForResponse((r) => r.url().includes("/api/login"), { timeout: 30000 }).catch(() => null);
  await btn.click();
  const res = await call;
  if (res) {
    const out = await res.json().catch(() => ({}));
    console.log(`ข้อมูล  /api/login ตอบ ${res.status()}${out.reason ? " · " + out.reason : ""}`);
  } else {
    console.log("ข้อมูล  กดปุ่มแล้วหน้าไม่ได้เรียก /api/login เลย");
  }
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 60000 }).catch(() => {});
  ok("กดปุ่มเข้าสู่ระบบแล้วเข้าได้จริง", !new URL(page.url()).pathname.startsWith("/login"),
     `ยังอยู่ที่ ${new URL(page.url()).pathname}`);

  /* เดินดูหน้าหลักของบทบาทนี้ */
  for (const [path, must] of [
    ["/pm/projects", "โปรเจค"],
    ["/pm/inbox", "งาน"],
    ["/leave", "ลา"],
    ["/records", "เวลา"],
  ]) {
    await page.goto(`${BASE}${path}`, { waitUntil: "domcontentloaded", timeout: 60000 });
    await page.waitForTimeout(1200);
    const text = await page.locator("body").innerText().catch(() => "");
    ok(`เปิดหน้า ${path} แล้วมีเนื้อหา`, text.length > 200 && text.includes(must),
       `ข้อความบนหน้า ${text.length} ตัวอักษร`);
  }

  ok("ไม่มี error ของเบราว์เซอร์ระหว่างเดินหน้าจอ", errors.length === 0, errors.slice(0, 2).join(" · "));
} finally {
  await browser.close();
}

console.log(bad === 0 ? "\nผลรวม: กดปุ่มบนเบราว์เซอร์จริงใช้งานได้" : `\nผลรวม: ไม่ผ่าน ${bad} ข้อ`);
process.exit(bad === 0 ? 0 : 1);
