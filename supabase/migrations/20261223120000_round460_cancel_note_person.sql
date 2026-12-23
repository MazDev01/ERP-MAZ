/*
 * รอบที่ 460 — ยกเลิกดีล: เก็บ "บันทึกเพิ่มเติม" กับดีลเสมอ และ "ยกเลิกโดย" เป็นชื่อคนที่กด (SAL-P20)
 *
 * ปัญหาเดิม
 *   1. "บันทึกเพิ่มเติม" ถูกเก็บไว้ที่ใบแจ้งหนี้ที่ถูกยกเลิกพร้อมกันเท่านั้น (note_invoice_cancel)
 *      ดีลที่ยังไม่มีใบแจ้งหนี้จึงไม่มีที่เก็บ ข้อความหายเงียบ ๆ
 *   2. cancel_by เก็บชื่อ "ฝ่าย" (ฝ่ายขาย/ฝ่ายบัญชี) ที่ส่งมาตัดสินสิทธิ์ ไม่ใช่ชื่อคนที่กด
 *      ทั้งที่กล่องบอกว่าจะบันทึกชื่อผู้ยกเลิก
 *
 * แก้
 *   - เพิ่มคอลัมน์ deals.cancel_note (บันทึกเพิ่มเติม) และ deals.cancel_by_name (ชื่อคนกดจริง)
 *   - cancel_deal รับ p_note เพิ่ม เก็บลงดีลเสมอ และเก็บ cancel_by_name จาก my_name()
 *     โดยยังรับ p_by (ชื่อฝ่าย) ไว้ตัดสินสิทธิ์และลงประวัติตามเดิม
 *   - ใบแจ้งหนี้ยังถูกเก็บบันทึกผ่าน note_invoice_cancel ตามเดิม (ไม่ถอย)
 */

alter table public.deals add column if not exists cancel_note    text not null default '';
alter table public.deals add column if not exists cancel_by_name text not null default '';

/* เปลี่ยนลายเซ็นฟังก์ชันเป็น 4 อาร์กิวเมนต์ — ถอนตัวเก่า 3 อาร์กิวเมนต์ออกก่อน
   กัน PostgREST สับสนว่าจะเรียกตัวไหน (หน้าเว็บส่ง p_note มาทุกครั้งแล้ว) */
drop function if exists public.cancel_deal(text, text, text);

create or replace function public.cancel_deal(
  p_no text, p_why text, p_by text default '', p_note text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_today date := (now() at time zone 'Asia/Bangkok')::date;
  v_me    uuid := public.my_employee_id();
  v_name  text := coalesce(nullif(trim(public.my_name()), ''), nullif(trim(p_by), ''), 'ฝ่ายขาย');
  v_note  text := coalesce(trim(p_note), '');
  v_d     record;
  v_c     record;
  v_paid  boolean;
  v_sum   numeric := 0;
begin
  if not (public.can_edit_sales() or public.has_role('acc')) then
    return jsonb_build_object('ok', false, 'reason', 'denied');
  end if;
  if coalesce(trim(p_why), '') = '' then
    return jsonb_build_object('ok', false, 'reason', 'need_reason');
  end if;

  perform pg_advisory_xact_lock(hashtext('deal:' || p_no));

  select d.* into v_d from public.deals d where d.no = p_no and d.status = 'ปิดการขาย';
  if v_d.id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_open');
  end if;

  /*
   * "ชำระแล้ว" ต้องนับจากเงินที่รับมาจริง ไม่ใช่การมีใบเสร็จ (เจอตอนทดสอบรอบที่ 140)
   * รอบที่ 118 เปิดให้บันทึกรับชำระโดยไม่ออกใบเสร็จ (บุคคลกับบุคคล)
   * ของเดิมดูแต่ใบเสร็จ ดีลที่รับเงินแล้วแต่ไม่มีใบเสร็จจึงหลุดให้ฝ่ายขายยกเลิกเองได้
   */
  v_sum := public.deal_paid(v_d.id);
  v_paid := v_sum > 0 or exists (
    select 1 from public.receipts r
      join public.invoices i on i.id = r.invoice_id
     where i.deal_id = v_d.id
  );
  if v_paid and not (public.has_role('acc') or public.has_role('gm') or public.has_role('ceo')) then
    return jsonb_build_object('ok', false, 'reason', 'paid_acc_only');
  end if;
  /* ยังไม่ชำระเป็นงานของฝ่ายขาย — บัญชีไม่ต้องเข้ามายกเลิกแทน */
  if not v_paid and not public.can_edit_sales() then
    return jsonb_build_object('ok', false, 'reason', 'unpaid_sales_only');
  end if;

  update public.deals
     set status = 'ยกเลิก', lost_reason = p_why,
         cancel_at = v_today, cancel_by = p_by, cancel_why = p_why,
         cancel_note = v_note, cancel_by_name = v_name
   where id = v_d.id;

  /* ธงบอกทริกเกอร์ว่าการแก้เพดานงานครั้งนี้มาจากการยกเลิกดีล ไม่ใช่คนพิมพ์เอง */
  perform set_config('maz.deal_cancel', '1', true);

  if v_sum > 0 then
    /* จ่ายมาแล้วไม่คืนเงิน ทำงานต่อเท่าที่จ่าย — ลงเพดานงานไว้ที่โปรเจค ไม่หยุดงาน */
    update public.projects
       set work_cap = v_sum,
           cap_at = v_today,
           cap_why = 'ดีล ' || p_no || ' ถูกยกเลิก · ' || p_why
     where deal_id = v_d.id and status = 'running';
  else
    /* ไม่ได้รับเงินเลย — งานหยุดทั้งโปรเจค */
    update public.projects
       set status = 'cancelled', cancel_at = v_today,
           cancel_by = coalesce(nullif(p_by, ''), 'ฝ่ายขาย'), cancel_why = p_why
     where deal_id = v_d.id and status = 'running';
  end if;

  select c.* into v_c from public.customers c where c.id = v_d.customer_id;
  if not exists (
    select 1 from public.deals d
     where d.customer_id = v_d.customer_id and d.status = 'ปิดการขาย'
  ) and v_c.status is distinct from 'รอนัดหมาย' then
    update public.customers set status = 'รอนัดหมาย', closed_reason = '' where id = v_c.id;
    insert into public.customer_changes (customer_id, kind, from_value, to_value, reason, by_name, by_id)
    values (v_c.id, 'status', v_c.status, 'รอนัดหมาย',
            'ดีล ' || p_no || ' ถูกยกเลิก · ' || p_why, coalesce(nullif(p_by, ''), v_c.owner), v_me);
  end if;

  insert into public.audit_log (actor, action, target, detail)
  values (auth.uid(), 'cancel_deal', v_d.id,
          jsonb_build_object('no', p_no, 'why', p_why, 'paid', v_sum, 'note', v_note, 'by_name', v_name));

  perform set_config('maz.deal_cancel', '', true);
  return jsonb_build_object('ok', true, 'paid', v_sum, 'capped', v_sum > 0);
end $$;

revoke all on function public.cancel_deal(text, text, text, text) from public, anon;
grant execute on function public.cancel_deal(text, text, text, text) to authenticated;
