/*
 * รอบที่ 300 — ด่านข้ามปี
 *
 * ที่มา: รอบสำรวจที่ 300 เจอสี่เรื่องตอนซ้อมข้ามปี 2569 → 2570
 *
 *   1. ค่าตั้งค่า "ยกยอดลาพักร้อน" (rates.vacationCarryMax) และ "วันเริ่มรอบปีการลา"
 *      (rates.leaveYearStart) หน้าเว็บคิดให้แล้ว (leave-store.ts) แต่ฝั่งฐานข้อมูล
 *      ไม่มีฟังก์ชันไหนอ่านเลย ตัวเลขบนจอกับที่หักเงินเดือนจึงคนละอย่าง
 *   2. ใบลาที่คร่อมปี (30 ธ.ค. – 2 ม.ค.) ถูกหักจากสิทธิ์ปีของวันเริ่มลาทั้งใบ
 *      วันที่ตกปีใหม่ต้องหักจากสิทธิ์ปีใหม่
 *   3. ไม่มีวันหยุดของปีหน้าในระบบ = 1 ม.ค. กลายเป็นวันทำการ โอทีวันนั้นคิด ×1.5 แทน ×3
 *      ต้องมีด่านกันลืมที่ดังทุกวันตั้งแต่ 1 ธ.ค.
 *   4. งาน pg_cron บนระบบจริงมีสี่งาน แต่ใน migration มีแค่สอง สร้างระบบใหม่จาก
 *      repository แล้วเตือนตอกบัตรหายไปเงียบ ๆ
 *
 * และรวมเพดานประกันสังคมให้เหลือแหล่งเดียว (ตาราง ss_wage_bands) — หน้า /admin/rates
 * แก้ผ่าน ss_bands_set() ไม่เก็บใน rates.ssCeiling อีก
 */

/* ───────────────────────── รอบปีการลา ───────────────────────── */

/* วันเริ่มรอบปีการลาจากค่าตั้งค่า รูปแบบ MM-DD — ค่าตั้งต้น 1 ม.ค. */
create or replace function public.leave_year_start()
returns text language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select case when s.data -> 'rates' ->> 'leaveYearStart' ~ '^\d{2}-\d{2}$'
                 then s.data -> 'rates' ->> 'leaveYearStart' end
       from public.system_settings s limit 1),
    '01-01')
$$;

/* วันแรกของรอบปี พ.ศ. นั้น */
create or replace function public.leave_year_from(p_year_be int)
returns date language sql stable security definer set search_path = '' as $$
  select make_date(p_year_be - 543,
                   split_part(public.leave_year_start(), '-', 1)::int,
                   split_part(public.leave_year_start(), '-', 2)::int)
$$;

/* วันสุดท้ายของรอบปี พ.ศ. นั้น */
create or replace function public.leave_year_to(p_year_be int)
returns date language sql stable security definer set search_path = '' as $$
  select (public.leave_year_from(p_year_be + 1) - 1)::date
$$;

/* วันนั้นตกอยู่ในรอบปี พ.ศ. ไหน */
create or replace function public.leave_year_of(p_date date)
returns int language sql stable security definer set search_path = '' as $$
  select extract(year from p_date)::int + 543
         - case when to_char(p_date, 'MM-DD') >= public.leave_year_start() then 0 else 1 end
$$;

/* เพดานวันลาพักร้อนที่ยกข้ามปีได้ — 0 = ไม่ยกยอด หมดสิ้นรอบปี */
create or replace function public.leave_carry_max()
returns numeric language sql stable security definer set search_path = '' as $$
  select coalesce((select (s.data -> 'rates' ->> 'vacationCarryMax')::numeric
                     from public.system_settings s limit 1), 0)
$$;

/*
 * จำนวนวันของใบลาหนึ่งใบที่ตกอยู่ในช่วงวันที่กำหนด
 *
 * ลาไม่เต็มวัน (ครึ่งวัน/เป็นชั่วโมง) ยึดวันเริ่มลาเป็นวันเดียว
 * ลาเต็มวันนับวันทำการที่ทับกับช่วงนั้น ชุดเดียวกับที่ทริกเกอร์ใช้ตอนคิด days
 */
