-- ─── ยื่นของช่วงที่ปิดรอบแล้วไม่ได้ · ตีกลับได้เสมอ (รอบที่ 342) ──────
/*
 * รายงานปัญหา ME-P01
 *
 * ของเดิมยื่นใบลา ใบโอที และใบเบิกของช่วงที่ปิดรอบเงินเดือนไปแล้วได้ แต่
 * decide_request กั้นการตัดสินทั้งสองทาง ใบนั้นจึงค้างอยู่ในคิวผู้อนุมัติตลอดกาล
 * อนุมัติก็ไม่ได้ ตีกลับก็ไม่ได้ ผู้ยื่นก็ดึงกลับเองไม่ได้
 *
 *   - guard_leave_request / guard_ot_request / file_claim: กั้นตั้งแต่ตอนยื่น
 *   - decide_request: ล็อกกั้นเฉพาะ "อนุมัติ" ตีกลับได้เสมอ (ไม่กระทบเงิน)
 *     ใบที่ค้างอยู่ก่อนหน้านี้จึงเคลียร์ออกจากคิวได้
 *
 * ต่อนิยามของรอบที่ 302 (decide_request) · 308 (ใบลา) · 302 (โอที) · 309 (ใบเบิก)
 */
begin;

create or replace function public.decide_request(p_kind text, p_id uuid, p_ok boolean, p_note text default ''::text, p_hours numeric default null::numeric)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_me    uuid := public.my_employee_id();
  v_who   text := public.my_name();
  v_roles text[] := public.my_roles();
  v_route text;
  v_owner uuid;
  v_filer uuid;
  v_creator uuid;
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
    select employee_id, approver_role, case when p_ok then from_date else to_date end, filed_by, created_by
      into v_owner, v_route, v_when, v_filer, v_creator
      from public.leave_requests where id = p_id and status = 'pending';
  elsif p_kind = 'ot' then
    select employee_id, approver_role, hours, work_date, filed_by, created_by
      into v_owner, v_route, v_asked, v_when, v_filer, v_creator
      from public.ot_requests where id = p_id and status = 'pending';
  else
    select employee_id, approver_role, (month || '-01')::date, filed_by, created_by
      into v_owner, v_route, v_when, v_filer, v_creator
      from public.expense_claims where id = p_id and status = 'pending';
  end if;

  if v_owner is null then
    return jsonb_build_object('ok', false, 'reason', 'not_pending');
  end if;
  /* ใบของตัวเองอนุมัติเองไม่ได้ — คนที่ไม่มีแถวในทะเบียนไม่มีใบของตัวเองอยู่แล้ว */
  if v_me is not null and v_owner = v_me then
    return jsonb_build_object('ok', false, 'reason', 'own_request');
  end if;
  /* คนที่ยื่นแทน ตัดสินใบนั้นเองไม่ได้ (รอบที่ 302) — บัญชีที่ไม่ผูกทะเบียนดูจาก created_by */
  if v_filer = v_me or v_creator = auth.uid() then
    return jsonb_build_object('ok', false, 'reason', 'own_filing');
  end if;
  /* ตัดสินได้เฉพาะบทบาทที่ใบประทับถึง (รอบที่ 273 — เดิม hr ตัดสินได้ทุกใบ) */
  if not (v_route = any (v_roles)) then
    return jsonb_build_object('ok', false, 'reason', 'not_approver');
  end if;

  /* วันของใบตกอยู่ในรอบที่ปิดจ่ายไปแล้ว — ตัดสินย้อนหลังไม่ได้
     ล็อกแยกตามกลุ่มจ่ายของเจ้าของใบ (รอบที่ 257) */
  /*
   * ล็อกกั้นเฉพาะ "อนุมัติ" เท่านั้น — ตีกลับได้เสมอ (รายงานปัญหา ME-P01)
   * ของเดิมเช็คทั้งสองทาง ใบที่ตกอยู่ในรอบที่ปิดไปแล้วจึงค้างในคิวตลอดกาล
   * ตัดสินไม่ได้สักทาง ผู้ยื่นก็ดึงกลับเองไม่ได้ · ตีกลับไม่กระทบเงินอยู่แล้ว
   */
  v_lock := public.payroll_lock_for(v_owner);
  if p_ok and v_lock is not null and v_when is not null and v_when <= v_lock then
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
end $$;

