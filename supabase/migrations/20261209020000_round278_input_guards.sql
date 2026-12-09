-- ─── ปิดช่องกรอกผิดที่ระบบเคยรับไว้เงียบ ๆ (รอบที่ 278) ─────────────
/*
 * ล่าบั๊กด้วยเคสขอบ 9 ธ.ค. 2569 แล้วเจอว่าระบบรับของที่ไม่ควรรับ 5 อย่าง
 * ทุกข้อแก้ที่ฐานข้อมูล เพราะหน้าจอกันได้แค่คนที่ใช้หน้าจอ
 *
 * 1. ใบโอทีสลับเวลาเริ่มกับเวลาเลิก (เช่น 20:00 → 18:00) ระบบคิดว่าเป็นงาน
 *    ข้ามเที่ยงคืน แล้วออกมาเป็น 22 ชั่วโมง — พิมพ์สลับทีเดียวกลายเป็นใบโอที
 *    ที่จ่ายเงินยาว 22 ชั่วโมง ด่านเดิมปล่อยเพราะกันแค่ "เกิน 24 ชั่วโมง"
 *    ของจริงกะข้ามคืนยาวสุดไม่กี่ชั่วโมง จึงตั้งเพดานใหม่ที่ 12 ชั่วโมง
 *    และให้ตั้งค่าได้ที่ rates.otMaxHours ในหน้าตั้งค่าระบบ
 *
 * 2. ใบลาลงวันก่อนวันเริ่มงานของตัวเอง และลาล่วงหน้าข้ามปี (ทดสอบแล้วรับ
 *    ใบลาวันที่ 31 ธ.ค. 2099 และ 2 ม.ค. 2020)
 *
 * 3. เหตุผลและหมายเหตุยาวเท่าไรก็ได้ (ทดสอบแล้วเก็บ 20,000 ตัวอักษรเข้าไปจริง)
 *    หน้าจอที่เอาไปแสดงพังรูป และเปลืองที่เก็บโดยไม่ได้อะไร
 *
 * 4. ลูกค้าชื่อว่าง — สร้างได้ แล้วไปโผล่เป็นแถวเปล่าในทุกหน้าที่เลือกลูกค้า
 *
 * 5. ใบเบิกของเดือนในอนาคตไกล ๆ (ทดสอบแล้วยื่นใบของเดือน ม.ค. 2030 ได้)
 *    ยื่นล่วงหน้าได้อย่างมากหนึ่งเดือน พอให้คนยื่นต้นเดือนถัดไปได้
 */
begin;

/* ── 1. เพดานชั่วโมงโอที ── */
create or replace function public.guard_ot_request()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_route text := public.route_of('ot', new.employee_id);
  /* เลิกก่อนเริ่ม = งานข้ามเที่ยงคืน บวกไปอีกวัน · เลิกเท่ากับเริ่ม = ไม่มีช่วงเวลา (ไม่ใช่ 24 ชม.) */
  v_end   int  := case when new.end_min < new.start_min then new.end_min + 1440 else new.end_min end;
  v_max   numeric := public.pay_num(array['rates', 'otMaxHours'], 12);
  v_hours numeric(5,2);
begin
  if v_route is null then
    raise exception 'no_route' using errcode = 'P0001',
      hint = 'ยังไม่ได้ตั้งสายอนุมัติโอทีของตำแหน่งนี้ — แจ้งฝ่ายบุคคล';
  end if;
  new.approver_role := v_route;

  /* ชั่วโมงคิดจากช่วงเวลาที่กรอก ไม่ใช่ตัวเลขที่หน้าจอส่งมา */
  v_hours := round((v_end - new.start_min)::numeric / 60, 2);
  if v_hours <= 0 then
    raise exception 'bad_hours' using errcode = 'P0001',
      hint = 'ช่วงเวลาที่ขอโอทีไม่ถูกต้อง';
  end if;
  /*
   * เพดานใหม่ (รอบที่ 278) — กันการพิมพ์เวลาสลับกันจนกลายเป็นกะข้ามคืนยาว ๆ
   * ใบที่ยาวเกินเพดานบอกเหตุผลไปตรง ๆ ว่าน่าจะสลับเวลากัน
   */
  if v_hours > greatest(1, least(24, v_max)) then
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

