#!/usr/bin/env node
/*
 * สิ่งที่ CEO อนุมัติรายคน ต้องเท่ากับที่จ่ายจริง (#29 · รอบที่ 301)
 *
 *   node tools/ci/payroll-snapshot-test.mjs --url <ฐานข้อมูลทดสอบ>
 *
 * ของเดิมล็อกแค่ยอดรวมของกลุ่ม ฝ่ายบุคคลจึงย้ายเงินจากคนหนึ่งไปอีกคนหลังอนุมัติได้
 * บรรทัดสลิปก็เก็บตามที่หน้าเว็บส่งมา และสลิปติดลบก็ปิดรอบได้
 */
import { check, emp, HR, run } from "./payroll-fixture.mjs";

const MONTH = "2026-10";
const G = "month";

await run("ยอดที่ CEO อนุมัติรายคนคือยอดที่จ่าย", async (t, tx) => {
  const a = emp(8);
  const b = emp(4);
  await t.clearMonth(MONTH);
  await t.staff(a, "full", 20000);
  await t.staff(b, "full", 20000);

  const status = async () =>
    (await t.asUser(HR, `select status from public.pay_approvals where month = '${MONTH}' and pay_group = '${G}'`))[0]?.status;
  const adjust = (id, amount) =>
    t.asUser(HR, `insert into public.pay_adjusts (month, employee_id, amount, why)
                  values ('${MONTH}', '${id}', ${amount}, 'ชุดตรวจ') returning id`);
  const approve = async () => {
    check("  ส่งยอดให้ CEO", t.word(await t.send(MONTH, G)), "ok");
    check("  CEO อนุมัติ", t.word(await t.decide(MONTH, G)), "ok");
  };

  check("ปิดรอบเวลา", t.word(await t.closePeriod(MONTH, G)), "ok");

  /* ── ย้ายเงินด้วยรายการปรับปรุง ยอดรวมเท่าเดิม ── */
  await approve();
  await adjust(a, 5000);
  await adjust(b, -5000);
  check("แก้รายการปรับปรุงหลังอนุมัติ การอนุมัติเป็นโมฆะ", await status(), "draft");
  check("ย้ายเงินระหว่างคนหลังอนุมัติ ปิดรอบไม่ได้", t.word(await t.close(MONTH, G)), "not_approved");

  /* ── เงินเพิ่มก็เหมือนกัน แต่กดบันทึกซ้ำค่าเดิมไม่ทำให้โมฆะ ── */
  const extra = (n) =>
    t.asUser(HR, `insert into public.pay_extras (month, employee_id, incentive, allowance)
                  values ('${MONTH}', '${a}', ${n}, 0)
                  on conflict (month, employee_id) do update set incentive = excluded.incentive, updated_at = now()`);
  await extra(100);
  await approve();
  await extra(100);
  check("บันทึกเงินเพิ่มค่าเดิม การอนุมัติยังอยู่", await status(), "approved");
  await extra(200);
  check("แก้เงินเพิ่มหลังอนุมัติ การอนุมัติเป็นโมฆะ", await status(), "draft");

  /* ── ต้นทางอื่นที่ไม่มีทริกเกอร์ (เงินเดือน) ยอดรวมเท่าเดิมแต่รายคนเปลี่ยน ── */
  const swap = async () => {
    await tx`update public.salary_steps set salary = case when employee_id = ${a} then 40000 - salary else 40000 - salary end
              where employee_id in (${a}, ${b})`;
  };
  await t.staff(a, "full", 25000);
  await t.staff(b, "full", 15000);
  await approve();
  await swap();
  check("รายคนเปลี่ยนแต่ยอดรวมเท่าเดิม ปิดรอบไม่ได้", t.word(await t.close(MONTH, G)), "approval_stale");
  check("แล้วกลับเป็นร่างให้ส่งใหม่ได้", await status(), "draft");

  check("ส่งยอดใหม่", t.word(await t.send(MONTH, G)), "ok");
  await swap();
  check("ยอดรายคนเปลี่ยนก่อน CEO กด อนุมัติไม่ได้", t.word(await t.decide(MONTH, G)), "approval_stale");

  /* ── วันขาดงานติดลบ = เติมเงินให้ตัวเอง ── */
  const bad = { [a]: -10 };
  check("ส่งยอดด้วยวันขาดงานติดลบ", t.word(await t.send(MONTH, G, bad)), "bad_absent");
  await approve();
  check("ปิดรอบด้วยวันขาดงานติดลบ", t.word(await t.close(MONTH, G, bad)), "bad_absent");

  /* ── สลิปติดลบปิดรอบไม่ได้ และต้องบอกว่าใคร ── */
  await adjust(b, -90000);
  await approve();
  const neg = await t.close(MONTH, G);
  check("สลิปติดลบ ปิดรอบไม่ได้", t.word(neg), "negative_net");
  const bName = (await tx`select trim(first_name || ' ' || last_name) n from public.employees where id = ${b}`)[0].n;
  check("บอกชื่อคนที่ติดลบ", (neg.names ?? []).join(","), bName);
  await t.asUser(HR, `delete from public.pay_adjusts where month = '${MONTH}' and amount = -90000`);

  /* ── บรรทัดสลิปมาจากฐานข้อมูล ไม่ใช่จากหน้าเว็บ ── */
  await approve();
  const want = (await t.lines(MONTH)).find((l) => l.employee_id === a);
  check("ปิดรอบ", t.word(await t.close(MONTH, G, {}, () => ({ base: 999999, net: 999999, name: "ปลอม" }))), "ok");
  const slip = (await t.asUser(HR, `select line, net from public.payslip_lines where month = '${MONTH}' and employee_id = '${a}'`))[0];
  check("ฐานในสลิปคือที่ฐานข้อมูลคิด", Number(slip.line.base), Number(want.base));
  check("สุทธิในสลิปคือที่ฐานข้อมูลคิด", Number(slip.line.net), Number(want.net));
  check("สลิปใช้รหัสพนักงาน", slip.line.id, want.emp_no);
  check("สลิปเก็บรายการปรับปรุงพร้อมเหตุผล", slip.line.adjust?.[0]?.why, "ชุดตรวจ");
  const sum = (await t.asUser(HR, `select sum from public.payruns where month = '${MONTH}' and pay_group = '${G}'`))[0].sum;
  check("ยอดรวมของรอบเก็บบรรทัดจากฐานข้อมูล", Number(sum.lines.find((l) => l.id === want.emp_no).base), Number(want.base));

  /* ── จ่ายไปแล้วแก้ตัวตั้งไม่ได้ ── */
  const late = await adjust(a, 100);
  check("เพิ่มรายการปรับปรุงของรอบที่จ่ายแล้วไม่ได้", /payrun_closed/.test(late.error ?? ""), true);
  check("การอนุมัติของรอบที่จ่ายแล้วไม่ถูกลบ", await status(), "approved");
});
