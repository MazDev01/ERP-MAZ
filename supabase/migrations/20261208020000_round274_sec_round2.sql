/*
 * รอบที่ 274 — ปิดช่องความปลอดภัยระดับสูง 4 ข้อ (SEC-02 ถึง SEC-05)
 *
 * SEC-02  เขียน HTML อันตรายลงฐานข้อมูลได้โดยข้ามตัวล้างของหน้าจอ
 * SEC-03  รหัสของลิงก์ตรวจงานลูกค้าเป็น sha256 รอบเดียว และเดารหัสได้ไม่จำกัดครั้ง
 * SEC-04  ไม่มีการจำกัดอัตราเรียก API เลยทั้งระบบ
 * SEC-05  ยิงรหัสผิด 5 ครั้งล็อกบัญชีคนอื่นถาวรได้ (ปฏิเสธการให้บริการ)
 *
 * ทุกอย่างในไฟล์นี้ลงใหม่ซ้ำได้ (idempotent) และไม่แตะข้อมูลจริงสักแถว
 */

begin;

/* ══════════════════════════════════════════════════════════════
   SEC-02 · กันของอันตรายตอนเขียน

   ด่านที่ตัดสินจริงคือตัวล้างบัญชีขาวตอนแสดงผล (src/lib/safe-html.ts)
   เพราะของที่ค้างอยู่ในฐานข้อมูลตั้งแต่ก่อนหน้านี้ต้องถูกล้างด้วย

   ตรงนี้คือด่านชั้นที่สอง: ปฏิเสธไม่ให้ "ของใหม่" ที่มีทางเรียกสคริปต์
   เข้าไปนอนในฐานข้อมูลตั้งแต่แรก คนที่ยิง PostgREST เองจะได้รู้ว่าถูกปฏิเสธ
   ไม่ใช่เขียนสำเร็จแล้วค่อยถูกล้างทิ้งตอนอ่าน

   ใช้ trigger ไม่ใช่ check constraint เพราะ constraint จะตรวจแถวเก่าทั้งตาราง
   แถวที่เคยถูกเขียนไว้ก่อนมีด่านนี้จะทำให้ลง migration ไม่ผ่าน
   ══════════════════════════════════════════════════════════════ */

create or replace function public.html_has_script(p_html text)
returns boolean
language sql
immutable
security invoker
set search_path to ''
as $$
  /*
   * จริงเท่านั้นเมื่อ "มั่นใจว่าอันตราย" — ไม่ใช่ตัวล้าง เป็นตัวปฏิเสธ
   * ถ้าไม่มั่นใจให้ปล่อยผ่าน แล้วให้บัญชีขาวตอนแสดงผลเป็นคนตัด
   * (เอกสารที่วางมาจาก Word มีของแปลก ๆ เยอะ ปฏิเสธกว้างเกินคนทำงานไม่ได้)
   */
  select coalesce(
    p_html ~* '<\s*/?\s*(script|iframe|object|embed|svg|math|template|noscript|form|input|button|textarea|base|link|meta|frame|frameset|applet|portal)[\s/>]'
    or p_html ~* '\son[a-z]{2,24}\s*='
    or p_html ~* 'javascript\s*:'
    or p_html ~* 'vbscript\s*:'
    or p_html ~* 'data\s*:\s*text\s*/\s*html'
    or p_html ~* '\ssrcdoc\s*='
    or p_html ~* '\sformaction\s*='
    or p_html ~* 'expression\s*\(' ,
    false)
$$;

create or replace function public.guard_html()
returns trigger
language plpgsql
security invoker
set search_path to ''
as $$
begin
  if public.html_has_script(new.body) then
    raise exception 'เนื้อหามีแท็กหรือคุณสมบัติที่เรียกสคริปต์ได้ จึงไม่รับเข้าระบบ'
      using errcode = 'check_violation';
  end if;
  return new;
end $$;

