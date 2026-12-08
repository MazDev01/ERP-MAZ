/*
 * รอบที่ 273 — ปิดกุญแจสาธารณะ และตัดสิทธิ์อนุมัติข้ามสายของฝ่ายบุคคล
 *
 * ที่มา: สำรวจสิทธิ์รอบที่ 271 (สคริปต์อยู่ที่ tools/qa/r271/)
 *
 *   1) Postgres ให้ EXECUTE กับ PUBLIC เป็นค่าปริยายของทุกฟังก์ชันใหม่
 *      และกุญแจ anon ถูกส่งไปกับหน้าเว็บทุกหน้า จึงถือว่าเป็นของสาธารณะ
 *      ผลคือฟังก์ชันอ่านข้อมูลหลายตัวเรียกได้โดยไม่ต้องล็อกอิน
 *      ตัวที่ตรวจพบ: ฐานคิดค่าคอม · ประวัติการตั้งค่า · ยอดรับของดีล ·
 *      ยอดใบเสนอราคา · ยอดค้างของใบแจ้งหนี้ · สิทธิ์วันลา · ค่าตั้งค่าบริษัท
 *
 *   2) ฟังก์ชันตรวจสิทธิ์บางตัวตั้งค่าปริยายเป็น "อนุญาต" จึงตอบว่าใช่
 *      ให้คนที่ยังไม่ล็อกอิน (sees_money, may_file)
 *
 *   3) ฟังก์ชันอ่านเงินบางตัวไม่เคยถามว่าใครเรียก จึงคืนข้อมูลของทั้งบริษัท
 *      ให้ทุกบทบาทเท่ากันหมด (commission_base, deal_paid, invoice_no_of)
 *      และสิทธิ์วันลาของคนอื่นก็อ่านได้ทุกบทบาท (leave_quota)
 *
 *   4) decide_request / undo_decision ตรวจสิทธิ์ว่า
 *          v_route = any (v_roles) or 'hr' = any (v_roles)
 *      ทำให้บทบาท hr เป็นผู้อนุมัติของทุกใบทุกประเภท และถอนคำตัดสินของ
 *      ผู้อนุมัติคนอื่นได้ ทั้งที่สายอนุมัติไม่ได้ประทับถึง hr
 *      ตรวจสมุดบันทึกย้อนหลังแล้วไม่เคยมีใครใช้สิทธิ์นี้
 *      เจ้าของระบบสั่งให้ถอดออก (8 ธ.ค. 2569)
 *
 * ไฟล์นี้ไม่แตะสิทธิ์ของ authenticated ที่ตารางเลย — กติกาแถว (RLS)
 * ยังเป็นคนตัดสินเหมือนเดิม ที่เปลี่ยนคือ anon ไม่มีสิทธิ์อะไรในสคีมา public
 */

/* ═══ 1. ตัดสิทธิ์ของ PUBLIC และ anon ทั้งสคีมา ═══ */

revoke execute on all functions in schema public from public;
revoke execute on all functions in schema public from anon;
revoke execute on all procedures in schema public from public;
revoke execute on all procedures in schema public from anon;
revoke all on all tables in schema public from anon;
revoke all on all sequences in schema public from anon;

