/*
 * รอบที่ 275 — ปิดช่องที่ตรวจเจอในรอบตรวจก่อนขึ้น staging (R3-02, R3-03, R3-06, R3-07)
 *
 * ลงซ้ำได้ ไม่แตะข้อมูลธุรกิจ
 *
 *   R3-02  review_live ยังเทียบรหัสแบบ sha256 ล้วน ทั้งที่ 274 ยกรหัสขึ้นเป็น bcrypt
 *          ผลคือลูกค้าคอมเมนต์ อนุมัติไฟล์ และส่งผลตรวจไม่ได้อีกเลยหลังเปิดลิงก์ครั้งแรก
 *   R3-03  review_open ตัวเก่าสองพารามิเตอร์ค้างอยู่ ทำให้เรียกแบบไม่ครบอาร์กิวเมนต์พัง
 *   R3-06  ล็อกบัญชีไม่ดูที่มาของคำขอ ใครก็กันเจ้าของบัญชีออกจากระบบเป็นช่วง ๆ ได้
 *   R3-07  html_has_script จับ javascript: ที่อำพรางด้วยแท็บหรือ HTML entity ไม่ได้
 */

begin;

/* ══════════════════════════════════════════════════════════════
   R3-07 · ด่านเขียน HTML ต้องมองทะลุการอำพราง

   ของเดิมค้นคำว่า 'javascript:' ตรง ๆ ในข้อความทั้งก้อน
   เบราว์เซอร์ถอด HTML entity และตัดอักขระควบคุมในค่าของ attribute ให้ก่อน
   จึงอ่าน java&#09;script: หรือ &#106;avascript: เป็น javascript: เหมือนกัน
   แต่ด่านของเราอ่านเป็นข้อความธรรมดา จึงปล่อยผ่าน

   ของใหม่แยกเป็นสองชั้น
     ชั้นที่หนึ่ง  ค้นแท็กและ event handler ในข้อความทั้งก้อนเหมือนเดิม
     ชั้นที่สอง   ดึงค่าของ attribute ที่พาไปที่อื่นได้ออกมาถอดรหัสแล้วค่อยตรวจ

   ที่ต้องแยกสองชั้นเพราะการตัดช่องว่างทั้งเอกสารจะทำให้ข้อความปกติติดด่าน
   เช่นรายละเอียดงานที่เขียนว่า "สอน java script: เริ่มต้น" ต้องเขียนลงระบบได้
   ══════════════════════════════════════════════════════════════ */

/**
 * ถอด HTML entity เท่าที่เบราว์เซอร์ถอดในค่าของ attribute แล้วตัดอักขระควบคุมทิ้ง
 * ใช้กับค่าของ attribute เท่านั้น ห้ามใช้กับเนื้อหาทั้งก้อน
 */
create or replace function public.html_attr_norm(p_value text)
returns text
language plpgsql
immutable
security invoker
set search_path to ''
as $$
declare
  v text := coalesce(p_value, '');
  m text[];
  n int;
