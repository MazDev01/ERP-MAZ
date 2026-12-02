/* ═══════════════════════════════════════════════════════════════════
   รอบที่ 219 · ถอน log_setting รุ่นสองช่องทิ้ง

   รายงานปัญหา ERP MAZ ข้อ ATT-P19 ข้อย่อย 6

   log_setting มีสองรุ่น (text,text) กับ (text,text,text default '')
   หน้าจอเรียกด้วยสองช่อง ฐานข้อมูลจึงเลือกไม่ได้ว่าจะใช้รุ่นไหน
   บรรทัดประวัติของการบันทึกค่าตั้งค่าหายไปเงียบ ๆ ทุกครั้ง

   รุ่นสามช่องทำงานเหมือนกันทุกอย่างเมื่อไม่ส่งชื่อมา จึงเหลือรุ่นเดียว
   ไม่มีฟังก์ชันหรือทริกเกอร์อื่นในฐานข้อมูลเรียกฟังก์ชันนี้ (ตรวจแล้ว)
   ═══════════════════════════════════════════════════════════════════ */

drop function if exists public.log_setting(text, text);

comment on function public.log_setting(text, text, text) is
  'ลงประวัติการตั้งค่าหนึ่งบรรทัด — ชื่อผู้ทำส่งมาได้ ไม่ส่งมาใช้ชื่อในทะเบียน (รอบที่ 219)';

-- ─── เกณฑ์ความแม่นยำพิกัดต้องเดินตามวันเริ่มใช้เหมือนฝั่งหน้าจอ ──
/*
 * ATT-P19 ข้อย่อย 7 — gps_acc_max() อ่าน rates ดิบ ค่าที่ตั้งวันเริ่มใช้ล่วงหน้า
 * (rateHistory) จึงไม่ไปถึงตัวตัดสินการเข้างานเมื่อถึงวัน ต่างจากหน้าจอที่ใช้ ratesOn()
 */
create or replace function public.gps_acc_max()
returns numeric
language sql stable security definer set search_path = '' as $function$
  with s as (select data from public.system_settings order by updated_at desc limit 1),
  /* ชุดอัตราที่มีผลวันนี้จากประวัติ (ถ้ามี) */
  hit as (
    select h->'rates' r
      from s, jsonb_array_elements(coalesce(s.data->'rateHistory', '[]'::jsonb)) h
     where (h->>'at')::date <= (now() at time zone 'Asia/Bangkok')::date
     order by (h->>'at')::date desc
     limit 1
  )
  select coalesce(
    (select (r->>'gpsAccMaxM')::numeric from hit),
    (select (data->'rates'->>'gpsAccMaxM')::numeric from s),
    100
  )
$function$;

comment on function public.gps_acc_max() is
  'ความแม่นยำพิกัดที่ยอมรับ ณ วันนี้ — เดินตามวันเริ่มใช้ในประวัติอัตรา (รอบที่ 219)';
