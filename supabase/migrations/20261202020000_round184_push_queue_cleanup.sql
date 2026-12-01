/* ═══════════════════════════════════════════════════════════════════
   รอบที่ 184 · ใบถูกลบแล้ว คิวแจ้งเตือนต้องหายไปด้วย

   ทดสอบเส้นทางแจ้งเตือนจริง (1 ธ.ค. 2569) เจอคิวค้าง 130 แถวในฐานข้อมูล
   ทุกแถวเป็นใบที่ถูกลบไปแล้วตั้งแต่รอบทดสอบก่อน ๆ แต่คิวยังอยู่
   ฐานข้อมูลจึงยิง hook ซ้ำเรื่อย ๆ ให้ของที่ไม่มีอยู่ (push_drop ทำงานเฉพาะตอน hook ยิงถึงปลายทางสำเร็จ)

   กันที่ต้นทาง: ลบใบ = ลบคิวกับประวัติส่งของใบนั้นทันที
   ═══════════════════════════════════════════════════════════════════ */

create or replace function public.push_queue_drop() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.push_outbox where doc_id = old.id;
  delete from public.push_sent where doc_id = old.id;
  return old;
end $$;

comment on function public.push_queue_drop() is
  'ใบถูกลบ = เอาคิวแจ้งเตือนกับประวัติส่งของใบนั้นออก (รอบที่ 184)';

drop trigger if exists leave_requests_push_drop on public.leave_requests;
create trigger leave_requests_push_drop after delete on public.leave_requests
  for each row execute function public.push_queue_drop();

drop trigger if exists ot_requests_push_drop on public.ot_requests;
create trigger ot_requests_push_drop after delete on public.ot_requests
  for each row execute function public.push_queue_drop();

drop trigger if exists expense_claims_push_drop on public.expense_claims;
create trigger expense_claims_push_drop after delete on public.expense_claims
  for each row execute function public.push_queue_drop();
