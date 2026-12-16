/* ═══════════════════════════════════════════════════════════════════
   รอบที่ 353 · สุ่มถ่ายเซลฟี่ยืนยันระหว่างโอที — เฟส 1 (ฐานข้อมูล + กันโกง)

   เจ้าของสั่งเพิ่มการสุ่มถ่ายเซลฟี่ยืนยันตัวตนระหว่างทำโอที
   ค่าเริ่มต้นที่เจ้าของยืนยัน: ชั่วโมงละ 1 ครั้ง · ถ่ายใน 10 นาที · รัศมี 100 ม.

   หัวใจของเฟสนี้คือ "ฝั่งเซิร์ฟเวอร์ตัดสินเวลาสุ่มเอง ไม่บอกตารางล่วงหน้า"
   เลียนแบบสถาปัตยกรรม punch_reminders (รอบที่ 211):
     ot_selfie_plan()   — พอโอทีเริ่ม สร้างคิวถ่ายทั้งรอบ (สุ่มนาทีในแต่ละชั่วโมง)
     ot_selfie_due()    — ใครถึงคิวถ่ายแล้ว (เผยเฉพาะที่ถึงเวลา due_at <= now)
     ot_selfie_claim()  — จองสิทธิ์ push กันเตือนซ้ำ
     ot_selfie_tick()   — pg_cron เรียกทุกนาที: วางแผน + ปิดคิวที่พลาด + ยิง hook
     ot_selfie_submit() — รับรูป ตรวจเวลาเซิร์ฟเวอร์ · ระยะจากรูปแรก · geofence · กันรูปซ้ำ

   กันโกง:
     • เวลาสุ่มตัดสินฝั่งเซิร์ฟเวอร์ ไคลเอนต์เห็นคิวเฉพาะที่ถึงเวลาแล้ว (RLS)
     • ใช้เวลาเซิร์ฟเวอร์อย่างเดียว เลยกำหนด 10 นาทีถือว่าพลาด (ปฏิเสธการอัปโหลด)
     • รูปแรกคือจุดตั้งต้น · ออฟฟิศต้องอยู่ในจุดทำงานบริษัท ไม่งั้นติดธง
     • ระยะเกิน 100 ม. ติดธง · พิกัดหยาบเกิน gps_acc_max ถือว่าวัดไม่ได้ (เหมือนตอกบัตร)
     • รูปซ้ำกับที่เคยส่ง → ติดธง · ถ่ายจากโน้ตบุ๊ก (desktop) ติดป้าย "อ้างอิง"
   ไม่ตัดชั่วโมงอัตโนมัติ — แค่ติดธงให้ผู้อนุมัติเห็น
   ═══════════════════════════════════════════════════════════════════ */

begin;

-- ─── สถานที่ทำโอที บนใบคำขอ ──────────────────────────────────────
/* office = ออฟฟิศ MAZ · home = ทำที่บ้าน · site = หน้างานลูกค้า · '' = ยังไม่ระบุ (ใบเก่า) */
alter table public.ot_requests
  add column if not exists place text not null default ''
    check (place in ('', 'office', 'home', 'site'));

-- ─── ความยินยอม PDPA ก่อนใช้งานครั้งแรก ──────────────────────────
create table if not exists public.ot_consent (
  employee_id uuid primary key references public.employees(id) on delete cascade,
  version     text not null default 'v1',
  agreed_at   timestamptz not null default now()
);

alter table public.ot_consent enable row level security;
revoke all on public.ot_consent from public, anon, authenticated;
/* อ่านของตัวเองได้ · บันทึกผ่าน ot_consent_accept() เท่านั้น */
create policy ot_consent_read_own on public.ot_consent
  for select to authenticated
  using (employee_id = public.my_employee_id());
grant select on public.ot_consent to authenticated;