create or replace function public.leave_days_in(
  p_from date, p_to date, p_days numeric, p_win_from date, p_win_to date)
returns numeric language sql stable security definer set search_path = '' as $$
  select case
    when p_days is null or p_days <= 0 then 0
    when p_days < 1 then
      case when p_from between p_win_from and p_win_to then p_days else 0 end
    when p_from >= p_win_from and p_to <= p_win_to then p_days
    else coalesce((select count(*)::numeric
                     from public.workdays_in(greatest(p_from, p_win_from),
                                             least(p_to, p_win_to)) d), 0)
  end
$$;

/* ───────────────────────── สิทธิ์วันลา ───────────────────────── */

/*
 * สิทธิ์ตั้งต้นของรอบปีนั้น ยังไม่รวมวันที่ยกมาจากปีก่อน
 * (ของเดิมคือตัว leave_quota ทั้งก้อน — แยกออกมาเพื่อให้คิดยกยอดได้โดยไม่วนซ้ำ)
 */
create or replace function public.leave_quota_base(p_employee uuid, p_type text, p_year_be int)
returns numeric language plpgsql stable security definer set search_path = '' as $$
declare
  v_t      record;
  v_own    numeric;
  v_start  date;
  v_ok_at  date;
  v_end    date := public.leave_year_to(p_year_be);
  v_years  int;
  v_days   numeric;
begin
  select * into v_t from public.leave_types where code = p_type;
  if v_t.code is null then
    return null;
  end if;

  select days into v_own from public.leave_entitlements
   where employee_id = p_employee and leave_type = p_type and year_be = p_year_be;
  if v_own is not null then
    return v_own;
  end if;

  v_days := coalesce(v_t.default_days, 0);
  select started_at into v_start from public.employees where id = p_employee;
  if v_start is null then
    return v_days;
  end if;

  /* วันที่พ้นทดลองงาน = วันเริ่มงาน + เดือนทดลองงาน */
  v_ok_at := v_start + (public.probation_months() || ' months')::interval;
  if v_t.from_probat and v_ok_at > v_end then
    return 0;
  end if;

  if coalesce(v_t.per_year, 0) > 0 then
    /* อายุงานครบปีที่เท่าไรเมื่อสิ้นรอบปีนั้น — ปีแรกได้วันตั้งต้น */
    v_years := greatest(0, floor((v_end - coalesce(v_ok_at, v_start))::numeric / 365.25)::int);
    v_days := v_days + v_years * v_t.per_year;
    if v_t.max_days is not null then
      v_days := least(v_days, v_t.max_days);
    end if;
  end if;
  return v_days;
end $$;

/*
 * วันลาพักร้อนที่ยกมาจากรอบปีก่อน — ส่วนที่ปีก่อนยังไม่ได้ใช้ ไม่เกินเพดานที่ตั้งไว้
 * กติกาเดียวกับหน้าเว็บ (carriedDays ใน leave-store.ts)
 *   คิดจากสิทธิ์ตั้งต้นของปีก่อนเท่านั้น วันที่ยกมาแล้วไม่ยกต่ออีกทอด
 *   นับเฉพาะใบที่อนุมัติแล้ว · เพดาน 0 = ไม่ยกยอด
 */
create or replace function public.leave_carried(p_employee uuid, p_type text, p_year_be int)
returns numeric language plpgsql stable security definer set search_path = '' as $$
declare
  v_max   numeric := public.leave_carry_max();
  v_base  numeric;
  v_used  numeric;
  v_prev  int := p_year_be - 1;
