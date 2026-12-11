/*
 * รอบที่ 304 (#40) — งานเป็น "เสร็จ" ได้ต่อเมื่อผู้ตรวจที่ตั้งไว้ผ่านครบ
 *
 * ของเดิมกติกานี้อยู่ใน task_review ที่เดียว แต่นโยบายของตารางยังให้ฝ่ายโครงการ
 * update project_tasks set status='done' ได้ตรง ๆ และผลตรวจรอบเก่าไม่ถูกล้าง
 * ตอนลูกค้าขอแก้ รอบสองจึงปิดได้โดยผู้ตรวจคนที่สองไม่ได้เห็น
 *
 * เจ้าของยังไม่ตัดสินว่า PM/GM/CEO ข้ามผู้ตรวจได้ไหม จึงเลือกทางรัดกุม: ข้ามไม่ได้
 */

begin;

/*
 * "ผ่านแล้ว" มีสองสถานะ (task_passed): wait = รอลูกค้า, done = เสร็จ
 * ด่านอยู่ตรงขาเข้าจากสถานะที่ยังไม่ผ่าน ขา done ⇄ wait จึงเดินได้ตามเดิม
 * (กันการอ้อมผ่าน wait แล้วให้ลูกค้ากดอนุมัติแทนผู้ตรวจด้วย)
 */
create or replace function public.task_review_gate() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_left int;
begin
  if not public.task_passed(new.status) then
    return new;
  end if;
  if tg_op = 'UPDATE' and public.task_passed(old.status) then
    return new;
  end if;

  /* นับแบบเดียวกับ task_review: ผู้ตรวจที่ตั้งไว้ ไม่นับคนที่เป็นเจ้าของงานเอง */
  select count(*) into v_left
    from (select distinct public.task_who_key(x) k
            from unnest(coalesce(new.reviewers, '{}'::text[])) x) n
   where n.k <> ''
     and n.k not in (select public.task_who_key(w) from unnest(coalesce(new.whos, '{}'::text[])) w)
     and not exists (select 1 from public.task_reviews r
                      where r.task_id = new.id and r.ok and public.task_who_key(r.who) = n.k);

  if v_left > 0 then
    raise exception 'ผู้ตรวจยังผ่านไม่ครบ เหลืออีก % คน', v_left using errcode = 'check_violation';
  end if;
  return new;
end $$;

drop trigger if exists project_tasks_review_gate on public.project_tasks;
create trigger project_tasks_review_gate before insert or update on public.project_tasks
  for each row execute function public.task_review_gate();

/* ผลตรวจใช้ได้เฉพาะกับงานรอบที่คนตรวจเห็น: ถูกตีกลับ หรือส่งมาใหม่ ต้องเซ็นกันใหม่ */
create or replace function public.task_review_reset() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (new.status = 'revise' and old.status <> 'revise')
     or (new.status = 'sent'
         and (old.status <> 'sent'
              or jsonb_array_length(coalesce(new.subs, '[]'::jsonb))
               > jsonb_array_length(coalesce(old.subs, '[]'::jsonb)))) then
    delete from public.task_reviews where task_id = new.id;
  end if;
  return null;
end $$;

drop trigger if exists project_tasks_review_reset on public.project_tasks;
create trigger project_tasks_review_reset after update on public.project_tasks
  for each row execute function public.task_review_reset();

delete from public.task_reviews r
 using public.project_tasks t
 where t.id = r.task_id and t.status = 'revise';

/*
 * แก้แผน = หน้าเว็บเขียนเนื้อหาใบงานทับตามเลขลำดับ (upsert on project_id, idx)
 * ผู้ตรวจกับผลตรวจผูกกับแถว ไม่ได้ผูกกับเลขลำดับ ใบงานที่เลื่อนที่จึงไปสวมผู้ตรวจของใบอื่น
 * แล้วด่านข้างบนจะค้านทั้งแผน — ย้ายแถวตามใบงานไปก่อนเขียนทับ
 *
 * p_from[k] = ลำดับเดิมของใบที่จะไปอยู่ตำแหน่ง k (นับจาก 0) · -1 = ใบใหม่
 * ใบที่ไม่ถูกอ้างถึงไปต่อท้าย
 */
create or replace function public.project_tasks_reorder(p_project uuid, p_from int[])
returns void
language plpgsql security invoker set search_path = '' as $$
begin
  if not public.can_edit_pm() then
    raise exception 'denied' using errcode = 'insufficient_privilege';
  end if;

  /* สองจังหวะ เพราะ (project_id, idx) ห้ามซ้ำและตรวจทีละแถว */
  update public.project_tasks set idx = idx + 100000 where project_id = p_project;

  update public.project_tasks t
     set idx = coalesce(array_position(p_from, c.pos) - 1, coalesce(array_length(p_from, 1), 0) + c.pos)
    from (select id, (row_number() over (order by idx) - 1)::int pos
            from public.project_tasks where project_id = p_project) c
   where t.id = c.id;
end $$;

revoke all on function public.project_tasks_reorder(uuid, int[]) from public, anon;
grant execute on function public.project_tasks_reorder(uuid, int[]) to authenticated;

commit;
