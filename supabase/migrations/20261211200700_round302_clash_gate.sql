-- ─── ด่านลาชนตอกบัตรต้องทำงานตั้งแต่ปิดรอบครั้งแรก (รอบที่ 302 · #56) ──
/*
 * 1. ทริกเกอร์เป็น before update อย่างเดียว แต่ close_period สร้างแถวด้วย INSERT
 *    การปิดครั้งแรกจึงไม่ผ่านด่าน
 * 2. นับตามเดือนปฏิทิน ไม่ใช่รอบ (วันถัดจากวันตัดรอบก่อน ถึงวันตัดรอบนี้)
 * 3. พอด่านทำงานจริง ใบลาครึ่งวัน/รายชั่วโมงต้องไม่ถูกนับว่าชน — วันนั้นต้องมาทำงานอีกส่วน
 *    (กติกาเดียวกับ isFullDayLeave ใน src/lib/hr-clash.ts)
 *
 * leave_clash_count / leave_clashes ต่อจากนิยามของรอบที่ 148
 */
begin;

create or replace function public.leave_clash_count(p_from date, p_to date) returns int
language sql stable security definer set search_path = ''
as $$
  select count(*)::int
    from public.leave_requests l
    cross join lateral generate_series(l.from_date, l.to_date, interval '1 day') d
   where l.status = 'approved'
     and l.half is null and coalesce(l.hours, 0) = 0
     and d::date between p_from and p_to
     and exists (select 1 from public.punches p where p.employee_id = l.employee_id and p.work_date = d::date)
     and not exists (select 1 from public.leave_clash_ok k where k.employee_id = l.employee_id and k.on_date = d::date)
$$;

create or replace function public.leave_clashes(p_from date, p_to date)
  returns table (employee_id uuid, emp_no text, emp_name text, on_date date, leave_no text, leave_type text)
language sql stable security definer set search_path = ''
as $$
  select e.id, e.emp_no, trim(e.first_name || ' ' || e.last_name), d::date, l.no, l.leave_type
    from public.leave_requests l
    join public.employees e on e.id = l.employee_id
    cross join lateral generate_series(l.from_date, l.to_date, interval '1 day') d
   where (public.has_role('hr') or public.has_role('ceo'))
     and l.status = 'approved'
     and l.half is null and coalesce(l.hours, 0) = 0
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
$$;

create or replace function public.period_clash_guard() returns trigger
language plpgsql set search_path = ''
as $$
declare
  v_to   date;
  v_left int;
begin
  if not new.closed then
    return new;
  end if;
  if tg_op = 'UPDATE' then
    if old.closed then
      return new;
    end if;
  end if;
  v_to := public.cycle_to(new.month);
  v_left := public.leave_clash_count((v_to - interval '1 month' + interval '1 day')::date, v_to);
  if v_left > 0 then
    raise exception 'ยังมีวันลาที่มีตอกบัตรและยังไม่ได้ยืนยันอีก % วัน ปิดรอบเวลาไม่ได้', v_left
      using errcode = 'check_violation';
  end if;
  return new;
end $$;

drop trigger if exists pay_periods_clash_guard on public.pay_periods;
create trigger pay_periods_clash_guard before insert or update on public.pay_periods
  for each row execute function public.period_clash_guard();

commit;

notify pgrst, 'reload schema';
