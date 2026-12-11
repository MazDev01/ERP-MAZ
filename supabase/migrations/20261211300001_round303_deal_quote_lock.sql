/*
 * รอบที่ 303 · #31 — ฝ่ายขายแก้ดีลและใบเสนอราคาตรงผ่าน API ไม่ได้
 *
 * ของเดิมสิทธิ์เขียนของฝ่ายขายเปิดทั้งแถว ทางที่ถูก (accept_quotation, cancel_deal)
 * จึงถูกข้ามได้หมด: ยกเลิก/ชุบดีลเอง เปลี่ยนคนขาย (ค่าคอมย้ายตาม) สร้างดีลเอง
 * และเปิดใบที่ตอบรับแล้วกลับมาตอบรับซ้ำจนได้ดีลที่สองจากใบเดียว
 *
 * กติกาใหม่แยกด้วย current_user: คำสั่งที่ยิงตรงจากหน้าเว็บ/API เป็น authenticated
 * ส่วนฟังก์ชัน security definer (accept_quotation, cancel_deal) และงานดูแลระบบไม่ใช่
 * ด่านจึงกันเฉพาะทางลัด โดยไม่ต้องแก้ cancel_deal
 */
begin;

-- ═══ 1. ดีลเกิดจาก accept_quotation เท่านั้น ═══════════════════════
revoke insert on public.deals from authenticated;
drop policy if exists deals_write on public.deals;

-- ═══ 2. ดีล: สถานะ คนขาย ลูกค้า และที่มา แก้ตรงไม่ได้ ═════════════
create or replace function public.guard_deal_edit() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if new.no is distinct from old.no then
    raise exception 'deal_no_locked';
  end if;

  /* ยอดดีลมาจากใบเสนอราคาที่ลูกค้าตอบรับ — จะเปลี่ยนต้องออกใบเสนอราคาใหม่ ไม่ใช่แก้ตัวเลขในดีล */
  if new.total is distinct from old.total then
    raise exception 'deal_total_locked';
  end if;

  if current_user in ('authenticated', 'anon') then
    /* เปลี่ยนสถานะได้ทาง cancel_deal() ทางเดียว และไม่มีทางกลับจากยกเลิก */
    if new.status is distinct from old.status
       or new.lost_reason is distinct from old.lost_reason
       or new.cancel_at is distinct from old.cancel_at
       or new.cancel_by is distinct from old.cancel_by
       or new.cancel_why is distinct from old.cancel_why then
      raise exception 'deal_status_locked';
    end if;
    /* คนขายกับวันปิดการขายเป็นฐานค่าคอมมิชชั่น ลูกค้ากับใบเสนอราคาเป็นที่มาของยอด */
    if new.seller_id is distinct from old.seller_id
       or new.seller is distinct from old.seller
       or new.closed_at is distinct from old.closed_at
       or new.customer_id is distinct from old.customer_id
       or new.quotation_id is distinct from old.quotation_id
       or new.created_by is distinct from old.created_by
       or new.created_at is distinct from old.created_at then
      raise exception 'deal_source_locked';
    end if;
  end if;

  /* ยกเลิกต้องมีเหตุผลเสมอ เหมือนโปรเจคและใบอื่น ๆ */
  if new.status = 'ยกเลิก' and old.status <> 'ยกเลิก'
     and coalesce(trim(new.cancel_why), '') = '' then
    raise exception 'need_cancel_reason';
  end if;

  new.updated_at := now();
  return new;
end $$;

-- ═══ 3. ใบเสนอราคา: หลังออกเลขแล้วขยับได้เฉพาะสถานะที่เดินหน้า ════
create or replace function public.lock_quotation_edit() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if new.no is distinct from old.no
     or new.customer_id is distinct from old.customer_id
     or new.issuer is distinct from old.issuer
     or new.amount is distinct from old.amount
     or new.discount is distinct from old.discount
     or new.wht is distinct from old.wht
     or new.wht_pct is distinct from old.wht_pct
     or new.body is distinct from old.body
     or new.terms is distinct from old.terms
     or new.issued is distinct from old.issued
     or new.valid_days is distinct from old.valid_days
     or new.lines is distinct from old.lines then
    raise exception 'quotation_locked';
  end if;

  if current_user in ('authenticated', 'anon') then
    if new.valid_until is distinct from old.valid_until
       or new.sent_at is distinct from old.sent_at
       or new.sent_at_known_time is distinct from old.sent_at_known_time
       or new.buyer_type is distinct from old.buyer_type
       or new.service is distinct from old.service
       or new.seller is distinct from old.seller
       or new.seller_id is distinct from old.seller_id
       or new.presales_id is distinct from old.presales_id
       or new.revision is distinct from old.revision
       or new.replaces is distinct from old.replaces
       or new.created_by is distinct from old.created_by
       or new.created_at is distinct from old.created_at then
      raise exception 'quotation_locked';
    end if;

    /* สถานะเดินหน้าอย่างเดียว · "ตอบรับ" ตั้งได้ทาง accept_quotation() และตั้งแล้วนิ่ง */
    if new.status is distinct from old.status and not (
         (old.status = 'ส่งแล้ว' and new.status in ('ปฏิเสธ', 'หมดอายุ', 'แทนที่แล้ว'))
      or (old.status in ('ปฏิเสธ', 'หมดอายุ') and new.status = 'แทนที่แล้ว')
    ) then
      raise exception 'quotation_status_locked';
    end if;

    /* วันและเหตุผลที่ลูกค้าปฏิเสธ บันทึกตอนปฏิเสธครั้งเดียว */
    if (new.rejected_at is distinct from old.rejected_at
        or new.reject_reason is distinct from old.reject_reason)
       and not (old.status = 'ส่งแล้ว' and new.status = 'ปฏิเสธ') then
      raise exception 'quotation_locked';
    end if;

    /* ใบที่มาแทนจดได้ครั้งเดียว — ใบที่ตอบรับแล้วจดได้โดยสถานะไม่ขยับ */
    if new.replaced_by is distinct from old.replaced_by
       and (coalesce(old.replaced_by, '') <> ''
            or coalesce(new.replaced_by, '') = ''
            or new.status not in ('แทนที่แล้ว', 'ตอบรับ')) then
      raise exception 'quotation_locked';
    end if;
  end if;

  new.updated_at := now();
  return new;
