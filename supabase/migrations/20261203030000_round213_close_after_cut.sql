/* ═══════════════════════════════════════════════════════════════════
   รอบที่ 213 · ปิดรอบเวลาได้ตั้งแต่วันถัดจากวันตัดรอบ

   รายงานปัญหา ERP MAZ ข้อ ATT-P21 (เจ้าของเลือก "รอให้วันจบ" 2 ธ.ค. 2569)
   ของเดิมปิดได้ตั้งแต่เช้าวันตัดรอบ ซึ่งการตอกบัตรของวันนั้นยังเกิดได้ทั้งวัน
   ═══════════════════════════════════════════════════════════════════ */

create or replace function public.close_period(p_month text, p_group text, p_sum jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_me  uuid := public.my_employee_id();
  v_end date := public.cycle_to(p_month);
begin
  if not public.has_role('hr') then
    return jsonb_build_object('ok', false, 'reason', 'not_hr');
  end if;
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
end $function$
;
