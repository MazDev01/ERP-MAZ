/*
 * ใบเบิกที่มีค่าใช้จ่ายนอกสายหัวหน้า ต้องถึงผู้บริหารจริง (รอบที่ 343)
 *
 * ที่พบจากคู่มือทดสอบ ส่วนที่ 3 ข้อ ME-EX-11
 *   หน้าเว็บขึ้นแถบสีฟ้า "ทั้งใบจะส่งถึงผู้บริหารเป็นผู้อนุมัติ" และบรรทัดบนเปลี่ยนเป็น
 *   "ยื่นถึง ธนกร ใจกว้าง · ผู้บริหาร" แต่ใบที่ยื่นจริงถูกประทับเป็น gm
 *
 * ต้นเหตุ
 *   รอบที่ 149 ตั้ง claim_route() ให้คิดผู้อนุมัติใหม่ตามประเภทค่าใช้จ่าย (ประเภทที่
 *   expense_kind_routes ชี้ไป ceo ทำให้ทั้งใบไป ceo) และให้ claim_rows_route ประทับค่านั้น
 *   รอบที่ 330 เพิ่มด่าน guard_claim_route กันคนยื่นเลือกผู้อนุมัติเอง แต่ด่านนั้นประทับ
 *   route_of('expense', ...) ทื่อ ๆ ทุกครั้งที่ approver_role ถูกเขียน จึงทับค่าของ claim_route ทิ้ง
 *
 * พิสูจน์บนฐานจริงแล้ว (ในธุรกรรมที่ถอยคืน) 15 ธ.ค. 2569
 *   ยื่นใบของฝ่ายบัญชีที่มีรายการ "ค่ารับรองลูกค้า" → approver_role = gm
 *   claim_route(ใบเดียวกัน, 'gm') คืน 'ceo'
 *   สั่ง update ... set approver_role = 'ceo' ตรง ๆ → ด่านเปลี่ยนกลับเป็น 'gm'
 *   ผลคือค่าใช้จ่ายที่บริษัทกำหนดให้ผู้บริหารตัดสิน ถูก GM อนุมัติได้เอง
 *
 * ที่แก้: ด่านยังประทับเองเสมอ (ค่าที่หน้าจอส่งมาไม่มีผลเหมือนเดิม) แต่ประทับผ่าน
 * claim_route() ซึ่งเป็นสูตรเดียวกับที่หน้าเว็บใช้บอกผู้ยื่นว่าใบจะถึงใคร
 */
create or replace function public.guard_claim_route()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_route text := public.route_of('expense', new.employee_id);
begin
  if v_route is null then
    raise exception 'no_route' using errcode = 'P0001',
      hint = 'ยังไม่ได้ตั้งสายอนุมัติใบเบิกของตำแหน่งนี้ — แจ้งฝ่ายบุคคล';
  end if;
  /* ประทับเองเสมอ ค่าที่ส่งมาจากหน้าจอไม่มีผล — แต่คิดประเภทค่าใช้จ่ายด้วย (รอบที่ 343) */
  new.approver_role := coalesce(public.claim_route(new.id, v_route), v_route);
  return new;
end $function$;

comment on function public.guard_claim_route() is
  'ประทับสายอนุมัติใบเบิกจาก claim_route(route_of) เสมอ กันคนยื่นเลือกผู้อนุมัติเอง และไม่ทับสายผู้บริหารของค่าใช้จ่ายนอกสาย (รอบที่ 343)';
