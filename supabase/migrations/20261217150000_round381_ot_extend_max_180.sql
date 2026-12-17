/* ═══════════════════════════════════════════════════════════════════
   รอบที่ 381 · เพดานต่อเวลาโอที 2 ชม. → 3 ชม. (หลังบ้าน)

   เจ้าของเคาะ (17 ธ.ค. 69): ต่อเวลาโอทีได้สูงสุด 3 ชม./ครั้ง
     และให้หน้าจอเลือกเป็นขั้นละ 30 นาที (0.5/1/1.5/2/2.5/3 ชม.)
     — ขั้น 30 นาทีเป็นเรื่องการแสดงผลฝั่งหน้าจอ เซิร์ฟเวอร์ยังรับ 1..เพดาน
   ไฟล์นี้แค่ขยับค่า "ปริยาย" ของ extend_max_min 120 → 180 ใน ot_adjust_cfg()
   (ยัง override ได้ที่ system_settings.data.otAdjust.extendMaxMin เหมือนเดิม)
   ═══════════════════════════════════════════════════════════════════ */

begin;

/* create or replace ได้ เพราะชนิดผลลัพธ์ (OUT params) ไม่เปลี่ยน — แก้แค่ค่า default */
create or replace function public.ot_adjust_cfg(
  out remind_min            int,
  out late_min              int,
  out flag_streak           int,
  out extend_max_min        int,
  out extend_not_after_min  int,
  out holiday_lead_req      boolean,
  out offline_grace_min     int)
language sql stable security definer set search_path = '' as $function$
  select
    coalesce((select (data->'otAdjust'->>'remindMin')::int
                from public.system_settings order by updated_at desc limit 1), 3),
    coalesce((select (data->'otAdjust'->>'lateMin')::int
                from public.system_settings order by updated_at desc limit 1), 30),
    coalesce((select (data->'otAdjust'->>'flagStreak')::int
                from public.system_settings order by updated_at desc limit 1), 2),
    coalesce((select (data->'otAdjust'->>'extendMaxMin')::int
                from public.system_settings order by updated_at desc limit 1), 180),
    coalesce((select (data->'otAdjust'->>'extendNotAfterMin')::int
                from public.system_settings order by updated_at desc limit 1), 360),
    coalesce((select (data->'otAdjust'->>'holidayLeadRequired')::boolean
                from public.system_settings order by updated_at desc limit 1), true),
    coalesce((select (data->'otAdjust'->>'offlineGraceMin')::int
                from public.system_settings order by updated_at desc limit 1), 120);
$function$;

grant execute on function public.ot_adjust_cfg() to authenticated;
comment on function public.ot_adjust_cfg() is
  'ค่าตั้งได้ของชุดจบก่อน/ต่อเวลาโอที + offline_grace_min — extend_max_min ปริยาย 180 (เจ้าของเคาะ รอบ 381)';

commit;
