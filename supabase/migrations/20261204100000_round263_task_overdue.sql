/*
 * งานเลยกำหนด — เตือนเข้ากลุ่ม LINE วันละครั้ง (รอบที่ 263)
 *
 * ทีมสรุป 4 ธ.ค. 2569 (พี่อ้อ) ว่างานที่เลยกำหนดให้แท็กคนที่เกี่ยวข้อง รวมเฮียกับ GM
 * กระดิ่งในแอปมีรายการนี้อยู่แล้ว แต่คิดจากฝั่งหน้าจอ ไม่มีใครเตือนถ้าไม่มีคนเปิดเว็บ
 * จึงต้องมีฝั่งเซิร์ฟเวอร์เดินเองเหมือนนาฬิกาเตือนตอกบัตร (punch_tick)
 *
 * เกณฑ์เดียวกับกระดิ่ง (notifications.ts)
 *   งานที่ยังไม่เสร็จและยังไม่ได้ส่งให้ตรวจ (ส่งแล้วลูกบอลอยู่ที่ PM)
 *   โปรเจคที่ไม่ได้ยกเลิก — โปรเจคปิดแล้วแต่งานยังค้างก็ยังเป็นงานของใครสักคน
 *   เลยวันกำหนดส่งแล้ว
 *
 * เตือนวันละครั้งต่อหนึ่งงาน ไม่ใช่ทุกชั่วโมง ไม่งั้นกลุ่มจะรกจนไม่มีใครอ่าน
 */

-- ─── เตือนไปแล้ววันไหนบ้าง ──────────────────────────────────────
create table if not exists public.task_due_sent (
  task_id uuid not null references public.project_tasks(id) on delete cascade,
  on_day  date not null,
  sent_at timestamptz not null default now(),
  primary key (task_id, on_day)
);

comment on table public.task_due_sent is
  'กันเตือนงานเลยกำหนดซ้ำในวันเดียวกัน (รอบที่ 263)';

-- ─── งานที่เลยกำหนดและยังไม่ได้เตือนวันนี้ ───────────────────────
create or replace function public.task_overdue()
 returns table(task_id uuid, pj text, customer text, task_name text, due date, over_days int, whos text[])
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  select t.id,
         coalesce(p.pj, ''),
         coalesce(nullif(p.cus, ''), ''),
         coalesce(t.name, ''),
         t.due,
         ((now() at time zone 'Asia/Bangkok')::date - t.due)::int,
         coalesce(t.whos, array[]::text[])
    from public.project_tasks t
    join public.projects p on p.id = t.project_id
   where t.status not in ('done', 'sent')
     and coalesce(p.status, '') <> 'cancelled'
     and t.due is not null
     and t.due < (now() at time zone 'Asia/Bangkok')::date
     and not exists (
       select 1 from public.task_due_sent s
        where s.task_id = t.id
          and s.on_day = (now() at time zone 'Asia/Bangkok')::date)
   order by t.due
$function$;

/* ลงบันทึกว่าเตือนงานพวกนี้ไปแล้ววันนี้ */
create or replace function public.task_due_done(p_tasks uuid[])
 returns int
 language sql
 security definer
 set search_path to ''
as $function$
  with up as (
    insert into public.task_due_sent (task_id, on_day)
    select x, (now() at time zone 'Asia/Bangkok')::date from unnest(p_tasks) x
    on conflict do nothing
    returning 1
  )
  select count(*)::int from up
$function$;

/* อ่านและเขียนได้เฉพาะฝั่งเซิร์ฟเวอร์ — เป็นงานของทั้งบริษัท ไม่ใช่ของคนที่ล็อกอิน */
revoke all on function public.task_overdue() from public, anon, authenticated;
revoke all on function public.task_due_done(uuid[]) from public, anon, authenticated;
grant execute on function public.task_overdue() to service_role;
grant execute on function public.task_due_done(uuid[]) to service_role;

alter table public.task_due_sent enable row level security;
/* ไม่มีกติกาให้ใคร = เบราว์เซอร์อ่านไม่ได้เลย ฝั่งเซิร์ฟเวอร์ใช้กุญแจที่ข้าม RLS */

-- ─── นาฬิกาของฐานข้อมูล ────────────────────────────────────────
create or replace function public.task_due_tick()
 returns void
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare v_cfg public.hook_config;
begin
  /* ไม่มีงานเลยกำหนด ก็ไม่ต้องรบกวนเว็บ (เกณฑ์เดียวกับ punch_tick) */
  if not exists (select 1 from public.task_overdue()) then
    return;
  end if;
  select * into v_cfg from public.hook_config where id;
  if v_cfg.url = '' or v_cfg.secret = '' then
    return;
  end if;
  perform net.http_post(
    url     := v_cfg.url,
    body    := jsonb_build_object('kind', 'task_due'),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-maz-hook', v_cfg.secret),
    timeout_milliseconds := 10000
  );
end $function$;

revoke all on function public.task_due_tick() from public, anon, authenticated;
grant execute on function public.task_due_tick() to service_role;

comment on function public.task_due_tick() is
  'นาฬิกาเตือนงานเลยกำหนด — เรียกวันละครั้งตอนเช้า (รอบที่ 263)';

/* 09:30 ตามเวลาไทย = 02:30 UTC — เช้าพอให้แก้ทัน และไม่เตือนกลางดึก */
select cron.unschedule('task-overdue') where exists (select 1 from cron.job where jobname = 'task-overdue');
select cron.schedule('task-overdue', '30 2 * * *', 'select public.task_due_tick()');
