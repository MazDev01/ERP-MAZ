/*
 * รอบที่ 301 (#29) · สิ่งที่ CEO อนุมัติรายคน = สิ่งที่จ่ายจริง
 *
 * ของเดิมล็อกแค่ยอดสุทธิรวมของกลุ่ม ฝ่ายบุคคลจึงย้ายเงินจากคนหนึ่งไปอีกคนหลังอนุมัติได้
 * บรรทัดสลิปที่พนักงานเห็นก็เก็บตามที่หน้าเว็บส่งมา และสลิปติดลบก็ปิดรอบได้
 *
 *  1. send_payroll เก็บยอดรายคน (และวันขาดงานที่ใช้คิด) ไว้กับใบอนุมัติ
 *  2. decide_payroll / close_payrun คิดใหม่แล้วเทียบรายคน ไม่ตรง = approval_stale
 *     และคืนใบเป็นร่าง ฝ่ายบุคคลจะได้ส่งใหม่ได้
 *  3. แก้รายการปรับปรุง/เงินเพิ่มของรอบที่ส่งแล้ว = การอนุมัติโมฆะทันที · รอบที่จ่ายแล้วแก้ไม่ได้
 *  4. บรรทัดสลิปและยอดรวมของรอบ สร้างจาก payroll_lines ไม่รับจากหน้าเว็บ
 *  5. วันขาดงานติดลบไม่รับ · มีสลิปติดลบ = ปิดรอบไม่ได้ พร้อมบอกชื่อ
 *     (เจ้าของยังไม่ตัดสินว่าจะยกยอดหรือไม่ จึงเลือกแบบรัดกุมไว้ก่อน)
 *
 * ไม่แตะสูตรเงิน — payroll_lines ไม่ถูกแก้
 */

alter table public.pay_approvals
  add column if not exists lines  jsonb,
  add column if not exists absent jsonb;

comment on column public.pay_approvals.lines  is 'ยอดสุทธิรายคน ณ ตอนส่งให้ CEO {employee_id: net} (รอบที่ 301)';
comment on column public.pay_approvals.absent is 'วันขาดงานรายคนที่ใช้คิดยอดที่ส่ง {employee_id: วัน} (รอบที่ 301)';

/* วันขาดงานที่ส่งมาต้องไม่ติดลบ — ติดลบคือการเติมเงินโดยไม่มีรายการให้ตรวจ */
create or replace function public.absent_ok(p_absent jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select not exists (select 1 from jsonb_each_text(coalesce(p_absent, '{}'::jsonb)) e
                      where e.value::numeric < 0)
$$;

/*
 * คนแรกที่ยอดตอนนี้ไม่เท่ากับยอดที่ส่งให้ CEO — ว่าง = ตรงกันทุกคน
 * ใบอนุมัติที่ไม่มียอดรายคน (ส่งก่อนรอบนี้) ถือว่าไม่ตรง ต้องส่งใหม่
 * ใช้ภายใน security definer เท่านั้น
 */
create or replace function public.payroll_drift(p_snapshot jsonb, p_rows jsonb)
returns text
language sql immutable set search_path = '' as $$
  select case when p_snapshot is null then 'no_snapshot' else (
    select coalesce(a.emp, b.emp)
      from (select key as emp, value::numeric as net from jsonb_each_text(p_snapshot)) a
      full join (select r ->> 'employee_id' as emp, (r ->> 'net')::numeric as net
                   from jsonb_array_elements(p_rows) r) b on a.emp = b.emp
     where a.emp is null or b.emp is null or abs(a.net - b.net) > 0.01
     limit 1
  ) end
$$;

/* บรรทัดของกลุ่มหนึ่งเป็น jsonb ก้อนเดียว — คิดครั้งเดียว ใช้ทั้งตรวจและเก็บ */
create or replace function public.payroll_rows(p_month text, p_group text, p_absent jsonb)
returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(l) order by l.emp_no), '[]'::jsonb)
    from public.payroll_lines(p_month, '{}'::jsonb, coalesce(p_absent, '{}'::jsonb)) l
   where l.pay_group = p_group