/*
 * ค่าปริยายของของใหม่ — สำคัญกว่าการ revoke ของเก่า
 * ถ้าไม่ตั้งตรงนี้ ฟังก์ชันที่ migration รอบหลังสร้างจะเปิดให้ PUBLIC อีก
 *
 * ต้องมีสองชั้น และชั้นที่ไม่มี IN SCHEMA เป็นชั้นที่ลบ PUBLIC ได้จริง
 * (วัดในฐานข้อมูลทดสอบเมื่อ 8 ธ.ค. 2569)
 *
 *   - เขียนเฉพาะ "IN SCHEMA public" ไม่พอ: ฟังก์ชันที่สร้างใหม่ยังได้ =X (PUBLIC)
 *     ติดมาเสมอ เพราะ Postgres เอาค่าปริยายฝังในตัว (ซึ่งมี PUBLIC อยู่)
 *     มาเป็นฐาน แล้วค่อยทับด้วยค่าปริยายของสคีมา
 *   - เพิ่มชั้นที่ไม่ระบุสคีมา (FOR ROLE ... ไม่มี IN SCHEMA) จะได้แถวระดับ
 *     "ทุกสคีมา" มาเป็นฐานแทนค่าฝังในตัว — ของใหม่จึงไม่มี PUBLIC อีก
 *
 * ทำครบทุกบทบาทที่สร้างของในสคีมา public ซึ่งตรวจแล้วมีบทบาทเดียวคือ postgres
 * (ทั้งฟังก์ชันและตารางทุกตัวในระบบจริงมีเจ้าของเป็น postgres)
 * supabase_admin ไม่ได้สร้างอะไรในสคีมานี้ และ postgres ไม่ได้เป็นสมาชิก
 * ของบทบาทนั้น จึงตั้งค่าปริยายแทนไม่ได้และไม่จำเป็น
 *
 * ถึงจะตั้งค่าปริยายไว้แล้ว migration ที่สร้างฟังก์ชันใหม่ก็ยังควรเขียน
 *     revoke execute on function public.ชื่อ(...) from public, anon;
 * ต่อท้ายไว้ด้วย เพราะมันอ่านชัดและกันกรณีค่าปริยายถูกเปลี่ยน
 * ลืมทั้งสองทาง tools/grants-test.mjs จะแดงใน CI
 */
alter default privileges for role postgres revoke execute on functions from public;
alter default privileges for role postgres revoke execute on functions from anon;
alter default privileges for role postgres revoke all on tables from anon;
alter default privileges for role postgres revoke all on sequences from anon;

alter default privileges in schema public revoke execute on functions from public;
alter default privileges in schema public revoke execute on functions from anon;
alter default privileges in schema public grant execute on functions to authenticated;
alter default privileges in schema public revoke all on tables from anon;
alter default privileges in schema public revoke all on sequences from anon;

/* ═══ 2. คืนสิทธิ์ให้ authenticated ═══
 *
 * ฟังก์ชันที่คืนค่า trigger ไม่ต้องให้สิทธิ์ใคร — Postgres ตรวจสิทธิ์
 * ฟังก์ชัน trigger ตอน CREATE TRIGGER ไม่ใช่ตอนมันทำงาน
 * ที่เหลือให้ authenticated ทั้งหมด เพราะกติกาแถวหลายสิบข้อเรียก
 * has_role() / my_employee_id() / can_see_*() ข้างใน ถ้าตัดจะอ่านอะไรไม่ได้เลย
 */
do $$
declare r record;
begin
  for r in
    select p.oid::regprocedure::text sig
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.prorettype <> 'trigger'::regtype
  loop
    execute format('grant execute on function %s to authenticated', r.sig);
  end loop;
end $$;

/* ═══ 3. คืนสิทธิ์ให้ anon เฉพาะรายการที่อนุญาต ═══
 *
 * ลูกค้าภายนอกตรวจงานผ่านลิงก์ /review/[token] โดยไม่มีบัญชี
 * โทเคนกับรหัสในลิงก์คือกุญแจ และฟังก์ชันพวกนี้ตรวจโทเคนเองทุกตัว
 * รายการนี้ต้องตรงกับ tools/ci/anon-allowlist.json เป๊ะ ๆ — CI ตรวจให้
 */
grant execute on function public.review_comment_add(text, uuid, text, text, integer, text, jsonb, integer, jsonb, text) to anon;
grant execute on function public.review_comment_edit(text, uuid, text, text) to anon;
grant execute on function public.review_comment_del(text, uuid, text) to anon;
grant execute on function public.review_file_approve(text, uuid, boolean, text) to anon;
grant execute on function public.review_submit(text, boolean, text) to anon;

/* ═══ 4. ฟังก์ชันตรวจสิทธิ์ต้องตอบ "ไม่" เมื่อยังไม่ล็อกอิน ═══ */

create or replace function public.sees_money()
returns boolean
language sql
stable security definer
set search_path to ''
as $$
  /* ยังไม่ล็อกอิน = ไม่เห็นเงิน (รอบที่ 273 — เดิมคืน true ให้ anon) */
  select auth.uid() is not null
     and not (public.has_role('gm')
              and not (public.has_role('ceo') or public.has_role('acc') or public.has_role('pm')))
