--
-- ถอยคืนรอบที่ 301 เลนเงินเดือน (#28 #29 #34 #45 #44) — ใช้เมื่อหน้าเว็บจริงพังหลัง apply
--
--   psql "<เส้นทางฐานข้อมูลจริง>" -f supabase/rollback/rollback301_payroll.sql
--
-- ต้องถอยหน้าเว็บไปรุ่นก่อนรอบ 301 พร้อมกัน — หน้าเว็บรุ่นใหม่ทำงานตามกติกาหลังลง
-- และเรียกฟังก์ชันที่ไฟล์นี้ลบ (เช่น commission_signable) ถอยฐานข้อมูลอย่างเดียวหน้าจอจะพัง
--
-- คืนสภาพก่อนลง 20261211100001 ถึง 20261211100005
-- ตัวฟังก์ชันข้างล่างดึงจากฐานข้อมูลทดสอบที่ลง migration ถึงรอบที่ 300 ไม่ได้พิมพ์ขึ้นเอง
--
-- ของที่ไม่ลบ เพราะเป็นข้อมูลและหลักฐาน: ตาราง pay_approval_history
-- และคอลัมน์ pay_approvals.lines / pay_approvals.absent
--
-- ถอยคืนแล้วช่องโหว่กลับมาเปิด ให้ใช้เป็นทางออกชั่วคราวเท่านั้น
--
begin;

-- ── 1. ทริกเกอร์ที่เพิ่ม ──
drop trigger if exists pay_adjusts_guard on public.pay_adjusts;
drop trigger if exists pay_extras_guard on public.pay_extras;
drop trigger if exists pay_approvals_history on public.pay_approvals;
drop trigger if exists employees_pay_group_guard on public.employees;
drop trigger if exists projects_owner_lock on public.projects;

-- ── 2. ฟังก์ชันเดิม ──
CREATE OR REPLACE FUNCTION public.close_payrun(p_month text, p_group text, p_sum jsonb, p_lines jsonb, p_commission jsonb DEFAULT '{}'::jsonb, p_absent jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_me       uuid := public.my_employee_id();
  v_n        int;
  v_t        record;
  v_bad      record;
  v_approved numeric;
begin
  if not public.has_role('hr') then
    return jsonb_build_object('ok', false, 'reason', 'not_hr');
  end if;
  if not exists (select 1 from public.pay_periods where month = p_month and pay_group = p_group and closed) then
    return jsonb_build_object('ok', false, 'reason', 'period_open');
  end if;

  select net into v_approved from public.pay_approvals
   where month = p_month and pay_group = p_group and status = 'approved';
  if v_approved is null then
    return jsonb_build_object('ok', false, 'reason', 'not_approved');
  end if;
  if exists (select 1 from public.payruns where month = p_month and pay_group = p_group and closed) then
    return jsonb_build_object('ok', false, 'reason', 'already_closed');
  end if;

  select * into v_t from public.payroll_total(p_month, p_group, p_commission, p_absent);

  /* ยอดที่ฐานข้อมูลคิดได้ตอนนี้ ต้องเท่ากับที่ CEO เซ็นไว้ */
  if abs(v_t.net - v_approved) > 0.01 then
    return jsonb_build_object('ok', false, 'reason', 'approval_stale',
                              'approved', v_approved, 'now', v_t.net);
  end if;

  /* และยอดที่หน้าเว็บส่งมาต้องตรงกับทั้งสองค่า */
  if abs(coalesce((p_sum ->> 'net')::numeric, 0) - v_t.net) > 0.01 then
    return jsonb_build_object('ok', false, 'reason', 'sum_mismatch',
                              'expected', v_t.net, 'got', (p_sum ->> 'net')::numeric);
  end if;

  select x.emp as employee_id, x.net as got, l.net as expected into v_bad
    from (select (e ->> 'employee_id')::uuid as emp, (e ->> 'net')::numeric as net
            from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) e) x
    left join public.payroll_lines(p_month, p_commission, p_absent) l
      on l.employee_id = x.emp and l.pay_group = p_group
   where l.employee_id is null or abs(x.net - l.net) > 0.01
   limit 1;

  if v_bad.employee_id is not null then
    return jsonb_build_object('ok', false, 'reason', 'line_mismatch',
                              'employee_id', v_bad.employee_id,
                              'expected', v_bad.expected, 'got', v_bad.got);
  end if;

  /* บรรทัดสลิปต้องครบทุกคนในกลุ่ม ไม่ใช่ส่งมาคนเดียวแล้วปิดรอบได้ */
  if (select count(*) from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb))) <> v_t.people then
    return jsonb_build_object('ok', false, 'reason', 'lines_incomplete',
                              'expected', v_t.people,
                              'got', (select count(*) from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb))));
  end if;

  insert into public.payruns (month, pay_group, closed, closed_at, closed_by, sum)
  values (p_month, p_group, true, now(), v_me,
          coalesce(p_sum, '{}'::jsonb) || jsonb_build_object('net', v_t.net, 'ss', v_t.ss, 'n', v_t.people))
  on conflict (month, pay_group) do update
    set closed = true, closed_at = now(), closed_by = v_me, sum = excluded.sum;

  insert into public.payslip_lines (month, pay_group, employee_id, line, net)
  select p_month, p_group, (x ->> 'employee_id')::uuid, x -> 'line', (x ->> 'net')::numeric
    from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) x
  on conflict (month, pay_group, employee_id) do update
    set line = excluded.line, net = excluded.net, made_at = now();
  get diagnostics v_n = row_count;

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
          jsonb_build_object('month', p_month, 'group', p_group, 'lines', v_n, 'net', v_t.net));
  return jsonb_build_object('ok', true, 'lines', v_n);
