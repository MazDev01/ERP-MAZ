/*
 * ใบเบิกต้องให้ฐานข้อมูลประทับสายอนุมัติเอง ห้ามคนยื่นเลือกผู้อนุมัติเอง (รอบที่ 330)
 *
 * ช่องโหว่ที่เจอ
 *   ตาราง expense_claims ไม่มีด่านประทับ approver_role ต่างจาก leave_requests กับ ot_requests
 *   ที่มี guard_leave_request / guard_ot_request สั่ง new.approver_role := route_of(...) ทุกครั้ง
 *   นโยบาย RLS ของการเพิ่มแถวตรวจแค่ว่ายื่นให้ตัวเองหรือมีสิทธิ์ยื่นแทน ไม่ได้ตรวจช่องนี้
 *
 *   พนักงานจึงยิงคำขอเพิ่มแถวตรงเข้า PostgREST แล้วใส่ approver_role เป็นบทบาทอะไรก็ได้
 *   decide_request ตัดสินจากค่าที่ประทับอยู่บนตัวใบ จึงเชื่อค่าที่คนยื่นกรอกมาเอง
 *
 * พิสูจน์บนฐานจริงแล้ว (ในธุรกรรมที่ถอยคืน) 14 ธ.ค. 2569
 *   สายอนุมัติจริงของตำแหน่งนี้คือ gm
 *   ยื่นใบเบิกโดยใส่ approver_role = 'staff' → ฐานข้อมูลรับไว้ตามนั้น
 *   เพื่อนร่วมตำแหน่งที่เป็น staff เหมือนกันกดอนุมัติ → {"ok": true} ใบขึ้นสถานะ approved
 *   แปลว่าพนักงานสองคนอนุมัติค่าน้ำมันให้กันเองได้ ไม่ต้องผ่าน gm
 *
 * ใบเบิกเป็นเงินจริง จ่ายออกทางช่อง paid_in ของรอบเงินเดือน
 *
 * ที่แก้: ด่านเดียวกับของใบลาและใบโอที ประทับสายอนุมัติจาก route_of เสมอ
 * ค่าที่ส่งมาจากหน้าจอถูกเขียนทับทุกครั้ง จะตรงหรือไม่ตรงก็ไม่มีผล
 *
 * file_claim (ทางที่หน้าเว็บใช้จริง) ตั้ง approver_role = route_of อยู่แล้ว ด่านนี้จึงคิดค่าเดิมซ้ำ
 * ไม่กระทบเส้นทางปกติ และ decide_request ไม่ได้แก้สองช่องนี้ ด่านจึงไม่ทำงานตอนตัดสิน
 */
create or replace function public.guard_claim_route()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_route text := public.route_of('expense', new.employee_id);
begin
  if v_route is null then
    raise exception 'no_route' using errcode = 'P0001',
      hint = 'ยังไม่ได้ตั้งสายอนุมัติใบเบิกของตำแหน่งนี้ — แจ้งฝ่ายบุคคล';
  end if;
  /* ประทับเองเสมอ ค่าที่ส่งมาจากหน้าจอไม่มีผล */
  new.approver_role := v_route;
  return new;
end $function$;

comment on function public.guard_claim_route() is
  'ประทับสายอนุมัติใบเบิกจาก route_of เสมอ กันคนยื่นเลือกผู้อนุมัติเอง (รอบที่ 330)';

/* ชื่อขึ้นต้น claim_zy ให้ทำงานก่อน claim_zz_filer_route ซึ่งอ่าน new.approver_role ไปตัดสิน */
drop trigger if exists claim_zy_route on public.expense_claims;
create trigger claim_zy_route
  before insert or update of approver_role, employee_id on public.expense_claims
  for each row execute function public.guard_claim_route();
