/* ═══════════════════════════════════════════════════════════════════
   รอบที่ 372 · ถ่ายช้า / พลาด / เหตุผลที่พลาด (หลังบ้านเฟสถัดไปของเซลฟี่โอที)

   เจ้าของเคาะกติกาถ่ายไม่ทัน (ดู ot_adjust_cfg รอบ 368):
     - ถ่ายภายในหน้าต่างปกติ (window_min = 10) → ปกติ
     - เลยหน้าต่าง แต่ยังไม่เกิน late_min (30) นาทีจากเวลาเตือน → รับไว้ ติดป้าย "ถ่ายช้า"
     - เกิน late_min → พลาด (พนักงานพิมพ์เหตุผลเก็บไว้ได้ โชว์ให้ผู้อนุมัติ)
   หน้าอนุมัติขึ้น "ควรตรวจ" เมื่อพลาด/ติดธง ≥ flag_streak (2) — นับที่หน้าจอ

   ไฟล์นี้ (หลังบ้าน):
     - คอลัมน์ late (shot) + miss_reason (prompt)
     - ot_selfie_submit: เพิ่มช่วง "ถ่ายช้า"
     - ot_selfie_miss_reason(): พนักงานบันทึกเหตุผลที่พลาดของคิวตัวเอง
     - ot_selfie_review: ส่ง late + miss_reason ให้ผู้อนุมัติ
   ═══════════════════════════════════════════════════════════════════ */

begin;

-- ─── 1) คอลัมน์ใหม่ ──────────────────────────────────────────────
/* late = ถ่ายช้า (เลยหน้าต่างปกติแต่ยังไม่เกิน late_min) */
alter table public.ot_selfie_shots add column if not exists late boolean not null default false;
/* เหตุผลที่พนักงานพิมพ์เมื่อพลาดคิว — โชว์ให้ผู้อนุมัติ */
alter table public.ot_selfie_prompts add column if not exists miss_reason text not null default '';

-- ─── 2) ot_selfie_submit — เพิ่มช่วง "ถ่ายช้า" ───────────────────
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
  v_adj    record;
  v_accmax numeric := public.gps_acc_max();
  v_area   public.work_areas;
  v_device text := case when p_device = 'desktop' then 'desktop' else 'mobile' end;
  v_ref    boolean := (v_device = 'desktop');
  v_geo    text;
  v_dist   numeric := null;
  v_flag   boolean := false;
  v_late   boolean := false;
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

  select * into v_adj from public.ot_adjust_cfg();
  /* เวลาเซิร์ฟเวอร์อย่างเดียว — ยังไม่ถึงคิว ปฏิเสธ · เลยหน้าต่างปกติเข้าช่วง "ถ่ายช้า" */
  if v_now < v_pr.due_at then
    return jsonb_build_object('ok', false, 'reason', 'not_yet');
  end if;
  if v_now > v_pr.deadline_at then
    /* ยังไม่เกิน late_min นาทีจากเวลาเตือน → รับไว้ ติดป้ายถ่ายช้า · เกินนั้น = พลาด */
    if v_now <= v_pr.due_at + make_interval(mins => v_adj.late_min) then
      v_late := true; v_flag := true;
    else
      update public.ot_selfie_prompts set status = 'missed' where id = p_prompt and status = 'open';
      return jsonb_build_object('ok', false, 'reason', 'too_late');
    end if;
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

  /* ถ่ายช้า — นำหน้าเหตุผลอื่น ๆ (ผู้อนุมัติเห็นว่าช้าก่อน) */
  if v_late then
    v_why := case when v_why = '' then 'late' else 'late+' || v_why end;
  end if;

  insert into public.ot_selfie_shots (
    prompt_id, ot_id, employee_id, taken_at, lat, lng, acc, dist_m,
    geo_status, device, reference, flagged, late, flag_reason, image_path, image_hash)
  values (
    p_prompt, v_ot.id, v_emp, v_now, p_lat, p_lng, p_acc,
    case when v_dist is null then null else round(v_dist) end,
    v_geo, v_device, v_ref, v_flag, v_late, v_why,
    left(coalesce(p_image_path, ''), 500), left(coalesce(p_image_hash, ''), 128));

  update public.ot_selfie_prompts set status = 'done' where id = p_prompt;

  return jsonb_build_object(
    'ok', true, 'seq', v_pr.seq, 'geo', v_geo,
    'dist', case when v_dist is null then null else round(v_dist) end,
    'flagged', v_flag, 'late', v_late, 'why', v_why, 'reference', v_ref);
