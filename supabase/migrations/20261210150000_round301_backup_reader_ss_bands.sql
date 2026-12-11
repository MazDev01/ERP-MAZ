-- ─── บัญชีงานสำรองต้องอ่าน ss_wage_bands ได้ ─────────────────────
/*
 * รอบที่ 301 — ss_wage_bands เข้าชุดสำรองแล้ว (src/lib/backup-tables.json)
 *
 * รอบที่ 283 ให้สิทธิ์อ่านแก่บัญชี backup_reader ด้วยรายชื่อตารางที่เขียนไว้ตรง ๆ
 * ตารางที่เข้าชุดสำรองทีหลังจึงอ่านไม่ได้ (42501) และงานสำรองรายวันจะล้มทั้งรอบ
 * ไม่ใช่ขาดแค่ตารางเดียว — /api/backup ถือว่าอ่านไม่ครบ = ไม่ส่งไฟล์ออกไปเลย (R3-01)
 *
 * ค่าในตารางนี้เป็นเพดานประกันสังคมตามช่วงปี ไม่ใช่ความลับของใคร
 * อ่านได้อย่างเดียวเหมือนตารางอื่นในชุดสำรอง เขียนไม่ได้
 *
 * เพิ่มตารางเข้าชุดสำรองครั้งต่อไปต้องมา grant ที่นี่ด้วย
 * tools/ci/backup-reader-test.mjs เป็นด่านที่จับให้ (รอบนี้มันจับได้จริง)
 */
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'backup_reader') then
    raise notice 'ยังไม่มีบัญชี backup_reader — ข้ามขั้นให้สิทธิ์';
    return;
  end if;
  if exists (select 1 from pg_tables where schemaname = 'public' and tablename = 'ss_wage_bands') then
    execute 'grant select on public.ss_wage_bands to backup_reader';
  end if;
end $$;
