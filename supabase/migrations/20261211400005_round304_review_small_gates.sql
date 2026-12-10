/*
 * รอบที่ 304 (#52) — จุดย่อยของการตรวจงานและลิงก์ลูกค้า
 */

begin;

-- ═══ 1. คนที่ล็อกอินอยู่ส่งผลของลูกค้าได้ ═════════════════════════════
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

  /* ผลตรวจของลูกค้าขยับใบงานเอง (รอบที่ 124) — ใบของรอบนี้เท่านั้น (#42)
     ยกธงให้ด่านของพนักงานปล่อยผ่าน ไม่งั้นคนที่ล็อกอินอยู่ส่งผลของลูกค้าไม่ได้ (#52) */
  perform set_config('maz.task_review', '1', true);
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
  perform set_config('maz.task_review', '', true);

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

-- ═══ 2. ผู้ตรวจเปิดไฟล์ของรอบที่ส่งตรวจได้ ════════════════════════════
/*
 * คนทำเป็นคนเขียน refs เอง จึงนับเฉพาะที่อยู่ใต้โฟลเดอร์ของโปรเจคของใบงานนั้น
 * ไม่งั้นใส่ที่อยู่เอกสารของคนอื่นลงใบส่งงานแล้วเปิดให้ผู้ตรวจอ่านได้
 */
create or replace function public.is_task_evidence(p_path text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
      from public.project_tasks t
     cross join lateral jsonb_array_elements(
             case when jsonb_typeof(t.subs) = 'array' then t.subs else '[]'::jsonb end) s
     cross join lateral jsonb_array_elements(
             case when jsonb_typeof(s->'refs') = 'array' then s->'refs' else '[]'::jsonb end) r
     where p_path like 'project/' || t.project_id::text || '/%'
       and r->>'path' = p_path)
$$;
revoke all on function public.is_task_evidence(text) from public, anon;
grant execute on function public.is_task_evidence(text) to authenticated;

create or replace function public.review_file_visible(p_path text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
      from public.project_tasks t
     cross join lateral jsonb_array_elements(
             case when jsonb_typeof(t.subs) = 'array' then t.subs else '[]'::jsonb end) s
     cross join lateral jsonb_array_elements(
             case when jsonb_typeof(s->'refs') = 'array' then s->'refs' else '[]'::jsonb end) r
     where p_path like 'project/' || t.project_id::text || '/%'
       and public.owns_task(t.reviewers)
       and r->>'path' = p_path)
$$;
revoke all on function public.review_file_visible(text) from public, anon;
grant execute on function public.review_file_visible(text) to authenticated;

drop policy if exists att_read on public.attachments;
create policy att_read on public.attachments for select to authenticated
using (
  public.has_role('hr')
  or uploaded_by = public.my_employee_id()
  or (owner_kind = 'employee' and owner_id = public.my_employee_id())
  or (owner_kind = 'leave' and exists (select 1 from public.leave_requests r where r.id = owner_id))
  or (owner_kind = 'expense' and exists (select 1 from public.expense_claims c where c.id = owner_id))
  or (owner_kind = 'project' and (public.can_see_project(owner_id) or public.review_file_visible(path)))
  or (owner_kind = 'lead' and public.can_see_sales())
  or (owner_kind = 'template' and public.can_see_sales())
  or (owner_kind = 'presales' and public.can_see_sales())
  /* เอกสารบริษัทที่แนบไปกับใบเสนอราคา — คนออกใบต้องเห็น (รอบที่ 231) */
  or (owner_kind = 'issuer' and (public.can_see_sales() or public.has_role('ceo')))
);

drop policy if exists docs_read on storage.objects;
create policy docs_read on storage.objects for select to authenticated
  using (
    bucket_id = 'docs'
    and (
      (split_part(name, '/', 1) = 'proposal' and (public.can_see_sales() or public.has_role('hr')))
      or (split_part(name, '/', 1) = 'bill' and (public.has_role('acc') or public.has_role('ceo')))
      or exists (
        select 1 from public.attachments a
         where a.path = objects.name
           and (a.uploaded_by = public.my_employee_id()
                or public.has_role('hr')
                or public.can_see_doc(a.owner_kind, a.owner_id)
                or (a.owner_kind = 'project' and public.review_file_visible(a.path))))
    )
  );

