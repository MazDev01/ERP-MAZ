/*
 * ปิดช่องเขียนรายการใบเบิกที่ข้ามด่าน + สงวนฟังก์ชันของระบบ (รอบที่ 253 · QA FIX ROUND 3)
 *
 * รอบตรวจที่ 2 พบว่า:
 *   S-01 เจ้าของใบเขียนแถวลงใบ "ร่าง" ของตัวเองตรง ๆ ผ่าน API ได้ (นโยบาย fuel_write เปิดให้)
 *        แล้วเปลี่ยนสถานะเป็น "รออนุมัติ" เองได้ ด่านที่เพิ่มใน file_claim (รอบ 250) จึงถูกข้าม
 *        และ guard_expense_fuel ยอมให้ km = 0 ผ่าน (เช็คแค่ km >= 0)
 *   S-02 punch_claim / punch_sent_sweep / punch_due / punch_tick เรียกได้ทั้งผู้ใช้ทั่วไปและคนที่ยังไม่ล็อกอิน
 *        ทั้งที่เป็นงานของระบบ (cron เรียกในนามเจ้าของฐาน · เส้นทาง push ใช้กุญแจฝั่งเซิร์ฟเวอร์)
 *
 * แก้โดยย้ายกติกาลงไปที่ "ชั้นข้อมูล" จะได้ครอบทุกเส้นทาง ไม่ต้องพึ่ง RPC
 *   1. ระยะทางต้องมากกว่า 0 · จำนวนเงินต่อรายการต้องมากกว่า 0 (เพดานเดิมคงไว้ครบ)
 *   2. ใบจะเปลี่ยนเป็น "รออนุมัติ" ได้ก็ต่อเมื่อมีรายการจริงอย่างน้อยหนึ่งแถวและทุกแถวกรอกครบ
 *   3. ถอนสิทธิ์เรียกฟังก์ชันเตือนตอกบัตรออกจากผู้ใช้ทั่วไปและผู้ที่ยังไม่ล็อกอิน
 *
 * ไม่แตะ: สายอนุมัติ · การดึงใบกลับมาแก้ (withdraw_claim) · การถอนคำตัดสิน (undo_decision)
 *         · เพดานระยะทาง/จำนวนเงิน · RLS ของใบเบิก · file_claim (ด่านรอบ 250 ยังอยู่)
 */

-- ── 1. ระยะทางและจำนวนเงินต้องมากกว่าศูนย์ ──────────────────────────
create or replace function public.guard_expense_fuel()
returns trigger language plpgsql set search_path to '' as $function$
declare
  v_max numeric := public.pay_num(array['rates', 'fuelKmMax'], 500);
begin
  /* ของเดิมยอม km = 0 ผ่าน ทำให้มีรายการ 0 บาทเข้าคิวอนุมัติได้ (รอบตรวจที่ 2) */
  if new.km is null or new.km <= 0 then
    raise exception 'bad_km';
  end if;
  if v_max > 0 and new.km > v_max then
    raise exception 'km_over_max';
  end if;
  return new;
end $function$;

create or replace function public.guard_expense_other()
returns trigger language plpgsql set search_path to '' as $function$
declare
  v_max numeric := public.pay_num(array['rates', 'expenseItemMax'], 50000);
begin
  if new.amount is null or new.amount <= 0 then
    raise exception 'bad_amount';
  end if;
  if v_max > 0 and new.amount > v_max then
    raise exception 'amount_over_max';
  end if;
  return new;
end $function$;

-- ── 2. ใบจะยื่นได้ต้องมีรายการครบ ────────────────────────────────────
create or replace function public.guard_claim_submit()
returns trigger language plpgsql set search_path to '' as $function$
declare
  v_rows int;
begin
  /* ตรวจเฉพาะตอน "เข้าสู่" สถานะรออนุมัติ — การอนุมัติ ตีกลับ หรือดึงกลับเป็นร่างไม่เกี่ยว */
  if new.status <> 'pending' or old.status is not distinct from 'pending' then
    return new;
  end if;

  select count(*) into v_rows from (
    select 1 from public.expense_fuel_rows   where claim_id = new.id
    union all
    select 1 from public.expense_other_rows  where claim_id = new.id
    union all
    select 1 from public.expense_income_rows where claim_id = new.id
  ) t;
  if v_rows = 0 then
    raise exception 'claim_empty';
  end if;

  if exists (select 1 from public.expense_fuel_rows where claim_id = new.id and (on_date is null or km is null or km <= 0))
     or exists (select 1 from public.expense_other_rows where claim_id = new.id and (on_date is null or amount is null or amount <= 0))
     or exists (select 1 from public.expense_income_rows where claim_id = new.id and (coalesce(trim(item), '') = '' or amount is null or amount <= 0)) then
    raise exception 'claim_bad_row';
  end if;

  return new;
end $function$;

comment on function public.guard_claim_submit() is
  'ใบเบิกจะเข้าสถานะรออนุมัติได้ต้องมีรายการจริงและกรอกครบทุกแถว (รอบที่ 253)';

drop trigger if exists claim_submit_guard on public.expense_claims;
create trigger claim_submit_guard
  before update of status on public.expense_claims
  for each row execute function public.guard_claim_submit();

-- ── 3. ฟังก์ชันเตือนตอกบัตรสงวนไว้ให้ระบบ ────────────────────────────
/*
 * ต้องถอนจาก PUBLIC ด้วย — ฟังก์ชันที่สร้างโดยไม่ระบุสิทธิ์จะมี EXECUTE ให้ PUBLIC ติดมาเอง
 * (ตรวจ ACL แล้วเห็น "=X/postgres" อยู่หน้าสุด) ถอนเฉพาะ authenticated/anon จึงไม่พอ
 */
revoke execute on function public.punch_claim(uuid, date, text) from public, authenticated, anon;
revoke execute on function public.punch_sent_sweep() from public, authenticated, anon;
revoke execute on function public.punch_due(timestamptz) from public, authenticated, anon;
revoke execute on function public.punch_tick() from public, authenticated, anon;

/* เส้นทางที่ใช้จริงยังต้องเรียกได้: cron รันในนามเจ้าของฐาน · เส้นทาง push ใช้กุญแจฝั่งเซิร์ฟเวอร์ */
grant execute on function public.punch_claim(uuid, date, text) to service_role;
grant execute on function public.punch_sent_sweep() to service_role;
grant execute on function public.punch_due(timestamptz) to service_role;
grant execute on function public.punch_tick() to service_role;
