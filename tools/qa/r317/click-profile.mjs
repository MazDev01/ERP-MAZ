#!/usr/bin/env node
/*
 * กดปุ่มจริงบนเว็บจริง — แก้ข้อมูลส่วนตัวแล้วคืนค่าเดิม (รอบที่ 317)
 *
 *   node --env-file=.env.local tools/qa/r317/click-profile.mjs
 *
 * ⚠️ เขียนลงทะเบียนพนักงานจริง เจ้าของอนุญาตแบบจำกัดขอบเขต 14 ธ.ค. 2569
 * จดค่าเดิมจากฐานข้อมูลก่อนแก้ แล้วคืนค่าเดิมกลับทุกครั้ง ตรวจผลจากฐานข้อมูล
 * ไม่แตะชื่อ นามสกุล หรืออะไรที่คนอื่นเห็น แก้เฉพาะเบอร์โทรของบัญชีทดสอบเอง
 */
import { chromium } from "playwright";
import postgres from "postgres";

const BASE = process.env.QA_URL || "https://erp-maz.vercel.app";
const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false, onnotice: () => {} });
const USER = process.env.QA_USER ?? "";

let bad = 0;
const ok = (name, pass, why = "") => {
  if (!pass) bad += 1;
  console.log(`${pass ? "ผ่าน  " : "ไม่ผ่าน"} ${name}${pass ? "" : " — " + why}`);
};

const me = (await sql`select e.id, e.phone from public.employees e
  join public.user_accounts a on a.employee_id = e.id where a.username = ${USER}`)[0];
if (!me) { console.error("หาแถวพนักงานของบัญชีนี้ไม่เจอ"); await sql.end(); process.exit(2); }
const BEFORE = me.phone ?? "";
const TEST = "0800000099";
console.log(`ค่าเดิมของเบอร์โทร: ${BEFORE ? `มี (${BEFORE.length} ตัวอักษร)` : "ว่าง"}`);

const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1440, height: 980 }, locale: "th-TH" })).newPage();
try {
  await page.goto(`${BASE}/login`, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForFunction(() => {
    const b = [...document.querySelectorAll("button")].find((x) => /เข้าสู่ระบบ/.test(x.textContent ?? ""));
    return b && !b.disabled && !/กำลังเตรียม/.test(b.textContent ?? "");
  }, null, { timeout: 60000 });
  await page.getByPlaceholder("ชื่อผู้ใช้").fill(USER);
  await page.getByPlaceholder("รหัสผ่าน").fill(process.env.QA_PW ?? "");
  await page.getByRole("button", { name: /เข้าสู่ระบบ/ }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 60000 });

  await page.goto(`${BASE}/profile`, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForTimeout(2000);
  /* บางจอเปิดโหมดแก้ไขมาให้เลย ไม่มีปุ่มให้กด — กดเฉพาะเมื่อมีจริง */
  const edit = page.getByRole("button", { name: /แก้ไขข้อมูลส่วนตัว/ });
  if (await edit.count()) { await edit.first().click(); await page.waitForTimeout(1200); }

  /* หาช่องเบอร์โทรจากค่าที่อยู่ในช่อง ไม่พึ่ง placeholder ที่อาจเปลี่ยน */
  const phone = page.locator('input[type="tel"], input[inputmode="tel"], input[inputmode="numeric"]').first();
  const found = (await phone.count()) > 0;
  ok("เปิดฟอร์มแก้ข้อมูลส่วนตัวและเจอช่องเบอร์โทร", found, "ไม่เจอช่องเบอร์โทร");
  if (!found) throw new Error("ไม่เจอช่องเบอร์โทร");

  await phone.fill(TEST);
  await page.getByRole("button", { name: /^บันทึก/ }).last().click();
  await page.waitForTimeout(3000);

  /* ระบบจัดรูปแบบเบอร์ให้เองตอนบันทึก (ใส่ขีด) เทียบเฉพาะตัวเลขจึงจะตรงกับของจริง */
  const digits = (v) => String(v ?? "").replace(/\D/g, "");
  const now = (await sql`select phone from public.employees where id = ${me.id}`)[0].phone;
  ok("กดบันทึกแล้วเบอร์ใหม่เข้าทะเบียนพนักงานจริง", digits(now) === digits(TEST),
     `ในฐานข้อมูลเป็น ${now}`);
  console.log(`ข้อมูล  ระบบจัดรูปแบบให้เป็น ${now} จากที่กรอก ${TEST}`);

  /* ── คืนค่าเดิม ── */
  await page.goto(`${BASE}/profile`, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForTimeout(2000);
  const edit2 = page.getByRole("button", { name: /แก้ไขข้อมูลส่วนตัว/ });
  if (await edit2.count()) { await edit2.first().click(); await page.waitForTimeout(1200); }
  const phone2 = page.locator('input[type="tel"], input[inputmode="tel"], input[inputmode="numeric"]').first();
  await phone2.fill(BEFORE);
  await page.getByRole("button", { name: /^บันทึก/ }).last().click();
  await page.waitForTimeout(3000);
} catch (e) {
  bad += 1;
  console.log(`ไม่ผ่าน ล้มกลางคัน — ${String(e.message).split("\n")[0].slice(0, 110)}`);
} finally {
  await browser.close();
}

/*
 * รอให้การบันทึกลงฐานข้อมูลจริงก่อนตรวจ — หน้าจอบันทึกแบบไม่รอคำตอบ
 * รอบก่อนอ่านเร็วเกินไปแล้วรายงานว่าคืนค่าไม่สำเร็จ ทั้งที่ลงถูกต้องอยู่แล้ว
 */
let back = "";
for (let i = 0; i < 10; i += 1) {
  back = (await sql`select phone from public.employees where id = ${me.id}`)[0].phone ?? "";
  if (back === BEFORE) break;
  await new Promise((r) => setTimeout(r, 1000));
}
ok("คืนค่าเบอร์เดิมกลับแล้ว", back === BEFORE,
   `ตอนนี้เป็น ${back ? back.length + " ตัวอักษร" : "ว่าง"} เดิม ${BEFORE ? BEFORE.length + " ตัวอักษร" : "ว่าง"}`);
await sql.end();
console.log(bad === 0 ? "\nผลรวม: แก้และคืนค่าข้อมูลส่วนตัวด้วยการกดปุ่มจริงได้" : `\nผลรวม: ไม่ผ่าน ${bad} ข้อ`);
process.exit(bad === 0 ? 0 : 1);
