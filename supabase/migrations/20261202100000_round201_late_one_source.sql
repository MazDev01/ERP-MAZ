/* ═══════════════════════════════════════════════════════════════════
   รอบที่ 201 · นาทีมาสายต้องเป็นชุดเดียวกันทั้งหน้าตรวจเวลาและการคิดเงินเดือน

   รายงานปัญหา ERP MAZ ข้อ ATT-P11 (ผลกระทบมาก)

   ฐานข้อมูลนับมาสายเองจากการตอกบัตรล้วน จึงต่างจากที่ฝ่ายบุคคลเห็นและตรวจ
     - ไม่สนตัวเลขที่ฝ่ายบุคคลกด "แก้นาที" (time_edits)
     - ไม่นับวันที่มีแต่เวลาเข้า (ลืมกดออก) ทั้งที่วันนั้นก็มาสายได้
     - นับวันเสาร์-อาทิตย์และวันหยุดด้วย ขณะที่หน้าจอไม่นับ
     - ใช้เวลาเข้างานจากตาราง work_hours ที่ใส่ไว้ตอนสร้างระบบ ไม่ใช่หน้าตั้งค่าระบบ

   ผลคือพนักงานถูกหักมาสายไม่ตรงกับที่ฝ่ายบุคคลตรวจไว้ (เคสจริงต่างกัน 340 นาที)
   ═══════════════════════════════════════════════════════════════════ */

-- ─── เวลาทำงานต้องมาจากหน้าตั้งค่าระบบ ──────────────────────────
/**
 * เวลาเข้า-ออกและพักเที่ยงของตำแหน่งนั้น — อ่านจากตั้งค่าระบบเป็นหลัก
 * (schedule.start/end/lunch + shifts รายบทบาท) ไม่มีค่าในตั้งค่าค่อยถอยไปใช้ work_hours เดิม
 */
create or replace function public.hours_of(p_position text) returns public.work_hours
language sql stable security definer set search_path = '' as $$
  with s as (select data->'schedule' sc from public.system_settings limit 1),
  base as (
    select coalesce(
      (select w from public.work_hours w where w.position = p_position),
      (select w from public.work_hours w where w.position = '*')
    ) w
  )
  select row(
    p_position,
    coalesce(
      public.hhmm_min(nullif(s.sc->'shifts'->p_position->>'start', '')),
      public.hhmm_min(nullif(s.sc->>'start', '')),
      (base.w).start_min
    ),
    coalesce(
      public.hhmm_min(nullif(s.sc->'shifts'->p_position->>'end', '')),
      public.hhmm_min(nullif(s.sc->>'end', '')),
      (base.w).end_min
    ),
    coalesce(public.hhmm_min(nullif(s.sc->>'lunchStart', '')), (base.w).lunch_from),
    coalesce(public.hhmm_min(nullif(s.sc->>'lunchEnd', '')), (base.w).lunch_to),
    coalesce((s.sc->>'lateGraceMinutes')::int, (base.w).grace_min),
    (base.w).updated_at
  )::public.work_hours
  from s, base
$$;

comment on function public.hours_of(text) is
  'เวลาทำงานของตำแหน่งนั้น อ่านจากตั้งค่าระบบก่อน (รอบที่ 201)';

-- ─── นาทีมาสายชุดเดียวกับหน้าจอ ─────────────────────────────────
create or replace function public.timesheet(p_month text)
returns table(employee_id uuid, emp_no text, name text, work_days integer, work_min integer,
              late_min integer, leave_days numeric, unpaid_days numeric, ot_hours numeric)
