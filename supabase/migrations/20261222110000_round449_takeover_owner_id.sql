/*
 * รอบที่ 449 — "รับช่วงดูแล" ต้องย้ายเจ้าของจริง ไม่ใช่แค่ชื่อบนจอ (รายงานปัญหา SAL-P01)
 *
 * move_customer สาขา owner เดิมแก้แค่ customers.owner (ข้อความชื่อ) ไม่แตะ owner_id
 * (รหัสพนักงาน) · ทริกเกอร์ quotation_who คัดลอก owner_id เดิมเป็น seller_id ของใบ
 * และ accept_quotation ส่งต่อเป็น deals.seller_id ซึ่ง commission_build ใช้จ่ายค่าคอมฝ่ายขาย
 * ผลคือคนรับช่วงปิดการขายได้ แต่ค่าคอมไปเข้าผู้ดูแลเดิม และดูจากหน้าจอไม่ออกเพราะชื่อเปลี่ยนแล้ว
 *
 * แก้: สาขา owner อัปเดต owner_id = my_employee_id() (คนที่กดรับช่วง) พร้อม owner ในธุรกรรมเดียว
 * ผู้สนใจจึงเป็นของคนรับช่วงทั้งระบบ งานที่ปิดหลังจากนั้นค่าคอมเข้าคนรับช่วง
 *
 * เจ้าของเคาะ 22 ธ.ค. 2569: ใบเสนอราคาที่ออกไปแล้วก่อนรับช่วงคงค่าคอมกับผู้ออกใบเดิม
 * (seller_id ของใบเก่าไม่ถูกแตะ) — จึงไม่อัปเดตย้อนหลัง แก้เฉพาะ owner_id ของลูกค้า
 *
 * ส่วนอื่นของฟังก์ชันคงเดิมทุกบรรทัด
 */
create or replace function public.move_customer(
  p_customer uuid,
  p_kind     text,
  p_to       text,
  p_reason   text default ''
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_c    record;
  v_from text;
  v_why  text := coalesce(p_reason, '');
begin
  if not public.can_edit_sales() then
    return jsonb_build_object('ok', false, 'reason', 'denied');
  end if;
  if p_kind not in ('status', 'owner') or coalesce(btrim(p_to), '') = '' then
    return jsonb_build_object('ok', false, 'reason', 'bad_input');
  end if;

  select c.status, c.owner into v_c from public.customers c where c.id = p_customer for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  v_from := case p_kind when 'status' then v_c.status else v_c.owner end;
  if v_from = p_to then
    return jsonb_build_object('ok', true);
  end if;

  if p_kind = 'status' then
    update public.customers
       set status = p_to, closed_reason = case when p_to = 'รอนัดหมาย' then '' else v_why end
     where id = p_customer;
  else
    /* รับช่วงดูแล — ย้ายทั้งชื่อและรหัสพนักงานให้คนที่กด (SAL-P01) ค่าคอมงานใหม่จะเข้าคนรับช่วง
       coalesce กันกรณีผู้เรียกยังไม่ผูกรหัสพนักงาน จะได้ไม่ลบ owner_id เดิมทิ้ง */
    update public.customers
       set owner = p_to, owner_id = coalesce(public.my_employee_id(), owner_id)
     where id = p_customer;
  end if;

  insert into public.customer_changes (customer_id, kind, from_value, to_value, reason, by_name, by_id)
  values (p_customer, p_kind, v_from, p_to, v_why, public.my_name(), public.my_employee_id());

  return jsonb_build_object('ok', true);
end $function$;

revoke all on function public.move_customer(uuid, text, text, text) from public, anon;
grant execute on function public.move_customer(uuid, text, text, text) to authenticated, service_role;
