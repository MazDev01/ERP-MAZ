-- ─────────────────────────────────────────────────────────────────────
-- รอบจ่ายรายสัปดาห์พนักงานทดลองงาน (ME-P15) — เฟสที่ 5b: ปิดรอบจ่าย + ออกสลิป
--
-- close_week_payrun ปิดรอบจ่ายรายสัปดาห์หลัง CEO อนุมัติ แล้วสร้างบรรทัดสลิป
-- จาก week_lines (ฝั่งฐานข้อมูล ไม่รับยอดจากหน้าเว็บ) ลงตาราง payslip_lines/payslips
-- โครงเดียวกับ close_payrun รายเดือน แต่:
--   · ไม่เช็ค pay_periods (รอบสัปดาห์ไม่มีรอบเวลาแยก — เวลานิ่งเพราะสัปดาห์จบแล้ว)
--   · ไม่เรียก cycle_to และไม่ประทับใบเบิก (เบิกจ่ายคืนไปสรุปรอบเดือน ไม่เข้ารอบสัปดาห์)
--   · บรรทัดสลิปมีเฉพาะช่องรายสัปดาห์ (ค่าแรง/OT/หักสาย) — SS/เบี้ย/ปรับไปรอบเดือน
--
-- **เผยแพร่สลิป ใช้ publish_slips(week_key,'week') ของเดิม** และ
-- **เปิดรอบจ่ายกลับ ใช้ reopen_payrun(week_key,'week',why) ของเดิม** — ทั้งคู่
-- ทำงานตามคู่ (month, pay_group) อยู่แล้ว ไม่ต้องทำเวอร์ชันสัปดาห์แยก
-- (reopen แตะใบเบิกตาม paid_in ซึ่งรอบสัปดาห์ไม่เคยตั้ง จึงไม่กระทบอะไร)
-- ─────────────────────────────────────────────────────────────────────

create or replace function public.close_week_payrun(p_week date, p_sum jsonb, p_lines jsonb)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_me    uuid := public.my_employee_id();
  v_key   text := public.week_key(p_week);
  v_ap    public.pay_approvals;
  v_rows  jsonb;
  v_lines jsonb;
  v_sum   jsonb;
  v_n     int;
  v_net   numeric;
  v_who   text;
  v_bad   record;
  v_neg   jsonb;
