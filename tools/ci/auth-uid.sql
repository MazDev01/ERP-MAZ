/*
 * ─────────────────────────────────────────────────────────────────────
 * สำหรับฐานข้อมูลทดสอบเท่านั้น — ห้ามรันกับระบบจริง
 * ─────────────────────────────────────────────────────────────────────
 *
 * อิมเมจฐานข้อมูลของ Supabase ให้ auth.uid() มาแบบย่อ อ่านแค่ request.jwt.claim.sub
 * ของจริงบนคลาวด์อ่าน request.jwt.claims ซึ่งเป็น JSON ด้วย
 * ถ้าไม่ทำให้เหมือนกัน การสวมบทบาทผู้ใช้ในชุดทดสอบจะไม่ติด และ my_employee_id() จะเป็นค่าว่าง
 *
 * นิยามข้างล่างคัดลอกมาจาก auth.uid() ของระบบจริงตรง ๆ (pg_get_functiondef)
 */

create or replace function auth.uid()
 returns uuid
 language sql
 stable
as $function$
  select
  coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid
$function$;
