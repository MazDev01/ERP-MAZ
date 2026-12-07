/*
 * ป้าย "ยื่นถึง" ของใบเบิก ต้องดูประเภทค่าใช้จ่ายด้วย (รอบที่ 268)
 *
 * SRS 3.2.10 แยกสายอนุมัติใบเบิกตามประเภทค่าใช้จ่าย
 *   ค่าน้ำมัน · ค่าเดินทาง · ค่าคอมมิชชั่น → ผู้จัดการทั่วไป
 *   ค่าใช้จ่ายอื่น ๆ                      → ผู้บริหาร (ปนแถวเดียวก็ขึ้นทั้งใบ)
 * ฐานข้อมูลประทับลงใบด้วย claim_route() มาตั้งแต่รอบที่ 149 แล้ว
 * แต่ my_approver() ตอบจาก route_of() อย่างเดียว ซึ่งรู้แค่ "ตำแหน่งของผู้ยื่น"
 * ป้ายจึงขึ้นผู้จัดการทั่วไปตลอด ทั้งที่ใบจริงไปถึงผู้บริหาร (เจ้าของตรวจพบ 7 ธ.ค. 2569)
 *
 * แก้ด้วยการรับเดือนของใบเข้ามา แล้วส่งต่อให้ claim_route() ตัวเดียวกับที่ประทับลงใบ
 * ป้ายกับใบจึงพูดตรงกันเสมอ ไม่ใช่คนละสูตร
 *
 * ใบที่ยื่นไปแล้วใช้ผู้อนุมัติที่ประทับไว้บนใบ — ผู้อนุมัติต้องไม่เปลี่ยนกลางคันหลังกดส่ง
 */

create or replace function public.my_approver(p_kind text, p_month text)
 returns jsonb
 language plpgsql
 stable
 security definer
 set search_path to ''
as $function$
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
end $function$;

comment on function public.my_approver(text, text) is
  'ใบของคนที่ถามไปถึงบทบาทไหนและชื่ออะไร — ใบเบิกส่งเดือนมาด้วย จะคิดตามประเภทค่าใช้จ่ายเหมือนที่ประทับลงใบ (รอบที่ 268)';

/* แบบไม่ส่งเดือน — คงไว้ให้หน้าลาและหน้าโอทีเรียกเหมือนเดิม */
create or replace function public.my_approver(p_kind text)
 returns jsonb
 language sql
 stable
 security definer
 set search_path to ''
as $function$
  select public.my_approver(p_kind, null::text)
$function$;

comment on function public.my_approver(text) is
  'ใบของคนที่ถามไปถึงบทบาทไหนและชื่ออะไร — ไม่ระบุเดือน (รอบที่ 268)';

grant execute on function public.my_approver(text, text) to authenticated;
grant execute on function public.my_approver(text) to authenticated;

notify pgrst, 'reload schema';
