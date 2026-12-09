/*
 * รอบที่ 281 — ปิดใบงานได้เมื่อผู้ตรวจเซ็นครบตามที่ตั้งไว้เท่านั้น
 *
 * ของเดิม task_review นับ "จำนวนแถวที่ผ่าน" เทียบกับ "จำนวนผู้ตรวจ"
 * ไม่ได้ดูว่าแถวนั้นเป็นของผู้ตรวจที่ถูกตั้งไว้จริงไหม ฝ่ายโครงการที่ไม่ได้ถูกตั้ง
 * เป็นผู้ตรวจจึงกดผ่านเองแล้วนับเป็นหนึ่งเสียง ตั้งผู้ตรวจไว้สองคน
 * เซ็นจริงคนเดียวก็ปิดงานได้
 *
 * กติกาใหม่ (บังคับที่ฐานข้อมูล ไม่ใช่แค่ซ่อนปุ่มบนหน้าจอ)
 *   1) ต้องครบทุกคนที่ตั้งไว้ ไม่ใช่ครบจำนวน
 *   2) เสียงของฝ่ายเจ้าของงาน (คนที่ชื่ออยู่ในช่องผู้รับผิดชอบ whos) ไม่นับ
 *      และคนกลุ่มนี้ลงชื่อตรวจไม่ได้เลย
 *   3) ถ้าไม่มีผู้ตรวจที่นับได้เหลืออยู่ ก็กลับไปทางเดิม — ฝ่ายโครงการตรวจคนเดียว
 *
 * ส่งกลับแก้ (ไม่ผ่าน) ยังเปิดให้ฝ่ายโครงการทำได้เสมอ เพราะเป็นการขอแก้งาน
 * ไม่ใช่การปิดงาน
 *
 * ตรวจของเดิมก่อนแก้แล้ว (อ่านอย่างเดียว บนฐานข้อมูลจริง 9 ธ.ค. 2569)
 *   ใบงานทั้งหมด 7 ใบ · ปิดงานแล้ว 4 ใบ · ตั้งผู้ตรวจไว้ 0 ใบ
 *   ปิดงานทั้งที่ผู้ตรวจเซ็นไม่ครบ 0 ใบ · มีเสียงฝ่ายเจ้าของงานปนอยู่ 0 ใบ
 *   แปลว่ายังไม่มีงานที่ผ่านไปแล้วด้วยกติกาเดิม ไม่ต้องตามแก้ย้อนหลัง
 */
begin;

/* ชื่อคนในช่อง reviewers/whos เป็นได้ทั้งรหัสพนักงานและ uuid (ดู owns_task)
   ก่อนเทียบกันต้องแปลงให้เป็นรหัสพนักงานแบบเดียวกันเสมอ */
create or replace function public.task_who_key(p_who text)
returns text
language sql
stable
security definer
set search_path to ''
as $function$
  select coalesce(
    (select e.emp_no from public.employees e
      where p_who ~ '^[0-9a-fA-F-]{36}$' and e.id = p_who::uuid),
    btrim(coalesce(p_who, ''))
  )
$function$;

revoke all on function public.task_who_key(text) from public, anon, authenticated;

create or replace function public.task_review(p_task uuid, p_ok boolean, p_note text default ''::text)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_t     record;
  v_me    text;
  v_need  text[];
  v_left  int;
  v_pm    boolean := public.can_edit_pm();
begin
  select * into v_t from public.project_tasks where id = p_task;
  if v_t.id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  select coalesce(e.emp_no, public.my_employee_id()::text) into v_me
    from public.employees e where e.id = public.my_employee_id();
  v_me := public.task_who_key(coalesce(v_me, 'pm'));

  /* ผู้ตรวจที่นับได้ = คนที่ถูกตั้งไว้ ลบคนที่เป็นเจ้าของงานเอง */
  select coalesce(array_agg(distinct k), '{}')
    into v_need
    from (
      select public.task_who_key(x) k
        from unnest(coalesce(v_t.reviewers, '{}'::text[])) x
    ) r
   where k <> ''
     and k not in (
       select public.task_who_key(w) from unnest(coalesce(v_t.whos, '{}'::text[])) w
     );

  /* ใครลงชื่อได้บ้าง */
  if coalesce(array_length(v_need, 1), 0) = 0 then
    /* ไม่มีผู้ตรวจที่นับได้ — ทางเดิม ฝ่ายโครงการตรวจคนเดียว */
    if not v_pm then
      return jsonb_build_object('ok', false, 'reason', 'denied');
    end if;
  elsif not (v_me = any (v_need)) then
    /* ส่งกลับแก้ยังเป็นงานของฝ่ายโครงการได้เสมอ แต่ "ผ่าน" ต้องเป็นผู้ตรวจที่ตั้งไว้ */
    if p_ok or not v_pm then
      return jsonb_build_object('ok', false, 'reason', 'not_reviewer', 'need', v_need);
    end if;
  end if;

  if v_t.status <> 'sent' then
    return jsonb_build_object('ok', false, 'reason', 'not_sent', 'status', v_t.status);
  end if;

  /* งานของระบบเอง — ทริกเกอร์กันพนักงานแก้ช่องอื่น (รอบที่ 124) ต้องยอมให้ผ่านตรงนี้ */
  perform set_config('maz.task_review', '1', true);

  if not p_ok then
    update public.project_tasks
       set status = 'revise',
           back = jsonb_build_object('why', coalesce(nullif(btrim(p_note), ''), 'ขอแก้งาน'),
                                     'at', to_char(now() at time zone 'Asia/Bangkok', 'YYYY-MM-DD HH24:MI'),
                                     'by', v_me)
     where id = p_task;
    delete from public.task_reviews where task_id = p_task;
    perform set_config('maz.task_review', '', true);
    return jsonb_build_object('ok', true, 'status', 'revise');
  end if;

  insert into public.task_reviews (task_id, who, ok, note, by_id)
  values (p_task, v_me, true, coalesce(btrim(p_note), ''), auth.uid())
  on conflict (task_id, who)
    do update set ok = excluded.ok, note = excluded.note, at = now(), by_id = excluded.by_id;

  if coalesce(array_length(v_need, 1), 0) = 0 then
    update public.project_tasks
       set status = 'done', pct = 100, done_at = now(), back = null
     where id = p_task;
    perform set_config('maz.task_review', '', true);
    return jsonb_build_object('ok', true, 'status', 'done');
  end if;

  /* เหลืออีกกี่คน — นับเฉพาะผู้ตรวจที่ตั้งไว้และไม่ใช่เจ้าของงาน */
  select count(*) into v_left
    from unnest(v_need) n
   where not exists (
     select 1 from public.task_reviews r
      where r.task_id = p_task and r.ok and public.task_who_key(r.who) = n
   );

  if v_left <= 0 then
    update public.project_tasks
       set status = 'done', pct = 100, done_at = now(), back = null
     where id = p_task;
    perform set_config('maz.task_review', '', true);
    return jsonb_build_object('ok', true, 'status', 'done');
  end if;

  perform set_config('maz.task_review', '', true);
  return jsonb_build_object('ok', true, 'status', 'sent', 'left', v_left);
end $function$;

commit;
