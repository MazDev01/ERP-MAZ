-- ─── คนที่ยื่นแทน ตัดสินใบนั้นเองไม่ได้ (รอบที่ 302 · #36) ───────────
/*
 * pm/gm/hr ยื่นแทนพนักงานที่ยังไม่มีบัญชีได้ (can_file_for) แล้วอนุมัติใบนั้นเองได้ต่อ
 * เพราะ decide_request เช็คแค่ว่าไม่ใช่ "ใบของตัวเอง" ไม่เช็คว่าใครยื่น
 *
 * filed_by เดิมเป็นค่าที่หน้าเว็บส่งมา เว้นว่างหรือใส่ชื่อคนอื่นก็หลบได้
 * จึงให้ฐานข้อมูลประทับเอง และเก็บ created_by ไว้สำหรับบัญชีที่ไม่ผูกทะเบียนพนักงาน
 *
 * ต่อจาก decide_request / undo_decision ของ 20261211200200
 */
begin;

alter table public.expense_claims add column if not exists created_by uuid;

/*
 * ต้องเป็น security invoker — current_user จึงบอกได้ว่ามาจากหน้าเว็บตรง ๆ (authenticated)
 * หรือมาจากฟังก์ชันของระบบ (file_claim, hr_record_leave) ซึ่งประทับค่าเองอยู่แล้ว
 */
create or replace function public.stamp_filer() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if current_user in ('authenticated', 'anon') then
    new.filed_by := public.my_employee_id();
    new.created_by := auth.uid();
  end if;
  return new;
end $$;

revoke all on function public.stamp_filer() from public, anon, authenticated;

drop trigger if exists leave_stamp_filer on public.leave_requests;
create trigger leave_stamp_filer before insert on public.leave_requests
  for each row execute function public.stamp_filer();

drop trigger if exists ot_stamp_filer on public.ot_requests;
create trigger ot_stamp_filer before insert on public.ot_requests
  for each row execute function public.stamp_filer();

drop trigger if exists claim_stamp_filer on public.expense_claims;
create trigger claim_stamp_filer before insert on public.expense_claims
  for each row execute function public.stamp_filer();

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
