/*
 * ผู้อนุมัติที่มีบัญชีแต่ไม่ได้อยู่ในทะเบียนพนักงาน ก็ต้องมีชื่อ (รอบที่ 267)
 *
 * รอบที่ 266 หาชื่อผู้อนุมัติจากตารางพนักงานอย่างเดียว
 * แต่บัญชีผู้บริหารไม่ได้ผูกกับทะเบียนพนักงาน (เป็นเจ้าของกิจการ ไม่ใช่ลูกจ้างในทะเบียน)
 * หน้าจอจึงขึ้นว่า "ยังไม่มีใครอยู่ในตำแหน่งนี้ ใบจะค้างรอไว้ก่อน" ทั้งที่มีคนอนุมัติอยู่จริง
 * และอนุมัติได้จริงด้วย เพราะ has_role() ยอมรับบัญชีที่ไม่ผูกทะเบียนอยู่แล้ว
 *
 * แก้ให้หาสองทางตามลำดับ
 *   1. คนในทะเบียนที่อยู่ตำแหน่งนั้นและยังทำงานอยู่ (ปกติทุกตำแหน่ง)
 *   2. บัญชีที่ถือบทบาทนั้นอยู่ ใช้ชื่อที่ตั้งไว้ในบัญชี ไม่มีก็ใช้ชื่อผู้ใช้
 * ไม่เจอทั้งสองทางค่อยบอกว่าใบจะค้างรอ
 */

create or replace function public.my_approver(p_kind text)
 returns jsonb
 language plpgsql
 stable
 security definer
 set search_path to ''
as $function$
declare
  v_me   uuid := public.my_employee_id();
  v_role text;
  v_name text;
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

comment on function public.my_approver(text) is
  'ใบของคนที่ถามไปถึงบทบาทไหนและชื่ออะไร — หาจากทะเบียนก่อน ไม่เจอค่อยดูบัญชีที่ถือบทบาทนั้น (รอบที่ 267)';
