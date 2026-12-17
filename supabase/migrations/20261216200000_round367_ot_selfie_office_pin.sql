/* ═══════════════════════════════════════════════════════════════════
   รอบที่ 367 · ปักหมุดจุดบริษัทในหน้าตรวจเซลฟี่ (เฉพาะงานแบบ office)

   ผู้อนุมัติอยากเห็นว่าเซลฟี่ของงาน "ออฟฟิศ" อยู่ในจุดบริษัทไหม — เพิ่มพิกัด
   จุดบริษัท (work_areas ที่ active) ในผลลัพธ์ ot_selfie_review เพื่อวาดแผนที่หมุด

   เปิดเฉพาะ place = 'office' เท่านั้น · งาน home/site ไม่ส่งพิกัด
   เพราะหมุดของบ้าน/หน้างานคือตำแหน่งจริงของพนักงาน = ข้อมูลส่วนตัว
   (เจ้าของเลือกแนวทาง A — ปักหมุดเฉพาะจุดบริษัทที่ประกาศไว้)

   เปลี่ยนคอลัมน์ผลลัพธ์ จึงต้อง drop ก่อน create (replace เปลี่ยน OUT ไม่ได้)
   ═══════════════════════════════════════════════════════════════════ */

begin;

drop function if exists public.ot_selfie_review(uuid);

create function public.ot_selfie_review(p_ot uuid)
returns table(
  seq         int,
  kind        text,
  due_at      timestamptz,
  deadline_at timestamptz,
  prompt_status text,
  taken_at    timestamptz,
  dist_m      numeric,
  geo_status  text,
  device      text,
  reference   boolean,
  flagged     boolean,
  flag_reason text,
  image_path  text,
  photo_path  text,
  office_lat      double precision,
  office_lng      double precision,
  office_radius_m int)
language plpgsql stable security definer set search_path = '' as $function$
declare
  v_ot   public.ot_requests;
  v_area public.work_areas;
begin
  select * into v_ot from public.ot_requests where id = p_ot;
  if v_ot.id is null then return; end if;
  /* เฉพาะผู้ถือบทบาทผู้อนุมัติของใบนี้ · ผู้บริหาร · ฝ่ายบุคคล */
  if not (public.has_role(v_ot.approver_role) or public.has_role('ceo') or public.has_role('hr')) then
    return;
  end if;

  /* พิกัดจุดบริษัท เปิดเฉพาะงานแบบ office — ไม่เผยพิกัดบ้าน/หน้างาน (รอบ 367) */
  if v_ot.place = 'office' then
    select * into v_area from public.work_areas where active limit 1;
  end if;

  return query
    select pr.seq, pr.kind, pr.due_at, pr.deadline_at, pr.status,
           s.taken_at, s.dist_m, s.geo_status, s.device, s.reference,
           s.flagged, s.flag_reason, s.image_path,
           (select e.photo_path from public.employees e where e.id = v_ot.employee_id),
           v_area.lat, v_area.lng, v_area.radius_m
      from public.ot_selfie_prompts pr
      left join public.ot_selfie_shots s on s.prompt_id = pr.id
     where pr.ot_id = p_ot
     order by pr.seq;
end $function$;

grant execute on function public.ot_selfie_review(uuid) to authenticated;

comment on function public.ot_selfie_review(uuid) is
  'คิว+รูปเซลฟี่ + พิกัดจุดบริษัท (เฉพาะ office) สำหรับผู้อนุมัติ/ผู้บริหาร/ฝ่ายบุคคล (รอบที่ 367)';

commit;
