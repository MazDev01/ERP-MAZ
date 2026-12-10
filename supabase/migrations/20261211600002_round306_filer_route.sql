/*
 * รอบที่ 306 (#36) — ผู้อนุมัติคนเดียวของใบ ยื่นแทนใบนั้นไม่ได้เมื่อมีคนอื่นยื่นได้
 *
 * รอบ 302 ห้ามคนยื่นแทนตัดสินใบนั้นเอง ถ้าคนยื่นเป็นคนเดียวในสายอนุมัติของใบ ใบจะรออนุมัติตลอดไป
 * จึงปฏิเสธตั้งแต่ตอนยื่น แล้วให้ฝ่ายบุคคลคนอื่นยื่นแทน
 *
 * "คนอื่นยื่นได้" นับเฉพาะฝ่ายบุคคล เพราะหน้ายื่นแทนมีแต่ในเมนูของฝ่ายบุคคล
 * ไม่มีฝ่ายบุคคลคนอื่น = ปล่อยตามเดิม (เจ้าของยังไม่ตัดสิน) และไม่เปิดช่องให้ใครอนุมัติข้ามกฎ
 */

begin;

/*
 * security definer เพราะต้องอ่านบัญชีของคนอื่น
 * ใช้กับใบที่ผู้ยื่นเขียนเองเท่านั้น (created_by ประทับโดย stamp_filer) ฟังก์ชันของระบบไม่เข้าเงื่อนไข
 * ตรวจตอน insert พอ — ใบของคนอื่นแก้สถานะผ่านกติกาแถวไม่ได้
 */
create or replace function public.guard_filer_route() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status <> 'pending'
     or new.created_by is distinct from auth.uid()
     or new.filed_by is not distinct from new.employee_id then
    return new;
  end if;

  /* ผู้ยื่นอยู่ในสายของใบนี้ · ไม่มีคนอื่นตัดสินได้ (เงื่อนไขเดียวกับ decide_request) · มีฝ่ายบุคคลคนอื่น */
  if new.approver_role = any (public.my_roles())
     and not exists (
       select 1 from public.user_accounts a
         left join public.employees e on e.id = a.employee_id
        where a.user_id <> auth.uid() and a.status = 'active'
          and (a.employee_id is null or e.status = 'active')
          and new.approver_role = any (a.roles)
          and a.employee_id is distinct from new.employee_id
          and (new.filed_by is null or a.employee_id is distinct from new.filed_by))
     and exists (
       select 1 from public.user_accounts a
         left join public.employees e on e.id = a.employee_id
        where a.user_id <> auth.uid() and a.status = 'active'
          and (a.employee_id is null or e.status = 'active')
          and 'hr' = any (a.roles)
          and a.employee_id is distinct from new.employee_id) then
    raise exception 'คุณเป็นผู้อนุมัติใบนี้คนเดียว ยื่นแทนเองจะไม่มีใครอนุมัติได้ ให้ฝ่ายบุคคลคนอื่นยื่นแทน'
      using errcode = 'check_violation';
  end if;
  return new;
end $$;
revoke all on function public.guard_filer_route() from public, anon, authenticated;

/* ชื่อขึ้นต้น zz ให้ทำงานหลังทริกเกอร์ที่ประทับผู้ยื่น (ลำดับตามตัวอักษร) */
drop trigger if exists leave_zz_filer_route on public.leave_requests;
create trigger leave_zz_filer_route before insert on public.leave_requests
  for each row execute function public.guard_filer_route();
drop trigger if exists ot_zz_filer_route on public.ot_requests;
create trigger ot_zz_filer_route before insert on public.ot_requests
  for each row execute function public.guard_filer_route();
drop trigger if exists claim_zz_filer_route on public.expense_claims;
create trigger claim_zz_filer_route before insert on public.expense_claims
  for each row execute function public.guard_filer_route();

commit;
