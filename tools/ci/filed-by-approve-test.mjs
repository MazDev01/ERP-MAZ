#!/usr/bin/env node
/*
 * คนที่ยื่นแทน อนุมัติใบนั้นเองไม่ได้ (รอบที่ 302 · #36)
 *
 *   node tools/ci/filed-by-approve-test.mjs --url <ฐานข้อมูลทดสอบ>
 *
 * พนักงานที่ยังไม่มีบัญชีให้ pm/gm/hr ยื่นแทนได้ — คนยื่นต้องไม่ใช่คนตัดสินใบเดียวกัน
 * และ filed_by ต้องมาจากฐานข้อมูล ไม่ใช่ค่าที่ผู้ยื่นส่งมา (เว้นว่างหรือใส่ชื่อคนอื่นก็หลบไม่ได้)
 */
import { run, U, E } from "./as-user.mjs";

await run(async ({ tx, as, rpc, check }) => {
  /* พนักงานใหม่ที่ยังไม่มีบัญชี ตำแหน่งฝ่ายขาย — ใบลาและโอทีไปถึง gm */
  /* gm สองคน — ผู้อนุมัติคนเดียวของใบยื่นแทนใบนั้นไม่ได้แล้ว (รอบที่ 306 ตรวจใน filer-route-test) */
  await tx`update public.user_accounts set roles = '{sales,gm}' where user_id = ${U.sales}`;
  const [{ id: noacc }] = await tx`insert into public.employees (emp_no, first_name, last_name, position, pos_key, status, started_at)
      values ('QA99', 'ไม่มีบัญชี', 'ทดสอบ', 'sales', 'sales', 'active', current_date - 200) returning id`;
  const day = (await tx`select to_char(x, 'YYYY-MM-DD') d
      from public.workdays_in(current_date + 20, current_date + 80) x limit 8`).map((r) => r.d);

  /* ยื่นผ่านกติกาแถวจริงในฐานะผู้ใช้ คืนรหัสใบ */
  const file = async (user, stmt) => {
    const r = await as(user, stmt);
    if (r.error) throw new Error(`ยื่นใบไม่ได้: ${r.message}`);
    return r.rows[0].id;
  };
  const leave = (d, filedBy) => `insert into public.leave_requests
      (employee_id, leave_type, from_date, to_date, days, reason, status${filedBy ? ", filed_by" : ""})
      values ('${noacc}', 'ลากิจ', '${d}', '${d}', 1, 'ยื่นแทน', 'pending'${filedBy ? `, '${filedBy}'` : ""}) returning id`;
  const ot = (d) => `insert into public.ot_requests (employee_id, work_date, start_min, end_min, hours, reason, status)
      values ('${noacc}', '${d}', 1170, 1320, 1, 'ยื่นแทน', 'pending') returning id`;
  const decide = (user, kind, id, ok = true) => rpc(user, `decide_request('${kind}','${id}',${ok},'ผล')`);
  const undo = (user, kind, id) => rpc(user, `undo_decision('${kind}','${id}','ขอแก้')`);

  const otId = await file(U.gm, ot(day[0]));
  check("gm ยื่นโอทีแทนแล้วอนุมัติเอง", await decide(U.gm, "ot", otId), "own_filing");
  const byGm = await file(U.gm, leave(day[1]));
  check("gm ยื่นลาแทนแล้วอนุมัติเอง", await decide(U.gm, "leave", byGm), "own_filing");
  check("gm ยื่นลาแทนแล้วตีกลับเอง", await decide(U.gm, "leave", byGm, false), "own_filing");
  const spoof = await file(U.gm, leave(day[2], E.hr));
  check("ใส่ filed_by เป็นคนอื่นก็ยังอนุมัติเองไม่ได้", await decide(U.gm, "leave", spoof), "own_filing");

  const claim = await file(U.gm, `insert into public.expense_claims (employee_id, month, status, approver_role)
      values ('${noacc}', to_char(current_date, 'YYYY-MM'), 'pending', 'gm') returning id`);
  check("gm ยื่นใบเบิกแทนแล้วอนุมัติเอง", await decide(U.gm, "expense", claim), "own_filing");

  /* ย้อนคำตัดสินของใบที่ตัวเองยื่น */
  await tx`update public.leave_requests set status = 'approved' where id = ${byGm}`;
  check("gm ย้อนคำตัดสินใบที่ตัวเองยื่น", await undo(U.gm, "leave", byGm), "own_filing");

  /* ของเดิมต้องไม่พัง: คนหนึ่งยื่น อีกคนอนุมัติ */
  const byHr = await file(U.hr, leave(day[3]));
  check("hr ยื่นแทน gm อนุมัติ", await decide(U.gm, "leave", byHr), "ok");
  check("gm ย้อนใบที่ hr ยื่น", await undo(U.gm, "leave", byHr), "ok");

  /* บัญชีผู้อนุมัติที่ไม่ผูกทะเบียนพนักงาน ก็ยื่นเองอนุมัติเองไม่ได้ */
  await tx`update public.user_accounts set employee_id = null where user_id = ${U.gm}`;
  const unlinked = await file(U.gm, ot(day[4]));
  check("บัญชีไม่ผูกทะเบียนยื่นแทนแล้วอนุมัติเอง", await decide(U.gm, "ot", unlinked), "own_filing");
});
