/* ═══════════════════════════════════════════════════════════════════
   รอบที่ 216 · ประกาศเรื่องเวลาทำงานต้องถึงทุกคนที่ได้รับผล

   รายงานปัญหา ERP MAZ ข้อ ATT-P30

   กระดิ่งสร้างประกาศ "ผู้ดูแลระบบปรับเวลาทำงาน" จากประวัติการตั้งค่า
   (setting_log) แต่ RLS log_read เปิดให้แค่ hr กับ ceo พนักงานคนอื่น
   จึงไม่เห็นเลย ทั้งที่เวลาเข้างานของเขาเปลี่ยน

   ประวัติทั้งแถวมีค่าก่อน-หลังของทุกหมวด เปิดให้ทุกคนอ่านไม่ได้
   จึงเพิ่มฟังก์ชัน setting_notices() ที่คืนเฉพาะหมวดที่เป็นประกาศถึงทุกคน
   และคืนแค่ หมวด คำอธิบาย เวลา ชื่อคนที่แก้ — ไม่มีค่าก่อน-หลัง
   ═══════════════════════════════════════════════════════════════════ */

create or replace function public.setting_notices(p_days integer default 7)
returns table(id text, at timestamptz, by_name text, area text, detail text)
language sql stable security definer set search_path = '' as $function$
  select l.id::text, l.at, coalesce(l.by_name, ''), l.area, l.detail
    from public.setting_log l
   where l.at > now() - make_interval(days => greatest(1, least(60, p_days)))
     /* หมวดที่มีผลกับคนทำงาน — ตรงกับ ADMIN_AUDIENCE ในกระดิ่ง
        หมวดที่เป็นเรื่องภายในของผู้ดูแล (บัญชีผู้ใช้ การเชื่อมต่อ ข้อมูลตัวอย่าง ฯลฯ) ไม่อยู่ในนี้ */
     and l.area in ('เวลาทำงาน', 'พื้นที่เข้างาน', 'วันหยุดบริษัท', 'การลา',
                    'อัตราและภาษี', 'บทบาทและสิทธิ์', 'ตำแหน่งและสายอนุมัติ',
                    'ข้อมูลบริษัท', 'เลขที่เอกสาร')
   order by l.at desc
   limit 200
$function$;

comment on function public.setting_notices(integer) is
  'ประกาศการตั้งค่าที่ทุกบทบาทอ่านได้ — เฉพาะหมวดที่มีผลกับคนทำงาน ไม่มีค่าก่อน-หลัง (รอบที่ 216)';

grant execute on function public.setting_notices(integer) to authenticated;
