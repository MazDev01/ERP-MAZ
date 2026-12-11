/*
 * รอบที่ 301 (#34) · ส่งยอดซ้ำหลังปิดรอบไม่ได้ และประวัติการอนุมัติไม่ถูกเขียนทับ
 *
 * ของเดิม send_payroll ดูแค่ว่ารอบเวลาปิดแล้ว ส่งซ้ำหลังจ่ายไปแล้วได้ สถานะกลับเป็นรออนุมัติ
 * decided_by หาย หลักฐานว่าใครอนุมัติเงินที่จ่ายไปแล้วหายไปด้วย และ CEO กดไม่อนุมัติย้อนหลังได้
 *
 *  1. send_payroll / decide_payroll คืน already_closed ถ้ารอบจ่ายปิดแล้ว
 *  2. pay_approvals ยังเป็นแถวเดียวต่อรอบเหมือนเดิม (หน้าจออ่านแบบนั้น)
 *     แต่ทุกครั้งที่เปลี่ยน ต่อประวัติอีกแถวใน pay_approval_history ซึ่งไม่มีใครแก้หรือลบได้
 */

create table if not exists public.pay_approval_history (
  id         bigint generated always as identity primary key,
  at         timestamptz not null default now(),
  /* บัญชีที่ทำให้เกิดการเปลี่ยน — ว่างคือคำสั่งดูแลระบบ */
  by_user    uuid,
  month      text not null,
  pay_group  text not null,
  status     text not null,
  people     int,
  net        numeric(14,2),
  ss         numeric(14,2),
  sent_by    uuid,
  sent_at    timestamptz,
  decided_by uuid,
  decided_at timestamptz,
  reason     text not null default '',
  void_why   text not null default '',
  lines      jsonb
);

create index if not exists pay_approval_history_idx
  on public.pay_approval_history (month, pay_group, id);

alter table public.pay_approval_history enable row level security;

drop policy if exists approval_history_read on public.pay_approval_history;
create policy approval_history_read on public.pay_approval_history for select to authenticated
  using (public.has_role('hr') or public.has_role('ceo'));

/* เขียนได้ทางทริกเกอร์เท่านั้น */
revoke all on public.pay_approval_history from public, anon, authenticated;
grant select on public.pay_approval_history to authenticated;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'backup_reader') then
    grant select on public.pay_approval_history to backup_reader;
  end if;
end $$;

create or replace function public.log_pay_approval() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    if new is not distinct from old then
      return null;
    end if;
  end if;
  insert into public.pay_approval_history
    (by_user, month, pay_group, status, people, net, ss, sent_by, sent_at,
     decided_by, decided_at, reason, void_why, lines)
  values
    (auth.uid(), new.month, new.pay_group, new.status, new.people, new.net, new.ss, new.sent_by,
     new.sent_at, new.decided_by, new.decided_at, new.reason, new.void_why, new.lines);
  return null;
end $$;

revoke all on function public.log_pay_approval() from public, anon, authenticated;

drop trigger if exists pay_approvals_history on public.pay_approvals;
create trigger pay_approvals_history after insert or update on public.pay_approvals
  for each row execute function public.log_pay_approval();

/* ใบที่มีอยู่ก่อนรอบนี้ — เก็บสภาพตอนนี้ไว้เป็นแถวแรก */
insert into public.pay_approval_history
  (month, pay_group, status, people, net, ss, sent_by, sent_at, decided_by, decided_at, reason, void_why)
select a.month, a.pay_group, a.status, a.people, a.net, a.ss, a.sent_by, a.sent_at,
       a.decided_by, a.decided_at, a.reason, a.void_why
  from public.pay_approvals a
 where not exists (select 1 from public.pay_approval_history h
                    where h.month = a.month and h.pay_group = a.pay_group);

/* ต่อยอดจากนิยามของ 20261211100002 — เพิ่มด่าน already_closed อย่างเดียว */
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
  if exists (select 1 from public.payruns where month = p_month and pay_group = p_group and closed) then
    return jsonb_build_object('ok', false, 'reason', 'already_closed');
  end if;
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

/* ต่อยอดจากนิยามของ 20261211100002 — เพิ่มด่าน already_closed อย่างเดียว */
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
  if exists (select 1 from public.payruns where month = p_month and pay_group = p_group and closed) then
    return jsonb_build_object('ok', false, 'reason', 'already_closed');
  end if;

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
