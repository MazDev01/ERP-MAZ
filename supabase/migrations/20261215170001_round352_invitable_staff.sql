begin;

/*
 * PRS-P02 — รายชื่อ "ชวนใครไปด้วย" ต้องมาจากทะเบียนพนักงานจริง
 *
 * บัญชีทีมก่อนการขาย (SA/BD) อ่านตาราง employees ได้แค่แถวของตัวเอง (นโยบาย employees_read)
 * หน้าตั้งนัดจึงไม่มีรายชื่อเพื่อนร่วมงานให้ชวน ตกไปใช้ข้อมูลตัวอย่างเก่าในหน้าจอ
 * ซึ่งมีชื่อคนที่ไม่มีอยู่ในบริษัท
 *
 * เปิดฟังก์ชันอ่านรายชื่อย่อ (ไม่ใช่ทั้งแถว) ให้ผู้ใช้ที่ล็อกอินทุกคน:
 * คืนแค่ id ชื่อ และตำแหน่งงาน (pos_key) ของพนักงานที่ยังทำงานอยู่
 * ฝั่งเว็บกรองเหลือเฉพาะสายผลิตงานเอง (TEAM_ROLES_BY_POSITION) — ชื่อและตำแหน่ง
 * เหล่านี้ปรากฏในปฏิทิน/สายอนุมัติทั่วระบบอยู่แล้ว ไม่ใช่ข้อมูลอ่อนไหวเพิ่ม
 */
create or replace function public.invitable_staff()
returns table(id uuid, name text, pos_key text)
language sql stable security definer set search_path = ''
as $$
  select e.id,
         btrim(e.first_name || ' ' || e.last_name) as name,
         e.pos_key
  from public.employees e
  where e.status = 'active'
  order by btrim(e.first_name || ' ' || e.last_name)
$$;

grant execute on function public.invitable_staff() to authenticated;

notify pgrst, 'reload schema';

commit;
