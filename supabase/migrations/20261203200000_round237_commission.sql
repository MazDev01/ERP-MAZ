/* ═══════════════════════════════════════════════════════════════════
   รอบที่ 237 · ค่าคอมมิชชันตามเงินที่ลูกค้าชำระจริง

   เจ้าของตัดสิน 3 ธ.ค. 2569
     คิดจาก "ยอดที่ลูกค้าชำระแล้ว" ไม่ใช่มูลค่าที่ปิดการขาย
     แยกตามรายโปรเจค · ฝ่ายขายราว 5% · PM ราว 2.5%
     ผู้จัดการทั่วไป (GM) ต้องอนุมัติก่อน · จ่ายวันที่ 5 ของเดือนถัดไป

   ที่นี่ทำชั้นข้อมูล: ตารางค่าคอม ตัวคิดยอดจากใบเสร็จ และการอนุมัติ
   การจ่ายจะไปรวมในเงินเดือนของเดือนที่จ่าย (pay_month) ในรอบถัดไป
   ═══════════════════════════════════════════════════════════════════ */

create table if not exists public.commissions (
  id          uuid primary key default gen_random_uuid(),
  /* เดือนที่ลูกค้าชำระ (YYYY-MM) — ฐานของค่าคอมงวดนั้น */
  month       text not null,
  /* เดือนที่จ่ายจริง = เดือนถัดไป (จ่ายวันที่ 5) */
  pay_month   text not null,
  project_id  uuid references public.projects(id) on delete cascade,
  deal_id     uuid references public.deals(id) on delete cascade,
  employee_id uuid not null references public.employees(id) on delete cascade,
  /* sales = ผู้ปิดการขาย · pm = ผู้จัดการโครงการ */
  role        text not null check (role in ('sales', 'pm')),
  base        numeric(12, 2) not null default 0,
  rate        numeric(5, 2) not null default 0,
  amount      numeric(12, 2) not null default 0,
  status      text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  decided_by  uuid references public.employees(id),
  decided_at  timestamptz,
  note        text not null default '',
  made_at     timestamptz not null default now(),
  unique (month, project_id, employee_id, role)
);

alter table public.commissions enable row level security;

/* เจ้าตัวเห็นของตัวเอง · GM ฝ่ายบุคคล และผู้บริหารเห็นทั้งหมด */
create policy commission_read on public.commissions for select to authenticated
using (
  employee_id = public.my_employee_id()
  or public.has_role('gm') or public.has_role('hr') or public.has_role('ceo')
);
/* เขียนผ่านฟังก์ชันเท่านั้น (security definer) ไม่ให้ใครแก้ยอดตรง ๆ */

create index if not exists commissions_month on public.commissions (month);
create index if not exists commissions_emp on public.commissions (employee_id, pay_month);

/** เดือนถัดไปของ YYYY-MM */
create or replace function public.next_month(p_month text) returns text
language sql immutable set search_path = '' as $$
  select to_char((to_date(p_month || '-01', 'YYYY-MM-DD') + interval '1 month'), 'YYYY-MM')
$$;

/**
 * ยอดที่ลูกค้าชำระในเดือนนั้น แยกตามโปรเจค พร้อมผู้ที่ได้ค่าคอม
 * ใบเสร็จ (payments) → ใบแจ้งหนี้ → ดีล → โปรเจค
 * ดีลที่ยังไม่มีโปรเจคก็คิดให้ฝ่ายขายได้ (project_id เป็นค่าว่าง)
 */
create or replace function public.commission_base(p_month text)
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

/**
 * สร้างรายการค่าคอมของเดือนนั้นเป็นสถานะ "รออนุมัติ"
 * เรียกซ้ำได้ — ยอดที่ยังไม่อนุมัติจะอัปเดตตามใบเสร็จล่าสุด ส่วนที่อนุมัติแล้วไม่แตะ
 * อัตราอ่านจากค่าตั้งค่าระบบ (rates.commission · rates.commissionPm) ไม่ใช่เลขตายตัว
 */
create or replace function public.commission_build(p_month text)
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare
  v_sales numeric := coalesce((select (data->'rates'->>'commission')::numeric from public.system_settings), 5);
  v_pm    numeric := coalesce((select (data->'rates'->>'commissionPm')::numeric from public.system_settings), 2.5);
  v_made  int := 0;
begin
  if not (public.has_role('gm') or public.has_role('hr') or public.has_role('ceo')) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if p_month !~ '^\d{4}-\d{2}$' then
    return jsonb_build_object('ok', false, 'reason', 'bad_month');
  end if;

  with b as (select * from public.commission_base(p_month)),
  rows as (
    select b.project_id, b.deal_id, b.seller_id as employee_id, 'sales'::text as role, b.paid, v_sales as rate
      from b where b.seller_id is not null
    union all
    select b.project_id, b.deal_id, b.pm_id, 'pm', b.paid, v_pm
      from b where b.pm_id is not null
  ),
  up as (
    insert into public.commissions
      (month, pay_month, project_id, deal_id, employee_id, role, base, rate, amount)
    select p_month, public.next_month(p_month), r.project_id, r.deal_id, r.employee_id, r.role,
           r.paid, r.rate, round(r.paid * r.rate / 100, 2)
      from rows r
    on conflict (month, project_id, employee_id, role) do update
       set base = excluded.base,
           rate = excluded.rate,
           amount = excluded.amount,
           pay_month = excluded.pay_month
     where public.commissions.status = 'pending'
    returning 1
  )
  select count(*) into v_made from up;

  return jsonb_build_object('ok', true, 'rows', v_made, 'sales_rate', v_sales, 'pm_rate', v_pm);
end $function$;

/**
 * GM อนุมัติหรือไม่อนุมัติค่าคอมรายการหนึ่ง
 * ไม่อนุมัติต้องมีเหตุผล · รายการที่ตัดสินแล้วแก้ซ้ำไม่ได้ (ต้องให้ฝ่ายบุคคลเปิดรอบใหม่)
 */
create or replace function public.commission_decide(p_id uuid, p_ok boolean, p_note text default '')
returns jsonb language plpgsql security definer set search_path = '' as $function$
declare v_me uuid := public.my_employee_id();
begin
  if not public.has_role('gm') then
    return jsonb_build_object('ok', false, 'reason', 'not_gm');
  end if;
  if not p_ok and btrim(coalesce(p_note, '')) = '' then
    return jsonb_build_object('ok', false, 'reason', 'need_reason');
  end if;
  update public.commissions
     set status = case when p_ok then 'approved' else 'rejected' end,
         decided_by = v_me, decided_at = now(), note = left(coalesce(p_note, ''), 500)
   where id = p_id and status = 'pending';
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_pending');
  end if;
  return jsonb_build_object('ok', true);
end $function$;

grant execute on function public.commission_base(text) to authenticated;
grant execute on function public.commission_build(text) to authenticated;
grant execute on function public.commission_decide(uuid, boolean, text) to authenticated;
grant execute on function public.next_month(text) to authenticated;
