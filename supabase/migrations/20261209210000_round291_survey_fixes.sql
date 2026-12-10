/*
 * รอบที่ 291 — ปิดสามรูที่พบในรอบสำรวจที่ 290
 *
 * 1) ลิงก์ตรวจงานลูกค้าแก้และลบคอมเมนต์ของคนอื่นได้
 *    review_comment_edit / review_comment_del ตรวจแค่ว่าคอมเมนต์อยู่ในรอบเดียว
 *    กับโทเคน ไม่ได้ดูว่าใครเขียน คนถือลิงก์จึงเขียนทับและลบคอมเมนต์ที่ไม่ใช่
 *    ของตัวเองได้ทั้งรอบ
 *    ของใหม่: ติดธง by_client ตอนเขียนผ่านฟังก์ชันฝั่งลูกค้า
 *    แก้และลบได้เฉพาะแถวที่ธงนี้เป็นจริง คอมเมนต์ที่มาจากฝั่งพนักงาน
 *    (service role / งานย้ายข้อมูล) ถูกปฏิเสธด้วย reason = 'not_yours'
 *
 * 2) task_review อ่านสถานะใบงานโดยไม่ล็อกแถว
 *    ยิงปิดใบเดียวกันพร้อมกัน 10 ครั้ง ผ่านทั้ง 10 เพราะทุกคนอ่าน status = 'sent'
 *    ก่อนที่ใครจะเขียนลง ของใหม่: select ... for update ก่อนเช็กสถานะ
 *
 * 3) ประกันสังคมไม่มีฐานขั้นต่ำ และเพดานฝังเป็นตัวเลขอยู่ในโค้ด
 *    กฎหมายคิดเงินสมทบจากค่าจ้างในช่วง 1,650 ถึงเพดานของช่วงเวลานั้น
 *    ของเดิมใช้ least(ฐาน, เพดาน) จึงหักต่ำกว่าที่ต้องส่งเมื่อค่าจ้างน้อยกว่า 1,650
 *    และเพดานมีตัวเลข 17500/20000/23000 เขียนค้างอยู่ในตัวฟังก์ชัน
 *    ของใหม่: ตาราง public.ss_wage_bands เก็บช่วงวันที่ · ขั้นต่ำ · เพดาน
 *    ฟังก์ชันอ่านจากตารางเท่านั้น ไม่มีตัวเลขสำรองในโค้ด
 *
 * ช่วงเพดานที่ลงไว้ (ตามประกาศกระทรวงแรงงาน)
 *    ถึง 31 ธ.ค. 2568            ขั้นต่ำ 1,650 · เพดาน 15,000 (สมทบสูงสุด 750)
 *    1 ม.ค. 2569 – 31 ธ.ค. 2571  ขั้นต่ำ 1,650 · เพดาน 17,500 (สมทบสูงสุด 875)
 *    1 ม.ค. 2572 – 31 ธ.ค. 2574  ขั้นต่ำ 1,650 · เพดาน 20,000 (สมทบสูงสุด 1,000)
 *    1 ม.ค. 2575 เป็นต้นไป        ขั้นต่ำ 1,650 · เพดาน 23,000 (สมทบสูงสุด 1,150)
 *
 * ไม่แก้งวดที่ปิดไปแล้วย้อนหลัง — ยอดที่หักผิดไปรายงานแยก (tools/qa/r290/ss-audit.mjs)
 */

begin;

-- ═══ 1. คอมเมนต์ของใคร ═══════════════════════════════════════════
/* ธงบอกว่าแถวนี้เขียนเข้ามาทางฟังก์ชันของฝั่งลูกค้า (โทเคน) ไม่ใช่ฝั่งพนักงาน */
alter table public.review_comments
  add column if not exists by_client boolean not null default false;

/* แถวที่มีอยู่เดิมมาจาก review_comment_add ทั้งหมด เพราะ authenticated
   ไม่มีสิทธิ์ insert บนตารางนี้เลย (มีแต่ select, update) จึงติดธงให้ย้อนหลัง
   ไม่งั้นลูกค้าจะแก้คอมเมนต์ของตัวเองที่เขียนไว้ก่อนรอบนี้ไม่ได้ */