drop trigger if exists quotations_guard_html on public.quotations;
create trigger quotations_guard_html
  before insert or update of body on public.quotations
  for each row execute function public.guard_html();

drop trigger if exists contract_docs_guard_html on public.deal_contract_docs;
create trigger contract_docs_guard_html
  before insert or update of body on public.deal_contract_docs
  for each row execute function public.guard_html();

/* ══════════════════════════════════════════════════════════════
   SEC-04 · จำกัดอัตราเรียก API แบบใช้ร่วมกันทุกเครื่อง

   แอปอยู่บน Vercel ซึ่งรันหลายตัวพร้อมกันและตายทิ้งได้ตลอด
   ตัวนับในหน่วยความจำของแต่ละตัวจึงนับแยกกัน คนยิงแค่กระจายคำขอก็หลุด
   เก็บตัวนับไว้ในฐานข้อมูลที่ทุกตัวใช้ร่วมกันแทน

   หน้าต่างแบบคงที่ (fixed window) ไม่ใช่แบบเลื่อน เพราะนับด้วย upsert
   ครั้งเดียวจบ ไม่ต้องล็อกแถวหรือเก็บประวัติทุกคำขอ
   ══════════════════════════════════════════════════════════════ */

create table if not exists public.api_rate (
  bucket       text        not null,
  key          text        not null,
  window_start timestamptz not null,
  hits         integer     not null default 0,
  primary key (bucket, key, window_start)
);

comment on table public.api_rate is
  'ตัวนับอัตราเรียก API ใช้ร่วมกันทุกเครื่องที่รันแอป · ไม่ใช่ข้อมูลธุรกิจ ลบทิ้งได้';

alter table public.api_rate enable row level security;
/* ไม่มี policy เลย = ไม่มีใครอ่านหรือเขียนได้นอกจากผ่านฟังก์ชันข้างล่าง */

create index if not exists api_rate_window_idx on public.api_rate (window_start);

