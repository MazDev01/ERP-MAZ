--
-- ถอยคืนรอบที่ 306 (แก้ตามผลรีวิว audit #27) — ใช้เมื่อหน้าเว็บจริงพังหลัง apply
--
--   psql "<เส้นทางฐานข้อมูลจริง>" -f supabase/rollback/rollback306.sql
--
-- ต้องถอยหน้าเว็บไปรุ่นก่อนรอบ 306 พร้อมกัน — หน้าเว็บรุ่นใหม่เรียกฟังก์ชันที่ไฟล์นี้ลบทิ้ง
-- ถอยคืนแล้วใบงานที่เอาออกจากแผนจะค้างอยู่เงียบ ๆ เหมือนเดิม ใช้เป็นทางออกชั่วคราวเท่านั้น
-- ใบงานที่ลบไปแล้วไม่กลับมา
--
begin;

-- ── 20261211600003 · รายชื่อที่ผู้บริหารทำแทนได้ ───────────────────
drop function if exists public.hr_editable_staff();

-- ── 20261211600002 · ยื่นแทนโดยผู้อนุมัติคนเดียว ──────────────────
drop trigger if exists leave_zz_filer_route on public.leave_requests;
drop trigger if exists ot_zz_filer_route on public.ot_requests;
drop trigger if exists claim_zz_filer_route on public.expense_claims;
drop function if exists public.guard_filer_route();

-- ── 20261211600001 · บันทึกแผนงาน ─────────────────────────────────
drop policy if exists project_tasks_delete on public.project_tasks;
drop trigger if exists project_tasks_delete_guard on public.project_tasks;
drop function if exists public.task_delete_guard();
drop function if exists public.project_plan_save(uuid, jsonb, date, jsonb, int[]);

create or replace function public.pm_project_create(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_pj text := nullif(btrim(coalesce(p->>'pj', '')), '');
  v_in public.project_inbox%rowtype;
  v_id uuid;
begin
  if not public.can_edit_pm() then
    return jsonb_build_object('ok', false, 'reason', 'denied');
  end if;

  if v_pj is not null then
    select * into v_in from public.project_inbox where pj = v_pj for update;
    if v_in.id is null then
      return jsonb_build_object('ok', false, 'reason', 'not_in_inbox');
    end if;
    if exists (select 1 from public.projects x
                where x.pj = v_pj or (x.invoice_id = v_in.invoice_id)) then
      return jsonb_build_object('ok', false, 'reason', 'dup');
    end if;
  end if;

  insert into public.projects (
    pj, invoice_id, deal_id, customer_id, service, name, cus, quo, scope,
    pm, pm_id, start_on, due, status, tone, phases, source, updated, created_by
  ) values (
    coalesce(v_pj, ''), v_in.invoice_id, v_in.deal_id, v_in.customer_id,
    coalesce(p->>'service', ''), coalesce(p->>'name', ''), coalesce(p->>'cus', ''),
    coalesce(p->>'quo', ''), coalesce(p->>'scope', ''), coalesce(p->>'pm', ''), public.my_employee_id(),
    nullif(p->>'start', '')::date, nullif(p->>'due', '')::date, 'running',
    coalesce(nullif(p->>'tone', ''), 'a'), coalesce(p->'phases', '[]'::jsonb),
    nullif(p->'source', 'null'::jsonb), nullif(p->>'updated', '')::date, public.my_employee_id()
  )
  returning id, pj into v_id, v_pj;

  return jsonb_build_object('ok', true, 'id', v_id, 'pj', v_pj);
end $$;

drop function if exists public.project_tasks_put(uuid, jsonb);

commit;
