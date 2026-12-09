/*
 * รอบที่ 279 — กันใบเสนอราคาหนึ่งใบกลายเป็นดีลสองใบ
 *
 * อาการ: กดปุ่ม "ตอบรับใบเสนอราคา" สองครั้งติด ๆ กัน (หรือเน็ตหน่วงแล้วกดซ้ำ)
 * ทำให้ accept_quotation ทำงานซ้อนกันสองรอบ ทั้งสองรอบอ่านสถานะ 'ส่งแล้ว'
 * เจอ และไม่เห็นดีลของกันและกัน จึงออกดีล + ใบสั่งงานเป็นสองชุด
 * พิสูจน์แล้วบนสแตกทดสอบ (tools/qa/r279/hunt.mjs) — ได้ดีล 2 ใบ ใบสั่งงาน 2 ใบ
 *
 * แก้สองชั้น
 *   1) ล็อกตามเลขใบเสนอราคาเหมือนที่ cancel_deal ทำ — รอบที่สองต้องรอ
 *      แล้วจะเห็นสถานะ 'ตอบรับ' ของรอบแรก จึงตอบ not_open
 *   2) ดัชนีไม่ซ้ำบน deals.quotation_id เป็นตาข่ายชั้นสอง เผื่อมีทางอื่น
 *      ที่เขียนดีลโดยไม่ผ่านฟังก์ชันนี้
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
  if v_q.status <> 'ส่งแล้ว' then
    return jsonb_build_object('ok', false, 'reason', 'not_open', 'status', v_q.status);
  end if;
  if exists (select 1 from public.deals d where d.quotation_id = v_q.id) then
    return jsonb_build_object('ok', false, 'reason', 'already_billed');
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
  insert into public.job_orders (no, deal_id, owner, item, due, status)
  values (v_job_no, v_deal, p_job_owner, p_scope, p_delivery, 'สร้างแล้ว');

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

/* ตาข่ายชั้นสอง — ใบเสนอราคาหนึ่งใบมีดีลได้ใบเดียว
   (ดีลที่ไม่ได้มาจากใบเสนอราคา quotation_id เป็น null จึงไม่ติดดัชนีนี้) */
create unique index if not exists deals_one_per_quotation
  on public.deals (quotation_id)
  where quotation_id is not null;

commit;
