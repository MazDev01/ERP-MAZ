/*
 * นับใบเสนอราคาต่อผู้ออกเอกสาร — สำหรับหน้าตั้งค่า "ข้อมูลบริษัท" (รายงานปัญหา ADM-P02)
 *
 * ปัญหาเดิม
 *   หน้าตั้งค่าอยู่ฝ่ายบุคคล แต่ตาราง quotations อ่านได้เฉพาะสายงานขาย (can_see_sales)
 *   ฝ่ายบุคคลจึงนับใบเสนอราคาไม่ได้ — crm.quotations ว่างเปล่าเสมอ used = 0
 *   ทำให้ปุ่มลบผู้ออกเอกสารเปิดให้ลบผู้ออกที่ "มีใบแล้ว" ได้ ทั้งที่ไม่ควรลบ
 *
 * แก้โดย
 *   ฟังก์ชัน security definer ที่นับอย่างเดียว ไม่เปิดเนื้อใบให้เห็น
 *   คืนเฉพาะ (issuer, จำนวน) ฝ่ายบุคคล/ผู้บริหารเรียกได้ เพื่อกันการลบผู้ออกที่มีใบแล้ว
 *   คนที่ไม่เกี่ยวข้องเรียกแล้วได้ชุดว่าง ไม่รั่วข้อมูลยอดใบ
 */
create or replace function public.issuer_quote_counts()
returns table(issuer text, n bigint)
language sql stable security definer set search_path = '' as $$
  select q.issuer, count(*)::bigint
    from public.quotations q
   where public.has_role('hr') or public.has_role('ceo') or public.can_see_sales()
   group by q.issuer
$$;

revoke all on function public.issuer_quote_counts() from public, anon;
grant execute on function public.issuer_quote_counts() to authenticated;
