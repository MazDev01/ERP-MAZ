begin;

/*
 * ฝ่ายบุคคลแก้เงินเดือนและตำแหน่งของตัวเองไม่ได้ (รายงานปัญหา HRM-P04)
 *
 * อาการ: เวลาทำงานกับวันลา ฝ่ายบุคคลแก้ให้ตัวเองไม่ได้อยู่แล้ว
 * แต่หน้าทะเบียนพนักงานกลับปรับเงินเดือนและตำแหน่งของตัวเองได้ ไม่มีใครตรวจ
 *
 * กันที่ฐานข้อมูล ไม่ใช่ที่หน้าจอ เพราะหน้าจอเลี่ยงได้ด้วยการยิงตรง
 * ผู้บริหารยังทำให้ฝ่ายบุคคลได้ตามปกติ (คนละคนกับเจ้าของแถว)
 */
create or replace function public.guard_self_pay()
returns trigger language plpgsql security definer set search_path to '' as $function$
declare
  v_me uuid := public.my_employee_id();
begin
  if auth.uid() is null or v_me is null then
    return new;
  end if;
  if tg_table_name = 'salary_steps' then
    if new.employee_id = v_me then
      raise exception 'own_salary' using errcode = 'P0001',
        hint = 'ปรับเงินเดือนหรือตำแหน่งของตัวเองไม่ได้ ให้ผู้บริหารเป็นคนทำให้';
    end if;
    return new;
  end if;
  /* ตารางพนักงาน — ห้ามเฉพาะช่องตำแหน่ง ช่องอื่นของตัวเองยังแก้ได้เหมือนเดิม */
  if new.id = v_me
     and (new.position is distinct from old.position
          or new.pos_key is distinct from old.pos_key
          or new.pos_more is distinct from old.pos_more
          or new.emp_type is distinct from old.emp_type) then
    raise exception 'own_position' using errcode = 'P0001',
      hint = 'เปลี่ยนตำแหน่งหรือประเภทการจ้างของตัวเองไม่ได้ ให้ผู้บริหารเป็นคนทำให้';
  end if;
  return new;
end $function$;

drop trigger if exists salary_steps_self_guard on public.salary_steps;
create trigger salary_steps_self_guard
  before insert on public.salary_steps
  for each row execute function public.guard_self_pay();

drop trigger if exists employees_self_position_guard on public.employees;
create trigger employees_self_position_guard
  before update on public.employees
  for each row execute function public.guard_self_pay();

/*
 * บรรทัด "แก้ไขข้อมูลล่าสุดโดย …" ไม่เคยขึ้น เพราะไม่มีใครเขียน edited_by (รายงานปัญหา HRM-P28)
 * ให้ทริกเกอร์ที่ประทับเวลาอยู่แล้วประทับชื่อคนแก้ไปด้วย — หน้าจอจะได้ไม่ต้องส่งมาเอง
 */
create or replace function public.touch_updated_at()
returns trigger language plpgsql set search_path to '' as $function$
begin
  new.updated_at := now();
  if tg_table_name = 'employees' and auth.uid() is not null then
    new.edited_by := coalesce(public.my_employee_id(), new.edited_by);
  end if;
  return new;
end $function$;

/*
 * เปิดรอบจ่ายกลับ = สลิปที่เผยแพร่ไปแล้วถูกถอน แต่ไม่มีใครบอกพนักงาน (รายงานปัญหา HRM-P23)
 *
 * กระดิ่งของพนักงานอ่านประวัติการถอนสลิปจาก pay_reopens ที่ kind = 'slip'
 * ของเดิม reopen_payrun ลงไว้เฉพาะ kind = 'payrun' รายการแจ้งเตือนจึงไม่เคยขึ้น
 */
create or replace function public.reopen_payrun(p_month text, p_group text, p_why text)
returns jsonb language plpgsql security definer set search_path to '' as $function$
declare
  v_me   uuid := public.my_employee_id();
  v_why  text := coalesce(trim(p_why), '');
  v_pub  boolean := false;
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

  select coalesce(bool_or(s.published), false) into v_pub
    from public.payslips s where s.month = p_month and s.pay_group = p_group;

  update public.payslips set published = false, published_at = null
   where month = p_month and pay_group = p_group;
  update public.expense_claims c set paid_in = null
   where c.paid_in = p_month
     and exists (select 1 from public.payslip_lines s
                  where s.month = p_month
                    and s.pay_group = p_group
                    and s.employee_id = c.employee_id);
  perform public.void_pay_approval(p_month, p_group, v_why);

  insert into public.pay_reopens (kind, month, pay_group, why, by)
  values ('payrun', p_month, p_group, v_why, v_me);
  /* สลิปที่เผยแพร่ไปแล้วเท่านั้นที่ต้องบอกพนักงาน — ยังไม่เคยเผยแพร่ก็ไม่มีอะไรหายไปจากเขา */
  if v_pub then
    insert into public.pay_reopens (kind, month, pay_group, why, by)
    values ('slip', p_month, p_group, 'เปิดรอบจ่ายกลับเพื่อแก้ไข · ' || v_why, v_me);
  end if;
  insert into public.audit_log (actor, action, detail)
  values (auth.uid(), 'reopen_payrun',
          jsonb_build_object('month', p_month, 'group', p_group, 'why', v_why));
  return jsonb_build_object('ok', true);
end $function$;

/*
 * นับครั้งที่พนักงานเปิดดูและดาวน์โหลดสลิปของตัวเอง (รายงานปัญหา HRM-P16)
 *
 * ตาราง payslip_reads มีอยู่แล้วแต่ไม่มีใครเขียน ตัวนับบนหน้าฝ่ายบุคคลจึงเป็น 0 เสมอ
 * นับเฉพาะรอบที่เผยแพร่แล้ว — ก่อนเผยแพร่คนที่เปิดคือฝ่ายบุคคลที่มาตรวจงาน ไม่ใช่เจ้าของสลิป
 */
