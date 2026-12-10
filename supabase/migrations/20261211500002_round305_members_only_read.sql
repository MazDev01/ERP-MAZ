/*
 * รอบที่ 305 · #49 — "ล็อกอินได้" ไม่เท่ากับ "เป็นคนของบริษัท"
 *
 * โปรเจคจริงเปิดสมัครด้วยอีเมล คนที่สมัครเองได้บทบาท authenticated โดยไม่มีแถว
 * user_accounts และอ่านตั้งค่าทั้งก้อน (รวมอัตราเงิน) พิกัดบริษัท สายอนุมัติ ฯลฯ ได้
 * เพราะ policy เขียนว่า using (true)
 *
 * การปิดสมัครใน Supabase Dashboard เป็นงานของคน ไฟล์นี้ปิดฝั่งฐานข้อมูล
 * ให้ถึงจะมีบัญชีหลุดเข้ามาก็ไม่เห็นอะไร
 */

/*
 * คนของบริษัท = มีบัญชีที่ยังใช้งานได้ และถ้าผูกกับพนักงาน พนักงานต้องยังไม่พ้นสภาพ
 * ใช้เกณฑ์เดียวกับ has_role() ไม่ใช้ my_employee_id() เพราะผู้บริหารไม่มีแถวในทะเบียน
 */
create or replace function public.is_member()
returns boolean
language sql
stable
security definer
set search_path to ''
as $function$
  select exists (
    select 1
      from public.user_accounts a
      left join public.employees e on e.id = a.employee_id
     where a.user_id = auth.uid()
       and a.status = 'active'
       and (a.employee_id is null or e.status = 'active'))
$function$;

comment on function public.is_member() is
  'คนที่ล็อกอินมีบัญชีของบริษัทที่ยังใช้งานได้ (รอบที่ 305)';

revoke all on function public.is_member() from public, anon;
grant execute on function public.is_member() to authenticated, service_role;

/*
 * เติมด่าน "ต้องเป็นคนของบริษัท" เข้าไปในเงื่อนไขเดิมของแต่ละ policy
 * ต่อยอดจากเงื่อนไขที่ใช้อยู่จริง ไม่เขียนทับ — ใครกระชับ policy ไหนไว้ก่อนหน้าก็ยังอยู่ครบ
 */
do $do$
declare r record;
begin
  for r in
    select schemaname, tablename, policyname, qual
      from pg_policies
     where cmd = 'SELECT'
       and (schemaname, policyname) in (
             ('public', 'routes_read'), ('public', 'routes_pos_read'),
             ('public', 'expense_kind_routes_read'), ('public', 'holiday_read'),
             ('public', 'ltypes_read'), ('public', 'period_read'), ('public', 'slips_read'),
             ('public', 'rights_read'), ('public', 'ss_wage_bands_read'),
             ('public', 'settings_read'), ('public', 'areas_read'), ('public', 'hours_read'),
             ('public', 'announce_read'), ('storage', 'avatars_read'))
  loop
    execute format('alter policy %I on %I.%I using ((select public.is_member()) and (%s))',
                   r.policyname, r.schemaname, r.tablename, r.qual);
  end loop;
end $do$;

/*
 * ฟังก์ชันที่ข้าม RLS ให้ — ต้องมีด่านเดียวกัน
 * auth.uid() ว่าง = งานฝั่งระบบ (กุญแจระบบ, pg_cron) ซึ่ง anon เรียกฟังก์ชันพวกนี้ไม่ได้อยู่แล้ว
 */
create or replace function public.pay_settings()
returns jsonb
language sql
stable
security definer
set search_path to ''
as $function$
  select case when auth.uid() is null or public.is_member()
    then coalesce((select data from public.system_settings where id), '{}'::jsonb)
    else '{}'::jsonb end
$function$;

create or replace function public.photo_list()
returns table(emp_no text, path text)
language sql
stable
security definer
set search_path to ''
as $function$
  select e.emp_no, e.photo_path
    from public.employees e
   where coalesce(e.photo_path, '') <> ''
     and (auth.uid() is null or public.is_member())
$function$;

create or replace function public.setting_notices(p_days integer default 7)
returns table(id text, at timestamptz, by_name text, area text, detail text)
language sql stable security definer set search_path = '' as $function$
  select l.id::text, l.at, coalesce(l.by_name, ''), l.area, l.detail
    from public.setting_log l
   where l.at > now() - make_interval(days => greatest(1, least(60, p_days)))
     and (auth.uid() is null or public.is_member())
     /* หมวดที่มีผลกับคนทำงาน — ตรงกับ ADMIN_AUDIENCE ในกระดิ่ง
        หมวดที่เป็นเรื่องภายในของผู้ดูแล (บัญชีผู้ใช้ การเชื่อมต่อ ข้อมูลตัวอย่าง ฯลฯ) ไม่อยู่ในนี้ */
     and l.area in ('เวลาทำงาน', 'พื้นที่เข้างาน', 'วันหยุดบริษัท', 'การลา',
                    'อัตราและภาษี', 'บทบาทและสิทธิ์', 'ตำแหน่งและสายอนุมัติ',
                    'ข้อมูลบริษัท', 'เลขที่เอกสาร')
   order by l.at desc
   limit 200
$function$;

/*
 * log_setting() เคยให้ใครก็ได้ที่ล็อกอินเขียน "ประกาศการเปลี่ยนตั้งค่า" ที่เด้งถึงทุกคน
 *
 * ฝ่ายบุคคลและผู้บริหารลงได้ทุกหมวด คนของบริษัทลงได้เฉพาะสองหมวดที่เกิดจากหน้างานจริง
 * และไม่อยู่ในประกาศถึงทุกคน: คำขออนุมัติ (หัวหน้ายกเลิกการอนุมัติ)
 * กับตัวเลือกในรายการ (เพิ่มตัวเลือกจากกล่องกรอกข้อมูล)
 */
create or replace function public.log_setting(
  p_area    text,
  p_detail  text,
  p_by_name text default ''
) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_me   uuid := public.my_employee_id();
  v_name text := nullif(trim(coalesce(p_by_name, '')), '');
begin
  if not public.is_member()
     or (p_area not in ('คำขออนุมัติ', 'ตัวเลือกในรายการ')
         and not (public.has_role('hr') or public.has_role('ceo'))) then
    raise exception 'ไม่มีสิทธิ์ลงประวัติการตั้งค่าหมวดนี้' using errcode = '42501';
  end if;
  if v_name is null then
    select trim(coalesce(nick, first_name)) into v_name from public.employees where id = v_me;
  end if;
  insert into public.setting_log (by, by_name, area, detail)
  values (v_me, coalesce(v_name, ''), p_area, p_detail);
end $$;