begin
  if not public.has_role('hr') then
    return jsonb_build_object('ok', false, 'reason', 'not_hr');
  end if;
  perform pg_advisory_xact_lock(hashtext('weekrun:' || v_key));

  select * into v_ap from public.pay_approvals
   where month = v_key and pay_group = 'week' and status = 'approved';
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_approved');
  end if;
  if exists (select 1 from public.payruns where month = v_key and pay_group = 'week' and closed) then
    return jsonb_build_object('ok', false, 'reason', 'already_closed');
  end if;

  v_rows := public.week_rows(p_week);
  select count(*)::int, coalesce(round(sum((r ->> 'net')::numeric), 2), 0)
    into v_n, v_net
    from jsonb_array_elements(v_rows) r;

  /* ยอดรายคนตอนนี้ต้องเท่ากับที่ CEO เซ็นไว้ทุกคน ไม่งั้นล้มใบให้ส่งใหม่ */
  v_who := public.payroll_drift(v_ap.lines, v_rows);
  if v_who is not null or abs(v_net - v_ap.net) > 0.01 then
    perform public.void_pay_approval(v_key, 'week', 'ยอดรายคนเปลี่ยนหลัง CEO อนุมัติ ต้องส่งอนุมัติใหม่');
    return jsonb_build_object('ok', false, 'reason', 'approval_stale',
                              'employee_id', nullif(v_who, 'no_snapshot'),
                              'approved', v_ap.net, 'now', v_net);
  end if;

  /* ยอดรวมที่หน้าเว็บส่งมาต้องตรง */
  if abs(coalesce((p_sum ->> 'net')::numeric, 0) - v_net) > 0.01 then
    return jsonb_build_object('ok', false, 'reason', 'sum_mismatch',
                              'expected', v_net, 'got', (p_sum ->> 'net')::numeric);
  end if;

  /* ยอดรายคนที่หน้าเว็บส่งมาต้องตรงกับฐานข้อมูลทุกคน */
  select x.emp as employee_id, x.net as got, l.net as expected into v_bad
    from (select (e ->> 'employee_id')::uuid as emp, (e ->> 'net')::numeric as net
            from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) e) x
    left join (select (r ->> 'employee_id')::uuid as emp, (r ->> 'net')::numeric as net
                 from jsonb_array_elements(v_rows) r) l on l.emp = x.emp
   where l.emp is null or abs(x.net - l.net) > 0.01
   limit 1;
  if v_bad.employee_id is not null then
    return jsonb_build_object('ok', false, 'reason', 'line_mismatch',
                              'employee_id', v_bad.employee_id,
                              'expected', v_bad.expected, 'got', v_bad.got);
  end if;

  /* บรรทัดสลิปต้องครบทุกคนในรอบ */
  if (select count(*) from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb))) <> v_n then
    return jsonb_build_object('ok', false, 'reason', 'lines_incomplete',
                              'expected', v_n,
                              'got', (select count(*) from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb))));
  end if;

  /* สลิปติดลบปิดรอบไม่ได้ (รัดกุมเหมือนรอบเดือน) */
  select jsonb_agg(r ->> 'name') into v_neg
    from jsonb_array_elements(v_rows) r where (r ->> 'net')::numeric < 0;
  if v_neg is not null then
    return jsonb_build_object('ok', false, 'reason', 'negative_net', 'names', v_neg);
  end if;

  /* บรรทัดสลิปรายสัปดาห์ — เฉพาะช่องที่รอบสัปดาห์คิด ตัวเลขทุกช่องมาจากฐานข้อมูล */
  select coalesce(jsonb_agg(jsonb_build_object(
           'employee_id', r ->> 'employee_id',
           'net', (r ->> 'net')::numeric,
           'line', jsonb_build_object(
             'id', r ->> 'emp_no', 'name', r ->> 'name', 'pos', r ->> 'pos_key',
             'wkStart', r ->> 'wk_start', 'wkEnd', r ->> 'wk_end', 'payDate', r ->> 'pay_date',
             'days', r -> 'days', 'rate', r -> 'rate', 'base', r -> 'base', 'ot', r -> 'ot',
             'lateMin', r -> 'late_min', 'late', r -> 'late',
             'gross', (r ->> 'base')::numeric + (r ->> 'ot')::numeric, 'net', r -> 'net'))),
         '[]'::jsonb)
    into v_lines
    from jsonb_array_elements(v_rows) r;

  /* ยอดรวมของรอบ (เวอร์ชันสัปดาห์) */
  select jsonb_build_object(
           'n', v_n,
           'base', coalesce(sum((r ->> 'base')::numeric), 0),
           'ot',   coalesce(sum((r ->> 'ot')::numeric), 0),
           'late', coalesce(sum((r ->> 'late')::numeric), 0),
           'net',  v_net,
           'days', coalesce(sum((r ->> 'days')::numeric), 0),
           'lines', (select coalesce(jsonb_agg(x -> 'line'), '[]'::jsonb) from jsonb_array_elements(v_lines) x))
    into v_sum
    from jsonb_array_elements(v_rows) r;

  insert into public.payruns (month, pay_group, closed, closed_at, closed_by, sum)
  values (v_key, 'week', true, now(), v_me, v_sum)
  on conflict (month, pay_group) do update
    set closed = true, closed_at = now(), closed_by = v_me, sum = excluded.sum;

  delete from public.payslip_lines where month = v_key and pay_group = 'week';
  insert into public.payslip_lines (month, pay_group, employee_id, line, net)
  select v_key, 'week', (x ->> 'employee_id')::uuid, x -> 'line', (x ->> 'net')::numeric
    from jsonb_array_elements(v_lines) x;

  insert into public.payslips (month, pay_group, made_at)
  values (v_key, 'week', now())
  on conflict (month, pay_group) do update set made_at = now();

  insert into public.audit_log (actor, action, detail)
  values (auth.uid(), 'close_week_payrun',
          jsonb_build_object('week', v_key, 'lines', v_n, 'net', v_net));
  return jsonb_build_object('ok', true, 'lines', v_n);
end $$;

comment on function public.close_week_payrun(date, jsonb, jsonb) is
  'ปิดจ่ายรอบสัปดาห์ · ยอดรายคนต้องตรงกับที่ CEO อนุมัติ สลิปสร้างจาก week_lines (ME-P15 เฟส 5b)';

revoke execute on function public.close_week_payrun(date, jsonb, jsonb) from public, anon;
grant  execute on function public.close_week_payrun(date, jsonb, jsonb) to authenticated;
