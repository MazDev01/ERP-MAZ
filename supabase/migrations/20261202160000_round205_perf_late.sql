/* ═══════════════════════════════════════════════════════════════════
   รอบที่ 205 · หน้าประสิทธิภาพการเข้างานต้องใช้ตัวเลขหลังฝ่ายบุคคลแก้

   รายงานปัญหา ERP MAZ ข้อ ATT-P12 (ส่วนของหน้า GM)

   perf_attendance นับมาสายจากเวลาเข้างานจริงล้วน
     - ไม่อ่านค่าที่ฝ่ายบุคคลกด "แก้นาที" วันที่แก้เป็น 0 แล้วจึงยังขึ้นว่าสาย
     - นับวันเสาร์-อาทิตย์และวันหยุดที่มาทำงานเป็นวันทำงานด้วย ซึ่งไม่ถือว่าสาย
   ให้ใช้กติกาเดียวกับหน้าตรวจเวลาและการคิดเงิน (รอบที่ 201)
   ═══════════════════════════════════════════════════════════════════ */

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
      cross join lateral public.hours_of(e.position) h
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
  'สรุปการเข้างาน — ใช้ค่าที่ฝ่ายบุคคลแก้ และนับเฉพาะวันทำงาน (รอบที่ 205)';
