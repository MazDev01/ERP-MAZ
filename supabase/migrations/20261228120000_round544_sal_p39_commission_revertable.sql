-- รอบที่ 544 — SAL-P39: ปุ่ม "ย้อนเป็นรออนุมัติ" โชว์บนทุกแถวของ GM/ผู้บริหาร
--
-- เดิมหน้าค่าคอมโชว์ปุ่มย้อนให้ gm/ceo ทุกคนบนทุกแถวที่ตัดสินแล้ว (เดาสิทธิ์จากบทบาท)
-- แต่ DB กันจริงด้วย commission_signer: GM ย้อนของคนอื่น · ผู้บริหารย้อนของ GM · ย้อนของตัวเองไม่ได้
-- กดแถวที่ไม่มีสิทธิ์จึงเด้ง not_gm/own_commission เปล่า ๆ
--
-- เพิ่มฟังก์ชันคู่กับ commission_signable (รอบที่ 301) บอกว่าแถว "ที่ตัดสินแล้ว" ไหนคนนี้ย้อนได้จริง
-- หน้าจอเอาไปกันปุ่มเหมือนปุ่มอนุมัติ ไม่เดากติกาเอง
-- (รอบเงินเดือนปิดแล้วไม่รวมในนี้ — ปล่อยให้ปุ่มโชว์แล้วเด้ง "รอบปิดแล้ว" ชัดกว่าซ่อนเงียบ)

begin;

create or replace function public.commission_revertable() returns setof uuid
language sql stable security definer set search_path = '' as $$
  select c.id from public.commissions c
   where c.status in ('approved', 'rejected') and public.commission_signer(c.employee_id)
$$;

revoke all on function public.commission_revertable() from public, anon;
grant execute on function public.commission_revertable() to authenticated;

commit;

notify pgrst, 'reload schema';
