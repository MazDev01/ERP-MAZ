/*
 * รอบที่ 499 — "โอนโปรเจค" ต้องย้ายเจ้าของจริง (pm_id) ไม่ใช่แค่ชื่อบนจอ (PRJ-P10 ส่วนที่ 2a)
 *
 * ของเดิม sbTransferProject อัปเดตแค่ projects.pm (ชื่อ) ไม่แตะ projects.pm_id (รหัสพนักงาน
 * เจ้าของ) · ผลคือหลังโอนให้ SA/BD ตัว pm_id ยังชี้ PM คนเดิม จึงไม่มีกุญแจเจ้าของที่เชื่อถือได้
 * สำหรับเปิดสิทธิ์ให้ผู้รับโอนแก้โปรเจคของตัวเอง (เจ้าของเคาะ 24 ธ.ค. 2569 = ข้อ ก.)
 *
 * แก้: ทำฟังก์ชัน pm_transfer_project ที่ย้าย pm + pm_id + ลงแถว project_transfers ในธุรกรรมเดียว
 * ผู้รับโอนอ้างด้วยรหัสพนักงาน (emp_no) ซึ่งแปลงเป็น employees.id ฝั่งเซิร์ฟเวอร์ ไม่เชื่อค่าที่ส่งมา
 * gate ด้วย can_edit_pm() เหมือนเดิม (โอนได้เฉพาะ PM/GM/CEO) — ยังไม่เปิดสิทธิ์เขียนใหม่ให้ใคร
 * (การ grant ให้ผู้รับโอนแก้ได้จริงจะตามมาเป็น policy รอบถัดไป เมื่อ pm_id เชื่อถือได้แล้ว)
 *
 * เลขที่โปรเจคล็อกอยู่ (guard_project_edit) — ไม่แตะ · ทริกเกอร์ pm_refs_lock ยิงเฉพาะ
 * deal_id/invoice_id จึงไม่เกี่ยว
 */

begin;

create or replace function public.pm_transfer_project(
  p_pj      text,
  p_to_emp  text,
  p_to_name text,
  p_why     text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_proj  record;
  v_to_id uuid;
  v_name  text := coalesce(btrim(p_to_name), '');
  v_why   text := coalesce(btrim(p_why), '');
begin
  if not public.can_edit_pm() then
    return jsonb_build_object('ok', false, 'reason', 'denied');
  end if;
  if v_name = '' or v_why = '' then
    return jsonb_build_object('ok', false, 'reason', 'bad_input');
  end if;

  select id, pm, pm_id into v_proj from public.projects where pj = p_pj for update;
  if v_proj.id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  /* โอนให้คนเดิมไม่ใช่การโอน — ไม่ลงประวัติหลอก */
  if coalesce(v_proj.pm, '') = v_name then
    return jsonb_build_object('ok', true, 'noop', true);
  end if;

  /* แปลงรหัสพนักงานผู้รับโอนเป็น uuid ฝั่งเซิร์ฟเวอร์ — ไม่เจอก็ยังย้ายชื่อได้ แต่ pm_id คงเดิมไว้
     (coalesce กันเคสยังไม่ผูกรหัสพนักงาน จะได้ไม่ลบเจ้าของเดิมทิ้ง) */
  if coalesce(btrim(p_to_emp), '') <> '' then
    select id into v_to_id from public.employees where emp_no = btrim(p_to_emp);
  end if;

  insert into public.project_transfers (project_id, from_name, to_name, by_name, why)
  values (v_proj.id, coalesce(v_proj.pm, ''), v_name, public.my_name(), v_why);

  update public.projects
     set pm      = v_name,
         pm_id   = coalesce(v_to_id, pm_id),
         updated = (now() at time zone 'Asia/Bangkok')::date
   where id = v_proj.id;

  return jsonb_build_object('ok', true);
end $function$;

revoke all on function public.pm_transfer_project(text, text, text, text) from public, anon;
grant execute on function public.pm_transfer_project(text, text, text, text) to authenticated, service_role;

commit;
