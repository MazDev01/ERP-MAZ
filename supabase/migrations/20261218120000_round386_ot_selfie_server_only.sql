/*
 * ถอนสิทธิ์ฟังก์ชันคุมคิวเซลฟี่ OT ออกจาก authenticated (รอบที่ 386)
 *
 * พบตอนไล่หาช่องโหว่ทั้งระบบ: ฟังก์ชัน "ฝั่งเซิร์ฟเวอร์ล้วน" ของระบบกันโกงเซลฟี่ OT
 * ถูกเปิด EXECUTE ให้ authenticated ไว้โดยไม่ตั้งใจ ทั้งที่แอปเรียกจากเซิร์ฟเวอร์เท่านั้น
 *   - pg_cron เรียก ot_selfie_tick() ทุกนาที (แล้ว tick เรียก ot_selfie_plan ภายใน)
 *   - /api/push/hook เรียกด้วย service_role (ot_selfie_claim, ot_selfie_due)
 *   - ot_extend / ot_end_early (ตรวจเจ้าของแล้ว) เรียก ot_adjust_prompt ภายใน
 *
 * เพราะฟังก์ชันพวกนี้ไม่มีด่านตรวจเจ้าของ (ไม่เคยตั้งใจให้ client เรียก) ผู้ใช้ที่ล็อกอิน
 * จึงยิง RPC ตรงด้วยกุญแจ anon สาธารณะไปป่วนของคนอื่นได้ (พิสูจน์แล้ว):
 *   - ot_adjust_prompt / ot_selfie_plan → ยัดคิวถ่ายเซลฟี่ลงใบ OT ของเพื่อน
 *   - ot_selfie_miss_sweep(เวลาอนาคต)   → ทำให้คิวที่ยังไม่ถึงกำหนดของเพื่อนกลายเป็น "พลาด"
 *   - ot_selfie_due(เวลาใด ๆ)           → อ่าน prompt_id/employee_id ของคิวที่ค้างทั้งองค์กร
 *   - ot_selfie_claim / ot_selfie_tick  → แทรกแซงคิวเตือน/วนรอบของระบบ
 *
 * แก้แบบรัดกุมสุด: ถอน EXECUTE ออกจาก public, anon, authenticated — คงไว้ที่ service_role
 * ตัวเรียกภายใน (SECURITY DEFINER อื่น ๆ และ pg_cron) รันในสิทธิ์เจ้าของ ไม่พึ่ง grant นี้
 * จึงไม่กระทบฟลว์อนุมัติ/วางคิว/เตือน/ต่อเวลา-จบก่อนเวลาเลย
 *
 * ฟังก์ชันที่ client เรียกโดยชอบยังคงสิทธิ์เดิม และตรวจเจ้าของครบอยู่แล้ว (not_yours):
 *   ot_selfie_submit · ot_selfie_miss_reason · ot_selfie_mine · ot_selfie_review
 *   ot_extend · ot_end_early · ot_consent_accept · ot_selfie_cfg
 */

revoke execute on function public.ot_selfie_tick()                         from public, anon, authenticated;
revoke execute on function public.ot_selfie_plan(uuid)                     from public, anon, authenticated;
revoke execute on function public.ot_adjust_prompt(uuid)                   from public, anon, authenticated;
revoke execute on function public.ot_selfie_claim(uuid)                    from public, anon, authenticated;
revoke execute on function public.ot_selfie_due(timestamp with time zone)  from public, anon, authenticated;
revoke execute on function public.ot_selfie_miss_sweep(timestamp with time zone) from public, anon, authenticated;

/* ย้ำสิทธิ์ให้ service_role (ฝั่งเซิร์ฟเวอร์) เรียกได้ตามเดิม */
grant execute on function public.ot_selfie_tick()                         to service_role;
grant execute on function public.ot_selfie_plan(uuid)                     to service_role;
grant execute on function public.ot_adjust_prompt(uuid)                   to service_role;
grant execute on function public.ot_selfie_claim(uuid)                    to service_role;
grant execute on function public.ot_selfie_due(timestamp with time zone)  to service_role;
grant execute on function public.ot_selfie_miss_sweep(timestamp with time zone) to service_role;

notify pgrst, 'reload schema';
