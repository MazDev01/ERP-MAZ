-- ─────────────────────────────────────────────────────────────────────
-- รอบจ่ายรายสัปดาห์พนักงานทดลองงาน (ME-P15) — เฟสที่ 4: สูตรคิดเงินรายสัปดาห์
--
-- เจ้าของเคาะ 29 ธ.ค. 2569: เงินที่จ่าย "รายสัปดาห์" ให้พนักงานทดลองงาน รวม
--   · ค่าแรงวันทำงาน (วันที่มาจริงในสัปดาห์ × ค่าแรงต่อวัน)
--   · ค่าล่วงเวลา (OT) ของสัปดาห์
--   · หักสาย
-- ส่วนประกันสังคม / เบี้ยเลี้ยง-incentive / รายการปรับ → ไปรวมในสรุปรายเดือน
-- (ไม่หักรายสัปดาห์) ทำในเฟสถัดไป
--
-- week_lines(p_week) คืนบรรทัดเงินรายสัปดาห์ของกลุ่มทดลองงาน สำหรับสัปดาห์
-- จันทร์–อาทิตย์ ที่ p_week ตกอยู่ — ใช้สูตร/ตัวนับชุดเดียวกับ payroll_lines
-- (worked_days_of สำหรับวันมาจริง, rate_on อ่านอัตราตามวัน, timesheet_span
-- สำหรับนาทีมาสายเฉพาะสัปดาห์นั้น) จึงได้ตัวเลขสอดคล้องกับรอบรายเดือน
--
-- net = base + ot − late (รายสัปดาห์ไม่มี SS/เบี้ย/ปรับ/ขาดงาน)
-- สิทธิ์: ด่าน RLS ในตัวเหมือน payroll_lines (my_employee_id/hr/ceo) · ให้ authenticated
-- ยืนยันด้วย tools/ci/week-lines-test.mjs
-- ─────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.week_lines(p_week date)
 RETURNS TABLE(employee_id uuid, emp_no text, name text, pos_key text,
               wk_start date, wk_end date, pay_date date,
               days numeric, rate numeric, base numeric, ot numeric,
               late_min integer, late numeric, net numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  w_from date;
  w_to   date;
  w_pay  date;
  v_hours numeric := public.pay_hours_per_day();
  v_dpm   numeric;
  v_late_fixed boolean := coalesce(public.pay_settings() #>> array['rates', 'lateMode'], '') = 'fixed';
  v_late_per   numeric := public.pay_num(array['rates', 'latePerMinute'], 0);
  v_today date := (now() at time zone 'Asia/Bangkok')::date;
begin
  select ws.wk_start, ws.wk_end, ws.pay_date into w_from, w_to, w_pay
    from public.week_span(p_week) ws;
  v_dpm := public.rate_on('workDaysPerMonth', w_to, 22);

  return query
  with emp as (
    /* เฉพาะพนักงานทดลองงาน (กลุ่มจ่ายรายสัปดาห์) ที่ยังทำงานอยู่ในสัปดาห์นั้น */
    select e.id, e.emp_no, trim(e.first_name || ' ' || e.last_name) as name,
           coalesce(nullif(e.pos_key, ''), e.position) as pos_key,
           e.started_at, e.left_at
      from public.employees e
     where e.emp_type = 'probat'
       and e.started_at <= w_to
       and (e.left_at is null or e.left_at >= w_from)
       and (e.id = public.my_employee_id() or public.has_role('hr') or public.has_role('ceo'))
  ),
  /* เงินเดือนตามสัญญา ณ วันสุดท้ายของสัปดาห์ */
  sal as (
    select e.id,
           coalesce((select s.salary from public.salary_steps s
                      where s.employee_id = e.id and s.effective <= w_to
                      order by s.effective desc, s.created_at desc limit 1), 0) as full
      from emp e
  ),
  /* วันที่มาทำงานจริงในสัปดาห์ (ตอกบัตร/ฝ่ายบุคคลยืนยัน) ไม่เกินวันนี้ */
  att as (
    select e.id,
           public.worked_days_of(
             e.id,
             greatest(w_from, e.started_at),
             least(w_to, v_today, coalesce(e.left_at, w_to))
           ) as n
      from emp e
  ),
  /* ลาไม่เต็มวันในสัปดาห์ หักสัดส่วน — เฉพาะวันทำการที่มีตอกบัตร (เหมือน payroll_lines) */
  lvp as (
    select l.employee_id as id, sum(l.days) as days
      from public.leave_requests l
      join emp e on e.id = l.employee_id
     where l.status = 'approved' and l.days < 1
       and l.from_date between greatest(w_from, e.started_at)
                           and least(w_to, v_today, coalesce(e.left_at, w_to))
       and exists (select 1 from public.workdays_in(w_from, w_to) w where w = l.from_date)
       and exists (select 1 from public.punches p
                    where p.employee_id = l.employee_id and p.type = 'in'
                      and p.work_date = l.from_date)
     group by l.employee_id
  ),
  /* ค่าล่วงเวลาในสัปดาห์ — คิดทีละใบ อัตราตามประเภทของวันนั้น (ชุดเดียวกับ payroll_lines) */
  ot_sum as (
    select o.employee_id as id,
           coalesce(sum(
             coalesce(o.approved_hours, o.hours) *
             case public.ot_kind_of(o.work_date)
               when 'public'  then public.rate_on('otPublic', o.work_date, 3)
               when 'holiday' then public.rate_on('otHoliday', o.work_date, 2)
               else public.rate_on('otAfterWork', o.work_date, 1.5)
             end
           ), 0) as weighted
      from public.ot_requests o
     where o.status = 'approved'
       and o.work_date between w_from and w_to
     group by o.employee_id
  ),
  /* นาทีมาสายเฉพาะสัปดาห์นั้น — จากแกนใบลงเวลาช่วงวัน (เฟส 3) */
  late_sum as (
    select t.employee_id as id, t.late_min
      from public.timesheet_span(w_from, w_to) t
  )
  select
    e.id, e.emp_no, e.name, e.pos_key,
    w_from, w_to, w_pay,
    calc.worked, calc.day_rate, calc.base, calc.ot, calc.late_min, calc.late, calc.net
  from emp e
  join sal on sal.id = e.id
  left join att      on att.id = e.id
  left join lvp      on lvp.id = e.id
  left join ot_sum   on ot_sum.id = e.id
  left join late_sum on late_sum.id = e.id
  cross join lateral (
    select
      round(greatest(0, coalesce(att.n, 0) - coalesce(lvp.days, 0)), 2) as worked,
      round(sal.full / nullif(v_dpm, 0), 2) as day_rate,
      sal.full / 30.0 / nullif(v_hours, 0) as per_hour
  ) b
  cross join lateral (
    select
      b.worked, b.day_rate,
      round(b.day_rate * b.worked, 2) as base,
      round(coalesce(ot_sum.weighted, 0) * b.per_hour, 2) as ot,
      coalesce(late_sum.late_min, 0) as late_min,
      round(coalesce(late_sum.late_min, 0) * case when v_late_fixed then v_late_per
                                                  else b.day_rate / nullif(v_hours, 0) / 60.0 end, 2) as late
  ) m
  cross join lateral (
    select m.worked, m.day_rate, m.base, m.ot, m.late_min, m.late,
           round(m.base + m.ot - m.late, 2) as net
  ) calc
  order by e.emp_no;
end $function$;

grant execute on function public.week_lines(date) to authenticated;
