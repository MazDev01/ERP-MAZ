/*
 * ต่อเวลาโอทีในวันหยุด: ไม่ต้องยื่นล่วงหน้า 1 วันทำการ (รอบที่ 387)
 *
 * เจ้าของเคาะ (18 ธ.ค. 69): การ "ต่อเวลา" เกิดตอนทำงานอยู่แล้ว จึงไม่ต้องยื่นล่วงหน้า
 *   → holiday_lead_req ปิด (default false)
 * ส่วนการ "ขอโอทีวันหยุด" เองยังต้องขออนุมัติล่วงหน้าเหมือนเดิม (otAheadDays) — ไม่แตะ
 *
 * ปัจจุบัน ot_extend ยังไม่บังคับกฎ holiday_lead_req อยู่แล้ว การแก้นี้จึงเป็นการตั้ง
 * ค่าตั้งต้นให้ตรงกับนโยบายที่เคาะ (ปรับกลับได้ที่ system_settings.otAdjust.holidayLeadRequired)
 *
 * เลขอื่นคงเดิมตามที่เจ้าของเคาะ: เตือนซ้ำ 3 นาที · ถ่ายช้าได้ 30 นาที · ติดธง 2 ครั้ง
 * (ใช้จริงสักเดือนแล้วค่อยดูข้อมูลปรับใน ot_adjust_cfg อีกที)
 *
 * คัดลอกนิยามล่าสุด (รอบที่ 381) มาทั้งก้อน เปลี่ยนเฉพาะค่าตั้งต้นของ holidayLeadRequired
 */

CREATE OR REPLACE FUNCTION public.ot_adjust_cfg(
  OUT remind_min           integer,
  OUT late_min             integer,
  OUT flag_streak          integer,
  OUT extend_max_min       integer,
  OUT extend_not_after_min integer,
  OUT holiday_lead_req     boolean,
  OUT offline_grace_min    integer)
 RETURNS record
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    /* รอบที่ 387 — ค่าตั้งต้นเปลี่ยนจาก true เป็น false ตามที่เจ้าของเคาะ */
    coalesce((select (data->'otAdjust'->>'holidayLeadRequired')::boolean
                from public.system_settings order by updated_at desc limit 1), false),
    coalesce((select (data->'otAdjust'->>'offlineGraceMin')::int
                from public.system_settings order by updated_at desc limit 1), 120);
$function$;

revoke all    on function public.ot_adjust_cfg() from public, anon;
grant  execute on function public.ot_adjust_cfg() to authenticated, service_role;

notify pgrst, 'reload schema';
