--
-- ถอยคืนรอบที่ 304 เลน PM (#40 #41 #42 #43 #52) — ใช้เมื่อหน้าเว็บจริงพังหลัง apply
--
--   psql "<เส้นทางฐานข้อมูลจริง>" -f supabase/rollback/rollback304.sql
--
-- คืนสภาพให้เหมือนก่อนลง 20261211400001 - 20261211400005
--   1. คืนสิทธิ์เขียนและอ่านตาราง กับนโยบายแถวและถังไฟล์
--   2. ถอดทริกเกอร์และฟังก์ชันที่รอบนี้เพิ่ม
--   3. คืนตัวฟังก์ชันที่แก้ไป ให้เป็นของเดิม
--
-- ต้องถอยหน้าเว็บไปรุ่นก่อนรอบ 304 พร้อมกัน — หน้าเว็บรุ่นใหม่เรียกฟังก์ชันที่ไฟล์นี้ลบทิ้ง
--
-- ที่ไม่ถอยคืน: คอลัมน์ review_rounds.task_id (ของเดิมไม่อ่าน ปล่อยไว้ได้)
-- ผลตรวจของงานที่ถูกตีกลับซึ่งถูกลบ และรอบเก่าที่ถูกทำให้หมดอายุ
--
-- ถอยคืนแล้วช่องโหว่กลับมาเปิด ให้ใช้เป็นทางออกชั่วคราวเท่านั้น
--
begin;

-- ── 1. สิทธิ์และนโยบาย ──────────────────────────────────────────────
grant insert on public.project_inbox, public.projects to authenticated;
drop policy if exists projects_write on public.projects;
create policy projects_write on public.projects
  for insert to authenticated with check (public.can_edit_pm());
drop policy if exists project_inbox_write on public.project_inbox;
create policy project_inbox_write on public.project_inbox
  for insert to authenticated with check (public.can_edit_pm());

/* ถอนทั้งตารางก่อน สิทธิ์รายช่องที่รอบนี้แจกไว้จะได้หายไปด้วย */
revoke select, insert, update on public.review_rounds, public.review_files from authenticated;
grant select, insert, update on public.review_rounds, public.review_files to authenticated;
drop policy if exists review_rounds_write on public.review_rounds;
create policy review_rounds_write on public.review_rounds
  for insert to authenticated with check (public.can_edit_pm());

drop policy if exists review_bucket_read on storage.objects;
create policy review_bucket_read on storage.objects for select to authenticated
  using (bucket_id = 'review' and public.can_see_pm());
drop policy if exists review_bucket_insert on storage.objects;
create policy review_bucket_insert on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'review'
    and public.can_edit_pm()
    and exists (select 1 from public.review_rounds r where r.token = split_part(name, '/', 1))
  );

drop policy if exists att_read on public.attachments;
create policy att_read on public.attachments for select to authenticated
using (
  public.has_role('hr')
  or uploaded_by = public.my_employee_id()
  or (owner_kind = 'employee' and owner_id = public.my_employee_id())
  or (owner_kind = 'leave' and exists (select 1 from public.leave_requests r where r.id = owner_id))
  or (owner_kind = 'expense' and exists (select 1 from public.expense_claims c where c.id = owner_id))
  or (owner_kind = 'project' and public.can_see_project(owner_id))
  or (owner_kind = 'lead' and public.can_see_sales())
  or (owner_kind = 'template' and public.can_see_sales())
  or (owner_kind = 'presales' and public.can_see_sales())
  /* เอกสารบริษัทที่แนบไปกับใบเสนอราคา — คนออกใบต้องเห็น (รอบที่ 231) */
  or (owner_kind = 'issuer' and (public.can_see_sales() or public.has_role('ceo')))
);

drop policy if exists att_delete on public.attachments;
create policy att_delete on public.attachments for delete to authenticated
  using (uploaded_by = public.my_employee_id() or public.has_role('hr'));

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
                or public.can_see_doc(a.owner_kind, a.owner_id)))
    )
  );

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
           and (a.uploaded_by = public.my_employee_id() or public.has_role('hr')))
    )
  );

drop policy if exists task_asks_add on public.task_asks;
create policy task_asks_add on public.task_asks
  for insert to authenticated with check (public.my_employee_id() is not null);

