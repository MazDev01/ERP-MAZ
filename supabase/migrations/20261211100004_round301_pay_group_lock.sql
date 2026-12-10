/*
 * รอบที่ 301 (#45) · เปลี่ยนประเภทพนักงานได้ต่อเมื่อรอบที่คาบเกี่ยวปิดจ่ายครบแล้ว
 *
 * กลุ่มจ่าย (ทดลองงาน = รายวัน · ประจำ = รายเดือน · ฝึกงาน = ไม่จ่าย) อ่านจากประเภทพนักงาน
 * ณ วันที่คิด ไม่มีประวัติ ปิดกลุ่มรายวันแล้วเปลี่ยนเป็นประจำ กลุ่มรายเดือนคิดให้อีกทั้งรอบ = จ่ายซ้ำ
 * กลับลำดับกัน ช่วงทดลองงานไม่อยู่ในกลุ่มไหนเลย = ไม่ได้เงิน
 *
 * เจ้าของยังไม่ตัดสินเรื่องวันมีผล จึงเลือกแบบรัดกุม: ห้ามเปลี่ยน จนกว่ากลุ่มเดิมและกลุ่มใหม่
 * จะปิดจ่ายครบในทุกรอบที่คาบเกี่ยวกับการทำงานของคนนั้น ได้แก่
 *   - รอบล่าสุดที่พ้นวันตัดรอบแล้ว
 *   - รอบอื่นที่เริ่มปิดไปแล้วบางส่วน (ปิดรอบเวลาหรือปิดจ่ายของกลุ่มใดกลุ่มหนึ่ง)
 * ไม่เปลี่ยนรอบจ่ายรายเดือน/รายสัปดาห์
 *
 * ด่านนี้ใช้กับคำสั่งของผู้ใช้ (มีบัญชี) คำสั่งดูแลระบบและการกู้คืนข้อมูลไม่ติด
 */

create or replace function public.pay_class(p_type text) returns text
language sql immutable set search_path = '' as $$
  select case p_type when 'probat' then 'day' when 'intern' then null else 'month' end
$$;

create or replace function public.guard_emp_type() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_old    text := public.pay_class(old.emp_type);
  v_new    text := public.pay_class(new.emp_type);
  v_today  date := (now() at time zone 'Asia/Bangkok')::date;
  v_last   text;
  v_open   text;
begin
  if auth.uid() is null or v_old is not distinct from v_new then
    return new;
  end if;

  /* เดือนของรอบล่าสุดที่พ้นวันตัดรอบแล้ว */
  v_last := to_char(v_today, 'YYYY-MM');
  if public.cycle_to(v_last) >= v_today then
    v_last := to_char(v_today - interval '1 month', 'YYYY-MM');
  end if;

  select string_agg(x.month, ', ' order by x.month) into v_open
    from (
      select v_last as month
      union
      select p.month from public.pay_periods p where p.closed
      union
      select r.month from public.payruns r where r.closed
    ) x
   where old.started_at <= public.cycle_to(x.month)
     and (old.left_at is null
          or old.left_at > (public.cycle_to(x.month) - interval '1 month')::date)
     and exists (
       select 1 from unnest(array[v_old, v_new]) g
        where g is not null
          and not exists (select 1 from public.payruns r
                           where r.month = x.month and r.pay_group = g and r.closed));

  if v_open is not null then
    raise exception 'pay_group_locked' using errcode = 'P0001',
      detail = v_open,
      hint = 'ปิดจ่ายรอบเหล่านี้ให้ครบทั้งกลุ่มเดิมและกลุ่มใหม่ก่อน จึงเปลี่ยนประเภทพนักงานได้';
  end if;
  return new;
end $$;

revoke all on function public.pay_class(text) from public, anon;
revoke all on function public.guard_emp_type() from public, anon, authenticated;

drop trigger if exists employees_pay_group_guard on public.employees;
create trigger employees_pay_group_guard before update of emp_type on public.employees
  for each row execute function public.guard_emp_type();
