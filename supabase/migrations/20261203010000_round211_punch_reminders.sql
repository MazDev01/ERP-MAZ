/* ═══════════════════════════════════════════════════════════════════
   รอบที่ 211 · เตือนลงเวลาถึงเครื่องจริง

   รายงานปัญหา ERP MAZ ข้อ ATT-P20 — เจ้าของสั่ง 2 ธ.ค. 2569 ว่า
   "ทำระบบเตือนจริง" ไม่ใช่เอาข้อความออก

   หน้าจอเขียนว่า "ระบบจะเตือนเวลา 08:50 น." มานานแล้วแต่ไม่มีตัวส่ง
   ที่ส่งถึงเครื่องได้จริงมีแค่ใบลา โอที และใบเบิก

   ที่นี่เพิ่มฝั่งฐานข้อมูล:
     punch_due()   — ใครถึงเวลาเตือนอะไรแล้ว (อ่านกะของวันนั้น ใบลา
                      บัตรตอก และค่าการแจ้งเตือนรายคน)
     punch_claim() — จองสิทธิ์ส่งของคู่ (คน, วัน, เรื่อง) กันส่งซ้ำ
     punch_tick()  — pg_cron เรียกทุกนาที มีคนถึงคิวจึงยิงไปที่เว็บ
   ตัวส่งจริงอยู่ที่ /api/push/hook (kind = punch_tick)
   ═══════════════════════════════════════════════════════════════════ */

-- ─── จองสิทธิ์ส่ง กันเตือนซ้ำรอบเดียวกัน ──────────────────────────
create table if not exists public.punch_sent (
  employee_id uuid not null references public.employees(id) on delete cascade,
  on_date     date not null,
  /* checkin · checkin2 · checkin3 (เตือนซ้ำ) · checkout · forgot */
  kind        text not null,
  sent_at     timestamptz not null default now(),
  primary key (employee_id, on_date, kind)
);

alter table public.punch_sent enable row level security;
revoke all on public.punch_sent from public, anon, authenticated;
/* ไม่มีนโยบาย = ผู้ใช้ทั่วไปแตะไม่ได้ ตารางนี้เป็นของระบบ */

-- ─── ใครถึงเวลาเตือนอะไรแล้ว ─────────────────────────────────────
/* p_now มีไว้ทดสอบเวลาอื่นได้ด้วย — ของจริงเรียกโดยไม่ส่งพารามิเตอร์ */
create or replace function public.punch_due(p_now timestamptz default now())
returns table(employee_id uuid, kind text, start_min integer, end_min integer,
              forgot_h numeric, silent boolean)
