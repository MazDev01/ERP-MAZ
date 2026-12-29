#!/usr/bin/env node
/*
 * ชุดทดสอบ "รอบเดือนพนักงานทดลองงานเหลือเฉพาะส่วนเพิ่ม" (ME-P15 เฟส 5c · รอบที่ 566)
 *
 *   node tools/ci/daily-month-extra-test.mjs --url <ที่อยู่ฐานข้อมูลทดสอบ>
 *
 * พิสูจน์ว่า payroll_lines หลังแก้:
 *   1) แถวกลุ่ม 'day' (ทดลองงาน จ่ายรายสัปดาห์แล้ว): net = เบี้ย+incentive+คอม+ปรับ − SS + เบิก
 *      — ไม่รวม base/ot/late (จ่ายครบรายสัปดาห์แล้ว ไม่จ่ายซ้ำ)
 *   2) base/ot/late ของแถว 'day' ยังคำนวณไว้ (> 0) และ SS ยังคิดจาก base ทั้งเดือน
 *   3) แถวกลุ่ม 'month' คงสูตรเดิมทุกประการ: net = gross − SS − late − absent − unpaid + reimb
 *
 * สร้างพนักงานสะอาดในทรานแซกชัน seed วันทำงาน/สาย/เบี้ย/ปรับ · เดือนในอดีต · ถอยคืนตอนจบ
 */
import { run, check, HR } from "./payroll-fixture.mjs";

const MONTH = "2026-11";                                       // รอบ 26 ต.ค. – 25 พ.ย. 2569 (อดีต)
const EMP_D = "00000000-0000-4000-9000-0000000000f6";          // ทดลองงาน (รายวัน/รายสัปดาห์)
const EMP_M = "00000000-0000-4000-9000-0000000000f7";          // พนักงานประจำ (รายเดือน)
const SALARY = 15000;
const WDAYS = ["2026-11-02", "2026-11-03", "2026-11-04"];      // วันทำการต้นเดือน
const INC = 500, ALLOW = 300, ADJ = -100;                     // ส่วนเพิ่มเดือน

run("รอบเดือนทดลองงานเหลือเฉพาะส่วนเพิ่ม (เฟส 5c)", async (ctx, tx) => {
  const { asUser, q } = ctx;
  const n2 = (v) => Math.round(Number(v) * 100) / 100;

  await tx`insert into public.employees (id, emp_no, first_name, last_name, position, emp_type, status, started_at)
           values (${EMP_D}, 'MX-DAY',   'เดือน', 'ทดลอง', 'staff', 'probat', 'active', '2026-01-01'),
                  (${EMP_M}, 'MX-MONTH', 'เดือน', 'ประจำ', 'staff', 'full',   'active', '2026-01-01')`;
  await tx`insert into public.salary_steps (employee_id, effective, position, salary)
           values (${EMP_D}, '2026-01-01', 'staff', ${SALARY}),
                  (${EMP_M}, '2026-01-01', 'staff', ${SALARY})`;
  /* วันมาทำงาน + สายของพนักงานทดลองงาน (ให้ base/ss/late > 0) */
  for (const d of WDAYS)
    await tx`insert into public.time_reviews (employee_id, on_date, note, absent)
             values (${EMP_D}, ${d}::date, 'ชุดตรวจ', false)`;
  await tx`insert into public.time_edits (employee_id, on_date, kind, value, why)
           values (${EMP_D}, ${WDAYS[0]}::date, 'late', 90, 'ชุดตรวจ')`;
  /* ส่วนเพิ่มเดือน: เบี้ย/incentive + ปรับยอด */
  await tx`insert into public.pay_extras (month, employee_id, incentive, allowance)
           values (${MONTH}, ${EMP_D}, ${INC}, ${ALLOW})`;
  await tx`insert into public.pay_adjusts (month, employee_id, amount, why)
           values (${MONTH}, ${EMP_D}, ${ADJ}, 'ชุดตรวจ')`;

  const rows = await asUser(HR, `select * from public.payroll_lines(${q(MONTH)})`);
  if (rows.error) throw new Error("payroll_lines: " + rows.error);
  const d = rows.find((r) => r.employee_id === EMP_D);
  const m = rows.find((r) => r.employee_id === EMP_M);
  check("พบแถวพนักงานทดลองงาน", Boolean(d), true);
  check("แถวทดลองงานอยู่กลุ่ม day", d && d.pay_group, "day");
  if (!d || !m) return;

  const num = (r, k) => Number(r[k]);
  /* base/ot/late คำนวณไว้ (ไว้โชว์ + เป็นฐาน SS) แต่ต้องไม่เข้า net */
  check("base ของทดลองงาน > 0 (คำนวณไว้)", num(d, "base") > 0, true);
  check("SS ของทดลองงาน > 0 (คิดจากค่าแรงทั้งเดือน)", num(d, "ss") > 0, true);
  check("late ของทดลองงาน > 0 (มีสาย)", num(d, "late") > 0, true);

  /* net(day) = เบี้ย+incentive+คอม+ปรับ − SS + เบิก  (ไม่รวม base/ot/late) */
  const expDay = n2(num(d, "com") + num(d, "inc") + num(d, "allow") + num(d, "adj") - num(d, "ss") + num(d, "reimb"));
  check("net ทดลองงาน = ส่วนเพิ่ม − SS + เบิก (ไม่รวม base/ot/late)", n2(num(d, "net")), expDay);

  /* ยืนยันว่าไม่ใช่สูตรเก่า (ที่รวม base/ot/late) — ต่างกันเพราะ base/late > 0 */
  const oldDay = n2(num(d, "base") + num(d, "ot") + num(d, "com") + num(d, "inc") + num(d, "allow")
                    + num(d, "adj") - num(d, "ss") - num(d, "late") - num(d, "absent") - num(d, "unpaid") + num(d, "reimb"));
  check("net ทดลองงานต่างจากสูตรเก่า (ไม่จ่ายซ้ำค่าแรง)", n2(num(d, "net")) !== oldDay, true);

  /* แถวรายเดือนคงสูตรเดิมเป๊ะ */
  const expMon = n2(num(m, "gross") - num(m, "ss") - num(m, "late") - num(m, "absent") - num(m, "unpaid") + num(m, "reimb"));
  check("net รายเดือนคงสูตรเดิม (gross − SS − late − absent − unpaid + reimb)", n2(num(m, "net")), expMon);
});
