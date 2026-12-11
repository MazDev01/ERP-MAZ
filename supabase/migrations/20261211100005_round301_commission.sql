/*
 * รอบที่ 301 (#44) · ค่าคอมมิชชัน
 *
 *  1. PM เปลี่ยน pm_id ของโปรเจคคนอื่นเป็นตัวเอง (หรือย้ายไปผูกดีลอื่น) ได้ ฐานค่าคอมจึงตามไป
 *     → ล็อก pm_id และ deal_id ของโปรเจคที่มีอยู่ (seller_id ของดีลเป็นงานของ #31 ฝ่ายขาย)
 *  2. ดีลที่มีสองโปรเจคทำให้ commission_build ล้มทั้งเดือน → ดีลหนึ่งมีโปรเจคที่ใช้งานได้หนึ่งเดียว
 *  3. อนุมัติหลังรอบจ่ายของงวดนั้นปิดแล้ว ไม่เข้าสลิปไหนเลย → เลื่อนไปงวดถัดไปที่ยังไม่ปิด
 *  4. ค่าคอมของ GM เองไม่มีใครเซ็นได้ → ผู้บริหารเซ็นได้ (เฉพาะของ GM)
 *  5. เงินที่รับเพิ่มหลังอนุมัติไม่ถูกนับ → สร้างแถวส่วนต่าง · ดีลยกเลิกแล้วแถวค้างยังอนุมัติได้ → กัน
 *  6. ฝ่ายบุคคลกดคิดยอดได้แต่ได้ศูนย์รายการ → คิดจากฐานภายใน (สิทธิ์อ่านฐานไม่ขยาย)
 *
 * ไม่เปลี่ยนสูตร: ฐาน = เงินที่รับ (received) · ยอด = ฐาน × อัตราจากค่าตั้งค่า
 */

-- ─── 1. เจ้าของฐานค่าคอมของโปรเจค ───────────────────────────────
create or replace function public.guard_project_owner() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  /* คำสั่งดูแลระบบและการกู้คืนข้อมูลไม่ติด */
  if auth.uid() is null then
    return new;
  end if;
  /* ยอมเฉพาะกรณีต้นทางถูกลบไปแล้ว (on delete set null) */
  if new.pm_id is distinct from old.pm_id
     and not (new.pm_id is null and not exists (select 1 from public.employees where id = old.pm_id)) then
    raise exception 'commission_owner_locked' using errcode = 'P0001',
      hint = 'เปลี่ยนผู้จัดการโครงการเจ้าของค่าคอมของโปรเจคที่เปิดแล้วไม่ได้';
  end if;
  if new.deal_id is distinct from old.deal_id
     and not (new.deal_id is null and not exists (select 1 from public.deals where id = old.deal_id)) then
    raise exception 'commission_owner_locked' using errcode = 'P0001',
      hint = 'ย้ายโปรเจคไปผูกดีลอื่นไม่ได้';
  end if;
  return new;
end $$;

revoke all on function public.guard_project_owner() from public, anon, authenticated;

drop trigger if exists projects_owner_lock on public.projects;
create trigger projects_owner_lock before update of pm_id, deal_id on public.projects
  for each row execute function public.guard_project_owner();

-- ─── 2. ดีลหนึ่ง โปรเจคที่ใช้งานได้หนึ่งเดียว ──────────────────────
do $$
declare v_dup text;
begin
  select string_agg(x.pjs, ' · ') into v_dup
    from (select string_agg(pj, ', ' order by pj) as pjs
            from public.projects
           where deal_id is not null and status <> 'cancelled'
           group by deal_id having count(*) > 1) x;
  if v_dup is not null then
    raise exception 'มีโปรเจคใช้งานซ้อนดีลเดียวกัน ต้องยกเลิกให้เหลือดีลละหนึ่งก่อนลง migration: %', v_dup;
  end if;
end $$;

create unique index if not exists projects_one_live_per_deal
  on public.projects (deal_id) where deal_id is not null and status <> 'cancelled';

-- ─── 5. หนึ่งแหล่งมีแถวรออนุมัติได้หนึ่งแถว แถวที่ตัดสินแล้วมีได้หลายแถว ──
drop index if exists public.commissions_one_per_source;
create unique index if not exists commissions_one_pending
  on public.commissions (month, employee_id, role, (coalesce(deal_id, project_id)))
  where status = 'pending';

-- ─── 6. ฐานค่าคอม ────────────────────────────────────────────────
/* ตัวคิดภายใน — ไม่ตรวจสิทธิ์ จึงไม่เปิดให้ใครเรียกตรง ผู้เรียกต้องตรวจเอง */
create or replace function public.commission_base_all(p_month text)
returns table(project_id uuid, deal_id uuid, paid numeric, seller_id uuid, pm_id uuid)
language sql stable security definer set search_path = '' as $$
  select pr.id, d.id,
         sum(pm.received)::numeric(12, 2),
         d.seller_id,
         pr.pm_id
    from public.payments pm
    join public.invoices i on i.id = pm.invoice_id
    join public.deals d on d.id = i.deal_id
    left join public.projects pr on pr.deal_id = d.id and pr.status <> 'cancelled'
   where to_char(pm.on_date, 'YYYY-MM') = p_month
     and coalesce(i.status, '') <> 'cancelled'
     /* ดีลที่ยกเลิกไม่คิดค่าคอม */
     and coalesce(d.status, '') <> 'ยกเลิก'
   group by pr.id, d.id, d.seller_id, pr.pm_id
