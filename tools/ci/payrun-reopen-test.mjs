#!/usr/bin/env node
/*
 * เปิดรอบจ่ายของกลุ่มหนึ่ง ต้องไม่ปลดใบเบิกที่อีกกลุ่มจ่ายไปแล้ว (#28 · รอบที่ 301)
 *
 *   node tools/ci/payrun-reopen-test.mjs --url <ฐานข้อมูลทดสอบ>
 *
 * ของเดิม reopen_payrun ล้าง paid_in ของทุกใบในเดือนนั้น ใบของคนรายเดือนที่จ่ายไปแล้ว
 * กลับเป็น "ยังไม่จ่าย" แล้วเข้าสลิปรอบหน้าอีกรอบ = จ่ายซ้ำ
 */
import { check, emp, run } from "./payroll-fixture.mjs";

const MONTH = "2026-10";

await run("เปิดรอบจ่ายล้างเฉพาะใบเบิกของกลุ่มตัวเอง", async (t, tx) => {
  const mon = emp(8);
  const day = emp(10);
  await t.clearMonth(MONTH);
  await t.staff(mon, "full", 15000);
  await t.staff(day, "probat", 15000);
  const monClaim = await t.claim(mon, MONTH, 750, `${MONTH}-20`);
  const dayClaim = await t.claim(day, MONTH, 300, `${MONTH}-20`);

  const paidOf = async (id) =>
    (await tx`select paid_in from public.expense_claims where id = ${id}`)[0].paid_in ?? "ยังไม่จ่าย";

  check("ปิดครบกลุ่มรายเดือน", await t.payThrough(MONTH, "month"), "ok,ok,ok,ok");
  check("ปิดครบกลุ่มรายวัน", await t.payThrough(MONTH, "day"), "ok,ok,ok,ok");
  check("ใบคนรายเดือนถูกประทับว่าจ่ายแล้ว", await paidOf(monClaim), MONTH);
  check("ใบคนรายวันถูกประทับว่าจ่ายแล้ว", await paidOf(dayClaim), MONTH);

  check("เปิดรอบจ่ายกลุ่มรายวัน", t.word(await t.reopen(MONTH, "day")), "ok");
  check("ใบคนรายเดือนยังจ่ายแล้วเหมือนเดิม", await paidOf(monClaim), MONTH);
  check("ใบคนรายวันกลับเป็นยังไม่จ่าย", await paidOf(dayClaim), "ยังไม่จ่าย");

  check("ส่งยอดกลุ่มรายวันใหม่", t.word(await t.send(MONTH, "day")), "ok");
  check("CEO อนุมัติใหม่", t.word(await t.decide(MONTH, "day")), "ok");
  check("ปิดรอบกลุ่มรายวันใหม่", t.word(await t.close(MONTH, "day")), "ok");

  check("เปิดรอบจ่ายกลุ่มรายเดือน", t.word(await t.reopen(MONTH, "month")), "ok");
  check("ใบคนรายวันยังจ่ายแล้วเหมือนเดิม", await paidOf(dayClaim), MONTH);
  check("ใบคนรายเดือนกลับเป็นยังไม่จ่าย", await paidOf(monClaim), "ยังไม่จ่าย");
});