CREATE OR REPLACE FUNCTION public.my_review_tasks()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce(jsonb_agg(x order by x->>'due' nulls last), '[]'::jsonb)
    from (
      select jsonb_build_object(
               'task', t.id,
               'pj', p.pj,
               'project', coalesce(nullif(p.name, ''), p.cus),
               'cus', p.cus,
               'name', t.name,
               'due', t.due,
               'sent', (select s->>'at' from jsonb_array_elements(t.subs) s
                         order by s->>'at' desc limit 1),
               'sentBy', (select coalesce(nullif(e2.nick, ''), e2.first_name)
                            from jsonb_array_elements(t.subs) s
                            left join public.employees e2 on e2.emp_no = s->>'by'
                           order by s->>'at' desc limit 1),
               'note', (select s->>'note' from jsonb_array_elements(t.subs) s
                         order by s->>'at' desc limit 1),
               /* #52 — ไฟล์ของรอบล่าสุด ผู้ตรวจต้องเปิดดูได้ก่อนกดผ่าน */
               'files', coalesce((select s->'refs' from jsonb_array_elements(t.subs) s
                                   order by s->>'at' desc limit 1), '[]'::jsonb),
               'doers', (select coalesce(jsonb_agg(coalesce(nullif(e3.nick, ''), e3.first_name, w)), '[]'::jsonb)
                           from unnest(t.whos) w
                           left join public.employees e3 on e3.emp_no = w),
               'reviewers', (select coalesce(jsonb_agg(jsonb_build_object(
                                      'who', w,
                                      'name', coalesce(nullif(e4.nick, ''), e4.first_name, w),
                                      'ok', exists (select 1 from public.task_reviews r
                                                     where r.task_id = t.id and r.who = w and r.ok))), '[]'::jsonb)
                               from unnest(t.reviewers) w
                               left join public.employees e4 on e4.emp_no = w)
             ) x
        from public.project_tasks t
        join public.projects p on p.id = t.project_id
       where t.status = 'sent'
         and p.status <> 'cancelled'
         and public.owns_task(t.reviewers)
         and not exists (select 1 from public.task_reviews r
                          where r.task_id = t.id and r.ok
                            and (r.who = (select e.emp_no from public.employees e where e.id = public.my_employee_id())
                                 or r.who = public.my_employee_id()::text))
    ) q
$function$;

