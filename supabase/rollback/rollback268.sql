/* นิยามฟังก์ชัน my_approver ที่ใช้อยู่จริงก่อนลงรอบที่ 269 (รอบที่ 268)
   ดึงด้วย pg_get_functiondef เมื่อ 2026-12-07T07:15:15.351Z
   ใช้ถอยกลับ: รันไฟล์นี้ แล้ว drop function public.my_approver(text,text,text[]) ถ้ามี */

CREATE OR REPLACE FUNCTION public.my_approver(p_kind text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select public.my_approver(p_kind, null::text)
$function$
;

CREATE OR REPLACE FUNCTION public.my_approver(p_kind text, p_month text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_me    uuid := public.my_employee_id();
  v_role  text;
  v_name  text;
  v_claim uuid;
  v_st    text;
  v_stamp text;
begin
  if v_me is null then
    return jsonb_build_object('ok', false, 'reason', 'no_account');
  end if;
  if p_kind not in ('leave', 'ot', 'expense') then
    return jsonb_build_object('ok', false, 'reason', 'bad_kind');
  end if;

  v_role := public.route_of(p_kind, v_me);
  if v_role is null then
    return jsonb_build_object('ok', false, 'reason', 'no_route');
  end if;

  /* ใบเบิกของเดือนที่ถาม — ประเภทค่าใช้จ่ายในใบเปลี่ยนผู้อนุมัติได้ */
  if p_kind = 'expense' and coalesce(p_month, '') <> '' then
    select c.id, c.status, c.approver_role into v_claim, v_st, v_stamp
      from public.expense_claims c
     where c.employee_id = v_me
       and c.month = p_month
     limit 1;
    if v_claim is not null then
      if v_st = 'draft' then
        /* ยังเป็นร่าง — คิดสด ๆ ด้วยฟังก์ชันเดียวกับที่ประทับลงใบ */
        v_role := public.claim_route(v_claim, v_role);
      elsif coalesce(v_stamp, '') <> '' then
        /* ยื่นไปแล้ว — ยึดผู้อนุมัติที่ประทับไว้บนใบ */
        v_role := v_stamp;
      end if;
    end if;
  end if;

  /* ทางที่หนึ่ง — คนในทะเบียนที่อยู่ตำแหน่งนั้น มีหลายคนเอาคนที่เข้างานก่อน */
  select trim(e.first_name || ' ' || coalesce(e.last_name, '')) into v_name
    from public.employees e
   where coalesce(nullif(e.pos_key, ''), e.position) = v_role
     and e.status = 'active'
   order by e.started_at
   limit 1;

  /* ทางที่สอง — บัญชีที่ถือบทบาทนั้น แม้ไม่ได้ผูกกับทะเบียนพนักงาน (เช่นผู้บริหาร) */
  if coalesce(v_name, '') = '' then
    select coalesce(nullif(trim(a.display_name), ''), a.username) into v_name
      from public.user_accounts a
      left join public.employees e2 on e2.id = a.employee_id
     where a.status = 'active'
       and v_role = any (a.roles)
       and (a.employee_id is null or e2.status = 'active')
     order by a.created_at
     limit 1;
  end if;

  return jsonb_build_object('ok', true, 'role', v_role, 'name', coalesce(v_name, ''));
end $function$
;

/* ฟังก์ชันสามอาร์กิวเมนต์เป็นของรอบที่ 269 เท่านั้น ถอยกลับแล้วต้องไม่เหลือไว้ */
drop function if exists public.my_approver(text, text, text[]);

notify pgrst, 'reload schema';
