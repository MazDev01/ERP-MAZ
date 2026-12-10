/*
 * รอบที่ 303 · #50 — แผนงวดแก้ได้ทาง save_installments ทางเดียว และยอดใบแจ้งหนี้ต้องตรงกับงวด
 *
 * ของเดิมกฎ "รวมทุกงวด = ยอดดีล" อยู่ใน save_installments แต่ตารางเปิดให้เขียนตรง
 * บัญชีจึงแก้ทุกงวดเป็นยอดดีลเต็มแล้วออกบิลทุกใบได้ และยอดบนใบจะเป็นเท่าไรก็ได้
 *
 * การถอดฐาน/VAT/หัก ณ ที่จ่ายของแต่ละงวดไม่เปลี่ยน (สูตรของ invoiceAmounts ในหน้าเว็บ)
 * ด่านเทียบด้วยสูตรเดียวกัน ยอมคลาดได้ 0.02 บาทจากการปัดเศษ
 */
begin;

-- ═══ 1. แผนงวด: เขียนตรงไม่ได้ ═════════════════════════════════════
revoke insert, update, delete on public.deal_installments from authenticated;
drop policy if exists deal_installments_write  on public.deal_installments;
drop policy if exists deal_installments_change on public.deal_installments;
drop policy if exists deal_installments_delete on public.deal_installments;

/* วันครบกำหนดของงวดเดินตามใบที่เพิ่งออก — เดิมหน้าเว็บเขียนเอง */
create or replace function public.installment_due_follows() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.deal_installments set due = new.due where deal_id = new.deal_id and seq = new.seq;
  return new;
end $$;

revoke all on function public.installment_due_follows() from public, anon;

drop trigger if exists invoices_due_follows on public.invoices;
create trigger invoices_due_follows after insert on public.invoices
  for each row execute function public.installment_due_follows();

-- ═══ 2. ยอดบนใบแจ้งหนี้ ═══════════════════════════════════════════
create or replace function public.invoice_matches_plan() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_d        record;
  v_amount   numeric;
  v_base_all numeric;
  v_wht_all  numeric;
  v_net      numeric;
  v_share    numeric;
  v_base     numeric;
begin
  select d.no, d.quotation_id into v_d from public.deals d where d.id = new.deal_id;
  if not found then
    return new;  -- foreign key เป็นคนตอบ
  end if;
  /* ล็อกเดียวกับ save_installments กับการยกเลิกดีล แผนจะได้ไม่ขยับระหว่างออกบิล */
  perform pg_advisory_xact_lock(hashtext('plan:' || v_d.no));

  select i.amount into v_amount
    from public.deal_installments i where i.deal_id = new.deal_id and i.seq = new.seq;
  if v_amount is null then
    raise exception 'invoice_no_installment';
  end if;
  if round(new.total, 2) <> round(v_amount, 2) then
    raise exception 'invoice_amount_mismatch';
  end if;
  if round(new.base + new.vat - new.wht, 2) <> round(new.total, 2) then
    raise exception 'invoice_sum_mismatch';
  end if;

  select greatest(q.amount - q.discount, 0),
         case when q.wht then round(greatest(q.amount - q.discount, 0) * coalesce(
                q.wht_pct,
                (select (s.data -> 'rates' ->> 'wht')::numeric
                   from public.system_settings s order by s.updated_at desc limit 1),
                3) / 100, 2)
              else 0 end,
         public.quotation_grand(q.id)
    into v_base_all, v_wht_all, v_net
    from public.quotations q where q.id = v_d.quotation_id;

  /* ดีลที่ไม่มีใบเสนอราคา ไม่มีที่มาของภาษีหัก ณ ที่จ่าย */
  if v_net is null then
    if new.wht <> 0 then
      raise exception 'invoice_tax_mismatch';
    end if;
    return new;
  end if;

  v_share := case when v_net <> 0 then new.total / v_net else 1 end;
  /* ยอดสุทธิ + หัก ณ ที่จ่าย มากกว่าฐาน = ผู้ออกเอกสารจด VAT */
  v_base := case when v_net + v_wht_all - v_base_all > 0.01
                 then round(v_base_all * v_share, 2)
                 else new.total + new.wht end;
  if abs(new.wht - round(v_wht_all * v_share, 2)) > 0.02 or abs(new.base - v_base) > 0.02 then
    raise exception 'invoice_tax_mismatch';
  end if;
  return new;
end $$;

revoke all on function public.invoice_matches_plan() from public, anon;

/*
 * ชื่อขึ้นต้น invoices_amounts จึงทำงานก่อน invoices_deal_alive (ได้ล็อกก่อนอ่านสถานะดีล)
 * เงื่อนไข when ดู current_user ของคำสั่ง — เฉพาะที่ยิงตรงจากหน้าเว็บ/API
 */
drop trigger if exists invoices_amounts_match on public.invoices;
create trigger invoices_amounts_match before insert on public.invoices
  for each row when (current_user in ('authenticated', 'anon'))
  execute function public.invoice_matches_plan();

notify pgrst, 'reload schema';

commit;