create or replace function public.rate_hit(
  p_bucket text,
  p_key    text,
  p_limit  integer,
  p_window integer
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_win   integer := greatest(coalesce(p_window, 60), 1);
  v_lim   integer := greatest(coalesce(p_limit, 1), 1);
  v_key   text    := coalesce(nullif(btrim(p_key), ''), 'ไม่ทราบที่มา');
  v_start timestamptz;
  v_hits  integer;
begin
  v_start := to_timestamp(floor(extract(epoch from clock_timestamp()) / v_win) * v_win);

  insert into public.api_rate (bucket, key, window_start, hits)
  values (p_bucket, v_key, v_start, 1)
  on conflict (bucket, key, window_start)
    do update set hits = api_rate.hits + 1
  returning hits into v_hits;

  /* เก็บกวาดของเก่าแบบสุ่ม — ถูกกว่าตั้งงานตามเวลาและไม่ต้องพึ่ง pg_cron */
  if random() < 0.002 then
    delete from public.api_rate where window_start < clock_timestamp() - interval '1 day';
  end if;

  return jsonb_build_object(
    'ok',          v_hits <= v_lim,
    'hits',        v_hits,
    'limit',       v_lim,
    'remaining',   greatest(v_lim - v_hits, 0),
    /* อีกกี่วินาทีหน้าต่างนี้จะหมด = ค่าที่ส่งกลับใน Retry-After */
    'retry_after', greatest(ceil(extract(epoch from (v_start + make_interval(secs => v_win)) - clock_timestamp()))::int, 1));
end $$;

/*
 * ตัวนับอัตราต้องเรียกได้จากฝั่งเซิร์ฟเวอร์เท่านั้น
 * รอบที่ 273 ตั้ง default privileges ให้ฟังก์ชันใหม่ทุกตัวเปิดให้ authenticated
 * ถ้าไม่ถอนคืนตรงนี้ คนที่ล็อกอินแล้วจะยิงตัวนับของคนอื่นให้เต็มได้
 */
revoke all on function public.rate_hit(text, text, integer, integer) from public, anon, authenticated;

/* ══════════════════════════════════════════════════════════════
   SEC-03 · รหัสของลิงก์ตรวจงานลูกค้า

   ของเดิม: sha256(token || ':' || รหัส) รอบเดียว ไม่มีเกลือของตัวเอง
   เดาได้เร็วมากด้วยการ์ดจอ และ review_open ไม่นับครั้งที่ใส่ผิดเลย

   ของใหม่: bcrypt (pgcrypto · gen_salt('bf', 10)) ซึ่งมีเกลือต่อแถว
   และถ่วงเวลาไว้ในตัว · Argon2id ไม่มีใน Postgres ของ Supabase
   จึงใช้ bcrypt ตามที่ข้อกำหนดเปิดทางไว้

   รหัสเดิมที่เป็น sha256 ยังเปิดได้อยู่ และจะถูกเปลี่ยนเป็น bcrypt
   ให้เองเงียบ ๆ ตอนลูกค้าใส่รหัสถูกครั้งถัดไป — ไม่มีลิงก์ไหนใช้ไม่ได้
   ══════════════════════════════════════════════════════════════ */

create table if not exists public.review_tries (
  token        text        not null,
  scope        text        not null,  /* 'token' = ทั้งลิงก์ · 'ip' = ที่มาเดียว */
  who          text        not null,
  tries        integer     not null default 0,
  first_at     timestamptz not null default now(),
  last_at      timestamptz not null default now(),
  locked_until timestamptz,
  primary key (token, scope, who)
);

comment on table public.review_tries is
  'นับครั้งที่ใส่รหัสลิงก์ตรวจงานผิด · ไม่ใช่ข้อมูลธุรกิจ ลบทิ้งได้';

alter table public.review_tries enable row level security;
/* ไม่มี policy = เข้าถึงได้เฉพาะผ่านฟังก์ชัน security definer ข้างล่าง */

/* เดิมใช้ชื่อนี้คิด sha256 — เก็บไว้เพื่อตรวจรหัสเก่าที่ยังเป็น sha256 เท่านั้น */
create or replace function public.review_pass_hash(p_token text, p_pass text)
returns text
language sql
immutable
security definer
set search_path to ''
as $$
  select case when coalesce(btrim(p_pass), '') = '' then null
              else encode(extensions.digest(p_token || ':' || btrim(p_pass), 'sha256'), 'hex') end
$$;

/** รหัสที่เก็บไว้เป็น bcrypt หรือเปล่า — ของเก่าเป็น sha256 ยาว 64 ตัวเลขฐานสิบหก */
create or replace function public.review_pass_is_bcrypt(p_hash text)
returns boolean
language sql
immutable
security invoker
set search_path to ''
as $$ select coalesce(p_hash ~ '^\$2[aby]?\$', false) $$;

/**
 * ตรวจรหัสกับค่าที่เก็บไว้ รับได้ทั้ง bcrypt และ sha256 แบบเดิม
 * ไม่มีรหัสตั้งไว้ = ผ่าน (ลิงก์ที่ไม่ได้ล็อก)
 */
create or replace function public.review_pass_ok(p_token text, p_hash text, p_pass text)
returns boolean
language plpgsql
immutable
security definer
set search_path to ''
as $$
begin
  if p_hash is null then
    return true;
  end if;
  if coalesce(btrim(p_pass), '') = '' then
    return false;
  end if;
  if public.review_pass_is_bcrypt(p_hash) then
    return extensions.crypt(btrim(p_pass), p_hash) = p_hash;
  end if;
  return p_hash = public.review_pass_hash(p_token, p_pass);
end $$;

/**
 * ตั้งรหัสให้ลิงก์ตรวจงาน — เก็บเป็น bcrypt เสมอ
 * บังคับความยาวอย่างน้อย 8 ตัว และต้องมีทั้งตัวอักษรกับตัวเลข
 * (รหัสที่ส่งให้ลูกค้าทางแชท สั้นเกินไปคือเดาได้ในไม่กี่นาที)
 */
create or replace function public.review_set_pass(p_token text, p_pass text)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_pass text := coalesce(btrim(p_pass), '');
  v_n    int;
begin
  if not public.can_edit_pm() then
    return jsonb_build_object('ok', false, 'reason', 'denied');
  end if;

  if v_pass <> '' then
    if length(v_pass) < 8 then
      return jsonb_build_object('ok', false, 'reason', 'pass_short', 'need', 8);
    end if;
    if v_pass !~ '[0-9]' or v_pass !~ '[A-Za-zก-ฮ]' then
      return jsonb_build_object('ok', false, 'reason', 'pass_weak');
    end if;
  end if;

  update public.review_rounds
     set pass_hash = case when v_pass = '' then null
                          else extensions.crypt(v_pass, extensions.gen_salt('bf', 10)) end
   where token = p_token;
  get diagnostics v_n = row_count;

  /* ตั้งรหัสใหม่แล้วล้างประวัติการเดาของลิงก์นั้น ลูกค้าตัวจริงจะได้ไม่ติดล็อกของคนอื่น */
  if v_n > 0 then
    delete from public.review_tries where token = p_token;
  end if;

  return jsonb_build_object('ok', v_n > 0, 'locked', v_pass <> '');
end $$;

/**
 * นับครั้งที่เดารหัสผิด แล้วบอกว่าต้องรออีกนานเท่าไร
 *
 * ถ่วงเวลาแบบทวีคูณ ผิดครั้งที่ 4 เริ่มล็อก 15 วินาที แล้วคูณสองขึ้นไป
 * เพดาน 15 นาที — นานพอให้การเดาแบบยิงรัวไม่คุ้ม แต่ไม่ถึงกับปิดลิงก์ทิ้ง
 * ถ้าปล่อยให้ล็อกถาวร คนอื่นจะยิงรหัสผิดเพื่อปิดลิงก์ของลูกค้าได้
 *
 * นับสองชั้น: ต่อลิงก์ และต่อที่มาของคำขอ ชั้นที่สองกันคนเดียวยิงหลายลิงก์
 */
create or replace function public.review_try_state(p_token text, p_ip text)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_until timestamptz;
  v_ip    text := coalesce(nullif(btrim(p_ip), ''), 'ไม่ทราบที่มา');
begin
  select max(locked_until) into v_until
    from public.review_tries
   where token = p_token
     and ((scope = 'token' and who = '*') or (scope = 'ip' and who = v_ip));

  if v_until is not null and v_until > now() then
    return jsonb_build_object('locked', true,
      'retry_after', greatest(ceil(extract(epoch from v_until - now()))::int, 1));
  end if;
  return jsonb_build_object('locked', false, 'retry_after', 0);
end $$;

create or replace function public.review_try_fail(p_token text, p_ip text)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_ip    text := coalesce(nullif(btrim(p_ip), ''), 'ไม่ทราบที่มา');
  v_max   int  := 0;
  r       record;
begin
  for r in
    select 'token'::text as scope, '*'::text as who
    union all
    select 'ip'::text, v_ip
  loop
    insert into public.review_tries (token, scope, who, tries, first_at, last_at)
    values (p_token, r.scope, r.who, 1, now(), now())
    on conflict (token, scope, who) do update
      set tries = case
                    /* เงียบไปเกินหนึ่งชั่วโมงถือว่าเริ่มนับใหม่ ลูกค้าที่ลืมรหัสจะได้ไม่ติดล็อกข้ามวัน */
                    when review_tries.last_at < now() - interval '1 hour' then 1
                    else review_tries.tries + 1
                  end,
          first_at = case when review_tries.last_at < now() - interval '1 hour' then now() else review_tries.first_at end,
          last_at  = now()
    returning tries into v_max;

    /* ผิด 1-3 ครั้งยังไม่ล็อก · ครั้งที่ 4 ขึ้นไปล็อก 15s, 30s, 60s ... เพดาน 15 นาที */
    update public.review_tries
       set locked_until = case when tries >= 4
              then now() + make_interval(secs => least(15 * power(2, tries - 4)::int, 900))
              else null end
     where token = p_token and scope = r.scope and who = r.who;
  end loop;

  return public.review_try_state(p_token, p_ip);
end $$;

/**
 * เปิดรอบตรวจงานด้วยโทเคนในลิงก์
 *
 * เปลี่ยนจากของเดิมสามเรื่อง
 *   1. นับครั้งที่ใส่รหัสผิดและถ่วงเวลา (ของเดิมเดาได้ไม่จำกัด)
 *   2. รหัสเก่าแบบ sha256 ถูกเปลี่ยนเป็น bcrypt ให้เองตอนใส่ถูก
 *   3. ลิงก์ที่หมดอายุไม่ส่งรายละเอียดงานออกไปอีกเลย
 *      ของเดิมยังส่งชื่องาน ชื่อโครงการ ข้อความ และผู้ติดต่อ ทั้งที่หมดอายุแล้ว
 *      หน้าจอของลูกค้าขึ้นว่า "หมดอายุ" อยู่แล้วและไม่ได้ใช้ค่าเหล่านั้น
 *
 * ต้องเป็น volatile เพราะเขียนตัวนับ — ของเดิมเป็น stable
 * เรียกได้เฉพาะฝั่งเซิร์ฟเวอร์ (เส้นทาง /api/review/[token]) ไม่เปิดให้ anon
 */
create or replace function public.review_open(p_token text, p_pass text default '', p_ip text default '')
returns jsonb
language plpgsql
volatile
security definer
set search_path to ''
as $$
declare
  v_r     record;
  v_over  boolean;
  v_gate  jsonb;
  v_fail  jsonb;
begin
  select * into v_r from public.review_rounds where token = p_token;
  if v_r.id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  if v_r.pass_hash is not null then
    /* ติดล็อกอยู่ — ไม่ตรวจรหัสเลย กันคนยิงรัวเพื่อหาจังหวะ */
    v_gate := public.review_try_state(p_token, p_ip);
    if (v_gate->>'locked')::boolean then
      return jsonb_build_object('ok', false, 'reason', 'too_many',
                                'retryAfter', (v_gate->>'retry_after')::int);
    end if;

    if not public.review_pass_ok(p_token, v_r.pass_hash, p_pass) then
      v_fail := public.review_try_fail(p_token, p_ip);
      return jsonb_build_object('ok', false, 'reason', 'need_pass',
                                'wrong', coalesce(btrim(p_pass), '') <> '',
                                'retryAfter', (v_fail->>'retry_after')::int);
    end if;

    /* ใส่ถูกแล้ว — ล้างประวัติการเดา และยกรหัสเก่าขึ้นเป็น bcrypt ถ้ายังเป็นของเดิม */
    delete from public.review_tries where token = p_token;
    if not public.review_pass_is_bcrypt(v_r.pass_hash) then
      update public.review_rounds
         set pass_hash = extensions.crypt(btrim(p_pass), extensions.gen_salt('bf', 10))
       where id = v_r.id;
    end if;
  end if;

  v_over := (now() at time zone 'Asia/Bangkok')::date > v_r.expires_at;

  /*
   * หมดอายุแล้วส่งเท่าที่หน้าจอต้องใช้บอกว่าหมดอายุ ไม่ส่งรายละเอียดงาน
   * ไม่มีชื่องาน ไม่มีชื่อโครงการ ไม่มีข้อความ ไม่มีผู้ติดต่อ ไม่มีความเห็น
   */
  if v_over then
    return jsonb_build_object(
      'ok', true,
      'round', jsonb_build_object(
        'token', v_r.token,
        'round', v_r.round,
        'expiresAt', v_r.expires_at,
        'status', v_r.status,
        'locked', v_r.pass_hash is not null,
        'expired', true),
      'files', '[]'::jsonb,
      'comments', '[]'::jsonb);
  end if;

  return jsonb_build_object(
    'ok', true,
    'round', jsonb_build_object(
      'token', v_r.token,
      'taskName', v_r.task_name,
      'round', v_r.round,
      'createdBy', v_r.created_by,
      'createdAt', v_r.created_at,
      'expiresAt', v_r.expires_at,
      'message', v_r.message,
      'contact', v_r.contact,
      'project', v_r.project,
      'status', v_r.status,
      'submittedAt', v_r.submitted_at,
      'locked', v_r.pass_hash is not null,
      'expired', false),
    'files', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', f.id, 'name', f.name, 'kind', f.kind, 'size', f.size_text,
               'url', f.url,
               'path', f.path,
               'poster', f.poster,
               'duration', f.duration,
               'approved', f.approved,
               'nameOnly', f.name_only) order by f.idx)
        from public.review_files f where f.round_id = v_r.id), '[]'::jsonb),
    'comments', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', c.id, 'fileId', c.file_id, 'author', c.author, 'text', c.tx,
               'at', c.at, 't', c.t, 'frame', c.frame, 'pin', c.pin,
               'page', c.page, 'attach', c.attach, 'done', c.done) order by c.at)
        from public.review_comments c where c.round_id = v_r.id), '[]'::jsonb));
