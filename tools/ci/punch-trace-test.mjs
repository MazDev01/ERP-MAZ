#!/usr/bin/env node
/*
 * ตอกบัตร — ปฏิเสธค่าความแม่นที่เป็นไปไม่ได้ และจดไอพี/อุปกรณ์ไว้ตรวจย้อนหลัง (รอบที่ 302 · #55)
 *
 *   node tools/ci/punch-trace-test.mjs --url <ฐานข้อมูลทดสอบ>
 *
 * พิกัดจากเครื่องปลอมได้เสมอ ชั้นนี้ลดได้เฉพาะของที่ปลอมแบบหยาบ และเหลือร่องรอยให้ตรวจ
 */
import { run, U, E } from "./as-user.mjs";

await run(async ({ tx, rpc, check }) => {
  await tx`delete from public.punches where employee_id in ${tx([E.staff, E.sales, E.pm])}`;
  await tx`insert into public.work_areas (name, lat, lng, radius_m)
           select 'ออฟฟิศทดสอบ', 18.78, 98.99, 200 where not exists (select 1 from public.work_areas where active)`;
  const [a] = await tx`select lat, lng from public.work_areas where active`;
  const punch = (user, acc, headers) => rpc(user, `clock_punch('in', ${a.lat}, ${a.lng}, ${acc})`, headers);
  const row = async (emp) =>
    (await tx`select to_jsonb(p) j from public.punches p where employee_id = ${emp}`)[0]?.j;

  check("ความแม่น 0 เมตร", await punch(U.staff, 0), "fake_acc");
  check("ความแม่น 0.4 เมตร", await punch(U.staff, 0.4), "fake_acc");
  check("ไม่มีรายการเกิดขึ้น", (await row(E.staff)) ? "มี" : "ไม่มี", "ไม่มี");

  check("ความแม่นปกติยังลงเวลาได้", await punch(U.staff, 12, {
    "cf-connecting-ip": "203.0.113.7",
    "x-forwarded-for": "10.0.0.1, 203.0.113.7",
    "user-agent": "TestPhone/1.0 " + "x".repeat(400),
  }), "ok");
  const first = await row(E.staff);
  check("จดไอพีจาก cf-connecting-ip", first?.client_ip, "203.0.113.7");
  check("จดอุปกรณ์ ตัดที่ 300 ตัวอักษร", [first?.user_agent?.slice(0, 13), first?.user_agent?.length].join(" "), "TestPhone/1.0 300");

  check("ไม่มี cf ใช้ x-forwarded-for", await punch(U.sales, 1, { "x-forwarded-for": "198.51.100.4" }), "ok");
  check("ไอพีจาก x-forwarded-for", (await row(E.sales))?.client_ip, "198.51.100.4");

  check("ไม่มีส่วนหัวคำขอก็ยังลงเวลาได้", await punch(U.pm, 25), "ok");
});
