-- รอบที่ 393 — เคาะข้อ decide ของ bug tracker ฝั่งก่อนการขาย
--
-- PRS-P03 (เจ้าของเลือก ข): ให้คำขอ SA ส่งข้อเสนอได้เหมือน BD
--   ตอนนี้ SA เป็นคนเขียนข้อเสนอให้ลูกค้าอยู่แล้ว ถ้าปิดด่านไว้ งานจริงจะติด
--   จึงถอด trigger ที่รับรอบข้อเสนอเฉพาะคำขอ BD (proposal_bd_only)
--
-- PRS-P18 (เจ้าของเลือก ก): ปิดช่องคุยทั้งสองฝั่งเมื่อคำขอปิด
--   ประวัติยังอ่านได้ มีเรื่องใหม่ให้เปิดคำขอใหม่ · ฐานข้อมูลปฏิเสธข้อความใหม่ของคำขอที่ปิดแล้ว

begin;

-- ── PRS-P03 ─────────────────────────────────────────────
drop trigger if exists presales_rounds_bd_only on public.presales_rounds;
drop function if exists public.proposal_bd_only();

-- ── PRS-P18 ─────────────────────────────────────────────
drop policy if exists presales_notes_write on public.presales_notes;
create policy presales_notes_write on public.presales_notes
  for insert to authenticated
  with check (
    (public.can_edit_sales() or public.has_role('ps') or public.has_role('pm'))
    and exists (
      select 1 from public.presales_requests r
       where r.id = request_id and r.status <> 'ปิดคำขอ'
    )
  );

notify pgrst, 'reload schema';

commit;