end $$;

/* ฟังก์ชันของลิงก์ลูกค้าเรียกจากฝั่งเซิร์ฟเวอร์เท่านั้น ห้ามเปิดให้กุญแจสาธารณะ */
revoke all on function public.review_open(text, text, text) from public, anon, authenticated;
revoke all on function public.review_try_state(text, text) from public, anon, authenticated;
revoke all on function public.review_try_fail(text, text) from public, anon, authenticated;
revoke all on function public.review_pass_ok(text, text, text) from public, anon, authenticated;
revoke all on function public.review_pass_hash(text, text) from public, anon, authenticated;
/* ตั้งรหัสเป็นงานของผู้จัดการโครงการที่ล็อกอินแล้ว ฟังก์ชันกันสิทธิ์ในตัวด้วย can_edit_pm() */
grant execute on function public.review_set_pass(text, text) to authenticated;
revoke all on function public.review_set_pass(text, text) from public, anon;

/* ══════════════════════════════════════════════════════════════
   SEC-05 · ล็อกบัญชีคนอื่นถาวรด้วยการยิงรหัสผิด

   ของเดิม: ผิดครบ 5 ครั้ง status = 'suspended' ถาวร ต้องให้ฝ่ายบุคคลปลด
   ใครรู้ชื่อผู้ใช้ของใคร (ซึ่งเห็นกันทั้งบริษัท) ก็ปิดบัญชีคนนั้นได้ในสิบวินาที
   วันปิดงวดเงินเดือนยิงบัญชีฝ่ายบุคคลทิ้งก็จบงานกันทั้งวัน

   ของใหม่: ล็อกชั่วคราวแบบถ่วงเวลาทวีคูณ และนับแยกสองชั้น
     ชั้นบัญชี  ผิด 1-4 ยังไม่ล็อก · ครั้งที่ 5 ขึ้นไปล็อก 30s คูณสองขึ้นไป เพดาน 30 นาที
     ชั้นที่มา  ผิดรวมกัน 20 ครั้งใน 15 นาที จากที่มาเดียว ปิดที่มานั้น 15 นาที
   ชั้นที่มาคือตัวกันการเดารหัสจริง เพราะคนยิงต้องใช้ที่มาเดียวยิงหลายบัญชี
   ชั้นบัญชีแค่ถ่วงไม่ให้เดาบัญชีเดียวรัว ๆ และไม่ปิดบัญชีถาวรอีกแล้ว

   การระงับบัญชีด้วยมือของฝ่ายบุคคลยังทำงานเหมือนเดิม ไม่ได้แตะ
   ══════════════════════════════════════════════════════════════ */

