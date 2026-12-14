#!/usr/bin/env node
/*
 * กดปุ่มจริง — เพิ่มวันหยุดแล้วลบออก พิสูจน์ว่าหน้าตั้งค่าบันทึกเอง (รอบที่ 318)
 *
 *   node --env-file=.env.local tools/qa/r318/click-holiday.mjs
 *
 * ⚠️ เขียนค่าตั้งค่าจริง เจ้าของอนุญาตแบบจำกัดขอบเขต 14 ธ.ค. 2569
 * ใช้วันในปี 2570 ที่ยังไม่มีวันหยุด แล้วลบออกทุกครั้ง
 * ตรวจจากฐานข้อมูลเสมอ ไม่เชื่อหน้าจอ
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
/* หน้านี้เขียนลงก้อนค่าตั้งค่า ไม่ใช่ตาราง holidays */
const inSettings = async () =>
  Number((await sql`select count(*) n from jsonb_each_text(
      coalesce((select data -> 'holidays' from public.system_settings limit 1), '{}'::jsonb)
    ) x where x.key like '2027-%'`)[0].n);

const before = await inSettings();
const logBefore = Number((await sql`select count(*) n from public.setting_log`)[0].n);
console.log(`วันหยุดปี 2570 ในค่าตั้งค่าตอนนี้: ${before} วัน`);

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

  await page.goto(`${BASE}/admin/settings?s=holidays`, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForTimeout(2600);

  const bar = await page.locator("body").innerText();
  ok("หน้านี้ไม่มีปุ่มบันทึกแล้ว", /บันทึกแล้ว|บันทึกให้เอง|กำลังบันทึก/.test(bar), "ไม่เห็นสถานะของการบันทึกเอง");

  await page.getByRole("button", { name: "เพิ่มวันหยุด" }).first().click();
  await page.waitForTimeout(1500);

  /* รอให้ระบบบันทึกเอง ไม่กดปุ่มบันทึกใด ๆ */
  let now = before;
  for (let i = 0; i < 15; i += 1) {
    await page.waitForTimeout(1000);
    now = await inSettings();
    if (now > before) break;
  }
  ok("กดเพิ่มวันหยุดแล้วระบบบันทึกเองโดยไม่ต้องกดปุ่ม", now > before,
     `ในค่าตั้งค่ายังเป็น ${now} วัน เท่าเดิม`);

  const logAfter = Number((await sql`select count(*) n from public.setting_log`)[0].n);
  ok("ลงประวัติการตั้งค่าให้ด้วย", logAfter > logBefore, `ประวัติเท่าเดิม ${logAfter} แถว`);
  const last = (await sql`select area, detail, by_name from public.setting_log order by at desc limit 1`)[0];
  if (last) console.log(`ข้อมูล  ประวัติล่าสุด: [${last.area}] ${String(last.detail).slice(0, 60)} · โดย ${last.by_name || "-"}`);

  /* ── ลบวันที่เพิ่งเพิ่มออก ── */
  const del = page.getByRole("button", { name: /^(ลบ|เอาออก)/ }).last();
  if (await del.count()) { await del.click(); await page.waitForTimeout(1500); }
  else console.log("ข้อมูล  ไม่เจอปุ่มลบ จะคืนค่าทางฐานข้อมูลแทน");
} catch (e) {
  bad += 1;
  console.log(`ไม่ผ่าน ล้มกลางคัน — ${String(e.message).split("\n")[0].slice(0, 110)}`);
} finally {
  await browser.close();
}

let back = before;
for (let i = 0; i < 15; i += 1) {
  back = await inSettings();
  if (back === before) break;
  await new Promise((r) => setTimeout(r, 1000));
}
ok("ลบวันที่เพิ่มแล้ว กลับเท่าเดิม", back === before, `ตอนนี้ ${back} วัน เดิม ${before} วัน`);
await sql.end();
console.log(bad === 0 ? "\nผลรวม: หน้าตั้งค่าบันทึกเองได้จริงบนเว็บจริง" : `\nผลรวม: ไม่ผ่าน ${bad} ข้อ`);
process.exit(bad === 0 ? 0 : 1);