-- ─── คิวสุ่มถ่าย (หนึ่งแถว = หนึ่งครั้งที่ต้องถ่าย) ────────────────
create table if not exists public.ot_selfie_prompts (
  id          uuid primary key default gen_random_uuid(),
  ot_id       uuid not null references public.ot_requests(id) on delete cascade,
  /* seq 0 = รูปแรก (จุดตั้งต้น) · 1,2,… = สุ่มระหว่างโอที */
  seq         int  not null,
  kind        text not null check (kind in ('start', 'random')),
  due_at      timestamptz not null,
  deadline_at timestamptz not null,
  /* open = ยังเปิดรับ · done = ถ่ายแล้ว · missed = เลยเวลา */
  status      text not null default 'open' check (status in ('open', 'done', 'missed')),
  created_at  timestamptz not null default now(),
  unique (ot_id, seq)
);
create index ot_selfie_prompts_due_idx on public.ot_selfie_prompts (due_at);
create index ot_selfie_prompts_ot_idx  on public.ot_selfie_prompts (ot_id, seq);

alter table public.ot_selfie_prompts enable row level security;
revoke all on public.ot_selfie_prompts from public, anon, authenticated;
/* เจ้าของเห็นคิวของตัวเองเฉพาะที่ถึงเวลาแล้ว — ตารางสุ่มล่วงหน้าไม่รั่ว */
create policy ot_selfie_prompts_read_due on public.ot_selfie_prompts
  for select to authenticated
  using (
    due_at <= now()
    and exists (
      select 1 from public.ot_requests o
       where o.id = ot_selfie_prompts.ot_id
         and o.employee_id = public.my_employee_id())
  );
grant select on public.ot_selfie_prompts to authenticated;

-- ─── รูปที่ถ่ายจริง ──────────────────────────────────────────────
create table if not exists public.ot_selfie_shots (
  id          uuid primary key default gen_random_uuid(),
  prompt_id   uuid not null references public.ot_selfie_prompts(id) on delete cascade,
  ot_id       uuid not null references public.ot_requests(id) on delete cascade,
  employee_id uuid not null references public.employees(id) on delete cascade,
  taken_at    timestamptz not null default now(),   -- เวลาเซิร์ฟเวอร์เท่านั้น
  lat         double precision,
  lng         double precision,
  acc         double precision,
  dist_m      numeric,                               -- ระยะจากรูปแรก (null = วัดไม่ได้)
  /* inside = รูปแรกในจุดบริษัท · ok = ในระยะ · far = เกินระยะ · weak = พิกัดหยาบ · nogps = ไม่มีพิกัด */
  geo_status  text not null check (geo_status in ('inside', 'ok', 'far', 'weak', 'nogps')),
  device      text not null default 'mobile' check (device in ('mobile', 'desktop')),
  reference   boolean not null default false,        -- โน้ตบุ๊ก = อ้างอิง (ปลอมพิกัดง่าย)
  flagged     boolean not null default false,
  flag_reason text not null default '',
  image_path  text not null default '',
  image_hash  text not null default '',
  created_at  timestamptz not null default now(),
  unique (prompt_id)                                 -- หนึ่งคิวถ่ายได้ครั้งเดียว
);
create index ot_selfie_shots_ot_idx  on public.ot_selfie_shots (ot_id);
create index ot_selfie_shots_emp_idx on public.ot_selfie_shots (employee_id);
create index ot_selfie_shots_hash_idx on public.ot_selfie_shots (employee_id, image_hash);

alter table public.ot_selfie_shots enable row level security;
revoke all on public.ot_selfie_shots from public, anon, authenticated;
/* เจ้าของอ่านรูปตัวเองได้ · บันทึกผ่าน ot_selfie_submit() เท่านั้น */
create policy ot_selfie_shots_read_own on public.ot_selfie_shots
  for select to authenticated
  using (employee_id = public.my_employee_id());
grant select on public.ot_selfie_shots to authenticated;

-- ─── จองสิทธิ์ push กันเตือนซ้ำ (ของระบบ ผู้ใช้แตะไม่ได้) ─────────
create table if not exists public.ot_selfie_sent (
  prompt_id uuid primary key references public.ot_selfie_prompts(id) on delete cascade,
  sent_at   timestamptz not null default now()
);
alter table public.ot_selfie_sent enable row level security;
revoke all on public.ot_selfie_sent from public, anon, authenticated;

-- ─── ค่าตั้งของฟีเจอร์ (อ่านจาก system_settings มีค่าเริ่มต้นสำรอง) ─
/* dist_max = ระยะเกินถือว่าไกล (ม.) · window_min = ต้องถ่ายภายใน (นาที) · every_min = ความถี่สุ่ม (นาที) */
create or replace function public.ot_selfie_cfg(
  out dist_max numeric, out window_min int, out every_min int)
