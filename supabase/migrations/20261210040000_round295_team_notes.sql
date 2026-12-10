/*
 * รอบที่ 295 — ทีมคอมเมนต์และปักหมุดบนไฟล์ของรอบตรวจงานได้
 *
 * ที่มา: เทียบ ERP_Test กับ main (Issue #1 · 9 ธ.ค. 2569) เจอว่าของเดิมใน ERP_Test
 * PM ปักหมุดและเขียนคอมเมนต์บนไฟล์ตอนตีกลับงานได้ แต่ใน main ทำไม่ได้เลย
 * ตาราง review_comments เปิดให้คนที่ล็อกอินแค่ select กับ update (ช่อง "แก้แล้ว")
 * ไม่มีสิทธิ์ insert ทางเดียวที่คอมเมนต์เข้าได้คือฟังก์ชันของฝั่งลูกค้า
 * PM จึงตีกลับได้แค่พิมพ์เหตุผลรวมหนึ่งก้อน ชี้จุดบนไฟล์ไม่ได้
 *
 * กติกาของรอบนี้
 *   1) บันทึกของทีมเป็น "เรื่องภายใน" ลูกค้าไม่เห็น — review_open คัดเฉพาะ by_client
 *   2) เขียนได้เฉพาะคนที่แก้งานโครงการได้ (can_edit_pm) และต้องเป็นชื่อตัวเอง
 *      by_id = auth.uid() · by_client = false บังคับไว้ที่นโยบาย ไม่ใช่แค่หน้าจอ
 *   3) แก้และลบได้เฉพาะบันทึกของตัวเอง — ของลูกค้าแตะไม่ได้เหมือนเดิม (ทริกเกอร์รอบที่ 116)
 *      และคนถือลิงก์ลูกค้าแตะบันทึกของทีมไม่ได้ (ด่าน by_client ของรอบที่ 291)
 *   4) by_id ผูกกับทะเบียนบัญชีแบบ on delete restrict ตามกติกาของรอบที่ 292
 *      ลบบัญชีที่ยังมีบันทึกผูกอยู่ไม่ได้ ต้องปิดบัญชีแทน
 */

begin;

-- ═══ 1. ใครเขียนบันทึกนี้ ═══════════════════════════════════════════
alter table public.review_comments
  add column if not exists by_id uuid;

alter table public.review_comments
  drop constraint if exists review_comments_by_id_account_fkey;
alter table public.review_comments
  add constraint review_comments_by_id_account_fkey
  foreign key (by_id) references public.user_accounts(user_id) on delete restrict;

comment on column public.review_comments.by_id is
  'บัญชีของคนในบริษัทที่เขียนบันทึกนี้ — ว่างคือคอมเมนต์ที่มาจากลิงก์ลูกค้า (รอบที่ 295)';

-- ═══ 2. สิทธิ์เขียนและลบของฝั่งทีม ═════════════════════════════════
grant insert, delete on public.review_comments to authenticated;

drop policy if exists review_comments_team_write on public.review_comments;
create policy review_comments_team_write on public.review_comments
  for insert to authenticated
  with check (
    public.can_edit_pm()
    /* ปลอมเป็นคอมเมนต์ของลูกค้าไม่ได้ และปลอมเป็นชื่อคนอื่นไม่ได้ */
    and by_client = false
    and by_id = auth.uid()
    /* ต้องเป็นไฟล์ในรอบเดียวกันเท่านั้น */
    and exists (select 1 from public.review_files f
                 where f.id = review_comments.file_id and f.round_id = review_comments.round_id)
  );

drop policy if exists review_comments_team_del on public.review_comments;
create policy review_comments_team_del on public.review_comments
  for delete to authenticated
  using (public.can_edit_pm() and by_client = false and by_id = auth.uid());

/* ทริกเกอร์เดิม (รอบที่ 116) ห้ามคนในบริษัทแก้ข้อความของลูกค้า
   ของใหม่: ยอมให้แก้ข้อความของ "บันทึกตัวเองที่ไม่ใช่ของลูกค้า" ได้
   ช่อง by_client กับ by_id ยังห้ามแก้ทุกกรณี ไม่ให้ย้ายเจ้าของบันทึกได้ */
create or replace function public.review_comment_keep() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_client boolean := coalesce(current_setting('maz.review_client', true), '') = 'on';
  v_mine   boolean := old.by_client = false and old.by_id is not null and old.by_id = auth.uid();
begin
  if new.by_client is distinct from old.by_client or new.by_id is distinct from old.by_id then
    raise exception 'ย้ายเจ้าของบันทึกไม่ได้'
      using errcode = 'check_violation';
  end if;

  if not v_client and not v_mine
     and (new.tx is distinct from old.tx or new.author is distinct from old.author
          or new.file_id is distinct from old.file_id or new.at is distinct from old.at) then
    raise exception 'ข้อความของลูกค้าแก้ไม่ได้ แก้ได้เฉพาะสถานะว่าแก้แล้ว'
      using errcode = 'check_violation';
  end if;
  return new;
end $$;

-- ═══ 3. ลูกค้าไม่เห็นบันทึกของทีม ═══════════════════════════════════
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
        from public.review_comments c
       where c.round_id = v_r.id
         /* รอบที่ 295 — บันทึกของทีมเป็นเรื่องภายใน ลูกค้าไม่ต้องเห็น */
         and c.by_client), '[]'::jsonb));
end $$;
commit;
