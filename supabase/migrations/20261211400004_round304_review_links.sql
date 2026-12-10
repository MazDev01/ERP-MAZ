/*
 * รอบที่ 304 (#42) — กุญแจของลิงก์ลูกค้าเป็นของฝ่ายโครงการเท่านั้น
 *
 * ของเดิม review_rounds_read ให้ทุกคนที่ can_see_pm (รวม sales/acc/ps) อ่านได้ทุกคอลัมน์
 * เอา token ไปเรียก review_submit อนุมัติงานในนามลูกค้าได้
 * และรอบเก่าที่ยังเปิดอยู่อนุมัติงานของรอบใหม่ได้ เพราะ review_submit จับคู่งานด้วยชื่อ
 */

begin;

-- ═══ 1. คอลัมน์ที่เป็นกุญแจ อ่านตรงไม่ได้ ═══════════════════════════
/*
 * ที่อยู่ไฟล์ (review_files.path) และชื่อในถังขึ้นต้นด้วย token จึงต้องปิดด้วยกัน
 * คอลัมน์ใหม่ของสองตารางนี้ต้อง grant select เพิ่มเอง ไม่งั้นหน้าเว็บอ่านไม่ได้
 */
alter table public.review_rounds
  add column if not exists task_id uuid references public.project_tasks(id) on delete set null;
create index if not exists review_rounds_task_idx on public.review_rounds (task_id);

revoke select on public.review_rounds, public.review_files from authenticated;
grant select (id, project_id, task_id, task_name, round, created_by, created_at, expires_at,
              message, contact, project, status, submitted_at, forwarded_at, closed_at)
  on public.review_rounds to authenticated;
grant select (id, round_id, name, kind, size_text, url, poster, duration, approved, name_only, idx)
  on public.review_files to authenticated;

/* ฝ่ายโครงการดึงลิงก์ทางนี้ทางเดียว คนอื่นได้ของว่าง (หน้าจอจึงเรียกได้โดยไม่ต้องแยกบทบาท) */
create or replace function public.review_links() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'tokens', coalesce((select jsonb_object_agg(r.id, r.token)
                          from public.review_rounds r where public.can_edit_pm()), '{}'::jsonb),
    'paths', coalesce((select jsonb_object_agg(f.id, f.path)
                         from public.review_files f
                        where f.path is not null and public.can_edit_pm()), '{}'::jsonb))
$$;
revoke all on function public.review_links() from public, anon;
grant execute on function public.review_links() to authenticated;

-- ═══ 2. ถังไฟล์ ═════════════════════════════════════════════════════
/* นโยบายถูกตรวจด้วยสิทธิ์ของคนอัปโหลด ซึ่งอ่านคอลัมน์ token ไม่ได้แล้ว จึงถามผ่านฟังก์ชัน */
create or replace function public.review_token_exists(p_token text) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.can_edit_pm() and exists (select 1 from public.review_rounds where token = p_token)
$$;
revoke all on function public.review_token_exists(text) from public, anon;
grant execute on function public.review_token_exists(text) to authenticated;

drop policy if exists review_bucket_insert on storage.objects;
create policy review_bucket_insert on storage.objects
  for insert to authenticated
  with check (bucket_id = 'review' and public.review_token_exists(split_part(name, '/', 1)));

/* ไล่ดูชื่อในถังได้ = เห็น token ทุกใบ */
drop policy if exists review_bucket_read on storage.objects;
create policy review_bucket_read on storage.objects for select to authenticated
  using (bucket_id = 'review' and public.can_edit_pm());

-- ═══ 3. รอบตรวจผูกกับใบงาน ไม่ใช่ชื่องาน ═════════════════════════════
/* ชื่อซ้ำในโปรเจคเดียว: เอาใบที่ผ่านผู้ตรวจแล้วก่อน แล้วตามลำดับ (ตรงกับที่หน้าจอหยิบ) */
create or replace function public.review_round_task() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  select t.id into new.task_id
    from public.project_tasks t
   where t.project_id = new.project_id and t.name = new.task_name
   order by public.task_passed(t.status) desc, t.idx
   limit 1;
  return new;
end $$;

