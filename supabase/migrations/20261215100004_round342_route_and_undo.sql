-- ─── ผู้อนุมัติของใบที่ยื่นซ้ำ · ไฟล์แนบของโอที · ล้างร่องรอยการย้อน (รอบที่ 342) ──
/*
 * รายงานปัญหา APV-P02 · APV-P05 · APV-P13 · APV-P19
 *
 *   APV-P02 file_claim คิดผู้อนุมัติจากรายการในใบทุกครั้ง ไม่ใช่เฉพาะใบใหม่
 *   APV-P05 att_read เปิดให้ผู้อนุมัติของใบโอทีเห็นรายการไฟล์แนบ (ตัวไฟล์เปิดได้อยู่แล้ว)
 *   APV-P13 decide_request ล้าง undone_at ตอนตัดสินใหม่ กระดิ่งจะได้ไม่ค้าง "ถูกดึงกลับ"
 *   APV-P19 undo_decision ล้างหมายเหตุของการตัดสินที่ถูกย้อน
 *
 * ต่อนิยามของรอบที่ 342 (decide_request · file_claim) · 302 (undo_decision) · 304 (att_read)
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
           decided_by = v_me, decided_by_name = v_who, decided_at = now(), decision_note = v_note,
           undone_at = null, undone_why = ''
     where id = p_id;
  elsif p_kind = 'ot' then
    if p_ok and p_hours is not null and (p_hours <= 0 or p_hours > v_asked) then
      return jsonb_build_object('ok', false, 'reason', 'bad_hours', 'asked', v_asked);
    end if;
    update public.ot_requests
       set status = case when p_ok then 'approved' else 'rejected' end,
           approved_hours = case when p_ok then coalesce(p_hours, v_asked) else null end,
           decided_by = v_me, decided_by_name = v_who, decided_at = now(), decision_note = v_note,
           undone_at = null, undone_why = ''
     where id = p_id;
  else
    update public.expense_claims
       set status = case when p_ok then 'approved' else 'rejected' end,
           decided_by = v_me, decided_by_name = v_who, decided_at = now(), decision_note = v_note,
           undone_at = null, undone_why = ''
     where id = p_id;
  end if;

  insert into public.audit_log (actor, action, target, detail)
  values (auth.uid(), 'decide_' || p_kind, p_id,
          jsonb_build_object('ok', p_ok, 'note', v_note, 'hours', p_hours));

  return jsonb_build_object('ok', true);
end $$;

create or replace function public.undo_decision(p_kind text, p_id uuid, p_why text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_me    uuid := public.my_employee_id();
  v_roles text[] := public.my_roles();
  v_route text;
  v_why   text := coalesce(trim(p_why), '');
  v_paid  text;
  v_when  date;
  v_owner uuid;
  v_filer uuid;
  v_creator uuid;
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
    select approver_role, from_date, employee_id, filed_by, created_by
      into v_route, v_when, v_owner, v_filer, v_creator from public.leave_requests
      where id = p_id and status in ('approved', 'rejected');
  elsif p_kind = 'ot' then
    select approver_role, work_date, employee_id, filed_by, created_by
      into v_route, v_when, v_owner, v_filer, v_creator from public.ot_requests
      where id = p_id and status in ('approved', 'rejected');
  elsif p_kind = 'expense' then
    select approver_role, paid_in, employee_id, (month || '-01')::date, filed_by, created_by
      into v_route, v_paid, v_owner, v_when, v_filer, v_creator
      from public.expense_claims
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
  /* ถอนคำตัดสินใบของตัวเองก็ไม่ได้ เช่นเดียวกับตอนตัดสิน (รอบที่ 302) */
  if v_me is not null and v_owner = v_me then
    return jsonb_build_object('ok', false, 'reason', 'own_request');
  end if;
  if not (v_route = any (v_roles)) then
    return jsonb_build_object('ok', false, 'reason', 'not_approver');
  end if;
  if v_filer = v_me or v_creator = auth.uid() then
    return jsonb_build_object('ok', false, 'reason', 'own_filing');
  end if;
  /* ล็อกแยกตามกลุ่มจ่ายของเจ้าของใบ (รอบที่ 257) */
  v_lock := public.payroll_lock_for(v_owner);
  if v_when is not null and v_lock is not null and v_when <= v_lock then
    return jsonb_build_object('ok', false, 'reason', 'period_closed', 'locked_until', v_lock);
  end if;

  if p_kind = 'leave' then
    update public.leave_requests set status = 'pending', decided_by = null, decided_by_name = '',
           decided_at = null, decision_note = '',
           undone_at = now(), undone_why = v_why where id = p_id;
  elsif p_kind = 'ot' then
    /* ล้างหมายเหตุของการตัดสินที่ถูกย้อนด้วย ไม่งั้นค้างอยู่บนใบที่กลับมารออนุมัติ
       (รายงานปัญหา APV-P19 — ประวัติยังอยู่ใน audit_log) */
    update public.ot_requests set status = 'pending', approved_hours = null, decided_by = null,
           decided_by_name = '', decided_at = null, decision_note = '',
           undone_at = now(), undone_why = v_why where id = p_id;
  else
    update public.expense_claims set status = 'pending', decided_by = null, decided_by_name = '',
           decided_at = null, decision_note = '',
           undone_at = now(), undone_why = v_why where id = p_id;
  end if;

  insert into public.audit_log (actor, action, target, detail)
  values (auth.uid(), 'undo_' || p_kind, p_id, jsonb_build_object('why', v_why));

  /* ใครกดย้อนเก็บไว้ที่ audit_log — ช่องผู้ตัดสินในใบถูกล้างไปแล้ว */
  return jsonb_build_object('ok', true);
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

  /*
   * คิดผู้อนุมัติจากรายการในใบทุกครั้ง ก่อนเปลี่ยนเป็น pending (รายงานปัญหา APV-P02)
   *
   * ทริกเกอร์ claim_rows_route คิดสายใหม่เฉพาะใบที่สถานะเป็น draft ใบที่ถูกตีกลับแล้ว
   * ยื่นใหม่ยังเป็นแถวเดิมสถานะ rejected จึงข้ามไป ใบที่มีค่าใช้จ่ายซึ่งต้องขึ้นผู้บริหาร
   * เลยกลับไปหา GM ทั้งที่หน้าจอขึ้นกรอบฟ้าว่าทั้งใบส่งถึงผู้บริหาร
   */
  /* เลขที่ใบออกตอนนี้ (trigger claim_no) ใบที่มีเลขแล้วใช้เลขเดิม */
  update public.expense_claims
     set status = 'pending', submitted_at = now(),
         approver_role = public.claim_route(v_id, v_route)
   where id = v_id;

  insert into public.audit_log (actor, action, target, detail)
  values (auth.uid(), 'file_expense', v_id, jsonb_build_object('month', p_month));

  select no into v_now from public.expense_claims where id = v_id;
  return jsonb_build_object('ok', true, 'id', v_id, 'no', v_now);