$$;

create or replace function public.may_file(p_kind text, p_employee uuid)
returns boolean
language sql
stable security definer
set search_path to ''
as $$
  /*
   * ค่าปริยายยังเป็น "ยื่นได้" สำหรับบทบาทที่ไม่ได้ตั้งค่าไว้ใน request_rights
   * (เจตนาเดิมของรอบที่ 270) แต่คนที่ไม่ได้ล็อกอินต้องได้ false ไม่ใช่ true
   */
  select auth.uid() is not null
     and coalesce(
       (select bool_or(r.allowed)
          from public.user_accounts a
          cross join lateral unnest(a.roles) as ar(role)
          join public.request_rights r on r.kind = p_kind and r.role = ar.role
         where a.employee_id = p_employee
           and a.status = 'active'),
       true)
$$;

/* ═══ 5. ฟังก์ชันที่คืนข้อมูลของทั้งบริษัทต้องตรวจสิทธิ์ของผู้เรียกเอง ═══
 *
 * สามตัวนี้ไม่เคยถามว่าใครเรียก จึงคืนยอดเงินให้ทุกบทบาท
 * รวมถึงแม่บ้านและเด็กฝึกงาน (พิสูจน์ใน tools/qa/r271/q11.mjs)
 * การ revoke ข้างบนปิดเฉพาะฝั่ง anon — ด่านในตัวฟังก์ชันปิดฝั่งคนในบริษัท
 */

create or replace function public.commission_base(p_month text)
returns table(project_id uuid, deal_id uuid, paid numeric, seller_id uuid, pm_id uuid)
language sql
stable security definer
set search_path to ''
as $$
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
$$;

create or replace function public.deal_paid(p_deal uuid)
returns numeric
language sql
stable security definer
set search_path to ''
as $$
  /* ยอดที่รับมาแล้วของดีล — คนที่เห็นงานขายได้เท่านั้น (รอบที่ 273) */
  select case when public.can_see_sales() then
    (select coalesce(sum(p.received), 0)::numeric
       from public.payments p
       join public.invoices i on i.id = p.invoice_id
      where i.deal_id = p_deal)
  else 0::numeric end
$$;

create or replace function public.invoice_no_of(p_deal uuid)
returns text
language plpgsql
stable security definer
set search_path to ''
as $$
declare
  v_quo   text;
  v_today date := (now() at time zone 'Asia/Bangkok')::date;
  v_yy    text := lpad(((extract(year from v_today)::int + 543) % 100)::text, 2, '0');
  v_mm    text := lpad(extract(month from v_today)::text, 2, '0');
begin
  /* เลขที่ใบแจ้งหนี้เป็นข้อมูลงานขาย/บัญชี (รอบที่ 273) */
  if not public.can_see_sales() then
    return null;
  end if;

  select q.no into v_quo
    from public.deals d
    join public.quotations q on q.id = d.quotation_id
   where d.id = p_deal;

  /* มีใบเสนอราคา: ตัดตัวอักษรหน้าออกแล้วใส่ INV แทน (MAZ26-060041 → INV26-060041) */
  if v_quo is not null then
    return 'INV' || regexp_replace(v_quo, '^[A-Za-z]+', '');
  end if;
  /*
   * ไม่มีใบเสนอราคา (ดีลที่ตั้งเอง): หยิบเลขจากตัวนับ "ชุดเดียวกับใบเสนอราคา"
   * ห้ามใช้ตัวนับแยก เพราะเลขจะไปซ้ำกับใบที่แปลงมาจากใบเสนอราคาของดีลอื่น
   * (เจอตอนทดสอบ 26 พ.ย. 2569 — ทั้งสองทางออกมาเป็น INV26-110001 เหมือนกัน)
   * ผลคือเลขใบเสนอราคาจะข้ามไปหนึ่งเลข ซึ่งยอมรับได้กว่าเลขเอกสารซ้ำ
   */
  return 'INV' || v_yy || '-' || v_mm ||
         lpad(public.next_month_no('QUO', v_yy || v_mm, extract(year from v_today)::int + 543)::text, 4, '0');
end $$;

