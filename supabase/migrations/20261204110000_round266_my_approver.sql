/*
 * ถามฐานข้อมูลว่า "ใบของฉันไปถึงใคร" ได้ทั้งชื่อและตำแหน่ง (รอบที่ 266)
 *
 * รอบที่ 265 ให้หน้าจอถาม route_of เพื่อให้ได้ "บทบาทผู้อนุมัติ" ที่ตรงกับที่ประทับลงใบจริง
 * แต่ยังหาชื่อคนไม่ได้ เพราะพนักงานทั่วไปอ่านทะเบียนพนักงานได้เฉพาะแถวของตัวเอง
 * หน้าจอจึงถอยไปใช้ชื่อที่พิมพ์ไว้ในตั้งค่าระบบ ซึ่งเป็นชื่อเดิมที่ไม่ตรงกับคนปัจจุบัน
 *
 * ฟังก์ชันนี้ตอบทั้งบทบาทและชื่อในครั้งเดียว โดยไม่เปิดทะเบียนพนักงานให้ใครเพิ่ม
 * คืนเฉพาะชื่อของผู้อนุมัติใบของคนที่ถามเท่านั้น ไม่ใช่รายชื่อทั้งบริษัท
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

  /* คนที่อยู่ตำแหน่งนั้นและยังทำงานอยู่ — มีหลายคนให้เอาคนที่เข้างานก่อน
     ไม่มีใครเลยก็ตอบบทบาทไปอย่างเดียว หน้าจอจะได้บอกว่าใบจะค้างรอ */
  select trim(e.first_name || ' ' || coalesce(e.last_name, '')) into v_name
    from public.employees e
   where coalesce(nullif(e.pos_key, ''), e.position) = v_role
     and e.status = 'active'
   order by e.started_at
   limit 1;

  return jsonb_build_object('ok', true, 'role', v_role, 'name', coalesce(v_name, ''));
end $function$;

revoke all on function public.my_approver(text) from public, anon;
grant execute on function public.my_approver(text) to authenticated;

comment on function public.my_approver(text) is
  'ใบของคนที่ถามไปถึงบทบาทไหนและชื่ออะไร — ใช้สายเดียวกับที่ประทับลงใบ (รอบที่ 266)';
