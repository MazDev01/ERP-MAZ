--
-- ถอยคืนรอบที่ 305 (audit #27 เลน system) — ใช้เมื่อหน้าเว็บจริงพังหลัง apply
--
--   psql "<เส้นทางฐานข้อมูลจริง>" -f supabase/rollback/rollback305.sql
--
-- ต้องถอยโค้ดหน้าเว็บกลับไปพร้อมกันด้วย โค้ดรอบ 305 เรียกฟังก์ชันที่ไฟล์นี้ลบทิ้ง
-- ถอยคืนแล้วช่องโหว่กลับมาเปิด ให้ใช้เป็นทางออกชั่วคราวเท่านั้น
--
begin;

-- ── 20261211500004 · ประวัติฝ่ายขายแก้ไม่ได้ (#60 ข้อ 6) ────────────
-- ต้องถอยโค้ดเว็บ (sbMoveCustomer) ด้วย ไม่งั้นหน้าเว็บเรียกฟังก์ชันที่ไม่มีแล้ว
drop trigger if exists customers_guard_move on public.customers;
drop function if exists public.guard_customer_move();
drop function if exists public.move_customer(uuid, text, text, text);
grant insert, update, delete on public.customer_changes to authenticated;
grant update, delete on public.deal_contracts, public.quotation_revisions to authenticated;
create policy customer_changes_write on public.customer_changes for insert to authenticated
  with check (public.can_edit_sales());
create policy customer_changes_change on public.customer_changes for update to authenticated
  using (public.can_edit_sales()) with check (public.can_edit_sales());
create policy customer_changes_delete on public.customer_changes for delete to authenticated
  using (public.can_edit_sales() and not public.lead_has_docs(customer_id));
create policy deal_contracts_change on public.deal_contracts for update to authenticated
  using (public.can_edit_sales()) with check (public.can_edit_sales());
create policy quotation_revisions_change on public.quotation_revisions for update to authenticated
  using (public.can_write_quotation()) with check (public.can_write_quotation());

-- ── 20261211500003 · รหัสผูก LINE (#60 ข้อ 3) ────────────────────────
create or replace function public.line_link_code()
returns jsonb language plpgsql security definer set search_path to '' as $function$
declare
  v_me   uuid := public.my_employee_id();
  v_code text;
begin
  if v_me is null then
    return jsonb_build_object('ok', false, 'reason', 'no_account');
  end if;
  if exists (select 1 from public.line_users u where u.employee_id = v_me) then
    return jsonb_build_object('ok', false, 'reason', 'already_linked');
  end if;

  delete from public.line_link_codes where employee_id = v_me and used_at is null;
  v_code := lpad((floor(random() * 1000000))::int::text, 6, '0');
  insert into public.line_link_codes (code, employee_id, expires_at)
  values (v_code, v_me, now() + interval '10 minutes');

  return jsonb_build_object('ok', true, 'code', v_code, 'minutes', 10);
end $function$;

-- ── 20261211500002 · อ่านได้เฉพาะคนของบริษัท (#49) ──────────────────
-- config.toml (enable_signup, minimum_password_length) ถอยด้วย git แยกต่างหาก
alter policy routes_read on public.approval_routes using (true);
alter policy routes_pos_read on public.approval_routes_pos using (true);
alter policy expense_kind_routes_read on public.expense_kind_routes using (true);
alter policy holiday_read on public.holidays using (true);
alter policy ltypes_read on public.leave_types using (true);
alter policy period_read on public.pay_periods using (true);
alter policy slips_read on public.payslips using (true);
alter policy rights_read on public.request_rights using (true);
alter policy ss_wage_bands_read on public.ss_wage_bands using (true);
alter policy settings_read on public.system_settings using (true);
alter policy areas_read on public.work_areas using (true);
alter policy hours_read on public.work_hours using (true);
alter policy announce_read on public.announcements
  using ((until_at is null or until_at > now()) and (cardinality(roles) = 0 or roles && public.my_roles()));
alter policy avatars_read on storage.objects using (bucket_id = 'avatars');

create or replace function public.pay_settings()
returns jsonb language sql stable security definer set search_path to '' as $function$
  select coalesce((select data from public.system_settings where id), '{}'::jsonb)
$function$;

create or replace function public.photo_list()
returns table(emp_no text, path text) language sql stable security definer set search_path to '' as $function$
  select e.emp_no, e.photo_path from public.employees e where coalesce(e.photo_path, '') <> ''
$function$;

create or replace function public.setting_notices(p_days integer default 7)
returns table(id text, at timestamptz, by_name text, area text, detail text)
language sql stable security definer set search_path = '' as $function$
  select l.id::text, l.at, coalesce(l.by_name, ''), l.area, l.detail
    from public.setting_log l
   where l.at > now() - make_interval(days => greatest(1, least(60, p_days)))
     and l.area in ('เวลาทำงาน', 'พื้นที่เข้างาน', 'วันหยุดบริษัท', 'การลา',
                    'อัตราและภาษี', 'บทบาทและสิทธิ์', 'ตำแหน่งและสายอนุมัติ',
                    'ข้อมูลบริษัท', 'เลขที่เอกสาร')
   order by l.at desc
   limit 200
$function$;

create or replace function public.log_setting(p_area text, p_detail text, p_by_name text default '')
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  v_me   uuid := public.my_employee_id();
  v_name text := nullif(trim(coalesce(p_by_name, '')), '');
begin
  if v_name is null then
    select trim(coalesce(nick, first_name)) into v_name from public.employees where id = v_me;
  end if;
  insert into public.setting_log (by, by_name, area, detail)
  values (v_me, coalesce(v_name, ''), p_area, p_detail);
end $$;

drop function if exists public.is_member();

-- ── 20261211500001 · หาบัญชีตอนล็อกอิน (#33) ────────────────────────
drop function if exists public.login_account(text);

commit;
