/*
 * รอบที่ 305 · #33 — หาบัญชีตอนล็อกอินด้วยชื่อตรงตัว
 *
 * /api/login เคยหาบัญชีด้วย ilike ของชื่อที่ผู้เรียกส่งมา % _ และ * จึงเป็น wildcard
 * ส่ง "qa-web%" พร้อมรหัสถูกก็เข้าได้ และด่านนับรหัสผิดนับแยกต่อข้อความที่ส่งมา
 * เดารหัสบัญชีเดียวได้ไม่จำกัดโดยตัวนับของบัญชีไม่ขยับ
 *
 * เทียบแบบ lower(...) = lower(...) ในฐานข้อมูล ไม่ผ่านตัวกรองของ PostgREST
 * (escape % กับ _ ไม่พอ เพราะ PostgREST แปลง * เป็น % ให้ด้วย)
 * คืนชื่อบัญชีจริงกลับไปให้ route ใช้เป็นคีย์ของด่านนับรหัสผิด
 */
create or replace function public.login_account(p_username text)
returns jsonb
language sql
stable
security definer
set search_path to ''
as $function$
  select jsonb_build_object(
           'user_id', a.user_id,
           'username', a.username,
           'roles', a.roles,
           'status', a.status,
           'must_change_password', a.must_change_password)
    from public.user_accounts a
   where lower(a.username) = lower(btrim(coalesce(p_username, '')))
   limit 1
$function$;

comment on function public.login_account(text) is
  'หาบัญชีด้วยชื่อตรงตัว ใช้โดย /api/login เท่านั้น (รอบที่ 305)';

/* คำตอบบอกได้ว่าชื่อนี้มีบัญชีจริง จึงเรียกได้ด้วยกุญแจของระบบเท่านั้น */
revoke all on function public.login_account(text) from public, anon, authenticated;
grant execute on function public.login_account(text) to service_role;
