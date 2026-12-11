--
-- ถอยคืนรอบที่ 303 เลนฝ่ายขาย-บัญชี (#31 #37 #38 #39 #50 #51) — ใช้เมื่อหน้าเว็บจริงพังหลัง apply
--
--   psql "<เส้นทางฐานข้อมูลจริง>" -f supabase/rollback/rollback303.sql
--
-- คืนสภาพให้เหมือนก่อนลง 20261211300001 ถึง 20261211300006
-- ตัวฟังก์ชันเดิมดึงจากฐานข้อมูลที่ลง migration ทุกไฟล์ก่อนรอบนี้ ไม่ได้พิมพ์ขึ้นเอง
--
-- ต้องถอยหน้าเว็บกลับไปรุ่นก่อนด้วย — รุ่นใหม่เรียก mark_deals_seen, deliver_job
-- และ note_invoice_cancel ซึ่งไฟล์นี้ลบทิ้ง
-- ข้อมูลที่เกิดหลังลง (ใบแจ้งหนี้ที่ถูกยกเลิกพร้อมดีล เจ้าของใบสั่งงาน) ไม่ถูกแก้กลับ
--
-- ถอยคืนแล้วช่องโหว่กลับมาเปิด ให้ใช้เป็นทางออกชั่วคราวเท่านั้น
--
begin;

-- ── 1. ทริกเกอร์และฟังก์ชันที่เพิ่ม ─────────────────────────────────
drop trigger if exists deals_client_no        on public.deals;
drop trigger if exists job_orders_client_no   on public.job_orders;
drop trigger if exists quotations_client_no   on public.quotations;
drop trigger if exists receipts_client_no     on public.receipts;
drop trigger if exists invoices_balance_init  on public.invoices;
drop trigger if exists payments_money_cap     on public.payments;
drop trigger if exists receipts_money_cap     on public.receipts;
drop trigger if exists deals_cancel_invoices  on public.deals;
drop trigger if exists invoices_due_follows   on public.invoices;
drop trigger if exists invoices_amounts_match on public.invoices;

drop function if exists public.client_doc_no();
drop function if exists public.invoice_balance_init();
drop function if exists public.invoice_money_cap();
drop function if exists public.cancel_deal_invoices();
drop function if exists public.note_invoice_cancel(text, text);
drop function if exists public.installment_due_follows();
drop function if exists public.invoice_matches_plan();
drop function if exists public.mark_deals_seen();
drop function if exists public.deliver_job(text);

-- ── 2. ฟังก์ชันเดิม ─────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.accept_quotation(p_no text, p_scope text, p_delivery date, p_job_owner text DEFAULT ''::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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

CREATE OR REPLACE FUNCTION public.guard_deal_edit()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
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
end $function$;

CREATE OR REPLACE FUNCTION public.lock_invoice_edit()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  if new.no is distinct from old.no
     or new.deal_id is distinct from old.deal_id
     or new.seq is distinct from old.seq
     or new.base is distinct from old.base
     or new.vat is distinct from old.vat
     or new.wht is distinct from old.wht
     or new.total is distinct from old.total
     or new.issue is distinct from old.issue then
    raise exception 'invoice_locked';
  end if;
  if new.status = 'cancelled' and coalesce(trim(new.cancel_why), '') = '' then
    raise exception 'need_cancel_reason';
  end if;
  new.updated_at := now();
  return new;
end $function$;

CREATE OR REPLACE FUNCTION public.lock_quotation_edit()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  if new.no is distinct from old.no
     or new.customer_id is distinct from old.customer_id
     or new.issuer is distinct from old.issuer
     or new.amount is distinct from old.amount
     or new.discount is distinct from old.discount
     or new.wht is distinct from old.wht
     or new.wht_pct is distinct from old.wht_pct
     or new.body is distinct from old.body
     or new.terms is distinct from old.terms
     or new.issued is distinct from old.issued
     or new.valid_days is distinct from old.valid_days
     or new.lines is distinct from old.lines then
    raise exception 'quotation_locked';
  end if;
  new.updated_at := now();
  return new;
end $function$;

-- ── 3. สิทธิ์และ policy เดิม ─────────────────────────────────────────
grant insert on public.deals to authenticated;
drop policy if exists deals_write on public.deals;
create policy deals_write on public.deals for insert to authenticated
  with check (public.can_edit_sales());

grant insert, update, delete on public.deal_installments to authenticated;
drop policy if exists deal_installments_write  on public.deal_installments;
drop policy if exists deal_installments_change on public.deal_installments;
drop policy if exists deal_installments_delete on public.deal_installments;
create policy deal_installments_write on public.deal_installments for insert to authenticated
  with check (public.can_edit_acc());
create policy deal_installments_change on public.deal_installments for update to authenticated
  using (public.can_edit_acc()) with check (public.can_edit_acc());
create policy deal_installments_delete on public.deal_installments for delete to authenticated
  using (public.can_edit_acc() and not exists (
    select 1 from public.invoices i
     where i.deal_id = deal_installments.deal_id and i.seq = deal_installments.seq));

notify pgrst, 'reload schema';

commit;
