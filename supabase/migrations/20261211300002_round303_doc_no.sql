/*
 * รอบที่ 303 · #37 — เลขดีล ใบสั่งงาน ใบเสนอราคา ใบเสร็จ มาจากระบบเท่านั้น
 *
 * ของเดิมตัวออกเลขทำงานเฉพาะตอน client ส่ง no ว่าง ใครส่งเลขถัดไปมาเองก็ใช้ตามนั้น
 * พอระบบออกเลขเดียวกันจะชน unique และตัวนับถอยคืนทุกครั้ง ออกเอกสารชนิดนั้นไม่ได้อีก
 *
 * ล้างเฉพาะค่าที่ยิงตรงจากหน้าเว็บ/API ก่อนถึงตัวออกเลขเดิม (ทริกเกอร์เรียงตามชื่อ
 * *_client_no จึงทำงานก่อน *_no) ฟังก์ชันของฐานข้อมูลที่ออกเลขเองและการกู้คืนข้อมูลไม่ถูกแตะ
 */
begin;

create or replace function public.client_doc_no() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if current_user in ('authenticated', 'anon') then
    if tg_op = 'INSERT' then
      new.no := '';
    elsif new.no is distinct from old.no then
      raise exception 'doc_no_locked';
    end if;
  end if;
  return new;
end $$;

revoke all on function public.client_doc_no() from public, anon;

drop trigger if exists deals_client_no      on public.deals;
drop trigger if exists job_orders_client_no on public.job_orders;
drop trigger if exists quotations_client_no on public.quotations;
drop trigger if exists receipts_client_no   on public.receipts;

/* ดีลกับใบเสนอราคาและใบเสร็จมีด่านแก้เลขอยู่แล้ว ใบสั่งงานยังไม่มี */
create trigger deals_client_no before insert on public.deals
  for each row execute function public.client_doc_no();
create trigger job_orders_client_no before insert or update of no on public.job_orders
  for each row execute function public.client_doc_no();
create trigger quotations_client_no before insert on public.quotations
  for each row execute function public.client_doc_no();
create trigger receipts_client_no before insert on public.receipts
  for each row execute function public.client_doc_no();

commit;