/* ── 2. ขอบเขตวันของใบลา ── */
create or replace function public.guard_leave_dates()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_start date;
begin
  select e.started_at into v_start from public.employees e where e.id = new.employee_id;

  if v_start is not null and new.from_date < v_start then
    raise exception 'before_hire' using errcode = 'P0001',
      hint = 'วันลาอยู่ก่อนวันเริ่มงานของพนักงานคนนี้';
  end if;

  /* ล่วงหน้าได้ไม่เกินหนึ่งปี — ไกลกว่านั้นคือกรอกปีผิด */
  if new.from_date > ((now() at time zone 'Asia/Bangkok')::date + 365) then
    raise exception 'too_far' using errcode = 'P0001',
      hint = 'วันลาล่วงหน้าเกินหนึ่งปี — ตรวจว่ากรอกปีถูกหรือเปล่า';
  end if;

  return new;
end $$;

drop trigger if exists leave_dates_guard on public.leave_requests;
create trigger leave_dates_guard
  before insert or update of from_date, to_date, employee_id on public.leave_requests
  for each row execute function public.guard_leave_dates();

revoke all on function public.guard_leave_dates() from public, anon, authenticated;

/* ── 3. ความยาวข้อความอิสระ ── */
alter table public.leave_requests
  add constraint leave_reason_len check (length(reason) <= 1000) not valid,
  add constraint leave_note_len check (length(coalesce(decision_note, '')) <= 1000) not valid;
alter table public.ot_requests
  add constraint ot_reason_len check (length(reason) <= 1000) not valid,
  add constraint ot_note_len check (length(coalesce(decision_note, '')) <= 1000) not valid;
alter table public.expense_claims
  add constraint claim_note_len check (length(coalesce(decision_note, '')) <= 1000) not valid;

/* ── 4. เดือนของใบเบิกต้องไม่ไกลเกินไป ── */
create or replace function public.guard_claim_month()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now date := (now() at time zone 'Asia/Bangkok')::date;
  v_m   date;
begin
  if new.month !~ '^\d{4}-\d{2}$' then
    raise exception 'bad_month' using errcode = 'P0001', hint = 'เดือนของใบเบิกไม่ถูกต้อง';
  end if;
  v_m := (new.month || '-01')::date;
  /* ยื่นล่วงหน้าได้อย่างมากเดือนถัดไป · ย้อนหลังได้ไม่เกินสามปี */
  if v_m > (date_trunc('month', v_now) + interval '1 month')::date then
    raise exception 'month_too_far' using errcode = 'P0001',
      hint = 'ยื่นใบเบิกล่วงหน้าได้อย่างมากเดือนถัดไป — ตรวจว่ากรอกปีถูกหรือเปล่า';
  end if;
  if v_m < (date_trunc('month', v_now) - interval '3 years')::date then
    raise exception 'month_too_old' using errcode = 'P0001',
      hint = 'เดือนของใบเบิกเก่าเกินสามปี — ตรวจว่ากรอกปีถูกหรือเปล่า';
  end if;
  return new;
end $$;

drop trigger if exists claim_month_guard on public.expense_claims;
create trigger claim_month_guard
  before insert or update of month on public.expense_claims
  for each row execute function public.guard_claim_month();

revoke all on function public.guard_claim_month() from public, anon, authenticated;

/* ── 5. ลูกค้าต้องมีชื่อ ── */
update public.customers set name = 'ไม่ระบุชื่อ (' || code || ')' where btrim(name) = '';
alter table public.customers
  add constraint customer_name_not_blank check (btrim(name) <> '') not valid;

commit;
