/* ═══════════════════════════════════════════════════════════════════
   รอบที่ 302 · ด่าน "ลาชนตอกบัตรต้องยืนยันก่อนปิดรอบ" ไม่ทำงานตอนปิดรอบครั้งแรก

   issue #56 — ด่านของรอบที่ 148 พลาดสองจุด

   1) trigger เป็น before update on pay_periods อย่างเดียว
      แต่ close_period (รอบที่ 213) ปิดรอบด้วย
        insert into public.pay_periods ... on conflict (month, pay_group) do update
      รอบที่ยังไม่มีแถว (= การปิดครั้งแรก ซึ่งเป็นกรณีปกติ) จึงเป็น INSERT แท้ ๆ
      trigger ไม่ทำงาน ปิดรอบหลุดทั้งที่ยังมีวันลาชนตอกบัตรค้างอยู่

   2) นับวันชนด้วยเดือนปฏิทิน (วันที่ 1 ถึงสิ้นเดือน)
      แต่รอบเวลาจริงคือ 26 ของเดือนก่อน ถึง 25 ของเดือนนี้ (payCutDay)
      วันชนช่วงต้นรอบ (26–31 ของเดือนก่อน) จึงไม่ถูกนับ และหลุดด่านไปด้วย
      ช่วงรอบใช้สูตรเดียวกับ payroll_lines — cycle_to(เดือน) ถอยหลังหนึ่งเดือนแล้วบวกหนึ่งวัน

   แก้แล้ว: ด่านทำงานทั้ง INSERT และ UPDATE และนับตามช่วงรอบจริง
   ไม่แตะ close_period — ด่านอยู่ที่ฐานข้อมูล ใครยิงคำสั่งตรงก็ต้องโดนกัน
   ═══════════════════════════════════════════════════════════════════ */

create or replace function public.period_clash_guard() returns trigger
language plpgsql set search_path = ''
as $$
declare
  v_from date;
  v_to date;
  v_left int;
begin
  /* สนใจเฉพาะตอนที่แถวนี้ "กลายเป็นปิด" — ปิดอยู่แล้วหรือยังไม่ปิด ปล่อยผ่าน */
  if not new.closed then
    return new;
  end if;
  if tg_op = 'UPDATE' and old.closed then
    return new;
  end if;

  /* ช่วงรอบจริง 26–25 ไม่ใช่เดือนปฏิทิน (สูตรเดียวกับ payroll_lines) */
  v_to := public.cycle_to(new.month);
  v_from := (v_to - interval '1 month' + interval '1 day')::date;
  v_left := public.leave_clash_count(v_from, v_to);
  if v_left > 0 then
    raise exception 'ยังมีวันลาที่มีตอกบัตรและยังไม่ได้ยืนยันอีก % วัน ปิดรอบเวลาไม่ได้', v_left
      using errcode = 'check_violation';
  end if;
  return new;
end $$;

drop trigger if exists pay_periods_clash_guard on public.pay_periods;
create trigger pay_periods_clash_guard before insert or update on public.pay_periods
  for each row execute function public.period_clash_guard();

notify pgrst, 'reload schema';