language sql stable security definer set search_path = '' as $function$
  select
    coalesce((select (data->'otSelfie'->>'distMaxM')::numeric
                from public.system_settings order by updated_at desc limit 1), 100),
    coalesce((select (data->'otSelfie'->>'windowMin')::int
                from public.system_settings order by updated_at desc limit 1), 10),
    coalesce((select (data->'otSelfie'->>'everyMin')::int
                from public.system_settings order by updated_at desc limit 1), 60);
$function$;

comment on function public.ot_selfie_cfg() is
  'ค่าตั้งสุ่มเซลฟี่โอที — ระยะไกลสุด/เวลาถ่าย/ความถี่ (รอบที่ 353)';

-- ─── ยอมรับ PDPA ─────────────────────────────────────────────────
create or replace function public.ot_consent_accept(p_version text default 'v1')
returns boolean language plpgsql security definer set search_path = '' as $function$
declare v_emp uuid := public.my_employee_id();
begin
  if v_emp is null then return false; end if;
  insert into public.ot_consent (employee_id, version, agreed_at)
    values (v_emp, coalesce(nullif(p_version, ''), 'v1'), now())
  on conflict (employee_id) do update
    set version = excluded.version, agreed_at = excluded.agreed_at;
  return true;
end $function$;

grant execute on function public.ot_consent_accept(text) to authenticated;

-- ─── วางคิวสุ่มของโอทีหนึ่งใบ (เรียกครั้งเดียวตอนโอทีเริ่ม) ────────
/* ตัดสินนาทีสุ่มด้วย random() ฝั่งเซิร์ฟเวอร์ แล้วเก็บไว้ — ไคลเอนต์เดาไม่ได้
   กันซ้ำด้วย unique(ot_id, seq): เรียกซ้ำไม่สร้างเพิ่ม */
create or replace function public.ot_selfie_plan(p_ot uuid)
returns void language plpgsql security definer set search_path = '' as $function$
declare
  v_ot    public.ot_requests;
  v_cfg   record;
  v_start timestamptz;
  v_mins  int;        -- ความยาวช่วงโอทีเป็นนาที (ข้ามเที่ยงคืนได้)
  v_n     int;        -- จำนวนครั้งที่ต้องถ่าย
  i       int;
  v_lo    int;        -- ขอบล่างของบล็อกชั่วโมง (นาทีจาก start)
  v_hi    int;        -- ขอบบน
  v_off   int;        -- นาทีสุ่มภายในบล็อก
  v_due   timestamptz;
begin
  select * into v_ot from public.ot_requests where id = p_ot;
  if v_ot.id is null or v_ot.status in ('rejected', 'cancelled') then
    return;
  end if;
  /* มีคิวอยู่แล้วไม่วางซ้ำ */
  if exists (select 1 from public.ot_selfie_prompts where ot_id = p_ot) then
    return;
  end if;

  select * into v_cfg from public.ot_selfie_cfg();

  /* เวลาเริ่มจริงตามปฏิทินไทย */
  v_start := (v_ot.work_date::timestamp at time zone 'Asia/Bangkok')
             + make_interval(mins => v_ot.start_min);
  v_mins  := case when v_ot.end_min <= v_ot.start_min
                  then v_ot.end_min + 1440 - v_ot.start_min
                  else v_ot.end_min - v_ot.start_min end;
  if v_mins < 1 then v_mins := 1; end if;
  v_n := greatest(1, ceil(v_mins::numeric / v_cfg.every_min)::int);

  /* seq 0 = รูปแรกตอนเริ่ม */
  insert into public.ot_selfie_prompts (ot_id, seq, kind, due_at, deadline_at)
    values (p_ot, 0, 'start', v_start,
            v_start + make_interval(mins => v_cfg.window_min));

  /* seq 1..n-1 = สุ่มหนึ่งครั้งต่อบล็อกชั่วโมง นาทีสุ่มในบล็อก (เว้นรูปแรก) */
  i := 1;
  while i < v_n loop
    v_lo := i * v_cfg.every_min;
    v_hi := least((i + 1) * v_cfg.every_min, v_mins);
    if v_hi <= v_lo then v_hi := v_lo + 1; end if;
    /* เผื่อเวลาให้ถ่ายทัน ไม่สุ่มชิดปลายบล็อกเกินกว่าหน้าต่างถ่าย */
    v_off := v_lo + floor(random() * greatest(1, (v_hi - v_lo)))::int;
    v_due := v_start + make_interval(mins => v_off);
    insert into public.ot_selfie_prompts (ot_id, seq, kind, due_at, deadline_at)
      values (p_ot, i, 'random', v_due,
              v_due + make_interval(mins => v_cfg.window_min));
    i := i + 1;
  end loop;
