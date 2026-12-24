/*
 * รอบที่ 510 — แยก "ผู้ดูแลที่รับโอน" ออกจาก "เจ้าของค่าคอม" (PRJ-P10 แก้ข้อขัดแย้ง · เจ้าของเคาะ 24 ธ.ค. 2569 = แนะนำ)
 *
 * ปัญหาที่เจอตอนทดสอบจริง: รอบ 499 ทำให้ pm_transfer_project ย้าย projects.pm_id ไปที่ผู้รับโอน
 * แต่ projects.pm_id คือฐานจ่ายค่าคอม PM และถูกล็อกห้ามเปลี่ยนด้วยทริกเกอร์ projects_owner_lock
 * (รอบ 301 · กันคนแย่งฐานค่าคอม) → การโอนทุกครั้ง raise 'commission_owner_locked' ล้มทั้งยวง
 * = ฟีเจอร์โอนโปรเจค "พัง" บนโปรดักชัน (regression) และถ้าฝืนย้ายได้ ค่าคอม PM จะย้ายตามไปผิด ๆ
 *
 * ทางแก้ (เจ้าของเลือก "แยกผู้ดูแลออกจากเจ้าของค่าคอม"):
 *   - pm_id = เจ้าของค่าคอม คงเดิม ล็อกไว้เหมือนเดิม ค่าคอมไม่ขยับ
 *   - handler_id = ผู้ดูแลปัจจุบัน (คอลัมน์ใหม่ เปลี่ยนได้) · โอน = ย้าย handler_id ไม่แตะ pm_id
 *     → ทริกเกอร์ owner-lock ไม่ยิง (จับเฉพาะ pm_id/deal_id) การโอนจึงสำเร็จ
 *   - สิทธิ์แก้ = can_edit_pm() หรือเป็น handler_id · เผื่อโปรเจคที่ยังไม่เคยโอน (handler_id ว่าง)
 *     ให้ fallback เป็น pm_id เพื่อคงพฤติกรรมรอบ 500 ไว้ไม่ให้ใครหลุดสิทธิ์
 *
 * "โปรเจคที่รับโอน" ฝั่งหน้าจอกรองด้วยชื่อ projects.pm (= ชื่อผู้ดูแล) อยู่แล้ว ไม่ต้องแก้ frontend
 * เพราะ RPC ยังตั้ง pm = ชื่อผู้รับโอนเหมือนเดิม · ลายเซ็น RPC ไม่เปลี่ยน sbTransferProject ใช้ได้เลย
 */

begin;

-- ═══ 1. คอลัมน์ผู้ดูแลปัจจุบัน (แยกจากเจ้าของค่าคอม pm_id) ═══════════
alter table public.projects
  add column if not exists handler_id uuid references public.employees(id) on delete set null;
comment on column public.projects.handler_id is
  'ผู้ดูแลปัจจุบัน (ผู้รับโอน) — ให้สิทธิ์แก้โปรเจค แยกจาก pm_id ที่เป็นเจ้าของค่าคอม (คงที่)';

-- ═══ 2. โอนโปรเจค — ย้าย pm (ชื่อ) + handler_id เท่านั้น ไม่แตะ pm_id ═══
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

  /* แปลงรหัสพนักงานผู้รับโอนเป็น uuid ฝั่งเซิร์ฟเวอร์ — ไม่เชื่อค่าที่ส่งมา
     ไม่เจอก็ย้ายชื่อได้แต่ handler_id เป็น null (สิทธิ์แก้ fallback ไป pm_id เจ้าของเดิม) */
  if coalesce(btrim(p_to_emp), '') <> '' then
    select id into v_to_id from public.employees where emp_no = btrim(p_to_emp);
  end if;

  insert into public.project_transfers (project_id, from_name, to_name, by_name, why)
  values (v_proj.id, coalesce(v_proj.pm, ''), v_name, public.my_name(), v_why);

  /* ไม่แตะ pm_id เด็ดขาด — ค่าคอม PM คงอยู่กับเจ้าของเดิม ทริกเกอร์ owner-lock จึงไม่ยิง */
  update public.projects
     set pm         = v_name,
         handler_id = v_to_id,
         updated    = (now() at time zone 'Asia/Bangkok')::date
   where id = v_proj.id;

  return jsonb_build_object('ok', true);
end $function$;

revoke all on function public.pm_transfer_project(text, text, text, text) from public, anon;
grant execute on function public.pm_transfer_project(text, text, text, text) to authenticated, service_role;

-- ═══ 3. สิทธิ์แก้โปรเจค = PM/GM/CEO หรือเป็นผู้ดูแล (handler_id) ═══════
/* handler_id ว่าง (ยังไม่เคยโอน) → fallback เป็น pm_id คงพฤติกรรมรอบ 500 */
create or replace function public.can_edit_project(p_project uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.can_edit_pm()
      or (public.my_employee_id() is not null
          and exists (
            select 1 from public.projects p
             where p.id = p_project
               and coalesce(p.handler_id, p.pm_id) = public.my_employee_id()));
$$;
revoke all on function public.can_edit_project(uuid) from public, anon;
grant execute on function public.can_edit_project(uuid) to authenticated, service_role;

create or replace function public.can_edit_project_pj(p_pj text) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.can_edit_pm()
      or (public.my_employee_id() is not null
          and exists (
            select 1 from public.projects p
             where p.pj = p_pj
               and coalesce(p.handler_id, p.pm_id) = public.my_employee_id()));
$$;
revoke all on function public.can_edit_project_pj(text) from public, anon;
grant execute on function public.can_edit_project_pj(text) to authenticated, service_role;

commit;
