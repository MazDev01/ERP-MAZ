/*
 * โปรเจคที่ตั้งเองต้องมีชื่อ — กันโปรเจคเปล่าที่กินเลขที่ไปเปล่า ๆ (รอบที่ 323)
 *
 * พบตอนไล่ตรวจว่าแต่ละบทบาท "สั่งงานอะไร" ได้บ้าง (tools/qa/r323/role-actions-db.mjs)
 * เรียก pm_project_create('{}') ในนาม pm แล้วได้ ok กลับมาพร้อมเลขที่จริง
 * แถวที่เกิดขึ้นมี name, cus, service ว่างทั้งหมด customer_id deal_id invoice_id เป็น null
 * สถานะ running จึงไปโผล่ในรายการโปรเจคของทุกคนเป็นแถวเปล่า และเลขที่นั้นใช้ซ้ำไม่ได้แล้ว
 *
 * หน้าจอกันไว้อยู่แล้ว แต่ฟังก์ชันนี้เปิดให้ authenticated เรียกได้ตรง
 * ด่านบนหน้าจอจึงไม่ใช่ด่าน · เติมด่านเดียวกันลงในฟังก์ชัน
 *
 * ของเดิมคัดลอกมาจาก pg_get_functiondef บนฐานจริง แล้วเติมเฉพาะด่านชื่อ
 * ส่วนทางที่มาจากกล่องงาน (มี pj) ไม่แตะ เพราะชื่อมาจากงานในกล่องอยู่แล้ว
 */

CREATE OR REPLACE FUNCTION public.pm_project_create(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_pj text := nullif(btrim(coalesce(p->>'pj', '')), '');
  v_in public.project_inbox%rowtype;
  v_id uuid;
begin
  if not public.can_edit_pm() then
    return jsonb_build_object('ok', false, 'reason', 'denied');
  end if;

  /*
   * โปรเจคที่ตั้งเอง (ไม่มี pj มาจากกล่องงาน) ต้องมีชื่ออย่างน้อย
   * หน้าจอกันไว้แล้ว (project-new-page.tsx: "ตั้งชื่อโปรเจคก่อน") แต่ด่านบนหน้าจอไม่ใช่ด่าน
   * ถ้าไม่กันที่นี่ด้วย การเรียกฟังก์ชันตรงด้วยก้อนเปล่าจะได้โปรเจคไม่มีชื่อ ไม่มีลูกค้า
   * และกินเลขที่โปรเจคไปจริงหนึ่งเลข (พบตอนตรวจสิทธิ์รายบทบาท รอบที่ 323)
   */
  if v_pj is null and btrim(coalesce(p->>'name', '')) = '' then
    return jsonb_build_object('ok', false, 'reason', 'need_name');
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

  perform public.project_tasks_put(v_id, coalesce(p->'tasks', '[]'::jsonb));

  return jsonb_build_object('ok', true, 'id', v_id, 'pj', v_pj);
end $function$;
