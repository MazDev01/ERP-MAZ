/*
 * รอบที่ 338 — ตารางอ้างอิงต้องทิ้งร่องรอยไว้เสมอ ไม่ว่าแก้มาจากทางไหน
 *
 * ค่าตั้งค่าระบบ (system_settings) มีทริกเกอร์ touch_settings() ลงประวัติให้เองอยู่แล้ว
 * แต่ตารางอ้างอิงอีก 7 ตารางที่คุมทั้งระบบไม่มีอะไรลงให้เลย ประวัติมาจาก
 * หน้าเว็บเรียก log_setting() แยกต่างหาก และเรียกแบบยิงแล้วไม่รอผล
 * (admin-log.ts: "void writeChangeLog(...)") คนละคำขอกับตัวการแก้ข้อมูล
 *
 * แปลว่า
 *   - คำขอลงประวัติพลาด (เน็ตหลุด ปิดแท็บ) ข้อมูลเปลี่ยนแต่ไม่มีประวัติ
 *   - ฝ่ายบุคคลยิง UPDATE เข้า PostgREST ตรง ๆ ไม่มีประวัติเลยสักบรรทัด
 *
 * พิสูจน์บนฐานจริงในธุรกรรมที่ถอยคืน 14 ธ.ค. 2569 — ฝ่ายบุคคลแก้ทั้ง 7 ตาราง
 * ผ่านหมด และจำนวนแถวใน setting_log เท่าเดิมทุกครั้ง (362 → 362)
 *
 * ที่แก้: ทริกเกอร์ลงร่องรอยเข้า audit_log ซึ่งเป็นตารางที่
 *   - ฝ่ายบุคคลอ่านได้อย่างเดียว (นโยบาย audit_hr_read)
 *   - authenticated ไม่มีสิทธิ์ INSERT/UPDATE/DELETE จึงปลอมหรือลบทิ้งไม่ได้
 *
 * ทำไมไม่ลง setting_log: หน้าประวัติของฝ่ายบุคคลและกระดิ่งอ่านจากตารางนั้น
 * ถ้าลงซ้ำจะเห็นสองบรรทัดต่อการแก้หนึ่งครั้ง และข้อความของหน้าเว็บ
 * ("ผู้อนุมัติ X → Y") อ่านรู้เรื่องกว่าที่ทริกเกอร์เขียนได้
 * ตารางนี้จึงเป็นร่องรอยชั้นล่างไว้สอบย้อน ไม่ใช่ของมาแทนประวัติที่คนอ่าน
 */

create or replace function public.audit_ref_change()
 returns trigger
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_old jsonb := case when tg_op = 'INSERT' then null else to_jsonb(old) end;
  v_new jsonb := case when tg_op = 'DELETE' then null else to_jsonb(new) end;
  v_row jsonb := coalesce(v_new, v_old);
begin
  /* แก้แล้วค่าไม่ต่างจากเดิม ไม่ต้องลง */
  if tg_op = 'UPDATE' and v_old = v_new then
    return null;
  end if;

  insert into public.audit_log (actor, action, target, detail)
  values (
    auth.uid(),
    'ref_change',
    case when v_row ? 'id' and (v_row ->> 'id') ~ '^[0-9a-f-]{36}$'
         then (v_row ->> 'id')::uuid end,
    jsonb_build_object(
      'table', tg_table_name,
      'op', tg_op,
      'by', public.my_employee_id(),
      'before', v_old,
      'after', v_new
    )
  );
  return null;
end $function$;

do $$
declare
  t text;
begin
  foreach t in array array[
    'holidays', 'leave_types', 'work_hours', 'approval_routes',
    'approval_routes_pos', 'expense_kind_routes', 'request_rights', 'work_areas'
  ] loop
    execute format('drop trigger if exists %I on public.%I', t || '_zz_audit', t);
    execute format(
      'create trigger %I after insert or update or delete on public.%I
         for each row execute function public.audit_ref_change()',
      t || '_zz_audit', t);
  end loop;
end $$;
