/* ═══════════════════════════════════════════════════════════════════
   รอบที่ 182 · อัตราในตั้งค่าระบบต้องอยู่ในช่วงที่เป็นไปได้

   ไล่ยิงเคสขอบใส่ค่าตั้งค่า (1 ธ.ค. 2569) ฐานข้อมูลยังรับค่าอย่าง
   ประกันสังคม 95% หรือ VAT ติดลบ ค่าพวกนี้ไหลไปทุกสลิปและทุกใบกำกับภาษีทันที
   พิมพ์ 95 แทน 9.5 ครั้งเดียว เงินเดือนทั้งบริษัทเพี้ยนทั้งรอบ

   กันเฉพาะช่วงที่เป็นไปไม่ได้จริง ๆ ไม่ไปกำหนดนโยบายแทนฝ่ายบุคคล
     VAT 0–30 · ประกันสังคม 0–20 · ค่าปรับมาสายต่อนาที 0–1000
     อัตราโอที 0–10 เท่า · วันทำงานต่อเดือน 1–31
   ═══════════════════════════════════════════════════════════════════ */

alter table public.system_settings drop constraint if exists settings_rates_sane;
alter table public.system_settings add constraint settings_rates_sane check (
  coalesce((data -> 'rates' ->> 'vat')::numeric, 7) between 0 and 30
  and coalesce((data -> 'rates' ->> 'socialSecurity')::numeric, 5) between 0 and 20
  and coalesce((data -> 'rates' ->> 'wht')::numeric, 3) between 0 and 100
  and coalesce((data -> 'rates' ->> 'latePerMinute')::numeric, 0) between 0 and 1000
  and coalesce((data -> 'rates' ->> 'otAfterWork')::numeric, 1.5) between 0 and 10
  and coalesce((data -> 'rates' ->> 'otHoliday')::numeric, 2) between 0 and 10
  and coalesce((data -> 'rates' ->> 'otPublic')::numeric, 3) between 0 and 10
  and coalesce((data -> 'rates' ->> 'workDaysPerMonth')::numeric, 22) between 1 and 31
);
