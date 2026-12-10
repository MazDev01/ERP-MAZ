/*
 * รอบที่ 304 (#41) — ปิดโปรเจคต้องงานครบ และงานเข้ากล่องจากการรับเงินจริงเท่านั้น
 *
 * ของเดิม
 *   - กฎ "งานเสร็จครบจึงปิดได้" อยู่ใน pm-store อย่างเดียว ยิง API ตรงปิดได้
 *   - pm/gm/ceo insert project_inbox และ projects ได้ตรง ๆ ข้ามด่าน "งวด 1 จ่ายครบ"
 *   - pm_inbox_add ถูกเรียกจากเบราว์เซอร์หลังรับเงินเท่านั้น แท็บปิดคืองานไม่เข้ากล่องเลย
 */

begin;

-- ═══ 1. ปิดโปรเจค ══════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.project_close_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_runs int;
  v_left int;
begin
  if new.status <> 'done' or old.status = 'done' then
    return new;
  end if;
  /* #41 — กฎ "งานย่อยเสร็จครบ" เดิมอยู่ที่หน้าเว็บอย่างเดียว */
  select count(*) into v_left
    from public.project_tasks where project_id = new.id and status <> 'done';
  if v_left > 0 then
    raise exception 'ยังมีงานที่ไม่เสร็จอีก % ใบ ปิดงานไม่ได้', v_left
      using errcode = 'check_violation';
  end if;

  if coalesce(new.service, '') <> 'dm' then
    return new;
  end if;

  select count(*), count(*) filter (where not coalesce(ran, false))
    into v_runs, v_left
    from public.ad_runs where project_id = new.id;

  if v_runs = 0 then
    raise exception 'งานโฆษณายังไม่มีรายการยิงแอด ปิดงานไม่ได้'
      using errcode = 'check_violation';
  end if;
  if v_left > 0 then
    raise exception 'ยังมีแอดที่ยังไม่ได้ยิงอีก % รายการ ปิดงานไม่ได้', v_left
      using errcode = 'check_violation';
  end if;
  return new;
end $function$
;

-- ═══ 2. สร้างกล่องงานและโปรเจคได้ผ่านฟังก์ชันเท่านั้น ═════════════
drop policy if exists project_inbox_write on public.project_inbox;
drop policy if exists projects_write on public.projects;
revoke insert on public.project_inbox, public.projects from authenticated;

/* ดีลกับใบแจ้งหนี้ที่ผูกไว้คือหลักฐานว่าจ่ายแล้ว แก้เองไม่ได้ ไม่งั้นสวมดีลที่ยังไม่จ่ายทีหลังได้
   (การล้างค่าจาก on delete set null ทำในนามเจ้าของตาราง จึงไม่ติดด่านนี้) */
create or replace function public.pm_refs_lock() returns trigger
language plpgsql set search_path = '' as $$
begin
  if current_user = 'authenticated'
     and (new.deal_id is distinct from old.deal_id or new.invoice_id is distinct from old.invoice_id) then
    raise exception 'ดีลและใบแจ้งหนี้ของงานแก้เองไม่ได้' using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;

drop trigger if exists projects_refs_lock on public.projects;
create trigger projects_refs_lock before update of deal_id, invoice_id on public.projects
  for each row execute function public.pm_refs_lock();
drop trigger if exists project_inbox_refs_lock on public.project_inbox;
create trigger project_inbox_refs_lock before update of deal_id, invoice_id on public.project_inbox
  for each row execute function public.pm_refs_lock();

/*
 * เปิดโปรเจค — สองทางเท่านั้น
 *   pj มีค่า  = ยืนยันแผนของงานในกล่อง ดีล/ใบแจ้งหนี้/ลูกค้าเอาจากแถวในกล่อง ไม่เชื่อค่าที่ส่งมา
 *   pj ว่าง   = โปรเจคที่ตั้งเอง ไม่ผูกดีลและใบแจ้งหนี้
 */