-- ── 2. ของที่รอบนี้เพิ่ม ─────────────────────────────────────────────
drop trigger if exists project_tasks_review_gate on public.project_tasks;
drop trigger if exists project_tasks_review_reset on public.project_tasks;
drop trigger if exists projects_refs_lock on public.projects;
drop trigger if exists project_inbox_refs_lock on public.project_inbox;
drop trigger if exists payments_to_pm_inbox on public.payments;
drop trigger if exists review_rounds_task on public.review_rounds;
drop trigger if exists review_rounds_retire on public.review_rounds;
drop trigger if exists review_rounds_expiry on public.review_rounds;

drop function if exists public.task_review_gate();
drop function if exists public.task_review_reset();
drop function if exists public.project_tasks_reorder(uuid, int[]);
drop function if exists public.pm_refs_lock();
drop function if exists public.pm_project_create(jsonb);
drop function if exists public.pm_inbox_on_payment();
drop function if exists public.review_round_task();
drop function if exists public.review_round_retire();
drop function if exists public.review_expiry_limit();
drop function if exists public.review_links();
drop function if exists public.review_token_exists(text);
drop function if exists public.review_round_create(jsonb, text);
drop function if exists public.review_file_visible(text);
drop function if exists public.is_task_evidence(text);

-- ── 3. ฟังก์ชันเดิม ──────────────────────────────────────────────────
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

  select count(*) into v_comments from public.review_comments where round_id = v_round;
  select count(*) into v_left from public.review_files where round_id = v_round and approved = false;
  v_status := case when v_left = 0 and (p_all or v_comments = 0) then 'approved' else 'submitted' end;

  update public.review_rounds
     set status = v_status, submitted_at = now()
   where id = v_round
  returning * into v_r;

  /* ผลตรวจของลูกค้าขยับใบงานเอง (รอบที่ 124) */
  update public.project_tasks t
     set status  = case when v_status = 'approved' then 'done' else 'revise' end,
         pct     = case when v_status = 'approved' then 100 else t.pct end,
         done_at = case when v_status = 'approved' then now() else t.done_at end,
         back    = case when v_status = 'approved' then null
                        else jsonb_build_object('why', 'ลูกค้าขอแก้ ' || v_comments || ' จุด',
                                                'at', to_char(now() at time zone 'Asia/Bangkok', 'YYYY-MM-DD HH24:MI'),
                                                'by', 'ลูกค้า') end
   where t.project_id = v_r.project_id
     and t.name = v_r.task_name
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

CREATE OR REPLACE FUNCTION public.project_close_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_runs int;
  v_left int;
begin
  if new.status <> 'done' or old.status = 'done' then
    return new;
  end if;
  if coalesce(new.service, '') <> 'dm' then
    return new;
  end if;

  select count(*), count(*) filter (where not coalesce(ran, false))
    into v_runs, v_left
    from public.ad_runs where project_id = new.id;

  if v_runs = 0 then
    raise exception 'งานโฆษณายังไม่มีรายการยิงแอด ปิดงานไม่ได้'
      using errcode = 'check_violation';
  end if;
  if v_left > 0 then
    raise exception 'ยังมีแอดที่ยังไม่ได้ยิงอีก % รายการ ปิดงานไม่ได้', v_left
      using errcode = 'check_violation';
  end if;
  return new;
end $function$;

