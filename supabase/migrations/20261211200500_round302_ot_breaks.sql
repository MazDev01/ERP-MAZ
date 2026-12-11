-- ─── ชั่วโมงโอทีหักเวลาพักในฐานข้อมูลด้วย (รอบที่ 302 · #47) ──────────
/*
 * หน้าเว็บหักพักกลางวันและพักเย็น (otHours ใน src/lib/ot-data.ts) แต่ guard_ot_request
 * เก็บช่วงเวลาดิบ ผู้อนุมัติที่ไม่แก้ชั่วโมงจึงอนุมัติ — และจ่าย — เกินจริง
 *
 * ot_net_hours ใช้กติกาเดียวกับ otHours()
 *   พักกลางวัน = lunchStart–lunchEnd (ตั้งค่าระบบ ไม่มีก็ work_hours)
 *   พักเย็น    = เลิกงานของตำแหน่งนั้น → เลิกงาน + (otStart − end ของบริษัท)
 * ใบข้ามเที่ยงคืน p_end เกิน 1440 จึงหักช่วงพักของวันถัดไปด้วย
 *
 * ไม่แตะอัตราและสูตรเงิน เปลี่ยนเฉพาะจำนวนชั่วโมงที่เก็บ
 * ต่อ guard_ot_request จากนิยามของรอบที่ 278
 */
begin;

create or replace function public.ot_net_hours(p_position text, p_start int, p_end int) returns numeric
language sql stable security definer set search_path = ''
as $$
  with h as (select * from public.hours_of(p_position)),
  s as (select coalesce((select data->'schedule' from public.system_settings limit 1), '{}'::jsonb) sc),
  ot as (
    select greatest(0, least(1440, h.end_min
             + coalesce(public.hhmm_min(nullif(s.sc->>'otStart', '')), 1140)
             - coalesce(public.hhmm_min(nullif(s.sc->>'end', '')), 1080))) as from_min
      from h, s
  ),
  brk as (
    select b.f + d.day as f, b.t + d.day as t
      from h, ot,
           lateral (values (h.lunch_from, h.lunch_to), (h.end_min, ot.from_min)) b(f, t),
           (values (0), (1440)) d(day)
  )
  select round(greatest(0, p_end - p_start
           - coalesce(sum(greatest(0, least(p_end, brk.t) - greatest(p_start, brk.f))), 0))::numeric / 60, 2)
    from brk
$$;

revoke all on function public.ot_net_hours(text, int, int) from public, anon;
grant execute on function public.ot_net_hours(text, int, int) to authenticated, service_role;

create or replace function public.guard_ot_request()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_route text := public.route_of('ot', new.employee_id);
  /* เลิกก่อนเริ่ม = งานข้ามเที่ยงคืน บวกไปอีกวัน · เลิกเท่ากับเริ่ม = ไม่มีช่วงเวลา (ไม่ใช่ 24 ชม.) */
  v_end   int  := case when new.end_min < new.start_min then new.end_min + 1440 else new.end_min end;
  v_max   numeric := public.pay_num(array['rates', 'otMaxHours'], 12);
  /* ช่วงเวลาที่กรอก (ยังไม่หักพัก) — ใช้จับเวลาสลับกัน */
  v_span  numeric := round((v_end - new.start_min)::numeric / 60, 2);
  v_hours numeric(5,2);
begin
  if v_route is null then
    raise exception 'no_route' using errcode = 'P0001',
      hint = 'ยังไม่ได้ตั้งสายอนุมัติโอทีของตำแหน่งนี้ — แจ้งฝ่ายบุคคล';
  end if;
  new.approver_role := v_route;

  /* ชั่วโมงคิดจากช่วงเวลาที่กรอกหักเวลาพัก ไม่ใช่ตัวเลขที่หน้าจอส่งมา (รอบที่ 302) */
  v_hours := public.ot_net_hours(
    (select e.position from public.employees e where e.id = new.employee_id),
    new.start_min, v_end);
  if v_span <= 0 or v_hours <= 0 then
    raise exception 'bad_hours' using errcode = 'P0001',
      hint = 'ช่วงเวลาที่ขอโอทีไม่ถูกต้อง หรืออยู่ในเวลาพักทั้งหมด';
  end if;
  /*
   * เพดานใหม่ (รอบที่ 278) — กันการพิมพ์เวลาสลับกันจนกลายเป็นกะข้ามคืนยาว ๆ
   * ใบที่ยาวเกินเพดานบอกเหตุผลไปตรง ๆ ว่าน่าจะสลับเวลากัน
   */
  if v_span > greatest(1, least(24, v_max)) then
    raise exception 'ot_too_long' using errcode = 'P0001',
      hint = 'ช่วงเวลาที่ขอยาวผิดปกติ — ตรวจว่าสลับเวลาเริ่มกับเวลาเลิกหรือเปล่า';
  end if;
  new.hours := v_hours;

  /* กดรัวสองแท็บพร้อมกันต้องเห็นกันและกัน */
  perform pg_advisory_xact_lock(hashtext('ot:' || new.employee_id::text || ':' || new.work_date::text));

  /* ช่วงเวลาซ้อนกับใบที่ยังรอหรืออนุมัติแล้วในวันเดียวกัน — ข้ามเที่ยงคืนนับต่อเป็นนาทีที่เกิน 1440 */
  if exists (
    select 1 from public.ot_requests o
     where o.employee_id = new.employee_id
       and o.work_date = new.work_date
       and o.status in ('pending', 'approved')
       and o.start_min < v_end
       and (case when o.end_min <= o.start_min then o.end_min + 1440 else o.end_min end) > new.start_min
  ) then
    raise exception 'ot_overlap' using errcode = 'P0001',
      hint = 'มีใบโอทีของช่วงเวลานี้อยู่แล้ว';
  end if;
  return new;
end $$;

/*
 * ใบที่ยังรออนุมัติถูกเก็บเป็นชั่วโมงดิบไว้แล้ว ปรับให้ตรงก่อนมีคนกดอนุมัติ
 * ใบที่อนุมัติไปแล้วไม่แตะ — เป็นยอดที่ตัดสิน (และอาจจ่าย) ไปแล้ว
 * ใบโอทีล็อกชั่วโมงไว้ด้วยทริกเกอร์ จึงปิดตัวนั้นเฉพาะช่วงปรับ
 */
alter table public.ot_requests disable trigger ot_lock_edit;

with fix as (
  select o.id, public.ot_net_hours(e.position, o.start_min,
           case when o.end_min < o.start_min then o.end_min + 1440 else o.end_min end) as net
    from public.ot_requests o
    join public.employees e on e.id = o.employee_id
   where o.status = 'pending'
)
update public.ot_requests o
   set hours = fix.net
  from fix
 where o.id = fix.id and fix.net > 0 and fix.net < o.hours;

alter table public.ot_requests enable trigger ot_lock_edit;

commit;

notify pgrst, 'reload schema';
