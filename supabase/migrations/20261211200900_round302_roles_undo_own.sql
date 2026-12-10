-- ─── my_roles เช็คสถานะพนักงาน และถอนคำตัดสินใบตัวเองไม่ได้ (รอบที่ 302 · #60 ข้อ 4–5) ─
/*
 * 4. has_role เช็คว่าพนักงานยัง active แต่ my_roles ไม่เช็ค — คนพ้นสภาพที่บัญชียังเปิดอยู่
 *    จึงยังอนุมัติได้ และ my_employee_id() ที่เป็นค่าว่างทำให้ด่าน "ใบของตัวเอง" ถูกข้าม
 *    เงื่อนไขชุดเดียวกับ has_role (บัญชีที่ไม่ผูกทะเบียนยังใช้ได้)
 * 5. undo_decision ไม่มีด่านใบของตัวเอง บัญชีหลายบทบาทจึงถอนผลของตัวเองได้
 *
 * ต่อ undo_decision จากนิยามของ 20261211200300
 */
begin;

create or replace function public.my_roles()
returns text[]
language sql stable security definer set search_path = ''
as $$
  select coalesce(a.roles, '{}')
    from public.user_accounts a
    left join public.employees e on e.id = a.employee_id
   where a.user_id = auth.uid()
     and a.status = 'active'
     and (a.employee_id is null or e.status = 'active')
$$;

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
end $$;

commit;

notify pgrst, 'reload schema';