begin
  /* เลขฐานสิบหก &#x6A; และ &#X6A; */
  loop
    m := regexp_match(v, '&#[xX]([0-9a-fA-F]{1,6});');
    exit when m is null;
    begin
      n := ('x' || lpad(m[1], 8, '0'))::bit(32)::int;
    exception when others then
      n := 65533;
    end;
    v := regexp_replace(v, '&#[xX]' || m[1] || ';',
                        case when n between 1 and 1114111 then chr(n) else '' end, 'g');
  end loop;

  /* เลขฐานสิบ &#106; */
  loop
    m := regexp_match(v, '&#([0-9]{1,7});');
    exit when m is null;
    n := m[1]::int;
    v := regexp_replace(v, '&#' || m[1] || ';',
                        case when n between 1 and 1114111 then chr(n) else '' end, 'g');
  end loop;

  /* ชื่อ entity ที่ใช้อำพรางได้จริง */
  v := replace(v, '&colon;', ':');
  v := replace(v, '&COLON;', ':');
  v := replace(v, '&Tab;', ' ');
  v := replace(v, '&NewLine;', ' ');
  v := replace(v, '&lpar;', '(');
  v := replace(v, '&rpar;', ')');
  v := replace(v, '&quot;', '"');
  v := replace(v, '&apos;', '''');
  v := replace(v, '&#', '');

  /* เบราว์เซอร์ไม่สนช่องว่างกับอักขระควบคุมในชื่อ scheme */
  v := regexp_replace(v, '[[:space:][:cntrl:]]', '', 'g');
  return lower(v);
end $$;

comment on function public.html_attr_norm(text) is
  'ถอด entity และตัดอักขระควบคุมในค่าของ attribute ก่อนตรวจหา javascript: ที่อำพรางไว้';

/**
 * ค่าของ attribute ตัวใดตัวหนึ่งพาไปรันสคริปต์ได้หรือไม่
 * ดึงเฉพาะ attribute ที่พาไปที่อื่นหรือฝังเนื้อหาได้ ไม่กวาด data-u / colspan
 */
create or replace function public.html_attr_danger(p_html text)
returns boolean
language plpgsql
immutable
security invoker
set search_path to ''
as $$
declare
  r record;
  v text;
begin
  for r in
    select (regexp_matches(
              coalesce(p_html, ''),
              '(?:href|src|xlink:href|action|formaction|srcdoc|background|poster|dynsrc|lowsrc|data|style|values|from|to)\s*=\s*(?:"([^"]*)"|''([^'']*)''|([^\s>]+))',
              'gi')) as g
  loop
    v := public.html_attr_norm(coalesce(r.g[1], r.g[2], r.g[3], ''));
    if v ~ '(javascript|vbscript|livescript|mocha):'
       or v ~ 'data:text/html'
       or v ~ 'data:image/svg'
       or v ~ 'data:application/(x-)?(javascript|ecmascript)'
       or v ~ 'expression\('
       or v ~ 'url\(\s*(javascript|vbscript|data:text/html)'
       or v ~ '-moz-binding'
       or v ~ '@import'
    then
      return true;
    end if;
  end loop;
  return false;
end $$;

comment on function public.html_attr_danger(text) is
  'ตรวจค่าของ attribute ที่พาไปที่อื่นได้ หลังถอดการอำพรางแล้ว (R3-07)';

/*
 * ด่านเดิมของรอบ 274 ยังอยู่ครบ เพิ่มชั้นตรวจ attribute ต่อท้าย
 * เขียนทับทั้งตัวเพื่อให้อ่านได้ว่าด่านทั้งหมดมีอะไร ไม่ต้องไปเปิด migration เก่า
 */
create or replace function public.html_has_script(p_html text)
returns boolean
language sql
immutable
security invoker
set search_path to ''
as $$
  select case when coalesce(p_html, '') = '' then false else
    /* แท็กที่รันหรือฝังเนื้อหาจากที่อื่นได้ */
    /* ปิดท้ายด้วย [\s/>] ไม่ใช่ \y เพราะใน Postgres \b คือ backspace ไม่ใช่ขอบคำ
       (เขียน \b ไว้แล้วด่านจะเงียบสนิท — เจอตอนทดสอบซ้ำของรอบที่ 2) */
    p_html ~* '<\s*/?\s*(script|iframe|object|embed|svg|math|template|noscript|form|input|button|textarea|select|option|base|link|meta|frame|frameset|applet|portal|audio|video|source|track|marquee)[\s/>]'
    /* on… = ตัวจัดการเหตุการณ์ */
    or p_html ~* '\son[a-z]{2,24}\s*='
    /* คำที่ไม่ควรโผล่ในเอกสารเลย */
    or p_html ~* '(javascript|vbscript)\s*:'
    or p_html ~* 'data\s*:\s*text/html'
    or p_html ~* '\s(srcdoc|formaction|xlink:href)\s*='
    or p_html ~* 'expression\s*\('
    /* ชั้นใหม่: ค่าของ attribute หลังถอดการอำพราง (R3-07) */
    or public.html_attr_danger(p_html)
  end
$$;

comment on function public.html_has_script(text) is
  'เนื้อหามีทางรันสคริปต์หรือเปล่า — ใช้กับด่านเขียนของ quotations.body และ deal_contract_docs.body';

/* ══════════════════════════════════════════════════════════════
   R3-02 · review_live ต้องรับทั้ง sha256 และ bcrypt และต้องมีด่านกันเดารหัส

   review_live เป็นด่านของทุกเส้นทางที่ลูกค้า "เขียน" ได้
     review_comment_add · review_comment_edit · review_comment_del
     review_file_approve · review_submit
   ห้าตัวนั้นเปิดให้กุญแจสาธารณะ (anon) เรียกได้ เพราะลูกค้าไม่ได้ล็อกอิน
   จึงเรียกผ่าน PostgREST ตรงได้โดยไม่ผ่าน /api/review และไม่ผ่านโควตาของแอป

   ของเดิมเทียบ pass_hash = review_pass_hash(...) ซึ่งเป็น sha256 ล้วน
   พอ 274 ยกรหัสขึ้น bcrypt ตอนเปิดลิงก์สำเร็จครั้งแรก การเทียบนี้ไม่ตรงอีกเลย
   ลิงก์ที่มีรหัสจึงกลายเป็นอ่านได้แต่เขียนไม่ได้อย่างถาวร

   ของใหม่
     1. ใช้ review_pass_ok ตัวเดียวกับ review_open รับทั้งสองแบบ
     2. ใส่ด่านถ่วงเวลาเดียวกับ review_open ให้การเรียก RPC ตรงก็ติดด่าน
     3. ใส่โควตาต่อลิงก์ ไม่ให้ยิงรัวแม้จะเปลี่ยนที่มาทุกคำขอ
   คืนค่าเป็น null เหมือนเดิมทุกกรณีที่ไม่ผ่าน ผู้เรียกจึงแยกไม่ออกว่าไม่ผ่านเพราะอะไร
   ══════════════════════════════════════════════════════════════ */

/* ต้องคงค่าปริยายของ p_pass ไว้ ไม่งั้น create or replace ไม่ผ่าน
   (ตัวนี้ไม่มีฟังก์ชันชื่อซ้ำ จึงไม่เกิดปัญหาเรียกชนกันแบบ review_open) */
create or replace function public.review_live(p_token text, p_pass text default '')
returns uuid
language plpgsql
volatile
security definer
set search_path to ''
as $$
declare
  v_r    record;
  v_gate jsonb;
  v_rate jsonb;
begin
  select * into v_r
    from public.review_rounds
   where token = p_token
     and status = 'open'
     and (now() at time zone 'Asia/Bangkok')::date <= expires_at;

  if v_r.id is null then
    return null;
  end if;

  /*
   * โควตาต่อลิงก์ — กันการยิงรัวที่เปลี่ยนที่มาทุกคำขอ
   * ตั้ง 60 ครั้งต่อ 5 นาที ลูกค้าที่คอมเมนต์รัว ๆ ยังไม่ถึง
   * ด่านนี้นับทุกคำขอ ไม่ใช่แค่ที่รหัสผิด เพราะคนยิงรัวก็กินทรัพยากรเท่ากัน
   */
  v_rate := public.rate_hit('review-rpc', p_token, 60, 300);
  if (v_rate->>'ok')::boolean is false then
    return null;
  end if;

  if v_r.pass_hash is null then
    return v_r.id;
  end if;

  /* ติดล็อกอยู่ — ไม่ตรวจรหัสเลย กันคนยิงรัวเพื่อหาจังหวะ */
  v_gate := public.review_try_state(p_token, '');
  if (v_gate->>'locked')::boolean then
    return null;
  end if;

  if not public.review_pass_ok(p_token, v_r.pass_hash, p_pass) then
    perform public.review_try_fail(p_token, '');
    return null;
  end if;

  /* ใส่ถูกแล้ว ล้างประวัติการเดาของลิงก์นั้น */
  delete from public.review_tries where token = p_token;
  return v_r.id;
end $$;

comment on function public.review_live(text, text) is
  'ด่านของทุกเส้นทางที่ลูกค้าเขียนได้ — รับรหัสทั้ง sha256 และ bcrypt มีด่านถ่วงเวลาและโควตาต่อลิงก์';

/*
 * ห้ามเปิดให้เรียกตรง
 * ห้าฟังก์ชันที่ลูกค้าใช้เป็น security definer จึงเรียกตัวนี้ได้เองอยู่แล้ว
 * ถ้าเปิดให้ anon เรียกตรง จะกลายเป็นเครื่องตรวจรหัสที่ตอบ "ถูก/ผิด" ชัด ๆ
 */
revoke all on function public.review_live(text, text) from public, anon, authenticated;

/* ══════════════════════════════════════════════════════════════
   R3-03 · ลบ review_open ตัวเก่าสองพารามิเตอร์

   274 สร้างตัวใหม่สามพารามิเตอร์ (มีที่มาของคำขอ) แต่ไม่ได้ลบตัวเก่า
   ทั้งสองตัวมีค่าปริยาย การเรียกด้วย 1 หรือ 2 อาร์กิวเมนต์จึงชนกัน
   ได้ 42725 function public.review_open(unknown, unknown) is not unique
   และตัวเก่ายังคืนรายละเอียดงานเต็มตอนลิงก์หมดอายุ ซึ่งเป็นช่องที่ 274 ตั้งใจปิด

   ตรวจแล้วว่าไม่มีใครเรียกตัวเก่า: เส้นทาง /api/review ส่งครบสามค่าโดยระบุชื่อ
   และไม่มีฟังก์ชันอื่นในฐานข้อมูลเรียก review_open เลย
   ══════════════════════════════════════════════════════════════ */

drop function if exists public.review_open(text, text);

/* ══════════════════════════════════════════════════════════════
   R3-06 · ล็อกบัญชีต้องดูที่มาของคำขอด้วย

   ของเดิม (274) ล็อกที่ระดับบัญชีล้วน ผิดครบ 5 ครั้งจากที่ไหนก็ล็อกบัญชีนั้น
   คนนอกที่รู้ชื่อผู้ใช้ (เห็นกันทั้งบริษัท) ยิงรหัสผิดห้าครั้งทุกครึ่งชั่วโมง
   ก็กันเจ้าของบัญชีออกจากระบบได้เรื่อย ๆ โดยไม่ต้องรู้รหัสอะไรเลย

   ของใหม่สามชั้น
     ชั้นคู่ (บัญชี + ที่มา)  ผิด 1-4 ยังไม่ล็อก · ครั้งที่ 5 ขึ้นไปล็อก 30s คูณสองขึ้นไป เพดาน 30 นาที
                             ล็อกเฉพาะคู่นั้น คนยิงโดนเอง เจ้าของบัญชีที่อื่นไม่รู้เรื่อง
     ชั้นที่มา               ผิดรวม 20 ครั้งใน 15 นาทีจากที่มาเดียว ปิดที่มานั้น 15 นาที (เดิม)
     ชั้นบัญชีทั้งใบ         ล็อกเมื่อมีที่มาตั้งแต่ 3 แห่งขึ้นไปในหนึ่งชั่วโมงที่ผิดแล้วอย่างน้อย 3 ครั้ง
                             คือรูปแบบการโจมตีแบบกระจาย ซึ่งชั้นคู่เอาไม่อยู่
   ยังไม่ล็อกถาวรเหมือนเดิม การระงับบัญชีด้วยมือของฝ่ายบุคคลไม่ถูกแตะ
   ══════════════════════════════════════════════════════════════ */

create table if not exists public.login_pairs (
  username     text        not null,
  who          text        not null,
  tries        integer     not null default 0,
  first_at     timestamptz not null default now(),
  last_at      timestamptz not null default now(),
  locked_until timestamptz,
  primary key (username, who)
);

comment on table public.login_pairs is
  'นับรหัสผิดต่อคู่ (ชื่อผู้ใช้, ที่มาของคำขอ) — คนยิงถูกล็อกเอง เจ้าของบัญชีไม่โดนลูกหลง';

alter table public.login_pairs enable row level security;
/* ไม่มี policy = เข้าถึงได้เฉพาะผ่านฟังก์ชัน security definer ข้างล่าง */

create index if not exists login_pairs_last_at_idx on public.login_pairs (last_at);

/**
 * ด่านก่อนลองรหัส — ตอบว่าตอนนี้ลองได้หรือยัง
 * ตอบรูปแบบเดียวกันไม่ว่าชื่อผู้ใช้นั้นมีจริงหรือไม่ จึงใช้ไล่ชื่อบัญชีไม่ได้
 */
create or replace function public.login_gate(p_username text, p_ip text)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_ip    text := coalesce(nullif(btrim(p_ip), ''), 'ไม่ทราบที่มา');
  v_name  text := lower(coalesce(btrim(p_username), ''));
  v_until timestamptz := '-infinity'::timestamptz;
  v_one   timestamptz;
begin
  /* ชั้นคู่ — ล็อกของคนยิงเอง */
  select locked_until into v_one
    from public.login_pairs where username = v_name and who = v_ip;
  v_until := greatest(v_until, coalesce(v_one, '-infinity'::timestamptz));

  /* ชั้นที่มา — ที่มานี้ยิงหลายบัญชีรวมกันเกินเกณฑ์ */
  select locked_until into v_one from public.login_tries where who = v_ip;
  v_until := greatest(v_until, coalesce(v_one, '-infinity'::timestamptz));

  /*
   * ชั้นบัญชีทั้งใบ — ใช้เฉพาะตอนถูกโจมตีแบบกระจาย
   *
   * อ่านจากแถว who = '*' ของ login_pairs ไม่ใช่จาก user_accounts
   * เพราะชื่อที่ไม่มีในระบบจะไม่มีแถวใน user_accounts เลย
   * ถ้าอ่านจากตารางบัญชี ชื่อที่มีจริงจะตอบ 429 ส่วนชื่อที่ไม่มีจริงตอบ 401
   * ความต่างนั้นใช้ไล่ว่าในระบบมีใครอยู่ได้ (เจอตอนทดสอบผ่าน HTTP)
   * แถว who = '*' ถูกเขียนให้ทุกชื่อเท่ากัน ไม่ว่าจะมีบัญชีจริงหรือไม่
   */
  select locked_until into v_one
    from public.login_pairs where username = v_name and who = '*';
  v_until := greatest(v_until, coalesce(v_one, '-infinity'::timestamptz));

  /* ตารางบัญชียังเป็นที่เก็บสถานะให้ฝ่ายบุคคลเห็น จึงนับรวมด้วย */
  select locked_until into v_one
    from public.user_accounts where lower(username) = v_name;
  v_until := greatest(v_until, coalesce(v_one, '-infinity'::timestamptz));

  if v_until > now() then
    return jsonb_build_object('ok', false,
      'retry_after', greatest(ceil(extract(epoch from v_until - now()))::int, 1));
  end if;
  return jsonb_build_object('ok', true, 'retry_after', 0);
end $$;

/**
 * นับรหัสผิดหนึ่งครั้ง
 * คืนเฉพาะ "ต้องรออีกกี่วินาที" ไม่บอกว่าชื่อผู้ใช้มีจริงไหม และไม่บอกจำนวนครั้ง
 */
create or replace function public.register_login_failure(p_username text, p_ip text default '')
returns jsonb
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_ip    text := coalesce(nullif(btrim(p_ip), ''), 'ไม่ทราบที่มา');
  v_name  text := lower(coalesce(btrim(p_username), ''));
  v_pairn int;
  v_pairu timestamptz;
  v_ipn   int;
  v_ipu   timestamptz;
  v_spread int;
  v_ips   int;
  v_total int;
  v_lvl   int;
  v_accu  timestamptz;
  v_until timestamptz := '-infinity'::timestamptz;
begin
  /* ── ชั้นคู่ (บัญชี + ที่มา) ── */
  insert into public.login_pairs (username, who, tries, first_at, last_at)
  values (v_name, v_ip, 1, now(), now())
  on conflict (username, who) do update
    set tries    = case when login_pairs.last_at < now() - interval '1 hour'
                        then 1 else login_pairs.tries + 1 end,
        first_at = case when login_pairs.last_at < now() - interval '1 hour'
                        then now() else login_pairs.first_at end,
        last_at  = now()
  returning tries into v_pairn;

  update public.login_pairs
     set locked_until = case when v_pairn >= 5
            then now() + make_interval(secs => least(30 * power(2, v_pairn - 5)::int, 1800))
            else null end
   where username = v_name and who = v_ip
  returning locked_until into v_pairu;
  v_until := greatest(v_until, coalesce(v_pairu, '-infinity'::timestamptz));

  /* ── ชั้นที่มาของคำขอ (ที่มาเดียวยิงหลายบัญชี) ── */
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
    v_until := greatest(v_until, coalesce(v_ipu, '-infinity'::timestamptz));
  end if;

  /*
   * ── ชั้นบัญชีทั้งใบ ──
   * ใช้เฉพาะเมื่อการเดามาจากหลายที่มา ซึ่งชั้นคู่เอาไม่อยู่
   *
   * สองเกณฑ์ ต้องเข้าข้อใดข้อหนึ่ง
   *   ก. ที่มาตั้งแต่ 3 แห่งในหนึ่งชั่วโมง ที่แต่ละแห่งผิดอย่างน้อย 3 ครั้ง
   *      คือยิงหนักจากหลายเครื่อง
   *   ข. ผิดรวมกันตั้งแต่ 12 ครั้งในหนึ่งชั่วโมง จากที่มาตั้งแต่ 3 แห่ง
   *      คือสลับที่มาทุกคำขอเพื่อหลบด่านรายคู่ (คนยิงเปลี่ยน IP ทุกครั้ง
   *      ทำให้ไม่มีคู่ไหนถึง 5 ครั้งเลย เกณฑ์ ก. จึงจับไม่ได้)
   *
   * ทั้งสองข้อบังคับว่าต้องมาจากหลายที่มา คนยิงจากที่เดียวจึงยังล็อกบัญชีเหยื่อไม่ได้
   */
  select count(*), coalesce(sum(tries), 0)
    into v_ips, v_total
    from public.login_pairs
   where username = v_name
     and who <> '*'                      /* '*' คือแถวสรุปของชื่อนั้น ไม่ใช่ที่มาจริง */
     and last_at > now() - interval '1 hour';

  select count(*) into v_spread
    from public.login_pairs
   where username = v_name
     and who <> '*'
     and last_at > now() - interval '1 hour'
     and tries >= 3;

  if v_spread >= 3 or (v_ips >= 3 and v_total >= 12) then
    /*
     * เขียนล็อกของชื่อนั้นลงแถว who = '*' ก่อน — ทำให้ทุกชื่อเท่ากัน
     * ชื่อที่ไม่มีบัญชีจริงก็ถูกล็อกแบบเดียวกัน จึงไล่ชื่อจากคำตอบไม่ได้
     */
    insert into public.login_pairs (username, who, tries, first_at, last_at, locked_until)
    values (v_name, '*', v_total, now(), now(),
            now() + make_interval(secs => least(30 * power(2, greatest(v_ips - 3, 0))::int, 1800)))
    on conflict (username, who) do update
      set tries = v_total,
          last_at = now(),
          locked_until = now() + make_interval(secs => least(30 * power(2, greatest(v_ips - 3, 0))::int, 1800))
    returning locked_until into v_accu;
    v_until := greatest(v_until, coalesce(v_accu, '-infinity'::timestamptz));
  end if;

  if v_spread >= 3 or (v_ips >= 3 and v_total >= 12) then
    update public.user_accounts a
       set lock_level = n.lvl,
           locked_until = now() + make_interval(secs => least(30 * power(2, greatest(n.lvl - 5, 0))::int, 1800)),
           lock_at = now(),
           failed_attempts = a.failed_attempts + 1
      from (
        select case
                 when b.lock_at is null or b.lock_at < now() - interval '1 hour' then 5
                 else greatest(b.lock_level + 1, 5)
               end as lvl
          from public.user_accounts b
         where lower(b.username) = v_name
      ) n
     where lower(a.username) = v_name
    returning a.lock_level, a.locked_until into v_lvl, v_accu;
    v_until := greatest(v_until, coalesce(v_accu, '-infinity'::timestamptz));

    /* ลงบันทึกครั้งแรกของรอบให้ฝ่ายบุคคลเห็นว่ามีการเดาแบบกระจาย */
    if v_lvl = 5 then
      insert into public.audit_log (actor, action, target, detail)
      select null, 'account.throttled', a.user_id,
             jsonb_build_object('until', v_accu, 'from', v_ip, 'ที่มา', v_ips, 'ผิดรวม', v_total)
        from public.user_accounts a
       where lower(a.username) = v_name;
    end if;
  else
    /* ไม่ใช่การโจมตีแบบกระจาย — นับไว้แต่ไม่ล็อกบัญชีทั้งใบ */
    update public.user_accounts a
       set failed_attempts = a.failed_attempts + 1,
           lock_at = now()
     where lower(a.username) = v_name;
  end if;

  return jsonb_build_object(
    'ok', false,
    'retry_after', case when v_until > now()
                        then greatest(ceil(extract(epoch from v_until - now()))::int, 1)
                        else 0 end);
end $$;

/**
 * เข้าได้แล้ว ล้างตัวนับของบัญชีนั้น และล้างประวัติ "เฉพาะที่มาที่เข้าสำเร็จ"
 *
 * ห้ามล้างคู่ทั้งหมดของบัญชี
 * ถ้าล้างหมด คนยิงแค่รอให้เจ้าของบัญชีล็อกอินสักครั้ง ด่านถ่วงเวลาของตัวเองก็หายไปด้วย
 * ได้ลองแล้วตอนทดสอบผ่าน HTTP: ที่มาของคนยิงกลับมาใส่รหัสได้ทันทีหลังเจ้าตัวเข้าระบบ
 */
create or replace function public.register_login_success(p_user uuid, p_ip text default '')
returns void
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_name text;
  v_ip   text := coalesce(nullif(btrim(p_ip), ''), 'ไม่ทราบที่มา');
begin
  update public.user_accounts
     set failed_attempts = 0, lock_level = 0, locked_until = null, lock_at = null,
         last_login_at = now()
   where user_id = p_user
  returning lower(username) into v_name;

  if v_name is not null then
    /* ล้างที่มาที่เข้าสำเร็จ และล้างแถวสรุปของชื่อนั้น (เจ้าตัวยืนยันตัวเองได้แล้ว)
       ที่มาอื่นที่กำลังเดารหัสยังถูกล็อกต่อไป */
    delete from public.login_pairs where username = v_name and who in (v_ip, '*');
  end if;
end $$;

/* ของเดิมรับพารามิเตอร์เดียว ถ้าปล่อยไว้จะมีสองตัวซ้อนกันและเรียกชนกัน (บทเรียนจาก R3-03) */
drop function if exists public.register_login_success(uuid);

revoke all on function public.login_gate(text, text) from public, anon, authenticated;
revoke all on function public.register_login_failure(text, text) from public, anon, authenticated;
revoke all on function public.register_login_success(uuid, text) from public, anon, authenticated;

/*
 * ปลดล็อกบัญชีที่ค้างอยู่จากกติกาเดิม (ล็อกเพราะที่มาเดียวยิงรหัสผิด)
 * ไม่แตะการระงับด้วยมือของฝ่ายบุคคล ซึ่งอยู่ในคอลัมน์ status ไม่ใช่ locked_until
 */
update public.user_accounts
   set locked_until = null, lock_level = 0
 where locked_until is not null
   and status = 'active';

commit;
