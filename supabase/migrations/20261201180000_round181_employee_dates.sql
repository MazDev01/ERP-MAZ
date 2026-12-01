/* ═══════════════════════════════════════════════════════════════════
   รอบที่ 181 · วันพ้นสภาพต้องไม่อยู่ก่อนวันเริ่มงาน

   ไล่ยิงเคสขอบใส่ทะเบียนพนักงาน (1 ธ.ค. 2569) ฐานข้อมูลยังรับแถวที่
   left_at < started_at ซึ่งเป็นไปไม่ได้จริง และทำให้สูตรเงินเดือนคิดวันติดลบ
   (payroll_lines ใช้ช่วง started_at..left_at หาสัดส่วนวันที่อยู่จริงในรอบ)
   ═══════════════════════════════════════════════════════════════════ */

alter table public.employees drop constraint if exists employees_left_after_start;
alter table public.employees add constraint employees_left_after_start
  check (left_at is null or started_at is null or left_at >= started_at);
