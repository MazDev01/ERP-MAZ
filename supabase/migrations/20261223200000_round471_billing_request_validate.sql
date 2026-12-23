/*
 * ACC-P11 (รอบที่ 471) — ปิดคำขอจาก PM ต้องผูกเลขเอกสารที่มีจริงของลูกค้ารายนั้น
 *
 * ของเดิม billing_request_done() ตรวจแค่ว่าเลขไม่ว่าง แล้วปิดคำขอ ข้อความอะไรก็ผ่าน
 * PM เห็น "ออกแล้ว" ตามด้วยข้อความนั้นทั้งที่อาจไม่มีเอกสารจริง
 *
 * ตอนนี้เพิ่มด่าน: เลขที่ผูกต้องเป็นเอกสารที่มีจริงของลูกค้าเจ้าของคำขอ
 *   - คำขอใบเสนอราคา → ต้องตรงกับ quotations.no ของลูกค้ารายนั้น
 *   - คำขอใบแจ้งหนี้   → ต้องตรงกับ invoices.no ที่ดีลเป็นของลูกค้ารายนั้น
 * (ฟังก์ชันเป็น security definer จึงตรวจข้ามตารางได้โดยไม่ติด RLS ของผู้เรียก)
 *
 * ส่วนปุ่มยกเลิกคำขอฝั่งบัญชีใช้ billing_request_cancel เดิมที่ยอมให้ acc ยกเลิกได้อยู่แล้ว
 */

create or replace function public.billing_request_done(p_no text, p_doc text)
  returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_me  text := '';
  v_n   int;
  v_req record;
  v_ok  boolean;
begin
  if not public.has_role('acc') then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if coalesce(trim(p_doc), '') = '' then
    return jsonb_build_object('ok', false, 'reason', 'need_doc');
  end if;

  select r.kind, r.customer_id, r.status into v_req
    from public.billing_requests r where r.no = p_no;
  if v_req.kind is null or v_req.status <> 'open' then
    return jsonb_build_object('ok', false, 'reason', 'not_open');
  end if;

  /* เลขเอกสารต้องมีจริงและเป็นของลูกค้าเจ้าของคำขอ (ACC-P11) */
  if v_req.kind = 'quotation' then
    select exists (
      select 1 from public.quotations q
       where q.no = trim(p_doc) and q.customer_id = v_req.customer_id
    ) into v_ok;
  else
    select exists (
      select 1 from public.invoices i
       join public.deals d on d.id = i.deal_id
       where i.no = trim(p_doc) and d.customer_id = v_req.customer_id
    ) into v_ok;
  end if;
  if not v_ok then
    return jsonb_build_object('ok', false, 'reason', 'doc_not_found');
  end if;

  select trim(e.first_name || ' ' || e.last_name) into v_me
    from public.user_accounts a
    join public.employees e on e.id = a.employee_id
   where a.user_id = auth.uid();
  update public.billing_requests
     set status = 'done', doc_no = trim(p_doc), closed_at = now(), closed_by = coalesce(v_me, '')
   where no = p_no and status = 'open';
  get diagnostics v_n = row_count;
  if v_n = 0 then
    return jsonb_build_object('ok', false, 'reason', 'not_open');
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

grant execute on function public.billing_request_done(text, text) to authenticated;

notify pgrst, 'reload schema';
