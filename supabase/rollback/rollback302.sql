--
-- ถอยคืนรอบที่ 302 (ชุดฝ่ายบุคคล) — ใช้เมื่อหน้าเว็บจริงพังหลัง apply
--
--   psql "<เส้นทางฐานข้อมูลจริง>" -f supabase/rollback/rollback302.sql
--
-- ต้องถอยหน้าเว็บไปรุ่นก่อนรอบ 302 พร้อมกัน — หน้าเว็บรุ่นใหม่ทำงานตามกติกาหลังลง
-- ถอยฐานข้อมูลอย่างเดียว ปุ่มที่ผู้บริหารใช้ทำแทนฝ่ายบุคคลจะกดแล้วไม่สำเร็จ
--
-- คืนสภาพให้เหมือนก่อนลง 20261211200100 ถึง 20261211200900
--   1. คืนตัวฟังก์ชันที่แก้ไป ให้เป็นของเดิมทุกบรรทัด
--   2. คืนกติกาแถว ทริกเกอร์ และสิทธิ์เรียกฟังก์ชัน
--
-- ตัวฟังก์ชันข้างล่างดึงจากฐานข้อมูลทดสอบที่ลง migration ทุกไฟล์ก่อนรอบ 302 ไม่ได้พิมพ์ขึ้นเอง
-- ถ้ามี migration ของรอบ 302 ชุดอื่นแก้ฟังก์ชันตัวเดียวกัน ให้ตรวจก่อนรัน เพราะจะถูกทับ
--
-- สิ่งที่ไม่ถอยคืน (เป็นข้อมูล)
--   คอลัมน์ punches.client_ip / user_agent และ expense_claims.created_by
--   แถว audit_log ที่เกิดจากทริกเกอร์ใหม่ และชั่วโมงโอทีของใบที่รออนุมัติซึ่งถูกปรับเป็นสุทธิแล้ว
--
-- ถอยคืนแล้วช่องโหว่กลับมาเปิด ให้ใช้เป็นทางออกชั่วคราวเท่านั้น
--
begin;

-- ── 1. ฟังก์ชัน ─────────────────────────────────────────────────────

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
end $function$
;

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
end $function$
;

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
end $function$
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
  /* ตัดสินได้เฉพาะบทบาทที่ใบประทับถึง (รอบที่ 273 — เดิม hr ตัดสินได้ทุกใบ) */
  if not (v_route = any (v_roles)) then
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
  /* ถอนได้เฉพาะบทบาทที่ใบประทับถึง (รอบที่ 273 — เดิม hr ถอนของ gm ได้) */
  if not (v_route = any (v_roles)) then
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

CREATE OR REPLACE FUNCTION public.guard_ot_request()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_route text := public.route_of('ot', new.employee_id);
  /* เลิกก่อนเริ่ม = งานข้ามเที่ยงคืน บวกไปอีกวัน · เลิกเท่ากับเริ่ม = ไม่มีช่วงเวลา (ไม่ใช่ 24 ชม.) */
  v_end   int  := case when new.end_min < new.start_min then new.end_min + 1440 else new.end_min end;
  v_max   numeric := public.pay_num(array['rates', 'otMaxHours'], 12);
  v_hours numeric(5,2);
begin
  if v_route is null then
    raise exception 'no_route' using errcode = 'P0001',
      hint = 'ยังไม่ได้ตั้งสายอนุมัติโอทีของตำแหน่งนี้ — แจ้งฝ่ายบุคคล';
  end if;
  new.approver_role := v_route;

  /* ชั่วโมงคิดจากช่วงเวลาที่กรอก ไม่ใช่ตัวเลขที่หน้าจอส่งมา */
  v_hours := round((v_end - new.start_min)::numeric / 60, 2);
  if v_hours <= 0 then
    raise exception 'bad_hours' using errcode = 'P0001',
      hint = 'ช่วงเวลาที่ขอโอทีไม่ถูกต้อง';
  end if;
  /*
   * เพดานใหม่ (รอบที่ 278) — กันการพิมพ์เวลาสลับกันจนกลายเป็นกะข้ามคืนยาว ๆ
   * ใบที่ยาวเกินเพดานบอกเหตุผลไปตรง ๆ ว่าน่าจะสลับเวลากัน
   */
  if v_hours > greatest(1, least(24, v_max)) then
    raise exception 'ot_too_long' using errcode = 'P0001',
      hint = 'ช่วงเวลาที่ขอยาวผิดปกติ — ตรวจว่าสลับเวลาเริ่มกับเวลาเลิกหรือเปล่า';
  end if;
  new.hours := v_hours;

  /* กดรัวสองแท็บพร้อมกันต้องเห็นกันและกัน */
  perform pg_advisory_xact_lock(hashtext('ot:' || new.employee_id::text || ':' || new.work_date::text));

  /* ช่วงเวลาซ้อนกับใบที่ยังรอหรืออนุมัติแล้วในวันเดียวกัน — ข้ามเที่ยงคืนนับต่อเป็นนาทีที่เกิน 1440 */
  if exists (
    select 1 from public.ot_requests o
     where o.employee_id = new.employee_id
       and o.work_date = new.work_date
       and o.status in ('pending', 'approved')
       and o.start_min < v_end
       and (case when o.end_min <= o.start_min then o.end_min + 1440 else o.end_min end) > new.start_min
  ) then
    raise exception 'ot_overlap' using errcode = 'P0001',
      hint = 'มีใบโอทีของช่วงเวลานี้อยู่แล้ว';
  end if;
  return new;
