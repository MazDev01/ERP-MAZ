#!/usr/bin/env node
/*
 * ผู้อนุมัติคนเดียวของใบยื่นแทนเอง ใบนั้นจะไม่มีใครตัดสินได้ (#36 · รอบที่ 306)
 *
 *   node tools/ci/filer-route-test.mjs --url <ฐานข้อมูลทดสอบ>
 *
 * รอบ 302 ห้ามคนยื่นแทนตัดสินใบนั้นเอง ถ้าคนยื่นเป็นผู้อนุมัติคนเดียวในสาย ใบจะค้างตลอดไป
 * ต้องปฏิเสธตั้งแต่ตอนยื่นเมื่อยังมีฝ่ายบุคคลคนอื่นยื่นแทนได้ ไม่มีก็ปล่อยตามเดิม (รอเจ้าของตัดสิน)
 */
import { E, U, run } from "./as-user.mjs";

await run(async ({ tx, as, rpc, check }) => {
  const person = async (emp_no, position) => (await tx`insert into public.employees
      (emp_no, first_name, last_name, position, pos_key, status, started_at)
      values (${emp_no}, 'ไม่มีบัญชี', 'ทดสอบ', ${position}, ${position}, 'active', current_date - 200) returning id`)[0].id;
  const sales = await person("QA98", "sales");
  const day = (await tx`select to_char(x, 'YYYY-MM-DD') d
      from public.workdays_in(current_date + 20, current_date + 90) x limit 12`).map((r) => r.d);
  let n = 0;

  const leave = (who) => `insert into public.leave_requests
      (employee_id, leave_type, from_date, to_date, days, reason, status)
      values ('${who}', 'ลากิจ', '${day[n]}', '${day[n++]}', 1, 'ยื่นแทน', 'pending') returning id`;
  const ot = (who) => `insert into public.ot_requests (employee_id, work_date, start_min, end_min, hours, reason, status)
      values ('${who}', '${day[n++]}', 1170, 1320, 1, 'ยื่นแทน', 'pending') returning id`;
  const claim = (who) => `insert into public.expense_claims (employee_id, month, status, approver_role)
      values ('${who}', to_char(current_date, 'YYYY-MM'), 'pending', 'gm') returning id`;
  const refused = (r) => (r.error ? `${r.error}${/ฝ่ายบุคคล/.test(r.message) ? " บอกให้ฝ่ายบุคคลยื่น" : ""}` : "ยื่นได้");
  const NO = "23514 บอกให้ฝ่ายบุคคลยื่น";

  check("ผู้อนุมัติคนเดียวยื่นลาแทน ถูกปฏิเสธ", refused(await as(U.gm, leave(sales))), NO);
  check("ยื่นโอทีแทนก็เช่นกัน", refused(await as(U.gm, ot(sales))), NO);
  check("ยื่นใบเบิกแทนก็เช่นกัน", refused(await as(U.gm, claim(sales))), NO);

  /* ฝ่ายบุคคลยื่นแทน ผู้อนุมัติคนเดิมตัดสินได้ตามปกติ */
  const byHr = await as(U.hr, leave(sales));
  check("ฝ่ายบุคคลยื่นแทนได้", refused(byHr), "ยื่นได้");
  const id = byHr.rows[0].id;
  check("ผู้อนุมัติตัดสินใบนั้นได้", await rpc(U.gm, `decide_request('leave','${id}',true,'ผล')`), "ok");
  check("และย้อนคำตัดสินได้ตามเดิม", await rpc(U.gm, `undo_decision('leave','${id}','ขอแก้')`), "ok");

  /* ไม่มีฝ่ายบุคคลคนอื่นให้ยื่นแทน — ไม่เปลี่ยนพฤติกรรม รอเจ้าของตัดสิน */
  await tx`update public.approval_routes set approver_role = 'hr' where kind = 'leave' and from_role = 'maid'`;
  const maid = await person("QA97", "maid");
  check("ฝ่ายบุคคลคนเดียวของบริษัทเป็นทั้งผู้ยื่นและผู้อนุมัติ ยังยื่นได้", refused(await as(U.hr, leave(maid))), "ยื่นได้");

  /* มีผู้อนุมัติอีกคนในบทบาทเดียวกัน ยื่นแทนได้ตามเดิม */
  await tx`update public.user_accounts set roles = '{sales,gm}' where user_id = ${U.sales}`;
  check("มี gm สองคน คนหนึ่งยื่นแทนได้", refused(await as(U.gm, ot(sales))), "ยื่นได้");

  /* ใบของตัวเองไม่เกี่ยวกับกฎนี้ */
  await tx`update public.user_accounts set roles = '{sales}' where user_id = ${U.sales}`;
  check("ยื่นของตัวเองได้ตามเดิม", refused(await as(U.gm, ot(E.gm))), "ยื่นได้");
});