$$;

revoke all on function public.commission_base_all(text) from public, anon, authenticated;

create or replace function public.commission_base(p_month text)
returns table(project_id uuid, deal_id uuid, paid numeric, seller_id uuid, pm_id uuid)
language sql stable security definer set search_path = '' as $$
  select b.* from public.commission_base_all(p_month) b
   /* ฐานคิดค่าคอมเป็นเรื่องของผู้จัดการทั่วไป ผู้บริหาร และบัญชี (รอบที่ 273) */
   where public.has_role('gm') or public.has_role('ceo') or public.has_role('acc')
$$;

create or replace function public.commission_build(p_month text)
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare
  v_sales numeric := coalesce((select (data->'rates'->>'commission')::numeric from public.system_settings), 5);
  v_pm    numeric := coalesce((select (data->'rates'->>'commissionPm')::numeric from public.system_settings), 2.5);
  v_due   jsonb;
  v_made  int := 0;
begin
  if not (public.has_role('gm') or public.has_role('hr') or public.has_role('ceo')) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if p_month !~ '^\d{4}-\d{2}$' then
    return jsonb_build_object('ok', false, 'reason', 'bad_month');
  end if;
  perform pg_advisory_xact_lock(hashtext('commission:' || p_month));

  /*
   * ฐานที่ยังไม่ได้ตัดสินของแต่ละแหล่ง = เงินที่รับ − ฐานที่ตัดสินไปแล้ว
   * ที่อนุมัติแล้วนับทุกคน (เงินก้อนนั้นจ่ายค่าคอมบทบาทนี้ไปแล้ว)
   * ที่ไม่อนุมัตินับเฉพาะคนเดิม
   */
  with b as (select * from public.commission_base_all(p_month)),
  src as (
    select b.project_id, b.deal_id, b.seller_id as employee_id, 'sales'::text as role, b.paid, v_sales as rate
      from b where b.seller_id is not null
    union all
    select b.project_id, b.deal_id, b.pm_id, 'pm', b.paid, v_pm
      from b where b.pm_id is not null
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'project_id', s.project_id, 'deal_id', s.deal_id, 'employee_id', s.employee_id,
           'role', s.role, 'rate', s.rate,
           'base', s.paid - coalesce((
              select sum(c.base) from public.commissions c
               where c.month = p_month and c.role = s.role
                 and coalesce(c.deal_id, c.project_id) = s.deal_id
                 and (c.status = 'approved'
                      or (c.status = 'rejected' and c.employee_id = s.employee_id))), 0))), '[]'::jsonb)
    into v_due
    from src s;

  /* แถวรออนุมัติที่ไม่มีฐานรองรับแล้ว (ดีล/ใบแจ้งหนี้ถูกยกเลิก คนรับเปลี่ยน) เป็นยอดที่คิดไว้เฉย ๆ ลบได้ */
  delete from public.commissions c
   where c.month = p_month and c.status = 'pending'
     and not exists (
       select 1 from jsonb_to_recordset(v_due) d(deal_id uuid, employee_id uuid, role text, base numeric)
        where d.base > 0 and d.role = c.role and d.employee_id = c.employee_id
          and d.deal_id = coalesce(c.deal_id, c.project_id));

  insert into public.commissions
    (month, pay_month, project_id, deal_id, employee_id, role, base, rate, amount)
  select p_month, public.next_month(p_month), d.project_id, d.deal_id, d.employee_id, d.role,
         d.base, d.rate, round(d.base * d.rate / 100, 2)
    from jsonb_to_recordset(v_due)
         d(project_id uuid, deal_id uuid, employee_id uuid, role text, base numeric, rate numeric)
   where d.base > 0
  on conflict (month, employee_id, role, (coalesce(deal_id, project_id))) where status = 'pending'
  do update
     set project_id = coalesce(excluded.project_id, public.commissions.project_id),
         base = excluded.base,
         rate = excluded.rate,
         amount = excluded.amount,
         pay_month = excluded.pay_month;
  get diagnostics v_made = row_count;

  return jsonb_build_object('ok', true, 'rows', v_made, 'sales_rate', v_sales, 'pm_rate', v_pm);
end $function$;

