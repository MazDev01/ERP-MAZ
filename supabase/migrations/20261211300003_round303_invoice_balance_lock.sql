/*
 * รอบที่ 303 · #38 — ยอดค้างและสถานะของใบแจ้งหนี้ฐานข้อมูลเป็นคนเขียนคนเดียว
 *
 * ของเดิมรอบที่ 245 คิดยอดค้างให้แล้ว แต่ไม่ได้ล็อกช่อง หน้าเว็บจึงเขียนทับด้วยตัวเลข
 * ที่ตัวเองคิด (แท็บเก่าทับได้) บัญชีตั้งเองว่าจ่ายครบได้ และไม่มีด่านกันรับเงินเกินยอด
 *
 * สูตรยอดค้างไม่เปลี่ยน: (ฐาน + VAT) − ผลรวมของ (เงินที่รับ + ภาษีที่ถูกหัก)
 * ด่านทั้งหมดดูเฉพาะคำสั่งที่ยิงตรงจากหน้าเว็บ/API (current_user) sync_invoice_balance
 * กับฟังก์ชัน security definer อื่นและการกู้คืนข้อมูลจึงเขียนได้ตามเดิม
 */
begin;

-- ═══ 1. ใบใหม่ค้างเต็มจำนวนเสมอ ═══════════════════════════════════
create or replace function public.invoice_balance_init() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if current_user in ('authenticated', 'anon') then
    new.outstanding := round(new.base + new.vat, 2);
    new.status      := 'pending';
    new.cancel_at   := null;
    new.cancel_by   := '';
    new.cancel_why  := '';
    new.cancel_note := '';
  end if;
  return new;
end $$;

revoke all on function public.invoice_balance_init() from public, anon;

drop trigger if exists invoices_balance_init on public.invoices;
create trigger invoices_balance_init before insert on public.invoices
  for each row execute function public.invoice_balance_init();

-- ═══ 2. ยอดค้าง สถานะ และร่องรอยการยกเลิก แก้ตรงไม่ได้ ═════════════
create or replace function public.lock_invoice_edit() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if new.no is distinct from old.no
     or new.deal_id is distinct from old.deal_id
     or new.seq is distinct from old.seq
     or new.base is distinct from old.base
     or new.vat is distinct from old.vat
     or new.wht is distinct from old.wht
     or new.total is distinct from old.total
     or new.issue is distinct from old.issue then
    raise exception 'invoice_locked';
  end if;
  if current_user in ('authenticated', 'anon') and (
       new.outstanding is distinct from old.outstanding
       or new.status is distinct from old.status
       or new.cancel_at is distinct from old.cancel_at
       or new.cancel_by is distinct from old.cancel_by
       or new.cancel_why is distinct from old.cancel_why
       or new.cancel_note is distinct from old.cancel_note) then
    raise exception 'invoice_locked';
  end if;
  if new.status = 'cancelled' and coalesce(trim(new.cancel_why), '') = '' then
    raise exception 'need_cancel_reason';
  end if;
  new.updated_at := now();
  return new;
end $$;

-- ═══ 3. รับเงินและออกใบเสร็จได้ไม่เกินยอดของใบ ═════════════════════
/*
 * ล็อกแถวใบแจ้งหนี้ก่อนรวมยอด สองแท็บที่กดพร้อมกันจึงต่อคิวกัน
 * คนที่สองรวมยอดหลังคนแรกบันทึกแล้ว ไม่ใช่รวมจากภาพเก่า
 */
create or replace function public.invoice_money_cap() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  v_inv  record;
  v_had  numeric;
  v_now  numeric;
begin
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;

  select i.base + i.vat as full_amount, i.status, d.status as deal_status
    into v_inv
    from public.invoices i
    join public.deals d on d.id = i.deal_id
   where i.id = new.invoice_id
     for update of i;
  /* มองไม่เห็นใบ = ไม่มีสิทธิ์หรือไม่มีใบ ปล่อยให้ RLS กับ foreign key ตอบ */
  if not found then
    return new;
  end if;
  if v_inv.status = 'cancelled' or v_inv.deal_status = 'ยกเลิก' then
    raise exception 'invoice_cancelled';
  end if;

  if tg_table_name = 'payments' then
    select coalesce(sum(p.received + coalesce(p.wht, 0)), 0) into v_had
      from public.payments p where p.invoice_id = new.invoice_id;
    v_now := new.received + coalesce(new.wht, 0);
  else
    select coalesce(sum(r.total + r.wht), 0) into v_had
      from public.receipts r where r.invoice_id = new.invoice_id;
    v_now := new.total + new.wht;
  end if;

  if round(v_had + v_now - v_inv.full_amount, 2) > 0 then
    raise exception 'payment_over_invoice';
  end if;
  return new;
end $$;

revoke all on function public.invoice_money_cap() from public, anon;

drop trigger if exists payments_money_cap on public.payments;
create trigger payments_money_cap before insert on public.payments
  for each row execute function public.invoice_money_cap();

drop trigger if exists receipts_money_cap on public.receipts;
create trigger receipts_money_cap before insert on public.receipts
  for each row execute function public.invoice_money_cap();

commit;
