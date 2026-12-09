/*
 * รอบที่ 283 — บัญชีอ่านอย่างเดียวสำหรับงานสำรองข้อมูล (backup_reader)
 *
 * ของเดิมงานสำรองรายวันต้องใช้ที่อยู่ฐานข้อมูลของบัญชี postgres ซึ่งทำได้ทุกอย่าง
 * ความลับตัวนั้นหลุดเมื่อไรคือเสียทั้งระบบ ไม่ใช่แค่ข้อมูลรั่ว
 * บัญชีนี้อ่านได้อย่างเดียว เฉพาะตารางที่อยู่ในชุดสำรองเท่านั้น
 *
 * ที่ตั้งใจไม่ให้
 *   - เขียน ลบ แก้โครงสร้าง (ไม่มี insert/update/delete/truncate/ddl)
 *   - ตารางนอกชุดสำรอง เช่น hook_config ที่เก็บกุญแจของระบบ
 *     และ push_devices ที่เก็บที่อยู่เครื่องของพนักงาน
 *   - สร้างฐานข้อมูล สร้างบัญชี หรือทำ replication
 *
 * ที่ต้องให้
 *   - BYPASSRLS เพราะไฟล์สำรองต้องมีทุกแถว ไม่ใช่เฉพาะแถวที่นโยบายปล่อยผ่าน
 *     (บัญชีนี้ล็อกอินได้ทางเดียวคือมีรหัสผ่าน ซึ่งไม่ได้อยู่ในไฟล์นี้)
 *   - auth.users เท่าที่ /api/backup เก็บ เพราะ user_accounts ชี้มาที่ตารางนี้
 *
 * รหัสผ่านไม่ได้อยู่ในไฟล์นี้ และต้องไม่อยู่ใน git — เจ้าของระบบตั้งเองใน
 * SQL editor ของ Supabase ด้วยคำสั่งเดียว (ดู RESTORE.md หัวข้อ "บัญชีสำหรับงานสำรอง")
 */
begin;

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'backup_reader') then
    /* ยังไม่มีรหัสผ่าน จึงล็อกอินไม่ได้จนกว่าเจ้าของระบบจะตั้งเอง */
    create role backup_reader with login nosuperuser nocreatedb nocreaterole noreplication;
  end if;
end $$;

/* ย้ำสิทธิ์ให้เป็นแบบนี้เสมอ เผื่อเคยถูกแก้ไว้ตอนไหน
   (ไม่สั่ง nosuperuser เพราะบัญชี postgres ของ Supabase ไม่ใช่ superuser
    จึงสั่งคำนั้นไม่ได้ — ตอนสร้างข้างบนตั้งไว้แล้ว และชุดทดสอบตรวจซ้ำอีกชั้น) */
alter role backup_reader nocreatedb nocreaterole noreplication;

/* ต้องอ่านข้ามนโยบายแถวได้ ไม่งั้นไฟล์สำรองจะขาดแถวไปเงียบ ๆ */
do $$
begin
  alter role backup_reader bypassrls;
exception when insufficient_privilege then
  raise warning 'ตั้ง BYPASSRLS ให้ backup_reader ไม่ได้ — ไฟล์สำรองอาจขาดแถว ต้องให้ผู้ดูแลฐานข้อมูลสั่งเอง';
end $$;

grant usage on schema public to backup_reader;

/* เฉพาะตารางในชุดสำรองเท่านั้น — รายชื่อชุดเดียวกับ src/lib/backup-tables.json
   ชุดทดสอบ tools/ci/backup-reader-test.mjs กันไม่ให้สองที่นี้หลุดคนละชุด */
do $$
declare
  t text;
