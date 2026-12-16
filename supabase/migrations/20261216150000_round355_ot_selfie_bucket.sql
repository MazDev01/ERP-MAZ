/* ═══════════════════════════════════════════════════════════════════
   รอบที่ 355 · ถังเก็บรูปเซลฟี่โอที — เฟส 3 (ฝั่งพนักงาน)

   ต่อจากรอบ 353 (ฐานข้อมูล + กันโกง) · รอบนี้เพิ่มที่เก็บไฟล์รูปจริง
   ถัง ot-selfies เป็นถังปิด เปิดด้วยลิงก์ชั่วคราวเท่านั้น

   ที่อยู่ไฟล์: <employee_id>/<ot_id>/<prompt_id>.jpg
     โฟลเดอร์แรก = รหัสพนักงาน (เจ้าของถ่ายลงโฟลเดอร์ตัวเองเท่านั้น)
     โฟลเดอร์สอง = รหัสใบโอที (ผู้อนุมัติใบนั้นเปิดดูได้)

   อ่านได้: เจ้าของ · ผู้ถือบทบาทผู้อนุมัติของใบนั้น · ผู้บริหาร (ceo)
   เขียนได้: เจ้าของลงโฟลเดอร์ตัวเอง · แก้/ลบไม่ได้ (หลักฐานห้ามแก้ย้อนหลัง)
   ═══════════════════════════════════════════════════════════════════ */

begin;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('ot-selfies', 'ot-selfies', false, 3145728, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

-- ─── อ่าน: เจ้าของ / ผู้อนุมัติใบนั้น / ผู้บริหาร ─────────────────
drop policy if exists ot_selfies_read on storage.objects;
create policy ot_selfies_read on storage.objects for select to authenticated
  using (
    bucket_id = 'ot-selfies'
    and (
      (storage.foldername(name))[1] = public.my_employee_id()::text
      or public.has_role('ceo')
      or exists (
        select 1 from public.ot_requests o
         where o.id::text = (storage.foldername(name))[2]
           and public.has_role(o.approver_role))
    )
  );

-- ─── เขียน: เจ้าของลงโฟลเดอร์ตัวเองเท่านั้น ───────────────────────
drop policy if exists ot_selfies_insert on storage.objects;
create policy ot_selfies_insert on storage.objects for insert to authenticated
  with check (
    bucket_id = 'ot-selfies'
    and (storage.foldername(name))[1] = public.my_employee_id()::text
  );

/* ไม่มี policy update/delete = แก้หรือลบไม่ได้ · รูปเป็นหลักฐาน */

commit;
