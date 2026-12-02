/* ═══════════════════════════════════════════════════════════════════
   รอบที่ 203 · เติมเวลาเข้างานซ้ำในวันที่ยังไม่ได้ตอกออก ไม่ได้

   รายงานปัญหา ERP MAZ ข้อ ATT-P27 (ผลกระทบมาก) — ส่วนของการเติมซ้ำ

   hr_add_punch ใส่แถวทันทีโดยไม่ดูว่าวันนั้นมีอะไรอยู่แล้ว
   ฝ่ายบุคคลจึงเติม "เวลาเข้างาน" ซ้ำในวันที่มีเวลาเข้าค้างอยู่ได้
   วันนั้นก็ยังเป็นวันลืมกดออกเหมือนเดิม และตอนคิดเงินวันนั้นถูกข้ามไป

   กติกาเดียวกับการตอกบัตรของพนักงาน (clock_punch): เข้าแล้วต้องออกก่อนถึงเข้าใหม่
   ═══════════════════════════════════════════════════════════════════ */

create or replace function public.hr_add_punch(p_employee uuid, p_type text, p_at timestamptz, p_why text)
returns jsonb
language plpgsql security definer set search_path = '' as $function$
declare
  v_me   uuid := public.my_employee_id();
  v_why  text := coalesce(trim(p_why), '');
  v_day  date := (p_at at time zone 'Asia/Bangkok')::date;
  v_last text;
  v_row  public.punches;
begin
  if not public.has_role('hr') then
    return jsonb_build_object('ok', false, 'reason', 'not_hr');
  end if;
  if p_type not in ('in', 'out') then
    return jsonb_build_object('ok', false, 'reason', 'bad_type');
  end if;
  if v_why = '' then
    return jsonb_build_object('ok', false, 'reason', 'need_reason');
  end if;
  if p_at > clock_timestamp() then
    return jsonb_build_object('ok', false, 'reason', 'future');
  end if;
  /* รอบที่ปิดไปแล้วแก้ไม่ได้ ยอดที่ปิดไว้จะขยับ */
  if v_day <= coalesce(public.payroll_locked_until(), '1900-01-01'::date) then
    return jsonb_build_object('ok', false, 'reason', 'period_closed',
                              'locked_until', public.payroll_locked_until());
  end if;

  /* ลำดับของวันนั้นต้องสลับเข้า-ออก เหมือนการตอกบัตรของพนักงานเอง */
  select p.type into v_last
    from public.punches p
   where p.employee_id = p_employee and p.work_date = v_day
   order by p.at desc limit 1;

  if v_last = p_type then
    return jsonb_build_object('ok', false,
      'reason', case when p_type = 'in' then 'already_in' else 'already_out' end);
  end if;
  if v_last is null and p_type = 'out' then
    return jsonb_build_object('ok', false, 'reason', 'no_open_punch_in');
  end if;

  insert into public.punches (employee_id, type, at, work_date, geo_status, note,
                              by_hr, hr_why, created_by)
  values (p_employee, p_type, p_at, v_day, 'off', '', true, v_why, auth.uid())
  returning * into v_row;

  insert into public.audit_log (actor, action, target, detail)
  values (auth.uid(), 'hr_add_punch', p_employee,
          jsonb_build_object('type', p_type, 'at', p_at, 'why', v_why));

  return jsonb_build_object('ok', true, 'punch', to_jsonb(v_row));
end $function$;

comment on function public.hr_add_punch(uuid, text, timestamptz, text) is
  'ฝ่ายบุคคลเติมเวลาให้พนักงาน — ลำดับเข้า-ออกของวันต้องสลับกัน (รอบที่ 203)';
