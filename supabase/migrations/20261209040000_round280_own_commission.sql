/*
 * รอบที่ 280 — ผู้จัดการอนุมัติค่าคอมมิชชันของตัวเองไม่ได้
 *
 * commission_decide ตรวจแต่บทบาท (ต้องเป็น gm) ไม่ได้ดูว่าใบนั้นเป็นของใคร
 * ถ้าผู้จัดการทั่วไปมีชื่อเป็นคนขายของดีล หรือเป็นผู้จัดการโปรเจค
 * (commission_build แจกค่าคอมตามสองช่องนั้น) ก็เซ็นเงินของตัวเองได้
 * พิสูจน์แล้วบนสแตกทดสอบ (tools/qa/r280/hunt.mjs) — ตอบ ok แล้วสถานะเป็น approved
 *
 * ด่านนี้เขียนให้เหมือน decide_request ที่กัน own_request อยู่แล้วตั้งแต่ต้น
 * (ถ้าเจอใบของตัวเอง ต้องให้ผู้บริหารเป็นคนเซ็น)
 */
begin;

create or replace function public.commission_decide(p_id uuid, p_ok boolean, p_note text default ''::text)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_me    uuid := public.my_employee_id();
  v_owner uuid;
begin
  if not public.has_role('gm') then
    return jsonb_build_object('ok', false, 'reason', 'not_gm');
  end if;
  if not p_ok and btrim(coalesce(p_note, '')) = '' then
    return jsonb_build_object('ok', false, 'reason', 'need_reason');
  end if;

  select employee_id into v_owner from public.commissions where id = p_id and status = 'pending';
  if v_owner is null then
    return jsonb_build_object('ok', false, 'reason', 'not_pending');
  end if;
  /* ค่าคอมของตัวเองเซ็นเองไม่ได้ (รอบที่ 280) — ให้ผู้บริหารเซ็นแทน */
  if v_me is not null and v_owner = v_me then
    return jsonb_build_object('ok', false, 'reason', 'own_commission');
  end if;

  update public.commissions
     set status = case when p_ok then 'approved' else 'rejected' end,
         decided_by = v_me, decided_at = now(), note = left(coalesce(p_note, ''), 500)
   where id = p_id and status = 'pending';
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_pending');
  end if;
  return jsonb_build_object('ok', true);
end $function$;

commit;