end $$;

-- ═══ 4. ตอบรับใบที่หมดอายุหรือถูกออกใบใหม่แทนแล้วไม่ได้ ════════════
create or replace function public.accept_quotation(p_no text, p_scope text, p_delivery date, p_job_owner text default ''::text)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_me      uuid := public.my_employee_id();
  v_today   date := (now() at time zone 'Asia/Bangkok')::date;
  v_q       record;
  v_c       record;
  v_deal    uuid;
  v_deal_no text;
  v_job_no  text;
begin
  if not public.can_write_quotation() then
    return jsonb_build_object('ok', false, 'reason', 'denied');
  end if;

  /* กดซ้ำพร้อมกันต้องไม่ได้ดีลสองใบ (รอบที่ 279) — ล็อกก่อนอ่านสถานะ */
  perform pg_advisory_xact_lock(hashtext('quotation:' || coalesce(p_no, '')));

  select q.* into v_q from public.quotations q where q.no = p_no;
  if v_q.id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if v_q.status <> 'ส่งแล้ว' then
    return jsonb_build_object('ok', false, 'reason', 'not_open', 'status', v_q.status);
  end if;
  if exists (select 1 from public.deals d where d.quotation_id = v_q.id) then
    return jsonb_build_object('ok', false, 'reason', 'already_billed');
  end if;
  if coalesce(v_q.replaced_by, '') <> '' then
    return jsonb_build_object('ok', false, 'reason', 'replaced');
  end if;
  /* กติกาเดียวกับปุ่มบนหน้าจอ (quotationValidUntil): นับจากวันที่ส่ง · ใบเก่าที่ไม่มีเวลาส่งใช้วันบนใบ */
  if coalesce((v_q.sent_at at time zone 'Asia/Bangkok')::date + v_q.valid_days, v_q.valid_until) < v_today then
    return jsonb_build_object('ok', false, 'reason', 'expired');
  end if;

  select c.* into v_c from public.customers c where c.id = v_q.customer_id;

  update public.quotations set status = 'ตอบรับ' where id = v_q.id;

  v_deal_no := public.next_sales_no('deal', 'DL');
  insert into public.deals
    (no, customer_id, quotation_id, total, status, start_on, delivery, scope, closed_at, seller, seller_id, created_by)
  values
    (v_deal_no, v_c.id, v_q.id,
     public.quotation_grand(v_q.id),
     'ปิดการขาย', v_today, p_delivery, p_scope, v_today,
     /* คนขายมาจากใบเสนอราคา (บัญชีกรอกแทนได้) ไม่ใช่ผู้ดูแลลูกค้าเสมอไป */
     coalesce(nullif(v_q.seller, ''), v_c.owner),
     coalesce(v_q.seller_id, v_c.owner_id),
     v_me)
  returning id into v_deal;

  v_job_no := public.next_sales_no('jobOrder', 'JO');
  insert into public.job_orders (no, deal_id, owner, item, due, status)
  values (v_job_no, v_deal, p_job_owner, p_scope, p_delivery, 'สร้างแล้ว');

  /* สถานะลูกค้าเปลี่ยนเป็นปิดงาน พร้อมลงประวัติเหมือนทุกทางที่เปลี่ยนสถานะ
     ส่วนรหัสยังเป็น LEAD- จนลูกค้าชำระงวดแรก (ดูทริกเกอร์ของใบเสร็จ) */
  if v_c.status is distinct from 'ปิดงาน' then
    update public.customers set status = 'ปิดงาน', closed_reason = '' where id = v_c.id;
    insert into public.customer_changes (customer_id, kind, from_value, to_value, reason, by_name, by_id)
    values (v_c.id, 'status', v_c.status, 'ปิดงาน', 'ปิดการขายจากใบเสนอราคา ' || p_no, v_c.owner, v_me);
  end if;

  insert into public.audit_log (actor, action, target, detail)
  values (auth.uid(), 'accept_quotation', v_q.id,
          jsonb_build_object('quotation', p_no, 'deal', v_deal_no, 'seller', coalesce(nullif(v_q.seller, ''), v_c.owner)));

  return jsonb_build_object('ok', true, 'deal', v_deal_no, 'job', v_job_no);
end $function$;

notify pgrst, 'reload schema';

commit;
