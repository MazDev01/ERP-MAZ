-- ─────────────────────────────────────────────────────────────────────
-- รอบจ่ายรายสัปดาห์พนักงานทดลองงาน (ME-P15) — เฟสที่ 5a: ส่งยอด + CEO อนุมัติ
--
-- สถานะรอบสัปดาห์ใช้ตารางร่วมกับรอบรายเดือน (payruns/pay_approvals/payslips)
-- โดยคอลัมน์ month = คีย์รอบสัปดาห์ 'YYYY-MM-DD' (วันจันทร์ต้นสัปดาห์) และ
-- pay_group = 'week' (ผ่อน CHECK ไว้แล้วเฟส 2) · **ไม่ใช้ pay_periods สำหรับ
-- รอบสัปดาห์** จึงไม่โดน period_clash_guard/cycle_to ที่ผูกรูปแบบ 'YYYY-MM'
-- และ RPC ชุดนี้ไม่เรียก cycle_to เลย — คิดช่วงด้วย week_span/week_lines ล้วน
--
-- เฟส 5a: ส่งยอดให้ CEO (send_week_payroll) → CEO อนุมัติ/ตีกลับ (decide_week_payroll)
-- ตัวตรวจยอด week_rows(p_week) ใช้ week_lines (เฟส 4) · กันยอดเปลี่ยนหลังส่งด้วย
-- payroll_drift ตัวเดิม (snapshot เก็บใน pay_approvals.lines)
-- ปิดรอบจ่าย/ออกสลิป/สรุปรายเดือน อยู่เฟสถัดไป
-- ─────────────────────────────────────────────────────────────────────

-- แถวเงินรายสัปดาห์เป็น jsonb ไว้เทียบ snapshot (ฝั่งเซิร์ฟเวอร์เท่านั้น)
create or replace function public.week_rows(p_week date)
returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(l) order by l.emp_no), '[]'::jsonb)
    from public.week_lines(p_week) l
$$;
revoke all on function public.week_rows(date) from public, anon, authenticated;

-- ฝ่ายบุคคลส่งยอดรอบสัปดาห์ให้ CEO อนุมัติ
create or replace function public.send_week_payroll(p_week date, p_people int, p_net numeric)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_me   uuid := public.my_employee_id();
  v_key  text := public.week_key(p_week);
  v_end  date;
  v_rows jsonb;
  v_n    int;
  v_net  numeric;
begin
  if not public.has_role('hr') then
    return jsonb_build_object('ok', false, 'reason', 'not_hr');
  end if;
  perform pg_advisory_xact_lock(hashtext('weekrun:' || v_key));

  /* ส่งได้เมื่อสัปดาห์จบแล้ว (เวลางานนิ่ง ไม่ส่งยอดสัปดาห์ที่ยังไม่หมด) */
  select ws.wk_end into v_end from public.week_span(p_week) ws;
  if v_end >= (now() at time zone 'Asia/Bangkok')::date then
    return jsonb_build_object('ok', false, 'reason', 'not_due');
  end if;

  if exists (select 1 from public.payruns r
              where r.month = v_key and r.pay_group = 'week' and r.closed) then
    return jsonb_build_object('ok', false, 'reason', 'already_closed');
  end if;

  v_rows := public.week_rows(p_week);
  select count(*), coalesce(sum((r ->> 'net')::numeric), 0)
    into v_n, v_net
    from jsonb_array_elements(v_rows) r;

  if abs(coalesce(p_net, 0) - v_net) > 0.01 then
    return jsonb_build_object('ok', false, 'reason', 'sum_mismatch', 'expected', v_net, 'got', p_net);
  end if;

  insert into public.pay_approvals
    (month, pay_group, status, people, net, ss, sent_by, sent_at, reason, void_why, lines, absent)
  values
    (v_key, 'week', 'waiting', v_n, v_net, 0, v_me, now(), '', '',
     (select jsonb_object_agg(r ->> 'employee_id', (r ->> 'net')::numeric)
        from jsonb_array_elements(v_rows) r),
     '{}'::jsonb)
  on conflict (month, pay_group) do update
    set status = 'waiting', people = excluded.people, net = excluded.net, ss = excluded.ss,
        sent_by = excluded.sent_by, sent_at = excluded.sent_at, reason = '', void_why = '',
        decided_by = null, decided_at = null, lines = excluded.lines, absent = excluded.absent;

  return jsonb_build_object('ok', true, 'people', v_n, 'net', v_net);
end $$;

-- CEO อนุมัติ/ตีกลับยอดรอบสัปดาห์ — กันยอดเปลี่ยนหลังส่ง (approval_stale)
create or replace function public.decide_week_payroll(p_week date, p_ok boolean, p_why text default '')
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_key text := public.week_key(p_week);
  v_ap  record;
begin
  if not public.has_role('ceo') then
    return jsonb_build_object('ok', false, 'reason', 'not_ceo');
  end if;
  if not p_ok and length(trim(coalesce(p_why, ''))) = 0 then
    return jsonb_build_object('ok', false, 'reason', 'need_reason');
  end if;
  perform pg_advisory_xact_lock(hashtext('weekrun:' || v_key));

  if exists (select 1 from public.payruns r
              where r.month = v_key and r.pay_group = 'week' and r.closed) then
    return jsonb_build_object('ok', false, 'reason', 'already_closed');
  end if;

  select * into v_ap from public.pay_approvals a
   where a.month = v_key and a.pay_group = 'week' and a.status = 'waiting';
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_waiting');
  end if;

  /* อนุมัติ: ยอดต้องไม่ขยับจากตอนส่ง ไม่งั้นล้มใบทิ้งให้ฝ่ายบุคคลส่งใหม่ */
  if p_ok and public.payroll_drift(v_ap.lines, public.week_rows(p_week)) is not null then
    perform public.void_pay_approval(v_key, 'week', 'ยอดเปลี่ยนหลังส่ง');
    return jsonb_build_object('ok', false, 'reason', 'approval_stale');
  end if;

  update public.pay_approvals
     set status = case when p_ok then 'approved' else 'rejected' end,
         decided_by = public.my_employee_id(), decided_at = now(), reason = coalesce(p_why, '')
   where month = v_key and pay_group = 'week';

  return jsonb_build_object('ok', true, 'status', case when p_ok then 'approved' else 'rejected' end);
end $$;
