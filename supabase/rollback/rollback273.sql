--
-- ถอยคืนรอบที่ 273 — ใช้เมื่อหน้าเว็บจริงพังหลัง apply
--
--   psql "<เส้นทางฐานข้อมูลจริง>" -f supabase/rollback/rollback273.sql
--
-- คืนสภาพให้เหมือนก่อนลง 20261208010000_round273_lock_anon.sql
--   1. คืนสิทธิ์ของ anon (ฟังก์ชัน ตาราง ลำดับเลข) และค่าปริยายทั้งสองชั้น
--   2. คืนตัวฟังก์ชันแปดตัวที่แก้ไป ให้เป็นของเดิมทุกบรรทัด
--
-- ตัวฟังก์ชันและรายการสิทธิ์ข้างล่างนี้ดึงจากฐานข้อมูลที่ลง migration ทุกไฟล์
-- ยกเว้นไฟล์ของรอบที่ 273 (คอนเทนเนอร์ erp-maz-old) เมื่อ 8 ธ.ค. 2569
-- ไม่ได้พิมพ์ขึ้นเอง จึงตรงกับของเดิมแน่นอน
--
-- ถอยคืนแล้วช่องโหว่กลับมาเปิด ให้ใช้เป็นทางออกชั่วคราวเท่านั้น
--
begin;

-- ── 1. สิทธิ์ ───────────────────────────────────────────────────────

-- ค่าปริยายชั้นระดับ role (ชั้นที่ถอด PUBLIC ออกจากของใหม่)
alter default privileges for role postgres grant execute on functions to public;
alter default privileges for role postgres grant execute on functions to anon;
alter default privileges for role postgres grant all on tables to anon;
alter default privileges for role postgres grant all on sequences to anon;

-- ค่าปริยายชั้น in schema public
alter default privileges in schema public grant execute on functions to public;
alter default privileges in schema public grant execute on functions to anon;
alter default privileges in schema public grant all on tables to anon;
alter default privileges in schema public grant all on sequences to anon;

-- ฟังก์ชันทั้งสคีมา
grant execute on all functions in schema public to public;
grant execute on all functions in schema public to anon;
grant execute on all procedures in schema public to public;
grant execute on all procedures in schema public to anon;

