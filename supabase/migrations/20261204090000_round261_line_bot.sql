/*
 * แจ้งเตือนเข้า LINE กลุ่มผ่านบอท — โครงฝั่งฐานข้อมูล (รอบที่ 261)
 *
 * ทีมสรุป 4 ธ.ค. 2569 (พี่อ้อ) ให้ส่งเข้ากลุ่ม LINE ควบคู่กับกระดิ่งในแอป ไม่ใช่แทนที่
 * งานที่เลยกำหนดให้แท็กคนที่เกี่ยวข้อง รวมเฮียกับ GM
 *
 * LINE Notify ปิดบริการไปแล้ว จึงใช้ LINE Official Account (Messaging API)
 * เชิญบอทเข้ากลุ่ม แล้วส่งแบบ push เข้า groupId ของกลุ่มนั้น
 *
 * สามตารางนี้เก็บสิ่งที่ "ไม่ใช่ความลับ" เท่านั้น
 *   line_chats       กลุ่มที่บอทอยู่ — เก็บตอนบอทถูกเชิญเข้ากลุ่ม ไม่ต้องให้คนไปหาเลขเอง
 *   line_users       ใครในระบบคือ LINE คนไหน — มีไว้เพื่อแท็กรายคน
 *   line_link_codes  รหัสยืนยันตัวครั้งเดียว ใช้ผูกบัญชีให้ถูกคน
 *
 * กุญแจของช่องทาง (channel access token / secret) อยู่ในตัวแปรสภาพแวดล้อมฝั่งเซิร์ฟเวอร์
 * ไม่เก็บลงฐานข้อมูล และไม่ส่งไปฝั่งเบราว์เซอร์
 *
 * เขียนได้เฉพาะฝั่งเซิร์ฟเวอร์ (service role) เพราะคนที่ส่งข้อความหาบอทคือใครก็ได้
 * ถ้าเปิดให้เบราว์เซอร์เขียน จะมีคนอ้างเป็นคนอื่นเพื่อให้ถูกแท็กแทน
 */

-- ─── กลุ่มที่บอทอยู่ ────────────────────────────────────────────
create table if not exists public.line_chats (
  chat_id    text primary key,
  kind       text not null default 'group' check (kind in ('group', 'room')),
  label      text not null default '',
  active     boolean not null default true,
  joined_at  timestamptz not null default now(),
  left_at    timestamptz
);

comment on table public.line_chats is
  'กลุ่ม LINE ที่บอทถูกเชิญเข้าไป — ระบบเก็บเลขกลุ่มเองตอนเข้ากลุ่ม (รอบที่ 261)';

-- ─── ใครในระบบคือ LINE คนไหน ────────────────────────────────────
create table if not exists public.line_users (
  employee_id  uuid primary key references public.employees(id) on delete cascade,
  line_user_id text not null unique,
  display_name text not null default '',
  linked_at    timestamptz not null default now()
);

comment on table public.line_users is
  'ผูกพนักงานกับบัญชี LINE เพื่อแท็กรายคนตอนงานเลยกำหนด — ผูกเองด้วยรหัสยืนยัน (รอบที่ 261)';

-- ─── รหัสยืนยันตัวครั้งเดียว ───────────────────────────────────
create table if not exists public.line_link_codes (
  code        text primary key,
  employee_id uuid not null references public.employees(id) on delete cascade,
  made_at     timestamptz not null default now(),
  expires_at  timestamptz not null,
  used_at     timestamptz
);

create index if not exists line_link_codes_emp on public.line_link_codes (employee_id);

comment on table public.line_link_codes is
  'รหัสที่พนักงานส่งให้บอทเพื่อบอกว่าตัวเองเป็นใคร — ใช้ได้ครั้งเดียวและหมดอายุ (รอบที่ 261)';

-- ─── สิทธิ์: อ่านได้เท่าที่ควรรู้ เขียนได้เฉพาะฝั่งเซิร์ฟเวอร์ ───
alter table public.line_chats      enable row level security;
alter table public.line_users      enable row level security;
alter table public.line_link_codes enable row level security;

drop policy if exists line_chats_read on public.line_chats;
create policy line_chats_read on public.line_chats for select to authenticated
  using (public.has_role('hr') or public.has_role('ceo'));

/* เห็นได้ว่าตัวเองผูกไว้แล้วหรือยัง คนอื่นเป็นเรื่องของฝ่ายบุคคล */
drop policy if exists line_users_read on public.line_users;
create policy line_users_read on public.line_users for select to authenticated
  using (employee_id = public.my_employee_id() or public.has_role('hr') or public.has_role('ceo'));

/* รหัสของตัวเองเท่านั้น — เห็นของคนอื่นเมื่อไรก็สวมรอยผูกบัญชีแทนเขาได้ */
drop policy if exists line_link_codes_read on public.line_link_codes;
create policy line_link_codes_read on public.line_link_codes for select to authenticated
  using (employee_id = public.my_employee_id());

/* ขอรหัสของตัวเอง — ใบเก่าที่ยังไม่ใช้ถูกยกเลิกทิ้ง ไม่ให้มีรหัสค้างหลายใบ */
create or replace function public.line_link_code()
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_me   uuid := public.my_employee_id();
  v_code text;
begin
  if v_me is null then
    return jsonb_build_object('ok', false, 'reason', 'no_account');
  end if;
  if exists (select 1 from public.line_users u where u.employee_id = v_me) then
    return jsonb_build_object('ok', false, 'reason', 'already_linked');
  end if;

  delete from public.line_link_codes where employee_id = v_me and used_at is null;
  /* หกหลักพอสำหรับรหัสที่มีอายุสิบนาทีและใช้ได้ครั้งเดียว */
  v_code := lpad((floor(random() * 1000000))::int::text, 6, '0');
  insert into public.line_link_codes (code, employee_id, expires_at)
  values (v_code, v_me, now() + interval '10 minutes');

  return jsonb_build_object('ok', true, 'code', v_code, 'minutes', 10);
end $function$;

revoke all on function public.line_link_code() from public, anon;
grant execute on function public.line_link_code() to authenticated;

comment on function public.line_link_code() is
  'ขอรหัสยืนยันเพื่อผูกบัญชี LINE ของตัวเองกับบอท (รอบที่ 261)';
