#!/usr/bin/env node
/*
 * ชุดทดสอบ "ปิดรอบจ่ายรายสัปดาห์ + ออกสลิป" (ME-P15 เฟสที่ 5b · รอบที่ 565)
 *
 *   node tools/ci/week-close-slip-test.mjs --url <ที่อยู่ฐานข้อมูลทดสอบ>
 *
 * พิสูจน์ close_week_payrun และการใช้ publish_slips/reopen_payrun ของเดิมกับรอบสัปดาห์:
 *   1) ยังไม่ได้อนุมัติ → ปิดไม่ได้ (not_approved)
 *   2) ยอดรวม/ยอดรายคน/จำนวนบรรทัดที่ส่งมาไม่ตรง → sum_mismatch / line_mismatch / lines_incomplete
 *   3) ปิดสำเร็จ → สร้าง payruns(closed) + payslip_lines ครบทุกคน + payslips
 *   4) ปิดซ้ำ → already_closed
 *   5) publish_slips(week_key,'week') เผยแพร่สลิปได้ (ใช้ฟังก์ชันเดิม)
 *   6) reopen_payrun(week_key,'week') เปิดรอบจ่ายกลับ → payrun เปิด, สลิปเลิกเผยแพร่,
 *      ใบอนุมัติเป็นโมฆะ (ใช้ฟังก์ชันเดิม — ทำงานตามคู่ month+group อยู่แล้ว)
 *
 * สร้างพนักงานทดลองงานสะอาด seed วันทำงาน/สายแบบเฟส 4 · สัปดาห์ในอดีต (จบแล้ว)
 * ยอดคิดจาก week_lines จริง (ในนามฝ่ายบุคคล) · ทุกอย่างถอยคืนตอนจบ
 */
import { run, check, HR, CEO } from "./payroll-fixture.mjs";

const P_WEEK = "2026-12-01";
const EMP_P = "00000000-0000-4000-9000-0000000000f5";
const SALARY = 15000;
const WKEY = `public.week_key('${P_WEEK}'::date)`;

run("ปิดรอบจ่ายรายสัปดาห์ + ออกสลิป (เฟส 5b)", async (ctx, tx) => {
  const { asUser, rpc, word, q, json } = ctx;
  const n2 = (v) => Math.round(Number(v) * 100) / 100;

  const [wk] = await tx`select ws.wk_start::text s from public.week_span(${P_WEEK}::date) ws`;

  await tx`insert into public.employees (id, emp_no, first_name, last_name, position, emp_type, status, started_at)
           values (${EMP_P}, 'WK-SLIP', 'วีก', 'สลิป', 'staff', 'probat', 'active', '2026-01-01')`;
  await tx`insert into public.salary_steps (employee_id, effective, position, salary)
           values (${EMP_P}, '2026-01-01', 'staff', ${SALARY})`;
  for (let i = 0; i < 3; i++)
    await tx`insert into public.time_reviews (employee_id, on_date, note, absent)
             values (${EMP_P}, (${wk.s}::date + ${i}::int), 'ชุดตรวจ', false)`;
  await tx`insert into public.time_edits (employee_id, on_date, kind, value, why)
           values (${EMP_P}, ${wk.s}::date, 'late', 60, 'ชุดตรวจ')`;

  /* ยอดรายคน + ยอดรวมจาก week_lines (เหมือนที่หน้าเว็บคิดตอนกดปิดรอบ) */
  const rows = await asUser(HR, `select employee_id, net from public.week_lines(${q(P_WEEK)})`);
  if (rows.error) throw new Error("week_lines: " + rows.error);
  const n = rows.length;
  const net = n2(rows.reduce((a, r) => a + Number(r.net), 0));
  const lines = rows.map((r) => ({ employee_id: r.employee_id, net: Number(r.net) }));
  const close = (sum, ls) =>
    rpc(HR, `public.close_week_payrun(${q(P_WEEK)}::date, ${json(sum)}, ${json(ls)})`);
  check("มีพนักงานทดลองงานในรอบ", n >= 1, true);

  /* ส่งยอด แต่ยังไม่อนุมัติ → ปิดไม่ได้ */
  check("ส่งยอด → ok", word(await rpc(HR, `public.send_week_payroll(${q(P_WEEK)}::date, ${n}, ${net})`)), "ok");
  check("ยังไม่อนุมัติ ปิดรอบไม่ได้ → not_approved", word(await close({ net }, lines)), "not_approved");

  /* CEO อนุมัติ */
  check("CEO อนุมัติ → ok", word(await rpc(CEO, `public.decide_week_payroll(${q(P_WEEK)}::date, true, '')`)), "ok");

  /* ยอด/บรรทัดที่ส่งมาไม่ตรง */
  check("ยอดรวมผิด → sum_mismatch", word(await close({ net: net + 50 }, lines)), "sum_mismatch");
  check("ยอดรายคนผิด → line_mismatch",
    word(await close({ net }, lines.map((l, i) => (i === 0 ? { ...l, net: l.net + 7 } : l)))), "line_mismatch");
  check("บรรทัดไม่ครบ → lines_incomplete", word(await close({ net }, lines.slice(1))), "lines_incomplete");

  /* ปิดสำเร็จ */
  const c = await close({ net }, lines);
  check("ปิดรอบจ่าย → ok", word(c), "ok");
  check("จำนวนบรรทัดสลิปตรง", Number(c.lines), n);

  const [pr] = await tx`select closed from public.payruns where month = public.week_key(${P_WEEK}::date) and pay_group = 'week'`;
  check("payruns ปิดแล้ว", pr && pr.closed === true, true);
  const [sl] = await tx`select count(*)::int c from public.payslip_lines where month = public.week_key(${P_WEEK}::date) and pay_group = 'week'`;
  check("payslip_lines ครบทุกคน", Number(sl.c), n);
  const [ps] = await tx`select count(*)::int c from public.payslips where month = public.week_key(${P_WEEK}::date) and pay_group = 'week'`;
  check("มีแถว payslips ของรอบ", Number(ps.c), 1);

  /* ปิดซ้ำ */
  check("ปิดซ้ำ → already_closed", word(await close({ net }, lines)), "already_closed");

  /* เผยแพร่สลิป (ฟังก์ชันเดิม) */
  check("เผยแพร่สลิป → ok", word(await rpc(HR, `public.publish_slips(${WKEY}, 'week')`)), "ok");
  const [pub] = await tx`select published from public.payslips where month = public.week_key(${P_WEEK}::date) and pay_group = 'week'`;
  check("สลิปขึ้นสถานะเผยแพร่", pub.published === true, true);

  /* เปิดรอบจ่ายกลับ (ฟังก์ชันเดิม) */
  check("เปิดรอบจ่ายกลับ → ok",
    word(await rpc(HR, `public.reopen_payrun(${WKEY}, 'week', 'ชุดตรวจแก้ยอด')`)), "ok");
  const [pr2] = await tx`select closed from public.payruns where month = public.week_key(${P_WEEK}::date) and pay_group = 'week'`;
  check("payruns เปิดกลับแล้ว", pr2.closed === false, true);
  const [pub2] = await tx`select published from public.payslips where month = public.week_key(${P_WEEK}::date) and pay_group = 'week'`;
  check("สลิปเลิกเผยแพร่", pub2.published === false, true);
  const [ap] = await tx`select status from public.pay_approvals where month = public.week_key(${P_WEEK}::date) and pay_group = 'week'
                          and status = 'approved'`;
  check("ใบอนุมัติเป็นโมฆะ (ไม่เหลืออนุมัติ)", ap === undefined, true);
});
