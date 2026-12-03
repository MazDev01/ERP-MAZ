/* ═══════════════════════════════════════════════════════════════════
   รอบที่ 228 · ไฟล์แนบของคำขอก่อนการขายต้องขึ้นถังจริง

   ฟอร์มคำขอก่อนการขายมีกล่องแนบไฟล์ แต่เก็บแค่ "ชื่อไฟล์" ไว้โชว์
   ทีมก่อนการขายจึงเห็นชื่อไฟล์แต่เปิดดูไม่ได้ (เหมือนปัญหาเดิมของใบลา)

   เปิดประเภทเอกสารใหม่ 'presales' ให้ทะเบียนไฟล์และถังเอกสาร
     แนบได้  = คนที่ยื่นคำขอใบนั้น หรือคนที่แก้งานขายได้ (ฝ่ายขาย/ก่อนการขาย)
     เปิดดู  = ใครที่เห็นงานขาย (เกณฑ์เดียวกับไฟล์ของผู้สนใจ)
   ═══════════════════════════════════════════════════════════════════ */

-- ─── ประเภทเอกสารที่ทะเบียนไฟล์รับ ──────────────────────────────
alter table public.attachments drop constraint if exists attachments_owner_kind_check;
alter table public.attachments add constraint attachments_owner_kind_check
  check (owner_kind = any (array['leave', 'expense', 'employee', 'ot', 'payroll',
                                'project', 'lead', 'template', 'presales']));

-- ─── ใครเปิดไฟล์ของเอกสารประเภทไหนได้ ───────────────────────────
create or replace function public.can_see_doc(p_kind text, p_owner uuid)
returns boolean language sql stable security definer set search_path = '' as $function$
  select case p_kind
    when 'leave' then exists (
      select 1 from public.leave_requests r
       where r.id = p_owner
         and (r.employee_id = public.my_employee_id()
              or r.approver_role = any (public.my_roles())
              or public.has_role('hr')))
    when 'ot' then exists (
      select 1 from public.ot_requests r
       where r.id = p_owner
         and (r.employee_id = public.my_employee_id()
              or r.approver_role = any (public.my_roles())
              or public.has_role('hr')))
    when 'expense' then exists (
      select 1 from public.expense_claims c
       where c.id = p_owner
         and (c.employee_id = public.my_employee_id()
              or c.approver_role = any (public.my_roles())
              or public.has_role('hr')))
    when 'employee' then p_owner = public.my_employee_id() or public.has_role('hr')
    when 'payroll' then public.has_role('hr') or public.has_role('ceo')
    when 'project' then public.can_see_project(p_owner)
    /* ไฟล์ของผู้สนใจ — ใครเห็นงานขายก็เปิดได้ */
    when 'lead' then public.can_see_sales()
                     and exists (select 1 from public.customers c where c.id = p_owner)
    /*
     * ไฟล์เทมเพลตของคลังก่อนการขาย (รอบที่ 158)
     * อ่าน = ใครเห็นงานขาย · ส่วนการเขียนคุมที่นโยบายของถังและทะเบียนไฟล์
     */
    when 'template' then public.can_see_sales()
                         and exists (select 1 from public.presales_templates t where t.id = p_owner)
    /* ไฟล์ที่ฝ่ายขายแนบมากับคำขอก่อนการขาย (รอบที่ 228) */
    when 'presales' then public.can_see_sales()
                         and exists (select 1 from public.presales_requests r where r.id = p_owner)
    else false
  end;
$function$;

-- ─── ทะเบียนไฟล์: เพิ่มสิทธิ์แนบและอ่านของ presales ──────────────
drop policy if exists att_insert on public.attachments;
create policy att_insert on public.attachments for insert to authenticated
with check (
  uploaded_by = public.my_employee_id()
  and path like (owner_kind || '/' || owner_id::text || '/%')
  and path not like '%..%'
  and (
    public.has_role('hr')
    or (owner_kind = 'employee' and owner_id = public.my_employee_id())
    or (owner_kind = 'leave' and exists (
          select 1 from public.leave_requests r
           where r.id = owner_id and r.employee_id = public.my_employee_id()))
    or (owner_kind = 'ot' and exists (
          select 1 from public.ot_requests o
           where o.id = owner_id and o.employee_id = public.my_employee_id()))
    or (owner_kind = 'expense' and exists (
          select 1 from public.expense_claims c
           where c.id = owner_id and c.employee_id = public.my_employee_id()))
    or (owner_kind = 'project' and public.can_see_project(owner_id))
    or (owner_kind = 'lead' and public.can_edit_sales())
    or (owner_kind = 'template' and public.template_row_ok(owner_id))
    /* คำขอก่อนการขาย — คนที่ยื่นใบนั้น หรือคนที่แก้งานขายได้ (รอบที่ 228) */
    or (owner_kind = 'presales' and exists (
          select 1 from public.presales_requests r
           where r.id = owner_id
             and (r.created_by = public.my_employee_id() or public.can_edit_sales())))
  )
);

drop policy if exists att_read on public.attachments;
create policy att_read on public.attachments for select to authenticated
using (
  public.has_role('hr')
  or uploaded_by = public.my_employee_id()
  or (owner_kind = 'employee' and owner_id = public.my_employee_id())
  or (owner_kind = 'leave' and exists (select 1 from public.leave_requests r where r.id = owner_id))
  or (owner_kind = 'expense' and exists (select 1 from public.expense_claims c where c.id = owner_id))
  or (owner_kind = 'project' and public.can_see_project(owner_id))
  or (owner_kind = 'lead' and public.can_see_sales())
  or (owner_kind = 'template' and public.can_see_sales())
  /* ไฟล์ของคำขอก่อนการขาย — ใครเห็นงานขายก็เห็นรายการไฟล์ (รอบที่ 228) */
  or (owner_kind = 'presales' and public.can_see_sales())
);

-- ─── ถังเอกสาร: ให้ที่อยู่ขึ้นต้นด้วย presales/ อัปโหลดได้ ───────
drop policy if exists docs_insert on storage.objects;
create policy docs_insert on storage.objects for insert to authenticated
with check (
  bucket_id = 'docs'
  and (
    (split_part(name, '/', 1) = 'proposal' and (public.has_role('ceo') or public.has_role('hr')))
    or (split_part(name, '/', 1) = 'bill' and public.has_role('acc'))
    or (split_part(name, '/', 1) = 'template' and public.template_upload_ok(name))
    or (split_part(name, '/', 1) = any (array['leave', 'ot', 'expense', 'employee', 'payroll', 'project', 'lead', 'presales'])
        and public.doc_owner_of(name) is not null
        and public.can_see_doc(split_part(name, '/', 1), public.doc_owner_of(name)))
  )
);
