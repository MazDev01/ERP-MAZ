-- รอบที่ 393 — SAL-P23 (เจ้าของเลือก ก): ย้อนการตัดสินค่าคอมได้จนกว่ารอบเงินเดือนปิด
--
-- GM/ผู้บริหารกด "อนุมัติ/ไม่อนุมัติ" ค่าคอมแล้วเดิมย้อนไม่ได้เลย กดผิดแถว/ผิดยอดครั้งเดียวค้างถาวร
-- เพิ่มฟังก์ชันย้อนกลับเป็น "รออนุมัติ" ได้จนกว่ารอบเงินเดือนของเดือนที่จะจ่ายจะปิด และลงประวัติทุกครั้ง
-- (กล่องยืนยันก่อนกดอนุมัติอยู่ฝั่งหน้าจอ)

begin;

create or replace function public.commission_revert(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_me    uuid := public.my_employee_id();
  v_row   public.commissions;
  v_group text;
begin
  if not (public.has_role('gm') or public.has_role('ceo')) then
    return jsonb_build_object('ok', false, 'reason', 'not_gm');
  end if;

  select * into v_row from public.commissions
   where id = p_id and status in ('approved', 'rejected') for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_decided');
  end if;

  /* ค่าคอมของตัวเองเซ็น/ย้อนเองไม่ได้ (รอบที่ 280) — ให้ผู้บริหารทำแทน */
  if v_me is not null and v_row.employee_id = v_me then
    return jsonb_build_object('ok', false, 'reason', 'own_commission');
  end if;
  if not public.commission_signer(v_row.employee_id) then
    return jsonb_build_object('ok', false, 'reason', 'not_gm');
  end if;

  /* ย้อนได้เฉพาะเมื่อรอบเงินเดือนของเดือนที่จะจ่ายยังไม่ปิด — ปิดแล้วเงินเข้าสลิปไปแล้ว */
  v_group := public.pay_group_of(v_row.employee_id);
  perform pg_advisory_xact_lock(hashtext('payrun:' || v_row.pay_month || ':' || v_group));
  if exists (select 1 from public.payruns
              where month = v_row.pay_month and pay_group = v_group and closed) then
    return jsonb_build_object('ok', false, 'reason', 'payrun_closed', 'pay_month', v_row.pay_month);
  end if;

  update public.commissions
     set status = 'pending', decided_by = null, decided_at = null, note = ''
   where id = p_id;

  insert into public.audit_log (actor, action, target, detail)
  values (auth.uid(), 'commission_revert', p_id,
          jsonb_build_object('from', v_row.status, 'pay_month', v_row.pay_month, 'amount', v_row.amount));

  return jsonb_build_object('ok', true);
end $function$;

revoke all on function public.commission_revert(uuid) from public, anon;
grant execute on function public.commission_revert(uuid) to authenticated;

notify pgrst, 'reload schema';

commit;
