begin;

/*
 * SAL-P01 — "รับช่วงดูแล" ต้องย้ายเจ้าของจริง ไม่ใช่แค่ชื่อบนจอ
 *
 * ตาราง customers เก็บผู้ดูแลไว้สองช่อง: owner (ชื่อที่เห็นบนจอ) กับ owner_id (ตัวคนจริง)
 * ของเดิม move_customer เปลี่ยนแต่ owner ส่วน owner_id ยังเป็นคนเดิม
 * พอออกใบเสนอราคา ทริกเกอร์ quotation_who คัด owner_id ไปเป็น seller_id ของใบ
 * แล้วดีลก็รับต่อ ค่าคอมมิชชันจึงเข้าคนเดิมทั้งที่งานย้ายมือไปแล้ว
 *
 * หาเจ้าของใหม่จากชื่อในทะเบียนพนักงาน ชื่อซ้ำหรือหาไม่เจอก็ปล่อยว่างไว้
 * ดีกว่าค้างชื่อคนเดิมที่ไม่ได้ทำงานรายนี้แล้ว (ใบที่ออกใหม่จะถามชื่อคนกรอกแทน)
 */
create or replace function public.move_customer(p_customer uuid, p_kind text, p_to text, p_reason text default ''::text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_c    record;
  v_from text;
  v_why  text := coalesce(p_reason, '');
  v_to   uuid;
  v_n    int;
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
    /* คนที่รับช่วงมักเป็นคนกดเอง ถ้าชื่อตรงกับตัวเองก็ใช้รหัสของตัวเองได้เลย */
    if btrim(p_to) = public.my_name() then
      v_to := public.my_employee_id();
    else
      /* ชื่อซ้ำหรือหาไม่เจอ ปล่อย owner_id ว่างไว้ ดีกว่าเดาผิดคน */
      select count(*) into v_n
        from public.employees e
       where btrim(e.first_name || ' ' || e.last_name) = btrim(p_to)
         and e.status = 'active';
      if v_n = 1 then
        select e.id into v_to
          from public.employees e
         where btrim(e.first_name || ' ' || e.last_name) = btrim(p_to)
           and e.status = 'active';
      else
        v_to := null;
      end if;
    end if;
    update public.customers set owner = p_to, owner_id = v_to where id = p_customer;
  end if;

  insert into public.customer_changes (customer_id, kind, from_value, to_value, reason, by_name, by_id)
  values (p_customer, p_kind, v_from, p_to, v_why, public.my_name(), public.my_employee_id());

  return jsonb_build_object('ok', true);
end $function$;

commit;
