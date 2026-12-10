/* ═══════════════════════════════════════════════════════════════════
   รอบที่ 302 · สิ่งที่ CEO เห็นรายคน ต้องเป็นสิ่งที่จ่ายจริง (issue #29)

   ของเดิมล็อกแค่ "ยอดรวมของกลุ่ม" (round25 · approval_stale)
   ฝ่ายบุคคลจึงย้ายเงินระหว่างพนักงานหลัง CEO อนุมัติได้ ตราบใดที่ยอดรวมเท่าเดิม
     เพิ่ม +5,000 ให้คนหนึ่ง และ −5,000 ให้อีกคน → close_payrun ตอบ ok
     คนที่ถูกหักได้สลิปติดลบ ส่วนคนที่ถูกเพิ่มได้เงินที่ CEO ไม่เคยเห็น
   และด่านรายบรรทัดของเดิมเทียบกับ "ค่าที่คิดใหม่ ณ ตอนปิด" จึงขยับตามไปด้วยทุกครั้ง

   แก้สามจุด
     1. เก็บยอดรายคน ณ ตอนที่ส่งให้ CEO ไว้ใน pay_approval_lines
        ตอนปิดรอบเทียบรายคนกับยอดชุดนั้น ต่างกันเมื่อไรปิดไม่ได้ ต้องส่งอนุมัติใหม่
     2. แก้รายการปรับเพิ่ม-ลด หรือเงินพิเศษของเดือนที่ส่ง/อนุมัติไปแล้ว
        ทำให้การอนุมัติเป็นโมฆะทันทีที่ฐานข้อมูล (trigger) ไม่ต้องรอหน้าเว็บ
     3. สลิปติดลบปิดไม่ได้ และวันขาดงานที่หน้าเว็บส่งมาติดลบไม่ได้
        (ติดลบ = เพิ่มเงินให้แทนที่จะหัก)

   หมายเหตุสำหรับเจ้าของ: สลิปติดลบตอนนี้ "ห้ามปิดรอบ" ไว้ก่อน
   ถ้าอยากให้ปัดเป็น 0 แล้วยกยอดค้างไปรอบหน้า ต้องสั่งอีกที เพราะเป็นการตัดสินเรื่องเงิน
   ═══════════════════════════════════════════════════════════════════ */

/* ยอดรายคน ณ ตอนส่งให้ CEO — ไม่มี policy แปลว่าแตะได้เฉพาะผ่านฟังก์ชันของระบบ */
create table if not exists public.pay_approval_lines (
  month       text not null check (month ~ '^\d{4}-\d{2}$'),
  pay_group   text not null check (pay_group in ('month', 'day')),
  employee_id uuid not null references public.employees (id) on delete cascade,
  net         numeric(14,2) not null,
  primary key (month, pay_group, employee_id)
);

comment on table public.pay_approval_lines is
  'ยอดสุทธิรายคนของรอบ ณ ตอนที่ฝ่ายบุคคลส่งให้ CEO — ปิดรอบได้ต่อเมื่อยอดรายคนยังตรงชุดนี้ (รอบที่ 302)';

alter table public.pay_approval_lines enable row level security;
revoke all on public.pay_approval_lines from public, anon, authenticated;

/* บัญชีงานสำรองต้องอ่านได้ ไม่งั้นงานสำรองทั้งรอบล้มเพราะตารางใหม่ตารางเดียว (R3-01) */
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'backup_reader') then
    execute 'grant select on public.pay_approval_lines to backup_reader';
  end if;
end $$;

/* ── ส่งยอดให้ CEO: เก็บยอดรายคนไว้ด้วย ───────────────────────── */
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
  /* วันขาดงานติดลบ = เพิ่มเงินให้แทนที่จะหัก (รอบที่ 302) */
  if exists (select 1 from jsonb_each_text(coalesce(p_absent, '{}'::jsonb)) a
              where (a.value)::numeric < 0) then
    return jsonb_build_object('ok', false, 'reason', 'absent_negative');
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

  /* ยอดรายคนของรอบนี้ ณ วินาทีที่ส่ง — ส่งใหม่ทับของเดิมเสมอ */
  delete from public.pay_approval_lines where month = p_month and pay_group = p_group;
  insert into public.pay_approval_lines (month, pay_group, employee_id, net)
  select p_month, p_group, l.employee_id, l.net
    from public.payroll_lines(p_month, p_commission, p_absent) l
   where l.pay_group = p_group;

  return jsonb_build_object('ok', true);
end $$;

comment on function public.send_payroll(text, text, int, numeric, numeric, jsonb, jsonb) is
  'ส่งยอดเงินเดือนให้ CEO อนุมัติ · เก็บยอดรายคนไว้เทียบตอนปิดรอบ (รอบที่ 302)';

grant execute on function public.send_payroll(text, text, int, numeric, numeric, jsonb, jsonb) to authenticated;