CREATE OR REPLACE FUNCTION public.guard_leave_request()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_route text := public.route_of('leave', new.employee_id);
  v_work  int;
  v_h     record;
  v_full  int;
  v_net   int;
  v_probat boolean;
  v_start  date;
  v_ok_at  date;
  v_lock   date;
begin
  if v_route is null then
    raise exception 'no_route' using errcode = 'P0001',
      hint = 'ยังไม่ได้ตั้งสายอนุมัติการลาของตำแหน่งนี้ — แจ้งฝ่ายบุคคล';
  end if;
  new.approver_role := v_route;

  if new.to_date < new.from_date then
    raise exception 'bad_range' using errcode = 'P0001', hint = 'วันสิ้นสุดอยู่ก่อนวันเริ่ม';
  end if;

  /*
   * ยื่นใบของช่วงที่ปิดรอบเงินเดือนไปแล้วไม่ได้ (รายงานปัญหา ME-P01)
   * ของเดิมยื่นได้ แต่ decide_request กั้นด้วยวันเริ่มลา ใบจึงค้างในคิวอนุมัติตลอดกาล
   * เช็คเฉพาะตอนยื่นใบใหม่ ใบเก่าที่แก้สถานะยังเดินต่อได้
   */
  if TG_OP = 'INSERT' then
    v_lock := public.payroll_lock_for(new.employee_id);
    if v_lock is not null and new.from_date <= v_lock then
      raise exception 'period_closed' using errcode = 'P0001',
        hint = 'ช่วงวันที่เลือกอยู่ในรอบเงินเดือนที่ปิดจ่ายไปแล้ว (ถึงวันที่ '
               || to_char(v_lock, 'DD/MM/') || (extract(year from v_lock)::int + 543)::text
               || ') ยื่นย้อนหลังไม่ได้';
    end if;
  end if;

  select count(*) into v_work from public.workdays_in(new.from_date, new.to_date);
  if v_work = 0 then
    raise exception 'no_workday' using errcode = 'P0001',
      hint = 'ช่วงที่เลือกไม่มีวันทำงาน (เสาร์อาทิตย์หรือวันหยุดบริษัท)';
  end if;

  /* ครึ่งวันและลาด่วนรายชั่วโมงต้องเป็นวันเดียว */
  if (new.half is not null or (new.start_min is not null and new.end_min is not null))
     and new.from_date <> new.to_date then
    raise exception 'bad_range' using errcode = 'P0001',
      hint = 'ลาครึ่งวันหรือลาเป็นชั่วโมงต้องอยู่ในวันเดียว';
  end if;

  select * into v_h from public.hours_of(
    coalesce((select e.position from public.employees e where e.id = new.employee_id), '*'));
  v_full := greatest(1, (v_h.end_min - v_h.start_min) - (v_h.lunch_to - v_h.lunch_from));

  if new.half is not null then
    /* ครึ่งวันคิดครึ่งวันเสมอ ไม่ว่าจะเช้าหรือบ่าย */
    new.days := 0.5;
  elsif new.start_min is not null and new.end_min is not null then
    /* ลาด่วนเป็นชั่วโมง — หักช่วงพักเที่ยงที่คาบเกี่ยวออกก่อน */
    v_net := greatest(0, (new.end_min - new.start_min)
             - greatest(0, least(new.end_min, v_h.lunch_to) - greatest(new.start_min, v_h.lunch_from)));
    new.days := round((v_net::numeric / v_full), 2);
    if new.days <= 0 then
      raise exception 'bad_days' using errcode = 'P0001', hint = 'ช่วงเวลาที่ลาสั้นเกินไป';
    end if;
    new.hours := round(v_net::numeric / 60, 2);
  else
    new.days := v_work;
  end if;

  /*
   * ประเภทที่เริ่มมีสิทธิ์หลังผ่านทดลองงาน (leave_types.from_probat — พักร้อน)
   * ต้องกันตั้งแต่ "วันที่ลา" ไม่ใช่แค่ตอนนับสิทธิ์ของปี (#53 ข้อ 6 · เจ้าของสั่ง 11 ธ.ค. 2569)
   * เดิม leave_quota ให้สิทธิ์เต็มหกวันทั้งปีที่พ้นทดลองงาน จึงลาล่วงหน้าตอนยังทดลองงานได้
   */
  select t.from_probat into v_probat from public.leave_types t where t.code = new.leave_type;
  if coalesce(v_probat, false) then
    select e.started_at into v_start from public.employees e where e.id = new.employee_id;
    if v_start is not null then
      v_ok_at := v_start + (public.probation_months() || ' months')::interval;
      if new.from_date < v_ok_at then
        raise exception 'before_probation' using errcode = 'P0001',
          hint = 'ประเภทนี้เริ่มใช้สิทธิ์ได้ตั้งแต่วันที่ ' || to_char(v_ok_at, 'DD/MM/')
                 || (extract(year from v_ok_at)::int + 543)::text || ' (วันพ้นทดลองงาน)';
      end if;
    end if;
  end if;

  perform pg_advisory_xact_lock(hashtext('leave:' || new.employee_id::text));

  /* ช่วงวันซ้อนกับใบที่ยังรอหรืออนุมัติแล้ว
     ลาครึ่งวันเช้ากับครึ่งวันบ่ายของวันเดียวกันไม่ถือว่าซ้อน */
  if exists (
    select 1 from public.leave_requests l
     where l.employee_id = new.employee_id
       and l.id is distinct from new.id
       and l.status in ('pending', 'approved')
       and l.from_date <= new.to_date
       and l.to_date >= new.from_date
       and (l.half is null or new.half is null or l.half = new.half)
  ) then
    raise exception 'leave_overlap' using errcode = 'P0001',
      hint = 'มีใบลาของช่วงวันนี้อยู่แล้ว';
  end if;
  return new;