-- ─── 4. ใครเซ็นค่าคอมของใครได้ ───────────────────────────────────
/* ผู้จัดการทั่วไปเซ็นของคนอื่น · ผู้บริหารเซ็นเฉพาะของผู้จัดการทั่วไป · ของตัวเองเซ็นไม่ได้เสมอ */
create or replace function public.commission_signer(p_employee uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_employee is distinct from public.my_employee_id()
     and (public.has_role('gm')
          or (public.has_role('ceo') and exists (
                select 1 from public.user_accounts a
                 where a.employee_id = p_employee and a.status = 'active' and 'gm' = any (a.roles))))
$$;

/* รายการรออนุมัติที่คนเรียกเซ็นได้ — หน้าจอใช้ตัดสินว่าจะขึ้นปุ่มแถวไหน */
create or replace function public.commission_signable() returns setof uuid
language sql stable security definer set search_path = '' as $$
  select c.id from public.commissions c
   where c.status = 'pending' and public.commission_signer(c.employee_id)
$$;

create or replace function public.commission_decide(p_id uuid, p_ok boolean, p_note text default ''::text)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_me    uuid := public.my_employee_id();
  v_row   public.commissions;
  v_paid  numeric;
  v_done  numeric;
  v_group text;
  v_pay   text;
  v_left  date;
begin
  if not (public.has_role('gm') or public.has_role('ceo')) then
    return jsonb_build_object('ok', false, 'reason', 'not_gm');
  end if;
  if not p_ok and btrim(coalesce(p_note, '')) = '' then
    return jsonb_build_object('ok', false, 'reason', 'need_reason');
  end if;

  select * into v_row from public.commissions where id = p_id and status = 'pending' for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_pending');
  end if;
  /* ค่าคอมของตัวเองเซ็นเองไม่ได้ (รอบที่ 280) — ให้ผู้บริหารเซ็นแทน */
  if v_me is not null and v_row.employee_id = v_me then
    return jsonb_build_object('ok', false, 'reason', 'own_commission');
  end if;
  if not public.commission_signer(v_row.employee_id) then
    return jsonb_build_object('ok', false, 'reason', 'not_gm');
  end if;

  v_pay := v_row.pay_month;
  if p_ok then
    /* ฐานต้องยังอยู่จริง ณ ตอนเซ็น — ดีลยกเลิก ใบแจ้งหนี้ยกเลิก หรือคนรับเปลี่ยน ต้องคิดยอดใหม่ */
    select b.paid into v_paid from public.commission_base_all(v_row.month) b
     where b.deal_id = v_row.deal_id
       and v_row.employee_id = case v_row.role when 'sales' then b.seller_id else b.pm_id end
     limit 1;
    select coalesce(sum(c.base), 0) into v_done from public.commissions c
     where c.month = v_row.month and c.role = v_row.role and c.status = 'approved'
       and coalesce(c.deal_id, c.project_id) = coalesce(v_row.deal_id, v_row.project_id);
    if v_paid is null or v_row.base > v_paid - v_done + 0.01 then
      return jsonb_build_object('ok', false, 'reason', 'base_changed');
    end if;

    /* รอบจ่ายของงวดนั้นปิดไปแล้ว เลื่อนไปงวดถัดไปที่ยังไม่ปิด */
    v_group := public.pay_group_of(v_row.employee_id);
    loop
      perform pg_advisory_xact_lock(hashtext('payrun:' || v_pay || ':' || v_group));
      exit when not exists (select 1 from public.payruns
                             where month = v_pay and pay_group = v_group and closed);
      v_pay := public.next_month(v_pay);
    end loop;

    /* พ้นสภาพก่อนงวดที่จะจ่าย หรือเป็นฝึกงาน = ไม่มีสลิปให้เข้า ห้ามอนุมัติให้เงินหายเงียบ ๆ */
    select left_at into v_left from public.employees
     where id = v_row.employee_id and emp_type <> 'intern';
    if not found
       or v_left <= (public.cycle_to(v_pay) - interval '1 month')::date then
      return jsonb_build_object('ok', false, 'reason', 'not_on_payroll', 'pay_month', v_pay);
    end if;
  end if;

  update public.commissions
     set status = case when p_ok then 'approved' else 'rejected' end,
         pay_month = v_pay,
         decided_by = v_me, decided_at = now(), note = left(coalesce(p_note, ''), 500)
   where id = p_id;
  /* ผู้บริหารไม่อยู่ในทะเบียนพนักงาน decided_by จึงว่าง — เก็บบัญชีที่เซ็นไว้ที่นี่ */
  insert into public.audit_log (actor, action, target, detail)
  values (auth.uid(), 'commission_decide', p_id,
          jsonb_build_object('ok', p_ok, 'pay_month', v_pay, 'amount', v_row.amount));
  return jsonb_build_object('ok', true, 'pay_month', v_pay);
end $function$;

revoke execute on function public.commission_base(text) from public, anon;
revoke execute on function public.commission_build(text) from public, anon;
revoke execute on function public.commission_decide(uuid, boolean, text) from public, anon;
revoke all on function public.commission_signer(uuid) from public, anon, authenticated;
revoke all on function public.commission_signable() from public, anon;
grant execute on function public.commission_base(text) to authenticated;
grant execute on function public.commission_build(text) to authenticated;
grant execute on function public.commission_decide(uuid, boolean, text) to authenticated;
grant execute on function public.commission_signable() to authenticated;
