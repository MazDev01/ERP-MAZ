/*
 * รอบที่ 303 · #39 — ยกเลิกดีลแล้วใบแจ้งหนี้ที่ยังค้างถูกยกเลิกในธุรกรรมเดียวกัน
 *
 * ของเดิมหน้าเว็บเป็นคนยกเลิกใบในนามคนกด ฝ่ายขายไม่มีสิทธิ์เขียนใบแจ้งหนี้ อัปเดตโดน
 * 0 แถวโดยไม่มีข้อผิดพลาด หน้าเว็บบอกสำเร็จ แต่ใบยังค้างในลูกหนี้และยังรับเงินได้
 *
 * ทำเป็นทริกเกอร์ของดีล (ทำงานภายใน cancel_deal) จึงไม่ต้องเขียน cancel_deal ใหม่
 * ใบที่จ่ายครบแล้วอยู่ตามเดิม ใบที่ค้าง (pending/partial) ถูกยกเลิกเหมือนที่หน้าเว็บตั้งใจไว้
 */
begin;

create or replace function public.cancel_deal_invoices() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'ยกเลิก' and old.status is distinct from 'ยกเลิก' then
    /* ล็อกเดียวกับการออกบิลและบันทึกแผนงวด ไม่ให้ใบใหม่แทรกเข้ามาระหว่างยกเลิก */
    perform pg_advisory_xact_lock(hashtext('plan:' || new.no));
    update public.invoices
       set status      = 'cancelled',
           outstanding = 0,
           cancel_at   = now(),
           cancel_by   = new.cancel_by,
           cancel_why  = coalesce(nullif(trim(new.cancel_why), ''), nullif(trim(new.lost_reason), ''), 'ดีลถูกยกเลิก')
     where deal_id = new.id
       and status in ('pending', 'partial');
  end if;
  return new;
end $$;

revoke all on function public.cancel_deal_invoices() from public, anon;

drop trigger if exists deals_cancel_invoices on public.deals;
create trigger deals_cancel_invoices after update of status on public.deals
  for each row execute function public.cancel_deal_invoices();

/*
 * บันทึกเพิ่มเติมของการยกเลิก (ตกลงอะไรกับลูกค้าไว้) — ฝ่ายขายยกเลิกดีลได้แต่เขียน
 * ใบแจ้งหนี้ตรงไม่ได้ จึงต้องผ่านฟังก์ชันนี้ · จดได้ครั้งเดียว คืนจำนวนใบที่ลงจริง
 */
create or replace function public.note_invoice_cancel(p_deal text, p_note text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_deal uuid;
  v_n    int;
begin
  if not (public.can_edit_sales() or public.has_role('acc')) then
    return jsonb_build_object('ok', false, 'reason', 'denied');
  end if;
  select d.id into v_deal from public.deals d where d.no = p_deal and d.status = 'ยกเลิก';
  if v_deal is null then
    return jsonb_build_object('ok', false, 'reason', 'not_cancelled');
  end if;
  update public.invoices
     set cancel_note = trim(p_note)
   where deal_id = v_deal and status = 'cancelled' and cancel_note = ''
     and coalesce(trim(p_note), '') <> '';
  get diagnostics v_n = row_count;
  return jsonb_build_object('ok', true, 'n', v_n);
end $$;

revoke all on function public.note_invoice_cancel(text, text) from public, anon;
grant execute on function public.note_invoice_cancel(text, text) to authenticated;

notify pgrst, 'reload schema';

commit;