$$;

revoke all on function public.absent_ok(jsonb) from public, anon, authenticated;
revoke all on function public.payroll_drift(jsonb, jsonb) from public, anon, authenticated;
revoke all on function public.payroll_rows(text, text, jsonb) from public, anon, authenticated;

create or replace function public.send_payroll(
  p_month      text,
  p_group      text,
  p_people     int,
  p_net        numeric,
  p_ss         numeric,
  p_commission jsonb default '{}'::jsonb,
  p_absent     jsonb default '{}'::jsonb
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_me    uuid := public.my_employee_id();
  v_rows  jsonb;
  v_n     int;
  v_net   numeric;
  v_ss    numeric;
begin
  if not public.has_role('hr') then
    return jsonb_build_object('ok', false, 'reason', 'not_hr');
  end if;
  perform pg_advisory_xact_lock(hashtext('payrun:' || p_month || ':' || p_group));
  /* ต้องปิดรอบเวลาทำงานก่อน ไม่งั้นยอดยังขยับได้ */
  if not exists (select 1 from public.pay_periods where month = p_month and pay_group = p_group and closed) then
    return jsonb_build_object('ok', false, 'reason', 'period_open');
  end if;
  if not public.absent_ok(p_absent) then
    return jsonb_build_object('ok', false, 'reason', 'bad_absent');
  end if;

  v_rows := public.payroll_rows(p_month, p_group, p_absent);
  select count(*)::int,
         coalesce(round(sum((r ->> 'net')::numeric), 2), 0),
         coalesce(round(sum((r ->> 'ss')::numeric), 2), 0)
    into v_n, v_net, v_ss
    from jsonb_array_elements(v_rows) r;

  if abs(coalesce(p_net, 0) - v_net) > 0.01 then
    return jsonb_build_object('ok', false, 'reason', 'sum_mismatch',
                              'expected', v_net, 'got', p_net);
  end if;

  insert into public.pay_approvals
    (month, pay_group, status, people, net, ss, sent_by, sent_at, reason, void_why, lines, absent)
  values (p_month, p_group, 'waiting', v_n, v_net, v_ss, v_me, now(), '', '',
          (select coalesce(jsonb_object_agg(r ->> 'employee_id', (r ->> 'net')::numeric), '{}'::jsonb)
             from jsonb_array_elements(v_rows) r),
          coalesce(p_absent, '{}'::jsonb))
  on conflict (month, pay_group) do update
    set status = 'waiting', people = excluded.people, net = excluded.net, ss = excluded.ss,
        sent_by = v_me, sent_at = now(), decided_by = null, decided_at = null,
        reason = '', void_why = '', lines = excluded.lines, absent = excluded.absent;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.decide_payroll(p_month text, p_group text, p_ok boolean, p_why text default '')
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_me  uuid := public.my_employee_id();
  v_why text := coalesce(trim(p_why), '');
  v_ap  public.pay_approvals;
  v_who text;
begin
  if not (public.has_role('ceo')) then
    return jsonb_build_object('ok', false, 'reason', 'not_ceo');
  end if;
  if not p_ok and v_why = '' then
    return jsonb_build_object('ok', false, 'reason', 'need_reason');
  end if;
  perform pg_advisory_xact_lock(hashtext('payrun:' || p_month || ':' || p_group));

  select * into v_ap from public.pay_approvals
   where month = p_month and pay_group = p_group and status = 'waiting';
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_waiting');
  end if;

  /* จอของ CEO คิดสดจากฐานข้อมูล ถ้าตัวเลขขยับหลังส่ง สิ่งที่จะเซ็นไม่ใช่สิ่งที่ฝ่ายบุคคลส่ง */
  if p_ok then
    v_who := public.payroll_drift(v_ap.lines, public.payroll_rows(p_month, p_group, v_ap.absent));
    if v_who is not null then
      perform public.void_pay_approval(p_month, p_group, 'ยอดรายคนเปลี่ยนหลังส่งให้ CEO ต้องส่งอนุมัติใหม่');
      return jsonb_build_object('ok', false, 'reason', 'approval_stale');
    end if;
  end if;

  update public.pay_approvals
     set status = case when p_ok then 'approved' else 'rejected' end,
         decided_by = v_me, decided_at = now(), reason = v_why
   where month = p_month and pay_group = p_group and status = 'waiting';

  insert into public.audit_log (actor, action, detail)
  values (auth.uid(), 'decide_payroll',
          jsonb_build_object('month', p_month, 'group', p_group, 'ok', p_ok, 'why', v_why));
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.close_payrun(
  p_month      text,
  p_group      text,
  p_sum        jsonb,
  p_lines      jsonb,
  p_commission jsonb default '{}'::jsonb,
  p_absent     jsonb default '{}'::jsonb
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_me    uuid := public.my_employee_id();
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
  perform pg_advisory_xact_lock(hashtext('payrun:' || p_month || ':' || p_group));
  if not exists (select 1 from public.pay_periods where month = p_month and pay_group = p_group and closed) then
    return jsonb_build_object('ok', false, 'reason', 'period_open');
  end if;
  select * into v_ap from public.pay_approvals
   where month = p_month and pay_group = p_group and status = 'approved';
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_approved');
  end if;
  if exists (select 1 from public.payruns where month = p_month and pay_group = p_group and closed) then
    return jsonb_build_object('ok', false, 'reason', 'already_closed');
  end if;
  if not public.absent_ok(p_absent) then
    return jsonb_build_object('ok', false, 'reason', 'bad_absent');
  end if;

  v_rows := public.payroll_rows(p_month, p_group, p_absent);
  select count(*)::int, coalesce(round(sum((r ->> 'net')::numeric), 2), 0)
    into v_n, v_net
    from jsonb_array_elements(v_rows) r;

  /* ยอดรายคนตอนนี้ต้องเท่ากับที่ CEO เซ็นไว้ทุกคน */
  v_who := public.payroll_drift(v_ap.lines, v_rows);
  if v_who is not null or abs(v_net - v_ap.net) > 0.01 then
    perform public.void_pay_approval(p_month, p_group, 'ยอดรายคนเปลี่ยนหลัง CEO อนุมัติ ต้องส่งอนุมัติใหม่');
    return jsonb_build_object('ok', false, 'reason', 'approval_stale',
                              'employee_id', nullif(v_who, 'no_snapshot'),
                              'approved', v_ap.net, 'now', v_net);
  end if;

  /* และยอดที่หน้าเว็บส่งมาต้องตรงกับทั้งสองค่า */
  if abs(coalesce((p_sum ->> 'net')::numeric, 0) - v_net) > 0.01 then
    return jsonb_build_object('ok', false, 'reason', 'sum_mismatch',
                              'expected', v_net, 'got', (p_sum ->> 'net')::numeric);
  end if;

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

  /* บรรทัดสลิปต้องครบทุกคนในกลุ่ม ไม่ใช่ส่งมาคนเดียวแล้วปิดรอบได้ */
  if (select count(*) from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb))) <> v_n then
    return jsonb_build_object('ok', false, 'reason', 'lines_incomplete',
                              'expected', v_n,
                              'got', (select count(*) from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb))));
  end if;

  select jsonb_agg(r ->> 'name') into v_neg
    from jsonb_array_elements(v_rows) r where (r ->> 'net')::numeric < 0;
  if v_neg is not null then
    return jsonb_build_object('ok', false, 'reason', 'negative_net', 'names', v_neg);
  end if;

  /* บรรทัดสลิปในรูปที่หน้าสลิปอ่าน (CycleLine) — ตัวเลขทุกช่องมาจากฐานข้อมูล */
  select coalesce(jsonb_agg(jsonb_build_object(
           'employee_id', r ->> 'employee_id',
           'net', (r ->> 'net')::numeric,
           'line', jsonb_build_object(
             'id', r ->> 'emp_no', 'name', r ->> 'name', 'pos', r ->> 'pos_key',
             'days', r -> 'days', 'rate', r -> 'rate',
             'base', r -> 'base', 'ot', r -> 'ot', 'com', r -> 'com', 'inc', r -> 'inc',
             'allow', r -> 'allow', 'adj', r -> 'adj', 'ss', r -> 'ss',
             'lateMin', r -> 'late_min', 'lateChargedMin', r -> 'late_min', 'late', r -> 'late',
             'absentDays', r -> 'absent_days', 'absent', r -> 'absent',
             'unpaidDays', r -> 'unpaid_days', 'unpaid', r -> 'unpaid',
             'gross', r -> 'gross', 'reimb', r -> 'reimb', 'net', r -> 'net',
             'adjust', (select coalesce(jsonb_agg(
                                  jsonb_build_object('amt', a.amount, 'why', a.why) order by a.created_at), '[]'::jsonb)
                          from public.pay_adjusts a
                         where a.month = p_month and a.employee_id = (r ->> 'employee_id')::uuid)))),
         '[]'::jsonb)
    into v_lines
    from jsonb_array_elements(v_rows) r;

  /* ยอดรวมของรอบ (CycleSum) — วันทำงานนับเฉพาะกลุ่มรายวัน เหมือนที่หน้าจอเคยรวม */
  select jsonb_build_object(
           'n', v_n,
           'base',  coalesce(sum((r ->> 'base')::numeric), 0),
           'ot',    coalesce(sum((r ->> 'ot')::numeric), 0),
           'com',   coalesce(sum((r ->> 'com')::numeric), 0),
           'inc',   coalesce(sum((r ->> 'inc')::numeric), 0),
           'allow', coalesce(sum((r ->> 'allow')::numeric), 0),
           'adj',   coalesce(sum((r ->> 'adj')::numeric), 0),
           'ss',    coalesce(sum((r ->> 'ss')::numeric), 0),
           'late',  coalesce(sum((r ->> 'late')::numeric), 0),
           'reimb', coalesce(sum((r ->> 'reimb')::numeric), 0),
           'net',   v_net,
           'days',  case when p_group = 'day' then coalesce(sum((r ->> 'days')::numeric), 0) else 0 end,
           'lines', (select coalesce(jsonb_agg(x -> 'line'), '[]'::jsonb) from jsonb_array_elements(v_lines) x))
    into v_sum
    from jsonb_array_elements(v_rows) r;

  insert into public.payruns (month, pay_group, closed, closed_at, closed_by, sum)
  values (p_month, p_group, true, now(), v_me, v_sum)
  on conflict (month, pay_group) do update
    set closed = true, closed_at = now(), closed_by = v_me, sum = excluded.sum;

  /* ปิดซ้ำหลังเปิดรอบ — คนที่ไม่อยู่ในรอบแล้วต้องไม่เหลือสลิปเก่าค้าง */
  delete from public.payslip_lines where month = p_month and pay_group = p_group;
  insert into public.payslip_lines (month, pay_group, employee_id, line, net)
  select p_month, p_group, (x ->> 'employee_id')::uuid, x -> 'line', (x ->> 'net')::numeric
    from jsonb_array_elements(v_lines) x;

  /*
   * ประทับว่าจ่ายคืนแล้วเฉพาะใบเบิกที่เข้าสลิปรอบนี้จริง (รอบที่ 300)
   * เงื่อนไขวันอนุมัติต้องเป็นชุดเดียวกับ payroll_lines ไม่งั้นใบที่ตกรอบจะหายไปเลย
   */
  update public.expense_claims c set paid_in = p_month
   where c.status = 'approved'
     and c.paid_in is null
     and (c.decided_at at time zone 'Asia/Bangkok')::date <= public.cycle_to(p_month)
     and exists (select 1 from public.payslip_lines s
                  where s.month = p_month
                    and s.pay_group = p_group
                    and s.employee_id = c.employee_id);

  insert into public.payslips (month, pay_group, made_at)
  values (p_month, p_group, now())
  on conflict (month, pay_group) do update set made_at = now();

  insert into public.audit_log (actor, action, detail)
  values (auth.uid(), 'close_payrun',
          jsonb_build_object('month', p_month, 'group', p_group, 'lines', v_n, 'net', v_net));
  return jsonb_build_object('ok', true, 'lines', v_n);