language sql stable security definer set search_path = '' as $function$
  with s as (select data->'schedule' sc from public.system_settings limit 1),
  now_th as (
    select (p_now at time zone 'Asia/Bangkok')::date as d,
           (extract(hour from p_now at time zone 'Asia/Bangkok') * 60
            + extract(minute from p_now at time zone 'Asia/Bangkok'))::int as now_min
  ),
  /* เตือนเฉพาะคนที่เปิดรับแจ้งเตือนและมีเครื่องลงทะเบียนไว้ */
  who as (
    select e.id, e.position,
           coalesce((n.data->>'on')::boolean, true) as on_sw,
           coalesce((n.data->>'leadIn')::int, 10) as lead_in,
           coalesce((n.data->>'leadOut')::int, 0) as lead_out,
           coalesce((n.data->>'repeat')::int, 5) as rep,
           coalesce((n.data->>'quietLunch')::boolean, true) as quiet,
           coalesce((n.data->'channels'->'checkin'->>'popup')::boolean, true) as ch_in,
           coalesce((n.data->'channels'->'checkout'->>'popup')::boolean, true) as ch_out,
           coalesce((n.data->'channels'->'forgot'->>'popup')::boolean, true) as ch_forgot
      from public.employees e
      left join public.notify_settings n on n.employee_id = e.id
     where e.status = 'active'
       and exists (select 1 from public.push_devices pd where pd.employee_id = e.id)
  ),
  /* กะของวันนี้ + ใบลาที่อนุมัติแล้วของวันนี้ (ลาคาบเวลาเข้า/เลิก กะขยับตาม) */
  shift as (
    select w.*, t.d, t.now_min, h.start_min as sh_start, h.end_min as sh_end,
           h.lunch_from, h.lunch_to,
           coalesce((select (s.sc->>'forgotPunchOutAfterHours')::numeric from s), 3) as forgot_h,
           (select min(l.start_min) from public.leave_requests l
             where l.employee_id = w.id and l.status = 'approved'
               and t.d between l.from_date and l.to_date) as lv_from,
           (select max(l.end_min) from public.leave_requests l
             where l.employee_id = w.id and l.status = 'approved'
               and t.d between l.from_date and l.to_date) as lv_to,
           exists (select 1 from public.leave_requests l
                    where l.employee_id = w.id and l.status = 'approved'
                      and t.d between l.from_date and l.to_date
                      and coalesce(l.half, '') = '' and coalesce(l.start_min, 0) = 0) as lv_full
      from who w, now_th t
      cross join lateral public.hours_on(w.position, t.d) h
     where w.on_sw
       /* เสาร์-อาทิตย์และวันหยุดบริษัทไม่เตือน */
       and exists (select 1 from public.workdays_in(t.d, t.d) x where x = t.d)
  ),
  plan as (
    select f.id, f.d, f.now_min, f.rep, f.quiet, f.lunch_from, f.lunch_to, f.forgot_h,
           f.ch_in, f.ch_out, f.ch_forgot, f.lead_in, f.lead_out,
           /* ลาครึ่งเช้า → เข้างานหลังพัก · ลาครึ่งบ่าย → เลิกก่อนพัก */
           case when f.lv_from is not null and f.lv_from <= f.sh_start and f.lv_to > f.sh_start
                then f.lunch_to else f.sh_start end as in_min,
           case when f.lv_to is not null and f.lv_to >= f.sh_end and f.lv_from < f.sh_end
                then f.lunch_from else f.sh_end end as out_min,
           /* ตอกเข้าใบล่าสุดของวันนี้ และมีใบออกตามหลังหรือยัง */
           (select max(p.at) from public.punches p
             where p.employee_id = f.id and p.work_date = f.d and p.type = 'in') as last_in,
           (select max(p.at) from public.punches p
             where p.employee_id = f.id and p.work_date = f.d and p.type = 'out') as last_out
      from shift f
     where not f.lv_full
  ),
  item as (
    /* ยังไม่กดเข้างาน — เตือนก่อนเวลาเข้างานตามที่ตั้งไว้ แล้วเตือนซ้ำได้อีกสองครั้ง */
    select p.*, 'checkin'::text as kind, (p.in_min - p.lead_in) as due
      from plan p where p.ch_in and p.last_in is null
    union all
    select p.*, 'checkin2'::text, (p.in_min - p.lead_in + p.rep)
      from plan p where p.ch_in and p.last_in is null and p.rep > 0
    union all
    select p.*, 'checkin3'::text, (p.in_min - p.lead_in + p.rep * 2)
      from plan p where p.ch_in and p.last_in is null and p.rep > 0
    union all
    /* เข้างานแล้วยังไม่ออก — เตือนตอนครบเวลาเลิกงาน */
    select p.*, 'checkout'::text, (p.out_min - p.lead_out)
      from plan p
     where p.ch_out and p.last_in is not null and (p.last_out is null or p.last_out < p.last_in)
    union all
    /* เลยเลิกงานไปแล้วหลายชั่วโมงยังไม่ออก — น่าจะลืม */
    select p.*, 'forgot'::text, (p.out_min + (p.forgot_h * 60)::int)
      from plan p
     where p.ch_forgot and p.last_in is not null and (p.last_out is null or p.last_out < p.last_in)
  )
  select i.id, i.kind, i.in_min, i.out_min, i.forgot_h,
         /* ช่วงพักกลางวันเตือนแบบเงียบ ถ้าเจ้าตัวตั้งไว้ */
         (i.quiet and i.due >= i.lunch_from and i.due < i.lunch_to)
    from item i
   where i.due <= i.now_min
     /* เลยเวลาเตือนมานานแล้วไม่ต้องตามจี้ทั้งวัน — เตือนในช่วงหนึ่งชั่วโมงครึ่งแรกพอ */
     and i.due > i.now_min - 90
     and not exists (
       select 1 from public.punch_sent ps
        where ps.employee_id = i.id and ps.on_date = i.d and ps.kind = i.kind)
$function$;

comment on function public.punch_due(timestamptz) is
  'ใครถึงเวลาเตือนลงเวลาอะไรแล้ว — อ่านกะของวันนั้น ใบลา บัตรตอก และค่าการแจ้งเตือนรายคน (รอบที่ 211)';

-- ─── จองสิทธิ์ส่ง ────────────────────────────────────────────────
create or replace function public.punch_claim(p_emp uuid, p_date date, p_kind text)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  insert into public.punch_sent (employee_id, on_date, kind) values (p_emp, p_date, p_kind);
  return true;
exception when unique_violation then
  return false;
end $$;

comment on function public.punch_claim(uuid, date, text) is
  'จองสิทธิ์ส่งเตือนลงเวลาของคู่ (คน, วัน, เรื่อง) — จองได้แปลว่ายังไม่มีใครส่ง (รอบที่ 211)';

-- ─── pg_cron เรียกทุกนาที ────────────────────────────────────────
create or replace function public.punch_tick() returns void
language plpgsql security definer set search_path = '' as $$
declare v_cfg public.hook_config;
begin
  /* ไม่มีใครถึงคิว ก็ไม่ต้องรบกวนเว็บ */
  if not exists (select 1 from public.punch_due()) then
    return;
  end if;
  select * into v_cfg from public.hook_config where id;
  if v_cfg.url = '' or v_cfg.secret = '' then
    return;
  end if;
  /* pg_net อยู่ที่สกีมา net (เหมือน push_fire) — extensions.net.* เป็นการอ้างข้ามฐานข้อมูล */
  perform net.http_post(
    url     := v_cfg.url,
    body    := jsonb_build_object('kind', 'punch_tick'),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-maz-hook', v_cfg.secret),
    timeout_milliseconds := 10000
  );
end $$;

comment on function public.punch_tick() is
  'นาฬิกาเตือนลงเวลา — มีคนถึงคิวจึงยิงไปที่ /api/push/hook (รอบที่ 211)';

/* เก็บประวัติการจองไว้ 60 วันพอ ไม่ต้องให้ตารางโตไปเรื่อย */
create or replace function public.punch_sent_sweep() returns void
language sql security definer set search_path = '' as $$
  delete from public.punch_sent where on_date < (now() at time zone 'Asia/Bangkok')::date - 60;
$$;
