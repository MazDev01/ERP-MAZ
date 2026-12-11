/* ═══════════════════════════════════════════════════════════════════
   รอบที่ 308 · สามข้อที่เจ้าของตัดสินในตั๋ว #53 (11 ธ.ค. 2569)

   เจ้าของตอบครบหกข้อแล้ว สามข้อแรกให้คงของเดิม จึงไม่มีอะไรในไฟล์นี้
     1. ค่าชั่วโมง OT หาร 30            → ใช้ตามที่ HR ตอบไว้ ไม่เปลี่ยน
     2. ขาดงานหาร 30 · มาสายหาร 22     → ใช้ตามที่ HR ตอบไว้ ไม่เปลี่ยน
     3. ประกันสังคมคิดจากฐานเงินเดือนเต็ม → ของเดิมถูกแล้ว ไม่สนว่าหักขาด/ลา/สายไปเท่าไร

   สามข้อที่แก้ในไฟล์นี้
     4. ปัดเศษประกันสังคมเป็นบาท (เดิมปัดสองตำแหน่ง)
     5. ค่าน้ำมันรถยนต์สำรอง 4 → 5 บาท/กม. ให้ตรงกับค่าตั้งต้นของหน้าเว็บ
        (มอเตอร์ไซค์เจ้าของกำลังถามเพิ่ม ยังไม่แยกอัตรา)
     6. พักร้อนใช้ได้หลังพ้นทดลองงานเท่านั้น — กันที่ "วันที่ลา" ไม่ใช่แค่สิทธิ์รายปี

   เพดานประกันสังคมไม่ต้องแก้ ตาราง ss_wage_bands ตรงกับที่เจ้าของยืนยันอยู่แล้ว
   (2569–2571 เพดาน 17,500 สมทบสูงสุด 875 · ปรับครั้งถัดไป 2572)

   ตัวฟังก์ชันยกมาจากนิยามที่ใช้อยู่จริงบนฐานข้อมูล (pg_get_functiondef)
   แล้วแก้เฉพาะบรรทัดที่ระบุไว้ข้างบน ไม่ได้พิมพ์ใหม่ทั้งตัว
   ═══════════════════════════════════════════════════════════════════ */

begin;


/* ── ข้อ 4 · ปัดเศษเงินสมทบประกันสังคมเป็นบาท ── */
CREATE OR REPLACE FUNCTION public.ss_amount_on(p_date date, p_wage numeric, p_rate numeric)
 RETURNS numeric
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  return round(public.ss_base_on(p_date, p_wage) * coalesce(p_rate, 0));
end $function$;

comment on function public.ss_amount_on(date, numeric, numeric) is
  'เงินสมทบประกันสังคม ปัดเป็นบาท (#53 ข้อ 4 · เจ้าของสั่ง 11 ธ.ค. 2569)';

/* ── ข้อ 6 · ประเภทที่เริ่มมีสิทธิ์หลังผ่านทดลองงาน ลาล่วงหน้าไม่ได้ ── */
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
begin
  if v_route is null then
    raise exception 'no_route' using errcode = 'P0001',
      hint = 'ยังไม่ได้ตั้งสายอนุมัติการลาของตำแหน่งนี้ — แจ้งฝ่ายบุคคล';
  end if;
  new.approver_role := v_route;

  if new.to_date < new.from_date then
    raise exception 'bad_range' using errcode = 'P0001', hint = 'วันสิ้นสุดอยู่ก่อนวันเริ่ม';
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
  'ด่านใบลา — รวมข้อห้ามลาพักร้อนก่อนพ้นทดลองงาน (#53 ข้อ 6)';

