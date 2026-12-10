#!/usr/bin/env node
/*
 * คนพ้นสภาพไม่มีบทบาทเหลือ และถอนคำตัดสินใบของตัวเองไม่ได้ (รอบที่ 302 · #60 ข้อ 4–5)
 *
 *   node tools/ci/roles-undo-own-test.mjs --url <ฐานข้อมูลทดสอบ>
 */
import { run, U, E } from "./as-user.mjs";

await run(async ({ tx, as, rpc, check }) => {
  const day = (await tx`select to_char(x, 'YYYY-MM-DD') d
      from public.workdays_in(current_date + 20, current_date + 80) x limit 4`).map((r) => r.d);
  const leave = async (emp, d, filedBy = null) =>
    (await tx`insert into public.leave_requests (employee_id, leave_type, from_date, to_date, days, reason, status, filed_by)
        values (${emp}, 'ลากิจ', ${d}, ${d}, 1, 'ฉาก', 'pending', ${filedBy}) returning id`)[0].id;
  const roles = async (user) => {
    const r = await as(user, "select coalesce(public.my_roles(), '{}')::text r");
    return r.error ?? r.rows[0].r;
  };

  /* ── ข้อ 5 · บัญชีหลายบทบาท ถอนคำตัดสินใบของตัวเอง ── */
  await tx`update public.user_accounts set roles = array['staff', 'gm'] where user_id = ${U.staff}`;
  for (const [what, filedBy, d] of [["ใบที่ฝ่ายบุคคลยื่นแทน", E.hr, day[0]], ["ใบที่ตัวเองยื่น", E.staff, day[1]]]) {
    const id = await leave(E.staff, d, filedBy);
    await tx`update public.leave_requests set status = 'approved' where id = ${id}`;
    check(`ถอนคำตัดสินของตัวเอง — ${what}`,
      await rpc(U.staff, `undo_decision('leave','${id}','ขอแก้')`), "own_request");
  }

  /* ── ข้อ 4 · พ้นสภาพแล้วแต่บัญชียังไม่ปิด ── */
  const pending = await leave(E.website, day[2]);
  check("ผู้จัดการที่ยังทำงานมีบทบาท", await roles(U.gm), "{gm}");
  await tx`update public.employees set status = 'left' where id = ${E.gm}`;
  check("พ้นสภาพแล้วไม่มีบทบาท", await roles(U.gm), "{}");
  check("พ้นสภาพแล้วอนุมัติไม่ได้", await rpc(U.gm, `decide_request('leave','${pending}',true,'ผล')`), "no_account");
  /* ให้ใบลาของ gm ประทับถึง gm เอง จะได้เห็นว่าด่านใบของตัวเองถูกข้ามไหม */
  await tx`insert into public.approval_routes_pos (kind, pos_key, approver_role)
           select 'leave', pos_key, 'gm' from public.employees where id = ${E.gm}`;
  const own = await leave(E.gm, day[3]);
  check("พ้นสภาพแล้วอนุมัติใบของตัวเองไม่ได้", await rpc(U.gm, `decide_request('leave','${own}',true,'ผล')`), "no_account");

  check("บัญชีที่ไม่ผูกทะเบียนยังมีบทบาท", await roles(U.ceo), "{ceo}");
});
