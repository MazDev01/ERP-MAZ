-- ╔══════════════════════════════════════════════════════════════════╗
-- ║ รอบที่ 342 — เครื่องรับแจ้งเตือนของบัญชีที่ไม่ใช่พนักงาน (ACT-P05)     ║
-- ╚══════════════════════════════════════════════════════════════════╝
/*
 * ผู้บริหาร (CEO) มีบัญชีเข้าระบบ แต่ตั้งใจไม่ผูกกับทะเบียนพนักงาน (รอบที่ 10)
 * ตาราง push_devices บังคับ employee_id not null มาตั้งแต่รอบที่ 4
 * บัญชีแบบนี้จึงลงทะเบียนเครื่องไม่ได้เลย — หน้าจอขึ้นว่า
 * "บัญชีนี้ยังไม่ผูกกับพนักงาน — แจ้งฝ่ายบุคคล" ทั้งที่ฝ่ายบุคคลทำอะไรให้ไม่ได้
 * และใบที่รอผู้บริหารอนุมัติก็ไม่เคยเด้งเข้าเครื่องเขา
 *
 * แก้โดยให้เครื่องเป็นของ "บัญชี" ได้ด้วย ไม่ใช่ของพนักงานอย่างเดียว
 *   employee_id = พนักงานเจ้าของเครื่อง (ว่างได้แล้ว)
 *   user_id     = บัญชีเข้าระบบเจ้าของเครื่อง (ตั้งทุกแถวนับจากนี้)
 * ต้องมีอย่างน้อยหนึ่งช่อง
 */

alter table public.push_devices alter column employee_id drop not null;

alter table public.push_devices
  add column if not exists user_id uuid references auth.users (id) on delete cascade;

/* แถวเก่าผูกไว้กับพนักงาน — เติมบัญชีของพนักงานคนนั้นให้ครบก่อนบังคับกติกา */
update public.push_devices d
   set user_id = a.user_id
  from public.user_accounts a
 where a.employee_id = d.employee_id
   and d.user_id is null;

alter table public.push_devices
  drop constraint if exists push_devices_owner_chk;
alter table public.push_devices
  add constraint push_devices_owner_chk
  check (employee_id is not null or user_id is not null);

create index if not exists push_user_idx on public.push_devices (user_id);

comment on column public.push_devices.user_id is
  'บัญชีเข้าระบบเจ้าของเครื่อง — บัญชีที่ไม่มีทะเบียนพนักงาน (ผู้บริหาร) ใช้ช่องนี้ช่องเดียว';

/*
 * นโยบายเดิมดูแต่ employee_id บัญชีที่ไม่มีทะเบียนพนักงานจึงแตะแถวของตัวเองไม่ได้
 * เพิ่มทางของบัญชีเข้าไป โดยยังเป็น "ของใครของมัน" เหมือนเดิม
 */
drop policy if exists device_own on public.push_devices;
create policy device_own on public.push_devices for all to authenticated
  using (
    (employee_id is not null and employee_id = public.my_employee_id())
    or (user_id is not null and user_id = auth.uid())
  )
  with check (
    (employee_id is not null and employee_id = public.my_employee_id())
    or (user_id is not null and user_id = auth.uid())
  );