end $function$;

comment on function public.guard_leave_request() is
  'ด่านใบลา — ยื่นของช่วงที่ปิดรอบแล้วไม่ได้ (รายงานปัญหา ME-P01)';

create or replace function public.guard_ot_request()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_route text := public.route_of('ot', new.employee_id);
  /* เลิกก่อนเริ่ม = งานข้ามเที่ยงคืน บวกไปอีกวัน · เลิกเท่ากับเริ่ม = ไม่มีช่วงเวลา (ไม่ใช่ 24 ชม.) */
  v_end   int  := case when new.end_min < new.start_min then new.end_min + 1440 else new.end_min end;
  v_max   numeric := public.pay_num(array['rates', 'otMaxHours'], 12);
  /* ช่วงเวลาที่กรอก (ยังไม่หักพัก) — ใช้จับเวลาสลับกัน */
  v_span  numeric := round((v_end - new.start_min)::numeric / 60, 2);
  v_hours numeric(5,2);
  v_lock  date;
begin
  if v_route is null then
    raise exception 'no_route' using errcode = 'P0001',
      hint = 'ยังไม่ได้ตั้งสายอนุมัติโอทีของตำแหน่งนี้ — แจ้งฝ่ายบุคคล';
  end if;
  new.approver_role := v_route;

  /* ยื่นโอทีของวันที่ปิดรอบเงินเดือนไปแล้วไม่ได้ — ใบจะค้างในคิว (รายงานปัญหา ME-P01) */
  if TG_OP = 'INSERT' then
    v_lock := public.payroll_lock_for(new.employee_id);
    if v_lock is not null and new.work_date <= v_lock then
      raise exception 'period_closed' using errcode = 'P0001',
        hint = 'วันที่ทำโอทีอยู่ในรอบเงินเดือนที่ปิดจ่ายไปแล้ว (ถึงวันที่ '
               || to_char(v_lock, 'DD/MM/') || (extract(year from v_lock)::int + 543)::text
               || ') ยื่นย้อนหลังไม่ได้';
    end if;
  end if;

  /* ชั่วโมงคิดจากช่วงเวลาที่กรอกหักเวลาพัก ไม่ใช่ตัวเลขที่หน้าจอส่งมา (รอบที่ 302) */
  v_hours := public.ot_net_hours(
    (select e.position from public.employees e where e.id = new.employee_id),
    new.start_min, v_end);
  if v_span <= 0 or v_hours <= 0 then
    raise exception 'bad_hours' using errcode = 'P0001',
      hint = 'ช่วงเวลาที่ขอโอทีไม่ถูกต้อง หรืออยู่ในเวลาพักทั้งหมด';
  end if;
  /*
   * เพดานใหม่ (รอบที่ 278) — กันการพิมพ์เวลาสลับกันจนกลายเป็นกะข้ามคืนยาว ๆ
   * ใบที่ยาวเกินเพดานบอกเหตุผลไปตรง ๆ ว่าน่าจะสลับเวลากัน
   */
  if v_span > greatest(1, least(24, v_max)) then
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
end $$;

