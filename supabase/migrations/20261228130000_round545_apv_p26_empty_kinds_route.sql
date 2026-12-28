-- รอบที่ 545 — APV-P26 (จุดที่ 1): ป้าย "ยื่นถึง …" ผิดคนเมื่อลบค่าใช้จ่ายอื่นออกหมด
--
-- หน้าเบิกส่งรายการประเภทค่าใช้จ่ายอื่นที่กำลังกรอก (p_kinds) มาให้ my_approver คิดผู้อนุมัติ
-- เมื่อผู้ใช้ลบค่าใช้จ่ายอื่นออกหมด หน้าจอส่งลิสต์ว่าง [] มา แต่ array_length('{}',1) เป็น null
-- โค้ดเดิมจึงอ่านเหมือน "หน้าจอไม่ได้ส่งมา" แล้วย้อนไปใช้ claim_route จากแถวเดิมในฐานข้อมูล
-- (รวมค่ารับรองลูกค้าที่ลบไปแล้ว) ป้ายเลยเด้งเป็น "ผู้บริหาร" ทั้งที่บนจอเหลือแค่ค่าน้ำมัน (ไป GM)
--
-- แก้: ลิสต์ว่าง (not null) นับว่า "หน้าจอส่งมาแล้ว" = ไม่มีค่าใช้จ่ายอื่น จึงไม่ยกไป CEO
-- และไม่ย้อนไปอ่านแถวเดิมในระบบ · เฉพาะ p_kinds เป็น null (ตัวเรียกแบบ 2 อาร์กิวเมนต์
-- หรือไคลเอนต์เก่าที่ไม่ส่งลิสต์) จึงยังใช้ claim_route จากฐานข้อมูลเหมือนเดิม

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
      /* ประเภทที่หน้าจอกำลังกรอกอยู่ — กติกาเดียวกับ claim_route
         ส่งลิสต์ว่าง (ลบค่าใช้จ่ายอื่นออกหมด) นับว่า "หน้าจอส่งมาแล้ว" ด้วย
         จึงไม่ยกไป CEO และไม่ย้อนไปอ่านแถวเดิมในระบบ (รายงานปัญหา APV-P26) */
      if p_kinds is not null then
        v_sent := true;
        if array_length(p_kinds, 1) is not null and exists (
          select 1
            from unnest(p_kinds) as k(kind)
            left join public.expense_kind_routes r on r.kind = k.kind
           where coalesce(nullif(k.kind, ''), '-') <> '-'
             and coalesce(r.approver, 'ceo') = 'ceo'
        ) then
          v_role := 'ceo';
        end if;
      end if;
      /* หน้าจอไม่ได้ส่งรายการมา (null) ใช้แถวที่อยู่ในฐานข้อมูลแทน */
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
  'ใบของคนที่ถามไปถึงบทบาทไหนและชื่ออะไร — ใบเบิกส่งเดือนกับประเภทที่กำลังกรอกมาด้วยได้ ลิสต์ว่างนับว่าไม่มีค่าใช้จ่ายอื่น (รอบที่ 545)';

notify pgrst, 'reload schema';
