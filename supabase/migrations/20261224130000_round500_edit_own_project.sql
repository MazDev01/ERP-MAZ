/*
 * รอบที่ 500 — ผู้รับโอนแก้โปรเจคของตัวเองได้ (PRJ-P10 ส่วนที่ 2b · เจ้าของเคาะ 24 ธ.ค. 2569 = ข้อ ก.)
 *
 * ของเดิม การเขียนโปรเจคทั้งหมด (ปิดงาน · ร่างแผน · ยืนยันแผน · แนบ/ลบเอกสาร) ผ่านด่าน
 * can_edit_pm() = pm/gm/ceo เท่านั้น · ทีมก่อนการขาย (SA/BD) ที่รับโอนโปรเจคมาดูแลจึงเปิดหน้า
 * ได้แต่บันทึกอะไรไม่ได้ (RLS บล็อกเงียบ ๆ)
 *
 * รอบ 499 ทำให้ "โอนโปรเจค" ย้าย pm_id (รหัสพนักงานเจ้าของ) ไปที่ผู้รับโอนแล้ว จึงมีกุญแจ
 * เจ้าของที่เชื่อถือได้ · รอบนี้เพิ่ม can_edit_project(โปรเจค) = can_edit_pm() หรือเป็นเจ้าของ
 * (pm_id = ตัวเอง) แล้วเปลี่ยนเฉพาะ write policy ที่เจ้าของต้องใช้เดินงานที่รับโอน จาก
 * can_edit_pm() เป็น can_edit_project(<โปรเจคของแถวนั้น>)
 *
 * ขอบเขตจำกัดเท่าที่ P10 ระบุว่าพัง — ตารางที่เหลือ (ads/review/task_reviews ฯลฯ) คงด่านเดิม
 * ไม่เปิดกว้างเกิน · ส่วนอ่าน (can_see_pm) · แชท/ความเคลื่อนไหว (can_see_pm) · แนบไฟล์โปรเจค
 * (can_see_project) คงเดิมทุกตัว
 */

begin;

-- ═══ 1. ด่านเจ้าของโปรเจค ══════════════════════════════════════════
/* แก้โปรเจคได้ = เป็น pm/gm/ceo หรือเป็นเจ้าของโปรเจค (pm_id = รหัสพนักงานของผู้ล็อกอิน)
   รหัสพนักงานต้องไม่ว่าง กัน null = null เผลอผ่าน */
create or replace function public.can_edit_project(p_project uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.can_edit_pm()
      or (public.my_employee_id() is not null
          and exists (select 1 from public.projects p
                       where p.id = p_project and p.pm_id = public.my_employee_id()));
$$;
revoke all on function public.can_edit_project(uuid) from public, anon;
grant execute on function public.can_edit_project(uuid) to authenticated, service_role;

/* เวอร์ชันอ้างด้วยเลขที่โปรเจค (pj) — ร่างแผนเก็บด้วย pj ไม่ใช่ uuid
   โปรเจคที่ยังไม่ถูกสร้าง (ร่างของงานใหม่) จะไม่เจอแถว เหลือแค่ can_edit_pm ผ่าน = รัดกุมไว้ก่อน */
create or replace function public.can_edit_project_pj(p_pj text) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.can_edit_pm()
      or (public.my_employee_id() is not null
          and exists (select 1 from public.projects p
                       where p.pj = p_pj and p.pm_id = public.my_employee_id()));
$$;
revoke all on function public.can_edit_project_pj(text) from public, anon;
grant execute on function public.can_edit_project_pj(text) to authenticated, service_role;

-- ═══ 2. โปรเจค — แก้ข้อมูล (ปิดงาน/เปลี่ยนชื่อ/แผน) ═══════════════
drop policy if exists projects_change on public.projects;
create policy projects_change on public.projects
  for update to authenticated
  using (public.can_edit_project(id))
  with check (public.can_edit_project(id));

-- ═══ 3. เอกสารโปรเจค — แนบ/แก้/ลบ ════════════════════════════════
drop policy if exists project_docs_write on public.project_docs;
create policy project_docs_write on public.project_docs
  for insert to authenticated with check (public.can_edit_project(project_id));
drop policy if exists project_docs_change on public.project_docs;
create policy project_docs_change on public.project_docs
  for update to authenticated
  using (public.can_edit_project(project_id))
  with check (public.can_edit_project(project_id));
drop policy if exists project_docs_delete on public.project_docs;
create policy project_docs_delete on public.project_docs
  for delete to authenticated using (public.can_edit_project(project_id));

-- ═══ 4. งานย่อย — ยืนยัน/แก้แผน (คนถืองานอัปเดตงานตัวเองได้เหมือนเดิม) ═══
drop policy if exists project_tasks_write on public.project_tasks;
create policy project_tasks_write on public.project_tasks
  for insert to authenticated with check (public.can_edit_project(project_id));
drop policy if exists project_tasks_change on public.project_tasks;
create policy project_tasks_change on public.project_tasks
  for update to authenticated
  using (public.can_edit_project(project_id) or public.owns_task(whos))
  with check (public.can_edit_project(project_id) or public.owns_task(whos));
drop policy if exists project_tasks_delete on public.project_tasks;
create policy project_tasks_delete on public.project_tasks
  for delete to authenticated using (public.can_edit_project(project_id));

-- ═══ 5. ร่างแผน — บันทึก/แก้/ทิ้ง (อ้างด้วย pj) ═══════════════════
drop policy if exists project_drafts_write on public.project_drafts;
create policy project_drafts_write on public.project_drafts
  for insert to authenticated with check (public.can_edit_project_pj(pj));
drop policy if exists project_drafts_change on public.project_drafts;
create policy project_drafts_change on public.project_drafts
  for update to authenticated
  using (public.can_edit_project_pj(pj))
  with check (public.can_edit_project_pj(pj));
drop policy if exists project_drafts_delete on public.project_drafts;
create policy project_drafts_delete on public.project_drafts
  for delete to authenticated using (public.can_edit_project_pj(pj));

-- ═══ 6. ยืนยันแผน (RPC) — ด่านตามเจ้าของโปรเจค ════════════════════
/* ส่วนอื่นของฟังก์ชันคงเดิมทุกบรรทัด เปลี่ยนแค่ด่านสิทธิ์จาก can_edit_pm เป็น can_edit_project */
create or replace function public.project_plan_save(
  p_project uuid, p_phases jsonb, p_due date, p_tasks jsonb, p_previous int[] default null
) returns jsonb
language plpgsql security invoker set search_path = '' as $$
begin
  if not public.can_edit_project(p_project) then
    return jsonb_build_object('ok', false, 'reason', 'denied');
  end if;
  update public.projects
     set phases = p_phases, due = coalesce(p_due, due), updated = (now() at time zone 'Asia/Bangkok')::date
   where id = p_project;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  if p_previous is not null then
    perform public.project_tasks_reorder(p_project, p_previous);
  end if;
  perform public.project_tasks_put(p_project, p_tasks);
  delete from public.project_tasks where project_id = p_project and idx >= jsonb_array_length(p_tasks);
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.project_plan_save(uuid, jsonb, date, jsonb, int[]) from public, anon;
grant execute on function public.project_plan_save(uuid, jsonb, date, jsonb, int[]) to authenticated;

commit;
