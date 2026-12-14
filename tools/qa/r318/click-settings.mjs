#!/usr/bin/env node
/*
 * กดปุ่มจริง — หน้าตั้งค่าบันทึกเองโดยไม่ต้องกดปุ่ม (รอบที่ 318)
 *
 *   node --env-file=.env.local tools/qa/r318/click-settings.mjs
 *
 * ⚠️ เขียนค่าตั้งค่าจริง เจ้าของอนุญาตแบบจำกัดขอบเขต 14 ธ.ค. 2569
 * จดค่าเดิมจากฐานข้อมูลก่อนแก้ แล้วคืนค่าเดิมทุกครั้ง ตรวจผลจากฐานข้อมูลเสมอ
 *
 * พิสูจน์ของที่เพิ่งทำวันนี้ (รอบที่ 311) ว่าใช้ได้จริงบนเว็บจริง
 *   แก้แล้วระบบบันทึกให้เองโดยไม่มีปุ่มบันทึก
 *   ค่าที่แก้ลงฐานข้อมูลจริง
 *   ลงประวัติการตั้งค่าว่าใครเปลี่ยนอะไร
 */
import { chromium } from "playwright";
import postgres from "postgres";

const BASE = process.env.QA_URL || "https://erp-maz.vercel.app";
const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false, onnotice: () => {} });

let bad = 0;
const ok = (name, pass, why = "") => {
  if (!pass) bad += 1;
  console.log(`${pass ? "ผ่าน  " : "ไม่ผ่าน"} ${name}${pass ? "" : " — " + why}`);
};
const rateNow = async (key) =>
  (await sql`select (data -> 'rates' ->> ${key}) v from public.system_settings limit 1`)[0].v;

const KEY = "fuelKmMax";           /* เพดานกิโลเมตรต่อแถวในใบเบิก — ไม่กระทบการคิดเงินย้อนหลัง */
const BEFORE = await rateNow(KEY);
const TEST = String(Number(BEFORE) + 1);
console.log(`ค่าเดิมของ ${KEY}: ${BEFORE}`);

const logBefore = Number((await sql`select count(*) n from public.setting_log`)[0].n);

const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1440, height: 950 }, locale: "th-TH" })).newPage();
try {
  await page.goto(`${BASE}/login`, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForFunction(() => {
    const b = [...document.querySelectorAll("button")].find((x) => /เข้าสู่ระบบ/.test(x.textContent ?? ""));
    return b && !b.disabled && !/กำลังเตรียม/.test(b.textContent ?? "");
  }, null, { timeout: 60000 });
  await page.getByPlaceholder("ชื่อผู้ใช้").fill("paweena");
  await page.getByPlaceholder("รหัสผ่าน").fill(process.env.QA_PW ?? "");
  await page.getByRole("button", { name: /เข้าสู่ระบบ/ }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 60000 });

  await page.goto(`${BASE}/admin/settings?s=payroll`, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForTimeout(2500);

  const bar = await page.locator("body").innerText();
  ok("แถบล่างไม่มีปุ่มบันทึกแล้ว",
     /บันทึกแล้ว|บันทึกให้เอง|กำลังบันทึก/.test(bar) && !/^บันทึก$/m.test(bar),
     "ยังเห็นปุ่มบันทึกอยู่");

  /*
   * หาช่องจาก "ค่าที่อยู่ในช่องจริง" ไม่ใช่ attribute value
   * React ตั้งค่าผ่าน property ตัว attribute ใน HTML จึงไม่เปลี่ยนตาม (เจอตอนรันครั้งแรก)
   */
  const idxOf = (want) => page.evaluate((v) => {
    const all = [...document.querySelectorAll("input")].filter((e) => e.offsetParent);
    return all.findIndex((e) => e.value === v);
  }, want);
  const i0 = await idxOf(BEFORE);
  const box = page.locator("input:visible").nth(i0 < 0 ? 0 : i0);
  const found = i0 >= 0;
  ok(`เจอช่อง ${KEY} ในหน้าตั้งค่า`, found, `ไม่เจอช่องที่มีค่า ${BEFORE}`);
  if (!found) throw new Error("ไม่เจอช่อง");

  await box.fill(TEST);
  await page.waitForTimeout(400);
  await page.locator("body").click({ position: { x: 5, y: 5 } });

  /* รอให้ระบบบันทึกเอง — ไม่กดปุ่มอะไรทั้งนั้น */
  let got = BEFORE;
  for (let i = 0; i < 12; i += 1) {
    await page.waitForTimeout(1000);
    got = await rateNow(KEY);
    if (got === TEST) break;
  }
  ok("แก้ค่าแล้วระบบบันทึกเองโดยไม่ต้องกดปุ่ม", got === TEST, `ในฐานข้อมูลเป็น ${got}`);

  const logAfter = Number((await sql`select count(*) n from public.setting_log`)[0].n);
  ok("ลงประวัติการตั้งค่าให้ด้วย", logAfter > logBefore, `ประวัติเท่าเดิม ${logAfter} แถว`);
  const last = (await sql`select area, detail from public.setting_log order by at desc limit 1`)[0];
  if (last) console.log(`ข้อมูล  ประวัติล่าสุด: [${last.area}] ${String(last.detail).slice(0, 70)}`);

  /* ── คืนค่าเดิม ── */
  const i1 = await idxOf(TEST);
  const box2 = page.locator("input:visible").nth(i1 < 0 ? 0 : i1);
  if (i1 >= 0) {
    await box2.fill(BEFORE);
    await page.waitForTimeout(400);
    await page.locator("body").click({ position: { x: 5, y: 5 } });
  }
} catch (e) {
  bad += 1;
  console.log(`ไม่ผ่าน ล้มกลางคัน — ${String(e.message).split("\n")[0].slice(0, 110)}`);
} finally {
  await browser.close();
}

let back = "";
for (let i = 0; i < 12; i += 1) {
  back = await rateNow(KEY);
  if (back === BEFORE) break;
  await new Promise((r) => setTimeout(r, 1000));
}
ok("คืนค่าเดิมกลับแล้ว", back === BEFORE, `ตอนนี้เป็น ${back} เดิม ${BEFORE}`);
await sql.end();
console.log(bad === 0 ? "\nผลรวม: หน้าตั้งค่าบันทึกเองได้จริงบนเว็บจริง" : `\nผลรวม: ไม่ผ่าน ${bad} ข้อ`);
process.exit(bad === 0 ? 0 : 1);
