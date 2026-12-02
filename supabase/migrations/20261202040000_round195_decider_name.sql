/* ═══════════════════════════════════════════════════════════════════
   รอบที่ 195 · ใบที่ตัดสินแล้ว ต้องรู้ว่าใครเป็นคนกด

   เจ้าของสั่ง 2 ธ.ค. 2569 — ผู้บริหารไม่ใช่พนักงาน ต้องไม่โผล่ในลงเวลา ลา
   และเงินเดือน (ยืนยันของเดิมตั้งแต่ 2 พ.ย. 2569) จึงไม่เพิ่มแฟ้มพนักงานให้

   แต่ช่องผู้ตัดสินของใบเก็บเป็นรหัสพนักงาน พอผู้บริหารกดอนุมัติจึงว่างเปล่า
   ใบที่ CEO อนุมัติทุกใบจึงไม่มีชื่อคนเซ็น ต้องไปไล่จากบันทึกการใช้งานเอา

   เพิ่มช่องชื่อผู้ตัดสินเป็นตัวหนังสือ เก็บจากบัญชีที่ล็อกอินอยู่ (my_name)
   ใครกดก็ได้ชื่อนั้น ไม่ว่าจะมีแฟ้มพนักงานหรือไม่ · ของเก่าเติมย้อนหลังจากบันทึกการใช้งาน
   ═══════════════════════════════════════════════════════════════════ */

-- ─── ช่องใหม่: ชื่อคนที่กดอนุมัติ/ตีกลับ ─────────────────────────
alter table public.leave_requests  add column if not exists decided_by_name text not null default '';
alter table public.ot_requests     add column if not exists decided_by_name text not null default '';
alter table public.expense_claims  add column if not exists decided_by_name text not null default '';

comment on column public.leave_requests.decided_by_name is
  'ชื่อคนที่กดตัดสิน — เก็บเป็นตัวหนังสือ เพราะผู้บริหารไม่มีแฟ้มพนักงาน (รอบที่ 195)';
comment on column public.ot_requests.decided_by_name is
  'ชื่อคนที่กดตัดสิน — เก็บเป็นตัวหนังสือ เพราะผู้บริหารไม่มีแฟ้มพนักงาน (รอบที่ 195)';
comment on column public.expense_claims.decided_by_name is
  'ชื่อคนที่กดตัดสิน — เก็บเป็นตัวหนังสือ เพราะผู้บริหารไม่มีแฟ้มพนักงาน (รอบที่ 195)';

-- ─── ชื่อของเจ้าของบัญชีหนึ่ง ๆ (ใช้เติมย้อนหลัง) ───────────────
/** ชื่อที่ควรขึ้นบนเอกสารของบัญชีนี้ — มีแฟ้มพนักงานใช้ชื่อในแฟ้ม ไม่มีก็ใช้ชื่อที่ตั้งไว้ในบัญชี */
create or replace function public.name_of_user(p_user uuid) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce(
           nullif(trim(coalesce(e.first_name, '') || ' ' || coalesce(e.last_name, '')), ''),
           nullif(a.display_name, ''),
           '')
    from public.user_accounts a
    left join public.employees e on e.id = a.employee_id
   where a.user_id = p_user
$$;

comment on function public.name_of_user(uuid) is
  'ชื่อที่ควรขึ้นบนเอกสารของบัญชีนั้น (รอบที่ 195)';
revoke all on function public.name_of_user(uuid) from public, anon;
grant execute on function public.name_of_user(uuid) to authenticated;

-- ─── ตอนตัดสิน ให้จดชื่อคนกดไว้ด้วย ─────────────────────────────
create or replace function public.decide_request(
  p_kind text, p_id uuid, p_ok boolean, p_note text default '', p_hours numeric default null
) returns jsonb
language plpgsql security definer set search_path = '' as $function$
declare
  v_me    uuid := public.my_employee_id();
  v_who   text := public.my_name();
  v_roles text[] := public.my_roles();
  v_route text;
  v_owner uuid;
  v_asked numeric;
  v_note  text := coalesce(trim(p_note), '');
  v_when  date;
  v_lock  date := public.payroll_locked_until();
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

  /* วันของใบตกอยู่ในรอบที่ปิดจ่ายไปแล้ว — ตัดสินย้อนหลังไม่ได้ */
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

-- ─── กดย้อนการตัดสิน ชื่อคนตัดสินต้องหายไปด้วย ──────────────────
create or replace function public.clear_decider_name() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'pending' then
    new.decided_by_name := '';
  end if;
  return new;
end $$;

comment on function public.clear_decider_name() is
  'ใบกลับไปรออนุมัติ = ล้างชื่อผู้ตัดสินทิ้ง (รอบที่ 195)';

drop trigger if exists leave_requests_clear_decider on public.leave_requests;
create trigger leave_requests_clear_decider before update on public.leave_requests
  for each row execute function public.clear_decider_name();

drop trigger if exists ot_requests_clear_decider on public.ot_requests;
create trigger ot_requests_clear_decider before update on public.ot_requests
  for each row execute function public.clear_decider_name();

drop trigger if exists expense_claims_clear_decider on public.expense_claims;
create trigger expense_claims_clear_decider before update on public.expense_claims
  for each row execute function public.clear_decider_name();

-- ─── เติมชื่อย้อนหลังให้ใบเก่า ───────────────────────────────────
/*
 * ลำดับการหาชื่อ
 *   1) ใบที่มีรหัสพนักงานผู้ตัดสินอยู่แล้ว — เอาชื่อจากทะเบียน
 *   2) ใบที่ไม่มี (ผู้บริหารกด) — ดูจากบันทึกการใช้งานว่าใครกดตัดสินใบนี้ครั้งล่าสุด
 */
update public.leave_requests r
   set decided_by_name = trim(coalesce(e.first_name, '') || ' ' || coalesce(e.last_name, ''))
  from public.employees e
 where e.id = r.decided_by and r.decided_by_name = '' and r.status in ('approved', 'rejected');

update public.ot_requests r
   set decided_by_name = trim(coalesce(e.first_name, '') || ' ' || coalesce(e.last_name, ''))
  from public.employees e
 where e.id = r.decided_by and r.decided_by_name = '' and r.status in ('approved', 'rejected');

update public.expense_claims r
   set decided_by_name = trim(coalesce(e.first_name, '') || ' ' || coalesce(e.last_name, ''))
  from public.employees e
 where e.id = r.decided_by and r.decided_by_name = '' and r.status in ('approved', 'rejected');

update public.leave_requests r
   set decided_by_name = public.name_of_user(l.actor)
  from (select distinct on (target) target, actor from public.audit_log
         where action = 'decide_leave' and target is not null order by target, at desc) l
 where l.target = r.id and r.decided_by_name = '' and r.status in ('approved', 'rejected');

update public.ot_requests r
   set decided_by_name = public.name_of_user(l.actor)
  from (select distinct on (target) target, actor from public.audit_log
         where action = 'decide_ot' and target is not null order by target, at desc) l
 where l.target = r.id and r.decided_by_name = '' and r.status in ('approved', 'rejected');

update public.expense_claims r
   set decided_by_name = public.name_of_user(l.actor)
  from (select distinct on (target) target, actor from public.audit_log
         where action = 'decide_expense' and target is not null order by target, at desc) l
 where l.target = r.id and r.decided_by_name = '' and r.status in ('approved', 'rejected');
