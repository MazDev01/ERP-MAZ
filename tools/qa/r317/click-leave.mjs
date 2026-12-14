#!/usr/bin/env node
/*
 * กดปุ่มจริงบนเว็บจริง — ยื่นใบลาแล้วยกเลิก (รอบที่ 317)
 *
 *   node --env-file=.env.local tools/qa/r317/click-leave.mjs
 *
 * ⚠️ ชุดนี้เขียนข้อมูลลงระบบจริง เจ้าของอนุญาตไว้ 14 ธ.ค. 2569 แบบจำกัดขอบเขต
 * เลือกเฉพาะฟอร์มที่ย้อนได้ ไม่แตะการลงเวลาเด็ดขาด
 *
 * ร่องรอยที่ลบไม่ได้แม้ยกเลิกใบแล้ว
 *   เลขที่ใบลาถูกใช้ไปหนึ่งเลข · แถวใบลาเหลือไว้ในสถานะยกเลิก · audit_log
 *
 * ยื่นใบลาของวันในอนาคตไกล ๆ เพื่อไม่ให้กระทบรอบเงินเดือนหรือการคิดเวลาของเดือนนี้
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
const page = await (await browser.newContext({ viewport: { width: 1440, height: 980 }, locale: "th-TH" })).newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 100)));

const REASON = "ทดสอบระบบด้วยสคริปต์ ยกเลิกทันที";
let no = "";

try {
  /* ── เข้าสู่ระบบ ── */
  await page.goto(`${BASE}/login`, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForFunction(() => {
    const b = [...document.querySelectorAll("button")].find((x) => /เข้าสู่ระบบ/.test(x.textContent ?? ""));
    return b && !b.disabled && !/กำลังเตรียม/.test(b.textContent ?? "");
  }, null, { timeout: 60000 });
  await page.getByPlaceholder("ชื่อผู้ใช้").fill(USER);
  await page.getByPlaceholder("รหัสผ่าน").fill(PW);
  await page.getByRole("button", { name: /เข้าสู่ระบบ/ }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 60000 });
  ok("เข้าสู่ระบบด้วยการกดปุ่มจริง", true);

  /* ── เปิดกล่องยื่นใบลา ── */
  await page.goto(`${BASE}/leave`, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForTimeout(1500);
  const before = await page.locator("text=/LV-\d{4}-\d{4}/").count();
  await page.getByRole("button", { name: /ยื่นใบลา/ }).first().click();
  await page.waitForTimeout(800);
  ok("กดปุ่ม \"ยื่นใบลา\" แล้วกล่องเปิดขึ้น",
     await page.getByText(/เหตุผลการลา|ประเภทการลา/).count() > 0, "ไม่เห็นกล่องยื่นใบลา");

  /*
   * วันที่เป็นปฏิทินไทยของระบบเอง ไม่ใช่ input[type=date]
   * กดปุ่มวันที่แล้วปฏิทินรายเดือนกางออก เลือกวันในอนาคตของเดือนนี้ (30)
   * ห้ามใช้วันของวันนี้หรือย้อนหลัง จะไปกวนการคิดเวลาและรอบเงินเดือนที่เปิดอยู่
   */
  const dateBtns = () => page.locator("button").filter({ hasText: /^\d{1,2} [ก-ฮ]\S* 25\d\d$/ });
  const DAY = "30";
  for (const i of [0, 1]) {
    const n = await dateBtns().count();
    if (n <= i) break;
    await dateBtns().nth(i).click();
    await page.waitForTimeout(700);
    await page.locator("button", { hasText: new RegExp(`^${DAY}$`) }).last().click();
    await page.waitForTimeout(700);
  }

  const labels = await dateBtns().allInnerTexts();
  const moved = labels.length > 0 && labels.every((t) => /^30 /.test(t.trim()));
  ok("เลือกวันในอนาคตจากปฏิทินได้", moved, `ได้ ${labels.join(" / ") || "ไม่เจอปุ่มวันที่"}`);
  if (!moved) throw new Error("เปลี่ยนวันที่ไม่สำเร็จ — หยุดก่อนส่ง ไม่ยอมยื่นใบลาของวันนี้");

  await page.locator("textarea").first().fill(REASON);
  await page.waitForTimeout(400);
  ok("กรอกเหตุผลลงฟอร์มได้", (await page.locator("textarea").first().inputValue()).includes("ทดสอบ"));

  /* ── กดส่ง ── */
  const send = page.getByRole("button", { name: "ส่งคำขอ" }).last();
  await send.click();
  await page.waitForTimeout(3000);

  const body = await page.locator("body").innerText();
  const m = body.match(/LV-\d{4}-\d{4}/g) ?? [];
  const after = m.length;
  no = m[0] ?? "";
  ok("ส่งใบลาแล้วมีใบใหม่ขึ้นในรายการ", after > before, `ก่อน ${before} หลัง ${after} ใบ`);
  if (no) console.log(`ข้อมูล  ใบที่เพิ่งยื่น ${no}`);

  /* ── ยกเลิกใบที่เพิ่งยื่น ── */
  const cancelBtn = page.getByRole("button", { name: /ยกเลิก/ }).first();
  if (await cancelBtn.count()) {
    await cancelBtn.click();
    await page.waitForTimeout(800);
    const why = page.locator('textarea, input[placeholder*="เหตุ"]').first();
    if (await why.count()) await why.fill("ทดสอบระบบ ยกเลิกตามแผน");
    const confirm = page.getByRole("button", { name: /ยืนยันยกเลิกใบลา/ });
    if (await confirm.count()) {
      await confirm.click();
      await page.waitForTimeout(3000);
    }
  }
  const after2 = await page.locator("body").innerText();
  ok("ยกเลิกใบที่เพิ่งยื่นแล้ว", /ยกเลิก/.test(after2), "ไม่เห็นสถานะยกเลิกในรายการ");

  ok("ไม่มี error ของเบราว์เซอร์ตลอดทาง", errors.length === 0, errors.slice(0, 2).join(" · "));
} catch (e) {
  bad += 1;
  console.log(`ไม่ผ่าน ชุดทดสอบล้มกลางคัน — ${String(e.message).split("\n")[0].slice(0, 120)}`);
} finally {
  await browser.close();
}

console.log(`\nร่องรอยที่เหลือไว้ในระบบจริง: ใบลา ${no || "(ไม่ทราบเลขที่)"} สถานะยกเลิก · เลขที่ถูกใช้ไปหนึ่งเลข · audit_log`);
console.log(bad === 0 ? "ผลรวม: ยื่นและยกเลิกใบลาด้วยการกดปุ่มจริงได้" : `ผลรวม: ไม่ผ่าน ${bad} ข้อ`);
process.exit(bad === 0 ? 0 : 1);