update public.review_comments set by_client = true where by_client = false;

create or replace function public.review_comment_add(p_token text, p_file uuid, p_author text, p_text text, p_t integer DEFAULT NULL::integer, p_frame text DEFAULT NULL::text, p_pin jsonb DEFAULT NULL::jsonb, p_page integer DEFAULT NULL::integer, p_attach jsonb DEFAULT NULL::jsonb, p_pass text DEFAULT '')
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_round uuid := public.review_live(p_token, p_pass);
  v_id    uuid;
begin
  if v_round is null then
    return jsonb_build_object('ok', false, 'reason', 'closed');
  end if;
  if not exists (select 1 from public.review_files f where f.id = p_file and f.round_id = v_round) then
    return jsonb_build_object('ok', false, 'reason', 'file_not_found');
  end if;
  if btrim(coalesce(p_text, '')) = '' then
    return jsonb_build_object('ok', false, 'reason', 'empty');
  end if;

  insert into public.review_comments (round_id, file_id, author, tx, t, frame, pin, page, attach, by_client)
  values (v_round, p_file, coalesce(p_author, ''), btrim(p_text), p_t, p_frame, p_pin, p_page, p_attach, true)
  returning id into v_id;
  return jsonb_build_object('ok', true, 'id', v_id);
end $function$;

create or replace function public.review_comment_del(p_token text, p_id uuid, p_pass text DEFAULT '')
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_round uuid := public.review_live(p_token, p_pass);
  v_mine  boolean;
begin
  if v_round is null then
    return jsonb_build_object('ok', false, 'reason', 'closed');
  end if;
  /* แยก "ไม่มีแถวนี้" กับ "มีแต่ไม่ใช่ของโทเคนนี้" ให้ชัด ไม่งั้นลบเงียบแล้วตอบ ok */
  select c.by_client into v_mine
    from public.review_comments c
   where c.id = p_id and c.round_id = v_round;
  if v_mine is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if not v_mine then
    return jsonb_build_object('ok', false, 'reason', 'not_yours');
  end if;
  delete from public.review_comments
   where id = p_id and round_id = v_round and by_client;
  return jsonb_build_object('ok', true);
end $function$;

create or replace function public.review_comment_edit(p_token text, p_id uuid, p_text text, p_pass text DEFAULT '')
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_round uuid := public.review_live(p_token, p_pass);
  v_mine  boolean;
begin
  if v_round is null then
    return jsonb_build_object('ok', false, 'reason', 'closed');
  end if;
  if btrim(coalesce(p_text, '')) = '' then
    return jsonb_build_object('ok', false, 'reason', 'empty');
  end if;

  select c.by_client into v_mine
    from public.review_comments c
   where c.id = p_id and c.round_id = v_round;
  if v_mine is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if not v_mine then
    return jsonb_build_object('ok', false, 'reason', 'not_yours');
  end if;

  /* ปักธงบอกทริกเกอร์ว่าเป็นลูกค้าแก้ข้อความของตัวเอง (ธงอยู่แค่ในธุรกรรมนี้) */
  perform set_config('maz.review_client', 'on', true);
  update public.review_comments set tx = btrim(p_text)
   where id = p_id and round_id = v_round and by_client;
  /* เก็บธงทันทีหลังใช้ จะได้ไม่ค้างไปถึงคำสั่งอื่นในธุรกรรมเดียวกัน */
  perform set_config('maz.review_client', '', true);
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  return jsonb_build_object('ok', true);
end $function$;

/* ธงนี้ฝั่งพนักงานแก้ไม่ได้ — ทริกเกอร์เดิมกันช่อง tx/author/file_id/at ไว้แล้ว
   เติม by_client เข้าไปในรายการช่องที่ห้ามแก้ */
