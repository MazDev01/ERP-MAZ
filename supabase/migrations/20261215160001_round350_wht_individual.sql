begin;

/*
 * SAL-P03 — ยอดดีลต้องเท่ากับ "รวมทั้งสิ้น" บนใบเสนอราคา
 *
 * ใบของผู้ซื้อบุคคลธรรมดาที่เผลอติ๊ก "หักภาษี ณ ที่จ่าย" ไว้: หน้าจอ/เอกสารแสดง
 * ยอดรวมแบบไม่หัก (เช่น 1,070.00) เพราะ whtPctOf() ฝั่งเว็บคืน 0 ให้บุคคลธรรมดา
 * แต่ quotation_grand() ของฐานข้อมูลหักทุกครั้งที่ wht=true โดยไม่ดูประเภทผู้ซื้อ
 * และไม่ดูเกณฑ์ขั้นต่ำ พอส่งไปวางบิล ยอดดีลจึงกลายเป็น 1,050.00 ต่ำกว่าใบ
 *
 * แก้ quotation_grand ให้ตรงกับ whtPctOf()+whtDue() ฝั่งเว็บ:
 *   - บุคคลธรรมดาไม่หัก ณ ที่จ่าย
 *   - ยอดหลังหักส่วนลดต่ำกว่าเกณฑ์ (ราชการใช้เกณฑ์ของราชการ) ไม่หัก
 * VAT และผู้ออกเอกสารยังอ่านจากค่าตั้งค่าเหมือนเดิม
 */
create or replace function public.quotation_grand(p_id uuid) returns numeric
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_q    record;
  v_s    jsonb;
  v_base numeric;
  v_vat  numeric := 0;
  v_wht  numeric := 0;
  v_pct  numeric;
begin
  select * into v_q from public.quotations where id = p_id;
  if v_q.id is null then
    return 0;
  end if;
  select data into v_s from public.system_settings order by updated_at desc limit 1;

  v_base := greatest(coalesce(v_q.amount, 0) - coalesce(v_q.discount, 0), 0);

  /* ผู้ออกเอกสารที่จด VAT เท่านั้นที่คิดภาษีมูลค่าเพิ่ม (เมธา = จด · ในนามบุคคล = ไม่จด) */
  if coalesce((select (e ->> 'vat')::boolean
                 from jsonb_array_elements(coalesce(v_s -> 'issuers', '[]'::jsonb)) e
                where e ->> 'code' = v_q.issuer), false) then
    v_vat := round(v_base * coalesce((v_s -> 'rates' ->> 'vat')::numeric, 7) / 100, 2);
  end if;

  /* หัก ณ ที่จ่าย: บุคคลธรรมดาไม่หัก และยอดต่ำกว่าเกณฑ์ไม่หัก (ตรงกับ whtPctOf/whtDue หน้าจอ) */
  if coalesce(v_q.wht, false)
     and v_q.buyer_type <> 'individual'
     and round(v_base, 2) >= public.wht_min_base(v_q.buyer_type = 'government') then
    v_pct := coalesce(v_q.wht_pct, (v_s -> 'rates' ->> 'wht')::numeric, 3);
    if v_pct > 0 then
      v_wht := round(v_base * v_pct / 100, 2);
    end if;
  end if;

  return round(v_base + v_vat - v_wht, 2);
end $$;

grant execute on function public.quotation_grand(uuid) to authenticated;

notify pgrst, 'reload schema';

commit;
