/* ═══════════════════════════════════════════════════════════════════
   รอบที่ 199 · ปิดรอบแล้วต้องล็อกจริงทุกทาง และปิดก่อนถึงวันตัดรอบไม่ได้

   รายงานปัญหา ERP MAZ ข้อ ATT-P07

   การล็อกของฐานข้อมูลเป็นค่าเดียวของทั้งบริษัท (payroll_locked_until ไม่แยกกลุ่ม)
   แต่ยังมีทางเขียนที่ไม่ผ่านด่านนั้นเลย
     - ผลตรวจรายวันของฝ่ายบุคคล (time_reviews: มาทำงานจริง / ขาดงาน)
     - การแก้นาทีมาสาย (time_edits)
   ทั้งสองอย่างมีผลกับเงินเดือนโดยตรง จึงต้องล็อกเหมือนการเติมเวลา

   และ close_period ปิดรอบของเดือนที่ยังไม่ถึงวันตัดรอบได้ ทั้งที่ข้อมูลยังไม่ครบเดือน
   ═══════════════════════════════════════════════════════════════════ */

-- ─── ด่านของผลตรวจรายวันและการแก้นาที ───────────────────────────
create or replace function public.guard_period_lock() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_lock date := public.payroll_locked_until();
begin
  if v_lock is not null and new.on_date <= v_lock then
    raise exception 'period_closed' using errcode = 'P0001',
      hint = 'วันนี้อยู่ในรอบเวลาที่ปิดจ่ายไปแล้ว แก้ย้อนหลังไม่ได้';
  end if;
  return new;
end $$;

comment on function public.guard_period_lock() is
  'รอบที่ปิดจ่ายแล้วห้ามแก้ผลตรวจหรือนาทีมาสายย้อนหลัง (รอบที่ 199)';

drop trigger if exists time_reviews_period_lock on public.time_reviews;
create trigger time_reviews_period_lock before insert or update on public.time_reviews
  for each row execute function public.guard_period_lock();

drop trigger if exists time_edits_period_lock on public.time_edits;
create trigger time_edits_period_lock before insert or update on public.time_edits
  for each row execute function public.guard_period_lock();

-- ─── ปิดรอบก่อนถึงวันตัดรอบไม่ได้ ───────────────────────────────
create or replace function public.close_period(p_month text, p_group text, p_sum jsonb)
returns jsonb
language plpgsql security definer set search_path = '' as $function$
declare
  v_me  uuid := public.my_employee_id();
  v_end date := public.cycle_to(p_month);
begin
  if not public.has_role('hr') then
    return jsonb_build_object('ok', false, 'reason', 'not_hr');
  end if;
  if exists (select 1 from public.pay_periods where month = p_month and pay_group = p_group and closed) then
    return jsonb_build_object('ok', false, 'reason', 'already_closed');
  end if;
  /* ยังไม่ถึงวันตัดรอบ = ข้อมูลยังไม่ครบเดือน ปิดไปก็ต้องมาแก้ทีหลังซึ่งทำไม่ได้แล้ว */
  if v_end > (now() at time zone 'Asia/Bangkok')::date then
    return jsonb_build_object('ok', false, 'reason', 'not_due', 'cycle_to', v_end);
  end if;

  insert into public.pay_periods (month, pay_group, closed, closed_at, closed_by)
  values (p_month, p_group, true, now(), v_me)
  on conflict (month, pay_group) do update
    set closed = true, closed_at = now(), closed_by = v_me;

  insert into public.audit_log (actor, action, detail)
  values (auth.uid(), 'close_period', jsonb_build_object('month', p_month, 'group', p_group));
  return jsonb_build_object('ok', true);
end $function$;
