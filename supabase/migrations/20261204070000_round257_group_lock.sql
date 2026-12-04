/*
 * ปิดรอบของกลุ่มหนึ่ง ต้องไม่ล็อกอีกกลุ่ม (รอบที่ 257)
 *
 * ผลทดสอบ ATT-HR-19 / ATT-HR-20 และที่ติดค้างตามมา ATT-USE-05 ถึง 08
 *   ฝ่ายบุคคลปิดรอบ "ทดลองงาน พฤศจิกายน 2569" แล้ว กลุ่ม "พนักงาน" ของเดือนเดียวกัน
 *   ตรวจรายการค้างไม่ได้เลย ทุกวันขึ้น "รอบนี้ปิดแล้ว" และปุ่มปิดรอบกดไม่ได้เพราะ
 *   "ยังมีรายการที่ต้องตรวจ 5 รายการ" กลุ่มพนักงานจึงปิดรอบไม่ได้อีกตลอดไป
 *
 * เหตุ: payroll_locked_until() เอาวันตัดรอบสูงสุดของ "ทุกกลุ่ม" ที่ปิดแล้วมาใช้ร่วมกัน
 *       (รอบที่ 199 เขียนไว้ตั้งใจให้เป็นค่าเดียวของทั้งบริษัท)
 *       ปิดกลุ่มใดกลุ่มหนึ่งจึงล็อกอีกกลุ่มไปด้วย กลายเป็นวงจรที่ออกไม่ได้
 *
 * แก้: ล็อกแยกตามกลุ่มจ่ายของพนักงานคนนั้น (ทดลองงาน = รายวัน · ที่เหลือ = รายเดือน)
 *      ปิดรอบกลุ่มไหนล็อกแค่กลุ่มนั้น ของกลุ่มอื่นยังตรวจและปิดได้ตามลำดับเดิม
 *      ปิดแล้วยังเปิดไม่ได้เหมือนเดิม และยังห้ามปิดก่อนถึงวันตัดรอบ
 */

-- ─── กลุ่มจ่ายของพนักงานคนหนึ่ง ────────────────────────────────
create or replace function public.pay_group_of(p_employee uuid) returns text
 language sql stable security definer set search_path = '' as $function$
  select case when e.emp_type = 'probat' then 'day' else 'month' end
    from public.employees e where e.id = p_employee
$function$;

comment on function public.pay_group_of(uuid) is
  'กลุ่มจ่ายของพนักงาน — ทดลองงานจ่ายรายวัน ที่เหลือรายเดือน (รอบที่ 257)';

-- ─── วันที่ล็อกของกลุ่มหนึ่ง ───────────────────────────────────
create or replace function public.payroll_locked_until(p_group text) returns date
 language sql stable security definer set search_path = '' as $function$
  select max(cut) from (
    select public.cycle_to(month) as cut from public.pay_periods
     where closed and pay_group = p_group
    union all
    select public.cycle_to(month) from public.payruns
     where closed and pay_group = p_group
  ) t
$function$;

-- ─── วันที่ล็อกของพนักงานคนหนึ่ง ───────────────────────────────
create or replace function public.payroll_lock_for(p_employee uuid) returns date
 language sql stable security definer set search_path = '' as $function$
  select public.payroll_locked_until(public.pay_group_of(p_employee))
$function$;

comment on function public.payroll_lock_for(uuid) is
  'ปิดรอบของกลุ่มไหนล็อกแค่กลุ่มนั้น ไม่ลามไปอีกกลุ่ม (รอบที่ 257)';

revoke all on function public.pay_group_of(uuid) from public, anon;
revoke all on function public.payroll_locked_until(text) from public, anon;
revoke all on function public.payroll_lock_for(uuid) from public, anon;
grant execute on function public.pay_group_of(uuid) to authenticated;
grant execute on function public.payroll_locked_until(text) to authenticated;
grant execute on function public.payroll_lock_for(uuid) to authenticated;

-- ─── ด่านของผลตรวจรายวันและการแก้นาที ───────────────────────────
create or replace function public.guard_period_lock() returns trigger
language plpgsql security definer set search_path = '' as $function$
declare v_lock date := public.payroll_lock_for(new.employee_id);
begin
  if v_lock is not null and new.on_date <= v_lock then
    raise exception 'period_closed' using errcode = 'P0001',
      hint = 'วันนี้อยู่ในรอบเวลาที่ปิดจ่ายไปแล้ว แก้ย้อนหลังไม่ได้';
  end if;
  return new;
end $function$;