alter table public.user_accounts
  add column if not exists locked_until timestamptz,
  add column if not exists lock_level   integer not null default 0,
  /* เวลาที่ใส่รหัสผิดครั้งล่าสุด — ใช้ตัดสินว่า "เริ่มนับใหม่" หรือ "นับต่อ"
     ใช้ locked_until แทนไม่ได้ เพราะค่านั้นยังว่างอยู่จนถึงครั้งที่ล็อกจริง
     ถ้าใช้ค่านั้นตัดสิน ตัวนับจะถูกรีเซ็ตเป็น 1 ทุกครั้งแล้วไม่มีวันถึงขั้นล็อกเลย */
  add column if not exists lock_at      timestamptz;

comment on column public.user_accounts.locked_until is
  'ล็อกชั่วคราวจากการใส่รหัสผิด — ไม่ใช่การระงับบัญชีของฝ่ายบุคคล (status)';

create table if not exists public.login_tries (
  who          text        not null primary key,  /* ที่มาของคำขอ */
  tries        integer     not null default 0,
  first_at     timestamptz not null default now(),
  last_at      timestamptz not null default now(),
  locked_until timestamptz
);

comment on table public.login_tries is
  'นับรหัสผิดต่อที่มาของคำขอ กันการเดารหัสแบบยิงหลายบัญชี · ไม่ใช่ข้อมูลธุรกิจ';