CREATE OR REPLACE FUNCTION public.pm_inbox_add(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_bill text := nullif(p->>'bill', '');
  v_deal text := nullif(p->>'deal', '');
  v_seq  int  := greatest(coalesce((p->>'seq')::int, 1), 1);
  v_inv  record;
  v_dl   record;
  v_pj   text;
  v_paid boolean;
begin
  if not (public.has_role('acc') or public.can_edit_pm()) then
    return jsonb_build_object('ok', false, 'reason', 'denied');
  end if;

  if v_bill is null then
    return jsonb_build_object('ok', false, 'reason', 'need_invoice');
  end if;
  if v_deal is null then
    return jsonb_build_object('ok', false, 'reason', 'need_deal');
  end if;

  select d.* into v_dl from public.deals d where d.no = v_deal;
  if v_dl.id is null then
    return jsonb_build_object('ok', false, 'reason', 'deal_not_found');
  end if;

  /* เลขที่ซ้ำกันทุกงวด — ชี้ใบด้วยดีลกับงวด ไม่ใช่เลขที่อย่างเดียว */
  select i.* into v_inv from public.invoices i
   where i.no = v_bill and i.deal_id = v_dl.id and i.seq = v_seq;
  if v_inv.id is null then
    return jsonb_build_object('ok', false, 'reason', 'invoice_not_found');
  end if;
  if v_inv.seq <> 1 then
    return jsonb_build_object('ok', false, 'reason', 'not_first_seq');
  end if;

  /* ชำระครบ = ไม่มียอดค้าง และมีหลักฐานว่ารับเงินแล้ว
     หลักฐานคือใบเสร็จ หรือรายการรับชำระ (งานบุคคลกับบุคคลที่ไม่ออกใบเสร็จ) */
  select coalesce(v_inv.outstanding, 0) <= 0
     and (exists (select 1 from public.receipts r where r.invoice_id = v_inv.id)
          or exists (select 1 from public.payments y where y.invoice_id = v_inv.id))
    into v_paid;
  if not v_paid then
    return jsonb_build_object('ok', false, 'reason', 'not_paid');
  end if;

  /* ซ้ำได้ ไม่ใช่ความผิดพลาด — คืนเลขโปรเจคเดิมไป */
  select pj into v_pj from public.project_inbox where invoice_id = v_inv.id;
  if v_pj is not null then
    return jsonb_build_object('ok', true, 'pj', v_pj, 'dup', true);
  end if;
  select pj into v_pj from public.projects where invoice_id = v_inv.id;
  if v_pj is not null then
    return jsonb_build_object('ok', true, 'pj', v_pj, 'dup', true);
  end if;

  insert into public.project_inbox (
    invoice_id, deal_id, customer_id, service, cus, quo, quo_date, net, seqs,
    paid_at, sent_at, scope, items, due, stage, plan_start, plan_end, duration_days,
    phases, proposal, contact, phone, tax_id, address, terms, valid_days
  ) values (
    v_inv.id,
    v_dl.id,
    v_dl.customer_id,
    coalesce(p->>'service', 'website'),
    coalesce(p->>'cus', ''),
    coalesce(p->>'quo', ''),
    nullif(p->>'quoDate', '')::date,
    coalesce((p->>'net')::numeric, 0),
    /* อย่างน้อยหนึ่งงวดเสมอ — ตารางกำหนดไว้ว่า seqs ต้องไม่น้อยกว่า 1 */
    greatest(coalesce((p->>'seqs')::int, 1), 1),
    nullif(p->>'paidAt', '')::date,
    nullif(p->>'sentAt', '')::date,
    coalesce(p->>'scope', ''),
    coalesce(p->'items', '[]'::jsonb),
    nullif(p->>'due', '')::date,
    coalesce(p->>'stage', 'new'),
    nullif(p->>'planStart', '')::date,
    nullif(p->>'planEnd', '')::date,
    coalesce((p->>'durationDays')::int, 0),
    coalesce(p->'phases', '[]'::jsonb),
    case when p->'proposal' = 'null'::jsonb then null else p->'proposal' end,
    coalesce(p->>'contact', ''),
    coalesce(p->>'phone', ''),
    coalesce(p->>'taxId', ''),
    coalesce(p->>'address', ''),
    coalesce(p->>'terms', ''),
    coalesce((p->>'validDays')::int, 0)
  )
  returning pj into v_pj;

  insert into public.audit_log (actor, action, target, detail)
  values (auth.uid(), 'pm_inbox_add', v_inv.id, jsonb_build_object('bill', v_bill, 'seq', v_seq, 'pj', v_pj));

  return jsonb_build_object('ok', true, 'pj', v_pj);
end $function$;

CREATE OR REPLACE FUNCTION public.guard_task_edit()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  if new.status = 'revise'
     and coalesce(trim(new.back #>> array['why']), '') = '' then
    raise exception 'need_sendback_reason';
  end if;

  if tg_op = 'UPDATE'
     and jsonb_array_length(coalesce(new.subs, '[]'::jsonb))
       < jsonb_array_length(coalesce(old.subs, '[]'::jsonb)) then
    raise exception 'subs_cannot_shrink';
  end if;

  new.updated_at := now();
  return new;
end $function$;

CREATE OR REPLACE FUNCTION public.task_ask_stamp()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_me record;
begin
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
end $function$;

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

commit;

notify pgrst, 'reload schema';