/* ── ปิดรอบจ่าย: เทียบรายคนกับยอดที่ CEO เห็น ─────────────────── */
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
  v_me       uuid := public.my_employee_id();
  v_n        int;
  v_t        record;
  v_bad      record;
  v_approved numeric;
  v_snap     int;
begin
  if not public.has_role('hr') then
    return jsonb_build_object('ok', false, 'reason', 'not_hr');
  end if;
  if not exists (select 1 from public.pay_periods where month = p_month and pay_group = p_group and closed) then
    return jsonb_build_object('ok', false, 'reason', 'period_open');
  end if;
  /* วันขาดงานติดลบ = เพิ่มเงินให้แทนที่จะหัก (รอบที่ 302) */
  if exists (select 1 from jsonb_each_text(coalesce(p_absent, '{}'::jsonb)) a
              where (a.value)::numeric < 0) then
    return jsonb_build_object('ok', false, 'reason', 'absent_negative');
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

  /*
   * ยอดรายคนต้องตรงกับที่ CEO เห็นตอนเซ็น (issue #29)
   * ยอดรวมเท่าเดิมแต่ย้ายเงินระหว่างคน จะมาติดด่านนี้
   */
  select count(*) into v_snap from public.pay_approval_lines
   where month = p_month and pay_group = p_group;
  if v_snap = 0 then
    /* ส่งอนุมัติไว้ก่อนมีด่านนี้ = ไม่มีหลักฐานว่า CEO เห็นยอดรายคนชุดไหน ต้องส่งใหม่ */
    return jsonb_build_object('ok', false, 'reason', 'no_approved_lines');
  end if;

  select coalesce(s.employee_id, l.employee_id) as employee_id,
         s.net as approved, l.net as now_net into v_bad
    from (select employee_id, net from public.pay_approval_lines
           where month = p_month and pay_group = p_group) s
    full join (select employee_id, net from public.payroll_lines(p_month, p_commission, p_absent)
                where pay_group = p_group) l
      on l.employee_id = s.employee_id
   where s.employee_id is null or l.employee_id is null or abs(s.net - l.net) > 0.01
   limit 1;

  if v_bad.employee_id is not null then
    return jsonb_build_object('ok', false, 'reason', 'approval_stale_line',
                              'employee_id', v_bad.employee_id,
                              'approved', v_bad.approved, 'now', v_bad.now_net);
  end if;

  /* สลิปติดลบ = เรียกเงินคืนจากพนักงาน ต้องให้คนตัดสินใจ ไม่ใช่ปิดรอบเงียบ ๆ */
  select x.emp as employee_id, x.net as got into v_bad
    from (select (e ->> 'employee_id')::uuid as emp, (e ->> 'net')::numeric as net
            from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) e) x
   where x.net < 0
   limit 1;
  if v_bad.employee_id is not null then
    return jsonb_build_object('ok', false, 'reason', 'net_negative',
                              'employee_id', v_bad.employee_id, 'net', v_bad.got);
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
end $$;

comment on function public.close_payrun(text, text, jsonb, jsonb, jsonb, jsonb) is
  'ปิดจ่ายเงินเดือน · ยอดรายคนต้องตรงกับที่ CEO เซ็น และสลิปติดลบปิดไม่ได้ (รอบที่ 302)';

grant execute on function public.close_payrun(text, text, jsonb, jsonb, jsonb, jsonb) to authenticated;

/* ── แก้รายการเงินของเดือนที่ส่งอนุมัติแล้ว = การอนุมัติเป็นโมฆะ ── */
/*
 * ด่านนี้อยู่ที่ฐานข้อมูล ไม่ใช่หน้าเว็บ — ยิงคำสั่งตรงก็ต้องโดน
 * ล้างทั้งสองกลุ่มของเดือนนั้น เพราะตารางรายการเงินไม่ได้เก็บกลุ่มจ่ายไว้
 * และการเดากลุ่มจากประเภทพนักงาน ณ วันนี้เชื่อไม่ได้ (issue #45)
 */
create or replace function public.pay_change_voids_approval() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_month text := coalesce(new.month, old.month);
begin
  perform public.void_pay_approval(v_month, g, 'มีการแก้รายการเงินของรอบนี้หลังส่งอนุมัติ')
     from unnest(array['month', 'day']) g;
  return coalesce(new, old);
end $$;

drop trigger if exists pay_adjusts_void_approval on public.pay_adjusts;
create trigger pay_adjusts_void_approval
  after insert or update or delete on public.pay_adjusts
  for each row execute function public.pay_change_voids_approval();

drop trigger if exists pay_extras_void_approval on public.pay_extras;
create trigger pay_extras_void_approval
  after insert or update or delete on public.pay_extras
  for each row execute function public.pay_change_voids_approval();

notify pgrst, 'reload schema';
