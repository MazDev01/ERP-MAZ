/*
 * รอบที่ 292 — เวลาที่ส่งใบเสนอราคา และกฎผูกรหัสคนทำรายการ
 *
 * ── บั๊กที่ 1: sent_at เก็บเป็นวันที่ ไม่ใช่เวลาที่กดส่ง ──────────────
 * ของเดิม quotations.sent_at เป็นชนิด date และโค้ดฝั่งหน้าจอใส่ค่าเท่ากับ
 * "วันที่ออกเอกสาร" (sent_at = input.issued) จึงเกิดเรื่องที่ไม่สมเหตุผล
 * เช่นใบที่สร้างเวลา 17:21 แต่บันทึกว่าส่งเมื่อ 00:00 ของวันเดียวกัน
 * คือส่งก่อนที่เอกสารจะถูกสร้าง
 *
 * ของใหม่
 *   1) sent_at เป็น timestamptz · เวลามาจากนาฬิกาเซิร์ฟเวอร์ผ่านทริกเกอร์
 *      ไม่เชื่อค่าที่เครื่องผู้ใช้ส่งมา (นาฬิกาเครื่องตั้งผิดได้ และโซนเวลาต่างกันได้)
 *   2) ข้อมูลเก่าที่มีแต่วันที่ ห้ามเดาเวลา — เก็บเป็นเที่ยงคืนตามเวลาไทย
 *      แล้วปักธง sent_at_known_time = false ไว้ หน้าจอจะแสดงแค่วันที่
 *      ส่วนแถวใหม่ที่รู้เวลาจริงจะเป็น true และแสดงวันที่พร้อมเวลา
 *
 * ── บั๊กที่ 2: ช่องรหัสคนทำรายการบางช่องไม่มี foreign key ─────────────
 * ไล่ครบทุกช่องที่ชื่อบอกว่าเป็นคนทำรายการทั้ง 64 ช่องบนระบบจริงแล้ว
 * (tools/qa/r292/actor-orphans.mjs · อ่านอย่างเดียว 9 ธ.ค. 2569)
 *
 *   ส่วนใหญ่มี foreign key อยู่แล้วและชี้ไปที่ public.employees ตามที่ออกแบบไว้
 *   เหลือ 5 ช่องที่เก็บ "รหัสบัญชีเข้าระบบ" (auth.users.id / user_accounts.user_id)
 *   แต่ไม่มีกฎผูกไว้เลย
 *     audit_log.actor            450 แถว · ตรงบัญชีทุกแถว
 *     punches.created_by         121 แถว · ตรงบัญชีทุกแถว
 *     salary_steps.created_by      2 แถว · ตรงบัญชีทุกแถว
 *     wfh_notices.created_by       2 แถว · ตรงบัญชีทุกแถว
 *     user_accounts.created_by     0 แถว (ยังว่างทั้งตาราง)
 *   ไม่มีแถวไหนชี้ไปหาบัญชีที่ไม่มีอยู่ จึงใส่กฎได้ทันทีโดยไม่ต้องแก้ข้อมูลเก่า
 *
 * on delete restrict — ลบบัญชีที่ยังมีเอกสารผูกอยู่ไม่ได้
 * ถ้าคนลาออกให้ "ปิดบัญชี" ด้วย status = 'suspended' แทนการลบ
 * เพราะลบบัญชีทิ้งแล้วประวัติในเอกสารจะกลายเป็นชื่อลอย ตามไม่ได้ว่าใครทำ
 * (user_accounts.user_id ผูกกับ auth.users แบบ cascade อยู่แล้ว
 *  ฉะนั้นกฎนี้กัน "ลบจากหน้า Supabase" ให้ด้วยในทางเดียวกัน)
 *
 * เรื่องที่พบแต่ไม่แก้ในรอบนี้ (รายงานไว้ ไม่แตะข้อมูล)
 *   attachments.owner_id 1 แถว ชี้ไปที่ลูกค้าที่ไม่มีอยู่แล้ว
 *   ช่องนี้เก็บได้หลายชนิดตาม owner_kind จึงใส่ foreign key ตรง ๆ ไม่ได้
 */

