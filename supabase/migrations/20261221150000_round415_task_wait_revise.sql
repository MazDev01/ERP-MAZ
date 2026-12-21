/*
 * รอบที่ 415 — "รอข้อมูล" รับงานที่ถูกตีกลับให้แก้ไขด้วย (PRJ-P24)
 *
 * เดิม task_wait_set รับเฉพาะงานสถานะ todo/doing งานที่ PM ตีกลับให้แก้ (revise)
 * จึงกด "รอข้อมูล" ไม่ได้ ขึ้น not_open ทั้งที่งานกำลังทำอยู่จริง
 * เพิ่ม 'revise' เข้าไปในสถานะที่กดรอข้อมูลได้ · ที่เหลือคงเดิมทุกอย่าง
 */

create or replace function public.task_wait_set(p_project uuid, p_idx int, p_kind text, p_note text)
  returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_t record;
  v_me text;
begin
  if p_kind not in ('customer', 'file', 'other') then
    return jsonb_build_object('ok', false, 'reason', 'bad_kind');
  end if;
  select t.*, p.pj into v_t
    from public.project_tasks t join public.projects p on p.id = t.project_id
   where t.project_id = p_project and t.idx = p_idx;
  if v_t.id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  /* งานที่กำลังทำอยู่กดรอข้อมูลได้ — รวมงานที่ถูกตีกลับให้แก้ (revise) ด้วย (PRJ-P24) */
  if v_t.status not in ('todo', 'doing', 'revise') then
    return jsonb_build_object('ok', false, 'reason', 'not_open');
  end if;
  select e.emp_no into v_me
    from public.user_accounts a join public.employees e on e.id = a.employee_id
   where a.user_id = auth.uid();
  /* ผู้จัดการโครงการกดแทนได้ คนนอกทีมของใบนั้นกดไม่ได้ */
  if not (v_me = any (v_t.whos) or public.has_role('pm') or public.has_role('gm')) then
    return jsonb_build_object('ok', false, 'reason', 'not_mine');
  end if;
  /* ด่านของรอบที่ 124/130 ยอมให้พนักงานเปลี่ยนได้แค่สถานะ "ส่งงาน"
     การกดรอข้อมูลเป็นงานของระบบ (ตรวจสิทธิ์ในฟังก์ชันนี้แล้ว) จึงยกธงให้ด่านนั้นปล่อยผ่าน */
  perform set_config('maz.task_review', '1', true);
  update public.project_tasks
     set waiting_on = jsonb_build_object(
           'kind', p_kind,
           'note', coalesce(trim(p_note), ''),
           'since', to_char((now() at time zone 'Asia/Bangkok'), 'YYYY-MM-DD HH24:MI'),
           'by', coalesce(v_me, ''))
   where id = v_t.id;
  perform set_config('maz.task_review', '', true);
  return jsonb_build_object('ok', true);
end $$;

grant execute on function public.task_wait_set(uuid, int, text, text) to authenticated;

notify pgrst, 'reload schema';