create or replace function public.review_comment_keep() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if coalesce(current_setting('maz.review_client', true), '') <> 'on'
     and (new.tx is distinct from old.tx or new.author is distinct from old.author
          or new.file_id is distinct from old.file_id or new.at is distinct from old.at
          or new.by_client is distinct from old.by_client) then
    raise exception 'ข้อความของลูกค้าแก้ไม่ได้ แก้ได้เฉพาะสถานะว่าแก้แล้ว'
      using errcode = 'check_violation';
  end if;
  return new;
end $$;

-- ═══ 2. ปิดใบงานพร้อมกันหลายครั้ง ═════════════════════════════════
/* ยกมาทั้งก้อนจากรอบที่ 281 เปลี่ยนบรรทัดเดียว: ล็อกแถวใบงานก่อนอ่านสถานะ
   ของเดิมทุกคนอ่าน status = 'sent' พร้อมกันแล้วผ่านหมด */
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
  /* for update — คนที่สองรออยู่ตรงนี้ แล้วอ่านสถานะที่คนแรกเขียนเสร็จแล้ว */
  select * into v_t from public.project_tasks where id = p_task for update;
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

-- ═══ 3. ขั้นต่ำและเพดานประกันสังคมเก็บเป็นตาราง ════════════════════
create table if not exists public.ss_wage_bands (
  from_date    date primary key,
  to_date      date    not null,
  wage_floor   numeric not null,
  wage_ceiling numeric not null,
  note         text    not null default '',
  constraint ss_wage_bands_order  check (to_date >= from_date),
  constraint ss_wage_bands_amount check (wage_floor > 0 and wage_ceiling >= wage_floor)
);

comment on table public.ss_wage_bands is
  'ช่วงค่าจ้างที่ใช้คิดเงินสมทบประกันสังคม — ขั้นต่ำและเพดานตามช่วงวันที่ที่ประกาศมีผล';

insert into public.ss_wage_bands (from_date, to_date, wage_floor, wage_ceiling, note) values
  ('1900-01-01', '2025-12-31', 1650, 15000, 'ก่อน 1 ม.ค. 2569 — สมทบสูงสุด 750'),
  ('2026-01-01', '2028-12-31', 1650, 17500, '1 ม.ค. 2569 – 31 ธ.ค. 2571 — สมทบสูงสุด 875'),
  ('2029-01-01', '2031-12-31', 1650, 20000, '1 ม.ค. 2572 – 31 ธ.ค. 2574 — สมทบสูงสุด 1,000'),
  ('2032-01-01', '9999-12-31', 1650, 23000, '1 ม.ค. 2575 เป็นต้นไป — สมทบสูงสุด 1,150')
on conflict (from_date) do update
  set to_date = excluded.to_date,
      wage_floor = excluded.wage_floor,
      wage_ceiling = excluded.wage_ceiling,
      note = excluded.note;

alter table public.ss_wage_bands enable row level security;

/* ทุกคนที่ล็อกอินอ่านได้ (หน้าสลิปต้องบอกเพดานของงวดนั้น) แก้ได้เฉพาะงาน migration
   ไม่มีนโยบาย insert/update/delete = ไม่มีบทบาทไหนเขียนได้เลยผ่าน PostgREST */
drop policy if exists ss_wage_bands_read on public.ss_wage_bands;
create policy ss_wage_bands_read on public.ss_wage_bands
  for select to authenticated using (true);

revoke all on table public.ss_wage_bands from public;
grant select on table public.ss_wage_bands to authenticated;

/* ─── ฟังก์ชันอ่านจากตารางเท่านั้น ไม่มีตัวเลขสำรองในโค้ด ─── */
create or replace function public.ss_floor_on(p_date date)
returns numeric
language plpgsql stable security definer set search_path = '' as $$
declare v_out numeric;
begin
  select b.wage_floor into v_out from public.ss_wage_bands b
   where p_date between b.from_date and b.to_date
   order by b.from_date desc limit 1;
  if v_out is null then
    raise exception 'ไม่มีช่วงค่าจ้างประกันสังคมที่ครอบวันที่ %', p_date
      using errcode = 'no_data_found';
  end if;
  return v_out;
end $$;