begin;

-- ═══ 1. เวลาที่ส่งใบเสนอราคา ═══════════════════════════════════════
alter table public.quotations
  add column if not exists sent_at_known_time boolean not null default false;

/* ข้อมูลเก่าเป็นวันที่อย่างเดียว — แปลงเป็นเที่ยงคืนตามเวลาไทย ไม่ใช่เที่ยงคืน UTC
   ค่าที่ได้จึงตรงกับ "วัน" ที่เคยบันทึกไว้เสมอเมื่อแสดงด้วยเวลาไทย */
alter table public.quotations
  alter column sent_at type timestamptz
  using case when sent_at is null then null
             else (sent_at::text || ' 00:00')::timestamp at time zone 'Asia/Bangkok' end;

comment on column public.quotations.sent_at is
  'เวลาที่กดส่งให้ลูกค้า — ตั้งจากนาฬิกาเซิร์ฟเวอร์ผ่านทริกเกอร์ ไม่รับค่าจากเครื่องผู้ใช้';
comment on column public.quotations.sent_at_known_time is
  'จริง = รู้เวลาที่ส่งแน่นอน · เท็จ = ข้อมูลเก่าที่มีแต่วันที่ ให้แสดงแค่วันที่ ห้ามเดาเวลา';

create or replace function public.quotation_sent_stamp() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  /* ยังไม่ส่ง — ไม่มีเวลาให้จำ */
  if new.sent_at is null then
    new.sent_at_known_time := false;
    return new;
  end if;

  /* เพิ่งกดส่ง หรือกดส่งอีกครั้ง — เวลาเอาจากเซิร์ฟเวอร์เท่านั้น
     ค่าที่เครื่องผู้ใช้ส่งมาถูกเขียนทับทุกครั้ง นาฬิกาเครื่องตั้งผิดได้ */
  if tg_op = 'INSERT' or new.sent_at is distinct from old.sent_at then
    new.sent_at := now();
    new.sent_at_known_time := true;
  end if;
  return new;
end $$;

drop trigger if exists quotations_sent_stamp on public.quotations;
create trigger quotations_sent_stamp
  before insert or update on public.quotations
  for each row execute function public.quotation_sent_stamp();

-- ═══ 2. ช่องรหัสบัญชีต้องผูกกับทะเบียนบัญชีจริง ═════════════════════
/* ชื่อกฎตั้งให้อ่านออกว่าใครผูกกับใคร และ if exists กันการลงซ้ำ */
alter table public.audit_log
  drop constraint if exists audit_log_actor_account_fkey;
alter table public.audit_log
  add constraint audit_log_actor_account_fkey
  foreign key (actor) references public.user_accounts(user_id) on delete restrict;

alter table public.punches
  drop constraint if exists punches_created_by_account_fkey;
alter table public.punches
  add constraint punches_created_by_account_fkey
  foreign key (created_by) references public.user_accounts(user_id) on delete restrict;

alter table public.salary_steps
  drop constraint if exists salary_steps_created_by_account_fkey;
alter table public.salary_steps
  add constraint salary_steps_created_by_account_fkey
  foreign key (created_by) references public.user_accounts(user_id) on delete restrict;

alter table public.wfh_notices
  drop constraint if exists wfh_notices_created_by_account_fkey;
alter table public.wfh_notices
  add constraint wfh_notices_created_by_account_fkey
  foreign key (created_by) references public.user_accounts(user_id) on delete restrict;

alter table public.user_accounts
  drop constraint if exists user_accounts_created_by_account_fkey;
alter table public.user_accounts
  add constraint user_accounts_created_by_account_fkey
  foreign key (created_by) references public.user_accounts(user_id) on delete restrict;

comment on constraint audit_log_actor_account_fkey on public.audit_log is
  'ลบบัญชีที่ยังมีประวัติผูกอยู่ไม่ได้ — คนลาออกให้ปิดบัญชี (status = suspended) ไม่ใช่ลบ';

commit;
