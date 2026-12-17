/* ═══════════════════════════════════════════════════════════════════
   รอบที่ 376 · ถ่ายเซลฟี่โอทีตอนออฟไลน์ (หลังบ้าน)

   เจ้าของเคาะ (17 ธ.ค. 69): ทำ offline capture แบบ "ติดธงเสมอ"
     - ไม่มีเน็ตตอนถึงคิว → ถ่ายเก็บไว้ในเครื่อง (ภาพ+พิกัด+เวลาอุปกรณ์)
       แล้วอัปขึ้นเมื่อมีเน็ต
     - รูปที่ถ่ายตอนออฟไลน์ "ติดธงให้ตรวจเสมอ" (เวลาอุปกรณ์เชื่อ 100% ไม่ได้)
     - ต้องส่งขึ้นภายใน offline_grace_min (ปริยาย 120 = 2 ชม.) หลังจบโอที
       เลยนั้นถือว่าพลาด
     - หน้าอนุมัติเห็นป้าย "ถ่ายตอนออฟไลน์" + เวลาที่ถ่าย (อุปกรณ์) + เวลาที่ส่งขึ้นจริง

   เวลาเซิร์ฟเวอร์ยังเป็นหลักเสมอ:
     - taken_at = เวลาเซิร์ฟเวอร์ตอนอัปขึ้น (= เวลาที่ส่งขึ้นจริง)
     - client_taken_at = เวลาที่อุปกรณ์บอกว่าถ่าย (ประกอบการตรวจเท่านั้น ติดธงอยู่แล้ว)
     - กติกา 2 ชม. วัดด้วยเวลาเซิร์ฟเวอร์ล้วน

   ไฟล์นี้:
     - คอลัมน์ offline + client_taken_at (shot)
     - offline_grace_min ใน ot_adjust_cfg (ค่าตั้งได้ ปริยาย 120)
     - ot_selfie_submit: รับรูปออฟไลน์ (ติดธง + กติกา 2 ชม.)
     - ot_selfie_review: ส่ง offline + client_taken_at ให้ผู้อนุมัติ
   ═══════════════════════════════════════════════════════════════════ */

begin;

-- ─── 1) คอลัมน์ใหม่ของช็อต ───────────────────────────────────────
/* offline = ถ่ายตอนไม่มีเน็ตแล้วอัปทีหลัง (ติดธงเสมอ) */
alter table public.ot_selfie_shots add column if not exists offline boolean not null default false;
/* เวลาที่อุปกรณ์บอกว่าถ่าย — ใช้ประกอบการตรวจเท่านั้น (เชื่อ 100% ไม่ได้) */
alter table public.ot_selfie_shots add column if not exists client_taken_at timestamptz;

-- ─── 2) ค่าตั้งได้: offline_grace_min (ส่งขึ้นช้าสุดหลังจบโอที) ────
/* offline_grace_min = รูปออฟไลน์ต้องอัปขึ้นภายในกี่นาทีหลังจบโอที เลยนั้น = พลาด */
/* เพิ่ม OUT param = เปลี่ยนชนิดผลลัพธ์ ต้องทิ้งของเดิมก่อน (create or replace ทำไม่ได้) */
drop function if exists public.ot_adjust_cfg();
create or replace function public.ot_adjust_cfg(
  out remind_min            int,
  out late_min              int,
  out flag_streak           int,
  out extend_max_min        int,
  out extend_not_after_min  int,
  out holiday_lead_req      boolean,
  out offline_grace_min     int)
language sql stable security definer set search_path = '' as $function$
  select
    coalesce((select (data->'otAdjust'->>'remindMin')::int
                from public.system_settings order by updated_at desc limit 1), 3),
    coalesce((select (data->'otAdjust'->>'lateMin')::int
                from public.system_settings order by updated_at desc limit 1), 30),
    coalesce((select (data->'otAdjust'->>'flagStreak')::int
                from public.system_settings order by updated_at desc limit 1), 2),
    coalesce((select (data->'otAdjust'->>'extendMaxMin')::int
                from public.system_settings order by updated_at desc limit 1), 120),
    coalesce((select (data->'otAdjust'->>'extendNotAfterMin')::int
                from public.system_settings order by updated_at desc limit 1), 360),
    coalesce((select (data->'otAdjust'->>'holidayLeadRequired')::boolean
                from public.system_settings order by updated_at desc limit 1), true),
    coalesce((select (data->'otAdjust'->>'offlineGraceMin')::int
                from public.system_settings order by updated_at desc limit 1), 120);
$function$;

grant execute on function public.ot_adjust_cfg() to authenticated;
comment on function public.ot_adjust_cfg() is
  'ค่าตั้งได้ของชุดจบก่อน/ต่อเวลาโอที + offline_grace_min — ค่าปริยายรอเจ้าของเคาะ (รอบ 368/376)';

-- ─── 3) ot_selfie_submit — รับรูปออฟไลน์ (ติดธง + กติกา 2 ชม.) ────
/* เพิ่มพารามิเตอร์ (p_offline, p_client_taken_at) = ลายเซ็นใหม่ ต้องทิ้งตัวเดิมก่อน
   ไม่งั้นได้ฟังก์ชันซ้อน 2 ตัว (overload) PostgREST เลือกตัวเก่าที่ไม่มีออฟไลน์ */
drop function if exists public.ot_selfie_submit(
  uuid, double precision, double precision, double precision, text, text, text);

