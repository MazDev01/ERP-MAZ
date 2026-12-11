-- ─── leave_over_in เป็นของภายใน (รอบที่ 302 · #46) ───────────────────
/*
 * เป็น security definer ไม่เช็คผู้เรียก แต่เปิดให้ authenticated — พนักงานทุกคนจึงเห็นวันลา
 * เกินสิทธิ์ของทุกคนได้ ทั้งที่อ่านตาราง leave_requests ของคนอื่นไม่ได้
 *
 * ผู้ใช้จริงมีตัวเดียวคือ payroll_lines (security definer เจ้าของเดียวกัน) จึงปิดได้ตรง ๆ
 * ตัวเลขผิดตามที่ตั๋วรายงาน รอบที่ 300 แก้ไปแล้ว (ใช้ leave_quota_base)
 * รายชื่อนี้ต้องอยู่ใน SERVER_ONLY ของ tools/grants-test.mjs ด้วย
 */
revoke all on function public.leave_over_in(date, date) from public, anon, authenticated;

notify pgrst, 'reload schema';
