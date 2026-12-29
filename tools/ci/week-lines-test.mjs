#!/usr/bin/env node
/*
 * ชุดทดสอบ "สูตรคิดเงินรายสัปดาห์" (ME-P15 เฟสที่ 4 · รอบที่ 563)
 *
 *   node tools/ci/week-lines-test.mjs --url <ที่อยู่ฐานข้อมูลทดสอบ>
 *
 * พิสูจน์ว่า week_lines(p_week):
 *   1) นับเฉพาะพนักงานทดลองงาน (probat) — พนักงานประจำไม่โผล่ในรอบสัปดาห์
 *   2) ค่าแรง base = ค่าแรงต่อวัน × วันที่มาทำงานจริงในสัปดาห์
 *   3) net = base + ot − late (ไม่มี SS/เบี้ย/ปรับในรอบสัปดาห์)
 *   4) นาทีมาสายคิดเฉพาะสัปดาห์นั้น — สายของสัปดาห์ก่อนหน้าไม่ถูกนับเข้ามา
 *   5) คืนช่วงสัปดาห์ถูกต้อง (จันทร์ต้นสัปดาห์ · ศุกร์ถัดไปเป็นวันจ่าย)
 *
 * สร้างพนักงานสะอาดในทรานแซกชัน seed วันมาทำงานผ่าน time_reviews และสายผ่าน
 * time_edits (ไม่พึ่งการตอกบัตร/กะ/สายอนุมัติ OT) ทุกอย่างถอยคืนตอนจบ
 * เรียกในนามฝ่ายบุคคล · OT ใช้ชุดสูตรเดียวกับ payroll_lines ที่มีเทสต์อยู่แล้ว
 */
import { run, check, HR } from "./payroll-fixture.mjs";

/* ต้องเป็นสัปดาห์ในอดีต: worked_days_of ตัดที่ "วันนี้" (ไม่นับวันที่ยังไม่มาทำงาน)
   ถ้าใช้สัปดาห์อนาคต วันมาทำงานจะเป็น 0 ทันที · เลือกสัปดาห์เก่าที่ไม่มีการปิดรอบ */
const P_WEEK = "2026-12-01";                                   // วันในสัปดาห์เป้าหมาย (อดีต)
const EMP_P = "00000000-0000-4000-9000-0000000000f2";          // พนักงานทดลองงาน
const EMP_F = "00000000-0000-4000-9000-0000000000f3";          // พนักงานประจำ (ต้องไม่โผล่)
const SALARY = 15000;
const LATE_IN = 60;                                            // สายในสัปดาห์
const LATE_PREV = 99;                                          // สายสัปดาห์ก่อน (ต้องไม่ถูกนับ)

run("สูตรคิดเงินรายสัปดาห์ (เฟส 4)", async (ctx, tx) => {
  const { asUser, q } = ctx;

  /* ขอบสัปดาห์ + สามวันต้นสัปดาห์ว่าเป็นวันทำการไหม */
  const [wk] = await tx`select ws.wk_start::text s, ws.wk_end::text e, ws.pay_date::text p,
                               (ws.wk_start - 7)::text prev
                          from public.week_span(${P_WEEK}::date) ws`;
  const d3 = await tx`select (ws.wk_start + i)::text d,
                             exists(select 1 from public.workdays_in(ws.wk_start, ws.wk_end) w
                                     where w = ws.wk_start + i) wd
                        from public.week_span(${P_WEEK}::date) ws, generate_series(0, 2) i
                       order by i`;
  const expectDays = d3.filter((r) => r.wd).length;

  /* พนักงานทดลองงาน + พนักงานประจำ (สะอาด ไม่มีข้อมูลเดิมปน) */
  await tx`insert into public.employees (id, emp_no, first_name, last_name, position, emp_type, status, started_at)
           values (${EMP_P}, 'WK-PROBAT', 'วีก', 'ทดลอง', 'staff', 'probat', 'active', '2026-01-01'),
                  (${EMP_F}, 'WK-FULL',   'วีก', 'ประจำ', 'staff', 'full',   'active', '2026-01-01')`;
  await tx`insert into public.salary_steps (employee_id, effective, position, salary)
           values (${EMP_P}, '2026-01-01', 'staff', ${SALARY})`;
  /* วันมาทำงานจริงในสัปดาห์ (ฝ่ายบุคคลยืนยัน — worked_days_of นับเฉพาะวันทำการ) */
  for (const r of d3)
    await tx`insert into public.time_reviews (employee_id, on_date, note, absent)
             values (${EMP_P}, ${r.d}::date, 'ชุดตรวจ', false)`;
  /* สายในสัปดาห์ + สายสัปดาห์ก่อนหน้า (ตัวหลังต้องไม่ถูกนับเข้ารอบนี้) */
  await tx`insert into public.time_edits (employee_id, on_date, kind, value, why)
           values (${EMP_P}, ${wk.s}::date, 'late', ${LATE_IN}, 'ชุดตรวจ'),
                  (${EMP_P}, ${wk.prev}::date, 'late', ${LATE_PREV}, 'ชุดตรวจ')`;

  const rows = await asUser(HR, `select * from public.week_lines(${q(P_WEEK)})`);
  if (rows.error) throw new Error("week_lines: " + rows.error);
  const p = rows.find((x) => x.employee_id === EMP_P);
  const f = rows.find((x) => x.employee_id === EMP_F);

  check("พบบรรทัดของพนักงานทดลองงาน", Boolean(p), true);
  check("พนักงานประจำไม่อยู่ในรอบสัปดาห์", f === undefined, true);
  if (!p) return;

  const n = (v) => Math.round(Number(v) * 100) / 100;
  check("วันมาทำงานในสัปดาห์ถูกต้อง", n(p.days), expectDays);
  check("ค่าแรงต่อวัน > 0 (อ่านเงินเดือนแล้ว)", Number(p.rate) > 0, true);
  check("base = ค่าแรงต่อวัน × วันมาทำงาน", n(p.base), n(Number(p.rate) * Number(p.days)));
  check("นาทีมาสายคิดเฉพาะสัปดาห์นั้น (ไม่รวมสัปดาห์ก่อน)", Number(p.late_min), LATE_IN);
  check("OT = 0 (ไม่ได้ป้อนโอทีในชุดนี้)", n(p.ot), 0);
  check("net = base + ot − late", n(p.net), n(Number(p.base) + Number(p.ot) - Number(p.late)));

  /* ช่วงสัปดาห์: จันทร์ต้นสัปดาห์ · อาทิตย์ปลาย · ศุกร์ถัดไปเป็นวันจ่าย
     (postgres.js อาจคืน date เป็น Date object — แปลงเป็น YYYY-MM-DD ก่อนเทียบ) */
  const dstr = (v) => (typeof v === "string" ? v.slice(0, 10) : new Date(v).toISOString().slice(0, 10));
  check("wk_start = จันทร์ต้นสัปดาห์", dstr(p.wk_start), wk.s);
  check("wk_end = อาทิตย์ปลายสัปดาห์", dstr(p.wk_end), wk.e);
  check("pay_date = ศุกร์ถัดไป", dstr(p.pay_date), wk.p);
});
