#!/usr/bin/env node
/*
 * เงินเดือนครบวงจรหนึ่งเดือน 3 คน แล้วคำนวณมือเทียบทุกบรรทัด (รอบที่ 300 ข้อ 3)
 *
 *   node tools/qa/r300/payroll-cycle.mjs --url <ที่อยู่ฐานข้อมูลใน Docker พอร์ต 55435>
 *
 * ใช้กับฐานข้อมูลใน Docker เท่านั้น — สคริปต์ปฏิเสธที่อยู่บนคลาวด์
 * ค่าที่คาดหวังคิดจากกฎ (เงินเดือน ÷ 22, ประกันสังคม 5% เพดานตามปี, โอที ×1.5)
 * ไม่ได้อ่านจากผลลัพธ์ของระบบ
 */
import postgres from "postgres";

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const URL_IN = arg("--url") || process.env.DB_URL;
if (!URL_IN || /supabase\.co|pooler\.supabase/.test(URL_IN)) {
  console.error("ต้องเป็นฐานข้อมูลทดสอบในเครื่อง — ห้ามชี้ไปที่ระบบจริง");
  process.exit(2);
}
const sql = postgres(URL_IN, { max: 1, prepare: false, onnotice: () => {} });

let failed = 0;
const check = (name, got, want) => {
  const ok = String(got) === String(want);
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(46)} ได้ ${String(got).padStart(12)}  ต้องได้ ${want}`);
};

const MONTH = "2026-10";
const C_FROM = "2026-09-26", C_TO = "2026-10-25";
const A = "00000000-0000-4000-9000-000000000009"; // รายเดือน ปกติ
const B = "00000000-0000-4000-9000-000000000008"; // รายเดือน โอที + มาสาย
const C = "00000000-0000-4000-9000-000000000010"; // ทดลองงาน จ่ายรายวัน + ลาไม่รับค่าจ้าง
const U_HR = "00000000-0000-4000-8000-000000000002";
const U_CEO = "00000000-0000-4000-8000-0000000000ce";
const U_A = "00000000-0000-4000-8000-000000000009";
const U_B = "00000000-0000-4000-8000-000000000008";
const U_C = "00000000-0000-4000-8000-000000000010";
const U_GM = "00000000-0000-4000-8000-000000000001";

/* ── วันทำการของรอบ คิดเองจากปฏิทิน ไม่ถามฐานข้อมูล ── */
const HOLIDAYS = new Set(["2026-10-13", "2026-10-23"]); // นวมินทรมหาราช · ปิยมหาราช
const workdays = [];
for (let d = new Date(C_FROM + "T00:00:00Z"); d <= new Date(C_TO + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + 1)) {
  const iso = d.toISOString().slice(0, 10);
  const dow = d.getUTCDay();
  if (dow !== 0 && dow !== 6 && !HOLIDAYS.has(iso)) workdays.push(iso);
}

async function asUser(userId, stmt, args = []) {
  try {
    let out = "ทำได้";
    await sql.begin(async (tx) => {
      await tx.unsafe(`set local role authenticated`);
      await tx.unsafe(`select set_config('request.jwt.claims', '{"sub":"${userId}","role":"authenticated"}', true)`);
      const r = await tx.unsafe(stmt, args);
      if (r.length && r[0]) out = JSON.stringify(Object.values(r[0])[0]);
      else if (r.command && r.command !== "SELECT") out = r.count > 0 ? `แก้ได้จริง ${r.count} แถว` : "ไม่มีแถวให้แก้ (นโยบายกรองออก)";
    });
    return out;
  } catch (e) {
    return "ถูกกัน:" + (e.code ?? "-") + (e.message ? " " + e.message.slice(0, 140) : "");
  }
}

/* ตารางวันหยุดต้องตรงกับค่าตั้งค่า — หน้าตั้งค่าในเว็บทำให้ตรงกันตอนบันทึก (syncHolidays) */
await sql`insert into public.holidays (on_date, name)
          select k::date, v from jsonb_each_text((select data->'holidays' from public.system_settings)) t(k,v)
          on conflict (on_date) do update set name = excluded.name`;

console.log(`รอบ ${C_FROM} – ${C_TO} · วันทำการที่คิดเอง ${workdays.length} วัน`);
const dbWd = (await sql`select count(*)::int n from public.workdays_in(${C_FROM}::date, ${C_TO}::date)`)[0].n;
check("วันทำการในรอบ (ระบบ vs ปฏิทินที่คิดเอง)", dbWd, workdays.length);

/* ───────────────────── เตรียมข้อมูล ───────────────────── */
await sql`delete from public.payslip_lines where month = ${MONTH}`;
await sql`delete from public.payslips where month = ${MONTH}`;
await sql`delete from public.payruns where month = ${MONTH}`;
await sql`delete from public.pay_approvals where month = ${MONTH}`;
await sql`delete from public.pay_periods where month = ${MONTH}`;
await sql`delete from public.punches where work_date between ${C_FROM}::date and ${C_TO}::date`;
await sql`delete from public.ot_requests where work_date between ${C_FROM}::date and ${C_TO}::date`;
await sql`delete from public.leave_requests where from_date between ${C_FROM}::date and ${C_TO}::date`;
await sql`delete from public.salary_steps where employee_id in (${A}, ${B}, ${C})`;
await sql`update public.employees set emp_type = 'full'   where id in (${A}, ${B})`;
await sql`update public.employees set emp_type = 'probat' where id = ${C}`;
await sql`insert into public.salary_steps (employee_id, effective, position, salary, created_by) values
  (${A}, '2026-01-01', 'website', 20000, ${U_HR}),
  (${B}, '2026-01-01', 'graphic', 18000, ${U_HR}),
  (${C}, '2026-01-01', 'website', 15000, ${U_HR})`;

/* ตอกบัตร — A และ B มาทุกวันทำการ, C มา 15 วัน */
const mk = (emp, iso, hh, mm, type) =>
  sql`insert into public.punches (employee_id, type, at, work_date, lat, lng, acc, geo_status, note, created_by)
      values (${emp}, ${type}, ((${iso}::date + make_interval(hours => ${hh}, mins => ${mm})) at time zone 'Asia/Bangkok'),
              ${iso}::date, 18.7515551, 99.0151536, 10, 'inside', '', ${emp === A ? U_A : emp === B ? U_B : U_C})`;

const LATE_DAY = workdays[3];      // B เข้าสาย 30 นาทีวันนี้
const OT_DAY = workdays[5];        // B ทำโอที 3 ชั่วโมงวันนี้ (วันทำการ ×1.5)
const LEAVE_DAY = workdays[10];    // C ลาไม่รับค่าจ้างวันนี้
const C_DAYS = workdays.filter((d) => d !== LEAVE_DAY).slice(0, 15);

for (const d of workdays) {
  await mk(A, d, 9, 0, "in"); await mk(A, d, 18, 0, "out");
  await mk(B, d, 9, d === LATE_DAY ? 30 : 0, "in"); await mk(B, d, d === OT_DAY ? 22 : 18, 0, "out");
}
for (const d of C_DAYS) { await mk(C, d, 9, 0, "in"); await mk(C, d, 18, 0, "out"); }

/* ใบโอทีของ B — 19:00–22:00 = 3 ชั่วโมง */
await sql`insert into public.ot_requests (employee_id, work_date, start_min, end_min, hours, reason, status, approver_role, created_by)
          values (${B}, ${OT_DAY}::date, 1140, 1320, 3, 'ปิดงานลูกค้า', 'pending', 'hr', ${U_B})`;
/* ใบลาไม่รับค่าจ้างของ C — 1 วัน */
await sql`insert into public.leave_requests (employee_id, leave_type, from_date, to_date, days, reason, status, approver_role, created_by)
          values (${C}, 'ลาไม่รับค่าจ้าง', ${LEAVE_DAY}::date, ${LEAVE_DAY}::date, 1, 'เรื่องส่วนตัว', 'pending', 'hr', ${U_C})`;

const otId = (await sql`select id from public.ot_requests where employee_id = ${B}`)[0].id;
const lvId = (await sql`select id from public.leave_requests where employee_id = ${C}`)[0].id;

console.log("\n── อนุมัติโอทีและใบลา ──");
const BY_ROLE = { hr: U_HR, ceo: U_CEO, gm: U_GM };
const otRoute = (await sql`select approver_role r from public.ot_requests where id = ${otId}`)[0].r;
const lvRoute = (await sql`select approver_role r from public.leave_requests where id = ${lvId}`)[0].r;
check("ผู้ที่ไม่ใช่สายอนุมัติตัดสินใบโอทีไม่ได้", (await asUser(BY_ROLE[otRoute] === U_HR ? U_GM : U_HR, `select public.decide_request('ot', '${otId}', true, '', 3) r`)).slice(0, 36), '{"ok":false,"reason":"not_approver"}');
check(`สายอนุมัติ (${otRoute}) อนุมัติใบโอที`, await asUser(BY_ROLE[otRoute], `select public.decide_request('ot', '${otId}', true, '', 3) r`), '{"ok":true}');
check(`สายอนุมัติ (${lvRoute}) อนุมัติใบลา`, await asUser(BY_ROLE[lvRoute], `select public.decide_request('leave', '${lvId}', true, '') r`), '{"ok":true}');
check("พนักงานอนุมัติใบของตัวเองไม่ได้", (await asUser(U_C, `select public.decide_request('leave', '${lvId}', true, '') r`)).slice(0, 12), '{"ok":false,');

/* ───────────────────── คำนวณมือ ───────────────────── */
const r2 = (x) => Math.round((x + Number.EPSILON) * 100) / 100;
const SS_RATE = 0.05, SS_FLOOR = 1650, SS_CEIL = 17500, DPM = 22, HPD = 8;
const ssOf = (base) => (base > 0 ? r2(Math.min(Math.max(base, SS_FLOOR), SS_CEIL) * SS_RATE) : 0);

const want = {};
// A: อยู่เต็มรอบ → ฐาน = เงินเดือนเต็ม
want[A] = { base: 20000, ot: 0, late_min: 0, late: 0, ss: ssOf(20000), gross: 20000 };
want[A].net = r2(want[A].gross - want[A].ss);
// B: ฐานเต็ม + โอที 3 ชม ×1.5 × (18000/30/8) + มาสาย 30 นาที × (18000/22/8/60)
{
  const base = 18000, dayRate = r2(base / DPM), perHour = base / 30 / HPD;
  const ot = r2(3 * 1.5 * perHour);
  const late = r2(30 * (dayRate / HPD / 60));
  const gross = r2(base + ot);
  want[B] = { base, ot, late_min: 30, late, ss: ssOf(base), gross, net: r2(gross - ssOf(base) - late) };
}
// C: ทดลองงาน จ่ายรายวัน → (15000/22) × วันที่มาตอกบัตรจริง · ลาไม่รับค่าจ้างไม่หักซ้ำ
{
  const dayRate = r2(15000 / DPM), base = r2(dayRate * C_DAYS.length);
  want[C] = { base, ot: 0, late_min: 0, late: 0, ss: ssOf(base), gross: base, net: r2(base - ssOf(base)), unpaid: 0 };
}

console.log("\n── คิดเงินเดือน แล้วเทียบมือทุกบรรทัด ──");
/* คิดเงินเดือนต้องทำในฐานะฝ่ายบุคคล — บทบาทอื่นเห็นแต่ของตัวเอง */
async function hrQuery(stmt) {
  let rows = [];
  await sql.begin(async (tx) => {
    await tx.unsafe(`set local role authenticated`);
    await tx.unsafe(`select set_config('request.jwt.claims', '{"sub":"${U_HR}","role":"authenticated"}', true)`);
    rows = await tx.unsafe(stmt);
  });
  return rows;
}
const lines = await hrQuery(`select * from public.payroll_lines('${MONTH}')`);
const byId = Object.fromEntries(lines.map((l) => [l.employee_id, l]));
for (const [id, label] of [[A, "A รายเดือนปกติ"], [B, "B โอที+มาสาย"], [C, "C ทดลองงาน+ลาไม่รับค่าจ้าง"]]) {
  const got = byId[id];
  if (!got) { console.log(`ไม่ผ่าน ${label} — ไม่มีบรรทัดในผลคิดเงินเดือน`); failed += 1; continue; }
  console.log(`  ${label} (${got.emp_no} · กลุ่ม ${got.pay_group})`);
  for (const k of Object.keys(want[id])) check(`    ${k}`, Number(got[k]), want[id][k]);
}

/* ───────────────────── ปิดรอบ → CEO → สลิป ───────────────────── */
console.log("\n── ปิดรอบเวลา → ส่งให้ CEO → ปิดเงินเดือน → สลิป ──");
const groups = [...new Set(lines.map((l) => l.pay_group))];
for (const g of groups) {
  const tot = (await hrQuery(`select * from public.payroll_total('${MONTH}', '${g}')`))[0];
  check(`ปิดรอบเวลากลุ่ม ${g}`, await asUser(U_HR, `select public.close_period('${MONTH}','${g}','{}'::jsonb) r`), '{"ok":true}');
  check(`ส่งยอดผิดให้ CEO ไม่ได้ (${g})`, /sum_mismatch/.test(await asUser(U_HR, `select public.send_payroll('${MONTH}','${g}', ${tot.people}, 1, ${tot.ss}) r`)), true);
  check(`ส่งยอดถูกให้ CEO (${g})`, await asUser(U_HR, `select public.send_payroll('${MONTH}','${g}', ${tot.people}, ${tot.net}, ${tot.ss}) r`), '{"ok":true}');
  check(`ฝ่ายบุคคลอนุมัติแทน CEO ไม่ได้ (${g})`, /not_ceo/.test(await asUser(U_HR, `select public.decide_payroll('${MONTH}','${g}', true) r`)), true);
  check(`CEO อนุมัติ (${g})`, await asUser(U_CEO, `select public.decide_payroll('${MONTH}','${g}', true) r`), '{"ok":true}');
  const rows = await hrQuery(`select employee_id, net from public.payroll_lines('${MONTH}') where pay_group = '${g}'`);
  const payload = JSON.stringify(rows.map((r) => ({ employee_id: r.employee_id, net: Number(r.net), line: {} })));
  check(`ปิดเงินเดือนโดยส่งบรรทัดไม่ครบไม่ได้ (${g})`, /lines_incomplete/.test(await asUser(U_HR, `select public.close_payrun('${MONTH}','${g}', '{"net":${tot.net}}'::jsonb, '[]'::jsonb) r`)), true);
  {
    const q = "select public.close_payrun('" + MONTH + "','" + g + "', '{\"net\":" + tot.net + "}'::jsonb, " +
      payload.replace(/'/g, "''").replace(/^/, "'") + "'::jsonb) r";
    const r = await asUser(U_HR, q);
    check(`ปิดเงินเดือน (${g})`, /"ok":true/.test(r) ? "ปิดได้" : r, "ปิดได้");
  }
  check(`เผยแพร่สลิป (${g})`, await asUser(U_HR, `select public.publish_slips('${MONTH}','${g}') r`), '{"ok":true}');
}

/* สลิปต้องตรงกับที่คิดไว้ */
const slips = await sql`select employee_id, net from public.payslip_lines where month = ${MONTH}`;
for (const [id, label] of [[A, "A"], [B, "B"], [C, "C"]]) {
  const s = slips.find((x) => x.employee_id === id);
  check(`สลิป ${label} ยอดสุทธิ`, s ? Number(s.net) : "ไม่มีสลิป", want[id].net);
}

/* ───────────────────── ปิดแล้วห้ามแก้ย้อนหลัง ───────────────────── */
console.log("\n── ปิดรอบแล้วแก้ย้อนหลัง ต้องถูกปฏิเสธที่ฐานข้อมูล ──");
const lockedUntil = (await sql`select public.payroll_locked_until() d`)[0].d;
console.log(`  ล็อกถึง ${String(lockedUntil).slice(0, 10)}`);
const pid = (await sql`select id from public.punches where employee_id = ${A} and work_date = ${workdays[2]}::date and type = 'in'`)[0].id;
const cases = [
  ["ฝ่ายบุคคล ลบตอกบัตรในรอบที่ปิดแล้ว", U_HR, `select public.hr_remove_punch('${pid}', 'ทดสอบ') r`],
  ["ฝ่ายบุคคล เพิ่มตอกบัตรย้อนหลังในรอบที่ปิดแล้ว", U_HR, `select public.hr_add_punch('${A}', 'in', '${workdays[2]} 08:00+07', 'ทดสอบ') r`],
  ["ฝ่ายบุคคล ใส่เวลาตอกบัตรย้อนหลัง", U_HR, `select public.hr_fill_punch('${A}', 'out', '${workdays[2]}'::date, '19:00', 'ทดสอบ') r`],
  ["ฝ่ายบุคคล บันทึกใบลาย้อนหลัง", U_HR, `select public.hr_record_leave('${A}', 'ลากิจ', '${workdays[2]}'::date, '${workdays[2]}'::date, 1, 'ทดสอบ') r`],
  ["พนักงาน แก้เวลาตอกบัตรของตัวเองตรง ๆ", U_A, `update public.punches set at = at - interval '1 hour' where id = '${pid}'`],
  ["พนักงาน ลบตอกบัตรของตัวเองตรง ๆ", U_A, `delete from public.punches where id = '${pid}'`],
  ["พนักงาน แก้ใบลาที่อนุมัติแล้ว", U_C, `update public.leave_requests set days = 0 where id = '${lvId}'`],
  ["พนักงาน แก้ใบโอทีที่อนุมัติแล้ว", U_B, `update public.ot_requests set hours = 8, approved_hours = 8 where id = '${otId}'`],
  ["ฝ่ายบุคคล แก้ใบโอทีที่อนุมัติแล้วตรง ๆ", U_HR, `update public.ot_requests set approved_hours = 8 where id = '${otId}'`],
  ["ฝ่ายบุคคล แก้ใบลาที่อนุมัติแล้วตรง ๆ", U_HR, `update public.leave_requests set days = 5 where id = '${lvId}'`],
  ["GM แก้ใบโอทีของคนอื่น", U_GM, `update public.ot_requests set approved_hours = 8 where id = '${otId}'`],
  ["CEO แก้ตอกบัตรย้อนหลัง", U_CEO, `update public.punches set at = at + interval '1 hour' where id = '${pid}'`],
  ["ฝ่ายบุคคล เปิดรอบที่ปิดแล้วใหม่", U_HR, `update public.pay_periods set closed = false where month = '${MONTH}'`],
  ["ฝ่ายบุคคล แก้บรรทัดสลิปที่ออกแล้ว", U_HR, `update public.payslip_lines set net = 1 where month = '${MONTH}'`],
];
for (const [name, who, stmt] of cases) {
  const r = await asUser(who, stmt);
  const blocked = r.startsWith("ถูกกัน") || r.startsWith("ไม่มีแถวให้แก้") || /"ok": *false|ok":false/.test(r);
  if (!blocked) failed += 1;
  console.log(`${blocked ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(46)} ${r.slice(0, 60)}`);
}

/* ยอดต้องไม่ขยับหลังจากพยายามแก้ */
const after = await hrQuery(`select employee_id, net from public.payroll_lines('${MONTH}')`);
for (const [id, label] of [[A, "A"], [B, "B"], [C, "C"]]) {
  const n = after.find((x) => x.employee_id === id);
  check(`ยอดสุทธิ ${label} หลังพยายามแก้ย้อนหลัง`, n ? Number(n.net) : "-", want[id].net);
}

console.log(failed === 0 ? "\nครบทุกข้อ" : `\nไม่ผ่าน ${failed} ข้อ`);
await sql.end();
process.exit(failed === 0 ? 0 : 1);
