/* ═══════════════════════════════════════════════════════════════════
   รอบที่ 222 · นาทีมาสายที่ถูกแก้ต้องรู้ว่าใครแก้

   เจอตอนเก็บแถวแก้นาทีที่ค้างในระบบ (2 ธ.ค. 2569): time_edits.edited_by
   เป็น null ทุกแถว เพราะหน้าจอ upsert โดยไม่ใส่ช่องนี้ และตารางไม่มีค่าตั้งต้น
   เหลือแต่เหตุผลกับเวลา ไม่รู้ว่าใครเป็นคนแก้ ซึ่งเป็นเรื่องเงิน

   ทริกเกอร์เติมให้จากพนักงานของบัญชีที่กำลังเรียก ทั้งตอนเพิ่มและตอนแก้
   (ช่องนี้อ้างทะเบียนพนักงาน จึงใช้ my_employee_id ไม่ใช่ auth.uid
    กุญแจระบบไม่มีทั้งสองอย่าง จึงคงค่าเดิมไว้ ไม่ลบทิ้ง)
   ═══════════════════════════════════════════════════════════════════ */

create or replace function public.time_edit_author() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.edited_by := coalesce(public.my_employee_id(), new.edited_by, old.edited_by);
  return new;
end $$;

comment on function public.time_edit_author() is
  'เติมชื่อบัญชีที่แก้นาทีมาสายให้ทุกครั้ง (รอบที่ 222)';

drop trigger if exists time_edits_author on public.time_edits;
create trigger time_edits_author
  before insert or update on public.time_edits
  for each row execute function public.time_edit_author();