end $function$;

-- ─── 3) เหตุผลที่พลาด — พนักงานบันทึกเองของคิวตัวเอง ──────────────
/* ได้เฉพาะคิวของตัวเองที่พลาดแล้ว (ยังไม่ได้ถ่าย) — ไม่แก้สถานะ แค่เก็บเหตุผลให้ผู้อนุมัติ */
create or replace function public.ot_selfie_miss_reason(p_prompt uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare
  v_emp uuid := public.my_employee_id();
  v_pr  public.ot_selfie_prompts;
  v_ot  public.ot_requests;
begin
  if v_emp is null then return jsonb_build_object('ok', false, 'reason', 'no_account'); end if;
  select * into v_pr from public.ot_selfie_prompts where id = p_prompt;
  if v_pr.id is null then return jsonb_build_object('ok', false, 'reason', 'no_prompt'); end if;
  select * into v_ot from public.ot_requests where id = v_pr.ot_id;
  if v_ot.employee_id <> v_emp then return jsonb_build_object('ok', false, 'reason', 'not_yours'); end if;
  if v_pr.status <> 'missed' then return jsonb_build_object('ok', false, 'reason', 'not_missed'); end if;
  update public.ot_selfie_prompts set miss_reason = left(coalesce(p_reason, ''), 300) where id = p_prompt;
  return jsonb_build_object('ok', true);
end $function$;

grant execute on function public.ot_selfie_miss_reason(uuid, text) to authenticated;

-- ─── 4) ot_selfie_review — ส่ง late + miss_reason ให้ผู้อนุมัติ ──
drop function if exists public.ot_selfie_review(uuid);

create function public.ot_selfie_review(p_ot uuid)
returns table(
  seq         int,
  kind        text,
  due_at      timestamptz,
  deadline_at timestamptz,
  prompt_status text,
  miss_reason text,
  taken_at    timestamptz,
  dist_m      numeric,
  geo_status  text,
  device      text,
  reference   boolean,
  flagged     boolean,
  late        boolean,
  flag_reason text,
  image_path  text,
  photo_path  text,
  office_lat      double precision,
  office_lng      double precision,
  office_radius_m int)
language plpgsql stable security definer set search_path = '' as $function$
declare
  v_ot   public.ot_requests;
  v_area public.work_areas;
begin
  select * into v_ot from public.ot_requests where id = p_ot;
  if v_ot.id is null then return; end if;
  /* เฉพาะผู้ถือบทบาทผู้อนุมัติของใบนี้ · ผู้บริหาร · ฝ่ายบุคคล */
  if not (public.has_role(v_ot.approver_role) or public.has_role('ceo') or public.has_role('hr')) then
    return;
  end if;

  /* พิกัดจุดบริษัท เปิดเฉพาะงานแบบ office — ไม่เผยพิกัดบ้าน/หน้างาน (รอบ 367) */
  if v_ot.place = 'office' then
    select * into v_area from public.work_areas where active limit 1;
  end if;

  return query
    select pr.seq, pr.kind, pr.due_at, pr.deadline_at, pr.status, pr.miss_reason,
           s.taken_at, s.dist_m, s.geo_status, s.device, s.reference,
           s.flagged, coalesce(s.late, false), s.flag_reason, s.image_path,
           (select e.photo_path from public.employees e where e.id = v_ot.employee_id),
           v_area.lat, v_area.lng, v_area.radius_m
      from public.ot_selfie_prompts pr
      left join public.ot_selfie_shots s on s.prompt_id = pr.id
     where pr.ot_id = p_ot
     order by pr.seq;
end $function$;

grant execute on function public.ot_selfie_review(uuid) to authenticated;

comment on function public.ot_selfie_review(uuid) is
  'คิว+รูปเซลฟี่ + ถ่ายช้า/เหตุผลพลาด + พิกัดจุดบริษัท สำหรับผู้อนุมัติ/ผู้บริหาร/ฝ่ายบุคคล (รอบที่ 372)';

commit;