begin
  if p_type <> 'ลาพักร้อน' or not (v_max > 0) then
    return 0;
  end if;
  v_base := coalesce(public.leave_quota_base(p_employee, p_type, v_prev), 0);
  if not (v_base > 0) then
    return 0;
  end if;
  select coalesce(sum(public.leave_days_in(l.from_date, l.to_date, l.days,
                                           public.leave_year_from(v_prev),
                                           public.leave_year_to(v_prev))), 0)
    into v_used
    from public.leave_requests l
   where l.employee_id = p_employee and l.leave_type = p_type and l.status = 'approved';
  return least(v_max, greatest(0, v_base - v_used));
end $$;

/* สิทธิ์ที่ใช้ได้จริงในรอบปีนั้น = สิทธิ์ตั้งต้น + วันที่ยกมาจากปีก่อน */
create or replace function public.leave_quota(p_employee uuid, p_type text, p_year_be int)
returns numeric language plpgsql stable security definer set search_path = '' as $$
declare v_base numeric;
begin
  /* ของใครดูได้ (รอบที่ 273) */
  if not (p_employee = public.my_employee_id()
          or public.has_role('hr') or public.has_role('ceo')
          or exists (select 1 from public.employees e
                      where e.id = p_employee and e.boss_id = public.my_employee_id())) then
    return null;
  end if;

  v_base := public.leave_quota_base(p_employee, p_type, p_year_be);
  if v_base is null then
    return null;
  end if;
  return v_base + public.leave_carried(p_employee, p_type, p_year_be);
end $$;

/*
 * วันลาคงเหลือของกองสิทธิ์นั้นในรอบปีนั้น
 * ของเดิมนับวันที่ใช้ด้วย "ปีของวันเริ่มลา" ทั้งใบ — ใบคร่อมปีจึงไปกองที่ปีเก่าหมด
 * ตอนนี้แยกตามปีของแต่ละวันลา (leave_days_in)
 */
create or replace function public.leave_balance(p_employee uuid, p_type text, p_year_be int)
returns numeric language plpgsql stable security definer set search_path = '' as $$
declare
  v_quota numeric := 0;
  v_used  numeric := 0;
  v_any   boolean := false;
  v_code  text;
  v_q     numeric;
begin
  for v_code in select * from public.leave_pool_types(p_type) loop
    v_q := public.leave_quota(p_employee, v_code, p_year_be);
    if v_q is not null then
      v_any := true;
      v_quota := v_quota + v_q;
    end if;
  end loop;
  if not v_any then
    return null;
  end if;

  select coalesce(sum(public.leave_days_in(l.from_date, l.to_date, l.days,
                                           public.leave_year_from(p_year_be),
                                           public.leave_year_to(p_year_be))), 0)
    into v_used
    from public.leave_requests l
   where l.employee_id = p_employee
     and l.leave_type in (select * from public.leave_pool_types(p_type))
     and l.status = 'approved';

  return v_quota - v_used;
end $$;

/*
 * วันลาที่อนุมัติเกินสิทธิ์ในช่วงนั้น — นับเป็นขาดงาน หักจากเงินเดือน (SRS 1.5)
 * แยกวันของใบคร่อมปีไปตามรอบปีของแต่ละวันด้วย ไม่ใช่กองที่ปีของวันเริ่มลา
 */
