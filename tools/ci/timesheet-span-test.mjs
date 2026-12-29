#!/usr/bin/env node
/*
 * ชุดทดสอบ "แกนใบลงเวลาเป็นช่วงวัน" (ME-P15 เฟสที่ 3 · รอบที่ 562)
 *
 *   node tools/ci/timesheet-span-test.mjs --url <ที่อยู่ฐานข้อมูลทดสอบ>
 *
 * พิสูจน์ว่า หลังแยกแกน timesheet_span(from,to):
 *   1) timesheet(p_month) ให้ผลเท่ากับ timesheet_span(ช่วงของรอบเดือน) เป๊ะทุกแถว
 *      → refactor ไม่เปลี่ยนพฤติกรรมของรายเดือนเดิม
 *   2) นาทีมาสายของช่วงสัปดาห์บวกกันได้ (สายวันในสัปดาห์ A + สัปดาห์ B = สายทั้งเดือน)
 *      → ช่วงวันคัดตามวันจริง ไม่ปนข้ามสัปดาห์ ไม่นับซ้ำ
 *
 * สร้างพนักงานใหม่สะอาดในทรานแซกชัน seed "สาย" ผ่าน time_edits (ฝ่ายบุคคลแก้นาที)
 * สองวันคนละสัปดาห์ ทุกอย่างถอยคืนตอนจบ · เรียก timesheet ในนามฝ่ายบุคคล
 */
import { run, check, HR } from "./payroll-fixture.mjs";

/* ใช้เดือนอนาคต: ปิดรอบล่วงหน้าไม่ได้ จึงไม่มีทางติด period lock ตอน insert time_edits
   และไม่มีข้อมูลตอกบัตร/ลาเดิมปน · สองวันห่าง 14 วัน = คนละสัปดาห์แน่นอน
   ทั้งคู่อยู่ในรอบตัดเดือน (26 ส.ค.–25 ก.ย. 2570) */
const MONTH = "2027-09";
const EMP = "00000000-0000-4000-9000-0000000000f1"; // พนักงานทดสอบเฉพาะชุดนี้
const D1 = "2027-09-01";
const D2 = "2027-09-15";
const LATE1 = 30;
const LATE2 = 45;

run("แกนใบลงเวลาเป็นช่วงวัน (เฟส 3)", async (ctx, tx) => {
  const { asUser, q } = ctx;

  /* พนักงานสะอาด ไม่มีข้อมูลเดิมปน — เริ่มงานต้นปี ยังทำงานอยู่ */
  await tx`insert into public.employees (id, emp_no, first_name, last_name, position, emp_type, status, started_at)
           values (${EMP}, 'SPAN-TEST', 'สแปน', 'ทดสอบ', 'staff', 'full', 'active', '2026-01-01')`;
  /* ฝ่ายบุคคลตั้งนาทีมาสายไว้สองวันคนละสัปดาห์ (ไม่ต้องพึ่งการตอกบัตร/กะ) */
  await tx`insert into public.time_edits (employee_id, on_date, kind, value, why)
           values (${EMP}, ${D1}, 'late', ${LATE1}, 'ชุดตรวจ'),
                  (${EMP}, ${D2}, 'late', ${LATE2}, 'ชุดตรวจ')`;

  const lateOf = (rows) => {
    const r = (rows || []).find((x) => x.employee_id === EMP);
    return r ? Number(r.late_min) : null;
  };

  /* ── ข้อ 1: timesheet(month) == timesheet_span(ช่วงรอบเดือน) ── */
  const monthRows = await asUser(HR, `select * from public.timesheet(${q(MONTH)})`);
  const spanRows = await asUser(HR, `select * from public.timesheet_span(
      (public.cycle_to(${q(MONTH)}) - interval '1 month' + interval '1 day')::date,
      public.cycle_to(${q(MONTH)}))`);
  if (monthRows.error) throw new Error("timesheet: " + monthRows.error);
  if (spanRows.error) throw new Error("timesheet_span: " + spanRows.error);

  check("timesheet(month) กับ timesheet_span(ช่วงเดือน) จำนวนแถวเท่ากัน", spanRows.length, monthRows.length);
  check("timesheet(month) == timesheet_span(ช่วงเดือน) ทุกแถวเป๊ะ",
    JSON.stringify(spanRows), JSON.stringify(monthRows));
  check("พนักงานทดสอบมีสายรวมทั้งเดือน = 30+45", lateOf(monthRows), LATE1 + LATE2);

  /* ── ข้อ 2: สายรายสัปดาห์บวกกันได้ ── */
  const [w1] = await tx`select wk_start::text s, wk_end::text e from public.week_span(${D1}::date)`;
  const [w2] = await tx`select wk_start::text s, wk_end::text e from public.week_span(${D2}::date)`;
  check("D1/D2 อยู่คนละสัปดาห์", w1.s === w2.s, false); // คาดว่าต่างกัน → ไม่เท่า = ผ่าน

  const wk1 = await asUser(HR, `select * from public.timesheet_span(${q(w1.s)}, ${q(w1.e)})`);
  const wk2 = await asUser(HR, `select * from public.timesheet_span(${q(w2.s)}, ${q(w2.e)})`);
  if (wk1.error) throw new Error("timesheet_span wk1: " + wk1.error);
  if (wk2.error) throw new Error("timesheet_span wk2: " + wk2.error);

  check("สายสัปดาห์ของ D1 = 30", lateOf(wk1), LATE1);
  check("สายสัปดาห์ของ D2 = 45", lateOf(wk2), LATE2);
  check("สายสัปดาห์ A + สัปดาห์ B = สายทั้งเดือน", lateOf(wk1) + lateOf(wk2), lateOf(monthRows));
});