/* ═══ 6. สิทธิ์วันลาของคนอื่นต้องไม่เปิดให้ทุกคน ═══
 *
 * เดิมพนักงานคนไหนก็ถาม leave_quota ของเพื่อนได้ (ได้ 3.00 กลับมา)
 * ให้เหลือเฉพาะ: ของตัวเอง · ฝ่ายบุคคล · ผู้บริหาร · หัวหน้าสายตรง
 * ตัวที่เรียกต่อข้างใน (leave_balance, leave_over_in) เป็น security definer
 * จึงไม่ได้รับผลกระทบจากสิทธิ์ EXECUTE แต่ด่านนี้คิดจาก auth.uid() ของคนที่กด
 */
create or replace function public.leave_quota(p_employee uuid, p_type text, p_year_be integer)
returns numeric
language plpgsql
stable security definer
set search_path to ''
as $$
declare
  v_t      record;
  v_own    numeric;
  v_start  date;
  v_ok_at  date;
  v_end    date := make_date(p_year_be - 543, 12, 31);
  v_years  int;
  v_days   numeric;
begin
  /* ของใครดูได้ (รอบที่ 273) */
  if not (p_employee = public.my_employee_id()
          or public.has_role('hr') or public.has_role('ceo')
          or exists (select 1 from public.employees e
                      where e.id = p_employee and e.boss_id = public.my_employee_id())) then
    return null;
  end if;

  select * into v_t from public.leave_types where code = p_type;
  if v_t.code is null then
    return null;
  end if;

  select days into v_own from public.leave_entitlements
   where employee_id = p_employee and leave_type = p_type and year_be = p_year_be;
  if v_own is not null then
    return v_own;
  end if;

  v_days := coalesce(v_t.default_days, 0);
  select started_at into v_start from public.employees where id = p_employee;
  if v_start is null then
    return v_days;
  end if;

  /* วันที่พ้นทดลองงาน = วันเริ่มงาน + เดือนทดลองงาน */
  v_ok_at := v_start + (public.probation_months() || ' months')::interval;
  if v_t.from_probat and v_ok_at > v_end then
    return 0;
  end if;

  if coalesce(v_t.per_year, 0) > 0 then
    /* อายุงานครบปีที่เท่าไรเมื่อสิ้นรอบปีนั้น — ปีแรกได้วันตั้งต้น */
    /* วันที่ลบวันที่ได้จำนวนวันเป็นจำนวนเต็ม ไม่ใช่ช่วงเวลา */
    v_years := greatest(0, floor((v_end - coalesce(v_ok_at, v_start))::numeric / 365.25)::int);
    v_days := v_days + v_years * v_t.per_year;
    if v_t.max_days is not null then
      v_days := least(v_days, v_t.max_days);
    end if;
  end if;
  return v_days;
end $$;

/* ═══ 7. ฝ่ายบุคคลไม่ใช่ผู้อนุมัติของทุกใบอีกต่อไป ═══
 *
 * เปลี่ยนแค่บรรทัดเดียวในแต่ละฟังก์ชัน (ตัด or 'hr' = any (v_roles) ออก)
 * ที่เหลือคงเดิมทุกตัวอักษร — ด่าน own_request, not_pending, period_closed
 * และการลงบันทึกใน audit_log ไม่เปลี่ยน
 *
 * ฝ่ายบุคคลยังอนุมัติใบที่สายอนุมัติประทับถึง hr ได้เหมือนเดิม
 * และยังบันทึกเวลาแทนคนอื่นด้วย hr_* ได้เหมือนเดิม
 */

create or replace function public.decide_request(p_kind text, p_id uuid, p_ok boolean, p_note text default ''::text, p_hours numeric default null::numeric)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_me    uuid := public.my_employee_id();
  v_who   text := public.my_name();
  v_roles text[] := public.my_roles();
  v_route text;
  v_owner uuid;
  v_asked numeric;
  v_note  text := coalesce(trim(p_note), '');
  v_when  date;
  v_lock  date;