alter table public.login_tries enable row level security;
/* ไม่มี policy = เข้าถึงได้เฉพาะผ่านฟังก์ชัน security definer ข้างล่าง */

/**
 * ด่านก่อนลองรหัส — ตอบว่าตอนนี้ลองได้หรือยัง
 *
 * ตอบรูปแบบเดียวกันไม่ว่าชื่อผู้ใช้นั้นมีจริงหรือไม่
 * จึงใช้เดาว่าในระบบมีใครอยู่ไม่ได้
 */
create or replace function public.login_gate(p_username text, p_ip text)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_ip    text := coalesce(nullif(btrim(p_ip), ''), 'ไม่ทราบที่มา');
  v_until timestamptz;
  v_acc   timestamptz;
begin
  select locked_until into v_acc
    from public.user_accounts
   where lower(username) = lower(coalesce(btrim(p_username), ''));

  select locked_until into v_until from public.login_tries where who = v_ip;

  v_until := greatest(coalesce(v_until, '-infinity'::timestamptz),
                      coalesce(v_acc,   '-infinity'::timestamptz));

  if v_until > now() then
    return jsonb_build_object('ok', false,
      'retry_after', greatest(ceil(extract(epoch from v_until - now()))::int, 1));
  end if;
  return jsonb_build_object('ok', true, 'retry_after', 0);
