/*
 * รอบที่ 303 · #51 — อัปเดตที่สิทธิ์ปิดกั้นเงียบ ๆ ย้ายมาเป็นฟังก์ชันที่ตรวจสิทธิ์เองและตอบผลจริง
 *
 * ของเดิมหน้าเว็บเขียนตารางตรง: บัญชีไม่มีสิทธิ์เขียนดีล (จุดแดงไม่หาย) PM ไม่มีสิทธิ์
 * เขียนใบสั่งงาน (ไม่ขึ้นส่งมอบ) ทั้งสองอย่างได้ 0 แถวโดยไม่มีข้อผิดพลาด
 * และทุกใบสั่งงานถูกตั้งเจ้าของเป็นชื่อเดียวที่ฝังในโค้ด
 *
 * ใบสั่งงานเดิมไม่แก้ย้อนหลัง · accept_quotation ต่อยอดจากฉบับในรอบเดียวกัน (…300001)
 */
begin;

create or replace function public.mark_deals_seen() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_n int;
begin
  if not public.can_edit_acc() then
    return jsonb_build_object('ok', false, 'reason', 'denied');
  end if;
  update public.deals set acc_seen = true where acc_seen = false;
  get diagnostics v_n = row_count;
  return jsonb_build_object('ok', true, 'n', v_n);
end $$;

revoke all on function public.mark_deals_seen() from public, anon;
grant execute on function public.mark_deals_seen() to authenticated;

/*
 * ส่งมอบใบสั่งงานของดีลหนึ่ง — ได้เมื่อมีโปรเจคที่ปิดแล้ว และไม่เหลือโปรเจคที่กำลังทำ
 * ยังเหลือโปรเจคอื่นของดีลเดียวกัน = ยังไม่ถึงเวลา ตอบ ok พร้อม n = 0 ไม่ใช่ข้อผิดพลาด
 * โปรเจคเก่าบางใบผูกกับใบแจ้งหนี้อย่างเดียว จึงนับทั้งสองทาง
 */
create or replace function public.deliver_job(p_deal text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_deal    uuid;
  v_done    int;
  v_running int;
  v_n       int;
begin
  if not public.can_edit_pm() then
    return jsonb_build_object('ok', false, 'reason', 'denied');
  end if;
  select d.id into v_deal from public.deals d where d.no = p_deal;
  if v_deal is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  perform pg_advisory_xact_lock(hashtext('deliver:' || p_deal));
  select count(*) filter (where p.status = 'done'), count(*) filter (where p.status = 'running')
    into v_done, v_running
    from public.projects p
   where p.deal_id = v_deal
      or p.invoice_id in (select i.id from public.invoices i where i.deal_id = v_deal);
  if v_done = 0 then
    return jsonb_build_object('ok', false, 'reason', 'not_done');
  end if;
  if v_running > 0 then
    return jsonb_build_object('ok', true, 'n', 0);
  end if;

  update public.job_orders set status = 'ส่งมอบ' where deal_id = v_deal and status <> 'ส่งมอบ';
  get diagnostics v_n = row_count;
  if v_n > 0 then
    insert into public.audit_log (actor, action, target, detail)
    values (auth.uid(), 'deliver_job', v_deal, jsonb_build_object('deal', p_deal, 'jobs', v_n));
  end if;
  return jsonb_build_object('ok', true, 'n', v_n);
end $$;

revoke all on function public.deliver_job(text) from public, anon;
grant execute on function public.deliver_job(text) to authenticated;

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
