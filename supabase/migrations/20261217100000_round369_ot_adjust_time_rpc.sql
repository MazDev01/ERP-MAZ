/* ═══════════════════════════════════════════════════════════════════
   รอบที่ 369 · ชุดจบก่อน/ต่อเวลาโอที — เฟส 2 (RPC กดจบ/ต่อเวลา)

   ต่อจากเฟส 1 (รอบ 368) ที่วางตาราง+ค่าตั้งได้ไว้แล้ว เฟสนี้ทำตรรกะ:
     ot_end_early(p_ot)              — พนักงานกด "จบก่อนเวลา"
     ot_extend(p_ot, p_add, p_note)  — พนักงานกด "ต่อเวลา"

   ทั้งคู่: ยึดเวลาเซิร์ฟเวอร์ · บันทึก ot_time_events เป็นหลักฐาน ·
   สร้างคิวถ่ายเซลฟี่ kind='adjust' ให้ถ่ายยืนยันทันที (คืน prompt id ให้เปิดกล้อง)
   ไม่ตัด/เพิ่มชั่วโมงอัตโนมัติ — ผู้อนุมัติเคาะชั่วโมงจริงทีหลัง

   ยังไม่รวมในรอบนี้ (เฟสถัดไป): ถ่ายช้า 10→30 นาที, พลาด, เตือนซ้ำ,
   นับ "ควรตรวจ", offline, กฎวันหยุดต้องยื่นล่วงหน้า (holiday_lead_req)
   ═══════════════════════════════════════════════════════════════════ */

begin;

-- ─── คอลัมน์เวลาเลิกใหม่เมื่อ "ต่อเวลา" ───
/* เก็บแยกจาก end_min (= เวลาที่ขอไว้เดิม) เพราะ lock_ot_edit กัน end_min ไว้
   เวลาเลิกที่ใช้จริง = coalesce(extended_end_min, end_min) */
alter table public.ot_requests add column if not exists extended_end_min int;

-- ─── ตัวช่วย: สร้างคิวถ่ายเซลฟี่ยืนยันตอนปรับเวลา (kind='adjust') ───
/* คืน id ของคิว · due ทันที หน้าต่างถ่ายตาม ot_selfie_cfg().window_min
   seq ต่อจากคิวเดิมของใบ (ไม่ชน unique(ot_id,seq)) */
create or replace function public.ot_adjust_prompt(p_ot uuid)
returns uuid language plpgsql security definer set search_path = '' as $function$
declare
  v_seq int;
  v_win int;
  v_id  uuid;
begin
  select coalesce(max(seq), 0) + 1 into v_seq from public.ot_selfie_prompts where ot_id = p_ot;
  select window_min into v_win from public.ot_selfie_cfg();
  insert into public.ot_selfie_prompts (ot_id, seq, kind, due_at, deadline_at)
    values (p_ot, v_seq, 'adjust', now(), now() + make_interval(mins => v_win))
    returning id into v_id;
  return v_id;
end $function$;

-- ─── กดจบก่อนเวลา ────────────────────────────────────────────────
/* เงื่อนไข: เป็นเจ้าของใบ · ใบอนุมัติแล้ว · ยังไม่เคยปิด · ตอนนี้อยู่ระหว่างช่วงโอที
   เวลาจบจริง = เวลาเซิร์ฟเวอร์ตอนกด (ตามปฏิทินไทย) */
create or replace function public.ot_end_early(p_ot uuid)
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare
  v_emp     uuid := public.my_employee_id();
  v_ot      public.ot_requests;
  v_now     timestamptz := now();
  v_start   timestamptz;
  v_eff     int;
  v_dur     int;
  v_cur_end timestamptz;
  v_new_end int;
  v_event   uuid;
  v_prompt  uuid;
begin
  if v_emp is null then return jsonb_build_object('ok', false, 'reason', 'no_account'); end if;
  select * into v_ot from public.ot_requests where id = p_ot;
  if v_ot.id is null then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  if v_ot.employee_id <> v_emp then return jsonb_build_object('ok', false, 'reason', 'not_yours'); end if;
  if v_ot.status <> 'approved' then return jsonb_build_object('ok', false, 'reason', 'not_approved'); end if;
  if v_ot.actual_end_min is not null then return jsonb_build_object('ok', false, 'reason', 'already_ended'); end if;

  /* เวลาเลิกที่ใช้จริง = ที่ต่อไว้ ถ้ามี ไม่งั้นเวลาที่ขอ */
  v_eff   := coalesce(v_ot.extended_end_min, v_ot.end_min);
  v_start := (v_ot.work_date::timestamp at time zone 'Asia/Bangkok') + make_interval(mins => v_ot.start_min);
  v_dur   := case when v_eff <= v_ot.start_min then v_eff + 1440 - v_ot.start_min
                  else v_eff - v_ot.start_min end;
  v_cur_end := v_start + make_interval(mins => v_dur);
  /* ต้องกดระหว่างช่วงโอทีจริง — ยังไม่เริ่มหรือเลยเวลาเลิกแล้วจบก่อนไม่ได้ */
  if v_now < v_start then return jsonb_build_object('ok', false, 'reason', 'not_started'); end if;
  if v_now >= v_cur_end then return jsonb_build_object('ok', false, 'reason', 'already_over'); end if;

  v_new_end := (extract(hour from (v_now at time zone 'Asia/Bangkok')) * 60
              + extract(minute from (v_now at time zone 'Asia/Bangkok')))::int;

  update public.ot_requests set actual_end_min = v_new_end, ended_at = v_now where id = p_ot;
  insert into public.ot_time_events (ot_id, kind, at, prev_end_min, new_end_min, by_employee)
    values (p_ot, 'end_early', v_now, v_eff, v_new_end, v_emp) returning id into v_event;
  v_prompt := public.ot_adjust_prompt(p_ot);
  update public.ot_time_events set prompt_id = v_prompt where id = v_event;

  return jsonb_build_object('ok', true, 'prompt', v_prompt, 'new_end_min', v_new_end, 'event', v_event);