end $function$
;

CREATE OR REPLACE FUNCTION public.file_claim(p_month text, p_plate text DEFAULT ''::text, p_fuel jsonb DEFAULT '[]'::jsonb, p_other jsonb DEFAULT '[]'::jsonb, p_income jsonb DEFAULT '[]'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_me    uuid := public.my_employee_id();
  v_role  text;
  v_route text;
  v_id    uuid;
  v_now   text;
begin
  if v_me is null then
    return jsonb_build_object('ok', false, 'reason', 'no_account');
  end if;
  if p_month !~ '^\d{4}-\d{2}$' then
    return jsonb_build_object('ok', false, 'reason', 'bad_month');
  end if;


  /* ── ด่านใหม่: ต้องมีรายการจริงอย่างน้อยหนึ่งแถว (รอบที่ 250) ── */
  if jsonb_array_length(coalesce(p_fuel, '[]'))
   + jsonb_array_length(coalesce(p_other, '[]'))
   + jsonb_array_length(coalesce(p_income, '[]')) = 0 then
    return jsonb_build_object('ok', false, 'reason', 'empty');
  end if;

  if exists (
    select 1 from jsonb_array_elements(coalesce(p_fuel, '[]')) r
     where nullif(r->>'date', '') is null
        or coalesce(nullif(r->>'km', ''), '0')::numeric <= 0
  ) or exists (
    select 1 from jsonb_array_elements(coalesce(p_other, '[]')) r
     where nullif(r->>'date', '') is null
        or coalesce(nullif(r->>'amount', ''), '0')::numeric <= 0
  ) or exists (
    select 1 from jsonb_array_elements(coalesce(p_income, '[]')) r
     where coalesce(trim(r->>'item'), '') = ''
        or coalesce(nullif(r->>'amount', ''), '0')::numeric <= 0
  ) then
    return jsonb_build_object('ok', false, 'reason', 'bad_row');
  end if;

  select position into v_role from public.employees where id = v_me;
  select approver_role into v_route from public.approval_routes
    where kind = 'expense' and from_role = v_role;
  if v_route is null then
    return jsonb_build_object('ok', false, 'reason', 'no_route');
  end if;

  /* คนเดียวกันกดยื่นรัว ๆ ต้องไม่ได้สองใบ */
  perform pg_advisory_xact_lock(hashtext('claim:' || v_me::text || ':' || p_month));

  select id into v_id from public.expense_claims
    where employee_id = v_me and month = p_month;

  /* ใบที่ยื่นแล้วหรืออนุมัติแล้วห้ามเขียนทับ — ตัวเลขที่ผู้อนุมัติเห็นต้องไม่เปลี่ยนหลังยื่น */
  if v_id is not null and exists (
    select 1 from public.expense_claims
     where id = v_id and status in ('pending', 'approved')
  ) then
    return jsonb_build_object('ok', false, 'reason', 'locked');
  end if;

  if v_id is null then
    insert into public.expense_claims (employee_id, month, status, plate, approver_role, filed_by)
    values (v_me, p_month, 'draft', coalesce(p_plate, ''), v_route, v_me)
    returning id into v_id;
  else
    update public.expense_claims
       set plate = coalesce(p_plate, ''), approver_role = v_route,
           decided_by = null, decided_at = null, decision_note = '',
           undone_at = null, undone_why = ''
     where id = v_id;
  end if;

  /* เขียนทับรายการทั้งชุด — ใบร่างที่ส่งมาคือความจริงล่าสุด */
  delete from public.expense_fuel_rows   where claim_id = v_id;
  delete from public.expense_other_rows  where claim_id = v_id;
  delete from public.expense_income_rows where claim_id = v_id;

  insert into public.expense_fuel_rows (claim_id, on_date, place, work, km, note, sort)
  select v_id,
         nullif(r->>'date', '')::date,
         coalesce(r->>'place', ''),
         coalesce(r->>'work', ''),
         nullif(r->>'km', '')::numeric,
         coalesce(r->>'note', ''),
         (i - 1)
    from jsonb_array_elements(coalesce(p_fuel, '[]')) with ordinality as t(r, i);

  insert into public.expense_other_rows (claim_id, on_date, kind, amount, note, sort)
  select v_id,
         nullif(r->>'date', '')::date,
         coalesce(r->>'kind', ''),
         nullif(r->>'amount', '')::numeric,
         coalesce(r->>'note', ''),
         (i - 1)
    from jsonb_array_elements(coalesce(p_other, '[]')) with ordinality as t(r, i);

  insert into public.expense_income_rows (claim_id, item, amount, deal_no, sort)
  select v_id,
         coalesce(r->>'item', ''),
         nullif(r->>'amount', '')::numeric,
         coalesce(r->>'dealNo', ''),
         (i - 1)
    from jsonb_array_elements(coalesce(p_income, '[]')) with ordinality as t(r, i);

  /* เลขที่ใบออกตอนนี้ (trigger claim_no) ใบที่มีเลขแล้วใช้เลขเดิม */
  update public.expense_claims set status = 'pending', submitted_at = now() where id = v_id;

  insert into public.audit_log (actor, action, target, detail)
  values (auth.uid(), 'file_expense', v_id, jsonb_build_object('month', p_month));

  select no into v_now from public.expense_claims where id = v_id;
  return jsonb_build_object('ok', true, 'id', v_id, 'no', v_now);
end $function$
;

CREATE OR REPLACE FUNCTION public.period_clash_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_from date;
  v_to date;
  v_left int;
begin
  if not new.closed or old.closed then
    return new;
  end if;
  v_from := to_date(new.month || '-01', 'YYYY-MM-DD');
  v_to := (v_from + interval '1 month - 1 day')::date;
  v_left := public.leave_clash_count(v_from, v_to);
  if v_left > 0 then
    raise exception 'ยังมีวันลาที่มีตอกบัตรและยังไม่ได้ยืนยันอีก % วัน ปิดรอบเวลาไม่ได้', v_left
      using errcode = 'check_violation';
  end if;
  return new;
end $function$
;

CREATE OR REPLACE FUNCTION public.leave_clash_count(p_from date, p_to date)
 RETURNS integer
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select count(*)::int
    from public.leave_requests l
    cross join lateral generate_series(l.from_date, l.to_date, interval '1 day') d
   where l.status = 'approved'
     and d::date between p_from and p_to
     and exists (select 1 from public.punches p where p.employee_id = l.employee_id and p.work_date = d::date)
     and not exists (select 1 from public.leave_clash_ok k where k.employee_id = l.employee_id and k.on_date = d::date)
$function$
;

CREATE OR REPLACE FUNCTION public.leave_clashes(p_from date, p_to date)
 RETURNS TABLE(employee_id uuid, emp_no text, emp_name text, on_date date, leave_no text, leave_type text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select e.id, e.emp_no, trim(e.first_name || ' ' || e.last_name), d::date, l.no, l.leave_type
    from public.leave_requests l
    join public.employees e on e.id = l.employee_id
    cross join lateral generate_series(l.from_date, l.to_date, interval '1 day') d
   where (public.has_role('hr') or public.has_role('ceo'))
     and l.status = 'approved'
     and d::date between p_from and p_to
     and exists (
       select 1 from public.punches p
        where p.employee_id = l.employee_id and p.work_date = d::date
     )
     and not exists (
       select 1 from public.leave_clash_ok k
        where k.employee_id = l.employee_id and k.on_date = d::date
     )
   order by d::date, e.emp_no
$function$
;

CREATE OR REPLACE FUNCTION public.clock_punch(p_type text, p_lat double precision DEFAULT NULL::double precision, p_lng double precision DEFAULT NULL::double precision, p_acc double precision DEFAULT NULL::double precision, p_note text DEFAULT ''::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_emp   uuid := public.my_employee_id();
  v_at    timestamptz := clock_timestamp();
  v_day   date := (clock_timestamp() at time zone 'Asia/Bangkok')::date;
  v_last  public.punches;
  v_area  public.work_areas;
  v_dist  double precision;
  v_gap   numeric := public.punch_gap_min();
  v_wait  numeric;
  v_row   public.punches;
begin
  if v_emp is null then
    return jsonb_build_object('ok', false, 'reason', 'no_account');
  end if;
  if p_type is null or p_type not in ('in', 'out') then
    return jsonb_build_object('ok', false, 'reason', 'bad_type');
  end if;

  /* กดซ้ำสองแท็บพร้อมกันต้องได้รายการเดียว */
  perform pg_advisory_xact_lock(hashtext('punch:' || v_emp::text));

  select * into v_last from public.punches
  where employee_id = v_emp order by at desc limit 1;

  /* ── ลำดับก่อนหลังของใบ ── */
  if p_type = 'in' then
    if v_last.type = 'in' and v_last.work_date = v_day then
      return jsonb_build_object('ok', false, 'reason', 'already_in');
    end if;
  else
    if v_last.id is null or v_last.type <> 'in' then
      return jsonb_build_object('ok', false, 'reason', 'not_in');
    end if;
    /* ทำงานข้ามเที่ยงคืน — ยอมข้ามวันได้ไม่เกิน 12 ชั่วโมงนับจากเวลาเข้า */
    if v_last.work_date <> v_day and v_at - v_last.at > interval '12 hours' then
      return jsonb_build_object('ok', false, 'reason', 'too_late');
    end if;
  end if;

  /* ── กดถี่เกินไป ── */
  if v_gap > 0 and v_last.id is not null then
    v_wait := ceil(v_gap - extract(epoch from (v_at - v_last.at)) / 60.0);
    if v_wait > 0 then
      return jsonb_build_object('ok', false, 'reason', 'too_soon',
                                'wait', v_wait, 'gap', v_gap);
    end if;
  end if;

  /* ── ด่านตำแหน่ง ใช้ชุดเดียวกันทั้งเข้าและออก (รอบที่ 247) ── */
  if p_lat is null or p_lng is null or p_acc is null
     or p_lat not between -90 and 90 or p_lng not between -180 and 180 or p_acc < 0 then
    return jsonb_build_object('ok', false, 'reason', 'nogps');
  end if;
  if public.gps_acc_max() > 0 and p_acc > public.gps_acc_max() then
    return jsonb_build_object('ok', false, 'reason', 'weak',
                              'acc', round(p_acc), 'max', public.gps_acc_max());
  end if;

  select * into v_area from public.work_areas where active limit 1;
  if v_area.id is null then
    return jsonb_build_object('ok', false, 'reason', 'no_area');
  end if;

  v_dist := 2 * 6371000 * asin(sqrt(
    power(sin(radians(p_lat - v_area.lat) / 2), 2)
    + cos(radians(v_area.lat)) * cos(radians(p_lat)) * power(sin(radians(p_lng - v_area.lng) / 2), 2)
  ));

  if v_dist > v_area.radius_m then
    return jsonb_build_object('ok', false, 'reason', 'outside',
                              'dist', round(v_dist), 'area', v_area.name, 'radius', v_area.radius_m);
  end if;

  insert into public.punches
    (employee_id, type, at, work_date, lat, lng, acc, geo_status, area_id, area_name, dist_m, note, created_by)
  values
    (v_emp, p_type, v_at,
     case when p_type = 'in' then v_day else v_last.work_date end,
     p_lat, p_lng, round(p_acc), 'inside', v_area.id, v_area.name, round(v_dist),
     left(coalesce(p_note, ''), 500), auth.uid())
  returning * into v_row;

  return jsonb_build_object('ok', true, 'punch', to_jsonb(v_row));
end $function$
;

CREATE OR REPLACE FUNCTION public.my_roles()
 RETURNS text[]
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce(roles, '{}')
    from public.user_accounts
   where user_id = auth.uid() and status = 'active'
$function$
;

-- ── 2. กติกาแถว ทริกเกอร์ และสิทธิ์ ─────────────────────────────────

drop policy if exists edits_write on public.time_edits;
create policy edits_write on public.time_edits for all to authenticated
  using (public.has_role('hr')) with check (public.has_role('hr'));

drop policy if exists ent_write on public.leave_entitlements;
create policy ent_write on public.leave_entitlements for all to authenticated
  using (public.has_role('hr')) with check (public.has_role('hr'));

drop trigger if exists time_edits_audit on public.time_edits;
drop trigger if exists leave_entitlements_audit on public.leave_entitlements;
drop function if exists public.audit_hr_row();
drop function if exists public.hr_may_edit(uuid);

drop trigger if exists leave_stamp_filer on public.leave_requests;
drop trigger if exists ot_stamp_filer on public.ot_requests;
drop trigger if exists claim_stamp_filer on public.expense_claims;
drop function if exists public.stamp_filer();

grant execute on function public.leave_over_in(date, date) to authenticated;

drop function if exists public.ot_net_hours(text, int, int);

drop trigger if exists pay_periods_clash_guard on public.pay_periods;
create trigger pay_periods_clash_guard before update on public.pay_periods
  for each row execute function public.period_clash_guard();

commit;

notify pgrst, 'reload schema';
