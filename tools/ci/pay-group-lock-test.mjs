#!/usr/bin/env node
/*
 * เปลี่ยนประเภทพนักงานได้ต่อเมื่อรอบที่คาบเกี่ยวปิดจ่ายครบแล้ว (#45 · รอบที่ 301)
 *
 *   node tools/ci/pay-group-lock-test.mjs --url <ฐานข้อมูลทดสอบ>
 *
 * กลุ่มจ่ายอ่านจากประเภทพนักงาน ณ วันที่คิด ปิดกลุ่มรายวันแล้วเปลี่ยนเป็นพนักงานประจำ
 * กลุ่มรายเดือนจะคิดให้อีกทั้งรอบ = จ่ายซ้ำ · กลับลำดับกันก็ไม่ได้เงินช่วงทดลองงาน
 */
import { check, emp, HR, run } from "./payroll-fixture.mjs";

await run("เปลี่ยนกลุ่มจ่ายกลางรอบไม่ได้", async (t, tx) => {
  const x = emp(10);
  /* รอบล่าสุดที่พ้นวันตัดรอบแล้ว และรอบก่อนหน้านั้นสองรอบ — คิดจากวันนี้ของฐานข้อมูล */
  const ended = (await tx`
    select to_char(d, 'YYYY-MM') m
      from generate_series(date_trunc('month', now()) - interval '4 months', date_trunc('month', now()), interval '1 month') d
     where public.cycle_to(to_char(d, 'YYYY-MM')) < (now() at time zone 'Asia/Bangkok')::date
     order by d desc limit 3`).map((r) => r.m);
  const [last, , old] = ended;

  /* ล้างรอบเงินเดือนทั้งหมดในธุรกรรมนี้ แต่ละฉากจะได้เริ่มจากศูนย์ */
  const reset = async () => {
    for (const table of ["payslip_lines", "payslips", "payruns", "pay_approvals", "pay_periods"])
      await tx.unsafe(`delete from public.${table}`);
    await tx`update public.employees set emp_type = 'probat', started_at = '2026-01-10', left_at = null where id = ${x}`;
    await t.staff(x, "probat", 15000);
  };
  const change = async (type, id = x) => {
    const r = await t.asUser(HR, `update public.employees set emp_type = '${type}' where id = '${id}' returning id`);
    if (r.error) return /pay_group_locked/.test(r.error) ? "locked" : r.error;
    return r.length ? "ok" : "no_row";
  };
  const closed = async (month, group) => check(`  ปิดรอบ ${month} กลุ่ม ${group}`, await t.payThrough(month, group), "ok,ok,ok,ok");

  await reset();
  check("รอบที่ผ่านมายังไม่ปิดเลย", await change("full"), "locked");
  await closed(last, "day");
  check("ปิดแค่กลุ่มรายวัน เปลี่ยนเป็นประจำ", await change("full"), "locked");
  await closed(last, "month");
  check("ปิดครบสองกลุ่มแล้วเปลี่ยนได้", await change("full"), "ok");

  await reset();
  await closed(last, "month");
  check("ปิดแค่กลุ่มรายเดือน เปลี่ยนเป็นประจำ", await change("full"), "locked");

  /* รอบเก่าที่ปิดค้างไว้ครึ่งเดียวก็ยังคาบเกี่ยว */
  await reset();
  await closed(last, "day");
  await closed(last, "month");
  check("ปิดรอบเวลาของรอบเก่าไว้กลุ่มเดียว", t.word(await t.closePeriod(old, "day")), "ok");
  check("รอบเก่าที่ปิดค้างครึ่งเดียว", await change("full"), "locked");

  /* ฝึกงานไม่อยู่ในกลุ่มจ่าย — ย้ายออกต้องปิดของกลุ่มเดิม ย้ายเข้าต้องปิดของกลุ่มใหม่ */
  await reset();
  check("ทดลองงานเป็นฝึกงาน ทั้งที่ยังไม่จ่าย", await change("intern"), "locked");
  await closed(last, "day");
  check("ปิดกลุ่มเดิมแล้วเป็นฝึกงานได้", await change("intern"), "ok");
  check("ฝึกงานเป็นประจำ รอบรายเดือนยังเปิด", await change("full"), "locked");
  await closed(last, "month");
  check("ปิดกลุ่มใหม่แล้วเป็นประจำได้", await change("full"), "ok");

  /* คนที่เริ่มงานหลังรอบล่าสุดปิดไปแล้วไม่คาบเกี่ยวกับรอบไหน */
  await reset();
  await tx`update public.employees set started_at = (now() at time zone 'Asia/Bangkok')::date where id = ${x}`;
  check("คนเข้าใหม่แก้ประเภทได้เลย", await change("full"), "ok");

  /* กลุ่มที่ไม่มีใครเลยก็ต้องปิดได้ ไม่งั้นคนที่จะย้ายเข้ากลุ่มนั้นติดล็อกถาวร */
  await reset();
  await tx`update public.employees set emp_type = 'intern' where id = ${x} or emp_type = 'probat'`;
  check("ฝึกงานเป็นทดลองงาน รอบของกลุ่มว่างยังไม่ปิด", await change("probat"), "locked");
  await closed(last, "day");
  check("ปิดกลุ่มที่ไม่มีใครแล้วย้ายเข้าได้", await change("probat"), "ok");

  /* ช่องอื่นของทะเบียนแก้ได้ตามเดิม */
  await reset();
  const other = await t.asUser(HR, `update public.employees set nick = 'ชุดตรวจ' where id = '${x}' returning id`);
  check("แก้ข้อมูลอื่นได้แม้รอบยังเปิด", other.error ?? other.length, 1);
});
