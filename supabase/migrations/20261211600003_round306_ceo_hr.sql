/*
 * รอบที่ 306 · #30 — หน้าของผู้บริหารต้องรู้ว่าทำรายการแทนใครได้
 *
 * รอบ 302 ให้ผู้บริหารเติมเวลา แก้เวลา และบันทึกวันลาแทนฝ่ายบุคคลได้ (hr_may_edit)
 * แต่ผู้บริหารอ่านบทบาทของบัญชีคนอื่นไม่ได้ หน้าจอจึงไม่รู้ว่าใครคือคนฝ่ายบุคคล
 * ฟังก์ชันนี้ตอบด้วยกติกาเดียวกับตอนเขียนจริง สิทธิ์การเขียนไม่เปลี่ยน
 */
create or replace function public.hr_editable_staff()
returns setof uuid language sql stable security invoker set search_path = '' as $$
  select e.id from public.employees e where public.hr_may_edit(e.id)
$$;

revoke all on function public.hr_editable_staff() from public, anon;
grant execute on function public.hr_editable_staff() to authenticated;
