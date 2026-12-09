/*
 * รอบที่ 276 — ความปลอดภัยรอบ 4 ข้อ R4-04
 *
 * ปัญหา: รอบ 275 อุดช่องสลับไอพีด้วยการล็อกบัญชีทั้งใบเมื่อถูกยิงจากหลายที่มา
 * ผลข้างเคียงที่พิสูจน์แล้วตอนตรวจรอบ 4 — ใครก็กดให้บัญชีคนอื่นใช้ไม่ได้ 30 นาที
 * ได้ด้วยการใส่รหัสผิด 12 ครั้งจาก 3 ไอพี เหยื่อที่ใส่รหัสถูกก็ยังโดน 429
 *
 * ทางที่เลือก (เจ้าของสั่ง): คงการป้องกันไว้ทั้งหมด แล้วเพิ่มช่องให้ฝ่ายบุคคลปลดล็อกให้
 * ไม่ลดเงื่อนไขด่านใด ๆ ไม่แตะโควตาต่อที่มา (login_tries / api_rate) เลย
 *   - ปลดล็อกได้แค่ "ชั้นบัญชี" ซึ่งเป็นชั้นที่คนนอกทำให้เกิดได้
 *   - ชั้นที่มาของคำขอยังนับต่อ คนที่กำลังยิงอยู่จึงยังถูกกันเหมือนเดิม
 *
 * ทุกอย่างอยู่ในฟังก์ชัน SECURITY DEFINER ที่ถามสิทธิ์จาก auth.uid() เอง
 * ไม่เชื่อค่าที่ส่งมาจากหน้าจอ และไม่ต้องใช้กุญแจ service role
 */

begin;

/* ── 1. ใครปลดล็อกได้ ────────────────────────────────────────── */

/*
 * ฝ่ายบุคคลหรือผู้บริหารเท่านั้น และต้องไม่ใช่บัญชีของตัวเอง
 *
 * ห้ามปลดล็อกบัญชีตัวเอง เพราะคนที่เพิ่งผ่านด่านล็อกอินมาแล้วไม่ได้ติดล็อกอยู่
 * ถ้าติดล็อกจริงก็เข้ามาเรียกฟังก์ชันนี้ไม่ได้ตั้งแต่ต้น กติกานี้จึงไม่ทำให้ใครตกค้าง
 * แต่กันไม่ให้คนที่ยืม session ของฝ่ายบุคคลไปปลดล็อกวนเพื่อเดารหัสของตัวเองต่อ
 * (กติกาเดียวกับ can_set_account ที่ห้ามฝ่ายบุคคลแก้บัญชีตัวเอง)
 */
create or replace function public.may_unlock_account(p_username text)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_me uuid := auth.uid();
  v_target uuid;
begin
  if v_me is null then return 'no_session'; end if;
  if not (public.has_role('hr') or public.has_role('ceo')) then return 'not_hr'; end if;

  select user_id into v_target
    from public.user_accounts
   where lower(username) = lower(btrim(p_username));
  if v_target is null then return 'no_account'; end if;
  if v_target = v_me then return 'not_self'; end if;

  return 'ok';
end $$;

revoke all on function public.may_unlock_account(text) from anon;

/* ── 2. รายการบัญชีที่ติดล็อกอยู่ ─────────────────────────────── */

/*
 * หน้าจอฝ่ายบุคคลต้องเห็นว่าใครติดล็อกอยู่ ไม่ใช่รอให้คนโทรมาบอก
 * คืนเฉพาะที่ยังติดอยู่จริง ณ ตอนถาม และไม่คืนรหัสผ่านหรือค่าลับใด ๆ
 *
 * นับจำนวนที่มาที่ยิงเข้ามาด้วย (ไม่บอกเลขที่อยู่) ฝ่ายบุคคลจึงแยกออกว่า
 * "ลืมรหัสเองจากเครื่องเดียว" ต่างจาก "ถูกยิงจากหลายที่" ซึ่งต้องแจ้งผู้ดูแล
 */
