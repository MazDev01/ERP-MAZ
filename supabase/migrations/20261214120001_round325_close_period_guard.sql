/*
 * ปิดรอบเวลาต้องตรวจเดือนกับกลุ่มก่อนเขียน (รอบที่ 325)
 *
 * พบตอนไล่ตรวจว่าใครสั่งงานอะไรได้ (รอบที่ 323) แล้วลองค่าที่ส่งมาผิดรูปแบบ
 *   close_period('2026-11', 'zz-bad', ...)  → error ดิบ 23514 จากด่านของตาราง
 *   close_period('ไม่ใช่เดือน', 'month', ...) → error ดิบ 22007 จาก cycle_to ในบล็อก declare
 *   เดือนว่างหรือกลุ่มว่าง                   → error ดิบ 23514 เช่นกัน
 *
 * ไม่มีผลกับข้อมูล เพราะด่านของตารางกันการเขียนไว้ได้จริง
 * แต่ฟังก์ชันเปิดให้ authenticated เรียกตรงได้ ค่าที่ส่งมาจึงไว้ใจไม่ได้
 * และ error ดิบไม่บอกคนใช้ว่าผิดตรงไหน ต่างจากที่อื่นในระบบที่ตอบเหตุผลเสมอ
 *
 * ที่สำคัญกว่า: cycle_to อยู่ในบล็อก declare จึงทำงานก่อนด่านสิทธิ์
 * เดือนมั่วจึงพังได้โดยไม่ต้องเป็นฝ่ายบุคคลด้วยซ้ำ ย้ายมาคำนวณหลังตรวจแล้ว
 *
 * ของเดิมคัดลอกมาจาก pg_get_functiondef บนฐานจริง แล้วเติมเฉพาะด่านตรวจค่า
 */

CREATE OR REPLACE FUNCTION public.close_period(p_month text, p_group text, p_sum jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_me  uuid := public.my_employee_id();
  v_end date;
begin
  if not public.has_role('hr') then
    return jsonb_build_object('ok', false, 'reason', 'not_hr');
  end if;
  /*
   * ตรวจค่าที่ส่งมาก่อนแตะข้อมูล (รอบที่ 325)
   *
   * ตารางมีด่านของตัวเองอยู่แล้ว (month ตรงรูปแบบ · pay_group เป็น month หรือ day)
   * แต่ด่านของตารางทำงานตอน insert จึงเด้งออกมาเป็น error ดิบ 23514 แทนที่จะเป็นเหตุผล
   * และ cycle_to(p_month) ของเดิมอยู่ในบล็อก declare จึงพังด้วย 22007 ก่อนถึงด่านสิทธิ์ด้วยซ้ำ
   * ฟังก์ชันนี้เปิดให้ authenticated เรียกตรงได้ ค่าที่ส่งมาจึงไว้ใจไม่ได้
   */
  if coalesce(p_month, '') !~ '^\d{4}-\d{2}$' then
    return jsonb_build_object('ok', false, 'reason', 'bad_month');
  end if;
  if coalesce(p_group, '') not in ('month', 'day') then
    return jsonb_build_object('ok', false, 'reason', 'bad_group');
  end if;
  v_end := public.cycle_to(p_month);
  if exists (select 1 from public.pay_periods where month = p_month and pay_group = p_group and closed) then
    return jsonb_build_object('ok', false, 'reason', 'already_closed');
  end if;
  /* ยังไม่ถึงวันตัดรอบ = ข้อมูลยังไม่ครบเดือน ปิดไปก็ต้องมาแก้ทีหลังซึ่งทำไม่ได้แล้ว */
  /* ปิดได้ตั้งแต่วันถัดจากวันตัดรอบ — วันตัดรอบเองยังตอกบัตรได้จนเย็น (รอบที่ 213) */
  if v_end >= (now() at time zone 'Asia/Bangkok')::date then
    return jsonb_build_object('ok', false, 'reason', 'not_due', 'cycle_to', v_end);
  end if;

  insert into public.pay_periods (month, pay_group, closed, closed_at, closed_by)
  values (p_month, p_group, true, now(), v_me)
  on conflict (month, pay_group) do update
    set closed = true, closed_at = now(), closed_by = v_me;

  insert into public.audit_log (actor, action, detail)
  values (auth.uid(), 'close_period', jsonb_build_object('month', p_month, 'group', p_group));
  return jsonb_build_object('ok', true);
end $function$;