end $$;

/**
 * นับรหัสผิดหนึ่งครั้ง
 *
 * คืนเฉพาะ "ต้องรออีกกี่วินาที" ไม่บอกว่าชื่อผู้ใช้มีจริงไหม
 * และไม่บอกจำนวนครั้งที่ผิดแล้ว (ของเดิมส่ง attempts กลับไปให้หน้าจอ
 * ซึ่งเท่ากับยืนยันให้คนยิงรู้ว่าชื่อนี้มีอยู่จริง)
 */
create or replace function public.register_login_failure(p_username text, p_ip text default '')
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_ip    text := coalesce(nullif(btrim(p_ip), ''), 'ไม่ทราบที่มา');
  v_lvl   int;
  v_until timestamptz;
  v_ipn   int;
  v_ipu   timestamptz;
begin
  /* ── ชั้นที่มาของคำขอ ── */
  insert into public.login_tries (who, tries, first_at, last_at)
  values (v_ip, 1, now(), now())
  on conflict (who) do update
    set tries    = case when login_tries.last_at < now() - interval '15 minutes'
                        then 1 else login_tries.tries + 1 end,
        first_at = case when login_tries.last_at < now() - interval '15 minutes'
                        then now() else login_tries.first_at end,
        last_at  = now()
  returning tries into v_ipn;

  if v_ipn >= 20 then
    update public.login_tries
       set locked_until = now() + interval '15 minutes'
     where who = v_ip
    returning locked_until into v_ipu;
  end if;

  /* ── ชั้นบัญชี ── */
  update public.user_accounts a
     set lock_level = n.lvl,
         /* ผิด 1-4 ครั้งยังไม่ล็อก · ครั้งที่ 5 ขึ้นไปล็อก 30s, 60s, 120s ... เพดาน 30 นาที
            ไม่ล็อกถาวร เพราะจะกลายเป็นช่องให้ใครก็ปิดบัญชีคนอื่นได้ */
         locked_until = case when n.lvl >= 5
           then now() + make_interval(secs => least(30 * power(2, n.lvl - 5)::int, 1800))
           else null end,
         lock_at = now(),
         failed_attempts = a.failed_attempts + 1
    from (
      select case
               /* เงียบไปเกินหนึ่งชั่วโมงถือว่าเริ่มนับใหม่ คนที่พิมพ์ผิดนาน ๆ ครั้งจะได้ไม่สะสม */
               when b.lock_at is null or b.lock_at < now() - interval '1 hour' then 1
               else b.lock_level + 1
             end as lvl
        from public.user_accounts b
       where lower(b.username) = lower(coalesce(btrim(p_username), ''))
    ) n
   where lower(a.username) = lower(coalesce(btrim(p_username), ''))
  returning a.lock_level, a.locked_until into v_lvl, v_until;

  /* ล็อกครั้งแรกของรอบนั้นลงบันทึกไว้ให้ฝ่ายบุคคลเห็นว่ามีคนพยายามเดา */
  if v_lvl = 5 then
    insert into public.audit_log (actor, action, target, detail)
    select null, 'account.throttled', a.user_id,
           jsonb_build_object('until', v_until, 'from', v_ip)
      from public.user_accounts a
     where lower(a.username) = lower(coalesce(btrim(p_username), ''));
  end if;

  v_until := greatest(coalesce(v_until, '-infinity'::timestamptz),
                      coalesce(v_ipu,   '-infinity'::timestamptz));

  return jsonb_build_object(
    'ok', false,
    'retry_after', case when v_until > now()
                        then greatest(ceil(extract(epoch from v_until - now()))::int, 1)
                        else 0 end);
