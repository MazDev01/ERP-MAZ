/* ═══════════════════════════════════════════════════════════════════
   รอบที่ 229 · พนักงานแก้ข้อมูลส่วนตัวของตัวเองได้

   เจ้าของสั่ง 3 ธ.ค. 2569: "ข้อมูลส่วนตัวของพนักงาน ให้พนักงานแก้เองได้เลย"
   (เปลี่ยนจากเดิม 21 ก.ย. 2569 ที่ให้ฝ่ายบุคคลแก้ที่เดียว)

   ตาราง employees แก้ได้เฉพาะฝ่ายบุคคล (employees_hr_update) และต้องเป็นแบบนั้นต่อไป
   เพราะมีตำแหน่ง เงินเดือน สถานะ และวันเริ่มงานที่เจ้าตัวแก้เองไม่ได้
   จึงเปิดทางเฉพาะช่องข้อมูลติดต่อผ่านฟังก์ชันนี้ และลงประวัติไว้ให้ฝ่ายบุคคลสืบย้อน

   ช่องที่เจ้าตัวแก้ได้: ชื่อ-สกุล ชื่อเล่น วันเกิด เบอร์โทร อีเมล ที่อยู่
                        และผู้ติดต่อฉุกเฉิน (ชื่อ ความสัมพันธ์ เบอร์)
   ช่องอื่นทั้งหมด (ตำแหน่ง ประเภทการจ้าง สถานะ วันเริ่มงาน หัวหน้า บัญชีธนาคาร
   รหัสพนักงาน) ฟังก์ชันนี้ไม่แตะเลย
   ═══════════════════════════════════════════════════════════════════ */

create or replace function public.save_my_profile(p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare
  v_me  uuid := public.my_employee_id();
  v_old public.employees;
  v_first text := nullif(trim(coalesce(p->>'first_name', '')), '');
  v_last  text := trim(coalesce(p->>'last_name', ''));
  v_phone text := trim(coalesce(p->>'phone', ''));
begin
  if v_me is null then
    return jsonb_build_object('ok', false, 'reason', 'no_account');
  end if;
  if v_first is null then
    return jsonb_build_object('ok', false, 'reason', 'need_name');
  end if;
  /* เบอร์โทรต้องมีอย่างน้อย 9 ตัวเลข เกณฑ์เดียวกับหน้าจอ */
  if length(regexp_replace(v_phone, '[^0-9]', '', 'g')) < 9 then
    return jsonb_build_object('ok', false, 'reason', 'bad_phone');
  end if;

  select * into v_old from public.employees where id = v_me;

  update public.employees set
    first_name = v_first,
    last_name  = v_last,
    nick       = coalesce(nullif(trim(coalesce(p->>'nick', '')), ''), nick),
    phone      = v_phone,
    email      = coalesce(nullif(trim(coalesce(p->>'email', '')), ''), email),
    birth      = coalesce(nullif(p->>'birth', '')::date, birth),
    address    = coalesce(nullif(trim(coalesce(p->>'address', '')), ''), address),
    sos        = coalesce(p->'sos', sos),
    edited_by  = v_me,
    updated_at = now()
  where id = v_me;

  /* ลงประวัติให้ฝ่ายบุคคลเห็นว่าใครแก้อะไรเมื่อไร — ข้อมูลทะเบียนเป็นเรื่องเอกสารราชการ */
  insert into public.setting_log (by, by_name, area, detail)
  values (
    v_me,
    trim(coalesce(v_old.nick, v_old.first_name, '')),
    'บัญชีผู้ใช้',
    'พนักงานแก้ข้อมูลส่วนตัวของตัวเอง (' || coalesce(v_old.emp_no, '') || ')'
    || case when trim(coalesce(v_old.first_name, '') || ' ' || coalesce(v_old.last_name, ''))
              <> trim(v_first || ' ' || v_last)
         then ' · ชื่อ ' || trim(coalesce(v_old.first_name, '') || ' ' || coalesce(v_old.last_name, ''))
              || ' → ' || trim(v_first || ' ' || v_last) else '' end
    || case when coalesce(v_old.phone, '') <> v_phone
         then ' · เบอร์ ' || coalesce(v_old.phone, '—') || ' → ' || v_phone else '' end
  );

  return jsonb_build_object('ok', true);
end $function$;

comment on function public.save_my_profile(jsonb) is
  'พนักงานแก้ข้อมูลติดต่อของตัวเอง — ไม่แตะตำแหน่ง สถานะ หรือวันเริ่มงาน (รอบที่ 229)';

grant execute on function public.save_my_profile(jsonb) to authenticated;
