/*
 * ยอดค้างของใบแจ้งหนี้ให้ฐานข้อมูลเป็นคนคิด (รอบที่ 245 · ตรวจระบบ 3 ธ.ค. 2569)
 *
 * ของเดิมหน้าเว็บคิดยอดค้างแล้วส่งตัวเลขมาบันทึก ใครแก้หน้าเว็บได้ก็เปลี่ยนยอดลูกหนี้ได้
 * และถ้าสองคนบันทึกรับชำระพร้อมกัน ยอดจะทับกันจนเพี้ยน
 *
 * สูตรเดียวกับที่หน้าจอใช้มาตลอด (acc-store):
 *   ยอดค้าง = (ฐาน + VAT) − ผลรวมของเงินที่รับ + ภาษีหัก ณ ที่จ่ายของแต่ละงวด
 *   ใบที่ยกเลิกแล้วยอดค้างเป็นศูนย์
 *   สถานะ: ค้างเต็มจำนวน = pending · จ่ายบางส่วน = partial · ครบแล้ว = paid
 *
 * ตัวเลขเงินต้นของใบ (ฐาน VAT ภาษี ยอดรวม) ยังล็อกห้ามแก้เหมือนเดิม (lock_invoice_edit)
 */

create or replace function public.invoice_outstanding(p_invoice uuid)
returns numeric language sql stable security definer set search_path = '' as $$
  select case
           when i.status = 'cancelled' then 0
           else greatest(0, round(i.base + i.vat
                 - coalesce((select sum(p.received + coalesce(p.wht, 0))
                               from public.payments p where p.invoice_id = i.id), 0), 2))
         end
    from public.invoices i
   where i.id = p_invoice
$$;

comment on function public.invoice_outstanding(uuid) is
  'ยอดที่ยังต้องเก็บของใบแจ้งหนี้ คิดจากรายการรับชำระจริง (รอบที่ 245)';

create or replace function public.sync_invoice_balance()
returns trigger language plpgsql security definer set search_path = '' as $function$
declare
  v_inv uuid := coalesce(new.invoice_id, old.invoice_id);
  v_left numeric;
  v_full numeric;
begin
  if v_inv is null then return coalesce(new, old); end if;
  select i.base + i.vat into v_full from public.invoices i where i.id = v_inv;
  v_left := public.invoice_outstanding(v_inv);
  update public.invoices
     set outstanding = v_left,
         status = case when status = 'cancelled' then status
                       when v_left <= 0 then 'paid'
                       when v_left < v_full then 'partial'
                       else 'pending' end
   where id = v_inv;
  return coalesce(new, old);
end $function$;

drop trigger if exists payments_sync_balance on public.payments;
create trigger payments_sync_balance
  after insert or update or delete on public.payments
  for each row execute function public.sync_invoice_balance();

grant execute on function public.invoice_outstanding(uuid) to authenticated;
