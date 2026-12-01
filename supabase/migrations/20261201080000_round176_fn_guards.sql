/* ═══════════════════════════════════════════════════════════════════
   รอบที่ 176 · ปิดฟังก์ชันที่ไม่ควรให้ใครก็เรียกได้

   ไล่เรียกฟังก์ชันของฐานข้อมูลในนามพนักงานทั่วไป (1 ธ.ค. 2569) เจอสามกลุ่ม

   1. ฟังก์ชันออกเลขที่เอกสาร (next_*) — เรียกแล้วตัวนับเดินหน้าทันที
      พนักงานคนไหนก็กดเรียกรัว ๆ ได้ เลขใบเสนอราคา/ใบเสร็จ/รหัสผู้สนใจจะขาดช่วง
      เอกสารภาษีต้องเรียงไม่มีกระโดด
      ตัวที่ทริกเกอร์ใช้ (stamp_*) เป็น security definer ทำงานในนามเจ้าของฟังก์ชัน
      ถอนสิทธิ์จากผู้ใช้ทั่วไปแล้วการออกเลขตอนบันทึกเอกสารยังทำงานเหมือนเดิม

   2. next_wht_no / next_contract_no — หน้าจอเรียกตรง ถอนสิทธิ์ไม่ได้
      ใส่ด่านในตัวฟังก์ชันแทน ให้เฉพาะฝ่ายที่ออกเอกสารนั้นจริง

   3. ตัวเลขค่าจ้างและสิทธิ์วันลาของคนอื่น (payroll_total · leave_balance · leave_quota)
      พนักงานทั่วไปเรียกอ่านได้ ทั้งที่เป็นข้อมูลของคนอื่นและของทั้งบริษัท
      หน้าจอไม่ได้เรียกตรงสักตัว (เรียกผ่าน decide_request / ทริกเกอร์ซึ่งเป็น definer)
      จึงถอนสิทธิ์จากผู้ใช้ทั่วไปได้ทั้งหมด
   ═══════════════════════════════════════════════════════════════════ */

-- ─── 1. เลขที่เอกสาร: ใช้ได้เฉพาะภายใน ────────────────────────────
revoke execute on function public.next_quotation_no() from authenticated;
revoke execute on function public.next_receipt_no() from authenticated;
revoke execute on function public.next_lead_code() from authenticated;
revoke execute on function public.next_month_no(text, text, int) from authenticated;
revoke execute on function public.next_sales_no(text, text) from authenticated;

-- ─── 2. เลขที่ที่หน้าจอเรียกเอง: ใส่ด่านในตัวฟังก์ชัน ──────────────
create or replace function public.next_wht_no(p_issued date default null::date) returns text
language plpgsql security definer set search_path = '' as $function$
declare
  v_day date := coalesce(p_issued, (now() at time zone 'Asia/Bangkok')::date);
  v_be  int  := extract(year from v_day)::int + 543;
  v_head text := 'MAZ-WHT-' || v_be || '-';
  v_seed int;
  v_no   int;
begin
  /* หนังสือรับรองหัก ณ ที่จ่ายเป็นเอกสารของฝ่ายบัญชี — คนอื่นเรียกกินเลขไม่ได้ (รอบที่ 176) */
  if not (public.has_role('acc') or public.has_role('ceo')) then
    raise exception 'denied';
  end if;

  select coalesce(max(nullif(regexp_replace(w.no, '^' || v_head, ''), w.no)::int), 0)
    into v_seed
    from public.wht_rows w
   where w.no like v_head || '%';

  insert into public.doc_counters (prefix, year_be, last_no)
  values ('WHTCERT', v_be, greatest(v_seed + 1, 1))
  on conflict (prefix, year_be)
    do update set last_no = greatest(public.doc_counters.last_no + 1, v_seed + 1)
  returning last_no into v_no;

  return v_head || lpad(v_no::text, 4, '0');
end $function$;

comment on function public.next_wht_no(date) is
  'เลขที่หนังสือรับรองหัก ณ ที่จ่าย — เฉพาะฝ่ายบัญชีและผู้บริหาร (รอบที่ 176)';

create or replace function public.next_contract_no(p_prefix text default 'CT'::text) returns text
language plpgsql security definer set search_path = '' as $function$
begin
  /* สัญญาเป็นเอกสารของฝ่ายขาย/บัญชี — คนอื่นกินเลขไม่ได้ (รอบที่ 176) */
  if not (public.has_role('sales') or public.has_role('acc')
          or public.has_role('gm') or public.has_role('ceo')) then
    raise exception 'denied';
  end if;

  return public.next_doc_no(coalesce(nullif(trim(p_prefix), ''), 'CT'));
end $function$;

comment on function public.next_contract_no(text) is
  'เลขที่สัญญา — เฉพาะฝ่ายขาย บัญชี ผู้จัดการทั่วไป และผู้บริหาร (รอบที่ 176)';

-- ─── 3. ตัวเลขค่าจ้างและสิทธิ์วันลาของคนอื่น ──────────────────────
revoke execute on function public.payroll_total(text, text, jsonb, jsonb) from authenticated;
revoke execute on function public.leave_balance(uuid, text, int) from authenticated;
revoke execute on function public.leave_quota(uuid, text, int) from authenticated;