begin
  /* ผู้อนุมัติอาจไม่ใช่พนักงานในทะเบียน (ผู้บริหาร) แต่ต้องมีบทบาทในระบบ */
  if v_roles is null or array_length(v_roles, 1) is null then
    return jsonb_build_object('ok', false, 'reason', 'no_account');
  end if;
  if p_kind not in ('leave', 'ot', 'expense') then
    return jsonb_build_object('ok', false, 'reason', 'bad_kind');
  end if;
  if not p_ok and v_note = '' then
    return jsonb_build_object('ok', false, 'reason', 'need_reason');
  end if;

  perform pg_advisory_xact_lock(hashtext('decide:' || p_id::text));

  if p_kind = 'leave' then
    select employee_id, approver_role, to_date
      into v_owner, v_route, v_when
      from public.leave_requests where id = p_id and status = 'pending';
  elsif p_kind = 'ot' then
    select employee_id, approver_role, hours, work_date
      into v_owner, v_route, v_asked, v_when
      from public.ot_requests where id = p_id and status = 'pending';
  else
    select employee_id, approver_role, (month || '-01')::date
      into v_owner, v_route, v_when
      from public.expense_claims where id = p_id and status = 'pending';
  end if;

  if v_owner is null then
    return jsonb_build_object('ok', false, 'reason', 'not_pending');
  end if;
  /* ใบของตัวเองอนุมัติเองไม่ได้ — คนที่ไม่มีแถวในทะเบียนไม่มีใบของตัวเองอยู่แล้ว */
  if v_me is not null and v_owner = v_me then
    return jsonb_build_object('ok', false, 'reason', 'own_request');
  end if;
  /* ตัดสินได้เฉพาะบทบาทที่ใบประทับถึง (รอบที่ 273 — เดิม hr ตัดสินได้ทุกใบ) */
  if not (v_route = any (v_roles)) then
    return jsonb_build_object('ok', false, 'reason', 'not_approver');
  end if;

  /* วันของใบตกอยู่ในรอบที่ปิดจ่ายไปแล้ว — ตัดสินย้อนหลังไม่ได้
     ล็อกแยกตามกลุ่มจ่ายของเจ้าของใบ (รอบที่ 257) */
  v_lock := public.payroll_lock_for(v_owner);
  if v_lock is not null and v_when is not null and v_when <= v_lock then
    return jsonb_build_object('ok', false, 'reason', 'period_closed', 'locked_until', v_lock);
  end if;

  if p_kind = 'leave' then
    /* เดิมมีด่านกั้นไม่ให้อนุมัติเกินสิทธิ์ (รอบที่ 5) — เอาออกตาม SRS 1.5
       ลาเกินสิทธิ์อนุมัติได้ แล้วส่วนที่เกินไปนับเป็นขาดงานในสูตรเงินเดือนแทน */
    update public.leave_requests
       set status = case when p_ok then 'approved' else 'rejected' end,
           decided_by = v_me, decided_by_name = v_who, decided_at = now(), decision_note = v_note
     where id = p_id;
  elsif p_kind = 'ot' then
    if p_ok and p_hours is not null and (p_hours <= 0 or p_hours > v_asked) then
      return jsonb_build_object('ok', false, 'reason', 'bad_hours', 'asked', v_asked);
    end if;
    update public.ot_requests
       set status = case when p_ok then 'approved' else 'rejected' end,
           approved_hours = case when p_ok then coalesce(p_hours, v_asked) else null end,
           decided_by = v_me, decided_by_name = v_who, decided_at = now(), decision_note = v_note
     where id = p_id;
  else
    update public.expense_claims
       set status = case when p_ok then 'approved' else 'rejected' end,
           decided_by = v_me, decided_by_name = v_who, decided_at = now(), decision_note = v_note
     where id = p_id;
  end if;

  insert into public.audit_log (actor, action, target, detail)
  values (auth.uid(), 'decide_' || p_kind, p_id,
          jsonb_build_object('ok', p_ok, 'note', v_note, 'hours', p_hours));

  return jsonb_build_object('ok', true);
end $$;

create or replace function public.undo_decision(p_kind text, p_id uuid, p_why text)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_me    uuid := public.my_employee_id();
  v_roles text[] := public.my_roles();
  v_route text;
  v_why   text := coalesce(trim(p_why), '');
  v_paid  text;
  v_when  date;
  v_owner uuid;
  v_lock  date;