-- ตารางและลำดับเลข (รายการจริงจากฐานข้อมูลก่อนรอบ 273)
grant DELETE on table public.announcements to anon;
grant DELETE on table public.approval_routes to anon;
grant DELETE on table public.approval_routes_pos to anon;
grant DELETE on table public.attachments to anon;
grant DELETE on table public.bill_scans to anon;
grant DELETE on table public.billing_requests to anon;
grant DELETE on table public.commissions to anon;
grant DELETE on table public.doc_counters to anon;
grant DELETE on table public.expense_claims to anon;
grant DELETE on table public.expense_fuel_rows to anon;
grant DELETE on table public.expense_income_rows to anon;
grant DELETE on table public.expense_kind_routes to anon;
grant DELETE on table public.expense_other_rows to anon;
grant DELETE on table public.holidays to anon;
grant DELETE on table public.leave_clash_ok to anon;
grant DELETE on table public.leave_entitlements to anon;
grant DELETE on table public.leave_requests to anon;
grant DELETE on table public.leave_types to anon;
grant DELETE on table public.line_chats to anon;
grant DELETE on table public.line_link_codes to anon;
grant DELETE on table public.line_users to anon;
grant DELETE on table public.notification_reads to anon;
grant DELETE on table public.notify_settings to anon;
grant DELETE on table public.ot_requests to anon;
grant DELETE on table public.pay_adjusts to anon;
grant DELETE on table public.pay_approvals to anon;
grant DELETE on table public.pay_extras to anon;
grant DELETE on table public.pay_periods to anon;
grant DELETE on table public.pay_reopens to anon;
grant DELETE on table public.payruns to anon;
grant DELETE on table public.payslip_lines to anon;
grant DELETE on table public.payslip_reads to anon;
grant DELETE on table public.payslips to anon;
grant DELETE on table public.proposal_templates to anon;
grant DELETE on table public.push_devices to anon;
grant DELETE on table public.request_rights to anon;
grant DELETE on table public.salary_steps to anon;
grant DELETE on table public.setting_log to anon;
grant DELETE on table public.system_settings to anon;
grant DELETE on table public.task_asks to anon;
grant DELETE on table public.task_due_sent to anon;
grant DELETE on table public.task_reviews to anon;
grant DELETE on table public.time_edits to anon;
grant DELETE on table public.time_reviews to anon;
grant DELETE on table public.user_prefs to anon;
grant DELETE on table public.wfh_notices to anon;
grant DELETE on table public.work_hours to anon;
grant INSERT on table public.announcements to anon;
grant INSERT on table public.approval_routes to anon;
grant INSERT on table public.approval_routes_pos to anon;
grant INSERT on table public.attachments to anon;
grant INSERT on table public.bill_scans to anon;
grant INSERT on table public.billing_requests to anon;
grant INSERT on table public.commissions to anon;
grant INSERT on table public.doc_counters to anon;
grant INSERT on table public.expense_claims to anon;
grant INSERT on table public.expense_fuel_rows to anon;
grant INSERT on table public.expense_income_rows to anon;
grant INSERT on table public.expense_kind_routes to anon;
grant INSERT on table public.expense_other_rows to anon;
grant INSERT on table public.holidays to anon;
grant INSERT on table public.leave_clash_ok to anon;
grant INSERT on table public.leave_entitlements to anon;
grant INSERT on table public.leave_requests to anon;
grant INSERT on table public.leave_types to anon;
grant INSERT on table public.line_chats to anon;
grant INSERT on table public.line_link_codes to anon;
grant INSERT on table public.line_users to anon;
grant INSERT on table public.notification_reads to anon;
grant INSERT on table public.notify_settings to anon;
grant INSERT on table public.ot_requests to anon;
grant INSERT on table public.pay_adjusts to anon;
grant INSERT on table public.pay_approvals to anon;
grant INSERT on table public.pay_extras to anon;
grant INSERT on table public.pay_periods to anon;
grant INSERT on table public.pay_reopens to anon;
grant INSERT on table public.payruns to anon;
grant INSERT on table public.payslip_lines to anon;
grant INSERT on table public.payslip_reads to anon;
grant INSERT on table public.payslips to anon;
grant INSERT on table public.proposal_templates to anon;
grant INSERT on table public.push_devices to anon;
grant INSERT on table public.request_rights to anon;
grant INSERT on table public.salary_steps to anon;
grant INSERT on table public.setting_log to anon;
grant INSERT on table public.system_settings to anon;
grant INSERT on table public.task_asks to anon;
grant INSERT on table public.task_due_sent to anon;
grant INSERT on table public.task_reviews to anon;
grant INSERT on table public.time_edits to anon;
grant INSERT on table public.time_reviews to anon;
grant INSERT on table public.user_prefs to anon;
grant INSERT on table public.wfh_notices to anon;
grant INSERT on table public.work_hours to anon;
grant SELECT on table public.announcements to anon;
grant SELECT on table public.approval_routes to anon;
grant SELECT on table public.approval_routes_pos to anon;
grant SELECT on table public.attachments to anon;
grant SELECT on table public.bill_scans to anon;
grant SELECT on table public.billing_requests to anon;
grant SELECT on table public.commissions to anon;
grant SELECT on table public.doc_counters to anon;
grant SELECT on table public.expense_claims to anon;
grant SELECT on table public.expense_fuel_rows to anon;
grant SELECT on table public.expense_income_rows to anon;
grant SELECT on table public.expense_kind_routes to anon;
grant SELECT on table public.expense_other_rows to anon;
grant SELECT on table public.holidays to anon;
grant SELECT on table public.leave_clash_ok to anon;
grant SELECT on table public.leave_entitlements to anon;
grant SELECT on table public.leave_requests to anon;
grant SELECT on table public.leave_types to anon;
grant SELECT on table public.line_chats to anon;
grant SELECT on table public.line_link_codes to anon;
grant SELECT on table public.line_users to anon;
grant SELECT on table public.notification_reads to anon;
grant SELECT on table public.notify_settings to anon;
grant SELECT on table public.ot_requests to anon;
grant SELECT on table public.pay_adjusts to anon;
grant SELECT on table public.pay_approvals to anon;
grant SELECT on table public.pay_extras to anon;
grant SELECT on table public.pay_periods to anon;
grant SELECT on table public.pay_reopens to anon;
grant SELECT on table public.payruns to anon;
grant SELECT on table public.payslip_lines to anon;
grant SELECT on table public.payslip_reads to anon;
grant SELECT on table public.payslips to anon;
grant SELECT on table public.proposal_templates to anon;
grant SELECT on table public.push_devices to anon;
grant SELECT on table public.request_rights to anon;
grant SELECT on table public.salary_steps to anon;
grant SELECT on table public.setting_log to anon;
grant SELECT on table public.system_settings to anon;
grant SELECT on table public.task_asks to anon;
grant SELECT on table public.task_due_sent to anon;
grant SELECT on table public.task_reviews to anon;
grant SELECT on table public.time_edits to anon;
grant SELECT on table public.time_reviews to anon;
grant SELECT on table public.user_prefs to anon;
grant SELECT on table public.wfh_notices to anon;
grant SELECT on table public.work_hours to anon;
grant UPDATE on table public.announcements to anon;
grant UPDATE on table public.approval_routes to anon;
grant UPDATE on table public.approval_routes_pos to anon;
grant UPDATE on table public.attachments to anon;
grant UPDATE on table public.bill_scans to anon;
grant UPDATE on table public.billing_requests to anon;
grant UPDATE on table public.commissions to anon;
grant UPDATE on table public.doc_counters to anon;
grant UPDATE on table public.expense_claims to anon;
grant UPDATE on table public.expense_fuel_rows to anon;
grant UPDATE on table public.expense_income_rows to anon;
grant UPDATE on table public.expense_kind_routes to anon;
grant UPDATE on table public.expense_other_rows to anon;
grant UPDATE on table public.holidays to anon;
grant UPDATE on table public.leave_clash_ok to anon;
grant UPDATE on table public.leave_entitlements to anon;
grant UPDATE on table public.leave_requests to anon;
grant UPDATE on table public.leave_types to anon;
grant UPDATE on table public.line_chats to anon;
grant UPDATE on table public.line_link_codes to anon;
grant UPDATE on table public.line_users to anon;
grant UPDATE on table public.notification_reads to anon;
grant UPDATE on table public.notify_settings to anon;
grant UPDATE on table public.ot_requests to anon;
grant UPDATE on table public.pay_adjusts to anon;
grant UPDATE on table public.pay_approvals to anon;
grant UPDATE on table public.pay_extras to anon;
grant UPDATE on table public.pay_periods to anon;
grant UPDATE on table public.pay_reopens to anon;
grant UPDATE on table public.payruns to anon;
grant UPDATE on table public.payslip_lines to anon;
grant UPDATE on table public.payslip_reads to anon;
grant UPDATE on table public.payslips to anon;
grant UPDATE on table public.proposal_templates to anon;
grant UPDATE on table public.push_devices to anon;
grant UPDATE on table public.request_rights to anon;
grant UPDATE on table public.salary_steps to anon;
grant UPDATE on table public.setting_log to anon;
grant UPDATE on table public.system_settings to anon;
grant UPDATE on table public.task_asks to anon;
grant UPDATE on table public.task_due_sent to anon;
grant UPDATE on table public.task_reviews to anon;
grant UPDATE on table public.time_edits to anon;
grant UPDATE on table public.time_reviews to anon;
grant UPDATE on table public.user_prefs to anon;
grant UPDATE on table public.wfh_notices to anon;
grant UPDATE on table public.work_hours to anon;
grant USAGE on sequence public.audit_log_id_seq to anon;
grant USAGE on sequence public.pay_reopens_id_seq to anon;
grant USAGE on sequence public.setting_log_id_seq to anon;