CREATE OR REPLACE FUNCTION public.hr_add_punch(p_employee uuid, p_type text, p_at timestamp with time zone, p_why text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_me   uuid := public.my_employee_id();
  v_why  text := coalesce(trim(p_why), '');
  v_day  date := (p_at at time zone 'Asia/Bangkok')::date;
  v_last text;
  v_row  public.punches;
begin
  if not public.has_role('hr') then
    return jsonb_build_object('ok', false, 'reason', 'not_hr');
  end if;
  if p_type not in ('in', 'out') then
    return jsonb_build_object('ok', false, 'reason', 'bad_type');
  end if;
  if v_why = '' then
    return jsonb_build_object('ok', false, 'reason', 'need_reason');
  end if;
  if p_at > clock_timestamp() then
    return jsonb_build_object('ok', false, 'reason', 'future');
  end if;
  /* รอบที่ปิดไปแล้วแก้ไม่ได้ ยอดที่ปิดไว้จะขยับ */
  if v_day <= coalesce(public.payroll_lock_for(p_employee), '1900-01-01'::date) then
    return jsonb_build_object('ok', false, 'reason', 'period_closed',
                              'locked_until', public.payroll_lock_for(p_employee));
  end if;

  /* ลำดับของวันนั้นต้องสลับเข้า-ออก เหมือนการตอกบัตรของพนักงานเอง */
  select p.type into v_last
    from public.punches p
   where p.employee_id = p_employee and p.work_date = v_day
   order by p.at desc limit 1;

  if v_last = p_type then
    return jsonb_build_object('ok', false,
      'reason', case when p_type = 'in' then 'already_in' else 'already_out' end);
  end if;
  if v_last is null and p_type = 'out' then
    return jsonb_build_object('ok', false, 'reason', 'no_open_punch_in');
  end if;

  insert into public.punches (employee_id, type, at, work_date, geo_status, note,
                              by_hr, hr_why, created_by)
  values (p_employee, p_type, p_at, v_day, 'off', '', true, v_why, auth.uid())
  returning * into v_row;

  insert into public.audit_log (actor, action, target, detail)
  values (auth.uid(), 'hr_add_punch', p_employee,
          jsonb_build_object('type', p_type, 'at', p_at, 'why', v_why));

  return jsonb_build_object('ok', true, 'punch', to_jsonb(v_row));
end $function$;

CREATE OR REPLACE FUNCTION public.hr_record_leave(p_employee uuid, p_type text, p_from date, p_to date, p_days numeric, p_why text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_me  uuid := public.my_employee_id();
  v_why text := coalesce(trim(p_why), '');
  v_row public.leave_requests;
begin
  if not public.has_role('hr') then
    return jsonb_build_object('ok', false, 'reason', 'not_hr');
  end if;
  if v_why = '' then
    return jsonb_build_object('ok', false, 'reason', 'need_reason');
  end if;
  if p_to < p_from then
    return jsonb_build_object('ok', false, 'reason', 'bad_range');
  end if;
  if coalesce(p_days, 0) <= 0 then
    return jsonb_build_object('ok', false, 'reason', 'bad_days');
  end if;
  if not exists (select 1 from public.leave_types where code = p_type and active) then
    return jsonb_build_object('ok', false, 'reason', 'bad_type');
  end if;
  /* วันลาที่ตกในรอบเงินเดือนที่ปิดไปแล้วแก้ไม่ได้ ยอดที่จ่ายไปแล้วจะขยับ */
  if p_from <= coalesce(public.payroll_lock_for(p_employee), '1900-01-01'::date) then
    return jsonb_build_object('ok', false, 'reason', 'period_closed');
  end if;

  insert into public.leave_requests
    (employee_id, leave_type, from_date, to_date, days, reason, status,
     approver_role, decided_by, decided_at, decision_note, filed_by)
  values
    (p_employee, p_type, p_from, p_to, p_days, v_why, 'approved',
     coalesce(public.route_of('leave', p_employee), 'hr'), v_me, now(),
     'ยกยอดจากระบบเดิม', v_me)
  returning * into v_row;

  insert into public.audit_log (actor, action, target, detail)
  values (auth.uid(), 'hr_record_leave', p_employee,
          jsonb_build_object('type', p_type, 'from', p_from, 'to', p_to, 'days', p_days, 'why', v_why));

  return jsonb_build_object('ok', true, 'no', v_row.no);
exception
  when others then
    /* ทริกเกอร์กันวันซ้อนจะโยน leave_overlap ออกมา — ส่งกลับให้หน้าจออ่านได้ */
    return jsonb_build_object('ok', false, 'reason', sqlerrm);
end $function$;

CREATE OR REPLACE FUNCTION public.hr_remove_punch(p_id uuid, p_why text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_why text := coalesce(trim(p_why), '');
  v_row public.punches;
begin
  if not public.has_role('hr') then
    return jsonb_build_object('ok', false, 'reason', 'not_hr');
  end if;
  if v_why = '' then
    return jsonb_build_object('ok', false, 'reason', 'need_reason');
  end if;

  select * into v_row from public.punches where id = p_id;
  if v_row.id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if not v_row.by_hr then
    return jsonb_build_object('ok', false, 'reason', 'not_hr_record');
  end if;
  if v_row.work_date <= coalesce(public.payroll_lock_for(v_row.employee_id), '1900-01-01'::date) then
    return jsonb_build_object('ok', false, 'reason', 'period_closed');
  end if;

  delete from public.punches where id = p_id;
  insert into public.audit_log (actor, action, target, detail)
  values (auth.uid(), 'hr_remove_punch', v_row.employee_id,
          jsonb_build_object('at', v_row.at, 'why', v_why));
  return jsonb_build_object('ok', true);
end $function$;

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
end $function$;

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
end $function$;
