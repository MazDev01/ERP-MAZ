/*
 * รอบที่ 294 — ช่องที่บันทึก "ตอนที่ระบบทำให้" ต้องเก็บเวลา ไม่ใช่เก็บแค่วันที่
 *
 * ต่อจากรอบที่ 292 (quotations.sent_at) และรอบที่ 293 (วันของ UTC)
 * กวาดด้วย tools/qa/r293/integrity-sweep.mjs เจอช่องชนิด date ที่ชื่อบอกว่าเป็นเวลา
 * อีก 16 ช่อง อ่านโค้ดทีละช่องแล้วแยกได้สองกลุ่ม
 *
 * ── กลุ่มที่เปลี่ยนในรอบนี้ (9 ช่อง) ───────────────────────────────
 * เป็น "เวลาที่ระบบประทับตอนมีคนกดทำ" ไม่ใช่วันที่คนกรอก
 *   customers.rejected_at        ตอนตีตกลูกค้า
 *   quotations.rejected_at       ตอนลูกค้าปฏิเสธใบเสนอราคา
 *   quotation_revisions.at       ตอนออกใบแก้ไข
 *   presales_rounds.at           ตอนบันทึกรอบงานก่อนการขาย
 *   deals.cancel_at              ตอนยกเลิกดีล
 *   projects.cancel_at           ตอนยกเลิกโปรเจกต์
 *   projects.cap_at              ตอนกดปิดรับงานเพิ่ม
 *   project_inbox.sent_at        ตอนบัญชีส่งงานเข้าฝ่ายโครงการ
 *   project_inbox.taken_at       ตอนฝ่ายโครงการรับงาน
 *
 * ทั้ง 9 ช่องตรวจบนระบบจริงแล้วว่า "ไม่มีแถวไหนมีค่าในช่องนี้เลย" (9 ธ.ค. 2569)
 * จึงเปลี่ยนชนิดได้โดยไม่ต้องเดาเวลาของข้อมูลเก่า และไม่ต้องมีธงบอกว่ารู้เวลาไหม
 * เหมือนที่ sent_at ต้องมีในรอบที่ 292
 *
 * ── กลุ่มที่คงเป็นวันที่ไว้ และเหตุผล ───────────────────────────────
 *   employees.started_at / left_at   วันเริ่มงาน/วันออก — เป็นวันตามสัญญา ไม่ใช่เวลาที่กดปุ่ม
 *   review_rounds.expires_at         วันหมดอายุลิงก์ — ตั้งเป็นวัน หมดอายุสิ้นวันนั้น
 *   deals.closed_at                  วันปิดการขาย — ใช้ในรายงานยอดขายรายวัน
 *   project_inbox.paid_at            วันที่ลูกค้าจ่าย — วันตามใบเสร็จ ไม่ใช่เวลาที่คนกรอก
 *   ad_runs.ordered_at               วันสั่งสื่อ — วันตามใบสั่ง
 *   deal_contracts.at                วันที่ในสัญญา — คนกรอกตามเอกสาร
 *   quotations.issued                วันที่ออกเอกสาร — อยู่บนหน้าเอกสาร
 * ช่องกลุ่มนี้ถ้าใครเปลี่ยนเป็นเวลาในอนาคต ชุดทดสอบจะแดง (ตั้งใจให้แดง)
 *
 * ── เวลามาจากเซิร์ฟเวอร์ ไม่ใช่จากเครื่องผู้ใช้ ─────────────────────
 * ทริกเกอร์ตัวเดียวใช้ร่วมกันทุกช่อง รับชื่อช่องเป็นพารามิเตอร์
 * ใครส่งค่าอะไรมาก็ถูกเขียนทับด้วย now() เสมอ เหมือนที่ทำกับ sent_at
 * เพราะนาฬิกาเครื่องผู้ใช้ตั้งผิดได้ และโซนเวลาต่างกันได้
 */

begin;

-- ═══ 1. เปลี่ยนชนิดเป็นเวลา (ทุกช่องยังไม่มีข้อมูล จึงไม่ต้องเดาเวลาใคร) ═══
/* using ... at time zone 'Asia/Bangkok' เผื่อกรณีที่มีค่าเข้ามาระหว่างนี้
   จะได้เป็นเที่ยงคืนของวันไทย ไม่ใช่เที่ยงคืน UTC ซึ่งเป็นวันก่อนหน้า */
alter table public.customers
  alter column rejected_at type timestamptz
  using case when rejected_at is null then null
             else (rejected_at::text || ' 00:00')::timestamp at time zone 'Asia/Bangkok' end;

alter table public.quotations
  alter column rejected_at type timestamptz
  using case when rejected_at is null then null
             else (rejected_at::text || ' 00:00')::timestamp at time zone 'Asia/Bangkok' end;

alter table public.quotation_revisions
  alter column at type timestamptz
  using case when at is null then null
             else (at::text || ' 00:00')::timestamp at time zone 'Asia/Bangkok' end;

alter table public.presales_rounds
  alter column at type timestamptz
  using case when at is null then null
             else (at::text || ' 00:00')::timestamp at time zone 'Asia/Bangkok' end;

