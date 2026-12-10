-- ─── file_claim เคารพสิทธิ์ยื่นและสายตามตำแหน่งงาน (รอบที่ 302 · #54) ─
/*
 * file_claim เป็น security definer จึงข้ามกติกาแถว claim_insert
 *   - ไม่เรียก may_file → นักศึกษาฝึกงาน (request_rights ปิดไว้) ยื่นเบิกได้
 *   - หาผู้อนุมัติจาก employees.position ตรง ๆ → ข้าม approval_routes_pos
 *
 * ความหมายของสายอนุมัติไม่เปลี่ยน (route_of ใช้ตำแหน่งงาน ไม่ใช่บทบาทบัญชี)
 * ต่อจากนิยามของรอบที่ 250
 */
begin;

CREATE OR REPLACE FUNCTION public.file_claim(p_month text, p_plate text DEFAULT ''::text, p_fuel jsonb DEFAULT '[]'::jsonb, p_other jsonb DEFAULT '[]'::jsonb, p_income jsonb DEFAULT '[]'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_me    uuid := public.my_employee_id();
  v_route text;
  v_id    uuid;
  v_now   text;
begin
  if v_me is null then
    return jsonb_build_object('ok', false, 'reason', 'no_account');
  end if;
  /* security definer ข้ามกติกาแถว สิทธิ์ยื่นจึงต้องเช็คเอง (รอบที่ 302) */
  if not public.may_file('expense', v_me) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if p_month !~ '^\d{4}-\d{2}$' then
    return jsonb_build_object('ok', false, 'reason', 'bad_month');
  end if;


  /* ── ด่านใหม่: ต้องมีรายการจริงอย่างน้อยหนึ่งแถว (รอบที่ 250) ── */
  if jsonb_array_length(coalesce(p_fuel, '[]'))
   + jsonb_array_length(coalesce(p_other, '[]'))
   + jsonb_array_length(coalesce(p_income, '[]')) = 0 then
    return jsonb_build_object('ok', false, 'reason', 'empty');
  end if;

  if exists (
    select 1 from jsonb_array_elements(coalesce(p_fuel, '[]')) r
     where nullif(r->>'date', '') is null
        or coalesce(nullif(r->>'km', ''), '0')::numeric <= 0
  ) or exists (
    select 1 from jsonb_array_elements(coalesce(p_other, '[]')) r
     where nullif(r->>'date', '') is null
        or coalesce(nullif(r->>'amount', ''), '0')::numeric <= 0
  ) or exists (
    select 1 from jsonb_array_elements(coalesce(p_income, '[]')) r
     where coalesce(trim(r->>'item'), '') = ''
        or coalesce(nullif(r->>'amount', ''), '0')::numeric <= 0
  ) then
    return jsonb_build_object('ok', false, 'reason', 'bad_row');
  end if;

  /* สายเดียวกับใบลาและโอที — สายรายตำแหน่งงานมาก่อน (รอบที่ 151) */
  v_route := public.route_of('expense', v_me);
  if v_route is null then
    return jsonb_build_object('ok', false, 'reason', 'no_route');
  end if;

  /* คนเดียวกันกดยื่นรัว ๆ ต้องไม่ได้สองใบ */
  perform pg_advisory_xact_lock(hashtext('claim:' || v_me::text || ':' || p_month));

  select id into v_id from public.expense_claims
    where employee_id = v_me and month = p_month;

  /* ใบที่ยื่นแล้วหรืออนุมัติแล้วห้ามเขียนทับ — ตัวเลขที่ผู้อนุมัติเห็นต้องไม่เปลี่ยนหลังยื่น */
  if v_id is not null and exists (
    select 1 from public.expense_claims
     where id = v_id and status in ('pending', 'approved')
  ) then
    return jsonb_build_object('ok', false, 'reason', 'locked');
  end if;

  if v_id is null then
    insert into public.expense_claims (employee_id, month, status, plate, approver_role, filed_by)
    values (v_me, p_month, 'draft', coalesce(p_plate, ''), v_route, v_me)
    returning id into v_id;
  else
    update public.expense_claims
       set plate = coalesce(p_plate, ''), approver_role = v_route,
           decided_by = null, decided_at = null, decision_note = '',
           undone_at = null, undone_why = ''
     where id = v_id;
  end if;

  /* เขียนทับรายการทั้งชุด — ใบร่างที่ส่งมาคือความจริงล่าสุด */
  delete from public.expense_fuel_rows   where claim_id = v_id;
  delete from public.expense_other_rows  where claim_id = v_id;
  delete from public.expense_income_rows where claim_id = v_id;

  insert into public.expense_fuel_rows (claim_id, on_date, place, work, km, note, sort)
  select v_id,
         nullif(r->>'date', '')::date,
         coalesce(r->>'place', ''),
         coalesce(r->>'work', ''),
         nullif(r->>'km', '')::numeric,
         coalesce(r->>'note', ''),
         (i - 1)
    from jsonb_array_elements(coalesce(p_fuel, '[]')) with ordinality as t(r, i);

  insert into public.expense_other_rows (claim_id, on_date, kind, amount, note, sort)
  select v_id,
         nullif(r->>'date', '')::date,
         coalesce(r->>'kind', ''),
         nullif(r->>'amount', '')::numeric,
         coalesce(r->>'note', ''),
         (i - 1)
    from jsonb_array_elements(coalesce(p_other, '[]')) with ordinality as t(r, i);

  insert into public.expense_income_rows (claim_id, item, amount, deal_no, sort)
  select v_id,
         coalesce(r->>'item', ''),
         nullif(r->>'amount', '')::numeric,
         coalesce(r->>'dealNo', ''),
         (i - 1)
    from jsonb_array_elements(coalesce(p_income, '[]')) with ordinality as t(r, i);

  /* เลขที่ใบออกตอนนี้ (trigger claim_no) ใบที่มีเลขแล้วใช้เลขเดิม */
  update public.expense_claims set status = 'pending', submitted_at = now() where id = v_id;

  insert into public.audit_log (actor, action, target, detail)
  values (auth.uid(), 'file_expense', v_id, jsonb_build_object('month', p_month));

  select no into v_now from public.expense_claims where id = v_id;
  return jsonb_build_object('ok', true, 'id', v_id, 'no', v_now);
end $function$
;

commit;

notify pgrst, 'reload schema';
