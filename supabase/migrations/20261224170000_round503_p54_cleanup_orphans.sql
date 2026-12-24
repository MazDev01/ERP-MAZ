/*
 * รอบที่ 503 — ล้างข้อมูลทดสอบค้างในกล่องงานเข้าใหม่ (PRJ-P54)
 *
 * บน prod มีงานเข้าใหม่ (project_inbox) 2 แถวที่ไม่มีลูกค้า/ดีล/ใบแจ้งหนี้เลย
 * (PJ-2569-0063, PJ-2569-0064 · สร้าง 7 ธ.ค. 2569 พร้อมกัน · net 220,000/150,000)
 * และใบขอจากงาน (task_asks) 1 ใบที่ชื่อขึ้นต้น "[ทดสอบ]" อ้างถึง PJ-2569-0063
 * เป็นข้อมูลทดสอบค้าง ทำให้แถบ "ลูกค้าชำระงวดแรก…" และกล่องอนุมัติได้ no_project
 *
 * สำรวจแล้ว (read-only) ว่าไม่มี projects/project_drafts/task_talks/pm_events/ad_plans
 * อ้างถึงสอง pj นี้ · ลบได้ปลอดภัย
 *
 * เงื่อนไข customer_id/deal_id/invoice_id is null กันพลาด — ถ้าภายหลังแถวพวกนี้
 * กลายเป็นงานจริง (มีลูกค้า/ดีล/ใบแจ้งหนี้) คำสั่งนี้จะไม่ลบอะไรเลย
 */

begin;

/* ใบขอจากงานทดสอบที่อ้างงานเข้า orphan — ลบก่อน */
delete from public.task_asks
 where no = 'TA-2569-0003' and pj = 'PJ-2569-0063';

/* งานเข้าใหม่ 2 แถวที่ไม่มีลูกค้า/ดีล/ใบแจ้งหนี้ */
delete from public.project_inbox
 where pj in ('PJ-2569-0063', 'PJ-2569-0064')
   and customer_id is null
   and deal_id is null
   and invoice_id is null;

commit;
