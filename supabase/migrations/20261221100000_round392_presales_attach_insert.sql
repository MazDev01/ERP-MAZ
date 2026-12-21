-- รอบที่ 392 — ทีมก่อนการขาย (ps) แนบไฟล์ตอน "ส่งงาน" ได้
--
-- รายงานปัญหา PRS-P01: คำขอก่อนการขายส่วนใหญ่ฝ่ายขายเป็นคนเปิด (created_by = ฝ่ายขาย)
-- นโยบาย att_insert สาขา presales เดิมอนุญาตเฉพาะ created_by = ตัวเอง หรือ can_edit_sales()
-- (sales/gm/ceo) ทีมก่อนการขายจึง INSERT แถว attachments ไม่ได้ ไฟล์ข้อเสนอที่แนบตอนส่งงาน
-- ถูกปฏิเสธ (403) เก็บแต่ชื่อ ฝ่ายขายเปิดไม่ได้
--
-- แก้: เพิ่ม has_role('ps') เข้าเงื่อนไขสาขา presales — ทีมก่อนการขายเป็นคนทำข้อเสนอให้ทุกคำขอ
-- อยู่แล้ว (กล่องงานรวมทุกประเภท) · ส่วนที่เหลือของนโยบายคงเดิมทุกตัว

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
    /* issuer: ฝ่ายบุคคลเท่านั้น ซึ่งครอบด้วย has_role('hr') ข้างบนอยู่แล้ว */
  )
);
