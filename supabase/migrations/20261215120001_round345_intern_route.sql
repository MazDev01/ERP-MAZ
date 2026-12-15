/*
 * รอบที่ 345 — ใบของนักศึกษาฝึกงานต้องถึงฝ่ายบุคคล
 *
 * อาการ (คู่มือทดสอบส่วนที่ 3–5 ข้อ ME-P07 / APV-ROU-08 / HRM-DSH-01)
 *   ตารางสายอนุมัติบอกไว้ชัดว่า ลา โอที และเบิกของ "นักศึกษาฝึกงาน" ไปถึงฝ่ายบุคคล
 *   แต่ใบจริงของ ณัฐริกา (E21) ถูกประทับเป็น gm / ceo / gm
 *   กล่อง "การลาของนักศึกษาฝึกงาน" ในแดชบอร์ดฝ่ายบุคคลจึงว่างตลอด
 *   และคนที่ไม่ควรเห็นเรื่องของนักศึกษาฝึกงานกลับเป็นคนอนุมัติ
 *
 * ต้นเหตุ
 *   route_of อ่าน employees.position ซึ่งคิดจากตำแหน่งงาน (graphic → staff)
 *   "ฝึกงาน" ไม่ใช่ตำแหน่งงาน แต่เป็นประเภทการจ้าง (emp_type) ตารางสายอนุมัติแถว intern
 *   จึงไม่เคยถูกใช้เลยสักแถว
 *
 * แก้
 *   ให้ประเภทการจ้างมาก่อน — emp_type = 'intern' ใช้แถว from_role = 'intern' เสมอ
 *   (จึงมาก่อนสายอนุมัติรายตำแหน่งด้วย เพราะตำแหน่งเดียวกันมีทั้งคนประจำและคนฝึกงาน)
 *   ผ่านทดลองงานแล้ว emp_type เปลี่ยนเอง สายอนุมัติกลับไปตามตำแหน่งทันทีโดยไม่ต้องแก้ข้อมูล
 */
begin;

create or replace function public.route_of(p_kind text, p_employee uuid)
returns text
language sql
stable
security definer
set search_path to ''
as $function$
  select coalesce(
    /* นักศึกษาฝึกงานตัดสินจากประเภทการจ้าง ไม่ใช่ตำแหน่งงาน (รอบที่ 345) */
    (select r.approver_role
       from public.employees e
       join public.approval_routes r on r.kind = p_kind and r.from_role = 'intern'
      where e.id = p_employee and e.emp_type = 'intern'),
    (select p.approver_role
       from public.employees e
       join public.approval_routes_pos p on p.kind = p_kind and p.pos_key = e.pos_key
      where e.id = p_employee),
    (select r.approver_role
       from public.employees e
       join public.approval_routes r on r.kind = p_kind and r.from_role = e.position
      where e.id = p_employee)
  )
$function$;

commit;