language sql stable security definer set search_path = '' as $function$
  with span as (
    select (public.cycle_to(p_month) - interval '1 month' + interval '1 day')::date as d_from,
           public.cycle_to(p_month) as d_to
  ),
  /* วันทำงานจริงของรอบ — เสาร์-อาทิตย์และวันหยุดไม่นับมาสาย เหมือนหน้าตรวจเวลา */
  workday as (
    select d from span, lateral public.workdays_in(span.d_from, span.d_to) d
  ),
  /* จับคู่ตอกเข้ากับตอกออกของวันเดียวกัน — เอาเข้าแรกสุดกับออกท้ายสุด */
  day_pair as (
    select p.employee_id, p.work_date,
           min(p.at) filter (where p.type = 'in')  as in_at,
           max(p.at) filter (where p.type = 'out') as out_at
      from public.punches p, span
     where p.work_date between span.d_from and span.d_to
     group by p.employee_id, p.work_date
  ),
  day_calc as (
    select d.employee_id, d.work_date,
           (extract(hour from d.in_at at time zone 'Asia/Bangkok') * 60
            + extract(minute from d.in_at at time zone 'Asia/Bangkok'))::int as in_min,
           case when d.out_at is null then null else
             (extract(hour from d.out_at at time zone 'Asia/Bangkok') * 60
              + extract(minute from d.out_at at time zone 'Asia/Bangkok'))::int end as out_min,
           h.start_min, h.grace_min, h.lunch_from, h.lunch_to
      from day_pair d
      join public.employees e on e.id = d.employee_id
      cross join lateral public.hours_of(e.position) h
     /* วันที่มีแต่เวลาเข้า (ลืมกดออก) ก็นับมาสายได้ ชั่วโมงทำงานค่อยเป็น 0 */
     where d.in_at is not null
  ),
  per_day as (
    select c.employee_id, c.work_date,
           case when c.out_min is null then 0 else
             greatest(0, c.out_min - c.in_min
               - case when c.in_min < c.lunch_to and c.out_min > c.lunch_from
                      then c.lunch_to - c.lunch_from else 0 end) end as worked,
           (c.out_min is not null) as paired,
           case
             /* ฝ่ายบุคคลแก้นาทีของวันไหนไว้ ใช้ค่านั้นแทนที่เครื่องนับได้ */
             when ed.value is not null then greatest(0, ed.value)::int
             when not exists (select 1 from workday w where w.d = c.work_date) then 0
             else greatest(0, c.in_min - c.start_min - c.grace_min)
           end as late
      from day_calc c
      left join public.time_edits ed
        on ed.employee_id = c.employee_id and ed.on_date = c.work_date and ed.kind = 'late'
  ),
  /* วันที่ไม่มีการตอกบัตรเลยแต่ฝ่ายบุคคลใส่นาทีมาสายไว้เอง (เช่นเติมเวลาย้อนหลังแล้วแก้) */
  edit_only as (
    select ed.employee_id, ed.on_date as work_date, 0 as worked, false as paired,
           greatest(0, ed.value)::int as late
      from public.time_edits ed, span
     where ed.kind = 'late'
       and ed.on_date between span.d_from and span.d_to
       and not exists (
         select 1 from day_calc c
          where c.employee_id = ed.employee_id and c.work_date = ed.on_date)
  ),
  all_day as (
    select employee_id, worked, paired, late from per_day
    union all
    select employee_id, worked, paired, late from edit_only
  ),
  work as (
    select employee_id,
           count(*) filter (where paired)::int as work_days,
           coalesce(sum(worked), 0)::int as work_min,
           coalesce(sum(late), 0)::int as late_min
      from all_day group by employee_id
  ),
  lv as (
    select l.employee_id,
           coalesce(sum(l.days), 0) as leave_days,
           coalesce(sum(l.days) filter (where t.paid = false), 0) as unpaid_days
      from public.leave_requests l
      join public.leave_types t on t.code = l.leave_type
      cross join span
     where l.status = 'approved'
       and l.from_date between span.d_from and span.d_to
     group by l.employee_id
  ),
  ot as (
    select o.employee_id, coalesce(sum(coalesce(o.approved_hours, 0)), 0) as ot_hours
      from public.ot_requests o, span
     where o.status = 'approved'
       and o.work_date between span.d_from and span.d_to
     group by o.employee_id
  )
  select e.id, e.emp_no, trim(e.first_name || ' ' || e.last_name),
         coalesce(w.work_days, 0), coalesce(w.work_min, 0), coalesce(w.late_min, 0),
         coalesce(lv.leave_days, 0), coalesce(lv.unpaid_days, 0), coalesce(ot.ot_hours, 0)
    from public.employees e
    left join work w  on w.employee_id = e.id
    left join lv      on lv.employee_id = e.id
    left join ot      on ot.employee_id = e.id
   where e.status = 'active'
     and (e.id = public.my_employee_id() or public.has_role('hr'))
   order by e.emp_no
$function$;

comment on function public.timesheet(text) is
  'สรุปเวลาทำงานรายรอบ — นาทีมาสายใช้ค่าที่ฝ่ายบุคคลแก้ นับเฉพาะวันทำงาน และรวมวันที่ลืมกดออก (รอบที่ 201)';
