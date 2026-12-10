#!/usr/bin/env node
/*
 * ลาชนตอกบัตรต้องยืนยันก่อนปิดรอบ — ตั้งแต่การปิดครั้งแรก (รอบที่ 302 · #56)
 *
 *   node tools/ci/leave-clash-close-test.mjs --url <ฐานข้อมูลทดสอบ>
 *
 * close_period สร้างแถวรอบด้วย INSERT แต่ด่านเป็นทริกเกอร์ before update อย่างเดียว
 * และนับตามเดือนปฏิทิน ไม่ใช่รอบ 26–25
 */
import { run, U, E } from "./as-user.mjs";

await run(async ({ tx, as, rpc, check }) => {
  const [c] = await tx`
    with m as (select to_char(current_date - interval '3 months', 'YYYY-MM') m),
         r as (select m.m, public.cycle_to(m.m) t, (public.cycle_to(m.m) - interval '1 month' + interval '1 day')::date f from m)
    select r.m as month,
           /* วันทำงานแรกของรอบ — อยู่ในเดือนปฏิทินก่อนหน้า */
           to_char((select min(x) from public.workdays_in(r.f, r.t) x), 'YYYY-MM-DD') in_cycle,
           /* หลังวันตัดรอบ แต่ยังเดือนปฏิทินเดียวกัน — เป็นของรอบถัดไป */
           to_char((select min(x) from public.workdays_in(r.t + 1, r.t + 10) x), 'YYYY-MM-DD') next_cycle
      from r`;
  await tx`delete from public.payruns where month >= ${c.month}`;
  await tx`delete from public.pay_periods where month >= ${c.month}`;

  const scene = async (emp, day, half) => {
    await tx`insert into public.leave_requests (employee_id, leave_type, from_date, to_date, days, half, reason, status)
             values (${emp}, 'ลาป่วย', ${day}, ${day}, 1, ${half}, 'ฉาก', 'approved')`;
    await tx`insert into public.punches (employee_id, type, at, work_date, geo_status)
             values (${emp}, 'in', ${day + " 09:00+07"}, ${day}, 'off')`;
  };
  const close = (group) => rpc(U.hr, `close_period('${c.month}','${group}',null)`);
  const listed = async () =>
    (await as(U.hr, `select emp_no from public.leave_clashes(
        (public.cycle_to('${c.month}') - interval '1 month' + interval '1 day')::date, public.cycle_to('${c.month}'))`)).rows
      .map((r) => r.emp_no).join(",");

  await scene(E.staff, c.in_cycle, null);
  await scene(E.website, c.in_cycle, "morning"); // ครึ่งวัน — มาตอกบัตรอีกครึ่งเป็นเรื่องปกติ
  await scene(E.maid, c.next_cycle, null);

  check("ปิดรอบครั้งแรกทั้งที่มีวันชนกันยังไม่ยืนยัน", await close("month"), "error:23514");
  check("รายการที่ต้องยืนยันมีเฉพาะลาเต็มวันในรอบ", await listed(), "QA08");

  /* แถวรอบมีอยู่แล้ว (เคยเปิดใหม่) ด่านก็ยังทำงาน */
  await tx`insert into public.pay_periods (month, pay_group, closed) values (${c.month}, 'day', false)`;
  check("ปิดรอบที่มีแถวอยู่แล้ว", await close("day"), "error:23514");

  check("ยืนยันวันที่ชนกัน", await rpc(U.hr, `leave_clash_confirm('QA08','${c.in_cycle}','มาทำงานครึ่งวัน')`), "ok");
  check("ยืนยันครบแล้วปิดได้", await close("month"), "ok");
});
