#!/usr/bin/env node
/*
 * ชุดทดสอบ "ส่งยอดรายสัปดาห์ + CEO อนุมัติ" (ME-P15 เฟสที่ 5a · รอบที่ 564)
 *
 *   node tools/ci/week-send-decide-test.mjs --url <ที่อยู่ฐานข้อมูลทดสอบ>
 *
 * พิสูจน์สายงาน send_week_payroll → decide_week_payroll:
 *   1) ส่งยอดที่ไม่ตรงกับที่ฐานข้อมูลคิด → sum_mismatch (กันพิมพ์ยอดผิด)
 *   2) ส่งยอดตรง → ok (ตั้งใบรออนุมัติ เก็บ snapshot รายคนไว้กันยอดขยับ)
 *   3) คนที่ไม่ใช่ CEO กดอนุมัติไม่ได้ → not_ceo
 *   4) ส่งยอดของสัปดาห์ที่ยังไม่จบ → not_due (เวลางานยังไม่นิ่ง)
 *   5) ตีกลับโดยไม่ให้เหตุผล → need_reason
 *   6) ยอดเปลี่ยนหลังส่งแล้ว CEO กดอนุมัติ → approval_stale (ล้มใบ ส่งใหม่)
 *   7) ส่งใหม่ให้ตรงแล้ว CEO อนุมัติ → approved
 *
 * สร้างพนักงานทดลองงานสะอาดในทรานแซกชัน seed วันทำงาน/สายแบบเดียวกับเฟส 4
 * ยอดที่ส่งคิดจาก week_lines จริง (ในนามฝ่ายบุคคล) เหมือนที่หน้าเว็บจะทำ
 * ทุกอย่างถอยคืนตอนจบ · สัปดาห์เป้าหมายต้องเป็นอดีต (worked_days_of ตัดที่วันนี้)
 */
import { run, check, HR, CEO } from "./payroll-fixture.mjs";

const P_WEEK = "2026-12-01";                                  // สัปดาห์ในอดีตที่จบแล้ว
const FUTURE = "2027-10-05";                                  // สัปดาห์อนาคต (ยังไม่จบ)
const EMP_P = "00000000-0000-4000-9000-0000000000f4";         // พนักงานทดลองงานของชุดนี้
const SALARY = 15000;

