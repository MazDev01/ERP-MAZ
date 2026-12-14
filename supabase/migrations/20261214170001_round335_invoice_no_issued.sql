/*
 * รอบที่ 335 — เลขที่ใบแจ้งหนี้ต้องออกจากระบบ ห้ามหน้าจอกำหนดเอง
 *
 * ของเดิม stamp_invoice_no() เติมเลขให้เฉพาะตอนที่ส่งมาว่าง
 * ("if new.no is null or new.no = ''") แปลว่าใครก็ตามที่ผ่านด่าน can_edit_acc()
 * ยิงคำขอเข้าตาราง invoices พร้อมใส่ no มาเองได้ และ invoices ไม่มีดัชนีกันเลขซ้ำ
 * (มีแต่ invoices_pkey กับ invoices_deal_id_seq_key) ต่างจากใบเสนอราคา
 * (quotations_no_key) และใบเสร็จ (receipts_no_key)
 *
 * พิสูจน์บนฐานจริงในธุรกรรมที่ถอยคืน 14 ธ.ค. 2569 — ออกใบแจ้งหนี้ของสองดีล
 * คนละลูกค้าด้วยเลขเดียวกัน ผ่านทั้งคู่ ได้ใบแจ้งหนี้เลขซ้ำ 2 ใบ
 *
 * สองเรื่องที่ซ่อมพร้อมกัน
 *   1) ประทับเลขเองเสมอ ค่าที่ส่งมาจากหน้าจอไม่มีผล (แบบเดียวกับรอบที่ 303)
 *   2) ใบแจ้งหนี้ทุกงวดของดีลเดียวกันใช้เลขเดียวกัน (กติกาของรอบที่ 117)
 *      ของเดิมเรียก invoice_no_of() ใหม่ทุกงวด ซึ่งสำหรับ "ดีลที่ตั้งเอง"
 *      (ไม่มีใบเสนอราคา) จะกินเลขจากตัวนับ QUO ใหม่ทุกครั้ง งวดที่ 2
 *      จึงได้คนละเลขกับงวดที่ 1 — ขัดกติกาและเปลืองเลขใบเสนอราคา
 *      ตอนนี้หยิบเลขของงวดแรกของดีลมาใช้ซ้ำ ถ้าดีลนั้นยังไม่มีใบเลยจึงออกเลขใหม่
 *
 * ของจริงตอนนี้มีใบแจ้งหนี้ 0 ใบ และเลขซ้ำ 0 ชุด การเพิ่มดัชนีจึงปลอดภัย
 */

create or replace function public.stamp_invoice_no()
 returns trigger
 language plpgsql
 security definer
 set search_path to ''
as $function$
declare
  v_no    text;
  v_other uuid;
begin
  /* งวดอื่นของดีลเดียวกันออกบิลไปแล้ว: ใช้เลขเดิมของดีล (รอบที่ 117) */
  select i.no into v_no
    from public.invoices i
   where i.deal_id = new.deal_id
     and coalesce(i.no, '') <> ''
   limit 1;

  /*
   * ทางไหน: ตัวทริกเกอร์เป็นคนบอกผ่าน tg_argv ไม่ใช่ดูจาก current_user ในนี้
   * เพราะฟังก์ชันนี้เป็น security definer — current_user ข้างในคือเจ้าของฟังก์ชัน
   * ไม่ใช่คนเรียก (เงื่อนไขของคนเรียกต้องอยู่ในวรรค when ของทริกเกอร์
   * แบบเดียวกับทริกเกอร์ invoices_amounts_match)
   */
  if tg_argv[0] = 'web' then
    /*
     * ทางของผู้ใช้ที่ล็อกอิน (หน้าเว็บยิงผ่าน PostgREST) — ประทับเองเสมอ
     * ค่าที่ส่งมาไม่มีผล แบบเดียวกับใบงานและใบเสร็จของรอบที่ 303
     */
    if v_no is null then
      v_no := public.invoice_no_of(new.deal_id);
    end if;
    if coalesce(v_no, '') = '' then
      raise exception 'invoice_no_missing'
        using errcode = 'P0001',
              hint = 'ออกเลขที่ใบแจ้งหนี้ไม่ได้ — ไม่มีสิทธิ์เห็นงานขายหรือหาดีลไม่เจอ';
    end if;
    new.no := v_no;
  else
    /*
     * ทางของฝั่งเซิร์ฟเวอร์ (service_role / เจ้าของฐาน) — ยังตั้งเลขเองได้
     * invoice_no_of() อ่านสิทธิ์จาก JWT ซึ่งทางนี้ไม่มี ถ้าบังคับประทับจะออกเลขไม่ได้เลย
     */
    if new.no is null or new.no = '' then
      new.no := coalesce(v_no, public.invoice_no_of(new.deal_id));
    end if;
  end if;

  /* กันเลขเอกสารซ้ำข้ามดีล — ใช้กับทุกทาง ไม่ใช่แค่ทางหน้าเว็บ */
  select i.deal_id into v_other
    from public.invoices i
   where i.no = new.no
     and coalesce(new.no, '') <> ''
     and i.deal_id <> new.deal_id
   limit 1;
  if v_other is not null then
    raise exception 'invoice_no_taken'
      using errcode = 'P0001',
            hint = 'เลขที่ใบแจ้งหนี้นี้ถูกใช้กับดีลอื่นไปแล้ว';
  end if;

  return new;
end $function$;

/*
 * สองทริกเกอร์ วรรค when แยกกันคนละทาง ไม่มีทางยิงพร้อมกัน
 * (ชื่อ invoices_no ต้องมาก่อน invoices_no_web ตามลำดับตัวอักษร ซึ่งก็เป็นอย่างนั้นอยู่แล้ว)
 */
drop trigger if exists invoices_no on public.invoices;
drop trigger if exists invoices_no_web on public.invoices;

create trigger invoices_no before insert on public.invoices
  for each row when (current_user <> all (array['authenticated'::name, 'anon'::name]))
  execute function public.stamp_invoice_no('srv');

create trigger invoices_no_web before insert on public.invoices
  for each row when (current_user = any (array['authenticated'::name, 'anon'::name]))
  execute function public.stamp_invoice_no('web');

/* ด่านสุดท้าย เผื่อมีทางเขียนที่เลี่ยงทริกเกอร์ — เลขเดียวกันซ้ำงวดไม่ได้ */
create unique index if not exists invoices_no_seq_idx
  on public.invoices (no, seq)
  where (coalesce(no, '') <> '');
