/* ═══════════════════════════════════════════════════════════════════
   รอบที่ 179 · ตัวเลขบนเอกสารเงิน ต้องเป็นไปได้จริง

   ไล่ยิงเคสขอบใส่เอกสารฝั่งขาย/บัญชี (1 ธ.ค. 2569) ฐานข้อมูลยังรับของที่เป็นไปไม่ได้
     - ส่วนลดมากกว่ายอดใบเสนอราคา (ยอดสุทธิติดลบ)
     - อัตราภาษีหัก ณ ที่จ่าย 300%
     - วันหมดอายุใบเสนอราคาอยู่ก่อนวันที่ออกเอกสาร
     - งวดชำระยอดมากกว่ามูลค่าดีลทั้งก้อน
     - ใบแจ้งหนี้ที่ครบกำหนดก่อนวันที่ออกใบ

   หน้าจอกันไว้อยู่แล้ว แต่ยิงตรงเข้ามาได้ และตัวเลขพวกนี้ไหลต่อไปถึง
   ยอดโปรเจค รายงานผู้บริหาร และใบกำกับภาษี จึงต้องกันที่ฐานข้อมูลด้วย
   ═══════════════════════════════════════════════════════════════════ */

-- ─── ใบเสนอราคา ──────────────────────────────────────────────────
alter table public.quotations drop constraint if exists quotations_discount_fit;
alter table public.quotations add constraint quotations_discount_fit
  check (discount <= amount);

alter table public.quotations drop constraint if exists quotations_wht_pct_fit;
alter table public.quotations add constraint quotations_wht_pct_fit
  check (wht_pct is null or (wht_pct >= 0 and wht_pct <= 100));

alter table public.quotations drop constraint if exists quotations_valid_fit;
alter table public.quotations add constraint quotations_valid_fit
  check (valid_until >= issued);

-- ─── ใบแจ้งหนี้ ─────────────────────────────────────────────────
alter table public.invoices drop constraint if exists invoices_due_fit;
alter table public.invoices add constraint invoices_due_fit
  check (due >= issue);

-- ─── งวดชำระ ────────────────────────────────────────────────────
/* เทียบกับมูลค่าดีลทั้งก้อน — งวดเดียวใหญ่กว่าดีลไม่ได้ */
create or replace function public.guard_installment() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_total numeric;
begin
  select d.total into v_total from public.deals d where d.id = new.deal_id;
  if v_total is null then
    raise exception 'deal_not_found';
  end if;
  if new.amount < 0 or new.amount > v_total + 0.01 then
    raise exception 'installment_over_deal' using errcode = 'P0001',
      hint = 'ยอดงวดมากกว่ามูลค่าดีล';
  end if;
  if new.pct is not null and (new.pct < 0 or new.pct > 100) then
    raise exception 'installment_bad_pct' using errcode = 'P0001',
      hint = 'สัดส่วนงวดต้องอยู่ระหว่าง 0 ถึง 100';
  end if;
  return new;
end $$;

comment on function public.guard_installment() is
  'ด่านของงวดชำระ — ยอดงวดต้องไม่เกินมูลค่าดีล และสัดส่วนอยู่ใน 0–100 (รอบที่ 179)';

drop trigger if exists deal_installments_guard on public.deal_installments;
create trigger deal_installments_guard before insert or update on public.deal_installments
  for each row execute function public.guard_installment();