alter table public.deals
  alter column cancel_at type timestamptz
  using case when cancel_at is null then null
             else (cancel_at::text || ' 00:00')::timestamp at time zone 'Asia/Bangkok' end;

alter table public.projects
  alter column cancel_at type timestamptz
  using case when cancel_at is null then null
             else (cancel_at::text || ' 00:00')::timestamp at time zone 'Asia/Bangkok' end;

alter table public.projects
  alter column cap_at type timestamptz
  using case when cap_at is null then null
             else (cap_at::text || ' 00:00')::timestamp at time zone 'Asia/Bangkok' end;

alter table public.project_inbox
  alter column sent_at type timestamptz
  using case when sent_at is null then null
             else (sent_at::text || ' 00:00')::timestamp at time zone 'Asia/Bangkok' end;

alter table public.project_inbox
  alter column taken_at type timestamptz
  using case when taken_at is null then null
             else (taken_at::text || ' 00:00')::timestamp at time zone 'Asia/Bangkok' end;

-- ═══ 2. เวลาจากเซิร์ฟเวอร์เสมอ ═════════════════════════════════════
/* ตัวเดียวใช้ได้ทุกตาราง — รับชื่อช่องมาทาง tg_argv
   แก้ผ่าน jsonb เพราะ plpgsql อ้างช่องของ new แบบไดนามิกตรง ๆ ไม่ได้ */
create or replace function public.stamp_moment() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_col  text := tg_argv[0];
  v_new  timestamptz;
  v_old  timestamptz;
  v_row  jsonb;
begin
  v_row := to_jsonb(new);
  v_new := (v_row ->> v_col)::timestamptz;

  /* ยังไม่ได้ทำ — ไม่มีเวลาให้ประทับ */
  if v_new is null then
    return new;
  end if;

  if tg_op = 'UPDATE' then
    v_old := (to_jsonb(old) ->> v_col)::timestamptz;
  end if;

  /* เพิ่งทำ หรือทำอีกครั้ง — เวลาเอาจากเซิร์ฟเวอร์ ไม่เชื่อค่าที่ส่งมา */
  if tg_op = 'INSERT' or v_new is distinct from v_old then
    new := jsonb_populate_record(new, v_row || jsonb_build_object(v_col, now()));
  end if;
  return new;
end $$;

comment on function public.stamp_moment() is
  'ประทับเวลาของเซิร์ฟเวอร์ลงช่องที่ส่งมาทาง tg_argv ตอนที่ช่องนั้นถูกตั้งค่า (รอบที่ 294)';

drop trigger if exists customers_rejected_stamp on public.customers;
create trigger customers_rejected_stamp before insert or update on public.customers
  for each row execute function public.stamp_moment('rejected_at');

drop trigger if exists quotations_rejected_stamp on public.quotations;
create trigger quotations_rejected_stamp before insert or update on public.quotations
  for each row execute function public.stamp_moment('rejected_at');

drop trigger if exists quotation_revisions_at_stamp on public.quotation_revisions;
create trigger quotation_revisions_at_stamp before insert or update on public.quotation_revisions
  for each row execute function public.stamp_moment('at');

drop trigger if exists presales_rounds_at_stamp on public.presales_rounds;
create trigger presales_rounds_at_stamp before insert or update on public.presales_rounds
  for each row execute function public.stamp_moment('at');

drop trigger if exists deals_cancel_stamp on public.deals;
create trigger deals_cancel_stamp before insert or update on public.deals
  for each row execute function public.stamp_moment('cancel_at');

drop trigger if exists projects_cancel_stamp on public.projects;
create trigger projects_cancel_stamp before insert or update on public.projects
  for each row execute function public.stamp_moment('cancel_at');

drop trigger if exists projects_cap_stamp on public.projects;
create trigger projects_cap_stamp before insert or update on public.projects
  for each row execute function public.stamp_moment('cap_at');

drop trigger if exists project_inbox_sent_stamp on public.project_inbox;
create trigger project_inbox_sent_stamp before insert or update on public.project_inbox
  for each row execute function public.stamp_moment('sent_at');

drop trigger if exists project_inbox_taken_stamp on public.project_inbox;
create trigger project_inbox_taken_stamp before insert or update on public.project_inbox
  for each row execute function public.stamp_moment('taken_at');

/* ทริกเกอร์เดิมของรอบที่ 133 ประทับ rejected_at เป็น "วันไทย" ตอนสถานะเปลี่ยนเป็นปฏิเสธ
   ช่องเป็นเวลาแล้ว จึงให้ประทับเวลาจริงไปเลย ไม่ต้องตัดเป็นวันแล้วเสียเวลาทิ้ง */
create or replace function public.customer_rejected_at() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status = 'ปฏิเสธ' and coalesce(old.status, '') <> 'ปฏิเสธ' then
    new.rejected_at := now();
  elsif new.status <> 'ปฏิเสธ' then
    new.rejected_at := null;
  end if;
  return new;
end $$;

commit;
