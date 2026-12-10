#!/usr/bin/env node
/*
 * ใบที่คาบเกี่ยววันตัดรอบที่ปิดแล้ว ตัดสินและย้อนไม่ได้ (รอบที่ 302 · #35)
 *
 *   node tools/ci/leave-straddle-lock-test.mjs --url <ฐานข้อมูลทดสอบ>
 *
 * payroll_lines นับใบลาด้วย from_date ใบที่เริ่มก่อนวันตัดรอบจึงเป็นของรอบที่ปิดไปแล้ว
 * ของเดิมเช็คล็อกด้วย to_date จึงอนุมัติได้หลังปิดรอบแล้วไม่ถูกหักเงินเลย
 */
import { run, U, E } from "./as-user.mjs";

await run(async ({ tx, rpc, check }) => {
  const [c] = await tx`
    with m as (select to_char(current_date - interval '2 months', 'YYYY-MM') m)
    select m.m as month,
           to_char(public.cycle_to(m.m) - 3, 'YYYY-MM-DD') before_cut,
           to_char(public.cycle_to(m.m) + 3, 'YYYY-MM-DD') after_cut,
           to_char(public.cycle_to(m.m) + 8, 'YYYY-MM-DD') later_from,
           to_char(public.cycle_to(m.m) + 14, 'YYYY-MM-DD') later_to,
           to_char(current_date, 'YYYY-MM') now_month
      from m`;

  await tx`delete from public.payruns where month >= ${c.month}`;
  await tx`delete from public.pay_periods where month >= ${c.month}`;
  await tx`delete from public.expense_claims where month in (${c.month}, ${c.now_month})`;

  const leave = async (emp, from, to, status) =>
    (await tx`insert into public.leave_requests (employee_id, leave_type, from_date, to_date, days, reason, status)
              values (${emp}, 'ลาไม่รับค่าจ้าง', ${from}, ${to}, 1, 'ฉาก', ${status}) returning id`)[0].id;
  /* ย้อนคำตัดสินคือส่งกลับไปรออนุมัติ ใบจึงต้องมีรายการจริงอย่างน้อยหนึ่งแถว */
  const claim = async (emp, month) => {
    const [row] = await tx`insert into public.expense_claims (employee_id, month, status, approver_role)
              values (${emp}, ${month}, 'approved', 'gm') returning id`;
    await tx`insert into public.expense_other_rows (claim_id, on_date, kind, amount)
             values (${row.id}, ${month + "-05"}, 'ค่าเดินทาง', 100)`;
    return row.id;
  };

  const pending = await leave(E.staff, c.before_cut, c.after_cut, "pending");
  const decided = await leave(E.website, c.before_cut, c.after_cut, "approved");
  const later = await leave(E.maid, c.later_from, c.later_to, "pending");
  const oldClaim = await claim(E.staff, c.month);
  const newClaim = await claim(E.website, c.now_month);

  await tx`insert into public.pay_periods (month, pay_group, closed) values (${c.month}, 'month', true)`;

  check("อนุมัติลาที่คาบเกี่ยวรอบที่ปิดแล้ว",
    await rpc(U.gm, `decide_request('leave','${pending}',true,'อนุมัติ')`), "period_closed");
  /* ตีกลับไม่กระทบเงิน และเป็นทางเคลียร์ใบที่ค้าง — ยังทำได้เหมือนเดิม */
  check("ตีกลับลาที่คาบเกี่ยวยังได้",
    await rpc(U.gm, `decide_request('leave','${pending}',false,'ยื่นใหม่เฉพาะวันหลังตัดรอบ')`), "ok");
  check("ย้อนคำตัดสินลาที่คาบเกี่ยว",
    await rpc(U.gm, `undo_decision('leave','${decided}','ขอแก้')`), "period_closed");
  check("ลาหลังวันตัดรอบอนุมัติได้เหมือนเดิม",
    await rpc(U.gm, `decide_request('leave','${later}',true,'อนุมัติ')`), "ok");
  check("ย้อนใบเบิกของเดือนที่ปิดแล้ว",
    await rpc(U.gm, `undo_decision('expense','${oldClaim}','ขอแก้')`), "period_closed");
  check("ย้อนใบเบิกของเดือนที่ยังไม่ปิดได้",
    await rpc(U.gm, `undo_decision('expense','${newClaim}','ขอแก้')`), "ok");
});
