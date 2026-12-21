begin;

/*
 * รอบที่ 406 — สิทธิ์ตารางงานของฝ่ายโครงการ (pm_events) สองจุด
 *
 * PRJ-P37 — ผู้บริหารเห็นนัดในแดชบอร์ดโปรเจคได้
 *   กติกาอ่านเดิม (my_employee_id() is not null) คัดบัญชีผู้บริหารออกหมด
 *   เพราะบัญชี CEO ไม่ผูกกับพนักงานในทะเบียน การ์ด "นัดหมาย" จึงว่างเสมอ
 *   เพิ่มให้บทบาท ceo อ่านได้ (เห็นทั้งบริษัทเหมือน PM ตามที่หน้า should บอก)
 *   ชื่อ/เวลา/สถานที่ของนัดไม่ใช่ข้อมูลอ่อนไหวส่วนตัว (เงินเดือน) จึงไม่ขัดกับ
 *   ข้อห้ามเปิด SELECT ข้อมูลส่วนตัวข้ามคน
 *
 * PRJ-P32 — แก้/ยกเลิกได้เฉพาะนัดที่ตัวเองตั้ง
 *   กติกาแก้เดิม (can_plan_schedule()) ไม่ดูว่าใครเป็นเจ้าของนัด PM จึงแก้หรือ
 *   ยกเลิกนัดที่ GM ตั้งได้ ทั้งที่หน้าของ GM เขียนว่าแก้ได้เฉพาะนัดที่ตัวเองตั้ง
 *   เพิ่มเงื่อนไข created_by = ตัวเอง (นัดที่สร้างผ่านแอปประทับ created_by = myId() เสมอ)
 */

-- ── PRJ-P37 · อ่าน ─────────────────────────────────────────────────
drop policy if exists pm_events_read on public.pm_events;
create policy pm_events_read on public.pm_events
  for select to authenticated
  using (public.my_employee_id() is not null or public.has_role('ceo'));

drop policy if exists pm_event_edits_read on public.pm_event_edits;
create policy pm_event_edits_read on public.pm_event_edits
  for select to authenticated
  using (public.my_employee_id() is not null or public.has_role('ceo'));

-- ── PRJ-P32 · แก้ไข ────────────────────────────────────────────────
drop policy if exists pm_events_change on public.pm_events;
create policy pm_events_change on public.pm_events
  for update to authenticated
  using (public.can_plan_schedule() and created_by = public.my_employee_id())
  with check (public.can_plan_schedule() and created_by = public.my_employee_id());

-- ── PRJ-P32 · ยกเลิก ───────────────────────────────────────────────
-- RLS ด้านบนกันการยกเลิกข้ามเจ้าของอยู่แล้ว (ฟังก์ชันเป็น security invoker)
-- เพิ่มการตรวจเจ้าของให้ชัดเพื่อให้ข้อความบอกเหตุถูกต้อง แทน "ไม่พบนัดนี้"
create or replace function public.pm_event_cancel(p_event uuid, p_by text, p_why text)
returns void
language plpgsql
volatile
security invoker
set search_path = ''
as $$
begin
  if not public.can_plan_schedule() then
    raise exception 'ไม่มีสิทธิ์ยกเลิกนัดหมาย';
  end if;
  if btrim(coalesce(p_why, '')) = '' then
    raise exception 'ต้องบอกเหตุผลที่ยกเลิก';
  end if;
  if not exists (
    select 1 from public.pm_events
     where id = p_event and created_by = public.my_employee_id()
  ) then
    raise exception 'ยกเลิกได้เฉพาะนัดที่คุณตั้งเอง';
  end if;
  update public.pm_events
     set cancel_at = now(), cancel_by = coalesce(p_by, ''), cancel_why = btrim(p_why)
   where id = p_event and cancel_at is null;
  if not found then
    raise exception 'ไม่พบนัดนี้ หรือยกเลิกไปแล้ว';
  end if;
end $$;

revoke all on function public.pm_event_cancel(uuid, text, text) from public, anon;
grant execute on function public.pm_event_cancel(uuid, text, text) to authenticated;

notify pgrst, 'reload schema';

commit;
