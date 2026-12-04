/*
 * หน้าโปรไฟล์อ่านข้อมูลประจำตัวของตัวเองกลับมาได้ (รอบที่ 256)
 *
 * ปัญหา: ช่อง employees.personal ถูกถอดออกจากสิทธิ์อ่านของตาราง (เหลือแต่เขียน)
 *        พนักงานกรอกแบบฟอร์มแล้วบันทึกเข้าจริง แต่เปิดหน้าใหม่อ่านกลับไม่ได้ ขึ้น 403
 *        ช่องเลยว่างเหมือนไม่เคยกรอก — ตอนนี้มีคนกรอกไว้แล้ว 10 คน
 *
 * ทำแบบเดียวกับบัญชีรับเงินเดือน (bank_of รอบที่ 144) คือไม่เปิดสิทธิ์อ่านคอลัมน์
 * เพราะกติกาแถวของตาราง employees ยอมให้หัวหน้าและผู้อนุมัติเห็นแถวลูกน้องด้วย
 * ถ้าเปิดสิทธิ์อ่านตรง ๆ หัวหน้าจะเห็นเลขบัตรประชาชนของลูกน้องไปด้วย
 * จึงอ่านผ่านฟังก์ชันที่คืนของ "เจ้าตัวคนเดียว" เท่านั้น
 */

create or replace function public.my_personal()
 returns jsonb
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  select coalesce(e.personal, '{}'::jsonb)
    from public.employees e
   where e.id = public.my_employee_id()
$function$;

revoke all on function public.my_personal() from public, anon;
grant execute on function public.my_personal() to authenticated;

comment on function public.my_personal() is
  'ข้อมูลประจำตัวในแบบฟอร์มของเจ้าตัวเท่านั้น — หัวหน้าและผู้อนุมัติอ่านไม่ได้';