create or replace function public.leave_over_in(p_from date, p_to date)
returns table(employee_id uuid, days numeric)
language sql stable security definer set search_path = '' as $$
  with req as (
    select l.id, l.employee_id, l.leave_type, l.from_date,
           coalesce(t.pool, l.leave_type) as pool,
           y.year_be,
           public.leave_days_in(l.from_date, l.to_date, l.days,
                                public.leave_year_from(y.year_be),
                                public.leave_year_to(y.year_be)) as days,
           public.leave_days_in(l.from_date, l.to_date, l.days,
                                greatest(public.leave_year_from(y.year_be), p_from),
                                least(public.leave_year_to(y.year_be), p_to)) as days_in_window
      from public.leave_requests l
      join public.leave_types t on t.code = l.leave_type
      cross join lateral (
        select distinct public.leave_year_of(d::date) as year_be
          from generate_series(l.from_date, l.to_date, interval '1 day') d
      ) y
     where l.status = 'approved'
       and t.paid = true
  ),
  cum as (
    select r.*,
           sum(r.days) over (
             partition by r.employee_id, r.pool, r.year_be
             order by r.from_date, r.id
             rows between unbounded preceding and current row
           ) as used
      from req r
     where r.days > 0
  ),
  q as (
    /* ใช้สิทธิ์ตั้งต้น + ที่ยกมา ไม่เรียก leave_quota เพราะตัวนั้นกันไม่ให้คนอื่นเห็นสิทธิ์ของคนอื่น
       ถ้าเรียกตัวนั้นแล้วคนเรียกไม่มีสิทธิ์ดู จะได้ null → กลายเป็นสิทธิ์ศูนย์แล้วนับเป็นขาดงานทั้งหมด */
    select c.*,
           (select coalesce(sum(coalesce(public.leave_quota_base(c.employee_id, k, c.year_be), 0)
                               + coalesce(public.leave_carried(c.employee_id, k, c.year_be), 0)), 0)
              from public.leave_pool_types(c.leave_type) k) as quota
      from cum c
  )
  select q.employee_id,
         sum(least(q.days_in_window, greatest(0, q.used - q.quota))) as days
    from q
   where q.days_in_window > 0
   group by q.employee_id
  having sum(least(q.days_in_window, greatest(0, q.used - q.quota))) > 0
$$;

revoke all on function public.leave_quota_base(uuid, text, int) from public, anon, authenticated;
revoke all on function public.leave_carried(uuid, text, int) from public, anon, authenticated;
grant execute on function public.leave_year_start() to authenticated;
grant execute on function public.leave_year_from(int) to authenticated;
grant execute on function public.leave_year_to(int) to authenticated;
grant execute on function public.leave_year_of(date) to authenticated;
grant execute on function public.leave_carry_max() to authenticated;
grant execute on function public.leave_days_in(date, date, numeric, date, date) to authenticated;
/* ฟังก์ชันที่เขียนทับของเดิม — ย้ำสิทธิ์ให้ครบ เผื่อ ACL ของเดิมหายไปตอนเขียนทับ */
grant execute on function public.leave_quota(uuid, text, int) to authenticated;
/* leave_balance ถามยอดคงเหลือของ "คนอื่น" ได้ จึงปิดจาก authenticated ตั้งแต่รอบที่ 176/277
   เขียนทับแล้วย้ำการปิดไว้ ไม่ใช่แจกสิทธิ์คืน — หน้าเว็บเรียกผ่าน decide_request / leave_over_in */
revoke execute on function public.leave_balance(uuid, text, int) from public, anon, authenticated;
grant execute on function public.leave_over_in(date, date) to authenticated;

comment on function public.leave_carried(uuid, text, int) is
  'วันลาพักร้อนที่ยกมาจากปีก่อน ไม่เกิน rates.vacationCarryMax (รอบที่ 300)';
comment on function public.leave_days_in(date, date, numeric, date, date) is
  'วันลาของใบหนึ่งที่ตกอยู่ในช่วงวันที่กำหนด — ใบคร่อมปีแยกตามปีของแต่ละวัน (รอบที่ 300)';

/* ──────────────────── ด่านกันลืมวันหยุดปีหน้า ──────────────────── */

/* ปีนั้นมีวันหยุดในระบบแล้วหรือยัง */
create or replace function public.holidays_year_ok(p_year int)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.holidays h
                  where extract(year from h.on_date)::int = p_year)
$$;

/*
 * ถึงเวลาเตือนให้ลงวันหยุดปีหน้าหรือยัง
 * คืนแถวเดียวพร้อมปีที่ยังว่าง เมื่อ (ก) ถึง 1 ธ.ค. ตามเวลาไทยแล้ว และ (ข) ปีหน้ายังไม่มีวันหยุด
 * ไม่มีอะไรต้องเตือน = ไม่มีแถวเลย (เกณฑ์เดียวกับ punch_due / task_overdue)
 */
