-- ─── ฝ่ายบุคคลทำรายการให้ตัวเองไม่ได้ (รอบที่ 302 · #30) ──────────────
/*
 * ของเดิมทุกจุดเช็คแค่ has_role('hr') ฝ่ายบุคคลจึงบันทึกลาที่อนุมัติแล้ว เติมตอกบัตร
 * แก้นาทีมาสาย และเพิ่มสิทธิ์ลาให้ตัวเองได้ โดยไม่ผ่านสายอนุมัติเลย
 *
 * กติกาใหม่ (ใช้ทั้งฟังก์ชันและกติกาแถว)
 *   - ฝ่ายบุคคลทำให้คนอื่นได้ ทำให้ตัวเองไม่ได้
 *   - ผู้บริหารทำแทนได้เฉพาะแฟ้มของคนฝ่ายบุคคล (สิทธิ์ไม่ขยายไปถึงคนอื่น)
 * และ time_edits / leave_entitlements ลง audit_log ทุกครั้งที่เพิ่ม แก้ ลบ
 */
begin;

create or replace function public.hr_may_edit(p_employee uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select p_employee is distinct from public.my_employee_id()
     and (public.has_role('hr')
          or (public.has_role('ceo')
              and exists (select 1 from public.user_accounts a
                           where a.employee_id = p_employee and 'hr' = any (a.roles))))
$$;

revoke all on function public.hr_may_edit(uuid) from public, anon;
grant execute on function public.hr_may_edit(uuid) to authenticated, service_role;

drop policy if exists edits_write on public.time_edits;
create policy edits_write on public.time_edits for all to authenticated
  using (public.hr_may_edit(employee_id))
  with check (public.hr_may_edit(employee_id));

drop policy if exists ent_write on public.leave_entitlements;
create policy ent_write on public.leave_entitlements for all to authenticated
  using (public.hr_may_edit(employee_id))
  with check (public.hr_may_edit(employee_id));

create or replace function public.audit_hr_row() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.audit_log (actor, action, target, detail)
  values (auth.uid(), tg_table_name || '_' || lower(tg_op),
          coalesce(new.employee_id, old.employee_id),
          jsonb_build_object('old', to_jsonb(old), 'new', to_jsonb(new)));
  return coalesce(new, old);
end $$;

revoke all on function public.audit_hr_row() from public, anon, authenticated;

drop trigger if exists time_edits_audit on public.time_edits;
create trigger time_edits_audit after insert or update or delete on public.time_edits
  for each row execute function public.audit_hr_row();

drop trigger if exists leave_entitlements_audit on public.leave_entitlements;
create trigger leave_entitlements_audit after insert or update or delete on public.leave_entitlements
  for each row execute function public.audit_hr_row();

-- ต่อจากนิยามของรอบที่ 203 (ลำดับเข้า-ออกของวัน)
create or replace function public.hr_add_punch(p_employee uuid, p_type text, p_at timestamp with time zone, p_why text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_me   uuid := public.my_employee_id();
  v_why  text := coalesce(trim(p_why), '');
  v_day  date := (p_at at time zone 'Asia/Bangkok')::date;
  v_last text;
  v_row  public.punches;
begin
  if v_me = p_employee and public.has_role('hr') then
    return jsonb_build_object('ok', false, 'reason', 'own_record');
  end if;
  if not public.hr_may_edit(p_employee) then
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
end $$;

create or replace function public.hr_remove_punch(p_id uuid, p_why text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_why text := coalesce(trim(p_why), '');
  v_row public.punches;
begin
  if not (public.has_role('hr') or public.has_role('ceo')) then
    return jsonb_build_object('ok', false, 'reason', 'not_hr');
  end if;
  if v_why = '' then
    return jsonb_build_object('ok', false, 'reason', 'need_reason');
  end if;

  select * into v_row from public.punches where id = p_id;
  if v_row.id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if v_row.employee_id = public.my_employee_id() then
    return jsonb_build_object('ok', false, 'reason', 'own_record');
  end if;
  if not public.hr_may_edit(v_row.employee_id) then
    return jsonb_build_object('ok', false, 'reason', 'not_hr');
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
end $$;

-- ต่อจากนิยามของรอบที่ 257 (ล็อกตามกลุ่มจ่าย)
create or replace function public.hr_record_leave(p_employee uuid, p_type text, p_from date, p_to date, p_days numeric, p_why text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_me  uuid := public.my_employee_id();
  v_why text := coalesce(trim(p_why), '');
  v_row public.leave_requests;
begin
  if v_me = p_employee and public.has_role('hr') then
    return jsonb_build_object('ok', false, 'reason', 'own_record');
  end if;
  if not public.hr_may_edit(p_employee) then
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
end $$;

commit;

notify pgrst, 'reload schema';
