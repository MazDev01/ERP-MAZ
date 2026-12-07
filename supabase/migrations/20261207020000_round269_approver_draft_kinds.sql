/*
 * ป้าย "ยื่นถึง" ของใบที่ยังเป็นร่าง ต้องคิดจากประเภทที่กำลังกรอกอยู่ (รอบที่ 269)
 *
 * รอบที่ 268 ให้ฐานข้อมูลคิดผู้อนุมัติจากแถวใน expense_other_rows
 * แต่ใบที่ยังไม่กดยื่นเก็บอยู่ในเครื่องผู้ใช้ ยังไม่ได้ลงฐานข้อมูล
 * ฐานข้อมูลจึงเห็นใบเปล่าและตอบผู้จัดการทั่วไป ทั้งที่จอกำลังมีค่ารับรองลูกค้าอยู่
 * (เจอตอนทดลองใช้บนเว็บจริงด้วยบัญชีฝ่ายขาย 7 ธ.ค. 2569)
 *
 * แก้ด้วยการให้หน้าจอส่งรายการประเภทที่กำลังกรอกมาด้วย
 * กติกายังเป็นกติกาเดียวกับ claim_route คือเทียบกับ expense_kind_routes
 * ประเภทที่ไม่ได้ระบุสายไว้ถือว่าไปถึงผู้บริหาร
 *
 * ใบที่ยื่นไปแล้วไม่สนใจรายการที่ส่งมา — ยึดผู้อนุมัติที่ประทับไว้บนใบ
 */

create or replace function public.my_approver(p_kind text, p_month text, p_kinds text[])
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
  v_sent  boolean := false;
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

  if p_kind = 'expense' then
    /* ใบของเดือนที่ถาม ถ้ามีอยู่ในฐานข้อมูลแล้ว */
    if coalesce(p_month, '') <> '' then
      select c.id, c.status, c.approver_role into v_claim, v_st, v_stamp
        from public.expense_claims c
       where c.employee_id = v_me and c.month = p_month
       limit 1;
    end if;

    if v_claim is not null and v_st is distinct from 'draft' and coalesce(v_stamp, '') <> '' then
      /* ยื่นไปแล้ว — ผู้อนุมัติไม่เปลี่ยนกลางคัน */
      v_role := v_stamp;
    else
      /* ประเภทที่หน้าจอกำลังกรอกอยู่ — กติกาเดียวกับ claim_route */
      if p_kinds is not null and array_length(p_kinds, 1) is not null then
        v_sent := true;
        if exists (
          select 1
            from unnest(p_kinds) as k(kind)
            left join public.expense_kind_routes r on r.kind = k.kind
           where coalesce(nullif(k.kind, ''), '-') <> '-'
             and coalesce(r.approver, 'ceo') = 'ceo'
        ) then
          v_role := 'ceo';
        end if;
      end if;
      /* หน้าจอไม่ได้ส่งรายการมา ใช้แถวที่อยู่ในฐานข้อมูลแทน */
      if not v_sent and v_claim is not null then
        v_role := public.claim_route(v_claim, v_role);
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

comment on function public.my_approver(text, text, text[]) is
  'ใบของคนที่ถามไปถึงบทบาทไหนและชื่ออะไร — ใบเบิกส่งเดือนกับประเภทที่กำลังกรอกมาด้วยได้ (รอบที่ 269)';

create or replace function public.my_approver(p_kind text, p_month text)
 returns jsonb language sql stable security definer set search_path to ''
as $function$ select public.my_approver(p_kind, p_month, null::text[]) $function$;

create or replace function public.my_approver(p_kind text)
 returns jsonb language sql stable security definer set search_path to ''
as $function$ select public.my_approver(p_kind, null::text, null::text[]) $function$;

grant execute on function public.my_approver(text, text, text[]) to authenticated;
grant execute on function public.my_approver(text, text) to authenticated;
grant execute on function public.my_approver(text) to authenticated;

notify pgrst, 'reload schema';
