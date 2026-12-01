/* ═══════════════════════════════════════════════════════════════════
   รอบที่ 178 · จำนวนวันลา ให้ฐานข้อมูลเป็นคนคิด

   ไล่หาบั๊ก (1 ธ.ค. 2569): ใบลาของวันทำงานเต็มวัน ยิงตรงใส่ days = 0.1 ก็เข้า
   ด่านเดิมตรวจแค่ว่า days > 0 และไม่เกินจำนวนวันตามปฏิทินของช่วงที่ขอ
   ไม่ได้ตรวจกับ "วันทำงานจริง" และไม่ได้บังคับกติกาครึ่งวัน/รายชั่วโมง
   ผลคือสิทธิ์วันลาถูกหักน้อยกว่าที่ลาจริง และยอดหักเงินเดือนก็เพี้ยนตาม

   รอบนี้ให้ฐานข้อมูลคิดเองเหมือนที่ทำกับชั่วโมงโอที (รอบที่ 165)
     ลาหลายวัน      → นับเฉพาะวันทำงาน (ข้ามเสาร์อาทิตย์และวันหยุดบริษัท)
     ลาครึ่งวัน     → 0.5 วัน และต้องเป็นวันเดียว
     ลาด่วนรายชั่วโมง → เทียบสัดส่วนกับชั่วโมงทำงานของวัน (หักพักเที่ยงที่คาบเกี่ยว)
     ช่วงที่ไม่มีวันทำงานเลย → ปฏิเสธ
   สูตรชุดเดียวกับที่หน้าจอใช้ (leave-dialog.tsx) ตัวเลขสองฝั่งจึงตรงกันเสมอ
   ═══════════════════════════════════════════════════════════════════ */

create or replace function public.guard_leave_request() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_route text := public.route_of('leave', new.employee_id);
  v_work  int;
  v_h     record;
  v_full  int;
  v_net   int;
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
end $$;

comment on function public.guard_leave_request() is
  'ด่านของใบลา — ฐานข้อมูลคิดจำนวนวันเองจากวันทำงานจริง ครึ่งวัน และชั่วโมงที่ลา (รอบที่ 178)';