end $function$;

-- ─── ต่อเวลา ─────────────────────────────────────────────────────
/* เงื่อนไข: เจ้าของ · อนุมัติแล้ว · ยังไม่ปิด · เพิ่มเวลา 1..extend_max_min นาที
   เวลาเลิกใหม่ต้องไม่เลยเพดาน extend_not_after_min (เช่น 06:00) ของวันถัดจากเริ่ม
   และรวมแล้วช่วงโอทีต้องไม่ถึง 24 ชม. (คงกติกาข้ามเที่ยงคืนเดิม end<=start) */
create or replace function public.ot_extend(p_ot uuid, p_add_min int, p_note text default '')
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare
  v_emp      uuid := public.my_employee_id();
  v_ot       public.ot_requests;
  v_cfg      record;
  v_now      timestamptz := now();
  v_start    timestamptz;
  v_eff      int;
  v_dur      int;
  v_cur_end  timestamptz;
  v_new_end_ts timestamptz;
  v_cap      timestamptz;
  v_new_end  int;
  v_event    uuid;
  v_prompt   uuid;
begin
  if v_emp is null then return jsonb_build_object('ok', false, 'reason', 'no_account'); end if;
  select * into v_ot from public.ot_requests where id = p_ot;
  if v_ot.id is null then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  if v_ot.employee_id <> v_emp then return jsonb_build_object('ok', false, 'reason', 'not_yours'); end if;
  if v_ot.status <> 'approved' then return jsonb_build_object('ok', false, 'reason', 'not_approved'); end if;
  if v_ot.actual_end_min is not null then return jsonb_build_object('ok', false, 'reason', 'already_ended'); end if;

  select * into v_cfg from public.ot_adjust_cfg();
  if p_add_min is null or p_add_min < 1 or p_add_min > v_cfg.extend_max_min then
    return jsonb_build_object('ok', false, 'reason', 'bad_minutes', 'max', v_cfg.extend_max_min);
  end if;

  /* ต่อจากเวลาเลิกที่ใช้จริง (ที่ต่อไว้ก่อนหน้า ถ้ามี) */
  v_eff   := coalesce(v_ot.extended_end_min, v_ot.end_min);
  v_start := (v_ot.work_date::timestamp at time zone 'Asia/Bangkok') + make_interval(mins => v_ot.start_min);
  v_dur   := case when v_eff <= v_ot.start_min then v_eff + 1440 - v_ot.start_min
                  else v_eff - v_ot.start_min end;
  v_cur_end := v_start + make_interval(mins => v_dur);
  v_new_end_ts := v_cur_end + make_interval(mins => p_add_min);

  /* เพดานเวลา = extend_not_after_min ของวัน (เลื่อนไปวันถัดไปถ้าเพดานอยู่ก่อนเริ่มงาน) */
  v_cap := (((v_start at time zone 'Asia/Bangkok')::date
             + make_interval(mins => v_cfg.extend_not_after_min)) at time zone 'Asia/Bangkok');
  if v_cap <= v_start then v_cap := v_cap + interval '1 day'; end if;
  if v_new_end_ts > v_cap then return jsonb_build_object('ok', false, 'reason', 'over_cap'); end if;
  if (v_new_end_ts - v_start) >= interval '1440 minutes' then
    return jsonb_build_object('ok', false, 'reason', 'too_long');
  end if;

  v_new_end := (extract(hour from (v_new_end_ts at time zone 'Asia/Bangkok')) * 60
              + extract(minute from (v_new_end_ts at time zone 'Asia/Bangkok')))::int;

  /* เก็บเวลาเลิกใหม่ที่ extended_end_min — ไม่แตะ end_min (lock_ot_edit กันไว้ = เวลาที่ขอ) */
  update public.ot_requests set extended_end_min = v_new_end, extend_count = extend_count + 1 where id = p_ot;
  insert into public.ot_time_events (ot_id, kind, at, prev_end_min, new_end_min, note, by_employee)
    values (p_ot, 'extend', v_now, v_eff, v_new_end, coalesce(p_note, ''), v_emp) returning id into v_event;
  v_prompt := public.ot_adjust_prompt(p_ot);
  update public.ot_time_events set prompt_id = v_prompt where id = v_event;

  return jsonb_build_object('ok', true, 'prompt', v_prompt, 'new_end_min', v_new_end, 'event', v_event);
end $function$;

grant execute on function public.ot_end_early(uuid) to authenticated;
grant execute on function public.ot_extend(uuid, int, text) to authenticated;
-- ot_adjust_prompt เรียกจากในฟังก์ชันอื่นเท่านั้น ไม่ต้อง grant ให้ client

comment on function public.ot_end_early(uuid) is 'พนักงานกดจบโอทีก่อนเวลา + เซลฟี่ยืนยัน (รอบ 369)';
comment on function public.ot_extend(uuid, int, text) is 'พนักงานต่อเวลาโอที + เซลฟี่ยืนยัน (รอบ 369)';

commit;
