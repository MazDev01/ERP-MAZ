/* ═══════════════════════════════════════════════════════════════════
   รอบที่ 174 · ยอดเงินของโปรเจคต้องมาจากเอกสารจริง และประวัติส่งงานลบไม่ได้

   สองช่องที่เจอตอนไล่ตรวจ (1 ธ.ค. 2569)

   1. projects.net — หน้าจอเป็นคนส่งตัวเลขมาตอนสร้างโปรเจค
      ยิงคำสั่งตรงใส่ 9,999,999 ก็เข้า เพราะสิทธิ์ระดับช่องเปิด INSERT ให้ net
      (รอบที่ 119 ปิดเฉพาะ UPDATE) ยอดนี้เป็นตัวตั้งเพดานงานและขึ้นรายงานของผู้บริหาร
      จึงต้องมาจากดีล/ใบแจ้งหนี้เท่านั้น ไม่ใช่ตัวเลขที่ใครพิมพ์มา

   2. project_tasks.subs — คนที่ถืองานเขียนทับเป็น [] ได้
      ประวัติการส่งงานรอบก่อนหายทั้งก้อน ทั้งที่เป็นหลักฐานว่าส่งอะไรไปเมื่อไร
      ส่งใหม่ต้องเป็นการ "เพิ่มรอบ" เสมอ ไม่ใช่เขียนทับของเดิม

   ทั้งสองข้อกันที่ฐานข้อมูล ไม่ใช่ที่หน้าจอ เพราะหน้าจอเชื่อไม่ได้
   ═══════════════════════════════════════════════════════════════════ */

-- ─── 1. ยอดเงินของโปรเจคมาจากเอกสารจริง ──────────────────────────
/**
 * ยอดของโปรเจค = ยอดสุทธิของดีล ถ้าไม่มีดีลใช้ยอดของใบแจ้งหนี้ที่ผูกไว้
 * ไม่มีทั้งคู่ (โปรเจคที่ตั้งเองโดยไม่มีการวางบิล) = 0 ไม่ใช่ตัวเลขที่หน้าจอส่งมา
 */
create or replace function public.stamp_project_money() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.net := coalesce(
    (select d.total from public.deals d where d.id = new.deal_id),
    (select v.total from public.invoices v where v.id = new.invoice_id),
    0);
  return new;
end $$;

comment on function public.stamp_project_money() is
  'ทับยอดเงินของโปรเจคด้วยยอดจากดีล/ใบแจ้งหนี้เสมอ — หน้าจอกำหนดเองไม่ได้ (รอบที่ 174)';

drop trigger if exists projects_money on public.projects;
create trigger projects_money before insert on public.projects
  for each row execute function public.stamp_project_money();

/* งานที่เข้ากล่องของฝ่ายโครงการก็อ่านยอดจากเอกสารเหมือนกัน
   pm_inbox_add เป็น security definer จึงเลี่ยงสิทธิ์ระดับช่องได้ ต้องกันในตัวฟังก์ชันเอง */
create or replace function public.stamp_inbox_money() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.net := coalesce(
    (select d.total from public.deals d where d.id = new.deal_id),
    (select v.total from public.invoices v where v.id = new.invoice_id),
    0);
  return new;
end $$;

comment on function public.stamp_inbox_money() is
  'ทับยอดเงินของงานที่รอรับด้วยยอดจากดีล/ใบแจ้งหนี้เสมอ (รอบที่ 174)';

drop trigger if exists project_inbox_money on public.project_inbox;
create trigger project_inbox_money before insert on public.project_inbox
  for each row execute function public.stamp_inbox_money();

-- ─── 2. ประวัติการส่งงานลบไม่ได้ ─────────────────────────────────
/*
 * ของเดิมกันแค่ "ตีกลับต้องมีเหตุผล" เพิ่มอีกข้อ: จำนวนรอบที่ส่งมาแล้วลดลงไม่ได้
 * แก้รอบเดิม (เช่น ระบบเติมที่อยู่ไฟล์ให้) ยังทำได้ตราบใดที่ไม่ได้ทำให้จำนวนรอบหาย
 */
create or replace function public.guard_task_edit() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if new.status = 'revise'
     and coalesce(trim(new.back #>> array['why']), '') = '' then
    raise exception 'need_sendback_reason';
  end if;

  if tg_op = 'UPDATE'
     and jsonb_array_length(coalesce(new.subs, '[]'::jsonb))
       < jsonb_array_length(coalesce(old.subs, '[]'::jsonb)) then
    raise exception 'subs_cannot_shrink';
  end if;

  new.updated_at := now();
  return new;
end $$;

comment on function public.guard_task_edit() is
  'ด่านของงานย่อย — ตีกลับต้องมีเหตุผล และประวัติการส่งงานลดจำนวนไม่ได้ (รอบที่ 174)';