create or replace function public.ot_selfie_submit(
  p_prompt     uuid,
  p_lat        double precision default null,
  p_lng        double precision default null,
  p_acc        double precision default null,
  p_device     text default 'mobile',
  p_image_path text default '',
  p_image_hash text default '',
  p_offline        boolean default false,
  p_client_taken_at timestamptz default null)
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
  v_offl   boolean := false;
  v_client timestamptz := null;
  v_endmin int;
  v_otend  timestamptz;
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

  if p_offline then
    /* ── รูปออฟไลน์: ติดธงเสมอ + ต้องอัปขึ้นภายใน offline_grace_min หลังจบโอที ── */
    v_offl := true; v_flag := true;
    /* เวลาจบโอที: ใช้เวลาเซิร์ฟเวอร์ตอนกดจบถ้ามี ไม่งั้นคำนวณจากนาทีเลิก (จริง/ต่อ/ที่ขอ) */
    v_endmin := coalesce(
      v_ot.actual_end_min,
      nullif(case when v_ot.extended_end_min > v_ot.start_min then v_ot.extended_end_min else 0 end, 0),
      v_ot.end_min);
    if v_endmin <= v_ot.start_min then v_endmin := v_endmin + 1440; end if;  -- ข้ามเที่ยงคืน
    v_otend := coalesce(
      v_ot.ended_at,
      (v_ot.work_date::timestamp at time zone 'Asia/Bangkok') + make_interval(mins => v_endmin));
    if v_now > v_otend + make_interval(mins => v_adj.offline_grace_min) then
      update public.ot_selfie_prompts set status = 'missed' where id = p_prompt and status = 'open';
      return jsonb_build_object('ok', false, 'reason', 'too_late_offline');
    end if;
    /* เวลาที่อุปกรณ์บอกว่าถ่าย — เก็บไว้ประกอบการตรวจ (กันค่าอนาคต) */
    if p_client_taken_at is not null and p_client_taken_at <= v_now then
      v_client := p_client_taken_at;
    end if;
  else
    /* ── ออนไลน์: เวลาเซิร์ฟเวอร์อย่างเดียว — ยังไม่ถึงคิว ปฏิเสธ · เลยหน้าต่างเข้าช่วง "ถ่ายช้า" ── */
    if v_now < v_pr.due_at then
      return jsonb_build_object('ok', false, 'reason', 'not_yet');
    end if;
    if v_now > v_pr.deadline_at then
      if v_now <= v_pr.due_at + make_interval(mins => v_adj.late_min) then
        v_late := true; v_flag := true;
      else
        update public.ot_selfie_prompts set status = 'missed' where id = p_prompt and status = 'open';
        return jsonb_build_object('ok', false, 'reason', 'too_late');
      end if;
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
  /* ออฟไลน์ — นำหน้าสุด (ผู้อนุมัติเห็นว่าออฟไลน์ก่อนเสมอ) */
  if v_offl then
    v_why := case when v_why = '' then 'offline' else 'offline+' || v_why end;
  end if;

  insert into public.ot_selfie_shots (
    prompt_id, ot_id, employee_id, taken_at, client_taken_at, lat, lng, acc, dist_m,
    geo_status, device, reference, flagged, late, offline, flag_reason, image_path, image_hash)
  values (
    p_prompt, v_ot.id, v_emp, v_now, v_client, p_lat, p_lng, p_acc,
    case when v_dist is null then null else round(v_dist) end,
    v_geo, v_device, v_ref, v_flag, v_late, v_offl, v_why,
    left(coalesce(p_image_path, ''), 500), left(coalesce(p_image_hash, ''), 128));

  update public.ot_selfie_prompts set status = 'done' where id = p_prompt;

  return jsonb_build_object(
    'ok', true, 'seq', v_pr.seq, 'geo', v_geo,
    'dist', case when v_dist is null then null else round(v_dist) end,
    'flagged', v_flag, 'late', v_late, 'offline', v_offl, 'why', v_why, 'reference', v_ref);
end $function$;

grant execute on function public.ot_selfie_submit(
  uuid, double precision, double precision, double precision, text, text, text,
  boolean, timestamptz) to authenticated;

-- ─── 4) ot_selfie_review — ส่ง offline + client_taken_at ให้ผู้อนุมัติ ─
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
  client_taken_at timestamptz,
  dist_m      numeric,
  geo_status  text,
  device      text,
  reference   boolean,
  flagged     boolean,
  late        boolean,
  offline     boolean,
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
           s.taken_at, s.client_taken_at, s.dist_m, s.geo_status, s.device, s.reference,
           s.flagged, coalesce(s.late, false), coalesce(s.offline, false), s.flag_reason, s.image_path,
           (select e.photo_path from public.employees e where e.id = v_ot.employee_id),
           v_area.lat, v_area.lng, v_area.radius_m
      from public.ot_selfie_prompts pr
      left join public.ot_selfie_shots s on s.prompt_id = pr.id
     where pr.ot_id = p_ot
     order by pr.seq;
end $function$;

grant execute on function public.ot_selfie_review(uuid) to authenticated;

comment on function public.ot_selfie_review(uuid) is
  'คิว+รูปเซลฟี่ + ถ่ายช้า/เหตุผลพลาด/ออฟไลน์ + พิกัดจุดบริษัท สำหรับผู้อนุมัติ/ผู้บริหาร/ฝ่ายบุคคล (รอบที่ 376)';

commit;
