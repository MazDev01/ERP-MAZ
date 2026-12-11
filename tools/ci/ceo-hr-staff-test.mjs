#!/usr/bin/env node
/*
 * ผู้บริหารทำรายการแทนฝ่ายบุคคลได้ แต่เฉพาะของคนฝ่ายบุคคล (#30 · รอบที่ 306)
 *
 *   node tools/ci/ceo-hr-staff-test.mjs --url <ฐานข้อมูลทดสอบ>
 *
 * หน้าของผู้บริหารต้องรู้ว่าทำแทนใครได้บ้าง แต่ผู้บริหารอ่านบทบาทของบัญชีคนอื่นไม่ได้
 * ฐานข้อมูลจึงเป็นคนตอบ ด้วยกติกาเดียวกับที่ใช้ตัดสินตอนเขียนจริง
 */
import { E, U, run } from "./as-user.mjs";

await run(async ({ tx, as, check }) => {
  const list = async (user) => {
    const r = await as(user, "select id from public.hr_editable_staff() as id");
    return r.error ? `error:${r.error}` : r.rows.map((x) => x.id).sort();
  };
  const text = (v) => (Array.isArray(v) ? v.join() : v);

  /* คนที่ถือบทบาทฝ่ายบุคคลพ่วงมาก็นับ แม้ตำแหน่งจะเป็นอย่างอื่น */
  await tx`update public.user_accounts set roles = '{sales,hr}' where user_id = ${U.sales}`;

  check("ผู้บริหารได้เฉพาะคนที่ถือบทบาทฝ่ายบุคคล", text(await list(U.ceo)), [E.hr, E.sales].sort().join());
  const byHr = await list(U.hr);
  check("ฝ่ายบุคคลทำแทนคนอื่นได้", byHr.includes(E.staff), true);
  check("แต่ไม่ใช่ของตัวเอง", byHr.includes(E.hr), false);
  check("พนักงานทั่วไปทำแทนใครไม่ได้", (await list(U.staff)).length, 0);

  const anon = await tx`select has_function_privilege('anon', 'public.hr_editable_staff()', 'execute') ok`;
  check("คนที่ไม่ล็อกอินเรียกไม่ได้", anon[0].ok, false);
});
