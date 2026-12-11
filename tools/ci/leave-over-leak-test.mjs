#!/usr/bin/env node
/*
 * วันลาเกินสิทธิ์ของคนอื่นต้องไม่รั่ว (รอบที่ 302 · #46)
 *
 *   node tools/ci/leave-over-leak-test.mjs --url <ฐานข้อมูลทดสอบ>
 *
 * leave_over_in เป็นของภายในของ payroll_lines ใครเรียกตรงไม่ได้
 * และสลิปยังต้องนับวันเกินสิทธิ์ได้ถูกจำนวนเหมือนเดิม
 */
import { run, U, E } from "./as-user.mjs";

await run(async ({ tx, as, check }) => {
  const [c] = await tx`
    with m as (select to_char(current_date - interval '2 months', 'YYYY-MM') m)
    select m.m as month, to_char(public.cycle_to(m.m), 'YYYY-MM-DD') cut,
           to_char((public.cycle_to(m.m) - interval '1 month' + interval '1 day')::date, 'YYYY-MM-DD') start
      from m`;
  const [w] = await tx`
    select to_char(min(x), 'YYYY-MM-DD') first_day, to_char(max(x), 'YYYY-MM-DD') last_day, count(*)::int n
      from (select x from public.workdays_in(${c.start}, ${c.cut}) x limit 7) t`;
  const [{ y }] = await tx`select public.leave_year_of(${w.first_day}) y`;

  await tx`delete from public.leave_requests where employee_id = ${E.gm}`;
  /* สิทธิ์ลาป่วย 2 วัน ลาไป 7 วันทำงาน → เกิน 5 */
  await tx`insert into public.leave_entitlements (employee_id, leave_type, year_be, days)
           values (${E.gm}, 'ลาป่วย', ${y}, 2)`;
  await tx`insert into public.leave_requests (employee_id, leave_type, from_date, to_date, days, reason, status)
           values (${E.gm}, 'ลาป่วย', ${w.first_day}, ${w.last_day}, ${w.n}, 'ฉาก', 'approved')`;

  const call = `select employee_id, days from public.leave_over_in('${c.start}','${c.cut}')`;
  for (const [who, user] of [["พนักงานทั่วไป", U.staff], ["ฝ่ายบุคคล", U.hr], ["ผู้บริหาร", U.ceo]]) {
    const r = await as(user, call);
    check(`${who}เรียก leave_over_in ตรง ๆ`, r.error ?? `${r.rows.length} แถว`, "42501");
  }

  const lines = async (user) =>
    (await as(user, `select employee_id, absent_days from public.payroll_lines('${c.month}')`)).rows;
  const hr = await lines(U.hr);
  check("สลิปที่ฝ่ายบุคคลเห็นยังนับวันเกินสิทธิ์ของ gm",
    Number(hr.find((x) => x.employee_id === E.gm)?.absent_days), 5);
  const staff = await lines(U.staff);
  check("พนักงานเห็นสลิปของตัวเองเท่านั้น", staff.map((x) => x.employee_id).join(","), E.staff);
});
