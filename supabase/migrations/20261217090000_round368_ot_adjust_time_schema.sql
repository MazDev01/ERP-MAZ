/* ═══════════════════════════════════════════════════════════════════
   รอบที่ 368 · ชุดจบก่อน/ต่อเวลาโอที — เฟส 1 (ตาราง + ค่าตั้งได้)

   เจ้าของอนุมัติทำชุดปรับเวลาโอทีตอนทำจริง (17 ธ.ค. 69)
   เฟสนี้วางโครงฐานข้อมูลอย่างเดียว — ตรรกะ/RPC/กันโกง อยู่เฟสถัดไป
   หน้าจอรอ mockup เจ้าของ

   ค่าที่เจ้าของยังไม่เคาะ (ต่อครั้งละกี่ชม., เลขนาที, จำนวนครั้งที่เตือน)
   ตั้งเป็น "ค่าตั้งได้" ใน system_settings อ่านผ่าน ot_adjust_cfg()
   มีค่าปริยายไว้ก่อน แก้ได้ภายหลังโดยไม่ต้องแก้โค้ด
   ═══════════════════════════════════════════════════════════════════ */

begin;

-- ─── 1) เวลาจบจริง + จำนวนครั้งที่ต่อเวลา บนใบโอที ────────────────
alter table public.ot_requests
  add column if not exists actual_end_min int,                  -- เวลาจบจริง (นาทีจากเที่ยงคืน) · null = จบตามเวลาที่ขอ
  add column if not exists ended_at        timestamptz,         -- เวลาเซิร์ฟเวอร์ตอนกด "จบ" (ยึดเวลาเซิร์ฟเวอร์เสมอ)
  add column if not exists extend_count    int not null default 0;  -- ต่อเวลาไปแล้วกี่ครั้ง

comment on column public.ot_requests.actual_end_min is 'เวลาจบจริงจากการกดจบ/ต่อเวลา (รอบ 368) · null = จบตามที่ขอ';
comment on column public.ot_requests.ended_at is 'เวลาเซิร์ฟเวอร์ตอนปิดงานโอที (รอบ 368)';

-- ─── 2) บันทึกเหตุการณ์ปรับเวลา (จบก่อน/ต่อเวลา) ทีละครั้ง = หลักฐาน ─
create table if not exists public.ot_time_events (
  id          uuid primary key default gen_random_uuid(),
  ot_id       uuid not null references public.ot_requests(id) on delete cascade,
  /* end_early = จบก่อนเวลา · extend = ต่อเวลา */
  kind        text not null check (kind in ('end_early', 'extend')),
  at          timestamptz not null default now(),    -- เวลาเซิร์ฟเวอร์เท่านั้น
  prev_end_min int not null,                         -- เวลาเลิกเดิมก่อนปรับ
  new_end_min  int not null,                         -- เวลาเลิกหลังปรับ
  /* เซลฟี่ยืนยันของเหตุการณ์นี้ — ถ่ายทันทีตอนกด (ผูกกับคิวถ่าย kind='adjust') */
  prompt_id   uuid references public.ot_selfie_prompts(id) on delete set null,
  note        text not null default '',              -- เหตุผล (เช่นงานยังไม่เสร็จ) ถ้ามี
  by_employee uuid references public.employees(id),
  created_at  timestamptz not null default now()
);
create index ot_time_events_ot_idx on public.ot_time_events (ot_id, at);

alter table public.ot_time_events enable row level security;
revoke all on public.ot_time_events from public, anon, authenticated;
/* เจ้าของอ่านเหตุการณ์ของใบตัวเองได้ · เขียนผ่าน RPC security definer เท่านั้น (เฟสถัดไป) */
create policy ot_time_events_read_own on public.ot_time_events
  for select to authenticated
  using (exists (
    select 1 from public.ot_requests o
     where o.id = ot_id and o.employee_id = public.my_employee_id()));
grant select on public.ot_time_events to authenticated;
/* อยู่ในชุดสำรอง → บัญชีอ่านอย่างเดียวของงานสำรองต้องอ่านได้ */
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'backup_reader') then
    grant select on public.ot_time_events to backup_reader;
  end if;
end $$;

-- ─── 3) อนุญาตคิวถ่าย kind='adjust' (เซลฟี่ตอนกดจบ/ต่อเวลา) ────────
alter table public.ot_selfie_prompts drop constraint ot_selfie_prompts_kind_check;
alter table public.ot_selfie_prompts
  add constraint ot_selfie_prompts_kind_check check (kind in ('start', 'random', 'adjust'));

-- ─── 4) ค่าตั้งได้ของชุดปรับเวลา — ค่าปริยายรอเจ้าของเคาะ ──────────
/* remind_min          = เตือนซ้ำก่อนหมดเวลาถ่าย (นาที)
   late_min            = เลยกำหนดถ่ายแล้วยังรับได้ถึง (นาที) ติดป้าย "ถ่ายช้า"
   flag_streak         = พลาด/ติดธง ตั้งแต่กี่ครั้ง → หน้าอนุมัติขึ้น "ควรตรวจ"
   extend_max_min      = ต่อเวลาได้ครั้งละไม่เกิน (นาที)
   extend_not_after_min= ต่อเวลาไม่เลยเวลานี้ (นาทีจากเที่ยงคืน; 360 = 06:00 เช้า)
   holiday_lead_req    = ต่อเวลาในวันหยุดต้องผ่านกฎยื่นล่วงหน้า 1 วันทำการไหม */
create or replace function public.ot_adjust_cfg(
  out remind_min            int,
  out late_min              int,
  out flag_streak           int,
  out extend_max_min        int,
  out extend_not_after_min  int,
  out holiday_lead_req      boolean)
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
                from public.system_settings order by updated_at desc limit 1), true);
$function$;

grant execute on function public.ot_adjust_cfg() to authenticated;
comment on function public.ot_adjust_cfg() is
  'ค่าตั้งได้ของชุดจบก่อน/ต่อเวลาโอที — ค่าปริยายรอเจ้าของเคาะ (รอบ 368)';

commit;