CREATE OR REPLACE FUNCTION public.file_claim(p_month text, p_plate text DEFAULT ''::text, p_fuel jsonb DEFAULT '[]'::jsonb, p_other jsonb DEFAULT '[]'::jsonb, p_income jsonb DEFAULT '[]'::jsonb, p_vehicle text DEFAULT 'car'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  /* ประเภทรถที่รับได้มีสองค่า ค่าอื่นถือเป็นรถยนต์ ไม่ปฏิเสธใบทิ้ง */
  v_veh text := case when p_vehicle = 'bike' then 'bike' else 'car' end;
  v_me    uuid := public.my_employee_id();
  v_route text;
  v_id    uuid;
  v_now   text;
  v_lock  date;
begin
  if v_me is null then
    return jsonb_build_object('ok', false, 'reason', 'no_account');
  end if;
  /* security definer ข้ามกติกาแถว สิทธิ์ยื่นจึงต้องเช็คเอง (รอบที่ 302) */
  if not public.may_file('expense', v_me) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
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

  /* ยื่นใบเบิกของเดือนที่ปิดรอบเงินเดือนไปแล้วไม่ได้ — ใบจะค้างในคิว (รายงานปัญหา ME-P01)
     decide_request เช็คใบเบิกด้วยวันที่ 1 ของเดือน จึงใช้วันเดียวกันกั้นตั้งแต่ตอนยื่น */
  v_lock := public.payroll_lock_for(v_me);
  if v_lock is not null and (p_month || '-01')::date <= v_lock then
    return jsonb_build_object('ok', false, 'reason', 'period_closed', 'locked_until', v_lock);
  end if;

  /* สายเดียวกับใบลาและโอที — สายรายตำแหน่งงานมาก่อน (รอบที่ 151) */
  v_route := public.route_of('expense', v_me);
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
    insert into public.expense_claims (employee_id, month, status, plate, vehicle, approver_role, filed_by)
    values (v_me, p_month, 'draft', coalesce(p_plate, ''), v_veh, v_route, v_me)
    returning id into v_id;
  else
    update public.expense_claims
       set plate = coalesce(p_plate, ''), vehicle = v_veh, approver_role = v_route,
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
end $function$;

/*
 * วันปิดรอบของ "ตัวเอง" — หน้าจอต้องรู้ก่อนเปิดกล่องยื่น จะได้ไม่ให้เลือกวันที่ยื่นไม่ได้
 * พนักงานอ่านตาราง payruns ไม่ได้ (เป็นข้อมูลเงินเดือนทั้งบริษัท) จึงเปิดเป็นฟังก์ชันตัวเดียว
 * ที่คืนแค่วันที่ ไม่มีตัวเงินติดมา (รายงานปัญหา ME-P01)
 */
create or replace function public.my_pay_lock() returns date
language sql stable security definer set search_path = ''
as $$ select public.payroll_lock_for(public.my_employee_id()) $$;

comment on function public.my_pay_lock() is
  'วันสุดท้ายของรอบเงินเดือนที่ปิดแล้วของกลุ่มจ่ายของตัวเอง (รายงานปัญหา ME-P01)';

revoke all on function public.my_pay_lock() from public, anon;
grant execute on function public.my_pay_lock() to authenticated;

commit;

notify pgrst, 'reload schema';
