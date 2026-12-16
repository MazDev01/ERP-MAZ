/*
 * รอบที่ 361 — แก้ข้อความตอน "ส่งไปวางบิล" ซ้ำ (SAL-P29)
 *
 * ของเดิม accept_quotation ตรวจ "สถานะไม่ใช่ ส่งแล้ว" (not_open) ก่อน
 * ตรวจ "มีดีลแล้ว" (already_billed) — ใบที่วางบิลไปแล้วสถานะเป็น 'ตอบรับ'
 * (ไม่ใช่ 'ส่งแล้ว') จึงตอบ not_open "ใบนี้ไม่ได้อยู่สถานะส่งแล้ว …" ทั้งที่
 * ความจริงคือถูกส่งไปวางบิลแล้ว ข้อความ already_billed ที่เตรียมไว้จึงไม่เคยขึ้น
 *
 * แก้: ย้ายการตรวจ "มีดีลแล้ว" ขึ้นก่อนการตรวจสถานะ ที่เหลือคงเดิมทุกอย่าง
 */

begin;

create or replace function public.accept_quotation(p_no text, p_scope text, p_delivery date, p_job_owner text default ''::text)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_me      uuid := public.my_employee_id();
  v_today   date := (now() at time zone 'Asia/Bangkok')::date;
  v_q       record;
  v_c       record;
  v_deal    uuid;
  v_deal_no text;
  v_job_no  text;
begin
  if not public.can_write_quotation() then
    return jsonb_build_object('ok', false, 'reason', 'denied');
  end if;

  /* กดซ้ำพร้อมกันต้องไม่ได้ดีลสองใบ (รอบที่ 279) — ล็อกก่อนอ่านสถานะ */
  perform pg_advisory_xact_lock(hashtext('quotation:' || coalesce(p_no, '')));

  select q.* into v_q from public.quotations q where q.no = p_no;
  if v_q.id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  /* ตรวจ "มีดีลแล้ว" ก่อนตรวจสถานะ — ใบที่วางบิลไปแล้วสถานะเป็น 'ตอบรับ'
     ถ้าตรวจสถานะก่อนจะตอบ not_open ทั้งที่จริงคือวางบิลไปแล้ว (SAL-P29) */
  if exists (select 1 from public.deals d where d.quotation_id = v_q.id) then
    return jsonb_build_object('ok', false, 'reason', 'already_billed');
  end if;
  if v_q.status <> 'ส่งแล้ว' then
    return jsonb_build_object('ok', false, 'reason', 'not_open', 'status', v_q.status);
  end if;
  if coalesce(v_q.replaced_by, '') <> '' then
    return jsonb_build_object('ok', false, 'reason', 'replaced');
  end if;
  /* กติกาเดียวกับปุ่มบนหน้าจอ (quotationValidUntil): นับจากวันที่ส่ง · ใบเก่าที่ไม่มีเวลาส่งใช้วันบนใบ */
  if coalesce((v_q.sent_at at time zone 'Asia/Bangkok')::date + v_q.valid_days, v_q.valid_until) < v_today then
    return jsonb_build_object('ok', false, 'reason', 'expired');
  end if;

  select c.* into v_c from public.customers c where c.id = v_q.customer_id;

  update public.quotations set status = 'ตอบรับ' where id = v_q.id;

  v_deal_no := public.next_sales_no('deal', 'DL');
  insert into public.deals
    (no, customer_id, quotation_id, total, status, start_on, delivery, scope, closed_at, seller, seller_id, created_by)
  values
    (v_deal_no, v_c.id, v_q.id,
     public.quotation_grand(v_q.id),
     'ปิดการขาย', v_today, p_delivery, p_scope, v_today,
     /* คนขายมาจากใบเสนอราคา (บัญชีกรอกแทนได้) ไม่ใช่ผู้ดูแลลูกค้าเสมอไป */
     coalesce(nullif(v_q.seller, ''), v_c.owner),
     coalesce(v_q.seller_id, v_c.owner_id),
     v_me)
  returning id into v_deal;

  v_job_no := public.next_sales_no('jobOrder', 'JO');
  /* เจ้าของใบสั่งงาน = คนขายของดีลนี้ ถ้าผู้เรียกไม่ได้ระบุคนอื่น (รอบที่ 303 · #51) */
  insert into public.job_orders (no, deal_id, owner, owner_id, item, due, status)
  values (v_job_no, v_deal,
     coalesce(nullif(p_job_owner, ''), nullif(v_q.seller, ''), v_c.owner),
     case when coalesce(p_job_owner, '') = '' then coalesce(v_q.seller_id, v_c.owner_id) end,
     p_scope, p_delivery, 'สร้างแล้ว');

  /* สถานะลูกค้าเปลี่ยนเป็นปิดงาน พร้อมลงประวัติเหมือนทุกทางที่เปลี่ยนสถานะ
     ส่วนรหัสยังเป็น LEAD- จนลูกค้าชำระงวดแรก (ดูทริกเกอร์ของใบเสร็จ) */
  if v_c.status is distinct from 'ปิดงาน' then
    update public.customers set status = 'ปิดงาน', closed_reason = '' where id = v_c.id;
    insert into public.customer_changes (customer_id, kind, from_value, to_value, reason, by_name, by_id)
    values (v_c.id, 'status', v_c.status, 'ปิดงาน', 'ปิดการขายจากใบเสนอราคา ' || p_no, v_c.owner, v_me);
  end if;

  insert into public.audit_log (actor, action, target, detail)
  values (auth.uid(), 'accept_quotation', v_q.id,
          jsonb_build_object('quotation', p_no, 'deal', v_deal_no, 'seller', coalesce(nullif(v_q.seller, ''), v_c.owner)));

  return jsonb_build_object('ok', true, 'deal', v_deal_no, 'job', v_job_no);
end $function$;

notify pgrst, 'reload schema';

commit;
