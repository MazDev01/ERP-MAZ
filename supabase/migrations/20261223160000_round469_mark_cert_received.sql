/*
 * ACC-P08 (รอบที่ 469) — ฝ่ายบัญชีบันทึกว่าได้รับหนังสือรับรองหัก ณ ที่จ่ายแล้ว
 *
 * กล่องออกใบเสร็จสัญญาว่าหมายเหตุ "รอรับหนังสือรับรองการหักภาษี ณ ที่จ่าย" จะหาย
 * เมื่อลูกค้าส่งหนังสือรับรองมา แต่เดิมไม่มีคำสั่งใดแก้ cert_received ภายหลัง
 * หมายเหตุจึงค้างบนใบเสร็จที่มีภาษีหักไว้ตลอดไป
 *
 * trigger lock_receipt_edit / lock_payment_edit อนุญาตให้ขยับเฉพาะ cert_received อยู่แล้ว
 * ฟังก์ชันนี้ตั้ง cert_received = true ให้ทั้งใบเสร็จและการรับเงินที่ผูกกันใบเดียว
 * (ผ่าน payment_id) จึงไม่กระทบใบเสร็จอื่นของใบแจ้งหนี้เดียวกัน
 */

create or replace function public.mark_cert_received(p_no text)
returns jsonb
language plpgsql
security definer
set search_path = '' as $$
declare
  v_pay uuid;
  v_wht numeric;
begin
  if not public.can_edit_acc() then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;

  select payment_id, wht into v_pay, v_wht
    from public.receipts where no = p_no;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  /* ไม่มีภาษีหัก = ไม่มีหนังสือรับรองให้รอ ไม่ต้องทำอะไร */
  if coalesce(v_wht, 0) <= 0 then
    return jsonb_build_object('ok', false, 'reason', 'no_wht');
  end if;

  update public.receipts set cert_received = true where no = p_no;
  if v_pay is not null then
    update public.payments set cert_received = true where id = v_pay;
  end if;

  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.mark_cert_received(text) from public, anon;
grant execute on function public.mark_cert_received(text) to authenticated;
