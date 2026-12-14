/*
 * งานออกจากกล่อง PM พร้อมกับการเปิดโปรเจค ไม่ใช่คำขอแยก (รอบที่ 324)
 *
 * พบตอนไล่งานหนึ่งงานตั้งแต่ต้นจนจบ (tools/qa/r324/one-job-e2e.mjs)
 * เปิดโปรเจคสำเร็จแล้วแถวในกล่องยังอยู่ เพราะคนลบคือหน้าเว็บในคำขอถัดไป
 * ถ้าคำขอนั้นไม่ถึง (เน็ตหลุด ปิดจอ) งานค้างในกล่องและกดรับใหม่ไม่ได้ เพราะตอบ dup
 *
 * ของเดิมคัดลอกมาจาก pg_get_functiondef บนฐานจริง แล้วเติมเฉพาะคำสั่งลบแถวในกล่อง
 * ลบด้วย id ของแถวที่อ่านไว้ก่อน insert ไม่ใช่ด้วย pj
 * เพราะ returning เขียนทับ v_pj ด้วยเลขใหม่ของโปรเจคที่ตั้งเอง ซึ่งอาจตรงกับ pj ของงานอื่นในกล่อง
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

  /*
   * งานออกจากกล่องในคำสั่งเดียวกับที่เปิดโปรเจค (รอบที่ 324)
   *
   * ของเดิมหน้าเว็บลบแถวในกล่องเป็นคำขอแยกหลังจากนี้ (pm.ts "ยืนยันแล้วงานออกจากกล่อง")
   * ถ้าเน็ตหลุดหรือปิดเบราว์เซอร์คั่นตรงกลาง โปรเจคเกิดแล้วแต่งานยังค้างในกล่อง
   * แล้วกดรับใหม่ก็ไม่ได้ เพราะด่านกันซ้ำด้านบนตอบ dup — งานค้างในกล่องถาวร
   * ลบในธุรกรรมเดียวกันตรงนี้ คำสั่งลบของหน้าเว็บจะกลายเป็นคำสั่งที่ไม่เจอแถว ซึ่งไม่เป็นไร
   */
  if v_in.id is not null then
    delete from public.project_inbox where id = v_in.id;
  end if;

  perform public.project_tasks_put(v_id, coalesce(p->'tasks', '[]'::jsonb));

  return jsonb_build_object('ok', true, 'id', v_id, 'pj', v_pj);
end $function$;
