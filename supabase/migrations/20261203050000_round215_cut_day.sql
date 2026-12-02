/* ═══════════════════════════════════════════════════════════════════
   รอบที่ 215 · วันตัดรอบเงินเดือนต้องมาจากหน้าตั้งค่าที่เดียว

   รายงานปัญหา ERP MAZ ข้อ ATT-P28

   หน้าตั้งค่ามีช่อง "วันตัดรอบเงินเดือน" (1–28) และหน้าจอฝ่ายบุคคลเลื่อน
   ช่วงรอบตามค่านี้ แต่ฐานข้อมูลตัดวันที่ 25 ตายตัว (cycle_to เป็น immutable
   บวก 24 วันเสมอ) ถ้ามีคนแก้ค่าตั้ง หน้าจอกับการคิดเงินจะตัดรอบคนละวัน
   เงินและการล็อกรอบของทุกคนจะผิด — คอมเมนต์ของรอบที่ 3 เองก็เขียนไว้ว่า
   ต้องตามวันตัดรอบของหน้าเว็บ

   cycle_to() จึงเปลี่ยนเป็น stable security definer ที่อ่าน payCutDay
   จาก system_settings (ไม่มีค่าใช้ 25 เหมือนเดิม)
   ไม่มีดัชนีหรือคอลัมน์คำนวณไหนอ้างฟังก์ชันนี้ (ตรวจแล้ว) จึงเปลี่ยนได้
   ═══════════════════════════════════════════════════════════════════ */

create or replace function public.cycle_to(p_month text)
returns date
language sql stable security definer set search_path = '' as $function$
  select (
    to_date(p_month || '-01', 'YYYY-MM-DD')
    + make_interval(days => greatest(1, least(28,
        coalesce((select (data->'schedule'->>'payCutDay')::int from public.system_settings limit 1), 25)
      )) - 1)
  )::date
$function$;

comment on function public.cycle_to(text) is
  'วันสุดท้ายของรอบเงินเดือนเดือนนั้น — อ่านวันตัดรอบจากหน้าตั้งค่า (รอบที่ 215)';
