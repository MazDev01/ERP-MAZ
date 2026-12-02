/* ═══════════════════════════════════════════════════════════════════
   รอบที่ 209 · วันเก่าต้องถูกตัดสินด้วยเวลาทำงานของวันนั้น

   รายงานปัญหา ERP MAZ ข้อ ATT-P17 (ส่วนที่สอง)

   หน้าตั้งค่าบอกว่าเวลาทำงานชุดใหม่ "มีผลตั้งแต่วันที่เลือกเป็นต้นไป"
   แต่ทั้งหน้าจอและการคิดเงินใช้ชุดปัจจุบันกับทุกวันที่ผ่านมา
   เปลี่ยนเวลาเลิกงานวันนี้ วันเก่าจึงกลายเป็น "ออกก่อนเวลา" ย้อนหลัง

   เพิ่ม hours_on(ตำแหน่ง, วัน) อ่านประวัติเวลาทำงาน (attHistory)
   แล้วให้ timesheet() กับ perf_attendance() ใช้กะของวันนั้น
   ═══════════════════════════════════════════════════════════════════ */

-- ─── เวลาทำงานของตำแหน่งนั้น ณ วันที่กำหนด ──────────────────────
create or replace function public.hours_on(p_position text, p_on date)
returns public.work_hours
language sql stable security definer set search_path = '' as $$
  with s as (select data->'schedule' sc, data->'attHistory' hist from public.system_settings limit 1),
  hit as (
    select h->'times' t
      from s, jsonb_array_elements(coalesce(s.hist, '[]'::jsonb)) h
     where (h->>'at')::date <= p_on
     order by (h->>'at')::date desc
     limit 1
  ),
  base as (select public.hours_of(p_position) w)
  select row(
    p_position,
    coalesce(
      public.hhmm_min(nullif(s.sc->'shifts'->p_position->>'start', '')),
      public.hhmm_min(nullif((select t->>'start' from hit), '')),
      (base.w).start_min
    ),
    coalesce(
      public.hhmm_min(nullif(s.sc->'shifts'->p_position->>'end', '')),
      public.hhmm_min(nullif((select t->>'end' from hit), '')),
      (base.w).end_min
    ),
    (base.w).lunch_from,
    (base.w).lunch_to,
    (base.w).grace_min,
    (base.w).updated_at
  )::public.work_hours
  from s, base
$$;

comment on function public.hours_on(text, date) is
  'เวลาทำงานของตำแหน่งนั้น ณ วันที่กำหนด อ่านจากประวัติเวลาทำงาน · กะเฉพาะตำแหน่งมาก่อน (รอบที่ 209)';

grant execute on function public.hours_on(text, date) to authenticated;

-- ─── สรุปเวลาทำงานรายรอบใช้กะของวันนั้น ────────────────────────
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
      /* กะที่มีผลในวันของบัตรใบนั้น ไม่ใช่กะที่เพิ่งตั้งวันนี้ (รอบที่ 209) */
      cross join lateral public.hours_on(e.position, d.work_date) h
     /* วันที่มีแต่เวลาเข้า (ลืมกดออก) ก็นับมาสายได้ ชั่วโมงทำงานค่อยเป็น 0 */
     where d.in_at is not null
  ),
  per_day as (
    select c.employee_id, c.work_date,
           /* ออกหลังเที่ยงคืนของวันถัดไป (out < in) นับต่อเนื่องจากวันที่เข้างาน (รอบที่ 208) */
           case when c.out_min is null then 0 else
             greatest(0, (case when c.out_min < c.in_min then c.out_min + 1440 else c.out_min end) - c.in_min
               - case when c.in_min < c.lunch_to and c.out_min > c.lunch_from and c.out_min >= c.in_min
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
  'สรุปเวลาทำงานรายรอบ — นาทีมาสายใช้ค่าที่ฝ่ายบุคคลแก้ นับเฉพาะวันทำงาน วันที่ลืมกดออก งานข้ามคืน และกะของวันนั้น (รอบที่ 209)';

-- ─── หน้าประสิทธิภาพการเข้างานก็ใช้กะของวันนั้น ────────────────
create or replace function public.perf_attendance(p_from date, p_to date)
returns table(emp_no text, days integer, on_time integer, late integer, avg_in numeric)
language sql stable security definer set search_path = '' as $function$
  with first_in as (
    select p.employee_id, p.work_date,
           min(p.at) as in_at
      from public.punches p
     where p.type = 'in'
       and p.work_date between p_from and p_to
       /* วันหยุดและเสาร์-อาทิตย์ไม่นับเป็นวันทำงาน มาทำงานวันนั้นได้โอที ไม่ใช่สาย */
       and exists (select 1 from public.workdays_in(p_from, p_to) w where w = p.work_date)
     group by p.employee_id, p.work_date
  ),
  calc as (
    select e.emp_no,
           (extract(hour from f.in_at at time zone 'Asia/Bangkok') * 60
            + extract(minute from f.in_at at time zone 'Asia/Bangkok'))::int as in_min,
           h.start_min + h.grace_min as limit_min,
           /* ฝ่ายบุคคลแก้นาทีของวันไหนไว้ ใช้ค่านั้นเป็นตัวตัดสินว่าสายหรือไม่ */
           ed.value as edited
      from first_in f
      join public.employees e on e.id = f.employee_id
      cross join lateral public.hours_on(e.position, f.work_date) h
      left join public.time_edits ed
        on ed.employee_id = f.employee_id and ed.on_date = f.work_date and ed.kind = 'late'
  ),
  flag as (
    select c.emp_no, c.in_min,
           case when c.edited is not null then c.edited > 0 else c.in_min > c.limit_min end as is_late
      from calc c
  )
  select f.emp_no,
         count(*)::int,
         count(*) filter (where not f.is_late)::int,
         count(*) filter (where f.is_late)::int,
         round(avg(f.in_min), 0)
    from flag f
   where public.can_see_perf()
   group by f.emp_no
$function$;

comment on function public.perf_attendance(date, date) is
  'สรุปการเข้างาน — ใช้กะของวันนั้น ค่าที่ฝ่ายบุคคลแก้ และนับเฉพาะวันทำงาน (รอบที่ 209)';