create or replace function public.locked_accounts()
returns table (username text, locked_until timestamptz, lock_level int, sources int, tries int)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not (public.has_role('hr') or public.has_role('ceo')) then return; end if;

  return query
    select a.username,
           a.locked_until,
           coalesce(a.lock_level, 0)::int,
           (select count(distinct p.who)::int from public.login_pairs p
             where lower(p.username) = lower(a.username) and p.who <> '*'),
           (select coalesce(sum(p.tries), 0)::int from public.login_pairs p
             where lower(p.username) = lower(a.username) and p.who <> '*')
      from public.user_accounts a
     where a.locked_until is not null
       and a.locked_until > now()
     order by a.locked_until desc;
end $$;

revoke all on function public.locked_accounts() from anon;

/* ── 3. ปลดล็อก ──────────────────────────────────────────────── */

/*
 * ต้องระบุเหตุผลทุกครั้ง และเหตุผลต้องยาวพอจะอ่านรู้เรื่อง
 * เพราะรายการนี้คือหลักฐานว่าใครเป็นคนยืนยันตัวตนของเจ้าของบัญชี
 * ของเดิมไม่มีช่องทางนี้เลย ถ้าไม่บังคับให้เขียน ประวัติจะเหลือแค่ "ปลดล็อก" เปล่า ๆ
 *
 * ล้างเฉพาะชั้นบัญชี
 *   user_accounts.locked_until / lock_level / failed_attempts
 *   login_pairs ของชื่อนี้ (ทั้งแถวรายที่มาและแถว who='*')
 * ไม่แตะ login_tries (ชั้นที่มาของคำขอ) และไม่แตะ api_rate (โควตาเรียก API)
 * คนที่กำลังยิงอยู่จึงยังติดด่านของตัวเองต่อไปตามเดิม
 */
create or replace function public.unlock_account(p_username text, p_reason text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_gate text := public.may_unlock_account(p_username);
  v_name text := lower(btrim(p_username));
  v_reason text := btrim(coalesce(p_reason, ''));
  v_acc record;
  v_pairs int;
begin
  if v_gate <> 'ok' then return jsonb_build_object('ok', false, 'reason', v_gate); end if;
  if length(v_reason) < 10 then
    return jsonb_build_object('ok', false, 'reason', 'reason_required');
  end if;

  select user_id, username, locked_until, coalesce(lock_level, 0) as lock_level
    into v_acc
    from public.user_accounts
   where lower(username) = v_name;

  delete from public.login_pairs where lower(username) = v_name;
  get diagnostics v_pairs = row_count;

  update public.user_accounts
     set locked_until = null, lock_level = 0, failed_attempts = 0
   where user_id = v_acc.user_id;

  insert into public.audit_log (actor, action, target, detail)
  values (auth.uid(), 'account.unlocked', v_acc.user_id,
          jsonb_build_object(
            'บัญชี', v_acc.username,
            'เหตุผล', v_reason,
            'ล็อกถึง', v_acc.locked_until,
            'ระดับ', v_acc.lock_level,
            'ล้างแถวด่าน', v_pairs));

  return jsonb_build_object('ok', true, 'username', v_acc.username, 'cleared', v_pairs);
end $$;

revoke all on function public.unlock_account(text, text) from anon;

/* ── 4. สภาพล็อกของบัญชี สำหรับฝั่งเซิร์ฟเวอร์ ─────────────────── */

/*
 * มีไว้ให้เส้นทางล็อกอินรู้ว่า "การผิดครั้งนี้ทำให้บัญชีถูกล็อกทั้งใบ" หรือไม่
 * เพื่อเขียนบรรทัดแจ้งเตือนลง stderr ให้ระบบแจ้งเตือนจับคำได้ (R4-04)
 * ของเดิมรู้แค่ว่าต้องรออีกกี่วินาที ซึ่งปนกันระหว่างล็อกรายที่มากับล็อกทั้งบัญชี
 *
 * ไม่เปิดให้ anon และ authenticated เรียก เพราะคำตอบบอกได้ว่าชื่อนี้มีบัญชีจริง
 * เรียกด้วยกุญแจ service role จากฝั่งเซิร์ฟเวอร์เท่านั้น
 */
create or replace function public.account_lock_state(p_username text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
           'locked_until', a.locked_until,
           'lock_level', coalesce(a.lock_level, 0),
           'account_locked', (a.locked_until is not null and a.locked_until > now()))
    from public.user_accounts a
   where lower(a.username) = lower(btrim(p_username))
$$;

revoke all on function public.account_lock_state(text) from anon, authenticated, public;

commit;
