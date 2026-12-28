#!/usr/bin/env node
/*
 * ฝ่ายบุคคลทำรายการให้ตัวเองไม่ได้ (รอบที่ 302 · #30)
 *
 *   node tools/ci/hr-self-action-test.mjs --url <ฐานข้อมูลทดสอบ>
 *
 * บันทึกลาย้อนหลัง เติม/ลบตอกบัตร แก้มาสาย เพิ่มสิทธิ์ลา ของตัวเอง → ต้องถูกปฏิเสธ
 * ให้ผู้บริหารทำแทนได้ (เฉพาะแฟ้มของคนฝ่ายบุคคล) และทุกครั้งต้องลง audit_log
 */
import { run, U, E } from "./as-user.mjs";

await run(async ({ tx, as, rpc, check }) => {
  const [d] = await tx`select to_char(min(x), 'YYYY-MM-DD') leave_day
      from public.workdays_in(current_date + 20, current_date + 60) x`;
  const [p] = await tx`select to_char(max(x), 'YYYY-MM-DD') past_day
      from public.workdays_in(current_date - 10, current_date - 1) x`;
  const year = Number(d.leave_day.slice(0, 4)) + 543;

  const punch = (emp) => `hr_add_punch('${emp}','in','${p.past_day} 09:00+07','ลืมกด')`;
  const leave = (emp) => `hr_record_leave('${emp}','ลากิจ','${d.leave_day}','${d.leave_day}',1,'ยกยอด')`;
  const edit = (emp) => `insert into public.time_edits (employee_id,on_date,kind,value,why)
      values ('${emp}','${p.past_day}','late',0,'แก้') returning employee_id`;
  const ent = (emp) => `insert into public.leave_entitlements (employee_id,leave_type,year_be,days)
      values ('${emp}','ลากิจ',${year},30) returning employee_id`;
  const wrote = (r) => (r.error ? `error:${r.error}` : r.rows.length ? "ok" : "none");

  /* ── ของตัวเอง ── */
  check("hr เติมตอกบัตรให้ตัวเอง", await rpc(U.hr, punch(E.hr)), "own_record");
  check("hr บันทึกลาอนุมัติแล้วให้ตัวเอง", await rpc(U.hr, leave(E.hr)), "own_record");
  check("hr แก้นาทีมาสายของตัวเอง", wrote(await as(U.hr, edit(E.hr))), "error:42501");
  check("hr เพิ่มสิทธิ์ลาให้ตัวเอง", wrote(await as(U.hr, ent(E.hr))), "error:42501");

  /* แถวของ hr ที่มีอยู่แล้ว แก้หรือลบเองก็ไม่ได้ */
  await tx`insert into public.time_edits (employee_id,on_date,kind,value,why)
           values (${E.hr}, ${p.past_day}, 'ot', 2, 'ฉาก')`;
  check("hr แก้รายการเดิมของตัวเอง",
    wrote(await as(U.hr, `update public.time_edits set value = 9 where employee_id='${E.hr}' returning employee_id`)), "none");
  check("hr ลบรายการเดิมของตัวเอง",
    wrote(await as(U.hr, `delete from public.time_edits where employee_id='${E.hr}' returning employee_id`)), "none");

  /* ── ของคนอื่น ยังทำได้เหมือนเดิม ── */
  check("hr เติมตอกบัตรให้พนักงาน", await rpc(U.hr, punch(E.staff)), "ok");
  check("hr บันทึกลาให้พนักงาน", await rpc(U.hr, leave(E.staff)), "ok");
  check("hr แก้มาสายของพนักงาน", wrote(await as(U.hr, edit(E.staff))), "ok");
  check("hr เพิ่มสิทธิ์ลาให้พนักงาน", wrote(await as(U.hr, ent(E.staff))), "ok");

  /* ── ผู้บริหารทำแทนฝ่ายบุคคล ── */
  check("ceo เติมตอกบัตรให้ hr", await rpc(U.ceo, punch(E.hr)), "ok");
  check("ceo บันทึกลาให้ hr", await rpc(U.ceo, leave(E.hr)), "ok");
  check("ceo แก้มาสายของ hr", wrote(await as(U.ceo, edit(E.hr))), "ok");
  check("ceo เพิ่มสิทธิ์ลาให้ hr", wrote(await as(U.ceo, ent(E.hr))), "ok");
  /* สิทธิ์ของผู้บริหารไม่ได้ขยายไปถึงคนอื่น */
  check("ceo เติมตอกบัตรให้พนักงานทั่วไปไม่ได้", await rpc(U.ceo, punch(E.website)), "not_hr");
  check("ceo แก้มาสายของพนักงานทั่วไปไม่ได้", wrote(await as(U.ceo, edit(E.website))), "error:42501");

  /* ลบตอกบัตรที่คนอื่นเติมให้ตัวเอง ก็คือแก้เวลาของตัวเอง */
  const [mine] = await tx`select id from public.punches where employee_id = ${E.hr} and by_hr limit 1`;
  check("hr ลบตอกบัตรของตัวเองที่ ceo เติมให้", await rpc(U.hr, `hr_remove_punch('${mine?.id}','ลบ')`), "own_record");
  check("ceo ลบตอกบัตรของ hr ได้", await rpc(U.ceo, `hr_remove_punch('${mine?.id}','เติมผิด')`), "ok");

  /* ── ทุกครั้งต้องลง audit_log ── */
  const count = async (action, actor) =>
    (await tx`select count(*)::int n from public.audit_log
               where action = ${action} and actor = ${actor} and target is not null`)[0].n;
  check("audit_log การเพิ่ม time_edits โดย hr", await count("time_edits_insert", U.hr), 1);
  check("audit_log การเพิ่มสิทธิ์ลาโดย hr", await count("leave_entitlements_insert", U.hr), 1);
  await as(U.hr, `update public.time_edits set value = 5 where employee_id='${E.staff}'`);
  await as(U.hr, `delete from public.time_edits where employee_id='${E.staff}'`);
  check("audit_log การแก้ไข", await count("time_edits_update", U.hr), 1);
  check("audit_log การลบ", await count("time_edits_delete", U.hr), 1);

  /* ── รอบที่ 526 (HRM-P04): hr ทำค่าตอบแทนพิเศษ/ปรับเงินให้ตัวเองได้ แต่ต้องโปร่งใสต่อผู้บริหาร ──
     ประทับผู้เขียนฝั่งเซิร์ฟเวอร์ (ปลอมไม่ได้) + ลง audit_log hr_self_pay เมื่อทำให้ตัวเอง */
  const M = "2099-01";
  const selfPay = async (target) =>
    (await tx`select count(*)::int n from public.audit_log
               where action = 'hr_self_pay' and target = ${target} and detail->>'month' = ${M}`)[0].n;
  const writerExtra = async (emp) =>
    (await tx`select updated_by from public.pay_extras where month = ${M} and employee_id = ${emp}`)[0]?.updated_by;

  /* hr ทำค่าตอบแทนพิเศษให้ตัวเอง พร้อมพยายามปลอม updated_by เป็นคนอื่น — ต้องถูกประทับทับเป็น hr */
  await as(U.hr, `insert into public.pay_extras (month, employee_id, incentive, updated_by)
                  values ('${M}', '${E.hr}', 500, '${E.staff}')`);
  check("ประทับผู้เขียน pay_extras เป็น hr ปลอมไม่ได้", await writerExtra(E.hr), E.hr);
  check("ลง hr_self_pay เมื่อ hr ทำค่าตอบแทนให้ตัวเอง", await selfPay(E.hr), 1);

  /* hr ทำให้พนักงานคนอื่น — ประทับผู้เขียนเหมือนกัน แต่ไม่ใช่ของตัวเอง จึงไม่ลง hr_self_pay */
  await as(U.hr, `insert into public.pay_extras (month, employee_id, incentive) values ('${M}', '${E.staff}', 500)`);
  check("ประทับผู้เขียน pay_extras ของคนอื่นเป็น hr", await writerExtra(E.staff), E.hr);
  check("ไม่ลง hr_self_pay เมื่อ hr ทำให้คนอื่น", await selfPay(E.staff), 0);

  /* hr ปรับเงินเดือนให้ตัวเอง (คนละตาราง) — ต้องลง hr_self_pay เพิ่มอีกครั้ง */
  await as(U.hr, `insert into public.pay_adjusts (month, employee_id, amount, why) values ('${M}', '${E.hr}', 500, 'ทดสอบ')`);
  check("ลง hr_self_pay เมื่อ hr ปรับเงินให้ตัวเอง", await selfPay(E.hr), 2);
});