begin
  if v_roles is null or array_length(v_roles, 1) is null then
    return jsonb_build_object('ok', false, 'reason', 'no_account');
  end if;
  if v_why = '' then
    return jsonb_build_object('ok', false, 'reason', 'need_reason');
  end if;

  perform pg_advisory_xact_lock(hashtext('decide:' || p_id::text));

  if p_kind = 'leave' then
    select approver_role, to_date, employee_id into v_route, v_when, v_owner from public.leave_requests
      where id = p_id and status in ('approved', 'rejected');
  elsif p_kind = 'ot' then
    select approver_role, work_date, employee_id into v_route, v_when, v_owner from public.ot_requests
      where id = p_id and status in ('approved', 'rejected');
  elsif p_kind = 'expense' then
    select approver_role, paid_in, employee_id into v_route, v_paid, v_owner from public.expense_claims
      where id = p_id and status in ('approved', 'rejected');
    if v_paid is not null then
      return jsonb_build_object('ok', false, 'reason', 'already_paid', 'paid_in', v_paid);
    end if;
  else
    return jsonb_build_object('ok', false, 'reason', 'bad_kind');
  end if;

  if v_route is null then
    return jsonb_build_object('ok', false, 'reason', 'not_decided');
  end if;
  /* ถอนได้เฉพาะบทบาทที่ใบประทับถึง (รอบที่ 273 — เดิม hr ถอนของ gm ได้) */
  if not (v_route = any (v_roles)) then
    return jsonb_build_object('ok', false, 'reason', 'not_approver');
  end if;
  /* ล็อกแยกตามกลุ่มจ่ายของเจ้าของใบ (รอบที่ 257) */
  v_lock := public.payroll_lock_for(v_owner);
  if v_when is not null and v_lock is not null and v_when <= v_lock then
    return jsonb_build_object('ok', false, 'reason', 'period_closed', 'locked_until', v_lock);
  end if;

  if p_kind = 'leave' then
    update public.leave_requests set status = 'pending', decided_by = null, decided_at = null,
           undone_at = now(), undone_why = v_why where id = p_id;
  elsif p_kind = 'ot' then
    update public.ot_requests set status = 'pending', approved_hours = null, decided_by = null,
           decided_at = null, undone_at = now(), undone_why = v_why where id = p_id;
  else
    update public.expense_claims set status = 'pending', decided_by = null, decided_at = null,
           undone_at = now(), undone_why = v_why where id = p_id;
  end if;

  insert into public.audit_log (actor, action, target, detail)
  values (auth.uid(), 'undo_' || p_kind, p_id, jsonb_build_object('why', v_why));

  /* ใครกดย้อนเก็บไว้ที่ audit_log — ช่องผู้ตัดสินในใบถูกล้างไปแล้ว */
  return jsonb_build_object('ok', true);
end $$;

/*
 * ฟังก์ชันที่สร้างใหม่ในไฟล์นี้ต้องได้สิทธิ์ตามกฎใหม่ด้วย
 * (create or replace ไม่เปลี่ยนสิทธิ์ของตัวที่มีอยู่แล้ว แต่เขียนไว้ให้ชัด)
 */
grant execute on function public.sees_money() to authenticated;
grant execute on function public.may_file(text, uuid) to authenticated;
grant execute on function public.commission_base(text) to authenticated;
grant execute on function public.deal_paid(uuid) to authenticated;
grant execute on function public.invoice_no_of(uuid) to authenticated;
grant execute on function public.leave_quota(uuid, text, integer) to authenticated;
grant execute on function public.decide_request(text, uuid, boolean, text, numeric) to authenticated;
grant execute on function public.undo_decision(text, uuid, text) to authenticated;

revoke execute on function public.sees_money() from public, anon;
revoke execute on function public.may_file(text, uuid) from public, anon;
revoke execute on function public.commission_base(text) from public, anon;
revoke execute on function public.deal_paid(uuid) from public, anon;
revoke execute on function public.invoice_no_of(uuid) from public, anon;
revoke execute on function public.leave_quota(uuid, text, integer) from public, anon;
revoke execute on function public.decide_request(text, uuid, boolean, text, numeric) from public, anon;
revoke execute on function public.undo_decision(text, uuid, text) from public, anon;
