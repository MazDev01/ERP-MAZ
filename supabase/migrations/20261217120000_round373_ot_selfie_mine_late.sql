/* ═══════════════════════════════════════════════════════════════════
   รอบที่ 373 · ขยับเส้น "พลาด" ของไทม์ไลน์พนักงานให้ตรงกับช่วงถ่ายช้า

   รอบ 372 เปิดช่วง "ถ่ายช้า": เลยหน้าต่างปกติ (window_min 10) แต่ยังไม่เกิน
   late_min (30) นาทีจากเวลาเตือน ยังถ่ายได้ (ติดป้ายถ่ายช้า)

   แต่ ot_selfie_mine (รอบ 364) ยังตัดว่า "พลาด" ที่ deadline_at (= หน้าต่าง 10 นาที)
   ทำให้จุดในไทม์ไลน์ขึ้นแดง "พลาด" ทั้งที่ยังถ่ายช้าได้อยู่ — ขยับเส้นเป็น
   due_at + late_min ให้ตรงกัน (ช่วงถ่ายช้ายังเป็น 'due' = ยังถ่ายได้)
   ═══════════════════════════════════════════════════════════════════ */

begin;

create or replace function public.ot_selfie_mine(p_ot uuid)
returns table(
  seq       int,
  kind      text,
  /* waiting = ยังไม่ถึงเวลา/ปิดบัง · due = ถึงเวลาแล้วยังไม่ถ่าย (รวมช่วงถ่ายช้า) · done = ถ่ายแล้ว · missed = พลาด */
  state     text,
  shown_at  timestamptz,
  dist_m    numeric,
  device    text,
  flagged   boolean)
language plpgsql stable security definer set search_path = '' as $function$
declare
  v_ot   public.ot_requests;
  v_now  timestamptz := now();
  v_late int;
begin
  select * into v_ot from public.ot_requests where id = p_ot;
  if v_ot.id is null then return; end if;
  /* ใบของตัวเองเท่านั้น — ไม่เปิดของคนอื่น (นั่นเป็นงานของ ot_selfie_review) */
  if v_ot.employee_id is distinct from public.my_employee_id() then
    return;
  end if;

  select late_min into v_late from public.ot_adjust_cfg();

  return query
    select
      pr.seq,
      pr.kind,
      case
        when s.taken_at is not null then 'done'
        /* พลาด = ยังไม่ถ่ายและเลยช่วงถ่ายช้า (due + late_min) แล้ว */
        when pr.status = 'missed'
          or (pr.status <> 'done' and pr.due_at + make_interval(mins => v_late) < v_now) then 'missed'
        when pr.due_at <= v_now then 'due'
        else 'waiting'
      end as state,
      /* เปิดเวลาเฉพาะคิวที่ถ่ายแล้ว หรือถึงเวลาแล้ว — อนาคตที่ยังสุ่มอยู่ปิดบังไว้ */
      case
        when s.taken_at is not null then s.taken_at
        when pr.due_at <= v_now      then pr.due_at
        else null
      end as shown_at,
      case when s.taken_at is not null then s.dist_m  else null end as dist_m,
      case when s.taken_at is not null then s.device  else null end as device,
      case when s.taken_at is not null then s.flagged else false end as flagged
    from public.ot_selfie_prompts pr
    left join public.ot_selfie_shots s on s.prompt_id = pr.id
   where pr.ot_id = p_ot
   order by pr.seq;
end $function$;

grant execute on function public.ot_selfie_mine(uuid) to authenticated;

comment on function public.ot_selfie_mine(uuid) is
  'ไทม์ไลน์สุ่มถ่ายเซลฟี่ของใบโอทีตัวเอง — เส้นพลาดที่ due+late_min ให้ตรงช่วงถ่ายช้า (รอบที่ 373)';

commit;