end $$;

comment on function public.close_payrun(text, text, jsonb, jsonb, jsonb, jsonb) is
  'ปิดจ่ายเงินเดือน · ยอดรายคนต้องตรงกับที่ CEO อนุมัติ สลิปสร้างจากฐานข้อมูล (รอบที่ 301)';

revoke execute on function public.send_payroll(text, text, int, numeric, numeric, jsonb, jsonb) from public, anon;
revoke execute on function public.decide_payroll(text, text, boolean, text) from public, anon;
revoke execute on function public.close_payrun(text, text, jsonb, jsonb, jsonb, jsonb) from public, anon;
grant execute on function public.send_payroll(text, text, int, numeric, numeric, jsonb, jsonb) to authenticated;
grant execute on function public.decide_payroll(text, text, boolean, text) to authenticated;
grant execute on function public.close_payrun(text, text, jsonb, jsonb, jsonb, jsonb) to authenticated;

/*
 * ตัวตั้งของรอบ (เงินเพิ่ม · รายการปรับปรุง) เปลี่ยน
 *   รอบที่จ่ายไปแล้ว  → ไม่รับ เงินก้อนที่แก้จะไม่ถูกจ่ายเลย
 *   รอบที่ส่ง/อนุมัติ → การอนุมัติโมฆะ ต้องส่งใหม่
 */
