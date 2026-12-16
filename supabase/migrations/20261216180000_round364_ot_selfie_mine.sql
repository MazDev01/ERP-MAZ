/* ═══════════════════════════════════════════════════════════════════
   รอบที่ 364 · หน้า "โอทีวันนี้" ฝั่งพนักงาน — ไทม์ไลน์สุ่มถ่ายเซลฟี่ของตัวเอง

   เดิมพนักงานเห็นแค่คิวที่ "ถึงเวลาแล้ว" (ot_selfie_due / RLS due_at <= now)
   จึงไม่มีภาพรวมทั้งกะว่าถ่ายไปกี่ครั้ง เหลืออีกกี่ครั้ง ผลแต่ละครั้งเป็นยังไง

     ot_selfie_mine(p_ot) — คืนคิวทั้งรอบของ "ใบของตัวเอง" เท่านั้น
       • คิวที่ถ่ายแล้ว/พลาด/ถึงเวลาแล้ว → เปิดเวลาและผล (ระยะ/อุปกรณ์/ติดธง)
       • คิวสุ่มในอนาคต → ปิดบังเวลา (shown_at = null, state = 'waiting')
         เพื่อไม่ให้รู้เวลาสุ่มล่วงหน้า (กันนัดคนมาถ่ายแทน) — กติกาเดียวกับ
         RLS ot_selfie_prompts ที่เผยเฉพาะ due_at <= now (รอบ 353)

   เป็นข้อมูลของตัวเองล้วน ไม่แตะสิทธิ์ผู้อื่น (เทียบ ot_selfie_review รอบ 356
   ที่เป็นของผู้อนุมัติ) — คนละฟังก์ชัน คนละเงื่อนไขสิทธิ์
   ═══════════════════════════════════════════════════════════════════ */

begin;

create or replace function public.ot_selfie_mine(p_ot uuid)
returns table(
  seq       int,
  kind      text,
  /* waiting = ยังไม่ถึงเวลา/ปิดบัง · due = ถึงเวลาแล้วยังไม่ถ่าย · done = ถ่ายแล้ว · missed = พลาด */
  state     text,
  /* เวลาที่เปิดให้เห็นได้ — null คือคิวสุ่มในอนาคตที่ยังปิดบังอยู่ */
  shown_at  timestamptz,
  dist_m    numeric,
  device    text,
  flagged   boolean)
language plpgsql stable security definer set search_path = '' as $function$
declare
  v_ot  public.ot_requests;
  v_now timestamptz := now();
begin
  select * into v_ot from public.ot_requests where id = p_ot;
  if v_ot.id is null then return; end if;
  /* ใบของตัวเองเท่านั้น — ไม่เปิดของคนอื่น (นั่นเป็นงานของ ot_selfie_review) */
  if v_ot.employee_id is distinct from public.my_employee_id() then
    return;
  end if;

  return query
    select
      pr.seq,
      pr.kind,
      case
        when s.taken_at is not null then 'done'
        when pr.status = 'missed'
          or (pr.status <> 'done' and pr.deadline_at < v_now) then 'missed'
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
  'ไทม์ไลน์สุ่มถ่ายเซลฟี่ของใบโอทีตัวเอง — ปิดบังเวลาสุ่มในอนาคต (รอบที่ 364)';

commit;
