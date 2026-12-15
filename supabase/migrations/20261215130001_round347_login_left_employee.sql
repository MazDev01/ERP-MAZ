begin;

/*
 * พนักงานที่พ้นสภาพแล้วต้องเข้าระบบไม่ได้ (รายงานปัญหา HRM-P01)
 *
 * อาการ: ฝ่ายบุคคลบันทึกวันพ้นสภาพแล้ว แต่บัญชีของคนนั้นยังเข้าระบบได้
 * เพราะการระงับบัญชีทำที่หน้าจอ ถ้าขั้นนั้นพลาด (หรือใส่วันพ้นสภาพล่วงหน้า
 * แล้วไม่มีใครมาระงับให้ตอนถึงวัน) บัญชีก็ยังใช้ได้ต่อไป
 *
 * แก้ที่ต้นทาง: ให้ข้อมูลตอนล็อกอินบอกสถานะของทะเบียนพนักงานมาด้วย
 * ฝั่งเซิร์ฟเวอร์จะได้ปฏิเสธเองเมื่อวันพ้นสภาพมาถึงแล้ว ไม่ต้องรอใครมากด
 */
create or replace function public.login_account(p_username text)
returns jsonb language sql stable security definer set search_path to '' as $function$
  select jsonb_build_object(
           'user_id', a.user_id,
           'username', a.username,
           'roles', a.roles,
           'status', a.status,
           'must_change_password', a.must_change_password,
           /* ทะเบียนพนักงานของบัญชีนี้ — บัญชีผู้บริหารไม่มีแถวในทะเบียน ค่าจะเป็น null */
           'emp_status', e.status,
           'left_at', e.left_at)
    from public.user_accounts a
    left join public.employees e on e.id = a.employee_id
   where lower(a.username) = lower(btrim(coalesce(p_username, '')))
   limit 1
$function$;

commit;
