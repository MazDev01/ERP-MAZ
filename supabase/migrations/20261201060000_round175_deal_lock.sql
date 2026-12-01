/* ═══════════════════════════════════════════════════════════════════
   รอบที่ 175 · ดีลที่ปิดการขายแล้ว แก้เลขที่/ยอด/ยกเลิกเงียบ ๆ ไม่ได้

   ไล่ยิงคำสั่งตรงในนามฝ่ายขาย (1 ธ.ค. 2569) เจอสามอย่างที่ยังทำได้
     - แก้ยอดดีล (total) ทั้งที่วางบิลและออกใบเสร็จไปแล้ว
       ยอดนี้เป็นตัวตั้งของใบแจ้งหนี้ ยอดโปรเจค (รอบที่ 174) และรายงานของผู้บริหาร
     - แก้เลขที่ดีล (no) — เอกสารที่ออกเลขแล้วต้องนิ่ง เหมือนใบเสนอราคา/ใบแจ้งหนี้/ใบเสร็จ
     - ยกเลิกดีลด้วยการเขียนสถานะตรง ๆ โดยไม่มีเหตุผล
       ทางปกติไปทาง cancel_deal() ซึ่งบังคับเหตุผทอยู่แล้ว ด่านนี้กันทางลัด

   เอกสารอื่นกันไว้หมดแล้ว (quotation_locked · invoice_locked · receipt_locked ·
   payment_locked) ดีลเป็นใบเดียวที่ยังไม่มีด่าน
   ═══════════════════════════════════════════════════════════════════ */

create or replace function public.guard_deal_edit() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if new.no is distinct from old.no then
    raise exception 'deal_no_locked';
  end if;

  /* ยอดดีลมาจากใบเสนอราคาที่ลูกค้าตอบรับ — จะเปลี่ยนต้องออกใบเสนอราคาใหม่ ไม่ใช่แก้ตัวเลขในดีล */
  if new.total is distinct from old.total then
    raise exception 'deal_total_locked';
  end if;

  /* ยกเลิกต้องมีเหตุผลเสมอ เหมือนโปรเจคและใบอื่น ๆ */
  if new.status = 'ยกเลิก' and old.status <> 'ยกเลิก'
     and coalesce(trim(new.cancel_why), '') = '' then
    raise exception 'need_cancel_reason';
  end if;

  new.updated_at := now();
  return new;
end $$;

comment on function public.guard_deal_edit() is
  'ด่านของดีล — เลขที่และยอดแก้ไม่ได้ และยกเลิกต้องมีเหตุผล (รอบที่ 175)';

drop trigger if exists deals_guard on public.deals;
create trigger deals_guard before update on public.deals
  for each row execute function public.guard_deal_edit();
