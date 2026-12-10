/*
 * รอบที่ 301 (#28) · เปิดรอบจ่ายของกลุ่มหนึ่ง ต้องไม่ปลดใบเบิกที่อีกกลุ่มจ่ายไปแล้ว
 *
 * ของเดิม (รอบที่ 3) ล้าง paid_in ของทุกใบที่ paid_in = เดือนนั้น ไม่สนกลุ่มจ่าย
 * เปิดรอบของพนักงานรายวันใหม่ ใบเบิกของคนรายเดือนที่จ่ายไปแล้วจึงกลับเป็นยังไม่จ่าย
 * แล้วเข้าสลิปรอบถัดไปอีกครั้ง = จ่ายซ้ำ
 *
 * ยึด "ใครอยู่ในสลิปของรอบนั้นกลุ่มนั้น" (payslip_lines) ไม่ใช่ประเภทพนักงาน ณ วันนี้
 * เป็นเงื่อนไขเดียวกับที่ close_payrun ใช้ประทับ (รอบที่ 300)
 *
 * ฝั่งปิดรอบของตั๋วนี้ (ประทับเฉพาะใบที่เข้าสลิปจริง) แก้ไปแล้วในรอบที่ 300
 */
create or replace function public.reopen_payrun(p_month text, p_group text, p_why text)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_me  uuid := public.my_employee_id();
  v_why text := coalesce(trim(p_why), '');
begin
  if not public.has_role('hr') then
    return jsonb_build_object('ok', false, 'reason', 'not_hr');
  end if;
  if v_why = '' then
    return jsonb_build_object('ok', false, 'reason', 'need_reason');
  end if;

  update public.payruns set closed = false, sum = null
   where month = p_month and pay_group = p_group and closed;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_closed');
  end if;

  update public.payslips set published = false, published_at = null
   where month = p_month and pay_group = p_group;
  update public.expense_claims c set paid_in = null
   where c.paid_in = p_month
     and exists (select 1 from public.payslip_lines s
                  where s.month = p_month
                    and s.pay_group = p_group
                    and s.employee_id = c.employee_id);
  perform public.void_pay_approval(p_month, p_group, v_why);

  insert into public.pay_reopens (kind, month, pay_group, why, by)
  values ('payrun', p_month, p_group, v_why, v_me);
  insert into public.audit_log (actor, action, detail)
  values (auth.uid(), 'reopen_payrun',
          jsonb_build_object('month', p_month, 'group', p_group, 'why', v_why));
  return jsonb_build_object('ok', true);
end $$;

revoke execute on function public.reopen_payrun(text, text, text) from public, anon;
grant execute on function public.reopen_payrun(text, text, text) to authenticated;
