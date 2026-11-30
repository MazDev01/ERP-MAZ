/*
 * รอบที่ 165 — ปิดสองช่องที่ฐานข้อมูลยังไม่กัน (เจอจากการไล่หาบั๊ก 30 พ.ย. 2569)
 *
 * 1) ตอกบัตรออกโดยไม่มีใบเข้าคู่กัน
 *    หน้าจอกันอยู่แล้ว (ปุ่มเป็น "เข้างาน" จนกว่าจะมีใบเข้า) แต่ฐานข้อมูลรับไว้เฉย ๆ
 *    ใบออกที่ลอยอยู่ทำให้ชั่วโมงทำงานของวันนั้นคำนวณเพี้ยน และไปโผล่ในรอบเงินเดือน
 *    กติกาเดียวกับหน้าจอ: ต้องมีใบเข้าก่อนหน้าไม่เกิน 16 ชั่วโมง (เผื่องานข้ามคืน)
 *    ฝ่ายบุคคลแก้ย้อนหลังได้ (by_hr) เพราะกรณีลืมตอกทั้งคู่ต้องใส่ทีละใบ
 *
 * 2) งานย่อยที่กำหนดส่งมาก่อนวันเริ่ม
 *    ทำให้ตัวเลข "เลยกำหนดกี่วัน" ติดลบ และแถบความคืบหน้าคิดผิด
 *    ข้อมูลจริงตอนนี้ไม่มีแถวที่ผิดกติกา (ตรวจแล้ว 30 พ.ย. 2569) จึงบังคับได้ทันที
 */

/* ── 1) ใบออกงานต้องมีใบเข้าคู่กัน ── */
create or replace function public.punch_out_needs_in()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.type <> 'out' then
    return new;
  end if;
  /* ฝ่ายบุคคลแก้ย้อนหลังให้พนักงานที่ลืมตอก — ต้องใส่ทีละใบ จึงยกเว้นให้ */
  if coalesce(new.by_hr, false) then
    return new;
  end if;
  if not exists (
    select 1 from public.punches p
     where p.employee_id = new.employee_id
       and p.type = 'in'
       and p.at < new.at
       and p.at > new.at - interval '16 hour'
  ) then
    raise exception 'no_open_punch_in';
  end if;
  return new;
end $$;

drop trigger if exists punch_out_guard on public.punches;
create trigger punch_out_guard
  before insert on public.punches
  for each row execute function public.punch_out_needs_in();

/* ── 2) วันส่งงานต้องไม่มาก่อนวันเริ่ม ── */
alter table public.project_tasks
  drop constraint if exists project_tasks_due_after_start;
alter table public.project_tasks
  add constraint project_tasks_due_after_start
  check (due is null or start_on is null or due >= start_on);