create or replace function public.ss_ceiling_on(p_date date)
returns numeric
language plpgsql stable security definer set search_path = '' as $$
declare v_out numeric;
begin
  select b.wage_ceiling into v_out from public.ss_wage_bands b
   where p_date between b.from_date and b.to_date
   order by b.from_date desc limit 1;
  if v_out is null then
    raise exception 'ไม่มีช่วงค่าจ้างประกันสังคมที่ครอบวันที่ %', p_date
      using errcode = 'no_data_found';
  end if;
  return v_out;
end $$;

/* ฐานที่ใช้คิดเงินสมทบ — ไม่ต่ำกว่าขั้นต่ำ ไม่เกินเพดาน
   ไม่มีค่าจ้างในงวดนั้นเลย (ฐาน <= 0) ไม่ต้องส่งเงินสมทบ จึงไม่ดันขึ้นขั้นต่ำ */
create or replace function public.ss_base_on(p_date date, p_wage numeric)
returns numeric
language plpgsql stable security definer set search_path = '' as $$
begin
  if coalesce(p_wage, 0) <= 0 then
    return 0;
  end if;
  return least(greatest(p_wage, public.ss_floor_on(p_date)), public.ss_ceiling_on(p_date));
end $$;

create or replace function public.ss_amount_on(p_date date, p_wage numeric, p_rate numeric)
returns numeric
language plpgsql stable security definer set search_path = '' as $$
begin
  return round(public.ss_base_on(p_date, p_wage) * coalesce(p_rate, 0), 2);
end $$;

revoke all on function public.ss_floor_on(date) from public;
revoke all on function public.ss_ceiling_on(date) from public;
revoke all on function public.ss_base_on(date, numeric) from public;
revoke all on function public.ss_amount_on(date, numeric, numeric) from public;
grant execute on function public.ss_floor_on(date) to authenticated;
grant execute on function public.ss_ceiling_on(date) to authenticated;
grant execute on function public.ss_base_on(date, numeric) to authenticated;
grant execute on function public.ss_amount_on(date, numeric, numeric) to authenticated;

