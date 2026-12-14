/*
 * รอบที่ 337 — ปิดคำขอวางบิลว่า "ออกเอกสารแล้ว" ต้องเป็นฝ่ายบัญชีเท่านั้น
 *
 * ของเดิม billing_request_closed() กันไว้แค่ 4 ช่อง (customer_id, kind, no, by_name)
 * ส่วน status, doc_no, closed_by, closed_at, why เปิดโล่ง และนโยบาย billing_req_close
 * ยอมให้ "คนที่แจ้งคำขอเอง" (by_id) แก้แถวได้ แปลว่าฝ่ายโครงการยิง UPDATE
 * เข้าตารางตรง ๆ ผ่าน PostgREST แล้วปิดคำขอของตัวเองได้
 *
 * พิสูจน์บนฐานจริงในธุรกรรมที่ถอยคืน 14 ธ.ค. 2569 — ฝ่ายโครงการสั่ง
 *   update billing_requests set status='done', doc_no='INV-ไม่มีจริง', closed_by='ทดสอบ acc'
 * ผ่าน คำขอกลายเป็น done พร้อมเลขเอกสารที่ไม่มีอยู่จริง และชื่อคนปิดเป็นฝ่ายบัญชี
 *
 * ผลที่ตามมา: คำขอหลุดจากรายการ "ยังไม่ได้ออกเอกสาร" ของฝ่ายบัญชี
 * งานนั้นจะไม่ถูกวางบิล และไม่มีใครรู้ว่าตกหล่น
 * ฟังก์ชัน billing_request_done() กันบทบาทไว้ถูกแล้ว แต่ด่านอยู่ที่ฟังก์ชันอย่างเดียว
 *
 * ที่แก้: ย้ายด่านลงมาที่ทริกเกอร์ ซึ่งทุกทางเขียนต้องผ่าน
 *   - ปิดว่า done หรือแตะเลขเอกสาร → ต้องมีบทบาท acc
 *   - ยกเลิกต้องบอกเหตุผล (เท่ากับที่ billing_request_cancel ทำอยู่)
 *   - ชื่อคนปิดและเวลาปิด ทริกเกอร์ประทับเอง ค่าที่ส่งมาไม่มีผล
 *     (กันการสวมชื่อคนอื่น ซึ่งของเดิมทำได้แม้แต่ฝ่ายบัญชีเอง)
 */

create or replace function public.billing_request_closed()
 returns trigger
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_me text;
begin
  if old.status <> 'open' then
    raise exception 'request_closed';
  end if;
  /*
   * project_id เพิ่มเข้ามาในรอบนี้ — ของเดิมย้ายคำขอไปชี้โปรเจคอื่นหรือล้างทิ้งได้
   * (ที่เดิมดูเหมือนกันไว้ เพราะการทดสอบไปโดนด่าน request_closed ก่อน)
   * ฝ่ายบัญชีจะได้ไม่ออกบิลผิดงาน
   */
  if new.customer_id is distinct from old.customer_id
     or new.project_id is distinct from old.project_id
     or new.kind is distinct from old.kind
     or new.no is distinct from old.no
     or new.by_name is distinct from old.by_name then
    raise exception 'request_locked';
  end if;

  /* คำสั่งดูแลระบบและการกู้คืนข้อมูลไม่ติด (แบบเดียวกับ guard_project_owner) */
  if auth.uid() is null then
    return new;
  end if;

  /* "ออกเอกสารแล้ว" เป็นคำพูดของฝ่ายบัญชี คนอื่นพูดแทนไม่ได้ */
  if new.status = 'done' and not public.has_role('acc') then
    raise exception 'request_acc_only' using errcode = 'P0001',
      hint = 'ปิดคำขอว่าออกเอกสารแล้วได้เฉพาะฝ่ายบัญชี';
  end if;
  if new.doc_no is distinct from old.doc_no and not public.has_role('acc') then
    raise exception 'request_acc_only' using errcode = 'P0001',
      hint = 'ใส่เลขเอกสารในคำขอได้เฉพาะฝ่ายบัญชี';
  end if;
  if new.status = 'done' and coalesce(btrim(new.doc_no), '') = '' then
    raise exception 'need_doc' using errcode = 'P0001',
      hint = 'ปิดคำขอต้องใส่เลขเอกสารที่ออกจริง';
  end if;
  if new.status = 'cancelled' and coalesce(btrim(new.why), '') = '' then
    raise exception 'need_cancel_reason' using errcode = 'P0001',
      hint = 'ยกเลิกคำขอต้องบอกเหตุผล';
  end if;

  /* ชื่อคนปิดและเวลาปิด ประทับเองเสมอ ค่าที่ส่งมาไม่มีผล */
  if new.status in ('done', 'cancelled') then
    select btrim(e.first_name || ' ' || e.last_name) into v_me
      from public.user_accounts a
      join public.employees e on e.id = a.employee_id
     where a.user_id = auth.uid();
    new.closed_by := coalesce(v_me, '');
    new.closed_at := now();
  end if;

  return new;
end;
$function$;