drop trigger if exists review_rounds_task on public.review_rounds;
create trigger review_rounds_task before insert on public.review_rounds
  for each row execute function public.review_round_task();

/* ออกรอบใหม่ = รอบก่อนของงานเดียวกันที่ยังเปิดอยู่หมดอายุทันที */
create or replace function public.review_round_retire() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.review_rounds
     set expires_at = (now() at time zone 'Asia/Bangkok')::date - 1
   where project_id = new.project_id
     and id <> new.id
     and status = 'open'
     and expires_at >= (now() at time zone 'Asia/Bangkok')::date
     and (task_id = new.task_id or task_name = new.task_name and (task_id is null or new.task_id is null));
  return null;
end $$;

drop trigger if exists review_rounds_retire on public.review_rounds;
create trigger review_rounds_retire after insert on public.review_rounds
  for each row execute function public.review_round_retire();

/* ของเก่า */
update public.review_rounds r
   set task_id = (select t.id from public.project_tasks t
                   where t.project_id = r.project_id and t.name = r.task_name
                   order by public.task_passed(t.status) desc, t.idx limit 1)
 where r.task_id is null;

update public.review_rounds r
   set expires_at = (now() at time zone 'Asia/Bangkok')::date - 1
 where r.status = 'open'
   and r.expires_at >= (now() at time zone 'Asia/Bangkok')::date
   and exists (select 1 from public.review_rounds n
                where n.project_id = r.project_id and n.task_name = r.task_name
                  and (n.round, n.created_at) > (r.round, r.created_at));

-- ═══ 4. ผลของลูกค้าลงใบงานของรอบ ════════════════════════════════════
CREATE OR REPLACE FUNCTION public.review_submit(p_token text, p_all boolean DEFAULT false, p_pass text DEFAULT ''::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_round    uuid := public.review_live(p_token, p_pass);
  v_comments int;
  v_left     int;
  v_status   text;
  v_r        record;
  v_task     int := 0;
begin
  if v_round is null then
    return jsonb_build_object('ok', false, 'reason', 'closed');
  end if;

  if p_all then
    update public.review_files set approved = true where round_id = v_round;
  end if;

  /* #43 — นับเฉพาะที่ลูกค้าเขียน บันทึกของทีมเป็นเรื่องภายใน ไม่ใช่คำขอแก้ของลูกค้า */
  select count(*) into v_comments from public.review_comments where round_id = v_round and by_client;
  select count(*) into v_left from public.review_files where round_id = v_round and approved = false;
  v_status := case when v_left = 0 and (p_all or v_comments = 0) then 'approved' else 'submitted' end;

  update public.review_rounds
     set status = v_status, submitted_at = now()
   where id = v_round
  returning * into v_r;

  /* ผลตรวจของลูกค้าขยับใบงานเอง (รอบที่ 124) — ใบของรอบนี้เท่านั้น (#42) */
  update public.project_tasks t
     set status  = case when v_status = 'approved' then 'done' else 'revise' end,
         pct     = case when v_status = 'approved' then 100 else t.pct end,
         done_at = case when v_status = 'approved' then now() else t.done_at end,
         back    = case when v_status = 'approved' then null
                        else jsonb_build_object('why', 'ลูกค้าขอแก้ ' || v_comments || ' จุด',
                                                'at', to_char(now() at time zone 'Asia/Bangkok', 'YYYY-MM-DD HH24:MI'),
                                                'by', 'ลูกค้า') end
   where t.id = v_r.task_id
     and t.project_id = v_r.project_id
     and t.status = 'wait';
  get diagnostics v_task = row_count;

  if v_task > 0 then
    insert into public.project_acts (project_id, kind, who, at, tx)
    values (v_r.project_id,
            case when v_status = 'approved' then 'done' else 'status' end,
            'ลูกค้า', now(),
            case when v_status = 'approved'
                 then 'ลูกค้าอนุมัติ ' || v_r.task_name || ' รอบที่ ' || v_r.round
                 else 'ลูกค้าขอแก้ ' || v_r.task_name || ' รอบที่ ' || v_r.round end);
  end if;

  return jsonb_build_object('ok', true, 'status', v_status, 'comments', v_comments, 'task', v_task);
end $function$;

commit;
