#!/usr/bin/env node
/*
 * เตรียมข้อมูลสำหรับซ้อมข้ามปี (รอบที่ 300 ข้อ 2) — รันก่อนจะเลื่อนนาฬิกาในคอนเทนเนอร์
 *
 *   node tools/qa/r300/newyear-prep.mjs --url <ที่อยู่ฐานข้อมูลใน Docker พอร์ต 55436>
 */
import postgres from "postgres";
const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const URL_IN = arg("--url") || process.env.DB_URL;
if (!URL_IN || /supabase\.co|pooler\.supabase/.test(URL_IN)) { console.error("ฐานข้อมูลทดสอบเท่านั้น"); process.exit(2); }
const sql = postgres(URL_IN, { max: 1, prepare: false, onnotice: () => {} });

const A = "00000000-0000-4000-9000-000000000009";
const U_A = "00000000-0000-4000-8000-000000000009";
const U_HR = "00000000-0000-4000-8000-000000000002";

/* วันหยุดในตาราง ต้องตรงกับค่าตั้งค่า (หน้าตั้งค่าในเว็บทำให้ตรงกันตอนบันทึก) */
await sql`insert into public.holidays (on_date, name)
          select k::date, v from jsonb_each_text((select data->'holidays' from public.system_settings)) t(k,v)
          on conflict (on_date) do update set name = excluded.name`;

await sql`delete from public.salary_steps where employee_id = ${A}`;
await sql`insert into public.salary_steps (employee_id, effective, position, salary, created_by)
          values (${A}, '2026-01-01', 'website', 30000, ${U_HR})`;

/* เลขเอกสารของปี 2569 ที่ใช้ไปแล้ว — ปีใหม่ต้องไม่ชนกับพวกนี้ */
await sql`insert into public.doc_counters (prefix, year_be, last_no) values
  ('LV', 2569, 37), ('OT', 2569, 12), ('EX', 2569, 5), ('INV', 2569, 120), ('RCP', 2569, 118), ('DL', 2569, 44)
  on conflict (prefix, year_be) do update set last_no = excluded.last_no`;

/* ใบลาคร่อมปี 30 ธ.ค. 2569 – 2 ม.ค. 2570 */
await sql`delete from public.leave_requests where employee_id = ${A} and from_date >= '2026-12-01'`;
const r = await sql`insert into public.leave_requests
  (employee_id, leave_type, from_date, to_date, days, reason, status, approver_role, created_by)
  values (${A}, 'ลาพักร้อน', '2026-12-30', '2027-01-02', 4, 'ลาข้ามปี', 'pending', 'gm', ${U_A})
  returning no, approver_role`;
console.log("ใบลาคร่อมปี", JSON.stringify(r[0]));

const q = await sql`select public.leave_quota(${A}, 'ลาพักร้อน', 2569) q69, public.leave_quota(${A}, 'ลาพักร้อน', 2570) q70`;
console.log("สิทธิ์ลาพักร้อน 2569 / 2570 (ก่อนเลื่อนนาฬิกา):", JSON.stringify(q[0]));
console.log("ตัวนับเลขเอกสารตอนนี้:", JSON.stringify(await sql`select prefix, year_be, last_no from public.doc_counters order by prefix, year_be`));
await sql.end();