create or replace function public.guard_pay_input() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_row   record;
  v_group text;
begin
  /* กดบันทึกซ้ำค่าเดิมไม่ใช่การแก้ */
  if tg_table_name = 'pay_extras' then
    if tg_op = 'UPDATE' then
      if (new.month, new.employee_id, new.incentive, new.allowance)
         = (old.month, old.employee_id, old.incentive, old.allowance) then
        return new;
      end if;
    elsif tg_op = 'INSERT' then
      /* upsert ยิงทริกเกอร์ฝั่ง insert ก่อนเสมอ แถวที่มีอยู่แล้วและค่าเท่าเดิมจึงต้องข้ามที่นี่ด้วย
         แถวใหม่ที่เป็นศูนย์ทั้งคู่ไม่เปลี่ยนยอดของใคร (ถ้าทับแถวเดิม ฝั่ง update จะตรวจเอง) */
      if (new.incentive = 0 and new.allowance = 0)
         or exists (select 1 from public.pay_extras e
                     where e.month = new.month and e.employee_id = new.employee_id
                       and e.incentive = new.incentive and e.allowance = new.allowance) then
        return new;
      end if;
    end if;
  end if;

  for v_row in
    select distinct x.month, x.employee_id
      from (select old.month, old.employee_id where tg_op <> 'INSERT'
            union all
            select new.month, new.employee_id where tg_op <> 'DELETE') x
  loop
    v_group := public.pay_group_of(v_row.employee_id);
    continue when v_group is null;
    perform pg_advisory_xact_lock(hashtext('payrun:' || v_row.month || ':' || v_group));
    if exists (select 1 from public.payruns
                where month = v_row.month and pay_group = v_group and closed) then
      raise exception 'payrun_closed' using errcode = 'P0001',
        hint = 'รอบนี้จ่ายไปแล้ว ต้องเปิดรอบจ่ายก่อนจึงแก้ได้';
    end if;
    perform public.void_pay_approval(v_row.month, v_group, 'แก้เงินเพิ่มหรือรายการปรับปรุงหลังส่งยอด');
  end loop;

  return case when tg_op = 'DELETE' then old else new end;
end $$;

revoke all on function public.guard_pay_input() from public, anon, authenticated;

drop trigger if exists pay_adjusts_guard on public.pay_adjusts;
create trigger pay_adjusts_guard before insert or update or delete on public.pay_adjusts
  for each row execute function public.guard_pay_input();

drop trigger if exists pay_extras_guard on public.pay_extras;
create trigger pay_extras_guard before insert or update or delete on public.pay_extras
  for each row execute function public.guard_pay_input();
