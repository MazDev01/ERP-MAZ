/* ═══════════════════════════════════════════════════════════════════
   รอบที่ 356 · ผู้อนุมัติเปิดดูเซลฟี่โอที — เฟส 3 (ฝั่งผู้อนุมัติ)

   เซลฟี่และคิวสุ่มเป็นของเจ้าของใบ (RLS อ่านได้เฉพาะเจ้าของ) ผู้อนุมัติจึง
   ต้องผ่านฟังก์ชันที่ตรวจสิทธิ์ก่อน — เหมือน backup_auth_users (รอบ 283)

     ot_selfie_review(p_ot) — คืนคิวทั้งรอบ (รูปแรก + สุ่ม) พร้อมสถานะและรูป
       เรียกได้เฉพาะผู้ถือบทบาทผู้อนุมัติของใบนั้น · ผู้บริหาร (ceo) · ฝ่ายบุคคล

   รูปโปรไฟล์ (เทียบหน้า): เพิ่ม policy ให้ผู้อนุมัติเปิดรูป avatars ของเจ้าของ
   ใบที่ตัวเองมีสิทธิ์อนุมัติได้ — จำกัดเฉพาะหน้าที่อนุมัติ ไม่ใช่เปิดทั้งถัง
   ═══════════════════════════════════════════════════════════════════ */

begin;

-- ─── คิว + รูปของใบโอทีหนึ่ง (ตรวจสิทธิ์ผู้อนุมัติ) ────────────────
create or replace function public.ot_selfie_review(p_ot uuid)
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
  photo_path  text)
language plpgsql stable security definer set search_path = '' as $function$
declare v_ot public.ot_requests;
begin
  select * into v_ot from public.ot_requests where id = p_ot;
  if v_ot.id is null then return; end if;
  /* เฉพาะผู้ถือบทบาทผู้อนุมัติของใบนี้ · ผู้บริหาร · ฝ่ายบุคคล */
  if not (public.has_role(v_ot.approver_role) or public.has_role('ceo') or public.has_role('hr')) then
    return;
  end if;

  return query
    select pr.seq, pr.kind, pr.due_at, pr.deadline_at, pr.status,
           s.taken_at, s.dist_m, s.geo_status, s.device, s.reference,
           s.flagged, s.flag_reason, s.image_path,
           (select e.photo_path from public.employees e where e.id = v_ot.employee_id)
      from public.ot_selfie_prompts pr
      left join public.ot_selfie_shots s on s.prompt_id = pr.id
     where pr.ot_id = p_ot
     order by pr.seq;
end $function$;

grant execute on function public.ot_selfie_review(uuid) to authenticated;

comment on function public.ot_selfie_review(uuid) is
  'คิว+รูปเซลฟี่ของใบโอที สำหรับผู้อนุมัติ/ผู้บริหาร/ฝ่ายบุคคล (รอบที่ 356)';

-- ─── ผู้อนุมัติเปิดรูปโปรไฟล์ของเจ้าของใบที่ตัวเองอนุมัติได้ (เทียบหน้า) ─
drop policy if exists avatars_read_ot_approver on storage.objects;
create policy avatars_read_ot_approver on storage.objects for select to authenticated
  using (
    bucket_id = 'avatars'
    and exists (
      select 1 from public.ot_requests o
       where o.employee_id::text = (storage.foldername(name))[1]
         and (public.has_role(o.approver_role) or public.has_role('ceo'))
    )
  );

commit;
