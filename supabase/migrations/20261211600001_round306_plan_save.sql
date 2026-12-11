/*
 * รอบที่ 306 (#41 #40) — บันทึกแผนงานเป็นก้อนเดียว และลบใบงานได้จริง
 *
 * ของเดิม
 *   - project_tasks ไม่มีนโยบายลบ ใบที่เอาออกจากแผนจึงค้างอยู่โดยไม่มีข้อผิดพลาด
 *     พอรอบ 304 บังคับว่าปิดโปรเจคได้ต่อเมื่อทุกใบเสร็จ ใบค้างพวกนี้ก็ขวางการปิดงาน
 *   - หน้าเว็บย้ายลำดับแถว เขียนทับ แล้วลบ เป็นคนละคำขอ ขั้นหลังไม่ผ่านคือแผนเพี้ยนครึ่งเดียว
 *   - เปิดโปรเจคแล้วค่อยใส่งานเป็นคำขอที่สอง ใส่ไม่ผ่านได้โปรเจคเปล่าค้างไว้
 */

begin;

-- ═══ 1. ลบใบงาน ═══════════════════════════════════════════════════
/*
 * ใบที่ส่งงานแล้ว มีผลตรวจ หรือออกลิงก์ให้ลูกค้าแล้ว ลบไม่ได้ — หลักฐานของรอบที่ส่งต้องอยู่ (#52)
 * เจ้าของยังไม่ตัดสินว่าจะให้ทิ้งใบแบบนี้ได้ไหม จึงเลือกทางรัดกุมไว้ก่อน
 * ใช้กับคำสั่งจากผู้ใช้เท่านั้น การลบต่อเนื่องจากลบโปรเจคและงานกู้ข้อมูลไม่ติดด่านนี้
 */
create or replace function public.task_delete_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if current_user = 'authenticated'
     and (coalesce(old.subs, '[]'::jsonb) <> '[]'::jsonb
          or exists (select 1 from public.task_reviews r where r.task_id = old.id)
          or exists (select 1 from public.review_rounds r where r.task_id = old.id)) then
    raise exception 'ส่งตรวจแล้ว ลบไม่ได้: %', old.name using errcode = 'check_violation';
  end if;
  return old;
end $$;
revoke all on function public.task_delete_guard() from public, anon, authenticated;

drop trigger if exists project_tasks_delete_guard on public.project_tasks;
create trigger project_tasks_delete_guard before delete on public.project_tasks
  for each row execute function public.task_delete_guard();

grant delete on public.project_tasks to authenticated;
drop policy if exists project_tasks_delete on public.project_tasks;
create policy project_tasks_delete on public.project_tasks
  for delete to authenticated using (public.can_edit_pm());

-- ═══ 2. เขียนใบงานทั้งชุดตามลำดับ ═════════════════════════════════
/* รายการเป็น jsonb ชื่อช่องตรงกับคอลัมน์ ลำดับในอาเรย์คือ idx · ใบที่ลำดับซ้ำเขียนทับ */
create or replace function public.project_tasks_put(p_project uuid, p_tasks jsonb)
returns void
language sql security invoker set search_path = '' as $$
  insert into public.project_tasks (
    project_id, idx, name, phase, whos, start_on, due, status, pct,
    brief, files, subs, back, assigned_at, done_at, last_change, after_names
  )
  select p_project, (e.i - 1)::int, t.name, coalesce(t.phase, 0), coalesce(t.whos, '{}'),
         t.start_on, t.due, coalesce(t.status, 'todo'), coalesce(t.pct, 0),
         coalesce(t.brief, ''), coalesce(t.files, '[]'::jsonb), coalesce(t.subs, '[]'::jsonb), t.back,
         t.assigned_at, t.done_at, t.last_change, coalesce(t.after_names, '{}')
    from jsonb_array_elements(p_tasks) with ordinality e(v, i)
   cross join lateral jsonb_populate_record(null::public.project_tasks, e.v) t
  on conflict (project_id, idx) do update set
    name = excluded.name, phase = excluded.phase, whos = excluded.whos,
    start_on = excluded.start_on, due = excluded.due, status = excluded.status, pct = excluded.pct,
    brief = excluded.brief, files = excluded.files, subs = excluded.subs, back = excluded.back,
    assigned_at = excluded.assigned_at, done_at = excluded.done_at,
    last_change = excluded.last_change, after_names = excluded.after_names
