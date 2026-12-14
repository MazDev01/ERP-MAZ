/*
 * ใบเสร็จต้องมีเงินรองรับเสมอ และต้องเป็นเงินของใบแจ้งหนี้ใบเดียวกัน (รอบที่ 332)
 *
 * สองเรื่องที่เจอตอนไล่สายเงินเข้า พิสูจน์บนฐานจริงแล้วในธุรกรรมที่ถอยคืน
 *
 * 1. ออกใบเสร็จโดยไม่ผูกกับการรับเงินใบไหนเลยได้
 *      insert into receipts (..., payment_id) values (..., null)
 *      → ได้ใบเสร็จเลขที่ 256912-017 ทั้งที่ไม่มีเงินเข้าสักบาท
 *    ใบเสร็จเป็นเอกสารที่ส่งให้ลูกค้าและใช้ทางภาษี ออกลอย ๆ ไม่ได้
 *
 * 2. ออกใบเสร็จของใบแจ้งหนี้ใบหนึ่ง โดยชี้ payment_id ไปที่เงินของอีกใบได้
 *      → ได้ใบเสร็จเลขที่ 256912-018 ทั้งที่เงินก้อนนั้นอยู่คนละใบคนละลูกค้า
 *    ด่าน invoice_money_cap ดูแต่ยอดรวมของใบ ไม่ได้ดูว่าเงินที่อ้างถึงเป็นของใบนั้นจริงไหม
 *
 * ทางที่หน้าเว็บใช้จริง (sbIssueReceipt ใน src/lib/supabase/acc.ts) บันทึกรับเงินก่อน
 * แล้วค่อยออกใบเสร็จพร้อมผูก payment_id ของก้อนนั้น จึงไม่เคยสร้างสองกรณีข้างบน
 * ด่านนี้ปิดทางที่เหลือ คือการยิงคำขอเข้า PostgREST ตรง ๆ
 *
 * ตอนนี้ตาราง receipts ยังไม่มีสักแถวบนฐานจริง การบังคับไม่ให้ว่างจึงไม่กระทบของเก่า
 *
 * เปลี่ยนกติกาของกุญแจนอกจาก set null เป็น restrict ด้วย
 * ของเดิมถ้าลบรายการรับเงินทิ้ง ใบเสร็จจะกลายเป็นใบลอยเงียบ ๆ
 * ต่อไปจะลบไม่ได้เลยถ้าใบนั้นออกใบเสร็จไปแล้ว ซึ่งตรงกับความจริงทางบัญชีมากกว่า
 */

/* 1. ต้องผูกกับการรับเงินเสมอ */
alter table public.receipts
  alter column payment_id set not null;

/* 2. ลบเงินที่ออกใบเสร็จไปแล้วไม่ได้ แทนที่จะปล่อยให้ใบเสร็จกลายเป็นใบลอย */
alter table public.receipts
  drop constraint receipts_payment_id_fkey;
alter table public.receipts
  add constraint receipts_payment_id_fkey
  foreign key (payment_id) references public.payments(id) on delete restrict;

/* 3. เงินที่อ้างถึงต้องเป็นของใบแจ้งหนี้ใบเดียวกัน */
create or replace function public.guard_receipt_payment()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_inv uuid;
begin
  select p.invoice_id into v_inv
    from public.payments p where p.id = new.payment_id;
  if v_inv is null then
    raise exception 'receipt_payment_missing' using errcode = 'P0001',
      hint = 'ไม่พบรายการรับเงินที่ใบเสร็จนี้อ้างถึง';
  end if;
  if v_inv <> new.invoice_id then
    raise exception 'receipt_payment_other_invoice' using errcode = 'P0001',
      hint = 'เงินก้อนนี้เป็นของใบแจ้งหนี้คนละใบ';
  end if;
  return new;
end $function$;

comment on function public.guard_receipt_payment() is
  'ใบเสร็จต้องอ้างถึงการรับเงินของใบแจ้งหนี้ใบเดียวกัน (รอบที่ 332)';

drop trigger if exists receipts_zy_payment on public.receipts;
create trigger receipts_zy_payment
  before insert or update of payment_id, invoice_id on public.receipts
  for each row execute function public.guard_receipt_payment();
