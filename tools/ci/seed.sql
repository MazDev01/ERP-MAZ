/*
 * ─────────────────────────────────────────────────────────────────────
 * ข้อมูลจำลองสำหรับฐานข้อมูลทดสอบของ CI เท่านั้น
 * ห้ามรันกับระบบจริง — ชื่อ รหัสพนักงาน และบัญชีในไฟล์นี้ไม่ใช่คนจริงสักคน
 * ─────────────────────────────────────────────────────────────────────
 *
 * สร้างพนักงานจำลอง 11 คน ครบทุกตำแหน่งที่ระบบมีสายอนุมัติให้
 * ชุดทดสอบ tools/approver-test.mjs จะได้ไม่ผูกกับทะเบียนพนักงานจริง
 *
 * ตำแหน่งที่ครอบ: ผู้จัดการทั่วไป · ฝ่ายบุคคล · บัญชี · ฝ่ายขาย · ผู้จัดการโครงการ
 *                 ก่อนการขาย · แม่บ้าน · พนักงานทั่วไป (กราฟิก/เว็บ) · ทดลองงาน · ฝึกงาน
 * รหัสผู้ใช้ทุกตัวขึ้นต้นด้วย qa- เพื่อให้แยกออกจากบัญชีจริงได้ทันที
 */

/* บัญชีเข้าระบบจำลอง — ของจริงมาจากบริการยืนยันตัวตนของ Supabase */
insert into auth.users (instance_id, id, aud, role, email, encrypted_password, created_at, updated_at)
select '00000000-0000-0000-0000-000000000000',
       ('00000000-0000-4000-8000-0000000000' || lpad(n::text, 2, '0'))::uuid,
       'authenticated', 'authenticated', 'qa' || n || '@local.test', 'x', now(), now()
  from generate_series(1, 11) as n
on conflict (id) do nothing;

/* ผู้บริหารจำลอง — ไม่ผูกทะเบียนพนักงาน เหมือนเจ้าของกิจการในระบบจริง */
insert into auth.users (instance_id, id, aud, role, email, encrypted_password, created_at, updated_at)
values ('00000000-0000-0000-0000-000000000000', '00000000-0000-4000-8000-0000000000ce',
        'authenticated', 'authenticated', 'qa-ceo@local.test', 'x', now(), now())
on conflict (id) do nothing;

with คน (n, emp_no, first_name, last_name, position, pos_key, role_key) as (values
  ( 1, 'QA01', 'จีเอ็ม',   'ทดสอบ', 'gm',    'gm',      'gm'),
  ( 2, 'QA02', 'บุคคล',    'ทดสอบ', 'hr',    'hr',      'hr'),
  ( 3, 'QA03', 'บัญชี',    'ทดสอบ', 'acc',   'acc',     'acc'),
  ( 4, 'QA04', 'ขาย',      'ทดสอบ', 'sales', 'sales',   'sales'),
  ( 5, 'QA05', 'โครงการ',  'ทดสอบ', 'pm',    'pm',      'pm'),
  ( 6, 'QA06', 'ก่อนขาย',  'ทดสอบ', 'ps',    'sa',      'presales'),
  ( 7, 'QA07', 'แม่บ้าน',  'ทดสอบ', 'maid',  'maid',    'maid'),
  ( 8, 'QA08', 'กราฟิก',   'ทดสอบ', 'staff', 'graphic', 'staff'),
  ( 9, 'QA09', 'เว็บ',     'ทดสอบ', 'staff', 'website', 'staff'),
  (10, 'QA10', 'ทดลองงาน', 'ทดสอบ', 'staff', 'website', 'staff'),
  (11, 'QA11', 'ฝึกงาน',   'ทดสอบ', 'staff', 'graphic', 'intern')
)
insert into public.employees (id, emp_no, first_name, last_name, position, pos_key, status, started_at)
select ('00000000-0000-4000-9000-0000000000' || lpad(n::text, 2, '0'))::uuid,
       emp_no, first_name, last_name, position, pos_key, 'active', date '2026-01-01' + n
  from คน
on conflict (id) do nothing;

with คน (n, username, role_key) as (values
  ( 1, 'qa-gm',       'gm'),
  ( 2, 'qa-hr',       'hr'),
  ( 3, 'qa-acc',      'acc'),
  ( 4, 'qa-sales',    'sales'),
  ( 5, 'qa-pm',       'pm'),
  ( 6, 'qa-presales', 'ps'),
  ( 7, 'qa-maid',     'maid'),
  ( 8, 'qa-graphic',  'staff'),
  ( 9, 'qa-website',  'staff'),
  (10, 'qa-probation','staff'),
  (11, 'qa-intern',  'intern')
)
insert into public.user_accounts (user_id, employee_id, username, roles, status, display_name)
select ('00000000-0000-4000-8000-0000000000' || lpad(n::text, 2, '0'))::uuid,
       ('00000000-0000-4000-9000-0000000000' || lpad(n::text, 2, '0'))::uuid,
       username, array[role_key], 'active', username
  from คน
on conflict do nothing;

/* ผู้บริหารจำลอง — มีบัญชีแต่ไม่อยู่ในทะเบียน ใช้ทดสอบการหาชื่อทางที่สอง */
insert into public.user_accounts (user_id, employee_id, username, roles, status, display_name)
values ('00000000-0000-4000-8000-0000000000ce'::uuid, null, 'qa-ceo', array['ceo'], 'active', 'ผู้บริหารจำลอง')
on conflict do nothing;