$$;
revoke all on function public.project_tasks_put(uuid, jsonb) from public, anon;
grant execute on function public.project_tasks_put(uuid, jsonb) to authenticated;

-- ═══ 3. บันทึกแผนของโปรเจคที่เดินอยู่ ═════════════════════════════
/*
 * p_previous[k] = ลำดับเดิมของใบที่จะไปอยู่ตำแหน่ง k (นับจาก 0) · -1 = ใบใหม่
 * ทุกขั้นอยู่ในธุรกรรมเดียว ขั้นไหนไม่ผ่านถอยคืนทั้งหมด · สิทธิ์และด่านของตารางยังใช้ครบ
 */
create or replace function public.project_plan_save(
  p_project uuid, p_phases jsonb, p_due date, p_tasks jsonb, p_previous int[] default null
) returns jsonb
language plpgsql security invoker set search_path = '' as $$
begin
  if not public.can_edit_pm() then
    return jsonb_build_object('ok', false, 'reason', 'denied');
  end if;
  update public.projects
     set phases = p_phases, due = coalesce(p_due, due), updated = (now() at time zone 'Asia/Bangkok')::date
   where id = p_project;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  if p_previous is not null then
    perform public.project_tasks_reorder(p_project, p_previous);
  end if;
  perform public.project_tasks_put(p_project, p_tasks);
  delete from public.project_tasks where project_id = p_project and idx >= jsonb_array_length(p_tasks);
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.project_plan_save(uuid, jsonb, date, jsonb, int[]) from public, anon;
grant execute on function public.project_plan_save(uuid, jsonb, date, jsonb, int[]) to authenticated;

-- ═══ 4. เปิดโปรเจคพร้อมงานเป็นก้อนเดียว ════════════════════════════
create or replace function public.pm_project_create(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_pj text := nullif(btrim(coalesce(p->>'pj', '')), '');
  v_in public.project_inbox%rowtype;
  v_id uuid;
begin
  if not public.can_edit_pm() then
    return jsonb_build_object('ok', false, 'reason', 'denied');
  end if;

  if v_pj is not null then
    select * into v_in from public.project_inbox where pj = v_pj for update;
    if v_in.id is null then
      return jsonb_build_object('ok', false, 'reason', 'not_in_inbox');
    end if;
    if exists (select 1 from public.projects x
                where x.pj = v_pj or (x.invoice_id = v_in.invoice_id)) then
      return jsonb_build_object('ok', false, 'reason', 'dup');
    end if;
  end if;

  insert into public.projects (
    pj, invoice_id, deal_id, customer_id, service, name, cus, quo, scope,
    pm, pm_id, start_on, due, status, tone, phases, source, updated, created_by
  ) values (
    coalesce(v_pj, ''), v_in.invoice_id, v_in.deal_id, v_in.customer_id,
    coalesce(p->>'service', ''), coalesce(p->>'name', ''), coalesce(p->>'cus', ''),
    coalesce(p->>'quo', ''), coalesce(p->>'scope', ''), coalesce(p->>'pm', ''), public.my_employee_id(),
    nullif(p->>'start', '')::date, nullif(p->>'due', '')::date, 'running',
    coalesce(nullif(p->>'tone', ''), 'a'), coalesce(p->'phases', '[]'::jsonb),
    nullif(p->'source', 'null'::jsonb), nullif(p->>'updated', '')::date, public.my_employee_id()
  )
  returning id, pj into v_id, v_pj;

  perform public.project_tasks_put(v_id, coalesce(p->'tasks', '[]'::jsonb));

  return jsonb_build_object('ok', true, 'id', v_id, 'pj', v_pj);
end $$;

revoke all on function public.pm_project_create(jsonb) from public, anon;
grant execute on function public.pm_project_create(jsonb) to authenticated;

commit;