end $function$
;

CREATE OR REPLACE FUNCTION public.commission_base(p_month text)
 RETURNS TABLE(project_id uuid, deal_id uuid, paid numeric, seller_id uuid, pm_id uuid)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select pr.id, d.id,
         sum(pm.received)::numeric(12, 2),
         d.seller_id,
         pr.pm_id
    from public.payments pm
    join public.invoices i on i.id = pm.invoice_id
    join public.deals d on d.id = i.deal_id
    left join public.projects pr on pr.deal_id = d.id and pr.status <> 'cancelled'
   where to_char(pm.on_date, 'YYYY-MM') = p_month
     and coalesce(i.status, '') <> 'cancelled'
     /* ดีลที่ยกเลิกไม่คิดค่าคอม */
     and coalesce(d.status, '') <> 'ยกเลิก'
     /* ฐานคิดค่าคอมเป็นเรื่องของผู้จัดการทั่วไป ผู้บริหาร และบัญชี (รอบที่ 273) */
     and (public.has_role('gm') or public.has_role('ceo') or public.has_role('acc'))
   group by pr.id, d.id, d.seller_id, pr.pm_id
$function$
;

CREATE OR REPLACE FUNCTION public.commission_build(p_month text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_sales numeric := coalesce((select (data->'rates'->>'commission')::numeric from public.system_settings), 5);
  v_pm    numeric := coalesce((select (data->'rates'->>'commissionPm')::numeric from public.system_settings), 2.5);
  v_made  int := 0;
begin
  if not (public.has_role('gm') or public.has_role('hr') or public.has_role('ceo')) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if p_month !~ '^\d{4}-\d{2}$' then
    return jsonb_build_object('ok', false, 'reason', 'bad_month');
  end if;

  with b as (select * from public.commission_base(p_month)),
  rows as (
    select b.project_id, b.deal_id, b.seller_id as employee_id, 'sales'::text as role, b.paid, v_sales as rate
      from b where b.seller_id is not null
    union all
    select b.project_id, b.deal_id, b.pm_id, 'pm', b.paid, v_pm
      from b where b.pm_id is not null
  ),
  up as (
    insert into public.commissions
      (month, pay_month, project_id, deal_id, employee_id, role, base, rate, amount)
    select p_month, public.next_month(p_month), r.project_id, r.deal_id, r.employee_id, r.role,
           r.paid, r.rate, round(r.paid * r.rate / 100, 2)
      from rows r
    on conflict (month, employee_id, role, (coalesce(deal_id, project_id))) do update
       set project_id = coalesce(excluded.project_id, public.commissions.project_id),
           base = excluded.base,
           rate = excluded.rate,
           amount = excluded.amount,
           pay_month = excluded.pay_month
     where public.commissions.status = 'pending'
    returning 1
  )
  select count(*) into v_made from up;

  return jsonb_build_object('ok', true, 'rows', v_made, 'sales_rate', v_sales, 'pm_rate', v_pm);
end $function$
;

CREATE OR REPLACE FUNCTION public.commission_decide(p_id uuid, p_ok boolean, p_note text DEFAULT ''::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_me    uuid := public.my_employee_id();
  v_owner uuid;
begin
  if not public.has_role('gm') then
    return jsonb_build_object('ok', false, 'reason', 'not_gm');
  end if;
  if not p_ok and btrim(coalesce(p_note, '')) = '' then
    return jsonb_build_object('ok', false, 'reason', 'need_reason');
  end if;

  select employee_id into v_owner from public.commissions where id = p_id and status = 'pending';
  if v_owner is null then
    return jsonb_build_object('ok', false, 'reason', 'not_pending');
  end if;
  /* ค่าคอมของตัวเองเซ็นเองไม่ได้ (รอบที่ 280) — ให้ผู้บริหารเซ็นแทน */
  if v_me is not null and v_owner = v_me then
    return jsonb_build_object('ok', false, 'reason', 'own_commission');
  end if;

  update public.commissions
     set status = case when p_ok then 'approved' else 'rejected' end,
         decided_by = v_me, decided_at = now(), note = left(coalesce(p_note, ''), 500)
   where id = p_id and status = 'pending';
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_pending');
  end if;
  return jsonb_build_object('ok', true);
end $function$
;

CREATE OR REPLACE FUNCTION public.decide_payroll(p_month text, p_group text, p_ok boolean, p_why text DEFAULT ''::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_me  uuid := public.my_employee_id();
  v_why text := coalesce(trim(p_why), '');
begin
  if not (public.has_role('ceo')) then
    return jsonb_build_object('ok', false, 'reason', 'not_ceo');
  end if;
  if not p_ok and v_why = '' then
    return jsonb_build_object('ok', false, 'reason', 'need_reason');
  end if;

  update public.pay_approvals
     set status = case when p_ok then 'approved' else 'rejected' end,
         decided_by = v_me, decided_at = now(), reason = v_why
   where month = p_month and pay_group = p_group and status = 'waiting';
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_waiting');
  end if;

  insert into public.audit_log (actor, action, detail)
  values (auth.uid(), 'decide_payroll',
          jsonb_build_object('month', p_month, 'group', p_group, 'ok', p_ok, 'why', v_why));
  return jsonb_build_object('ok', true);
end $function$
;

CREATE OR REPLACE FUNCTION public.reopen_payrun(p_month text, p_group text, p_why text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_me  uuid := public.my_employee_id();
  v_why text := coalesce(trim(p_why), '');
begin
  if not public.has_role('hr') then
    return jsonb_build_object('ok', false, 'reason', 'not_hr');
  end if;
  if v_why = '' then
    return jsonb_build_object('ok', false, 'reason', 'need_reason');
  end if;

  update public.payruns set closed = false, sum = null
   where month = p_month and pay_group = p_group and closed;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_closed');
  end if;

  update public.payslips set published = false, published_at = null
   where month = p_month and pay_group = p_group;
  update public.expense_claims set paid_in = null where paid_in = p_month;
  perform public.void_pay_approval(p_month, p_group, v_why);

  insert into public.pay_reopens (kind, month, pay_group, why, by)
  values ('payrun', p_month, p_group, v_why, v_me);
  insert into public.audit_log (actor, action, detail)
  values (auth.uid(), 'reopen_payrun',
          jsonb_build_object('month', p_month, 'group', p_group, 'why', v_why));
  return jsonb_build_object('ok', true);
end $function$
;

CREATE OR REPLACE FUNCTION public.send_payroll(p_month text, p_group text, p_people integer, p_net numeric, p_ss numeric, p_commission jsonb DEFAULT '{}'::jsonb, p_absent jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_me uuid := public.my_employee_id();
  v_t  record;
begin
  if not public.has_role('hr') then
    return jsonb_build_object('ok', false, 'reason', 'not_hr');
  end if;
  /* ต้องปิดรอบเวลาทำงานก่อน ไม่งั้นยอดยังขยับได้ */
  if not exists (select 1 from public.pay_periods where month = p_month and pay_group = p_group and closed) then
    return jsonb_build_object('ok', false, 'reason', 'period_open');
  end if;

  select * into v_t from public.payroll_total(p_month, p_group, p_commission, p_absent);
  if abs(coalesce(p_net, 0) - v_t.net) > 0.01 then
    return jsonb_build_object('ok', false, 'reason', 'sum_mismatch',
                              'expected', v_t.net, 'got', p_net);
  end if;

  insert into public.pay_approvals (month, pay_group, status, people, net, ss, sent_by, sent_at, reason, void_why)
  values (p_month, p_group, 'waiting', v_t.people, v_t.net, v_t.ss, v_me, now(), '', '')
  on conflict (month, pay_group) do update
    set status = 'waiting', people = excluded.people, net = excluded.net, ss = excluded.ss,
        sent_by = v_me, sent_at = now(), decided_by = null, decided_at = null,
        reason = '', void_why = '';
  return jsonb_build_object('ok', true);
end $function$
;

-- ── 3. ฟังก์ชันที่เพิ่ม ──
drop function if exists public.guard_pay_input();
drop function if exists public.log_pay_approval();
drop function if exists public.guard_emp_type();
drop function if exists public.pay_class(text);
drop function if exists public.guard_project_owner();
drop function if exists public.commission_signable();
drop function if exists public.commission_signer(uuid);
drop function if exists public.commission_base_all(text);
drop function if exists public.payroll_rows(text, text, jsonb);
drop function if exists public.payroll_drift(jsonb, jsonb);
drop function if exists public.absent_ok(jsonb);

-- ── 4. ดัชนี ──
drop index if exists public.projects_one_live_per_deal;
drop index if exists public.commissions_one_pending;
/* ของเดิมยอมหนึ่งแถวต่อแหล่ง ถ้ามีแถวส่วนต่างแล้ว ต้องลบแถวที่ยังรออนุมัติ (คิดใหม่ได้) ก่อน */
delete from public.commissions p
 where p.status = 'pending'
   and exists (select 1 from public.commissions d
                where d.id <> p.id and d.month = p.month and d.employee_id = p.employee_id and d.role = p.role
                  and coalesce(d.deal_id, d.project_id) = coalesce(p.deal_id, p.project_id));
do $$
begin
  create unique index if not exists commissions_one_per_source
    on public.commissions (month, employee_id, role, (coalesce(deal_id, project_id)));
exception when unique_violation then
  raise notice 'มีค่าคอมที่ตัดสินแล้วมากกว่าหนึ่งแถวต่อแหล่ง ไม่สร้างดัชนีเดิม commission_build ของเดิมจะใช้ไม่ได้จนกว่าจะจัดการแถวซ้ำ';
end $$;

commit;
