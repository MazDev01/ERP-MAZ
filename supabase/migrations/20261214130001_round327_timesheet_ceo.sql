/*
 * ผู้บริหารต้องเห็นใบลงเวลาชุดเดียวกับฝ่ายบุคคล (รอบที่ 327)
 *
 * พบตอนไล่สายเงินเดือนทั้งเส้น (tools/qa/r327/payroll-e2e.mjs)
 * ฝ่ายบุคคลส่งยอดให้ CEO สำเร็จ แต่ CEO กดอนุมัติแล้วได้ approval_stale
 * แล้วใบอนุมัติถูกล้มทิ้ง ส่งใหม่กี่รอบก็วนอยู่อย่างนั้น
 *
 * สาเหตุ: timesheet() ให้สิทธิ์แค่ 'ของตัวเอง หรือ has_role(hr)' ลืม ceo
 * แต่ payroll_lines() ซึ่งเป็นคนคิดยอดให้สิทธิ์ทั้ง hr และ ceo
 * นาทีมาสายของ payroll_lines มาจาก timesheet() ตอน CEO คิดจึงได้ 0 ทุกคน
 * decide_payroll เทียบยอดรายคนของที่ส่งกับที่คิดสด เห็นไม่ตรงจึงล้มใบทิ้ง
 *
 * วัดบนฐานจริงเดือน พ.ย. 2569: ฝ่ายบุคคลได้ 12 แถว นาทีมาสายรวม 23
 * CEO ได้แถวของตัวเองแถวเดียว นาทีมาสายรวม 0 · ยอดสุทธิของ E12 ต่างกัน 69.70 บาท
 * บัญชี CEO จริงไม่ได้ผูกทะเบียนพนักงาน จึงได้ 0 แถว
 *
 * แก้ให้ตรงกับ payroll_lines · ไม่ได้เปิดอะไรใหม่ให้ CEO
 * เพราะ CEO เห็นยอดเงินเดือนรายคนอยู่แล้วผ่าน payroll_lines และหน้า /ceo/hr
 *
 * ของเดิมคัดลอกมาจาก pg_get_functiondef บนฐานจริง แล้วเติมเฉพาะ has_role('ceo')
 */

CREATE OR REPLACE FUNCTION public.timesheet(p_month text)
 RETURNS TABLE(employee_id uuid, emp_no text, name text, work_days integer, work_min integer, late_min integer, leave_days numeric, unpaid_days numeric, ot_hours numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
           h.start_min, h.grace_min, h.end_min as end_shift,
           /* เวลาที่ต้องมาถึงของวันนั้น — ลาคาบเวลาเข้างานก็เริ่มงานตอนลาหมด
              ถ้าลาหมดระหว่างพักเที่ยง ให้เริ่มนับที่เลิกพัก (ตรงกับ expectedInMinutes บนหน้าจอ) */
           coalesce((select case when x.lv_from <= h.start_min and x.lv_to > h.start_min
                                 then case when x.lv_to >= h.lunch_from and x.lv_to < h.lunch_to
                                           then h.lunch_to else x.lv_to end
                                 else h.start_min end
                      from public.leave_requests l2
                      cross join lateral (select
                        coalesce(l2.start_min, case l2.half when 'morning' then h.start_min
                                                            when 'afternoon' then h.lunch_to
                                                            else h.start_min end) as lv_from,
                        coalesce(l2.end_min, case l2.half when 'morning' then h.lunch_from
                                                          when 'afternoon' then h.end_min
                                                          else h.end_min end) as lv_to) x
                     where l2.employee_id = d.employee_id and l2.status = 'approved'
                       and d.work_date between l2.from_date and l2.to_date
                     order by x.lv_from limit 1), h.start_min) as expect_in,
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
  /*
   * ช่วงเวลาที่ไม่ต้องอยู่ทำงานของวันนั้น จากใบลาที่อนุมัติแล้ว (รอบที่ 260)
   * ครึ่งเช้า = ตั้งแต่เวลาเข้างานถึงเริ่มพักเที่ยง · ครึ่งบ่าย = ตั้งแต่เลิกพักถึงเวลาเลิกงาน
   * ใบที่ระบุเวลาเองใช้เวลาที่ระบุ · ใบเต็มวันคลุมทั้งกะ
   * ใช้กะของพนักงานคนนั้น (แม่บ้าน 08:00-17:00) ไม่ใช่เวลาบริษัท
   */
  lv_win as (
    select l.employee_id, d.work_date,
           coalesce(l.start_min, case l.half when 'morning' then h.start_min
                                             when 'afternoon' then h.lunch_to
                                             else h.start_min end) as lv_from,
           coalesce(l.end_min,   case l.half when 'morning' then h.lunch_from
                                             when 'afternoon' then h.end_min
                                             else h.end_min end) as lv_to
      from public.leave_requests l
      join public.employees e on e.id = l.employee_id
      join (select distinct employee_id, work_date from day_pair) d
        on d.employee_id = l.employee_id
       and d.work_date between l.from_date and l.to_date
      cross join lateral public.hours_on(e.position, d.work_date) h
     where l.status = 'approved'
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
             /*
              * ลาคลุมทั้งกะ = วันนั้นไม่ต้องมาทำงาน แวะมาตอกบัตรก็ไม่ถือว่าสาย
              * ของเดิมนับสายจากเวลาเข้างานล้วน ใบลาครึ่งวันที่อนุมัติแล้วจึงถูกเมิน
              * ลาเช้าครึ่งวันแล้วมาถึงก่อนบ่ายโมง ยังถูกหักเงินว่าสายเป็นร้อยนาที
              * (เจ้าของถาม 4 ธ.ค. 2569 — หน้าจอของพนักงานคิดถูกอยู่แล้ว ฐานข้อมูลไม่ตรงกัน)
              */
             when l.lv_from is not null and l.lv_from <= c.start_min and l.lv_to >= c.end_shift then 0
             else greatest(0, c.in_min - c.expect_in - c.grace_min)
           end as late
      from day_calc c
      left join public.time_edits ed
        on ed.employee_id = c.employee_id and ed.on_date = c.work_date and ed.kind = 'late'
      left join lv_win l
        on l.employee_id = c.employee_id and l.work_date = c.work_date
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
     /*
      * ผู้บริหารต้องเห็นชุดเดียวกับฝ่ายบุคคล (รอบที่ 327)
      *
      * payroll_lines() ให้สิทธิ์ 'e.id = my_employee_id() or has_role(hr) or has_role(ceo)'
      * แต่ตรงนี้ลืม ceo ไว้ ผลคือยอดเงินเดือนที่ CEO คิดได้ไม่เท่าที่ฝ่ายบุคคลส่ง
      * เพราะนาทีมาสายมาจากฟังก์ชันนี้ CEO จึงได้ late_min = 0 ของทุกคน
      * แล้ว decide_payroll เทียบยอดไม่ตรง ล้มใบอนุมัติทิ้งเป็น approval_stale
      * ฝ่ายบุคคลส่งใหม่กี่รอบก็วนอยู่ตรงนี้ — อนุมัติเงินเดือนไม่ได้เลย
      * ถ้าเดือนนั้นมีใครมาสายแม้แต่นาทีเดียว
      */
     and (e.id = public.my_employee_id() or public.has_role('hr') or public.has_role('ceo'))
   order by e.emp_no
$function$;