begin
  for t in
    select x.name from (values
      ('employees'),
      ('user_accounts'),
      ('salary_steps'),
      ('work_hours'),
      ('punches'),
      ('time_edits'),
      ('time_reviews'),
      ('wfh_notices'),
      ('leave_requests'),
      ('leave_entitlements'),
      ('leave_types'),
      ('leave_clash_ok'),
      ('ot_requests'),
      ('expense_claims'),
      ('expense_fuel_rows'),
      ('expense_income_rows'),
      ('expense_other_rows'),
      ('pay_periods'),
      ('pay_approvals'),
      ('pay_adjusts'),
      ('pay_extras'),
      ('pay_reopens'),
      ('payruns'),
      ('payslips'),
      ('payslip_lines'),
      ('payslip_reads'),
      ('commissions'),
      ('customers'),
      ('customer_activities'),
      ('customer_changes'),
      ('presales_requests'),
      ('presales_rounds'),
      ('presales_notes'),
      ('presales_templates'),
      ('proposal_templates'),
      ('quotations'),
      ('quotation_revisions'),
      ('deals'),
      ('deal_contracts'),
      ('deal_contract_docs'),
      ('deal_installments'),
      ('followup_cols'),
      ('followup_cards'),
      ('followup_moves'),
      ('projects'),
      ('project_tasks'),
      ('project_acts'),
      ('project_chat'),
      ('project_docs'),
      ('project_drafts'),
      ('project_inbox'),
      ('project_transfers'),
      ('pm_events'),
      ('pm_event_edits'),
      ('task_asks'),
      ('task_reviews'),
      ('task_talks'),
      ('review_rounds'),
      ('review_comments'),
      ('review_files'),
      ('invoices'),
      ('invoice_collections'),
      ('payments'),
      ('receipts'),
      ('wht_rows'),
      ('billing_requests'),
      ('bill_scans'),
      ('job_orders'),
      ('ad_contents'),
      ('ad_runs'),
      ('system_settings'),
      ('approval_routes'),
      ('approval_routes_pos'),
      ('expense_kind_routes'),
      ('request_rights'),
      ('holidays'),
      ('work_areas'),
      ('doc_counters'),
      ('announcements'),
      ('attachments'),
      ('lead_files'),
      ('notify_settings'),
      ('user_prefs'),
      ('setting_log'),
      ('audit_log'),
      ('line_chats'),
      ('line_users')
    ) as x(name)
  loop
    if exists (select 1 from pg_tables where schemaname = 'public' and tablename = t) then
      execute format('grant select on public.%I to backup_reader', t);
    end if;
  end loop;
end $$;

/*
 * ทะเบียนผู้ใช้ — ผ่านฟังก์ชัน ไม่ใช่ให้สิทธิ์ทั้งสคีมา
 *
 * สคีมา auth เป็นของ supabase_admin บัญชี postgres จึงแจก usage ไม่ได้
 * (ลองแล้วได้แค่คำเตือน "no privileges were granted")
 * และถึงแจกได้ก็ไม่ควรแจก เพราะในนั้นมีตารางรหัสผ่านกับ token รวมอยู่ด้วย
 *
 * ทางที่เลือก: ฟังก์ชัน security definer ที่คืนเฉพาะช่องที่ไฟล์สำรองต้องใช้
 * ชุดเดียวกับที่ /api/backup เก็บ ไม่มีรหัสผ่าน ไม่มี token ใด ๆ
 * เรียกได้เฉพาะ backup_reader เท่านั้น
 */
create or replace function public.backup_auth_users()
returns table (
  id uuid,
  email text,
  phone text,
  created_at timestamptz,
  raw_user_meta_data jsonb,
  raw_app_meta_data jsonb
)
language plpgsql
stable
security definer
set search_path to ''
as $function$
declare
  /* ทะเบียนผู้ใช้ของ GoTrue รุ่นเก่าไม่มีช่อง phone (อิมเมจที่ CI ใช้ก็เป็นรุ่นนั้น)
     เขียนแบบประกอบคำสั่งตอนรัน ฟังก์ชันนี้จึงสร้างได้ทั้งบนของจริงและบนฐานข้อมูลทดสอบ */
  v_phone text := case
    when exists (
      select 1 from information_schema.columns
       where table_schema = 'auth' and table_name = 'users' and column_name = 'phone'
    ) then 'u.phone::text' else 'null::text' end;
begin
  return query execute format(
    'select u.id, u.email::text, %s, u.created_at, u.raw_user_meta_data, u.raw_app_meta_data'
    || ' from auth.users u order by u.created_at', v_phone);
end $function$;

revoke all on function public.backup_auth_users() from public, anon, authenticated;

/* กันพลาด: ถอนทุกสิทธิ์ที่ไม่ใช่การอ่านออก เผื่อเคยให้ไว้ */
revoke insert, update, delete, truncate, references, trigger
  on all tables in schema public from backup_reader;
revoke all on schema public from backup_reader;
grant usage on schema public to backup_reader;
revoke all on all functions in schema public from backup_reader;
revoke all on all sequences in schema public from backup_reader;
revoke create on schema public from backup_reader;

/* ให้สิทธิ์เรียกฟังก์ชันทะเบียนผู้ใช้เป็นขั้นสุดท้าย
   ไม่งั้นบรรทัด "ถอนทุกฟังก์ชัน" ข้างบนจะถอนของที่เพิ่งให้ไปด้วย */
grant execute on function public.backup_auth_users() to backup_reader;

commit;