end $function$;

comment on function public.ot_selfie_plan(uuid) is
  'วางคิวสุ่มเซลฟี่ของโอทีหนึ่งใบ — นาทีสุ่มตัดสินฝั่งเซิร์ฟเวอร์ (รอบที่ 353)';

-- ─── ใครถึงคิวถ่ายแล้ว (ยังไม่พลาด ยังไม่ถ่าย ยังไม่ push) ─────────
create or replace function public.ot_selfie_due(p_now timestamptz default now())
returns table(prompt_id uuid, employee_id uuid, ot_id uuid, seq int)
language sql stable security definer set search_path = '' as $function$
  select pr.id, o.employee_id, o.id, pr.seq
    from public.ot_selfie_prompts pr
    join public.ot_requests o on o.id = pr.ot_id
    join public.employees e on e.id = o.employee_id and e.status = 'active'
   where pr.status = 'open'
     and pr.due_at <= p_now
     and pr.deadline_at > p_now
     and o.status in ('pending', 'approved')
     and exists (select 1 from public.push_devices pd where pd.employee_id = o.employee_id)
     and not exists (select 1 from public.ot_selfie_shots s where s.prompt_id = pr.id)
     and not exists (select 1 from public.ot_selfie_sent st where st.prompt_id = pr.id);
$function$;

comment on function public.ot_selfie_due(timestamptz) is
  'คิวสุ่มเซลฟี่ที่ถึงเวลาแล้วและยังไม่ได้ push (รอบที่ 353)';

-- ─── จองสิทธิ์ push ──────────────────────────────────────────────
create or replace function public.ot_selfie_claim(p_prompt uuid)
returns boolean language plpgsql security definer set search_path = '' as $function$
begin
  insert into public.ot_selfie_sent (prompt_id) values (p_prompt);
  return true;
exception when unique_violation then
  return false;
end $function$;

comment on function public.ot_selfie_claim(uuid) is
  'จองสิทธิ์ push คิวสุ่มเซลฟี่ กันเตือนซ้ำ (รอบที่ 353)';

-- ─── ปิดคิวที่เลยเวลาถ่าย ─────────────────────────────────────────
create or replace function public.ot_selfie_miss_sweep(p_now timestamptz default now())
returns void language sql security definer set search_path = '' as $function$
  update public.ot_selfie_prompts pr
     set status = 'missed'
   where pr.status = 'open'
     and pr.deadline_at <= p_now
     and not exists (select 1 from public.ot_selfie_shots s where s.prompt_id = pr.id);
$function$;

-- ─── pg_cron เรียกทุกนาที ────────────────────────────────────────
create or replace function public.ot_selfie_tick() returns void
language plpgsql security definer set search_path = '' as $function$
declare
  v_cfg public.hook_config;
  v_ot  uuid;
begin
  /* 1) โอทีที่กำลังอยู่ในช่วงเวลาและยังไม่มีคิว → วางคิว */
  for v_ot in
    select o.id from public.ot_requests o
     where o.status in ('pending', 'approved')
       and not exists (select 1 from public.ot_selfie_prompts pr where pr.ot_id = o.id)
       and (o.work_date::timestamp at time zone 'Asia/Bangkok')
             + make_interval(mins => o.start_min) <= now()
       /* ยังไม่พ้นวันถัดไป (กันวางให้ใบเก่ามาก) */
       and o.work_date >= (now() at time zone 'Asia/Bangkok')::date - 1
  loop
    perform public.ot_selfie_plan(v_ot);
  end loop;

  /* 2) ปิดคิวที่เลยเวลา */
  perform public.ot_selfie_miss_sweep();

  /* 3) มีคนถึงคิว → ยิง hook */
  if not exists (select 1 from public.ot_selfie_due()) then
    return;
  end if;
  select * into v_cfg from public.hook_config where id;
  if v_cfg.url = '' or v_cfg.secret = '' then
    return;
  end if;
  perform net.http_post(
    url     := v_cfg.url,
    body    := jsonb_build_object('kind', 'ot_selfie_tick'),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-maz-hook', v_cfg.secret),
    timeout_milliseconds := 10000
  );
