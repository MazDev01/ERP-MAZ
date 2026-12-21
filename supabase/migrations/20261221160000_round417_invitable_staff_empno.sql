begin;

/*
 * PRJ-P01 / PRJ-P02 / PRJ-P36 — หน้าจอ PM และทีมต้องเห็น "ชื่อจริง" ของเพื่อนร่วมงาน
 * และมอบงาน/โอนโปรเจค/ตั้งผู้ตรวจให้พนักงานจริงได้
 *
 * บัญชี PM/พนักงาน/ทีมก่อนการขายอ่านตาราง employees ได้แค่แถวของตัวเอง (employees_read)
 * หน้าจอจึงแปลงรหัส (เช่น E22) เป็นชื่อไม่ได้ และรายชื่อมอบงานตกไปใช้ชุดตัวอย่างในเบราว์เซอร์
 *
 * ขยายฟังก์ชันรายชื่อย่อ invitable_staff (รอบ 352) ให้คืน "รหัสพนักงาน (emp_no)" และ
 * "ชื่อเล่น (nick)" เพิ่มจากเดิม เพื่อให้ฝั่งเว็บอ้างคนด้วยรหัสพนักงานแบบเดียวกับที่งานโปรเจค
 * เก็บใน whos/reviewers/back.by ได้ และโชว์ชื่อเล่นตามกติกาการแสดงผลทั้งระบบ
 *
 * ยังคืนเฉพาะ รหัส ชื่อ ชื่อเล่น และตำแหน่งงาน ของพนักงานที่ยังทำงานอยู่ — ไม่มีข้อมูลส่วนตัว
 * (เงินเดือน เบอร์ ที่อยู่ ฯลฯ) ชื่อและตำแหน่งเหล่านี้ปรากฏในปฏิทิน/สายอนุมัติทั่วระบบอยู่แล้ว
 * เปิดให้ผู้ใช้ที่ล็อกอินทุกคนอ่านเหมือนเดิม
 */
/* เปลี่ยนคอลัมน์ที่คืน (เพิ่ม emp_no, nick) = เปลี่ยน return type — CREATE OR REPLACE ทำไม่ได้ ต้อง DROP ก่อน */
drop function if exists public.invitable_staff();

create function public.invitable_staff()
returns table(id uuid, emp_no text, name text, nick text, pos_key text)
language sql stable security definer set search_path = ''
as $$
  select e.id,
         e.emp_no,
         btrim(e.first_name || ' ' || e.last_name) as name,
         e.nick,
         e.pos_key
  from public.employees e
  where e.status = 'active'
  order by btrim(e.first_name || ' ' || e.last_name)
$$;

grant execute on function public.invitable_staff() to authenticated;

notify pgrst, 'reload schema';

commit;