-- ── 2. ตัวฟังก์ชันของเดิม ──────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.commission_base(p_month text)
 RETURNS TABLE(project_id uuid, deal_id uuid, paid numeric, seller_id uuid, pm_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select pr.id, d.id,
         sum(pm.received)::numeric(12, 2),
         d.seller_id,
         pr.pm_id
    from public.payments pm
    join public.invoices i on i.id = pm.invoice_id
    join public.deals d on d.id = i.deal_id
    left join public.projects pr on pr.deal_id = d.id and pr.status <> 'cancelled'
   where to_char(pm.on_date, 'YYYY-MM') = p_month
     and coalesce(i.status, '') <> 'cancelled'
     /* ดีลที่ยกเลิกไม่คิดค่าคอม */
     and coalesce(d.status, '') <> 'ยกเลิก'
   group by pr.id, d.id, d.seller_id, pr.pm_id
$function$
;

CREATE OR REPLACE FUNCTION public.deal_paid(p_deal uuid)
 RETURNS numeric
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce(sum(p.received), 0)::numeric
    from public.payments p
    join public.invoices i on i.id = p.invoice_id
   where i.deal_id = p_deal
$function$
;

CREATE OR REPLACE FUNCTION public.decide_request(p_kind text, p_id uuid, p_ok boolean, p_note text DEFAULT ''::text, p_hours numeric DEFAULT NULL::numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_me    uuid := public.my_employee_id();
  v_who   text := public.my_name();
  v_roles text[] := public.my_roles();
  v_route text;
  v_owner uuid;
  v_asked numeric;
  v_note  text := coalesce(trim(p_note), '');
  v_when  date;
  v_lock  date;
begin
  /* ผู้อนุมัติอาจไม่ใช่พนักงานในทะเบียน (ผู้บริหาร) แต่ต้องมีบทบาทในระบบ */
  if v_roles is null or array_length(v_roles, 1) is null then
    return jsonb_build_object('ok', false, 'reason', 'no_account');
  end if;
  if p_kind not in ('leave', 'ot', 'expense') then
    return jsonb_build_object('ok', false, 'reason', 'bad_kind');
  end if;
  if not p_ok and v_note = '' then
    return jsonb_build_object('ok', false, 'reason', 'need_reason');
  end if;

  perform pg_advisory_xact_lock(hashtext('decide:' || p_id::text));

  if p_kind = 'leave' then
    select employee_id, approver_role, to_date
      into v_owner, v_route, v_when
      from public.leave_requests where id = p_id and status = 'pending';
  elsif p_kind = 'ot' then
    select employee_id, approver_role, hours, work_date
      into v_owner, v_route, v_asked, v_when
      from public.ot_requests where id = p_id and status = 'pending';
  else
    select employee_id, approver_role, (month || '-01')::date
      into v_owner, v_route, v_when
      from public.expense_claims where id = p_id and status = 'pending';
  end if;

  if v_owner is null then
    return jsonb_build_object('ok', false, 'reason', 'not_pending');
  end if;
  /* ใบของตัวเองอนุมัติเองไม่ได้ — คนที่ไม่มีแถวในทะเบียนไม่มีใบของตัวเองอยู่แล้ว */
  if v_me is not null and v_owner = v_me then
    return jsonb_build_object('ok', false, 'reason', 'own_request');
  end if;
  if not (v_route = any (v_roles) or 'hr' = any (v_roles)) then
    return jsonb_build_object('ok', false, 'reason', 'not_approver');
  end if;

  /* วันของใบตกอยู่ในรอบที่ปิดจ่ายไปแล้ว — ตัดสินย้อนหลังไม่ได้
     ล็อกแยกตามกลุ่มจ่ายของเจ้าของใบ (รอบที่ 257) */
  v_lock := public.payroll_lock_for(v_owner);
  if v_lock is not null and v_when is not null and v_when <= v_lock then
    return jsonb_build_object('ok', false, 'reason', 'period_closed', 'locked_until', v_lock);
  end if;

  if p_kind = 'leave' then
    /* เดิมมีด่านกั้นไม่ให้อนุมัติเกินสิทธิ์ (รอบที่ 5) — เอาออกตาม SRS 1.5
       ลาเกินสิทธิ์อนุมัติได้ แล้วส่วนที่เกินไปนับเป็นขาดงานในสูตรเงินเดือนแทน */
    update public.leave_requests
       set status = case when p_ok then 'approved' else 'rejected' end,
           decided_by = v_me, decided_by_name = v_who, decided_at = now(), decision_note = v_note
     where id = p_id;
  elsif p_kind = 'ot' then
    if p_ok and p_hours is not null and (p_hours <= 0 or p_hours > v_asked) then
      return jsonb_build_object('ok', false, 'reason', 'bad_hours', 'asked', v_asked);
    end if;
    update public.ot_requests
       set status = case when p_ok then 'approved' else 'rejected' end,
           approved_hours = case when p_ok then coalesce(p_hours, v_asked) else null end,
           decided_by = v_me, decided_by_name = v_who, decided_at = now(), decision_note = v_note
     where id = p_id;
  else
    update public.expense_claims
       set status = case when p_ok then 'approved' else 'rejected' end,
           decided_by = v_me, decided_by_name = v_who, decided_at = now(), decision_note = v_note
     where id = p_id;
  end if;

  insert into public.audit_log (actor, action, target, detail)
  values (auth.uid(), 'decide_' || p_kind, p_id,
          jsonb_build_object('ok', p_ok, 'note', v_note, 'hours', p_hours));

  return jsonb_build_object('ok', true);
end $function$
;

CREATE OR REPLACE FUNCTION public.invoice_no_of(p_deal uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_quo   text;
  v_today date := (now() at time zone 'Asia/Bangkok')::date;
  v_yy    text := lpad(((extract(year from v_today)::int + 543) % 100)::text, 2, '0');
  v_mm    text := lpad(extract(month from v_today)::text, 2, '0');
begin
  select q.no into v_quo
    from public.deals d
    join public.quotations q on q.id = d.quotation_id
   where d.id = p_deal;

  /* มีใบเสนอราคา: ตัดตัวอักษรหน้าออกแล้วใส่ INV แทน (MAZ26-060041 → INV26-060041) */
  if v_quo is not null then
    return 'INV' || regexp_replace(v_quo, '^[A-Za-z]+', '');
  end if;
  /*
   * ไม่มีใบเสนอราคา (ดีลที่ตั้งเอง): หยิบเลขจากตัวนับ "ชุดเดียวกับใบเสนอราคา"
   * ห้ามใช้ตัวนับแยก เพราะเลขจะไปซ้ำกับใบที่แปลงมาจากใบเสนอราคาของดีลอื่น
   * (เจอตอนทดสอบ 26 พ.ย. 2569 — ทั้งสองทางออกมาเป็น INV26-110001 เหมือนกัน)
   * ผลคือเลขใบเสนอราคาจะข้ามไปหนึ่งเลข ซึ่งยอมรับได้กว่าเลขเอกสารซ้ำ
   */
  return 'INV' || v_yy || '-' || v_mm ||
         lpad(public.next_month_no('QUO', v_yy || v_mm, extract(year from v_today)::int + 543)::text, 4, '0');
end $function$
;

CREATE OR REPLACE FUNCTION public.leave_quota(p_employee uuid, p_type text, p_year_be integer)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_t      record;
  v_own    numeric;
  v_start  date;
  v_ok_at  date;
  v_end    date := make_date(p_year_be - 543, 12, 31);
  v_years  int;
  v_days   numeric;
begin
  select * into v_t from public.leave_types where code = p_type;
  if v_t.code is null then
    return null;
  end if;

  select days into v_own from public.leave_entitlements
   where employee_id = p_employee and leave_type = p_type and year_be = p_year_be;
  if v_own is not null then
    return v_own;
  end if;

  v_days := coalesce(v_t.default_days, 0);
  select started_at into v_start from public.employees where id = p_employee;
  if v_start is null then
    return v_days;
  end if;

  /* วันที่พ้นทดลองงาน = วันเริ่มงาน + เดือนทดลองงาน */
  v_ok_at := v_start + (public.probation_months() || ' months')::interval;
  if v_t.from_probat and v_ok_at > v_end then
    return 0;
  end if;

  if coalesce(v_t.per_year, 0) > 0 then
    /* อายุงานครบปีที่เท่าไรเมื่อสิ้นรอบปีนั้น — ปีแรกได้วันตั้งต้น */
    /* วันที่ลบวันที่ได้จำนวนวันเป็นจำนวนเต็ม ไม่ใช่ช่วงเวลา */
    v_years := greatest(0, floor((v_end - coalesce(v_ok_at, v_start))::numeric / 365.25)::int);
    v_days := v_days + v_years * v_t.per_year;
    if v_t.max_days is not null then
      v_days := least(v_days, v_t.max_days);
    end if;
  end if;
  return v_days;
end $function$
;

CREATE OR REPLACE FUNCTION public.may_file(p_kind text, p_employee uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce(
    (select bool_or(r.allowed)
       from public.user_accounts a
       cross join lateral unnest(a.roles) as ar(role)
       join public.request_rights r on r.kind = p_kind and r.role = ar.role
      where a.employee_id = p_employee
        and a.status = 'active'),
    true)
$function$
;

CREATE OR REPLACE FUNCTION public.sees_money()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select not (public.has_role('gm')
              and not (public.has_role('ceo') or public.has_role('acc') or public.has_role('pm')))
$function$
;

CREATE OR REPLACE FUNCTION public.undo_decision(p_kind text, p_id uuid, p_why text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_me    uuid := public.my_employee_id();
  v_roles text[] := public.my_roles();
  v_route text;
  v_why   text := coalesce(trim(p_why), '');
  v_paid  text;
  v_when  date;
  v_owner uuid;
  v_lock  date;
begin
  if v_roles is null or array_length(v_roles, 1) is null then
    return jsonb_build_object('ok', false, 'reason', 'no_account');
  end if;
  if v_why = '' then
    return jsonb_build_object('ok', false, 'reason', 'need_reason');
  end if;

  perform pg_advisory_xact_lock(hashtext('decide:' || p_id::text));

  if p_kind = 'leave' then
    select approver_role, to_date, employee_id into v_route, v_when, v_owner from public.leave_requests
      where id = p_id and status in ('approved', 'rejected');
  elsif p_kind = 'ot' then
    select approver_role, work_date, employee_id into v_route, v_when, v_owner from public.ot_requests
      where id = p_id and status in ('approved', 'rejected');
  elsif p_kind = 'expense' then
    select approver_role, paid_in, employee_id into v_route, v_paid, v_owner from public.expense_claims
      where id = p_id and status in ('approved', 'rejected');
    if v_paid is not null then
      return jsonb_build_object('ok', false, 'reason', 'already_paid', 'paid_in', v_paid);
    end if;
  else
    return jsonb_build_object('ok', false, 'reason', 'bad_kind');
  end if;

  if v_route is null then
    return jsonb_build_object('ok', false, 'reason', 'not_decided');
  end if;
  if not (v_route = any (v_roles) or 'hr' = any (v_roles)) then
    return jsonb_build_object('ok', false, 'reason', 'not_approver');
  end if;
  /* ล็อกแยกตามกลุ่มจ่ายของเจ้าของใบ (รอบที่ 257) */
  v_lock := public.payroll_lock_for(v_owner);
  if v_when is not null and v_lock is not null and v_when <= v_lock then
    return jsonb_build_object('ok', false, 'reason', 'period_closed', 'locked_until', v_lock);
  end if;

  if p_kind = 'leave' then
    update public.leave_requests set status = 'pending', decided_by = null, decided_at = null,
           undone_at = now(), undone_why = v_why where id = p_id;
  elsif p_kind = 'ot' then
    update public.ot_requests set status = 'pending', approved_hours = null, decided_by = null,
           decided_at = null, undone_at = now(), undone_why = v_why where id = p_id;
  else
    update public.expense_claims set status = 'pending', decided_by = null, decided_at = null,
           undone_at = now(), undone_why = v_why where id = p_id;
  end if;

  insert into public.audit_log (actor, action, target, detail)
  values (auth.uid(), 'undo_' || p_kind, p_id, jsonb_build_object('why', v_why));

  /* ใครกดย้อนเก็บไว้ที่ audit_log — ช่องผู้ตัดสินในใบถูกล้างไปแล้ว */
  return jsonb_build_object('ok', true);
end $function$
;

commit;