run("ส่งยอดรายสัปดาห์ + CEO อนุมัติ (เฟส 5a)", async (ctx, tx) => {
  const { asUser, rpc, word, q } = ctx;
  const n2 = (v) => Math.round(Number(v) * 100) / 100;

  /* ขอบสัปดาห์เป้าหมาย */
  const [wk] = await tx`select ws.wk_start::text s, ws.wk_end::text e
                          from public.week_span(${P_WEEK}::date) ws`;

  /* พนักงานทดลองงานสะอาด + เงินเดือน + วันทำงานสามวันต้นสัปดาห์ + สายหนึ่งวัน */
  await tx`insert into public.employees (id, emp_no, first_name, last_name, position, emp_type, status, started_at)
           values (${EMP_P}, 'WK-SEND', 'วีก', 'ส่งยอด', 'staff', 'probat', 'active', '2026-01-01')`;
  await tx`insert into public.salary_steps (employee_id, effective, position, salary)
           values (${EMP_P}, '2026-01-01', 'staff', ${SALARY})`;
  for (let i = 0; i < 3; i++)
    await tx`insert into public.time_reviews (employee_id, on_date, note, absent)
             values (${EMP_P}, (${wk.s}::date + ${i}::int), 'ชุดตรวจ', false)`;
  await tx`insert into public.time_edits (employee_id, on_date, kind, value, why)
           values (${EMP_P}, ${wk.s}::date, 'late', 60, 'ชุดตรวจ')`;

  /* ยอดที่ฐานข้อมูลคิด ณ ตอนนี้ (รวมพนักงานทดลองงานทุกคนในสัปดาห์ เหมือนหน้าเว็บ) */
  const totals = async () => {
    const rows = await asUser(HR, `select * from public.week_lines(${q(P_WEEK)})`);
    if (rows.error) throw new Error("week_lines: " + rows.error);
    return { people: rows.length, net: n2(rows.reduce((a, r) => a + Number(r.net), 0)) };
  };
  const send = (week, people, net) =>
    rpc(HR, `public.send_week_payroll(${q(week)}::date, ${people}, ${net})`);

  const t0 = await totals();
  check("มีพนักงานทดลองงานในสัปดาห์ (อย่างน้อยคนที่ seed)", t0.people >= 1, true);

  /* 1) ยอดไม่ตรง → sum_mismatch */
  check("ส่งยอดผิด → sum_mismatch", word(await send(P_WEEK, t0.people, t0.net + 100)), "sum_mismatch");

  /* 2) ยอดตรง → ok */
  const s1 = await send(P_WEEK, t0.people, t0.net);
  check("ส่งยอดตรง → ok", word(s1), "ok");
  check("ยอดที่ตอบกลับตรงกับที่คิด", n2(s1.net), t0.net);
  const [ap1] = await tx`select status, people, net, lines from public.pay_approvals
                          where month = public.week_key(${P_WEEK}::date) and pay_group = 'week'`;
  check("ตั้งใบเป็นรออนุมัติ", ap1.status, "waiting");
  check("จำนวนคนในใบตรง", Number(ap1.people), t0.people);
  check("เก็บ snapshot รายคนไว้", ap1.lines && typeof ap1.lines === "object", true);

  /* 3) คนไม่ใช่ CEO กดอนุมัติไม่ได้ */
  check("ฝ่ายบุคคลกดอนุมัติเอง → not_ceo",
    word(await rpc(HR, `public.decide_week_payroll(${q(P_WEEK)}::date, true, '')`)), "not_ceo");

  /* 4) สัปดาห์ยังไม่จบ → not_due */
  check("ส่งยอดสัปดาห์อนาคต → not_due", word(await send(FUTURE, 0, 0)), "not_due");

  /* 5) ตีกลับไม่ให้เหตุผล → need_reason */
  check("ตีกลับไม่มีเหตุผล → need_reason",
    word(await rpc(CEO, `public.decide_week_payroll(${q(P_WEEK)}::date, false, '')`)), "need_reason");

  /* 6) ยอดขยับหลังส่ง → approval_stale (เพิ่มสายอีกวันในสัปดาห์ → net ลด) */
  await tx`insert into public.time_edits (employee_id, on_date, kind, value, why)
           values (${EMP_P}, (${wk.s}::date + 1), 'late', 30, 'ชุดตรวจ')`;
  check("ยอดเปลี่ยนหลังส่ง CEO อนุมัติ → approval_stale",
    word(await rpc(CEO, `public.decide_week_payroll(${q(P_WEEK)}::date, true, '')`)), "approval_stale");
  const [ap2] = await tx`select status from public.pay_approvals
                          where month = public.week_key(${P_WEEK}::date) and pay_group = 'week'
                            and status = 'waiting'`;
  check("ใบที่ยอดเพี้ยนไม่เหลือสถานะรออนุมัติ", ap2 === undefined, true);

  /* 7) ส่งใหม่ให้ตรงยอดใหม่ แล้ว CEO อนุมัติ → approved */
  const t1 = await totals();
  check("ยอดใหม่ต่ำกว่ายอดเดิม (สายเพิ่ม)", t1.net < t0.net, true);
  check("ส่งยอดใหม่ → ok", word(await send(P_WEEK, t1.people, t1.net)), "ok");
  check("CEO อนุมัติ → approved",
    word(await rpc(CEO, `public.decide_week_payroll(${q(P_WEEK)}::date, true, '')`)), "ok");
  const [ap3] = await tx`select status from public.pay_approvals
                          where month = public.week_key(${P_WEEK}::date) and pay_group = 'week'`;
  check("ใบขึ้นสถานะอนุมัติแล้ว", ap3.status, "approved");
});