create or replace function public.holiday_year_due()
returns table(year_ce int, year_be int, days_left int)
language sql stable security definer set search_path = '' as $$
  select y.ce, y.ce + 543, (make_date(y.ce, 1, 1) - y.today)::int
    from (select (extract(year from (now() at time zone 'Asia/Bangkok'))::int + 1) as ce,
                 (now() at time zone 'Asia/Bangkok')::date as today) y
   where to_char(y.today, 'MM-DD') >= '12-01'
     and not public.holidays_year_ok(y.ce)
$$;

/* นาฬิกาเตือนวันหยุดปีหน้า — ปลุกเว็บวันละครั้ง เว็บไปส่งแจ้งเตือนให้ฝ่ายบุคคล */
create or replace function public.holiday_year_tick()
returns void language plpgsql security definer set search_path = '' as $$
declare v_cfg public.hook_config;
begin
  if not exists (select 1 from public.holiday_year_due()) then
    return;
  end if;
  select * into v_cfg from public.hook_config where id;
  if v_cfg.url = '' or v_cfg.secret = '' then
    return;
  end if;
  perform net.http_post(
    url     := v_cfg.url,
    body    := jsonb_build_object('kind', 'holiday_year'),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-maz-hook', v_cfg.secret),
    timeout_milliseconds := 10000
  );
end $$;

revoke all on function public.holiday_year_tick() from public, anon, authenticated;
grant execute on function public.holiday_year_tick() to service_role;
grant execute on function public.holidays_year_ok(int) to authenticated;
grant execute on function public.holiday_year_due() to authenticated;

comment on function public.holiday_year_due() is
  'ปีหน้ายังไม่มีวันหยุดในระบบและถึง 1 ธ.ค. แล้ว — ด่านกันลืม (รอบที่ 300)';

/* ──────────────────── งานตั้งเวลาให้ครบทุกงาน ────────────────────
 * ของเดิมมีแต่ push-retry กับ task-overdue อยู่ใน migration
 * อีกสองงานบนระบบจริงถูกสร้างด้วยมือ สร้างระบบใหม่จาก repository แล้วจะหายไปเงียบ ๆ
 * เวลาทั้งหมดเป็น GMT เพราะ pg_cron ใช้ cron.timezone = GMT (+7 = เวลาไทย)
 */
select cron.unschedule(j.jobname)
  from cron.job j
 where j.jobname in ('push-retry', 'punch-reminders', 'punch-sent-sweep', 'task-overdue', 'holiday-year');

/* ส่งแจ้งเตือนที่ค้างซ้ำ — ทุกนาที */
select cron.schedule('push-retry', '* * * * *', 'select public.push_retry()');
/* เตือนคนที่ยังไม่ลงเวลา — ทุกนาที ตัวฟังก์ชันเช็กเองว่าถึงคิวใครบ้าง */
select cron.schedule('punch-reminders', '* * * * *', 'select public.punch_tick()');
/* ล้างทะเบียนว่าเตือนใครไปแล้ว — 03:17 GMT = 10:17 ไทย */
select cron.schedule('punch-sent-sweep', '17 3 * * *', 'select public.punch_sent_sweep()');
/* เตือนงานเลยกำหนด — 02:30 GMT = 09:30 ไทย */
select cron.schedule('task-overdue', '30 2 * * *', 'select public.task_due_tick()');
/* เตือนให้ลงวันหยุดปีหน้า — 02:40 GMT = 09:40 ไทย ตั้งแต่ 1 ธ.ค. ของทุกปี */
select cron.schedule('holiday-year', '40 2 * * *', 'select public.holiday_year_tick()');

/* ──────────────── เพดานประกันสังคม: ตารางเดียวเป็นแหล่งจริง ────────────────
 * ของเดิมหน้าเว็บคิดจาก rates.ssCeiling แต่สลิปคิดจากตาราง ss_wage_bands
 * แก้ค่าในหน้าเว็บแล้วยอดที่หักไม่เปลี่ยน ตอนนี้หน้าเว็บแก้ตารางนี้ตรง ๆ
 */