-- ═══ 3. หลักฐานของรอบที่ส่งแล้ว แก้และลบไม่ได้ ═══════════════════════════
create or replace function public.guard_task_edit() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.status = 'revise'
     and coalesce(trim(new.back #>> array['why']), '') = '' then
    raise exception 'need_sendback_reason';
  end if;

  if tg_op = 'UPDATE' then
    if jsonb_array_length(coalesce(new.subs, '[]'::jsonb))
     < jsonb_array_length(coalesce(old.subs, '[]'::jsonb)) then
      raise exception 'subs_cannot_shrink';
    end if;
    /* ต่อท้ายได้อย่างเดียว — นับแต่ความยาวคือเขียนรอบเก่าใหม่ทั้งก้อนได้ */
    if exists (select 1
                 from jsonb_array_elements(coalesce(old.subs, '[]'::jsonb)) with ordinality o(v, i)
                where coalesce(new.subs, '[]'::jsonb) -> (o.i::int - 1) is distinct from o.v) then
      raise exception 'subs_cannot_change' using errcode = 'check_violation';
    end if;
  end if;

  new.updated_at := now();
  return new;
end $$;

drop policy if exists att_delete on public.attachments;
create policy att_delete on public.attachments for delete to authenticated
  using (public.has_role('hr')
         or (uploaded_by = public.my_employee_id() and not public.is_task_evidence(path)));

drop policy if exists docs_delete on storage.objects;
create policy docs_delete on storage.objects for delete to authenticated
  using (
    bucket_id = 'docs'
    and (
      (split_part(name, '/', 1) = 'proposal' and (public.has_role('ceo') or public.has_role('hr')))
      or (split_part(name, '/', 1) = 'bill' and public.has_role('acc'))
      or exists (
        select 1 from public.attachments a
         where a.path = objects.name
           and (public.has_role('hr')
                or (a.uploaded_by = public.my_employee_id() and not public.is_task_evidence(a.path))))
    )
  );

-- ═══ 4. กฎของลิงก์ลูกค้าอยู่ที่ฐานข้อมูล ═══════════════════════════════
/* อายุไม่เกิน 30 วันนับจากวันสร้าง · ตรวจเฉพาะตอนตั้งค่า ลิงก์เก่าที่ยาวกว่านี้ใช้ต่อได้จนหมดอายุ */
create or replace function public.review_expiry_limit() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and new.expires_at is not distinct from old.expires_at then
    return new;
  end if;
  if new.expires_at > (coalesce(new.created_at, now()) at time zone 'Asia/Bangkok')::date + 30 then
    raise exception 'ลิงก์ตรวจงานมีอายุได้ไม่เกิน 30 วัน' using errcode = 'check_violation';
  end if;
  return new;
end $$;

drop trigger if exists review_rounds_expiry on public.review_rounds;
create trigger review_rounds_expiry before insert or update on public.review_rounds
  for each row execute function public.review_expiry_limit();

drop policy if exists review_rounds_write on public.review_rounds;
revoke insert, update on public.review_rounds from authenticated;
grant update (forwarded_at, closed_at) on public.review_rounds to authenticated;

/* ไฟล์อนุมัติได้จากลิงก์ลูกค้าเท่านั้น (review_file_approve / review_submit) */
revoke insert, update on public.review_files from authenticated;
grant insert (round_id, name, kind, size_text, url, path, poster, duration, name_only, idx)
  on public.review_files to authenticated;

/*
 * สร้างรอบพร้อมรหัสในคำสั่งเดียว — ของเดิมตั้งรหัสเป็นคำขอที่สอง ลิงก์เปิดโล่งอยู่ชั่วครู่
 * และถ้าคำขอที่สองล้มก็โล่งตลอดไปโดยไม่มีใครรู้
 */
create or replace function public.review_round_create(p jsonb, p_pass text default '') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_project uuid;
  v_token   text := coalesce(p->>'token', '');
  v_expires date := nullif(p->>'expiresAt', '')::date;
  v_set     jsonb;
  v_id      uuid;
begin
  if not public.can_edit_pm() then
    return jsonb_build_object('ok', false, 'reason', 'denied');
  end if;
  if v_token !~ '^[A-Za-z0-9]{20,64}$' then
    return jsonb_build_object('ok', false, 'reason', 'bad_token');
  end if;
  if v_expires is null or v_expires > (now() at time zone 'Asia/Bangkok')::date + 30 then
    return jsonb_build_object('ok', false, 'reason', 'too_long');
  end if;
  select id into v_project from public.projects where pj = p->>'pj';
  if v_project is null then
    return jsonb_build_object('ok', false, 'reason', 'no_project');
  end if;

  /* บล็อกย่อย — ตั้งรหัสไม่ผ่าน ทั้งรอบใหม่และการปิดรอบเก่าถอยคืนด้วยกัน */
  begin
    insert into public.review_rounds
      (token, project_id, task_name, round, created_by, expires_at, message, contact, project)
    values (v_token, v_project, coalesce(p->>'taskName', ''), coalesce((p->>'round')::int, 1),
            coalesce(p->>'createdBy', ''), v_expires, coalesce(p->>'message', ''),
            coalesce(p->>'contact', ''), coalesce(p->>'project', ''))
    returning id into v_id;

    if coalesce(btrim(p_pass), '') <> '' then
      v_set := public.review_set_pass(v_token, p_pass);
      if not coalesce((v_set->>'ok')::boolean, false) then
        raise exception using errcode = 'P0001', message = coalesce(v_set->>'reason', 'pass');
      end if;
    end if;
  exception when raise_exception then
    return jsonb_build_object('ok', false, 'reason', sqlerrm);
  end;

  return jsonb_build_object('ok', true, 'id', v_id);
end $$;
revoke all on function public.review_round_create(jsonb, text) from public, anon;
grant execute on function public.review_round_create(jsonb, text) to authenticated;

-- ═══ 5. คำของานเกิดเป็น "รออนุมัติ" เท่านั้น ═══════════════════════════
drop policy if exists task_asks_add on public.task_asks;
create policy task_asks_add on public.task_asks
  for insert to authenticated
  with check (public.my_employee_id() is not null
              and status = 'waiting' and closed_at is null and closed_by = ''
              and ok_pj = '' and ok_idx is null and why = '');

/* เลขที่ใบกับเวลาเสนอฐานข้อมูลออกให้เอง ไม่รับจากคนเสนอ */
create or replace function public.task_ask_stamp() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_me record;
begin
  if auth.uid() is not null then
    new.no := '';
    new.created_at := now();
  end if;
  if coalesce(new.no, '') = '' then
    new.no := public.next_doc_no('TA');
  end if;
  select e.emp_no nm_no, trim(e.first_name || ' ' || e.last_name) nm, e.id
    into v_me
    from public.user_accounts a
    join public.employees e on e.id = a.employee_id
   where a.user_id = auth.uid();
  if v_me.id is not null then
    new.by_no := v_me.nm_no;
    new.by_name := v_me.nm;
    new.by_id := v_me.id;
  end if;
  return new;
end $$;

commit;
