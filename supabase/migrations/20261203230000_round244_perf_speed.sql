/*
 * หน้าประสิทธิภาพพนักงานเปิดช้า (รอบที่ 244 · ตรวจของจริง 3 ธ.ค. 2569)
 *
 * ของเดิม perf_attendance เรียก workdays_in() ซ้ำทุกแถวบัตรตอก เพื่อถามว่า
 * วันนั้นเป็นวันทำงานไหม ยิ่งบัตรตอกเยอะยิ่งช้า (วัดได้ 0.36 วินาทีตอนเริ่ม
 * และบนหน้าเว็บจริงเกิน 2 วินาทีต่อครั้ง) · คิดวันทำงานครั้งเดียวแล้ว join แทน
 * ผลลัพธ์เหมือนเดิมทุกช่วงที่ลอง
 */

create or replace function public.perf_attendance(p_from date, p_to date)
 returns table(emp_no text, days integer, on_time integer, late integer, avg_in numeric)
 language sql stable security definer set search_path to ''
as $function$
  with days as (
    /* คิดวันทำงานครั้งเดียวแล้วค่อย join — ของเดิมเรียกฟังก์ชันนี้ซ้ำทุกแถวบัตรตอก */
    select w as d from public.workdays_in(p_from, p_to) w
  ),
  first_in as (
    select p.employee_id, p.work_date, min(p.at) as in_at
      from public.punches p
      join days on days.d = p.work_date
     where p.type = 'in' and p.work_date between p_from and p_to
     group by p.employee_id, p.work_date
  ),
  calc as (
    select e.emp_no,
           (extract(hour from f.in_at at time zone 'Asia/Bangkok') * 60
            + extract(minute from f.in_at at time zone 'Asia/Bangkok'))::int as in_min,
           h.start_min + h.grace_min as limit_min,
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
  select f.emp_no, count(*)::int,
         count(*) filter (where not f.is_late)::int,
         count(*) filter (where f.is_late)::int,
         round(avg(f.in_min), 0)
    from flag f
   where public.can_see_perf()
   group by f.emp_no
$function$;
