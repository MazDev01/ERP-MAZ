/*
 * ACC-P26 (รอบที่ 475) — ออกใบเสร็จต้องบันทึกการรับเงิน + ใบเสร็จพร้อมกัน
 *
 * ของเดิมหน้าเว็บ insert ตาราง payments ก่อน แล้วค่อย insert ตาราง receipts แยกคำสั่ง
 * (คนละ transaction ผ่าน PostgREST) ถ้าใบเสร็จล้ม การรับเงินยังค้างอยู่โดยไม่มีใบเสร็จ
 * ใบหายจาก "รอออกใบเสร็จ" และงวดถัดไปออกไม่ได้ · และฝ่ายบัญชีลบ payments เองไม่ได้
 * (ไม่มีสิทธิ์ delete) จึงกู้ไม่ได้
 *
 * ย้ายสอง insert มาไว้ในฟังก์ชันเดียว = ธุรกรรมเดียว ผ่านทั้งคู่หรือถอยทั้งคู่
 * ใช้ SECURITY INVOKER เพื่อให้ RLS และทริกเกอร์ (ออกเลขใบเสร็จ · เพดานยอด ·
 * ส่งงานเข้าคิว PM · ลูกค้าจ่ายแล้ว) ทำงานเหมือนที่ยิงผ่าน PostgREST ทุกประการ
 * ต่างแค่อยู่ในธุรกรรมเดียว
 */

create or replace function public.issue_receipt(
  p_invoice_no   text,
  p_seq          int,
  p_date         date,
  p_received     numeric,
  p_wht          numeric,
  p_base         numeric,
  p_vat_amount   numeric,
  p_cert_received boolean,
  p_vat_doc      boolean
) returns jsonb
language plpgsql volatile security invoker set search_path = '' as $$
declare
  v_inv uuid;
  v_pay uuid;
  v_no  text;
  v_me  uuid := public.my_employee_id();
begin
  /* เลขที่ใบแจ้งหนี้ซ้ำกันทุกงวด (รอบที่ 117) — จับคู่ด้วยเลขที่ + งวด */
  select id into v_inv from public.invoices
   where no = p_invoice_no and seq = p_seq;
  if v_inv is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  insert into public.payments (invoice_id, on_date, received, wht, cert_received, created_by)
  values (v_inv, p_date, p_received, p_wht, p_cert_received, v_me)
  returning id into v_pay;

  insert into public.receipts
    (invoice_id, payment_id, on_date, base, vat_amount, wht, total, cert_received, vat_doc, created_by)
  values
    (v_inv, v_pay, p_date, p_base, p_vat_amount, p_wht, p_received, p_cert_received, p_vat_doc, v_me)
  returning no into v_no;

  return jsonb_build_object('ok', true, 'no', v_no);
end $$;

revoke all on function public.issue_receipt(text, int, date, numeric, numeric, numeric, numeric, boolean, boolean) from public, anon;
grant execute on function public.issue_receipt(text, int, date, numeric, numeric, numeric, numeric, boolean, boolean) to authenticated;

notify pgrst, 'reload schema';