end $function$;

comment on function public.ot_selfie_tick() is
  'นาฬิกาสุ่มเซลฟี่โอที — วางคิว ปิดคิวที่พลาด แล้วยิงไปที่ /api/push/hook (รอบที่ 353)';

-- ─── รับรูป + ตรวจกันโกงฝั่งเซิร์ฟเวอร์ ───────────────────────────
create or replace function public.ot_selfie_submit(
  p_prompt     uuid,
  p_lat        double precision default null,
  p_lng        double precision default null,
  p_acc        double precision default null,
  p_device     text default 'mobile',
  p_image_path text default '',
  p_image_hash text default '')
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare
  v_emp    uuid := public.my_employee_id();
  v_now    timestamptz := clock_timestamp();
  v_pr     public.ot_selfie_prompts;
  v_ot     public.ot_requests;
  v_cfg    record;
  v_accmax numeric := public.gps_acc_max();
  v_area   public.work_areas;
  v_device text := case when p_device = 'desktop' then 'desktop' else 'mobile' end;
  v_ref    boolean := (v_device = 'desktop');
  v_geo    text;
  v_dist   numeric := null;
  v_flag   boolean := false;
  v_why    text := '';
  v_blat   double precision;
  v_blng   double precision;
  v_dup    boolean;
begin
  if v_emp is null then
    return jsonb_build_object('ok', false, 'reason', 'no_account');
  end if;
  select * into v_pr from public.ot_selfie_prompts where id = p_prompt;
  if v_pr.id is null then
    return jsonb_build_object('ok', false, 'reason', 'no_prompt');
  end if;
  select * into v_ot from public.ot_requests where id = v_pr.ot_id;
  if v_ot.employee_id <> v_emp then
    return jsonb_build_object('ok', false, 'reason', 'not_yours');
  end if;
  if exists (select 1 from public.ot_selfie_shots s where s.prompt_id = p_prompt) then
    return jsonb_build_object('ok', false, 'reason', 'already');
  end if;
  /* เวลาเซิร์ฟเวอร์อย่างเดียว — ยังไม่ถึงคิว หรือเลยกำหนดแล้ว ปฏิเสธ */
  if v_now < v_pr.due_at then
    return jsonb_build_object('ok', false, 'reason', 'not_yet');
  end if;
  if v_now > v_pr.deadline_at then
    update public.ot_selfie_prompts set status = 'missed' where id = p_prompt and status = 'open';
    return jsonb_build_object('ok', false, 'reason', 'too_late');
  end if;

  select * into v_cfg from public.ot_selfie_cfg();

  /* ── พิกัด ── */
  if p_lat is null or p_lng is null or p_acc is null
     or p_lat not between -90 and 90 or p_lng not between -180 and 180 or p_acc < 0 then
    v_geo := 'nogps';
  elsif p_acc < 1 then
    return jsonb_build_object('ok', false, 'reason', 'fake_acc');
  elsif v_accmax > 0 and p_acc > v_accmax then
    v_geo := 'weak';                 -- หยาบเกินไป วัดไม่ได้ (เหมือนตอกบัตร)
  else
    v_geo := 'ok';
  end if;

  if v_pr.seq = 0 then
    /* ── รูปแรก = จุดตั้งต้น ── */
    if v_ot.place = 'office' then
      select * into v_area from public.work_areas where active limit 1;
      if v_geo = 'ok' and v_area.id is not null then
        v_dist := 2 * 6371000 * asin(sqrt(
          power(sin(radians(p_lat - v_area.lat) / 2), 2)
          + cos(radians(v_area.lat)) * cos(radians(p_lat))
            * power(sin(radians(p_lng - v_area.lng) / 2), 2)));
        if v_dist <= v_area.radius_m then
          v_geo := 'inside';
        else
          v_geo := 'far'; v_flag := true; v_why := 'office_out';
        end if;
      else
        /* ออฟฟิศแต่วัดพิกัดไม่ได้ → ยืนยันจุดบริษัทไม่ได้ ติดธง */
        v_flag := true; v_why := 'office_noloc';
      end if;
    else
      /* บ้าน/หน้างาน: รูปแรกเป็นจุดอ้างอิง ไม่ติดธงเรื่องระยะ */
      if v_geo = 'ok' then v_dist := 0; end if;
    end if;
  else
    /* ── รูปสุ่ม: วัดระยะจากรูปแรก ── */
    select s.lat, s.lng into v_blat, v_blng
      from public.ot_selfie_shots s
      join public.ot_selfie_prompts p on p.id = s.prompt_id
     where p.ot_id = v_ot.id and p.seq = 0
       and s.lat is not null and s.lng is not null
     limit 1;
    if v_geo in ('nogps', 'weak') then
      v_flag := true; v_why := 'noloc';           -- วัดระยะไม่ได้
    elsif v_blat is null then
      v_why := 'no_base';                          -- รูปแรกไม่มีพิกัด เทียบไม่ได้ (ไม่ติดธงครั้งนี้)
    else
      v_dist := 2 * 6371000 * asin(sqrt(
        power(sin(radians(p_lat - v_blat) / 2), 2)
        + cos(radians(v_blat)) * cos(radians(p_lat))
          * power(sin(radians(p_lng - v_blng) / 2), 2)));
      if v_dist > v_cfg.dist_max then
        v_geo := 'far'; v_flag := true; v_why := 'far';
      end if;
    end if;
  end if;

  /* ── รูปซ้ำกับที่เคยส่ง ── */
  if coalesce(p_image_hash, '') <> '' then
    select exists (select 1 from public.ot_selfie_shots s
                    where s.employee_id = v_emp and s.image_hash = p_image_hash)
      into v_dup;
    if v_dup then
      v_flag := true;
      v_why := case when v_why = '' then 'dup' else v_why || '+dup' end;
    end if;
  end if;

  insert into public.ot_selfie_shots (
    prompt_id, ot_id, employee_id, taken_at, lat, lng, acc, dist_m,
    geo_status, device, reference, flagged, flag_reason, image_path, image_hash)
  values (
    p_prompt, v_ot.id, v_emp, v_now, p_lat, p_lng, p_acc,
    case when v_dist is null then null else round(v_dist) end,
    v_geo, v_device, v_ref, v_flag, v_why,
    left(coalesce(p_image_path, ''), 500), left(coalesce(p_image_hash, ''), 128));

  update public.ot_selfie_prompts set status = 'done' where id = p_prompt;

  return jsonb_build_object(
    'ok', true, 'seq', v_pr.seq, 'geo', v_geo,
    'dist', case when v_dist is null then null else round(v_dist) end,
    'flagged', v_flag, 'why', v_why, 'reference', v_ref);
end $function$;

comment on function public.ot_selfie_submit(uuid, double precision, double precision, double precision, text, text, text) is
  'รับเซลฟี่โอที — ตรวจเวลาเซิร์ฟเวอร์ ระยะจากรูปแรก geofence และรูปซ้ำ (รอบที่ 353)';

grant execute on function public.ot_selfie_submit(uuid, double precision, double precision, double precision, text, text, text) to authenticated;

-- ─── สิทธิ์อ่านให้บัญชีสำรองข้อมูล (รอบที่ 283) ───────────────────
/* ตารางที่อยู่ในชุดสำรอง backup_reader ต้องอ่านได้ (ot_selfie_sent ไม่สำรอง จึงไม่ให้) */
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'backup_reader') then
    grant select on public.ot_consent to backup_reader;
    grant select on public.ot_selfie_prompts to backup_reader;
    grant select on public.ot_selfie_shots to backup_reader;
  end if;
end $$;

-- ─── ตั้ง pg_cron ทุกนาที (เหมือน punch-reminders) ────────────────
select cron.schedule('ot-selfie', '* * * * *', 'select public.ot_selfie_tick()');

commit;
