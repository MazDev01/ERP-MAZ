/* ═══════════════════════════════════════════════════════════════════
   รอบที่ 342 · ลบข้อมูลส่วนตัวให้ว่างได้จริง

   รายงานปัญหา ERP MAZ ข้อ ACT-P02 — หน้าจอขึ้น "บันทึกข้อมูลส่วนตัวเข้าทะเบียน
   พนักงานแล้ว" แต่ช่องที่ลบจนว่าง (ชื่อเล่น อีเมล วันเกิด ที่อยู่ ชื่ออังกฤษ เพศ
   ผู้ติดต่อกรณีเร่งด่วน) กลับมาเป็นค่าเดิมทุกครั้งที่โหลดหน้าใหม่
   เพราะฟังก์ชันใช้ coalesce(nullif(…), ค่าเดิม) ค่าว่างจึงได้ค่าเดิมคืนเสมอ

   แก้เป็นดูที่ "คีย์ถูกส่งมาหรือไม่" (p ? 'nick') แทนการดูว่าค่าว่างหรือไม่
     คีย์ไม่ถูกส่ง  = หน้าจอไม่ได้ดูแลช่องนี้ → เก็บค่าเดิมไว้
     คีย์ถูกส่งมาว่าง = เจ้าตัวตั้งใจลบ      → ล้างเป็น NULL
   ชื่อกับเบอร์โทรยังบังคับกรอกเหมือนเดิม เพราะเป็นช่องที่ฝ่ายบุคคลต้องติดต่อได้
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
  /* กันก้อนข้อมูลใหญ่ผิดปกติ — ฟอร์มนี้เป็นข้อความสั้น ๆ ไม่ใช่ที่เก็บไฟล์ */
  if length(coalesce(p->>'personal', '')) > 20000 then
    return jsonb_build_object('ok', false, 'reason', 'too_big');
  end if;
  /* วันเกิดที่ส่งมาต้องอ่านเป็นวันที่ได้ หรือเป็นค่าว่างเพื่อลบทิ้ง */
  if p ? 'birth' and nullif(trim(coalesce(p->>'birth', '')), '') is not null then
    begin
      perform (p->>'birth')::date;
    exception when others then
      return jsonb_build_object('ok', false, 'reason', 'bad_birth');
    end;
  end if;

  select * into v_old from public.employees where id = v_me;

  update public.employees set
    first_name = v_first,
    last_name  = v_last,
    nick       = case when p ? 'nick'     then nullif(trim(coalesce(p->>'nick', '')), '')     else nick end,
    phone      = v_phone,
    email      = case when p ? 'email'    then nullif(trim(coalesce(p->>'email', '')), '')    else email end,
    birth      = case when p ? 'birth'    then nullif(trim(coalesce(p->>'birth', '')), '')::date else birth end,
    address    = case when p ? 'address'  then nullif(trim(coalesce(p->>'address', '')), '')  else address end,
    sos        = case when p ? 'sos'      then coalesce(p->'sos', '{}'::jsonb)                else sos end,
    sex        = case when p ? 'sex'      then nullif(trim(coalesce(p->>'sex', '')), '')      else sex end,
    first_en   = case when p ? 'first_en' then nullif(trim(coalesce(p->>'first_en', '')), '') else first_en end,
    last_en    = case when p ? 'last_en'  then nullif(trim(coalesce(p->>'last_en', '')), '')  else last_en end,
    /* ทับเฉพาะคีย์ที่ส่งมา คีย์เดิมที่ไม่ได้ส่งยังอยู่ (ค่าว่างในก้อนนี้ทับได้อยู่แล้ว) */
    personal   = coalesce(personal, '{}'::jsonb) || coalesce(p->'personal', '{}'::jsonb),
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
    || case when coalesce(p->'personal', '{}'::jsonb) <> '{}'::jsonb
         then ' · แก้ข้อมูลประจำตัวในแบบฟอร์ม' else '' end
  );

  return jsonb_build_object('ok', true);
end $function$;

comment on function public.save_my_profile(jsonb) is
  'พนักงานแก้ข้อมูลติดต่อและข้อมูลประจำตัวของตัวเอง — คีย์ที่ส่งมาว่างคือสั่งลบ (รอบที่ 342 · ACT-P02)';