create or replace function public.count_payslip_read(p_month text, p_kind text)
returns jsonb language plpgsql security definer set search_path to '' as $function$
declare
  v_me uuid := public.my_employee_id();
begin
  if v_me is null then
    return jsonb_build_object('ok', false, 'reason', 'no_account');
  end if;
  if p_kind not in ('view', 'download') then
    return jsonb_build_object('ok', false, 'reason', 'bad_kind');
  end if;
  /* ต้องเป็นรอบที่เผยแพร่สลิปของกลุ่มจ่ายของคนนี้แล้วเท่านั้น */
  if not exists (
    select 1 from public.payslips s
     join public.employees e on e.id = v_me
    where s.month = p_month and s.published
      and s.pay_group = case when e.emp_type = 'probat' then 'day' else 'month' end
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_published');
  end if;

  insert into public.payslip_reads (month, employee_id, views, downloads)
  values (p_month, v_me,
          case when p_kind = 'view' then 1 else 0 end,
          case when p_kind = 'download' then 1 else 0 end)
  on conflict (month, employee_id) do update
    set views = public.payslip_reads.views + case when p_kind = 'view' then 1 else 0 end,
        downloads = public.payslip_reads.downloads + case when p_kind = 'download' then 1 else 0 end;
  return jsonb_build_object('ok', true);
end $function$;

/*
 * HRM-P05 — ผู้บริหารจัดการบัญชีผู้ใช้ได้ด้วย
 *
 * ฝ่ายบุคคลแก้บัญชีของตัวเองไม่ได้ (own_account) ถ้าบริษัทมีฝ่ายบุคคลคนเดียว
 * ก็ไม่มีใครรีเซ็ตรหัสหรือแก้เมนูของบัญชีนั้นได้เลย ทั้งที่หน้าจอบอกให้ผู้บริหารทำแทน
 * กติกาอื่นคงเดิม: แก้บัญชีตัวเองไม่ได้ และบทบาท ceo ให้/ถอดได้เฉพาะผู้บริหาร
 */
create or replace function public.can_set_account(p_employee text, p_roles text[] default null::text[])
 returns text
 language plpgsql
 stable
 set search_path to ''
as $function$
declare
  v_target uuid;
  v_target_roles text[];
begin
  if not (public.has_role('hr') or public.has_role('ceo')) then return 'not_hr'; end if;
  select e.id into v_target from public.employees e
   where e.id::text = p_employee or e.emp_no = p_employee;
  if v_target is null then return 'no_employee'; end if;
  if v_target = public.my_employee_id() then return 'own_account'; end if;
  select a.roles into v_target_roles from public.user_accounts a where a.employee_id = v_target;
  if not public.has_role('ceo')
     and ('ceo' = any (coalesce(p_roles, '{}')) or 'ceo' = any (coalesce(v_target_roles, '{}'))) then
    return 'ceo_only';
  end if;
  return null;
end $function$;

/* หน้าจัดการบัญชีต้องอ่านรายชื่อบัญชีได้ ผู้บริหารจึงต้องอ่าน user_accounts ได้เหมือนฝ่ายบุคคล
   (ตาราง employees ผู้บริหารอ่านได้อยู่แล้วตามนโยบาย employees_read) */
drop policy if exists accounts_read on public.user_accounts;
create policy accounts_read on public.user_accounts for select
  using (user_id = auth.uid() or public.has_role('hr') or public.has_role('ceo'));

/*
 * HRM-P02 — สิทธิ์ลาที่ตั้งเฉพาะคน ต้องมีผลกับเงินเดือนด้วย
 *
 * หน้าจอเก็บสิทธิ์รายคนไว้สองที่: employees.leave_days (แท็บสิทธิ์ลาในแฟ้มพนักงาน
 * และหน้าตั้งค่าระบบ) กับตาราง leave_entitlements (ยกมาจากระบบเดิม)
 * ฝั่งหน้าจอ (leave-store.baseDays) อ่าน employees.leave_days ก่อน แต่ฝั่งฐานข้อมูล
 * อ่านแต่ leave_entitlements เงินเดือนจึงยังหักวันลาเกินสิทธิ์ด้วยค่ากลาง
 * ตั้งสิทธิ์ให้ใครเป็นพิเศษแล้วไม่มีผล · ลำดับเดียวกับหน้าจอ: รายคน → ยกมา → ค่ากลาง
 */
create or replace function public.leave_quota_base(p_employee uuid, p_type text, p_year_be integer)
 returns numeric
 language plpgsql
 stable security definer
 set search_path to ''
as $function$
declare
  v_t      record;
  v_own    numeric;
  v_start  date;
  v_ok_at  date;
  v_end    date := public.leave_year_to(p_year_be);
  v_years  int;
  v_days   numeric;
begin
  select * into v_t from public.leave_types where code = p_type;
  if v_t.code is null then
    return null;
  end if;

  /* สิทธิ์ที่ฝ่ายบุคคลตั้งให้คนนี้โดยตรง มาก่อนทุกอย่าง (ผู้ใช้สั่ง 8 ต.ค. 2569) */
  select nullif(e.leave_days ->> p_type, '')::numeric into v_own
    from public.employees e where e.id = p_employee;
  if v_own is not null then
    return v_own;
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
    v_years := greatest(0, floor((v_end - coalesce(v_ok_at, v_start))::numeric / 365.25)::int);
    v_days := v_days + v_years * v_t.per_year;
    if v_t.max_days is not null then
      v_days := least(v_days, v_t.max_days);
    end if;
  end if;
  return v_days;
end $function$;

commit;
