#!/usr/bin/env node
/*
 * กดปุ่มจริงบนเว็บจริง — ขอทำล่วงเวลาแล้วยกเลิก (รอบที่ 317)
 *
 *   node --env-file=.env.local tools/qa/r317/click-ot.mjs
 *
 * ⚠️ เขียนข้อมูลลงระบบจริง เจ้าของอนุญาตแบบจำกัดขอบเขต 14 ธ.ค. 2569
 * ใช้วันในอนาคตเสมอ ไม่แตะการลงเวลา และยกเลิกใบที่สร้างทุกครั้ง
 *
 * ตรวจผลจากฐานข้อมูลทุกขั้น ไม่เชื่อข้อความบนหน้าจอ
 * (รอบก่อนหน้าจออ่านผิดเพราะไปเจอชื่อแท็บกรองที่เขียนว่า "ยกเลิก")
 */
import { chromium } from "playwright";
import postgres from "postgres";

const BASE = process.env.QA_URL || "https://erp-maz.vercel.app";
const MARK = "ทดสอบระบบด้วยสคริปต์ โอที";
const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false, onnotice: () => {} });

let bad = 0;
const ok = (name, pass, why = "") => {
  if (!pass) bad += 1;
  console.log(`${pass ? "ผ่าน  " : "ไม่ผ่าน"} ${name}${pass ? "" : " — " + why}`);
};
const rows = () => sql`select no, status, work_date::text d, hours, reason from public.ot_requests
  where reason like ${MARK + "%"} order by no`;

const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1440, height: 980 }, locale: "th-TH" })).newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 100)));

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
  ok("เข้าสู่ระบบด้วยการกดปุ่มจริง", true);

  /* ── เปิดกล่องขอทำล่วงเวลา ── */
  await page.goto(`${BASE}/ot`, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForTimeout(1800);
  await page.getByRole("button", { name: /ขอทำล่วงเวลา/ }).first().click();
  await page.waitForTimeout(900);
  ok("กดปุ่ม \"ขอทำล่วงเวลา\" แล้วกล่องเปิด",
     await page.getByRole("button", { name: /^ส่งคำขอ/ }).count() > 0, "ไม่เห็นปุ่มส่งคำขอ");

  /* ── วันในอนาคตจากปฏิทินไทย ── */
  const dateBtns = () => page.locator("button").filter({ hasText: /^\d{1,2} [ก-ฮ]\S* 25\d\d$/ });
  if (await dateBtns().count()) {
    await dateBtns().first().click();
    await page.waitForTimeout(700);
    await page.locator("button", { hasText: /^30$/ }).last().click();
    await page.waitForTimeout(700);
  }
  const label = (await dateBtns().allInnerTexts())[0] ?? "";
  ok("เลือกวันในอนาคตจากปฏิทินได้", /^30 /.test(label.trim()), `ได้ ${label || "ไม่เจอปุ่มวันที่"}`);
  if (!/^30 /.test(label.trim())) throw new Error("เปลี่ยนวันที่ไม่สำเร็จ — หยุดก่อนส่ง");

  const why = page.locator("textarea").first();
  if (await why.count()) await why.fill(MARK + " ยกเลิกทันที");
  await page.waitForTimeout(400);

  /* ── ส่ง ── */
  await page.getByRole("button", { name: /^ส่งคำขอ/ }).last().click();
  await page.waitForTimeout(3500);

  const made = await rows();
  ok("ส่งคำขอโอทีแล้วมีใบในฐานข้อมูลจริง", made.length === 1,
     `เจอ ${made.length} ใบ — ตรวจจากฐานข้อมูล ไม่ใช่จากหน้าจอ`);
  if (made[0]) console.log(`ข้อมูล  ${made[0].no} · วันที่ ${made[0].d} · ${made[0].hours} ชม. · สถานะ ${made[0].status}`);
  if (!made.length) throw new Error("ไม่มีใบถูกสร้าง");

  /* ── ยกเลิกใบที่เพิ่งยื่น ── */
  const no = made[0].no;
  await page.goto(`${BASE}/ot?find=${encodeURIComponent(no)}`, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForTimeout(2200);
  const row = page.locator("li, tr, div").filter({ hasText: no }).last();
  const btn = row.getByRole("button", { name: /^ยกเลิก/ }).first();
  if (await btn.count()) {
    await btn.click();
    await page.waitForTimeout(900);
    const note = page.locator("textarea").last();
    if (await note.count()) await note.fill("ทดสอบระบบ ยกเลิกตามแผน");
    const confirm = page.getByRole("button", { name: /ยืนยัน/ }).last();
    if (await confirm.count()) { await confirm.click(); await page.waitForTimeout(3000); }
  } else {
    console.log("ข้อมูล  ไม่เจอปุ่มยกเลิกในแถว");
  }

  const after = await rows();
  const done = after.every((r) => ["cancelled", "ยกเลิก"].includes(r.status));
  ok("ยกเลิกใบที่สร้างแล้ว (ตรวจจากฐานข้อมูล)", done,
     after.map((r) => `${r.no}=${r.status}`).join(" · "));

  ok("ไม่มี error ของเบราว์เซอร์ตลอดทาง", errors.length === 0, errors.slice(0, 2).join(" · "));
} catch (e) {
  bad += 1;
  console.log(`ไม่ผ่าน ล้มกลางคัน — ${String(e.message).split("\n")[0].slice(0, 110)}`);
} finally {
  await browser.close();
  const left = await rows();
  console.log(left.length
    ? `\nร่องรอยในระบบจริง: ${left.map((r) => `${r.no} (${r.status})`).join(" · ")}`
    : "\nไม่มีใบถูกสร้าง จึงไม่มีร่องรอย");
  await sql.end();
}
process.exit(bad === 0 ? 0 : 1);
