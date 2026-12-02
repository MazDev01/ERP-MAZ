/* ═══════════════════════════════════════════════════════════════════
   รอบที่ 210 · ชั่วโมงทำงานต้องรวมทีละรอบ ไม่นับช่วงที่ออกไปข้างนอก

   รายงานปัญหา ERP MAZ ข้อ ATT-P17 (ส่วนแรก)

   วันที่เข้า-ออกหลายรอบ ทั้งหน้าจอและการคิดเงินนับตั้งแต่เข้ารอบแรก
   ถึงออกรอบสุดท้าย ช่วงที่ออกไปข้างนอกระหว่างวันจึงกลายเป็นเวลาทำงาน
   ให้ timesheet() จับคู่ทุกรอบแล้วรวมเฉพาะเวลาที่อยู่ทำงานจริง
   ═══════════════════════════════════════════════════════════════════ */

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
  /* ทุกรอบเข้า-ออกของวัน — จับคู่ใบเข้ากับใบออกใบถัดไป (รอบที่ 210)
     ของเดิมเอาเข้าแรกสุดกับออกท้ายสุด ช่วงที่ออกไปข้างนอกกลางวันจึงถูกนับเป็นเวลาทำงาน */
  punch as (
    select p.employee_id, p.work_date, p.type, p.at
      from public.punches p, span
     where p.work_date between span.d_from and span.d_to
  ),
  sess as (
    select i.employee_id, i.work_date, i.at as in_at,
           (select min(o.at) from punch o
             where o.employee_id = i.employee_id and o.work_date = i.work_date
               and o.type = 'out' and o.at > i.at) as out_at
      from punch i
     where i.type = 'in'
  ),
  /* หักพักกลางวันเฉพาะส่วนที่รอบนั้นคร่อมจริง — คิดบนเวลาจริง งานข้ามคืนจึงไม่เพี้ยน */
  sess_min as (
    select s.employee_id, s.work_date,
           greatest(0, extract(epoch from (s.out_at - s.in_at)) / 60
             - greatest(0, extract(epoch from (
                 least(s.out_at, (s.work_date + make_interval(mins => h.lunch_to)) at time zone 'Asia/Bangkok')
                 - greatest(s.in_at, (s.work_date + make_interval(mins => h.lunch_from)) at time zone 'Asia/Bangkok')
               )) / 60)) as mins
      from sess s
      join public.employees e on e.id = s.employee_id
      cross join lateral public.hours_on(e.position, s.work_date) h
     where s.out_at is not null
       /* กดเข้าซ้ำโดยไม่ได้กดออก ให้นับจากใบเข้าใบล่าสุด เหมือนหน้าจอ (actualMsOfDay) */
       and not exists (
         select 1 from punch j
          where j.employee_id = s.employee_id and j.work_date = s.work_date
            and j.type = 'in' and j.at > s.in_at and j.at < s.out_at)
  ),
  day_pair as (
    select p.employee_id, p.work_date,
           min(p.at) filter (where p.type = 'in')  as in_at,
           max(p.at) filter (where p.type = 'out') as out_at
      from punch p
     group by p.employee_id, p.work_date
  ),
  day_calc as (
    select d.employee_id, d.work_date,
           (extract(hour from d.in_at at time zone 'Asia/Bangkok') * 60
            + extract(minute from d.in_at at time zone 'Asia/Bangkok'))::int as in_min,
           case when d.out_at is null then null else
             (extract(hour from d.out_at at time zone 'Asia/Bangkok') * 60
              + extract(minute from d.out_at at time zone 'Asia/Bangkok'))::int end as out_min,
           h.start_min, h.grace_min,
           /* ปัดเศษทีเดียวต่อวัน ให้ตรงกับหน้าจอที่รวมเป็นมิลลิวินาทีแล้วค่อยปัด */
           round(coalesce((select sum(m.mins) from sess_min m
                      where m.employee_id = d.employee_id and m.work_date = d.work_date), 0))::int as worked_min
      from day_pair d
      join public.employees e on e.id = d.employee_id
      /* กะที่มีผลในวันของบัตรใบนั้น ไม่ใช่กะที่เพิ่งตั้งวันนี้ (รอบที่ 209) */
      cross join lateral public.hours_on(e.position, d.work_date) h
     /* วันที่มีแต่เวลาเข้า (ลืมกดออก) ก็นับมาสายได้ ชั่วโมงทำงานค่อยเป็น 0 */
     where d.in_at is not null
  ),
  per_day as (
    select c.employee_id, c.work_date,
           /* รวมทีละรอบ — ช่วงที่ออกไปข้างนอกไม่นับ (รอบที่ 210) */
           c.worked_min as worked,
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
  'สรุปเวลาทำงานรายรอบ — นาทีมาสายใช้ค่าที่ฝ่ายบุคคลแก้ นับเฉพาะวันทำงาน ชั่วโมงรวมทีละรอบ วันที่ลืมกดออก งานข้ามคืน และกะของวันนั้น (รอบที่ 210)';
