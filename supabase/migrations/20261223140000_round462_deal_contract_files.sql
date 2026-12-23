/* ═══════════════════════════════════════════════════════════════════
   รอบที่ 462 · แนบสัญญาดีลเก็บไฟล์จริง (SAL-P21)

   กล่อง "แนบสัญญา" ในหน้าดีลเดิมเก็บได้แค่ชื่อไฟล์หรือลิงก์ ไฟล์จริงไม่เคยถูกส่งไปไหน
   รายการที่มีแค่ชื่อจึงขึ้นป้าย "ไฟล์ PDF" ทั้งที่ไม่มีไฟล์ให้เปิด

   เปิดประเภทเอกสาร 'deal' ให้ทะเบียนไฟล์ (attachments) และถังเอกสาร (docs)
     แนบ = ฝ่ายขาย (ฝ่ายขายเป็นคนแนบสัญญา ตามต้นแบบ deals.html · แนบได้ทุกแถว)
     เปิดดู = ใครที่เห็นงานขาย
   ที่อยู่ไฟล์ในถัง: deal/<deal_id>/<เวลา>-<ชื่อไฟล์> · เก็บ path ไว้ในแถว deal_contracts
   ═══════════════════════════════════════════════════════════════════ */

/* ที่อยู่ไฟล์จริงในถัง — ว่าง = แนบมาเป็นลิงก์หรือชื่ออย่างเดียว (ของเดิม) */
alter table public.deal_contracts add column if not exists path text not null default '';

alter table public.attachments drop constraint if exists attachments_owner_kind_check;
alter table public.attachments add constraint attachments_owner_kind_check
  check (owner_kind = any (array['leave', 'expense', 'employee', 'ot', 'payroll',
                                'project', 'lead', 'template', 'presales', 'issuer', 'deal']));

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
    when 'template' then public.can_see_sales()
                         and exists (select 1 from public.presales_templates t where t.id = p_owner)
    /* ไฟล์ที่ฝ่ายขายแนบมากับคำขอก่อนการขาย (รอบที่ 228) */
    when 'presales' then public.can_see_sales()
                         and exists (select 1 from public.presales_requests r where r.id = p_owner)
    /* เอกสารแนบใบเสนอราคาของผู้ออกเอกสาร (รอบที่ 231) — เป็นเอกสารบริษัท ไม่ผูกกับตารางไหน */
    when 'issuer' then public.has_role('hr') or public.has_role('ceo') or public.can_see_sales()
    /* สัญญาที่ฝ่ายขายแนบกับดีล (รอบที่ 462) — ใครเห็นงานขายก็เปิดได้ */
    when 'deal' then public.can_see_sales()
                     and exists (select 1 from public.deals d where d.id = p_owner)
    else false
  end;
$function$;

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
    or (owner_kind = 'presales' and exists (
          select 1 from public.presales_requests r
           where r.id = owner_id
             and (r.created_by = public.my_employee_id()
                  or public.can_edit_sales()
                  or public.has_role('ps'))))  -- PRS-P01: ทีมก่อนการขายแนบไฟล์ส่งงานได้
    /* สัญญาดีล — ฝ่ายขายแนบได้ทุกแถว (รอบที่ 462) */
    or (owner_kind = 'deal' and public.can_edit_sales()
          and exists (select 1 from public.deals d where d.id = owner_id))
    /* issuer: ฝ่ายบุคคลเท่านั้น ซึ่งครอบด้วย has_role('hr') ข้างบนอยู่แล้ว */
  )
);

drop policy if exists att_read on public.attachments;
create policy att_read on public.attachments for select to authenticated
using (
  public.has_role('hr')
  or uploaded_by = public.my_employee_id()
  or (owner_kind = 'employee' and owner_id = public.my_employee_id())
  or (owner_kind = 'leave' and exists (select 1 from public.leave_requests r where r.id = owner_id))
  /* ตารางคำขอมีกติกาแถวของตัวเองอยู่แล้ว เห็นใบไหนก็เห็นรายการไฟล์ของใบนั้น */
  or (owner_kind = 'ot' and exists (select 1 from public.ot_requests o where o.id = owner_id))
  or (owner_kind = 'expense' and exists (select 1 from public.expense_claims c where c.id = owner_id))
  or (owner_kind = 'project' and (public.can_see_project(owner_id) or public.review_file_visible(path)))
  or (owner_kind = 'lead' and public.can_see_sales())
  or (owner_kind = 'template' and public.can_see_sales())
  or (owner_kind = 'presales' and public.can_see_sales())
  /* เอกสารบริษัทที่แนบไปกับใบเสนอราคา — คนออกใบต้องเห็น (รอบที่ 231) */
  or (owner_kind = 'issuer' and (public.can_see_sales() or public.has_role('ceo')))
  /* สัญญาที่ฝ่ายขายแนบกับดีล (รอบที่ 462) */
  or (owner_kind = 'deal' and public.can_see_sales())
);

drop policy if exists docs_insert on storage.objects;
create policy docs_insert on storage.objects for insert to authenticated
with check (
  bucket_id = 'docs'
  and (
    (split_part(name, '/', 1) = 'proposal' and (public.has_role('ceo') or public.has_role('hr')))
    or (split_part(name, '/', 1) = 'bill' and public.has_role('acc'))
    or (split_part(name, '/', 1) = 'template' and public.template_upload_ok(name))
    or (split_part(name, '/', 1) = 'issuer' and public.has_role('hr'))
    or (split_part(name, '/', 1) = any (array['leave', 'ot', 'expense', 'employee', 'payroll', 'project', 'lead', 'presales', 'deal'])
        and public.doc_owner_of(name) is not null
        and public.can_see_doc(split_part(name, '/', 1), public.doc_owner_of(name)))
  )
);
