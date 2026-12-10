/*
 * รอบที่ 305 · #60 ข้อ 3 — รหัสผูกบัญชี LINE ต้องเดาไม่ได้จากตัวสุ่มธรรมดา
 *
 * random() ของ Postgres เป็นตัวสุ่มเพื่อสถิติ เห็นผลหลายครั้งแล้วคาดค่าถัดไปได้
 * เปลี่ยนเป็น gen_random_bytes ของ pgcrypto · การจำกัดจำนวนครั้งที่เดาอยู่ที่
 * /api/line/webhook (ฟังก์ชัน rate_hit)
 */
create or replace function public.line_link_code()
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_me   uuid := public.my_employee_id();
  v_code text;
begin
  if v_me is null then
    return jsonb_build_object('ok', false, 'reason', 'no_account');
  end if;
  if exists (select 1 from public.line_users u where u.employee_id = v_me) then
    return jsonb_build_object('ok', false, 'reason', 'already_linked');
  end if;

  delete from public.line_link_codes where employee_id = v_me and used_at is null;
  /* รหัสเป็นกุญแจหลัก ใบที่ใช้ไปแล้วยังอยู่ในตาราง สุ่มชนก็สุ่มใหม่ */
  loop
    v_code := lpad(((('x' || encode(extensions.gen_random_bytes(4), 'hex'))::bit(32)::bigint) % 1000000)::text, 6, '0');
    insert into public.line_link_codes (code, employee_id, expires_at)
    values (v_code, v_me, now() + interval '10 minutes')
    on conflict (code) do nothing;
    exit when found;
  end loop;

  return jsonb_build_object('ok', true, 'code', v_code, 'minutes', 10);
end $function$;
