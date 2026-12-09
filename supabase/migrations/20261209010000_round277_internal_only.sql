-- ─── ปิดฟังก์ชันภายในที่หลุดกลับมาเปิดอีกครั้ง (รอบที่ 277) ───────────
/*
 * เจอตอนเทสระบบทั้งระบบ 9 ธ.ค. 2569
 *
 * รากเหง้า: รอบที่ 273 ปิดประตู anon แล้วแจกสิทธิ์เรียกฟังก์ชันให้ผู้ที่ล็อกอินแล้ว
 * แบบเหมารวมทุกตัวในสคีมา public (วนลูป grant execute ... to authenticated)
 * เพราะกติกาแถวหลายสิบข้อต้องเรียก has_role() / my_employee_id() ข้างใน
 * ผลข้างเคียงคือมันลบล้างการปิดของรอบที่ 3 และรอบที่ 36 ไปด้วย
 * ฟังก์ชัน "ของภายใน" ที่เคยปิดไว้จึงกลับมาเรียกได้จากเบราว์เซอร์อีกครั้ง
 *
 * ที่พิสูจน์แล้วว่าเรียกได้จริงด้วยบัญชีพนักงานธรรมดา
 *   void_pay_approval  ล้างลายเซ็นอนุมัติยอดเงินเดือนของผู้บริหารทิ้ง
 *                      (ทดสอบแล้ว: approved → draft พร้อมเขียนเหตุผลของผู้เรียกลงไป)
 *   next_doc_no และพี่น้อง  กินเลขที่เอกสารทิ้งทีละใบ เรียกรัว ๆ เลขก็กระโดด
 *   leave_balance / worked_days_of  ถามยอดวันลาคงเหลือและวันทำงานของ "คนอื่น" ได้
 *   punch_claim / task_due_done     จองคิวแจ้งเตือนทิ้ง ทำให้คนอื่นไม่ได้รับเตือน
 *   push_* / punch_*                คิวแจ้งเตือนของระบบ ฝั่งเซิร์ฟเวอร์เรียกด้วยกุญแจระบบอยู่แล้ว
 *
 * วิธีแก้ ปิดเป็นรายชื่อ ไม่ปิดเหมารวม เพราะของที่เหลือกติกาแถวต้องใช้จริง
 * รายชื่อนี้ต้องตรงกับ SERVER_ONLY ใน tools/grants-test.mjs — CI ตรวจให้ทั้งสองทาง
 *
 * ฟังก์ชันทริกเกอร์ปิดทั้งหมดด้วย Postgres ตรวจสิทธิ์ทริกเกอร์ตอน CREATE TRIGGER
 * ไม่ใช่ตอนยิง ปิดแล้วทริกเกอร์ยังทำงานตามปกติ
 */
begin;

/* ── 1. ฟังก์ชันภายใน ปิดเป็นรายชื่อ ── */
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure sig
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname in (
         /* เงินเดือนและเอกสาร — ของที่มีผลกับยอดเงินหรือเลขที่ใบ */
         'void_pay_approval', 'check_payrun',
         'next_doc_no', 'next_month_no', 'next_sales_no',
         'next_quotation_no', 'next_receipt_no', 'next_lead_code',
         /* ถามข้อมูลของคนอื่นได้โดยไม่มีด่านในตัว */
         'leave_balance', 'worked_days_of', 'name_of_user',
         /* คิวแจ้งเตือน — ฝั่งเซิร์ฟเวอร์เรียกด้วยกุญแจระบบเท่านั้น */
         'punch_claim', 'punch_due', 'punch_tick', 'punch_sent_sweep',
         'task_overdue', 'task_due_done', 'task_due_tick',
         'push_fire', 'push_retry', 'push_queue_drop', 'push_done', 'push_drop'
       )
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
  end loop;
end $$;

/* ── 2. ฟังก์ชันทริกเกอร์ ไม่มีใครต้องเรียกตรง ๆ ── */
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure sig
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.prorettype = 'trigger'::regtype
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
  end loop;
end $$;

commit;