end $function$;

/* ── ไฟล์แนบของใบโอที: ผู้อนุมัติต้องเห็นรายการไฟล์ (รายงานปัญหา APV-P05) ── */
drop policy if exists att_read on public.attachments;
create policy att_read on public.attachments for select to authenticated
using (
  public.has_role('hr')
  or uploaded_by = public.my_employee_id()
  or (owner_kind = 'employee' and owner_id = public.my_employee_id())
  or (owner_kind = 'leave' and exists (select 1 from public.leave_requests r where r.id = owner_id))
  /* ตารางคำขอมีกติกาแถวของตัวเองอยู่แล้ว เห็นใบไหนก็เห็นรายการไฟล์ของใบนั้น */
  or (owner_kind = 'ot' and exists (select 1 from public.ot_requests o where o.id = owner_id))
  or (owner_kind = 'expense' and exists (select 1 from public.expense_claims c where c.id = owner_id))
  or (owner_kind = 'project' and (public.can_see_project(owner_id) or public.review_file_visible(path)))
  or (owner_kind = 'lead' and public.can_see_sales())
  or (owner_kind = 'template' and public.can_see_sales())
  or (owner_kind = 'presales' and public.can_see_sales())
  /* เอกสารบริษัทที่แนบไปกับใบเสนอราคา — คนออกใบต้องเห็น (รอบที่ 231) */
  or (owner_kind = 'issuer' and (public.can_see_sales() or public.has_role('ceo')))
);

commit;

notify pgrst, 'reload schema';
