-- รอบที่ 526 — HRM-P04 (เจ้าของเลือก "ทำได้แต่ให้ CEO เห็นชัด"):
--
-- ฝ่ายบุคคลทำค่าตอบแทนพิเศษ (pay_extras) และรายการปรับปรุงเงินเดือน (pay_adjusts)
-- ให้ตัวเองได้เหมือนเดิม ไม่กัน แต่ต้องโปร่งใสต่อผู้บริหาร:
--   1) ประทับผู้เขียนลงในแถว (updated_by / created_by) ฝั่งเซิร์ฟเวอร์ หน้าจอปลอมไม่ได้
--   2) ลง audit_log ทุกครั้งที่ผู้เขียนทำรายการให้ "ตัวเอง" (action = hr_self_pay)
-- ค่าที่ประทับนี้ใช้ติดเครื่องหมายในหน้าที่ CEO อนุมัติยอดเงินเดือน (ทำต่อฝั่งหน้าเว็บ)
--
-- หมายเหตุ: เงินเดือน/ตำแหน่ง/ประเภทจ้างของตัวเอง กันไปแล้วรอบ 348 ข้อนี้คุมเฉพาะ pay_extras/pay_adjusts

begin;

-- 1) ประทับผู้เขียน (BEFORE) — my_employee_id() มาจาก JWT เชื่อถือได้ หน้าจอตั้งค่าเองไม่ได้
create or replace function public.stamp_pay_writer()
returns trigger
language plpgsql
set search_path to ''
as $$
begin
  if tg_table_name = 'pay_extras' then
    new.updated_by := public.my_employee_id();
  else
    new.created_by := public.my_employee_id();
  end if;
  return new;
end $$;

revoke all on function public.stamp_pay_writer() from public, anon, authenticated;

drop trigger if exists pay_extras_stamp on public.pay_extras;
create trigger pay_extras_stamp before insert or update on public.pay_extras
  for each row execute function public.stamp_pay_writer();

drop trigger if exists pay_adjusts_stamp on public.pay_adjusts;
create trigger pay_adjusts_stamp before insert on public.pay_adjusts
  for each row execute function public.stamp_pay_writer();

-- 2) ลง audit_log เมื่อผู้เขียนทำรายการให้ตัวเอง
--    ใช้ AFTER เพื่อยิงครั้งเดียวจริง ๆ — upsert ที่ชนแถวเดิมจะไปเข้า AFTER UPDATE
--    ไม่ใช่ AFTER INSERT จึงไม่ซ้ำ · SECURITY DEFINER เพราะ audit_log ไม่มีสิทธิ์ insert ตรง
create or replace function public.audit_self_pay()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_writer uuid;
begin
  /* แยกตามตาราง — pay_extras มีคอลัมน์ updated_by, pay_adjusts มี created_by
     ต้องอ้างเฉพาะคอลัมน์ของตารางตัวเอง ไม่งั้นอีกตารางจะ error ว่าไม่มีคอลัมน์นั้น */
  if tg_table_name = 'pay_extras' then
    v_writer := new.updated_by;
    /* เฉพาะรายการที่มีผลต่อยอดจริง — กันการกดบันทึกค่าเดิมหรือสร้างแถวศูนย์ */
    if tg_op = 'UPDATE'
       and new.incentive = old.incentive and new.allowance = old.allowance then
      return null;
    end if;
    if tg_op = 'INSERT' and new.incentive = 0 and new.allowance = 0 then
      return null;
    end if;
  else
    v_writer := new.created_by;
  end if;
  /* ผู้เขียน = เจ้าของแถว (ประทับไว้ใน BEFORE แล้ว) จึงเป็นการทำให้ตัวเอง */
  if new.employee_id is distinct from v_writer then
    return null;
  end if;
  insert into public.audit_log (actor, action, target, detail)
  values (auth.uid(), 'hr_self_pay', new.employee_id,
          jsonb_build_object('table', tg_table_name, 'month', new.month));
  return null;
end $$;

revoke all on function public.audit_self_pay() from public, anon, authenticated;

drop trigger if exists pay_extras_self_audit on public.pay_extras;
create trigger pay_extras_self_audit after insert or update on public.pay_extras
  for each row execute function public.audit_self_pay();

drop trigger if exists pay_adjusts_self_audit on public.pay_adjusts;
create trigger pay_adjusts_self_audit after insert on public.pay_adjusts
  for each row execute function public.audit_self_pay();

commit;