create or replace function public.ss_bands_set(p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_before jsonb;
  v_n      int;
begin
  if not public.has_role('hr') then
    return jsonb_build_object('ok', false, 'reason', 'not_hr');
  end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then
    return jsonb_build_object('ok', false, 'reason', 'empty');
  end if;

  select jsonb_agg(to_jsonb(b) order by b.from_date) into v_before
    from public.ss_wage_bands b;

  /*
   * ตรวจจาก jsonb ตรง ๆ ไม่ใช้ตารางชั่วคราว — เรียกซ้ำในธุรกรรมเดียวกันต้องได้
   * (ตารางชั่วคราวแบบ on commit drop ยังอยู่จนจบธุรกรรม เรียกครั้งที่สองจะชนชื่อ)
   */
  /* ช่วงต้องไม่กลับหัว ไม่ติดลบ และเพดานต้องไม่ต่ำกว่าขั้นต่ำ */
  if exists (
    select 1 from jsonb_array_elements(p_rows) x
     where (x ->> 'from_date') is null or (x ->> 'to_date') is null
        or (x ->> 'to_date')::date < (x ->> 'from_date')::date
        or not ((x ->> 'wage_floor')::numeric > 0)
        or (x ->> 'wage_ceiling')::numeric < (x ->> 'wage_floor')::numeric
  ) then
    return jsonb_build_object('ok', false, 'reason', 'bad_row');
  end if;

  /* ช่วงเวลาห้ามทับกัน ไม่งั้นงวดหนึ่งจะมีสองเพดาน
     และห้ามมีรูโหว่ระหว่างช่วง ไม่งั้นงวดที่ตกในรูจะไม่มีเพดานเลย */
  if exists (
    select 1 from (
      select (x ->> 'from_date')::date as f, (x ->> 'to_date')::date as t,
             lead((x ->> 'from_date')::date) over (order by (x ->> 'from_date')::date) as next_f
        from jsonb_array_elements(p_rows) x) s
     where s.next_f is not null and s.next_f <= s.t
  ) then
    return jsonb_build_object('ok', false, 'reason', 'overlap');
  end if;
  if exists (
    select 1 from (
      select (x ->> 'to_date')::date as t,
             lead((x ->> 'from_date')::date) over (order by (x ->> 'from_date')::date) as next_f
        from jsonb_array_elements(p_rows) x) s
     where s.next_f is not null and s.next_f <> s.t + 1
  ) then
    return jsonb_build_object('ok', false, 'reason', 'gap');
  end if;

  delete from public.ss_wage_bands;
  insert into public.ss_wage_bands (from_date, to_date, wage_floor, wage_ceiling, note)
  select (x ->> 'from_date')::date, (x ->> 'to_date')::date,
         (x ->> 'wage_floor')::numeric, (x ->> 'wage_ceiling')::numeric,
         coalesce(x ->> 'note', '')
    from jsonb_array_elements(p_rows) x;
  get diagnostics v_n = row_count;

  /* setting_log.by ชี้ไปที่ทะเบียนพนักงาน ไม่ใช่ทะเบียนบัญชี */
  insert into public.setting_log (by, by_name, area, detail, before, after)
  values (public.my_employee_id(), coalesce(public.my_name(), ''), 'อัตราและภาษี',
          'แก้ช่วงเพดานประกันสังคม ' || v_n || ' ช่วง', v_before, p_rows);
  insert into public.audit_log (actor, action, detail)
  values (auth.uid(), 'ss_bands_set', jsonb_build_object('rows', v_n));

  return jsonb_build_object('ok', true, 'rows', v_n);
end $$;

revoke all on function public.ss_bands_set(jsonb) from public, anon;
grant execute on function public.ss_bands_set(jsonb) to authenticated;

comment on function public.ss_bands_set(jsonb) is
  'ตั้งช่วงเพดานประกันสังคมทั้งชุด — ฝ่ายบุคคลเท่านั้น ตรวจทับช่วงและรูโหว่ (รอบที่ 300)';
