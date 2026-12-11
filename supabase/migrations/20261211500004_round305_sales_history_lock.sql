/*
 * รอบที่ 305 · #60 ข้อ 6 — ประวัติของฝ่ายขายต้องแก้ย้อนหลังไม่ได้จริง
 *
 * customer_changes · deal_contracts · quotation_revisions ออกแบบไว้เป็นหลักฐาน
 * แต่ฝ่ายขายยิงคำสั่งตรงแก้หรือลบได้ และเปลี่ยนสถานะ/ผู้ดูแลลูกค้าได้โดยไม่ทิ้งร่องรอย
 *
 * ถอนสิทธิ์ตารางตรง ๆ จึงได้ผลเป็นความผิดพลาด ไม่ใช่ "สำเร็จ 0 แถว"
 * การลบตามใบแม่ (on delete cascade) ทำในนามเจ้าของตาราง จึงยังทำงานตามเดิม
 */

/* ประวัติลูกค้า: เขียนได้ทางฟังก์ชันของฐานข้อมูลเท่านั้น ไม่งั้นแต่งประวัติเพิ่มได้ */
revoke insert, update, delete on public.customer_changes from authenticated, anon;
drop policy if exists customer_changes_write on public.customer_changes;
drop policy if exists customer_changes_change on public.customer_changes;
drop policy if exists customer_changes_delete on public.customer_changes;

/* สัญญาที่แนบและสำเนาใบเสนอราคา: เพิ่มได้อย่างเดียว */
revoke update, delete on public.deal_contracts from authenticated, anon;
drop policy if exists deal_contracts_change on public.deal_contracts;
revoke update, delete on public.quotation_revisions from authenticated, anon;
drop policy if exists quotation_revisions_change on public.quotation_revisions;

/* เปลี่ยนสถานะหรือผู้ดูแล พร้อมลงประวัติในธุรกรรมเดียว ค่าเดิมอ่านจากฐานข้อมูลเอง */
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
    update public.customers set owner = p_to where id = p_customer;
  end if;

  insert into public.customer_changes (customer_id, kind, from_value, to_value, reason, by_name, by_id)
  values (p_customer, p_kind, v_from, p_to, v_why, public.my_name(), public.my_employee_id());

  return jsonb_build_object('ok', true);
end $function$;

revoke all on function public.move_customer(uuid, text, text, text) from public, anon;
grant execute on function public.move_customer(uuid, text, text, text) to authenticated, service_role;

/*
 * กันการแก้สองช่องนี้ด้วยคำสั่งตรง
 * ต้องเป็น security invoker: current_user จะเป็น authenticated เฉพาะตอนผู้ใช้ยิงเอง
 * ในฟังก์ชันของระบบ (move_customer, lead_quoted, accept_quotation, cancel_deal,
 * customer_paid) current_user เป็นเจ้าของฟังก์ชัน จึงผ่านตามเดิม
 */
create or replace function public.guard_customer_move()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  if current_user in ('authenticated', 'anon')
     and (new.status is distinct from old.status
          or new.owner is distinct from old.owner
          or new.owner_id is distinct from old.owner_id) then
    raise exception 'เปลี่ยนสถานะหรือผู้ดูแลต้องทำผ่านหน้าจอที่ลงประวัติให้ (move_customer)'
      using errcode = '42501';
  end if;
  return new;
end $function$;

revoke all on function public.guard_customer_move() from public, anon, authenticated;

drop trigger if exists customers_guard_move on public.customers;
create trigger customers_guard_move
  before update on public.customers
  for each row execute function public.guard_customer_move();
