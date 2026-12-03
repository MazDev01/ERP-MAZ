/* ═══════════════════════════════════════════════════════════════════
   รอบที่ 230 · ช่องข้อมูลส่วนตัวที่เหลือ เก็บลงทะเบียนจริง

   เจ้าของสั่ง 3 ธ.ค. 2569 ว่าอยากให้เก็บจริง — ของเดิมช่องพวกนี้อยู่บนฟอร์ม
   แต่ไม่มีที่เก็บ พิมพ์แล้วรีเฟรชก็หาย (ชื่ออังกฤษ อีเมลส่วนตัว ไลน์ไอดี
   สถานภาพสมรส น้ำหนัก ส่วนสูง เชื้อชาติ สัญชาติ การรับราชการทหาร
   ข้อมูลบิดามารดา จำนวนพี่น้อง เบอร์ออฟฟิศ และประวัติการศึกษา)

   เก็บเป็นก้อน jsonb ช่องเดียว (employees.personal) เพราะเป็นข้อมูลแบบฟอร์ม
   ที่ไม่มีใครเอาไปคำนวณ ต่างจากตำแหน่งหรือเงินเดือนที่ต้องเป็นคอลัมน์จริง
   ═══════════════════════════════════════════════════════════════════ */

alter table public.employees
  add column if not exists personal jsonb not null default '{}'::jsonb;

comment on column public.employees.personal is
  'ข้อมูลส่วนตัวแบบฟอร์มที่เจ้าตัวกรอกเอง — ชื่ออังกฤษ อีเมลส่วนตัว ไลน์ สถานภาพ ส่วนสูง ครอบครัว การศึกษา (รอบที่ 230)';

-- ─── ให้เจ้าตัวบันทึกก้อนนี้ได้ด้วย ─────────────────────────────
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
    sex        = coalesce(nullif(trim(coalesce(p->>'sex', '')), ''), sex),
    first_en   = coalesce(nullif(trim(coalesce(p->>'first_en', '')), ''), first_en),
    last_en    = coalesce(nullif(trim(coalesce(p->>'last_en', '')), ''), last_en),
    /* ทับเฉพาะคีย์ที่ส่งมา คีย์เดิมที่ไม่ได้ส่งยังอยู่ */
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
  'พนักงานแก้ข้อมูลติดต่อและข้อมูลประจำตัวของตัวเอง — ไม่แตะตำแหน่ง สถานะ หรือวันเริ่มงาน (รอบที่ 230)';
