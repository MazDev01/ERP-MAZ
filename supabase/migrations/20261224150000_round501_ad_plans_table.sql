/*
 * รอบที่ 501 — ตารางแผนสื่อ (PRJ-P35 ส่วนที่ 1 · เจ้าของเคาะ 24 ธ.ค. 2569 = ข้อ ก.)
 *
 * ของเดิม แผนสื่อ (AD_PLANS ใน ads-data.ts) เป็นข้อมูลตั้งต้นในโค้ดของโปรเจคตัวอย่าง 2 โปรเจค
 * หน้าจอแก้ไม่ได้ จึงยังไม่มีตาราง · โปรเจคจริงทุกโปรเจคขึ้น "ยังไม่มีแผนสื่อ" โดยไม่มีปุ่มสร้าง
 *
 * รอบนี้ทำตารางเก็บแผนสื่อก่อน (ส่วนสร้าง/แก้ UI = ส่วนที่ 2 รอบถัดไป) · อ้างด้วยเลขที่โปรเจค (pj)
 * เหมือน ad_runs/ad_contents · target = กลุ่มเป้าหมาย (who/area/age/interest/size) · rows = ช่องทาง
 * (channel/objective/tool/budget/est/remark) เก็บเป็น jsonb ตามรูปแบบที่หน้าจอใช้อยู่แล้ว
 *
 * สิทธิ์: อ่าน = can_see_pm() · เขียน = can_edit_project_pj(pj) (pm/gm/ceo หรือเจ้าของโปรเจค
 * — สอดคล้องกับ PRJ-P10 ที่ผู้รับโอนแก้โปรเจคของตัวเองได้)
 */

begin;

create table if not exists public.ad_plans (
  id         uuid primary key default gen_random_uuid(),
  pj         text not null unique,
  target     jsonb not null default '{}'::jsonb,
  rows       jsonb not null default '[]'::jsonb,
  updated    date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists ad_plans_pj_idx on public.ad_plans (pj);

alter table public.ad_plans enable row level security;
revoke all on public.ad_plans from public, anon;
grant select, insert, update, delete on public.ad_plans to authenticated;

drop policy if exists ad_plans_read on public.ad_plans;
create policy ad_plans_read on public.ad_plans
  for select to authenticated using (public.can_see_pm());

drop policy if exists ad_plans_write on public.ad_plans;
create policy ad_plans_write on public.ad_plans
  for insert to authenticated with check (public.can_edit_project_pj(pj));

drop policy if exists ad_plans_change on public.ad_plans;
create policy ad_plans_change on public.ad_plans
  for update to authenticated
  using (public.can_edit_project_pj(pj))
  with check (public.can_edit_project_pj(pj));

drop policy if exists ad_plans_delete on public.ad_plans;
create policy ad_plans_delete on public.ad_plans
  for delete to authenticated using (public.can_edit_project_pj(pj));

/* อยู่ในชุดสำรอง (backup-tables.json) → บัญชีอ่านอย่างเดียวของงานสำรองต้องอ่านได้ */
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'backup_reader') then
    grant select on public.ad_plans to backup_reader;
  end if;
end $$;

commit;