-- เงินเดือนทุกงวดคิดประกันสังคมผ่าน ss_amount_on
CREATE OR REPLACE FUNCTION public.payroll_lines(p_month text, p_commission jsonb DEFAULT '{}'::jsonb, p_absent jsonb DEFAULT '{}'::jsonb)
 RETURNS TABLE(employee_id uuid, emp_no text, name text, pos_key text, pay_group text, base numeric, ot numeric, com numeric, inc numeric, allow numeric, adj numeric, ss numeric, late_min integer, late numeric, absent_days numeric, absent numeric, unpaid_days numeric, unpaid numeric, gross numeric, reimb numeric, net numeric, days numeric, rate numeric)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  c_to    date := public.cycle_to(p_month);
  c_from  date := (public.cycle_to(p_month) - interval '1 month' + interval '1 day')::date;
  v_hours numeric := public.pay_hours_per_day();
  v_dpm   numeric := public.pay_num(array['rates', 'workDaysPerMonth'], 22);
  v_ssr   numeric := public.pay_num(array['rates', 'socialSecurity'], 5) / 100.0;
  v_late_fixed boolean := coalesce(public.pay_settings() #>> array['rates', 'lateMode'], '') = 'fixed';
  v_late_per   numeric := public.pay_num(array['rates', 'latePerMinute'], 0);
  v_com_sales  numeric := public.pay_num(array['rates', 'commission'], 5) / 100.0;
  v_today date := (now() at time zone 'Asia/Bangkok')::date;
begin
  /* ฝ่ายบุคคลเห็นทุกคน คนอื่นเห็นเฉพาะของตัวเอง — เงินเดือนเป็นเรื่องส่วนตัว */
  return query
  with emp as (
    select e.id, e.emp_no, trim(e.first_name || ' ' || e.last_name) as name,
           coalesce(nullif(e.pos_key, ''), e.position) as pos_key,
           e.emp_type, e.started_at, e.left_at,
           (e.emp_type = 'probat') as daily
      from public.employees e
     where e.emp_type <> 'intern'
       and e.started_at <= c_to
       and (e.left_at is null or e.left_at >= c_from)
       and (e.id = public.my_employee_id() or public.has_role('hr') or public.has_role('ceo'))
  ),
  /* เงินเดือนตามสัญญา ณ วันสุดท้ายของรอบ — ขึ้นเงินกลางรอบไม่ย้อนหลัง */
  sal as (
    select e.id,
           coalesce((select s.salary from public.salary_steps s
                      where s.employee_id = e.id and s.effective <= c_to
                      order by s.effective desc, s.created_at desc limit 1), 0) as full
      from emp e
  ),
  /* วันที่อยู่จริงในรอบ — เข้าใหม่หรือลาออกกลางรอบจ่ายตามสัดส่วน */
  span as (
    select e.id,
           (c_to - c_from + 1) as total_days,
           greatest(0, least(coalesce(e.left_at, c_to), c_to)
                     - greatest(e.started_at, c_from) + 1) as in_days
      from emp e
  ),
  /* วันทำการที่คนนี้อยู่จริง และไม่เกินวันนี้ (ไม่จ่ายวันที่ยังไม่มาทำงาน) */
  wdays as (
    select e.id, count(*)::numeric as n
      from emp e
      join lateral public.workdays_in(c_from, c_to) d on true
     where d >= e.started_at
       and (e.left_at is null or d <= e.left_at)
       and d <= least(c_to, v_today)
     group by e.id
  ),
  /* FIX-1: วันที่มาทำงานจริง (มีตอกบัตรเข้า) — คนจ่ายรายวันได้ค่าจ้างเฉพาะวันที่มา
     ตามคำตอบฝ่ายบุคคล "จ่ายเฉพาะวันที่มางานเท่านั้น" */
  att as (
    /* นับวันที่กดเข้างานจริง บวกวันที่ฝ่ายบุคคลยืนยันว่ามาทำงานจริง (เจ้าของเลือก 2 ธ.ค. 2569 · ATT-P25)
       นับเฉพาะวันทำการ — มาทำงานวันหยุดได้ค่าล่วงเวลาอย่างเดียว ไม่ได้ค่าแรงรายวันอีกต่อ
       (ฝ่ายบุคคลตอบ 19 พ.ย. 2569 "ทำวันหยุดได้แค่ ot") */
    select e.id as id,
           public.worked_days_of(
             e.id,
             greatest(c_from, e.started_at),
             least(c_to, v_today, coalesce(e.left_at, c_to))
           ) as n
      from emp e
  ),
  /* ลาไม่เต็มวัน (ลาเป็นชั่วโมง/ครึ่งวัน) — หักเป็นสัดส่วนของวัน (ข้อ 3.1)
     หักได้เฉพาะวันที่นับเป็นวันทำงานของคนนี้จริง คือเป็นวันทำการ อยู่ในช่วงที่ยังทำงานอยู่
     และมีตอกบัตรเข้าในวันนั้น ไม่งั้นจะหักซ้ำวันที่ไม่ได้ค่าจ้างอยู่แล้ว */
  lvp as (
    select l.employee_id as id, sum(l.days) as days
      from public.leave_requests l
      join emp e on e.id = l.employee_id
     where l.status = 'approved' and l.days < 1
       and l.from_date between greatest(c_from, e.started_at)
                           and least(c_to, v_today, coalesce(e.left_at, c_to))
       and exists (select 1 from public.workdays_in(c_from, c_to) w where w = l.from_date)
       and exists (select 1 from public.punches p
                    where p.employee_id = l.employee_id and p.type = 'in'
                      and p.work_date = l.from_date)
     group by l.employee_id
  ),
  /* วันลาที่อนุมัติแล้วในรอบ แยกวันที่ไม่ได้ค่าจ้าง */
  lv as (
    select l.employee_id as id,
           coalesce(sum(l.days), 0) as days,
           coalesce(sum(l.days) filter (where t.paid = false), 0) as unpaid
      from public.leave_requests l
      join public.leave_types t on t.code = l.leave_type
     where l.status = 'approved'
       and l.from_date between c_from and c_to
     group by l.employee_id
  ),
  /* วันลาที่อนุมัติไปเกินสิทธิ์ในรอบนี้ — นับเป็นขาดงาน หักจากเงินเดือน (SRS 1.5)
     ส่วนที่ไม่เกินสิทธิ์ยังเป็นลาปกติ ไม่หักอะไร */
  lvover as (
    select o.employee_id as id, o.days
      from public.leave_over_in(c_from, c_to) o
  ),
  /* ค่าล่วงเวลา — คิดทีละใบ เพราะอัตราขึ้นกับประเภทของวันนั้น */
  ot_sum as (
    select o.employee_id as id,
           coalesce(sum(
             coalesce(o.approved_hours, o.hours) *
             case public.ot_kind_of(o.work_date)
               when 'public'  then public.pay_num(array['rates', 'otPublic'], 3)
               when 'holiday' then public.pay_num(array['rates', 'otHoliday'], 2)
               else public.pay_num(array['rates', 'otAfterWork'], 1.5)
             end
           ), 0) as weighted
      from public.ot_requests o
     where o.status = 'approved'
       and o.work_date between c_from and c_to
     group by o.employee_id
  ),
  /* มาสายกี่นาที — นับจากการตอกบัตรจริง ชุดเดียวกับที่หน้าสรุปเวลาใช้ */
  late_sum as (
    select t.employee_id as id, t.late_min
      from public.timesheet(p_month) t
  ),
  /* เงินเพิ่มและรายการปรับที่ฝ่ายบุคคลกรอก */
  ex as (
    select x.employee_id as id, x.incentive, x.allowance
      from public.pay_extras x where x.month = p_month
  ),
  adjs as (
    select a.employee_id as id, coalesce(sum(a.amount), 0) as amount
      from public.pay_adjusts a where a.month = p_month
     group by a.employee_id
  ),
  /* ใบเบิกที่จ่ายคืนในรอบนี้ — จ่ายแล้วนับรอบที่จ่าย ยังไม่จ่ายนับเมื่ออนุมัติไม่เกินวันตัดรอบ */
  rb as (
    select c.employee_id as id,
           coalesce(sum(
             coalesce((select sum(f.km * public.pay_num(array['rates', 'fuelPerKm'], 4))
                         from public.expense_fuel_rows f where f.claim_id = c.id), 0)
             + coalesce((select sum(o2.amount)
                         from public.expense_other_rows o2 where o2.claim_id = c.id), 0)
           ), 0) as total
      from public.expense_claims c
     where c.status = 'approved'
       and (case when c.paid_in is not null then c.paid_in = p_month
                 else (c.decided_at at time zone 'Asia/Bangkok')::date <= c_to end)
     group by c.employee_id
  ),
  /* ค่าคอมที่ผู้จัดการทั่วไปอนุมัติแล้ว จ่ายในงวดนี้ (รอบที่ 238) */
  appr as (
    select cm.employee_id as id, sum(cm.amount) as amount
      from public.commissions cm
     where cm.status = 'approved' and cm.pay_month = p_month
     group by cm.employee_id
  )
  select
    e.id, e.emp_no, e.name, e.pos_key,
    case when e.daily then 'day' else 'month' end as pay_group,
    calc.base, calc.ot, calc.com, calc.inc, calc.allow, calc.adj, calc.ss,
    calc.late_min, calc.late, calc.absent_days, calc.absent,
    calc.unpaid_days, calc.unpaid, calc.gross, calc.reimb, calc.net,
    calc.worked, calc.day_rate
  from emp e
  join sal  on sal.id = e.id
  join span on span.id = e.id
  left join wdays    on wdays.id = e.id
  left join att      on att.id = e.id
  left join lvp      on lvp.id = e.id
  left join lv       on lv.id = e.id
  left join lvover   on lvover.id = e.id
  left join ot_sum   on ot_sum.id = e.id
  left join late_sum on late_sum.id = e.id
  left join ex       on ex.id = e.id
  left join adjs     on adjs.id = e.id
  left join rb       on rb.id = e.id
  left join appr     on appr.id = e.id
  cross join lateral (
    select
      round(case when e.daily then greatest(0, coalesce(att.n, 0) - coalesce(lvp.days, 0))
                 else coalesce(wdays.n, 0) - coalesce(lv.days, 0) end, 2) as worked,
      round(sal.full / nullif(v_dpm, 0), 2) as day_rate,
      sal.full / 30.0 as per_day,
      sal.full / 30.0 / nullif(v_hours, 0) as per_hour
  ) b
  cross join lateral (
    select
      /* ฐาน: รายวันจ่ายตามวันที่มาจริง · รายเดือนจ่ายตามสัดส่วนวันที่อยู่ในรอบ */
      round(case when e.daily then b.day_rate * b.worked
                 else sal.full * span.in_days / nullif(span.total_days, 0) end, 2) as base,
      round(coalesce(ot_sum.weighted, 0) * b.per_hour, 2) as ot,
      /* ค่าคอมในสลิปมาจากรายการที่ GM อนุมัติเท่านั้น (เจ้าของสั่ง 4 ธ.ค. 2569)
         ของเดิมถ้างวดนั้นไม่มีรายการอนุมัติเลย จะถอยไปคิดจากฐานที่หน้าจอส่งมา
         ใบที่ถูกปฏิเสธจึงยังได้เงิน - ไม่มีรายการอนุมัติ = ศูนย์ */
      coalesce(appr.amount, 0) as com,
      coalesce(ex.incentive, 0) as inc,
      coalesce(ex.allowance, 0) as allow,
      coalesce(adjs.amount, 0) as adj,
      coalesce(late_sum.late_min, 0) as late_min,
      coalesce(rb.total, 0) as reimb,
      /* ขาดงานและลาไม่รับค่าจ้าง — คนจ่ายรายวันไม่ต้องหักซ้ำ จ่ายตามวันที่มาอยู่แล้ว */
      /* ขาดงานที่ฝ่ายบุคคลตรวจเจอ + วันลาที่อนุมัติเกินสิทธิ์ (SRS 1.5)
         วันที่มีใบลาอนุมัติแล้วไม่เคยถูกตั้งเป็นขาดงานในตัวตรวจเวลา จึงไม่นับซ้ำกัน
         คนจ่ายรายวันไม่ต้องหัก เพราะจ่ายเฉพาะวันที่มาตอกบัตรอยู่แล้ว */
      case when e.daily then 0
           else coalesce((p_absent ->> e.id::text)::numeric, 0) + coalesce(lvover.days, 0) end as absent_days,
      case when e.daily then 0 else coalesce(lv.unpaid, 0) end as unpaid_days
  ) m
  cross join lateral (
    select
      m.base, m.ot, m.com, m.inc, m.allow, m.adj, m.late_min, m.reimb,
      m.absent_days, m.unpaid_days, b.worked, b.day_rate,
      /* ประกันสังคมคิดจากเงินเดือนฐาน ไม่รวมค่าล่วงเวลา และไม่เกินเพดานของปีนั้น (BR-04) */
      public.ss_amount_on(c_to, m.base, v_ssr) as ss,
      round(m.late_min * case when v_late_fixed then v_late_per
                              /* FIX-3: มาสายคิดจากค่าแรงต่อวัน = ฐาน / 22 ทั้งรายวันและรายเดือน
                                 ตามตัวอย่างฝ่ายบุคคล (15,000 → 681.82 บาท/วัน) */
                              else b.day_rate / nullif(v_hours, 0) / 60.0 end, 2) as late,
      round(m.absent_days * (case when e.daily then b.day_rate else b.per_day end), 2) as absent,
      round(m.unpaid_days * (case when e.daily then b.day_rate else b.per_day end), 2) as unpaid,
      round(m.base + m.ot + m.com + m.inc + m.allow + m.adj, 2) as gross
  ) calc0
  cross join lateral (
    select calc0.*,
           round(calc0.gross - calc0.ss - calc0.late - calc0.absent - calc0.unpaid + calc0.reimb, 2) as net
  ) calc
  order by e.emp_no;
end $function$
;
commit;
