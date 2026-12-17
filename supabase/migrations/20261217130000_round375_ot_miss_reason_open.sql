/* ═══════════════════════════════════════════════════════════════════
   รอบที่ 375 · ให้พนักงานพิมพ์เหตุผล "พลาด" ได้แม้คิวยังเป็น open

   คิวที่ไม่เคยถูกกดส่งจะค้างสถานะ 'open' (ไม่มีตัวกวาดปิดเป็น missed)
   แต่จอพนักงาน/ผู้อนุมัติถือว่าพลาดเมื่อเลย due + late_min แล้ว (รอบ 372–374)

   รอบ 372 ตั้ง ot_selfie_miss_reason ให้รับเฉพาะ status='missed' จึงบันทึก
   เหตุผลของคิวที่ค้าง open ไม่ได้ — ผ่อนให้รับคิวที่ "พลาดจริง" (เลย late_min
   และยังไม่มีรูป) พร้อมปิดสถานะเป็น missed ให้ตรงกันไปเลย
   ═══════════════════════════════════════════════════════════════════ */

begin;

create or replace function public.ot_selfie_miss_reason(p_prompt uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare
  v_emp  uuid := public.my_employee_id();
  v_pr   public.ot_selfie_prompts;
  v_ot   public.ot_requests;
  v_late int;
  v_shot boolean;
begin
  if v_emp is null then return jsonb_build_object('ok', false, 'reason', 'no_account'); end if;
  select * into v_pr from public.ot_selfie_prompts where id = p_prompt;
  if v_pr.id is null then return jsonb_build_object('ok', false, 'reason', 'no_prompt'); end if;
  select * into v_ot from public.ot_requests where id = v_pr.ot_id;
  if v_ot.employee_id <> v_emp then return jsonb_build_object('ok', false, 'reason', 'not_yours'); end if;

  if v_pr.status = 'done' then return jsonb_build_object('ok', false, 'reason', 'already'); end if;
  select exists (select 1 from public.ot_selfie_shots s where s.prompt_id = p_prompt) into v_shot;
  if v_shot then return jsonb_build_object('ok', false, 'reason', 'already'); end if;

  /* พลาดจริงไหม = เลยช่วงถ่ายช้า (due + late_min) แล้ว หรือถูกปิดเป็น missed ไว้แล้ว */
  select late_min into v_late from public.ot_adjust_cfg();
  if v_pr.status <> 'missed' and clock_timestamp() <= v_pr.due_at + make_interval(mins => v_late) then
    return jsonb_build_object('ok', false, 'reason', 'not_missed');
  end if;

  update public.ot_selfie_prompts
     set miss_reason = left(coalesce(p_reason, ''), 300),
         status = 'missed'
   where id = p_prompt;
  return jsonb_build_object('ok', true);
end $function$;

comment on function public.ot_selfie_miss_reason(uuid, text) is
  'พนักงานบันทึกเหตุผลที่พลาดคิวถ่าย + ปิดสถานะเป็น missed (รับคิวที่ค้าง open แต่เลย late_min · รอบ 375)';

commit;
