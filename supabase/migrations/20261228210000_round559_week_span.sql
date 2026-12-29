-- ─────────────────────────────────────────────────────────────────────
-- รอบจ่ายรายสัปดาห์ของพนักงานทดลองงาน (ME-P15) — เฟสที่ 1: ฐานของรอบ
--
-- เจ้าของเคาะ 28 ธ.ค. 2569: พนักงานทดลองงานรับค่าจ้าง "รายสัปดาห์" จริง
--   · รอบสัปดาห์ = จันทร์–อาทิตย์
--   · จ่าย "ศุกร์ถัดไป" (ศุกร์ของสัปดาห์ถัดจากที่รอบปิด = วันอาทิตย์ + 5 วัน)
--   · ยังคงมีสรุปรายเดือนด้วย (รวมรอบสัปดาห์ของเดือนนั้น) — ทำในเฟสถัดไป
--
-- เฟสนี้เพิ่ม "แค่ฟังก์ชันคำนวณช่วงสัปดาห์" เท่านั้น ยังไม่ผูกกับ payroll_lines
-- หรือตารางจ่ายเงินใด ๆ จึงไม่กระทบการคิดเงินของใครเลย (ยืนยันด้วย week-span-test)
--
-- คีย์รอบรายสัปดาห์ = วันจันทร์ต้นสัปดาห์ รูปแบบ 'YYYY-MM-DD'
-- (ต่างจากคีย์รอบรายเดือนที่เป็น 'YYYY-MM' — ช่วงถัดไปจะผ่อน CHECK ของตารางให้รับทั้งสองแบบ)
-- ─────────────────────────────────────────────────────────────────────

-- ช่วงของสัปดาห์ที่วันหนึ่ง ๆ ตกอยู่ + วันจ่าย
--   wk_start = วันจันทร์ต้นสัปดาห์ (date_trunc('week') ของ Postgres เริ่มวันจันทร์แบบ ISO)
--   wk_end   = วันอาทิตย์ (จันทร์ + 6)
--   pay_date = วันศุกร์ถัดไป (อาทิตย์ + 5 = จันทร์ + 11) — จันทร์ + 11 ตกวันศุกร์เสมอ
create or replace function public.week_span(p_date date)
returns table (wk_start date, wk_end date, pay_date date)
language sql
immutable
parallel safe
as $$
  select
    date_trunc('week', p_date)::date,
    (date_trunc('week', p_date) + interval '6 day')::date,
    (date_trunc('week', p_date) + interval '11 day')::date
$$;

-- คีย์รอบรายสัปดาห์ของวันหนึ่ง ๆ — วันจันทร์ต้นสัปดาห์เป็นข้อความ 'YYYY-MM-DD'
create or replace function public.week_key(p_date date)
returns text
language sql
stable
parallel safe
as $$
  select to_char(date_trunc('week', p_date), 'YYYY-MM-DD')
$$;

-- เดือนปฏิทินที่ "วันจ่าย" ของรอบสัปดาห์ตกอยู่ — ใช้จัดกลุ่มสรุปรายเดือนในเฟสถัดไป
-- (ยึดวันจ่ายเป็นหลัก เพราะเงินออกเดือนไหนก็สรุปเข้าเดือนนั้น)
create or replace function public.week_pay_month(p_date date)
returns text
language sql
stable
parallel safe
as $$
  select to_char((date_trunc('week', p_date) + interval '11 day'), 'YYYY-MM')
$$;