create or replace function public.pm_project_create(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_pj text := nullif(btrim(coalesce(p->>'pj', '')), '');
  v_in public.project_inbox%rowtype;
  v_id uuid;
begin
  if not public.can_edit_pm() then
    return jsonb_build_object('ok', false, 'reason', 'denied');
  end if;

  if v_pj is not null then
    select * into v_in from public.project_inbox where pj = v_pj for update;
    if v_in.id is null then
      return jsonb_build_object('ok', false, 'reason', 'not_in_inbox');
    end if;
    if exists (select 1 from public.projects x
                where x.pj = v_pj or (x.invoice_id = v_in.invoice_id)) then
      return jsonb_build_object('ok', false, 'reason', 'dup');
    end if;
  end if;

  insert into public.projects (
    pj, invoice_id, deal_id, customer_id, service, name, cus, quo, scope,
    pm, pm_id, start_on, due, status, tone, phases, source, updated, created_by
  ) values (
    coalesce(v_pj, ''), v_in.invoice_id, v_in.deal_id, v_in.customer_id,
    coalesce(p->>'service', ''), coalesce(p->>'name', ''), coalesce(p->>'cus', ''),
    coalesce(p->>'quo', ''), coalesce(p->>'scope', ''), coalesce(p->>'pm', ''), public.my_employee_id(),
    nullif(p->>'start', '')::date, nullif(p->>'due', '')::date, 'running',
    coalesce(nullif(p->>'tone', ''), 'a'), coalesce(p->'phases', '[]'::jsonb),
    nullif(p->'source', 'null'::jsonb), nullif(p->>'updated', '')::date, public.my_employee_id()
  )
  returning id, pj into v_id, v_pj;

  return jsonb_build_object('ok', true, 'id', v_id, 'pj', v_pj);
end $$;

revoke all on function public.pm_project_create(jsonb) from public, anon;
grant execute on function public.pm_project_create(jsonb) to authenticated;

-- ═══ 3. รับเงินงวดแรกครบ งานเข้ากล่องเอง ═══════════════════════════
/*
 * อยู่บนตาราง payments ที่เดียว (ใบเสร็จทุกใบมีรายการรับเงินคู่กันและเกิดทีหลัง)
 * ยอดค้างคิดจาก invoice_outstanding ซึ่งรวมรายการรับเงินเอง จึงถูกเสมอ
 * ไม่ว่าทริกเกอร์นี้จะยิงก่อนหรือหลังช่อง invoices.outstanding ถูกคิดใหม่
 *
 * สร้างเท่าที่ฐานข้อมูลรู้ ส่วนเฟสและข้อเสนอให้หน้าเว็บเติมผ่าน pm_inbox_add
 * เปิดงานพลาดต้องไม่ทำให้การรับเงินล้ม — จดลงสมุดตรวจสอบแล้วปล่อยเงินเข้าตามปกติ
 */
create or replace function public.pm_inbox_on_payment() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_i     public.invoices%rowtype;
  v_d     public.deals%rowtype;
  v_c     public.customers%rowtype;
  v_q     public.quotations%rowtype;
  v_start date;
  v_end   date;
begin
  /* no key update — รับเงินสองรายการพร้อมกันต้องเข้าคิว ไม่เปิดงานซ้ำ */
  select * into v_i from public.invoices where id = new.invoice_id for no key update;
  if v_i.id is null or v_i.seq <> 1 or v_i.status = 'cancelled'
     or public.invoice_outstanding(v_i.id) > 0 then
    return null;
  end if;
  select * into v_d from public.deals where id = v_i.deal_id;
  if v_d.id is null or v_d.status = 'ยกเลิก' or v_d.cancel_at is not null then
    return null;
  end if;
  if exists (select 1 from public.project_inbox x where x.invoice_id = v_i.id or x.deal_id = v_d.id)
     or exists (select 1 from public.projects x where x.invoice_id = v_i.id or x.deal_id = v_d.id) then
    return null;
  end if;

  begin
    select * into v_c from public.customers where id = v_d.customer_id;
    select * into v_q from public.quotations where id = v_d.quotation_id;
    v_start := coalesce(v_d.start_on, new.on_date + 1);
    v_end   := coalesce(v_d.delivery, v_start + 90);

    insert into public.project_inbox (
      invoice_id, deal_id, customer_id, service, cus, quo, quo_date, seqs, paid_at, sent_at,
      scope, due, stage, plan_start, plan_end, duration_days,
      contact, phone, tax_id, address, terms, valid_days
    ) values (
      v_i.id, v_d.id, v_d.customer_id,
      coalesce(nullif(v_q.service, ''), 'website'),
      coalesce(v_c.name, ''), coalesce(v_q.no, ''), v_q.issued,
      greatest((select count(*)::int from public.deal_installments where deal_id = v_d.id), 1),
      new.on_date, now(),
      v_d.scope, v_end, 'new', v_start, v_end, v_end - v_start + 1,
      coalesce(v_c.contact, ''), coalesce(v_c.phone, ''), coalesce(v_c.tax_id, ''),
      coalesce(v_c.address, ''), coalesce(v_q.terms, ''), coalesce(v_q.valid_days, 0)
    );
  exception when others then
    insert into public.audit_log (actor, action, target, detail)
    values (auth.uid(), 'pm_inbox_failed', v_i.id, jsonb_build_object('error', sqlerrm));
  end;
  return null;
end $$;

drop trigger if exists payments_to_pm_inbox on public.payments;
create trigger payments_to_pm_inbox after insert on public.payments
  for each row execute function public.pm_inbox_on_payment();

-- ═══ 4. pm_inbox_add: เติมแผนลงงานที่ทริกเกอร์เปิดไว้ ═════════════
CREATE OR REPLACE FUNCTION public.pm_inbox_add(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_bill text := nullif(p->>'bill', '');
  v_deal text := nullif(p->>'deal', '');
  v_seq  int  := greatest(coalesce((p->>'seq')::int, 1), 1);
  v_inv  record;
  v_dl   record;
  v_pj   text;
  v_paid boolean;
begin
  if not (public.has_role('acc') or public.can_edit_pm()) then
    return jsonb_build_object('ok', false, 'reason', 'denied');
  end if;

  if v_bill is null then
    return jsonb_build_object('ok', false, 'reason', 'need_invoice');
  end if;
  if v_deal is null then
    return jsonb_build_object('ok', false, 'reason', 'need_deal');
  end if;

  select d.* into v_dl from public.deals d where d.no = v_deal;
  if v_dl.id is null then
    return jsonb_build_object('ok', false, 'reason', 'deal_not_found');
  end if;

  /* เลขที่ซ้ำกันทุกงวด — ชี้ใบด้วยดีลกับงวด ไม่ใช่เลขที่อย่างเดียว */
  select i.* into v_inv from public.invoices i
   where i.no = v_bill and i.deal_id = v_dl.id and i.seq = v_seq;
  if v_inv.id is null then
    return jsonb_build_object('ok', false, 'reason', 'invoice_not_found');
  end if;
  if v_inv.seq <> 1 then
    return jsonb_build_object('ok', false, 'reason', 'not_first_seq');
  end if;

  /*
   * ยกเลิกแล้วคือไม่มีงานให้เปิด (#41) — ดูสถานะก่อนยอด เพราะใบที่ยกเลิกมียอดค้าง 0 (รอบที่ 303)
   * ใบที่จ่ายบางส่วนแล้วถูกยกเลิกจึงดูเหมือน "จ่ายครบ" ถ้าดูแต่ช่องยอดค้าง
   */
  if v_inv.status = 'cancelled' or v_dl.status = 'ยกเลิก' then
    return jsonb_build_object('ok', false, 'reason', 'invoice_cancelled');
  end if;

  /* ชำระครบ = ไม่มียอดค้าง และมีหลักฐานว่ารับเงินแล้ว
     ยอดค้างคิดจากรายการรับเงินเอง ไม่อ่านช่อง outstanding ที่แก้ด้วยมือได้ (#41)
     หลักฐานคือใบเสร็จ หรือรายการรับชำระ (งานบุคคลกับบุคคลที่ไม่ออกใบเสร็จ) */
  select public.invoice_outstanding(v_inv.id) <= 0
     and (exists (select 1 from public.receipts r where r.invoice_id = v_inv.id)
          or exists (select 1 from public.payments y where y.invoice_id = v_inv.id))
    into v_paid;
  if not v_paid then
    return jsonb_build_object('ok', false, 'reason', 'not_paid');
  end if;

  /*
   * ทริกเกอร์รับเงินเปิดงานในกล่องไว้ก่อนแล้วโดยยังไม่มีแผน (#41)
   * หน้าเว็บตามมาเติมส่วนที่คิดจากแม่แบบและข้อเสนอ ซึ่งอยู่ในโค้ดหน้าเว็บ
   */
  update public.project_inbox
     set service       = coalesce(nullif(p->>'service', ''), service),
         items         = coalesce(p->'items', items),
         due           = coalesce(nullif(p->>'due', '')::date, due),
         plan_start    = coalesce(nullif(p->>'planStart', '')::date, plan_start),
         plan_end      = coalesce(nullif(p->>'planEnd', '')::date, plan_end),
         duration_days = coalesce((p->>'durationDays')::int, duration_days),
         phases        = coalesce(p->'phases', phases),
         proposal      = case when p->'proposal' = 'null'::jsonb then null else p->'proposal' end
   where invoice_id = v_inv.id and stage = 'new' and phases = '[]'::jsonb and proposal is null;

  /* ซ้ำได้ ไม่ใช่ความผิดพลาด — คืนเลขโปรเจคเดิมไป */
  select pj into v_pj from public.project_inbox where invoice_id = v_inv.id;
  if v_pj is not null then
    return jsonb_build_object('ok', true, 'pj', v_pj, 'dup', true);
  end if;
  select pj into v_pj from public.projects where invoice_id = v_inv.id;
  if v_pj is not null then
    return jsonb_build_object('ok', true, 'pj', v_pj, 'dup', true);
  end if;

  insert into public.project_inbox (
    invoice_id, deal_id, customer_id, service, cus, quo, quo_date, net, seqs,
    paid_at, sent_at, scope, items, due, stage, plan_start, plan_end, duration_days,
    phases, proposal, contact, phone, tax_id, address, terms, valid_days
  ) values (
    v_inv.id,
    v_dl.id,
    v_dl.customer_id,
    coalesce(p->>'service', 'website'),
    coalesce(p->>'cus', ''),
    coalesce(p->>'quo', ''),
    nullif(p->>'quoDate', '')::date,
    coalesce((p->>'net')::numeric, 0),
    /* อย่างน้อยหนึ่งงวดเสมอ — ตารางกำหนดไว้ว่า seqs ต้องไม่น้อยกว่า 1 */
    greatest(coalesce((p->>'seqs')::int, 1), 1),
    nullif(p->>'paidAt', '')::date,
    nullif(p->>'sentAt', '')::date,
    coalesce(p->>'scope', ''),
    coalesce(p->'items', '[]'::jsonb),
    nullif(p->>'due', '')::date,
    coalesce(p->>'stage', 'new'),
    nullif(p->>'planStart', '')::date,
    nullif(p->>'planEnd', '')::date,
    coalesce((p->>'durationDays')::int, 0),
    coalesce(p->'phases', '[]'::jsonb),
    case when p->'proposal' = 'null'::jsonb then null else p->'proposal' end,
    coalesce(p->>'contact', ''),
    coalesce(p->>'phone', ''),
    coalesce(p->>'taxId', ''),
    coalesce(p->>'address', ''),
    coalesce(p->>'terms', ''),
    coalesce((p->>'validDays')::int, 0)
  )
  returning pj into v_pj;

  insert into public.audit_log (actor, action, target, detail)
  values (auth.uid(), 'pm_inbox_add', v_inv.id, jsonb_build_object('bill', v_bill, 'seq', v_seq, 'pj', v_pj));

  return jsonb_build_object('ok', true, 'pj', v_pj);
end $function$
;

commit;
