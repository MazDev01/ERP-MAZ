-- รอบที่ 525 — SAL-P29: ส่งใบที่ไปวางบิลแล้วซ้ำ ต้องขึ้นข้อความของตัวเอง
--
-- ใบที่ส่งไปวางบิลแล้วมีสถานะ "ตอบรับ" และใบที่ถูกแทนมีสถานะ "แทนที่แล้ว"
-- ทั้งคู่ไม่ใช่ "ส่งแล้ว" จึงตก not_open ("ใบนี้ไม่ได้อยู่สถานะส่งแล้ว ...")
-- ก่อนถึงการตรวจ already_billed / replaced ที่อยู่ข้างล่าง
-- รอบ 361 เคยย้ายการตรวจ "มีดีลแล้ว" ขึ้นก่อน แต่รอบ 393 สร้าง accept_quotation
-- ใหม่ทั้งตัว (ตัดใบงาน) โดยลำดับการตรวจกลับเป็นแบบก่อนรอบ 361 ข้อความเดิมจึงกลับมา
--
-- แก้: ย้าย already_billed และ replaced ไปไว้ก่อน not_open (ส่วนอื่นคงเดิมทุกตัว)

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
  /* SAL-P29: ใบที่มีดีลแล้วหรือถูกแทนที่แล้ว ต้องขึ้นข้อความของตัวเอง ไม่ใช่ not_open
     สถานะ "ตอบรับ"/"แทนที่แล้ว" ก็ไม่ใช่ "ส่งแล้ว" จึงเคยตก not_open ก่อน — ตรวจก่อนสถานะ */
  if exists (select 1 from public.deals d where d.quotation_id = v_q.id) then
    return jsonb_build_object('ok', false, 'reason', 'already_billed');
  end if;
  if coalesce(v_q.replaced_by, '') <> '' then
    return jsonb_build_object('ok', false, 'reason', 'replaced');
  end if;
  if v_q.status <> 'ส่งแล้ว' then
    return jsonb_build_object('ok', false, 'reason', 'not_open', 'status', v_q.status);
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

  /* SAL-P32: เลิกสร้างใบงาน (job_orders) — งานไปเป็นโปรเจคในระบบ PM แล้ว */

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

  return jsonb_build_object('ok', true, 'deal', v_deal_no);
end $function$;

notify pgrst, 'reload schema';

commit;
