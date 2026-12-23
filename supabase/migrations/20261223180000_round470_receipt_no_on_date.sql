/*
 * ACC-P07 (รอบที่ 470) — เลขที่ใบเสร็จต้องอิงเดือนของวันที่ออกใบ (on_date)
 *
 * ของเดิม next_receipt_no() คิดปี พ.ศ. และเดือนจากเวลาปัจจุบัน (now() เวลาไทย)
 * แต่ช่อง "วันที่รับชำระและออกใบเสร็จ" เลือกย้อนหลังได้ จึงเกิดกรณีกดในเดือนธันวาคม
 * แต่ลงวันที่เดือนพฤศจิกายน ได้เลข 256912-… ขณะที่วันที่บนใบและยอดตามช่วงเวลา
 * เป็นของเดือนพฤศจิกายน — เลขที่กับวันที่คนละเดือน
 *
 * ตอนนี้ออกเลขจากเดือนของ on_date ของแถวที่กำลังเพิ่ม เลขที่กับวันที่จึงตรงเดือนกันเสมอ
 * (หน้าเว็บจำกัดวันที่ไม่ให้เกินวันนี้ด้วย) · ตัวนับยังรีเซ็ตรายเดือนตาม doc_counters เหมือนเดิม
 *
 * next_receipt_no ยังเป็นฟังก์ชันฝั่งเซิร์ฟเวอร์ เรียกจากทริกเกอร์ที่เป็น security definer
 * เท่านั้น จึงถอน EXECUTE จาก authenticated/public/anon (คงแนวเดียวกับรอบที่ 176)
 */

/* ตัวเก่าไม่มีพารามิเตอร์ — ทิ้งแล้ววางตัวที่รับวันที่ออกใบแทน */
drop function if exists public.next_receipt_no();

create or replace function public.next_receipt_no(p_on date)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_day date := coalesce(p_on, (now() at time zone 'Asia/Bangkok')::date);
  v_be  int  := extract(year from v_day)::int + 543;
  v_mm  text := lpad(extract(month from v_day)::text, 2, '0');
  v_no  int  := public.next_month_no('RCP', v_be::text || v_mm, v_be);
begin
  return v_be::text || v_mm || '-' || lpad(v_no::text, 3, '0');
end $$;

revoke all on function public.next_receipt_no(date) from public, anon, authenticated;

create or replace function public.stamp_receipt_no() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.no is null or new.no = '' then
    new.no := public.next_receipt_no(new.on_date);
  end if;
  return new;
end $$;
