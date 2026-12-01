/* ═══════════════════════════════════════════════════════════════════
   รอบที่ 180 · โปรเจคและใบงาน — วันที่กับผู้รับผิดชอบต้องเป็นของจริง

   ไล่ยิงเคสขอบใส่งานโปรเจค (1 ธ.ค. 2569) เจอสองอย่างที่ยังผ่านเข้ามาได้
     - โปรเจคที่กำหนดส่งอยู่ก่อนวันเริ่ม (ใบงานมีด่านนี้แล้วตั้งแต่รอบที่ 165 แต่ตัวโปรเจคยังไม่มี)
     - มอบงานให้รหัสพนักงานที่ไม่มีอยู่จริง — ใบงานจะไม่ขึ้นกับใครเลย
       เจ้าตัวก็ส่งงานไม่ได้เพราะ owns_task() ไม่มีทางตรง และ PM ไม่รู้ว่าค้างเพราะอะไร

   ปล่อยให้ "ยังไม่มีผู้รับผิดชอบ" (ช่องว่าง) ได้เหมือนเดิม เพราะตอนวางแผนยังไม่ได้แจกงาน
   ═══════════════════════════════════════════════════════════════════ */

-- ─── โปรเจค: กำหนดส่งต้องไม่อยู่ก่อนวันเริ่ม ─────────────────────
alter table public.projects drop constraint if exists projects_due_after_start;
alter table public.projects add constraint projects_due_after_start
  check (due is null or start_on is null or due >= start_on);

-- ─── ใบงาน: ผู้รับผิดชอบต้องมีตัวตนในทะเบียน ────────────────────
/** รหัสนี้เป็นพนักงานจริงไหม — รับได้ทั้ง uuid ของแถวและรหัสพนักงาน (E05) */
create or replace function public.is_employee_key(p_key text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.employees e
     where e.emp_no = p_key
        or (p_key ~ '^[0-9a-fA-F-]{36}$' and e.id = p_key::uuid)
  )
$$;

comment on function public.is_employee_key(text) is
  'รหัสผู้รับผิดชอบงานเป็นพนักงานจริงหรือไม่ — รับทั้ง uuid และรหัสพนักงาน (รอบที่ 180)';
revoke all on function public.is_employee_key(text) from public, anon;
grant execute on function public.is_employee_key(text) to authenticated;

create or replace function public.guard_task_whos() returns trigger
language plpgsql security definer set search_path = '' as $$
declare k text;
begin
  if new.whos is null then
    return new;
  end if;
  foreach k in array new.whos loop
    if coalesce(trim(k), '') = '' then
      raise exception 'task_bad_owner' using errcode = 'P0001',
        hint = 'มีผู้รับผิดชอบที่เป็นค่าว่าง';
    end if;
    if not public.is_employee_key(k) then
      raise exception 'task_bad_owner' using errcode = 'P0001',
        hint = 'มอบงานให้รหัสพนักงานที่ไม่มีในทะเบียน: ' || k;
    end if;
  end loop;
  return new;
end $$;

comment on function public.guard_task_whos() is
  'ผู้รับผิดชอบใบงานต้องมีตัวตนในทะเบียนพนักงาน (รอบที่ 180)';

drop trigger if exists project_tasks_whos on public.project_tasks;
create trigger project_tasks_whos before insert or update on public.project_tasks
  for each row execute function public.guard_task_whos();
