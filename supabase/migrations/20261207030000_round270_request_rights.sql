/*
 * สิทธิ์ยื่นใบ — ให้ฐานข้อมูลกันเอง ไม่ใช่กันแค่ที่หน้าจอ (รอบที่ 270)
 *
 * ก่อนรอบนี้ การซ่อนเมนูอยู่ที่หน้าจออย่างเดียว (src/lib/nav.ts)
 * ใครรู้วิธีเรียก API เองก็ยื่นใบที่บทบาทตัวเองไม่มีสิทธิ์ได้ และใบไปโผล่ในคิวผู้อนุมัติจริง
 * ตรวจเมื่อ 7 ธ.ค. 2569 พบสามจุด
 *   แม่บ้าน      ยื่นใบโอทีได้ทั้งที่ไม่มีเมนู
 *   ฝึกงาน       ยื่นใบโอทีได้ทั้งที่ไม่มีเมนู
 *   ฝึกงาน       ยื่นใบเบิกได้ทั้งที่ไม่มีเมนู
 *
 * รอบนี้ย้ายกติกาออกจากโค้ดหน้าจอมาเป็นข้อมูลในตาราง request_rights
 * หน้าจอกับกติกาแถวอ่านจากตารางเดียวกัน ไม่มีชื่อตำแหน่งฝังอยู่ในกติกาแถว
 * แก้สิทธิ์ = แก้ข้อมูลในตาราง ไม่ต้องแก้โค้ด
 *
 * ค่าเริ่มต้นตรงกับ src/lib/request-rights.json ตัวต่อตัว และชุดทดสอบใน CI เทียบให้ทุกครั้ง
 */

create table if not exists public.request_rights (
  kind    text not null check (kind in ('leave', 'ot', 'expense', 'payslip')),
  role    text not null,
  allowed boolean not null default true,
  primary key (kind, role)
);

comment on table public.request_rights is
  'บทบาทไหนยื่นใบประเภทไหนได้ — ต้นฉบับชุดเดียวของหน้าจอและกติกาแถว (รอบที่ 270)';

insert into public.request_rights (kind, role, allowed) values
  ('leave', 'sales', true),
  ('leave', 'ps', true),
  ('leave', 'pm', true),
  ('leave', 'acc', true),
  ('leave', 'hr', true),
  ('leave', 'staff', true),
  ('leave', 'gm', true),
  ('leave', 'ceo', false),
  ('leave', 'intern', true),
  ('leave', 'maid', true),
  ('ot', 'sales', true),
  ('ot', 'ps', true),
  ('ot', 'pm', true),
  ('ot', 'acc', true),
  ('ot', 'hr', true),
  ('ot', 'staff', true),
  ('ot', 'gm', true),
  ('ot', 'ceo', false),
  ('ot', 'intern', false),
  ('ot', 'maid', false),
  ('expense', 'sales', true),
  ('expense', 'ps', true),
  ('expense', 'pm', true),
  ('expense', 'acc', true),
  ('expense', 'hr', true),
  ('expense', 'staff', true),
  ('expense', 'gm', true),
  ('expense', 'ceo', false),
  ('expense', 'intern', false),
  ('expense', 'maid', true),
  ('payslip', 'sales', true),
  ('payslip', 'ps', true),
  ('payslip', 'pm', true),
  ('payslip', 'acc', true),
  ('payslip', 'hr', true),
  ('payslip', 'staff', true),
  ('payslip', 'gm', true),
  ('payslip', 'ceo', false),
  ('payslip', 'intern', false),
  ('payslip', 'maid', true)
on conflict (kind, role) do update set allowed = excluded.allowed;

alter table public.request_rights enable row level security;

/* ทุกคนที่เข้าระบบอ่านได้ เพราะหน้าจอต้องใช้สร้างเมนู — แก้ได้เฉพาะฝ่ายบุคคล */
drop policy if exists rights_read on public.request_rights;
create policy rights_read on public.request_rights
  for select to authenticated using (true);

drop policy if exists rights_write on public.request_rights;
create policy rights_write on public.request_rights
  for all to authenticated using (public.has_role('hr')) with check (public.has_role('hr'));

grant select on public.request_rights to authenticated;
grant insert, update, delete on public.request_rights to authenticated;

/*
 * คนนี้ยื่นใบประเภทนี้ได้ไหม — ดูจากบทบาทของบัญชีที่ผูกกับทะเบียนคนนั้น
 * ตอบตามคนที่ "ชื่ออยู่บนใบ" ไม่ใช่คนที่กดยื่น ฝ่ายบุคคลยื่นแทนก็ยังต้องเช็คสิทธิ์ของเจ้าของใบ
 * คนที่ยังไม่มีบัญชีผู้ใช้ ถือว่ายื่นได้ เพราะตัดสินจากบทบาทไม่ได้ และมีแต่ฝ่ายบุคคลที่ยื่นแทนได้อยู่แล้ว
 */
create or replace function public.may_file(p_kind text, p_employee uuid)
 returns boolean
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  select coalesce(
    (select bool_or(r.allowed)
       from public.user_accounts a
       cross join lateral unnest(a.roles) as ar(role)
       join public.request_rights r on r.kind = p_kind and r.role = ar.role
      where a.employee_id = p_employee
        and a.status = 'active'),
    true)
$function$;

comment on function public.may_file(text, uuid) is
  'คนนี้ยื่นใบประเภทนี้ได้ไหม ตามตาราง request_rights (รอบที่ 270)';

grant execute on function public.may_file(text, uuid) to authenticated;

/* ── ใส่การตรวจสิทธิ์ลงในกติกาแถวของใบทั้งสามประเภท ── */

drop policy if exists ot_insert on public.ot_requests;
create policy ot_insert on public.ot_requests
  for insert to authenticated
  with check (
    public.can_file_for(employee_id)
    and status = 'pending'
    and public.may_file('ot', employee_id)
  );

drop policy if exists leave_insert on public.leave_requests;
create policy leave_insert on public.leave_requests
  for insert to authenticated
  with check (
    public.can_file_for(employee_id)
    and status = 'pending'
    and public.may_file('leave', employee_id)
  );

drop policy if exists claim_insert on public.expense_claims;
create policy claim_insert on public.expense_claims
  for insert to authenticated
  with check (
    public.can_file_for(employee_id)
    and status in ('draft', 'pending')
    and public.may_file('expense', employee_id)
  );

notify pgrst, 'reload schema';