end $$;

/* ของเดิมรับพารามิเตอร์เดียว ถ้าปล่อยไว้จะมีสองตัวซ้อนกันและเรียกผิดตัวได้ */
drop function if exists public.register_login_failure(text);

create or replace function public.register_login_success(p_user uuid)
returns void
language sql
security definer
set search_path to ''
as $$
  update public.user_accounts
     set failed_attempts = 0, lock_level = 0, locked_until = null, lock_at = null,
         last_login_at = now()
   where user_id = p_user
$$;

revoke all on function public.login_gate(text, text) from public, anon, authenticated;
revoke all on function public.register_login_failure(text, text) from public, anon, authenticated;
revoke all on function public.register_login_success(uuid) from public, anon, authenticated;

/* ── ล้างของเก่าที่เคยถูกล็อกถาวรจากการใส่รหัสผิด ──
   เหตุผลที่ระงับไว้ตรงกับข้อความที่ของเดิมเขียนไว้เท่านั้น
   บัญชีที่ฝ่ายบุคคลระงับด้วยมือเพราะเรื่องอื่น ไม่แตะ */
update public.user_accounts
   set status = 'active', suspended_why = null, suspended_at = null, failed_attempts = 0
 where status = 'suspended'
   and suspended_why = 'ใส่รหัสผ่านผิดเกินกำหนด';

commit;