/* ── ข้อ 5 · ค่าน้ำมันรถยนต์สำรอง 5 บาท/กม. ── */
CREATE OR REPLACE FUNCTION public.payroll_lines(p_month text, p_commission jsonb DEFAULT '{}'::jsonb, p_absent jsonb DEFAULT '{}'::jsonb)
 RETURNS TABLE(employee_id uuid, emp_no text, name text, pos_key text, pay_group text, base numeric, ot numeric, com numeric, inc numeric, allow numeric, adj numeric, ss numeric, late_min integer, late numeric, absent_days numeric, absent numeric, unpaid_days numeric, unpaid numeric, gross numeric, reimb numeric, net numeric, days numeric, rate numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  c_to    date := public.cycle_to(p_month);
  c_from  date := (public.cycle_to(p_month) - interval '1 month' + interval '1 day')::date;
  v_hours numeric := public.pay_hours_per_day();
  v_dpm   numeric := public.pay_num(array['rates', 'workDaysPerMonth'], 22);
  v_ssr   numeric := public.pay_num(array['rates', 'socialSecurity'], 5) / 100.0;
  v_late_fixed boolean := coalesce(public.pay_settings() #>> array['rates', 'lateMode'], '') = 'fixed';
  v_late_per   numeric := public.pay_num(array['rates', 'latePerMinute'], 0);
  v_com_sales  numeric := public.pay_num(array['rates', 'commission'], 5) / 100.0;
  v_today date := (now() at time zone 'Asia/Bangkok')::date;
begin
  /* ฝ่ายบุคคลเห็นทุกคน คนอื่นเห็นเฉพาะของตัวเอง — เงินเดือนเป็นเรื่องส่วนตัว */
  return query
  with emp as (
    select e.id, e.emp_no, trim(e.first_name || ' ' || e.last_name) as name,
           coalesce(nullif(e.pos_key, ''), e.position) as pos_key,
           e.emp_type, e.started_at, e.left_at,
           (e.emp_type = 'probat') as daily
      from public.employees e
     where e.emp_type <> 'intern'
       and e.started_at <= c_to
       and (e.left_at is null or e.left_at >= c_from)
       and (e.id = public.my_employee_id() or public.has_role('hr') or public.has_role('ceo'))
  ),
  /* เงินเดือนตามสัญญา ณ วันสุดท้ายของรอบ — ขึ้นเงินกลางรอบไม่ย้อนหลัง */
  sal as (
    select e.id,
           coalesce((select s.salary from public.salary_steps s
                      where s.employee_id = e.id and s.effective <= c_to
                      order by s.effective desc, s.created_at desc limit 1), 0) as full
      from emp e
  ),
  /* วันที่อยู่จริงในรอบ — เข้าใหม่หรือลาออกกลางรอบจ่ายตามสัดส่วน */
  span as (
    select e.id,
           (c_to - c_from + 1) as total_days,
           greatest(0, least(coalesce(e.left_at, c_to), c_to)
                     - greatest(e.started_at, c_from) + 1) as in_days
      from emp e
  ),
  /* วันทำการที่คนนี้อยู่จริง และไม่เกินวันนี้ (ไม่จ่ายวันที่ยังไม่มาทำงาน) */
  wdays as (
    select e.id, count(*)::numeric as n
      from emp e
      join lateral public.workdays_in(c_from, c_to) d on true
     where d >= e.started_at
       and (e.left_at is null or d <= e.left_at)
       and d <= least(c_to, v_today)
     group by e.id
  ),
  /* FIX-1: วันที่มาทำงานจริง (มีตอกบัตรเข้า) — คนจ่ายรายวันได้ค่าจ้างเฉพาะวันที่มา
     ตามคำตอบฝ่ายบุคคล "จ่ายเฉพาะวันที่มางานเท่านั้น" */
  att as (
    /* นับวันที่กดเข้างานจริง บวกวันที่ฝ่ายบุคคลยืนยันว่ามาทำงานจริง (เจ้าของเลือก 2 ธ.ค. 2569 · ATT-P25)
       นับเฉพาะวันทำการ — มาทำงานวันหยุดได้ค่าล่วงเวลาอย่างเดียว ไม่ได้ค่าแรงรายวันอีกต่อ
       (ฝ่ายบุคคลตอบ 19 พ.ย. 2569 "ทำวันหยุดได้แค่ ot") */
    select e.id as id,
           public.worked_days_of(
             e.id,
             greatest(c_from, e.started_at),
             least(c_to, v_today, coalesce(e.left_at, c_to))
           ) as n
      from emp e
  ),
  /* ลาไม่เต็มวัน (ลาเป็นชั่วโมง/ครึ่งวัน) — หักเป็นสัดส่วนของวัน (ข้อ 3.1)
     หักได้เฉพาะวันที่นับเป็นวันทำงานของคนนี้จริง คือเป็นวันทำการ อยู่ในช่วงที่ยังทำงานอยู่
     และมีตอกบัตรเข้าในวันนั้น ไม่งั้นจะหักซ้ำวันที่ไม่ได้ค่าจ้างอยู่แล้ว */
  lvp as (
    select l.employee_id as id, sum(l.days) as days
      from public.leave_requests l
      join emp e on e.id = l.employee_id
     where l.status = 'approved' and l.days < 1
       and l.from_date between greatest(c_from, e.started_at)
                           and least(c_to, v_today, coalesce(e.left_at, c_to))
       and exists (select 1 from public.workdays_in(c_from, c_to) w where w = l.from_date)
       and exists (select 1 from public.punches p
                    where p.employee_id = l.employee_id and p.type = 'in'
                      and p.work_date = l.from_date)
     group by l.employee_id
  ),
  /* วันลาที่อนุมัติแล้วในรอบ แยกวันที่ไม่ได้ค่าจ้าง */
  lv as (
    select l.employee_id as id,
           coalesce(sum(l.days), 0) as days,
           coalesce(sum(l.days) filter (where t.paid = false), 0) as unpaid
      from public.leave_requests l
      join public.leave_types t on t.code = l.leave_type
     where l.status = 'approved'
       and l.from_date between c_from and c_to
     group by l.employee_id
  ),
  /* วันลาที่อนุมัติไปเกินสิทธิ์ในรอบนี้ — นับเป็นขาดงาน หักจากเงินเดือน (SRS 1.5)
     ส่วนที่ไม่เกินสิทธิ์ยังเป็นลาปกติ ไม่หักอะไร */
  lvover as (
    select o.employee_id as id, o.days
      from public.leave_over_in(c_from, c_to) o
  ),
  /* ค่าล่วงเวลา — คิดทีละใบ เพราะอัตราขึ้นกับประเภทของวันนั้น */
  ot_sum as (
    select o.employee_id as id,
           coalesce(sum(
             coalesce(o.approved_hours, o.hours) *
             case public.ot_kind_of(o.work_date)
               when 'public'  then public.pay_num(array['rates', 'otPublic'], 3)
               when 'holiday' then public.pay_num(array['rates', 'otHoliday'], 2)
               else public.pay_num(array['rates', 'otAfterWork'], 1.5)
             end
           ), 0) as weighted
      from public.ot_requests o
     where o.status = 'approved'
       and o.work_date between c_from and c_to
     group by o.employee_id
  ),
  /* มาสายกี่นาที — นับจากการตอกบัตรจริง ชุดเดียวกับที่หน้าสรุปเวลาใช้ */
  late_sum as (
    select t.employee_id as id, t.late_min
      from public.timesheet(p_month) t
  ),
  /* เงินเพิ่มและรายการปรับที่ฝ่ายบุคคลกรอก */
  ex as (
    select x.employee_id as id, x.incentive, x.allowance
      from public.pay_extras x where x.month = p_month
  ),
  adjs as (
    select a.employee_id as id, coalesce(sum(a.amount), 0) as amount
      from public.pay_adjusts a where a.month = p_month
     group by a.employee_id
  ),
  /* ใบเบิกที่จ่ายคืนในรอบนี้ — จ่ายแล้วนับรอบที่จ่าย ยังไม่จ่ายนับเมื่ออนุมัติไม่เกินวันตัดรอบ */
  rb as (
    select c.employee_id as id,
           coalesce(sum(
             coalesce((select sum(f.km * public.pay_num(array['rates', 'fuelPerKm'], 5))
                         from public.expense_fuel_rows f where f.claim_id = c.id), 0)
             + coalesce((select sum(o2.amount)
                         from public.expense_other_rows o2 where o2.claim_id = c.id), 0)
           ), 0) as total
      from public.expense_claims c
     where c.status = 'approved'
       and (case when c.paid_in is not null then c.paid_in = p_month
                 else (c.decided_at at time zone 'Asia/Bangkok')::date <= c_to end)
     group by c.employee_id
  ),
  /* ค่าคอมที่ผู้จัดการทั่วไปอนุมัติแล้ว จ่ายในงวดนี้ (รอบที่ 238) */
  appr as (
    select cm.employee_id as id, sum(cm.amount) as amount
      from public.commissions cm
     where cm.status = 'approved' and cm.pay_month = p_month
     group by cm.employee_id
  )
  select
    e.id, e.emp_no, e.name, e.pos_key,
    case when e.daily then 'day' else 'month' end as pay_group,
    calc.base, calc.ot, calc.com, calc.inc, calc.allow, calc.adj, calc.ss,
    calc.late_min, calc.late, calc.absent_days, calc.absent,
    calc.unpaid_days, calc.unpaid, calc.gross, calc.reimb, calc.net,
    calc.worked, calc.day_rate
  from emp e
  join sal  on sal.id = e.id
  join span on span.id = e.id
  left join wdays    on wdays.id = e.id
  left join att      on att.id = e.id
  left join lvp      on lvp.id = e.id
  left join lv       on lv.id = e.id
  left join lvover   on lvover.id = e.id
  left join ot_sum   on ot_sum.id = e.id
  left join late_sum on late_sum.id = e.id
  left join ex       on ex.id = e.id
  left join adjs     on adjs.id = e.id
  left join rb       on rb.id = e.id
  left join appr     on appr.id = e.id
  cross join lateral (
    select
      round(case when e.daily then greatest(0, coalesce(att.n, 0) - coalesce(lvp.days, 0))
                 else coalesce(wdays.n, 0) - coalesce(lv.days, 0) end, 2) as worked,
      round(sal.full / nullif(v_dpm, 0), 2) as day_rate,
      sal.full / 30.0 as per_day,
      sal.full / 30.0 / nullif(v_hours, 0) as per_hour
  ) b
  cross join lateral (
    select
      /* ฐาน: รายวันจ่ายตามวันที่มาจริง · รายเดือนจ่ายตามสัดส่วนวันที่อยู่ในรอบ */
      round(case when e.daily then b.day_rate * b.worked
                 else sal.full * span.in_days / nullif(span.total_days, 0) end, 2) as base,
      round(coalesce(ot_sum.weighted, 0) * b.per_hour, 2) as ot,
      /* ค่าคอมในสลิปมาจากรายการที่ GM อนุมัติเท่านั้น (เจ้าของสั่ง 4 ธ.ค. 2569)
         ของเดิมถ้างวดนั้นไม่มีรายการอนุมัติเลย จะถอยไปคิดจากฐานที่หน้าจอส่งมา
         ใบที่ถูกปฏิเสธจึงยังได้เงิน - ไม่มีรายการอนุมัติ = ศูนย์ */
      coalesce(appr.amount, 0) as com,
      coalesce(ex.incentive, 0) as inc,
      coalesce(ex.allowance, 0) as allow,
      coalesce(adjs.amount, 0) as adj,
      coalesce(late_sum.late_min, 0) as late_min,
      coalesce(rb.total, 0) as reimb,
      /* ขาดงานและลาไม่รับค่าจ้าง — คนจ่ายรายวันไม่ต้องหักซ้ำ จ่ายตามวันที่มาอยู่แล้ว */
      /* ขาดงานที่ฝ่ายบุคคลตรวจเจอ + วันลาที่อนุมัติเกินสิทธิ์ (SRS 1.5)
         วันที่มีใบลาอนุมัติแล้วไม่เคยถูกตั้งเป็นขาดงานในตัวตรวจเวลา จึงไม่นับซ้ำกัน
         คนจ่ายรายวันไม่ต้องหัก เพราะจ่ายเฉพาะวันที่มาตอกบัตรอยู่แล้ว */
      case when e.daily then 0
           else coalesce((p_absent ->> e.id::text)::numeric, 0) + coalesce(lvover.days, 0) end as absent_days,
      case when e.daily then 0 else coalesce(lv.unpaid, 0) end as unpaid_days
  ) m
  cross join lateral (
    select
      m.base, m.ot, m.com, m.inc, m.allow, m.adj, m.late_min, m.reimb,
      m.absent_days, m.unpaid_days, b.worked, b.day_rate,
      /* ประกันสังคมคิดจากเงินเดือนฐาน ไม่รวมค่าล่วงเวลา และไม่เกินเพดานของปีนั้น (BR-04) */
      public.ss_amount_on(c_to, m.base, v_ssr) as ss,
      round(m.late_min * case when v_late_fixed then v_late_per
                              /* FIX-3: มาสายคิดจากค่าแรงต่อวัน = ฐาน / 22 ทั้งรายวันและรายเดือน
                                 ตามตัวอย่างฝ่ายบุคคล (15,000 → 681.82 บาท/วัน) */
                              else b.day_rate / nullif(v_hours, 0) / 60.0 end, 2) as late,
      round(m.absent_days * (case when e.daily then b.day_rate else b.per_day end), 2) as absent,
      round(m.unpaid_days * (case when e.daily then b.day_rate else b.per_day end), 2) as unpaid,
      round(m.base + m.ot + m.com + m.inc + m.allow + m.adj, 2) as gross
  ) calc0
  cross join lateral (
    select calc0.*,
           round(calc0.gross - calc0.ss - calc0.late - calc0.absent - calc0.unpaid + calc0.reimb, 2) as net
  ) calc
  order by e.emp_no;
end $function$;

commit;
