#!/usr/bin/env node
/*
 * ข้อ 3 รอบที่ 290 — คิดเงินเดือนด้วยมือตามกฎหมายไทย แล้วเทียบกับที่ระบบคิด
 *
 *   node tools/qa/r290/payroll.mjs --url "$DB_URL"
 *
 * ใช้ของจริงที่ระบบใช้ตอนปิดรอบ คือฟังก์ชัน public.payroll_lines()
 * (หน้าจอกับฐานข้อมูลคิดด้วยสูตรเดียวกันตามที่เจ้าของสั่งไว้ 23 ก.ย. 2569)
 *
 * ทุกอย่างอยู่ในธุรกรรมที่ถอยคืนตอนจบ · ฐานข้อมูลในเครื่องเท่านั้น
 * แสดงสูตรทุกบรรทัด เทียบทีละช่อง
 */
import postgres from "postgres";

const need = (k) => { const v = process.env[k]; if (!v) { console.error(`ต้องตั้ง ${k} ก่อน (ชื่อผู้ใช้ไม่ฝังในสคริปต์)`); process.exit(2); } return v; };

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const url = arg("--url") || process.env.DB_URL;
if (!url) { console.error("ต้องมี --url"); process.exit(2); }
if (!/@(127\.0\.0\.1|localhost)[:/]/.test(url)) { console.error("ฐานข้อมูลในเครื่องเท่านั้น"); process.exit(2); }

const MONTH = arg("--month") || "2026-12";

/*
 * ค่าที่ใช้คิดด้วยมือ "ต้องมาจากกฎหมาย" ไม่ใช่จากค่าที่ระบบตั้งไว้
 * ประกันสังคม (ประกาศกระทรวงแรงงาน) — ลูกจ้างส่ง 5% ของค่าจ้าง
 * ฐานที่ใช้คิดคือช่วง ขั้นต่ำ 1,650 บาท ถึงเพดานของช่วงเวลานั้น
 */
const LAW_SS_RATE = 0.05;
const LAW_SS_FLOOR = 1650;
const LAW_SS_BANDS = [
  { from: "1900-01-01", to: "2025-12-31", ceiling: 15000 },
  { from: "2026-01-01", to: "2028-12-31", ceiling: 17500 },
  { from: "2029-01-01", to: "2031-12-31", ceiling: 20000 },
  { from: "2032-01-01", to: "9999-12-31", ceiling: 23000 },
];
const lawCeilingOn = (iso) => LAW_SS_BANDS.filter((b) => b.from <= iso && iso <= b.to).pop().ceiling;
const r2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
let pass = 0, fail = 0;
const head = (t) => console.log(`\n══ ${t} ══`);
const cmp = (label, mine, theirs) => {
  const same = Math.abs(r2(mine) - r2(Number(theirs))) < 0.005;
  if (same) pass++; else fail++;
  console.log(`   ${same ? "ตรง  " : "ต่าง "} ${label.padEnd(26)} มือ ${r2(mine).toFixed(2).padStart(12)}   ระบบ ${Number(theirs).toFixed(2).padStart(12)}`);
};

const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });

try {
  await sql.begin(async (tx) => {
    /* ── ค่าตั้งค่าที่สูตรใช้ ── */
    const [{ t: cTo }] = await tx`select public.cycle_to(${MONTH})::date t`;
    const [{ f: cFrom }] = await tx`select (public.cycle_to(${MONTH}) - interval '1 month' + interval '1 day')::date f`;
    const [{ h: HOURS }] = await tx`select public.pay_hours_per_day() h`;
    const [{ d: DPM }] = await tx`select public.pay_num(array['rates','workDaysPerMonth'], 22) d`;
    const [{ r: SSR }] = await tx`select public.pay_num(array['rates','socialSecurity'], 5) / 100.0 r`;
    const [{ o: OT15 }] = await tx`select public.pay_num(array['rates','otAfterWork'], 1.5) o`;
    const [{ c: CEIL }] = await tx`select public.ss_ceiling_on(public.cycle_to(${MONTH})) c`;
    const TOTAL_DAYS = Math.round((Date.parse(cTo) - Date.parse(cFrom)) / 86400000) + 1;
    console.log(`รอบ ${MONTH}: ${String(cFrom).slice(0, 10)} ถึง ${String(cTo).slice(0, 10)} = ${TOTAL_DAYS} วัน`);
    const [{ i: CTO_ISO }] = await tx`select to_char(public.cycle_to(${MONTH}), 'YYYY-MM-DD') i`;
    const LAW_CEIL = lawCeilingOn(CTO_ISO);
    console.log(`ตามกฎหมาย (ไม่ได้อ่านจากระบบ): อัตราลูกจ้าง ${LAW_SS_RATE * 100}% · ฐานคิดเงินสมทบ ${LAW_SS_FLOOR} ถึง ${LAW_CEIL} บาท`);
    if (Number(SSR) !== LAW_SS_RATE) console.log(`   เตือน: อัตราที่ระบบตั้งไว้ ${Number(SSR) * 100}% ไม่เท่าอัตราตามกฎหมาย`);
    if (Number(CEIL) !== LAW_CEIL) console.log(`   เตือน: เพดานที่ระบบใช้ ${CEIL} ไม่เท่าเพดานตามกฎหมาย ${LAW_CEIL}`);
    console.log(`ค่าตั้งค่า: ชม./วัน ${HOURS} · วันทำการ/เดือน ${DPM} · ประกันสังคม ${Number(SSR) * 100}% · เพดาน ${CEIL} · โอทีหลังเลิกงาน ×${OT15}`);
    console.log("สูตรที่ระบบใช้ (public.payroll_lines)");
    console.log("   ฐานรายเดือน = เงินเดือน × วันที่อยู่ในรอบ ÷ วันทั้งรอบ");
    console.log("   ฐานรายวัน   = (เงินเดือน ÷ วันทำการต่อเดือน) × วันที่มาตอกบัตร");
    console.log("   ค่าล่วงเวลา = Σ(ชั่วโมง × ตัวคูณของวันนั้น) × (เงินเดือน ÷ 30 ÷ ชม.ต่อวัน)");
    console.log("   ประกันสังคม = min(max(ฐาน, ขั้นต่ำ), เพดาน) × อัตรา");
    console.log("   หักลาไม่รับค่าจ้าง = วัน × (เงินเดือน ÷ 30)");
    console.log("   รวมก่อนหัก = ฐาน + โอที + ค่าคอม + เงินจูงใจ + ค่าตำแหน่ง + ปรับปรุง");
    console.log("   สุทธิ = รวมก่อนหัก − ประกันสังคม − มาสาย − ขาดงาน − ลาไม่รับค่าจ้าง + เบิกคืน");

    /* ── ฟิกซ์เจอร์ ── */
    const mk = async (no, name, type, salary, startedAt) => {
      const [e] = await tx`insert into public.employees
        (emp_no, first_name, last_name, position, pos_key, emp_type, status, started_at)
        values (${no}, ${name}, 'ทดสอบ', 'sales', 'sales', ${type}, 'active', ${startedAt ?? cFrom})
        returning id`;
      await tx`insert into public.salary_steps (employee_id, effective, position, salary)
        values (${e.id}, ${startedAt ?? cFrom}, 'ฝ่ายขาย', ${salary})`;
      return e.id;
    };

    const A = await mk("R290-1", "ปกติ", "full", 20000);
    const B = await mk("R290-2", "มีโอที", "full", 20000);
    const C = await mk("R290-3", "ทดลองงาน", "probat", 15000);
    const D = await mk("R290-4", "ลาไม่รับค่าจ้าง", "full", 20000);
    const E = await mk("R290-5", "ฐานสูงกว่าเพดาน", "full", 60000);
    const F = await mk("R290-6", "ค่าจ้างต่ำกว่าขั้นต่ำ", "probat", 15000);

    /* โอที 10 ชั่วโมงหลังเลิกงาน (วันทำการ) */
    const [wd] = await tx`select min(d) d from public.workdays_in(${cFrom}::date, ${cTo}::date) d where d <= (now() at time zone 'Asia/Bangkok')::date`;
    await tx`insert into public.ot_requests (no, employee_id, work_date, start_min, end_min, hours, approved_hours, reason, status, approver_role)
      values ('R290-OT1', ${B}, ${wd.d}, 1080, 1380, 5, 5, 'ทดสอบ', 'approved', 'gm')`;

    /* ทดลองงานมาตอกบัตร 5 วันทำการ */
    const days = await tx`select d from public.workdays_in(${cFrom}::date, ${cTo}::date) d
      where d <= (now() at time zone 'Asia/Bangkok')::date order by d limit 5`;
    const lv2 = days.slice(0, 2);
    for (const { d } of days) {
      await tx`insert into public.punches (employee_id, type, at, work_date, geo_status)
        values (${C}, 'in', (${d}::date + interval '8 hours') at time zone 'Asia/Bangkok', ${d}, 'inside')`;
    }

    /* กรณีที่ 6 มาตอกบัตรแค่ 2 วัน — ค่าจ้างในงวดจึงต่ำกว่าฐานขั้นต่ำของประกันสังคม */
    for (const { d } of days.slice(0, 2)) {
      await tx`insert into public.punches (employee_id, type, at, work_date, geo_status)
        values (${F}, 'in', (${d}::date + interval '8 hours') at time zone 'Asia/Bangkok', ${d}, 'inside')`;
    }

    /* ลาไม่รับค่าจ้าง 2 วัน */
    await tx`insert into public.leave_requests
      (no, employee_id, leave_type, from_date, to_date, days, reason, status, approver_role)
      values ('R290-LV2', ${D}, 'ลาไม่รับค่าจ้าง', ${lv2[0].d}, ${lv2[1].d}, 2, 'ทดสอบ', 'approved', 'gm')`;

    /* ── ถามระบบในฐานะฝ่ายบุคคล ── */
    const [hr] = await tx`select user_id from public.user_accounts where username = ${need("QA_HR")} limit 1`;
    await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: hr.user_id, role: "authenticated" })}, true)`;
    await tx`set local role authenticated`;
    const rows = await tx`select * from public.payroll_lines(${MONTH}, '{}'::jsonb, '{}'::jsonb)`;
    await tx`reset role`;
    const by = new Map(rows.map((r) => [r.emp_no, r]));

    const perHour = (full) => full / 30 / Number(HOURS);
    const perDay = (full) => full / 30;
    /* คิดด้วยมือตามกฎหมาย — ไม่อ่านอัตราหรือเพดานจากระบบ
       ไม่มีค่าจ้างในงวดนั้นเลยไม่ต้องส่งเงินสมทบ จึงไม่ดันขึ้นขั้นต่ำ */
    const ssOf = (base) =>
      base <= 0 ? 0 : r2(Math.min(Math.max(base, LAW_SS_FLOOR), LAW_CEIL) * LAW_SS_RATE);

    head("กรณีที่ 1 · พนักงานรายเดือน อยู่ครบรอบ เงินเดือน 20,000");
    {
      const r = by.get("R290-1");
      const base = r2(20000 * TOTAL_DAYS / TOTAL_DAYS);
      console.log(`   ฐาน = 20000 × ${TOTAL_DAYS}/${TOTAL_DAYS} = ${base}`);
      const ss = ssOf(base);
      console.log(`   ประกันสังคม = min(max(${base}, ${LAW_SS_FLOOR}), ${LAW_CEIL}) × ${LAW_SS_RATE} = ${ss}`);
      console.log(`   เงินเดือน 20,000 สูงกว่าเพดาน ${LAW_CEIL} จึงหักเท่าเพดาน = 875 บาทพอดี`);
      const net = r2(base - ss);
      console.log(`   สุทธิ = ${base} − ${ss} = ${net}`);
      cmp("ฐาน", base, r.base);
      cmp("ประกันสังคม (กฎหมายบอก 875)", 875, r.ss);
      cmp("ประกันสังคมที่คิดด้วยมือต้องได้ 875", ss, 875);
      cmp("สุทธิ", net, r.net);
    }

    head("กรณีที่ 2 · มีโอที 5 ชั่วโมงหลังเลิกงาน เงินเดือน 20,000");
    {
      const r = by.get("R290-2");
      const base = 20000;
      const ph = perHour(20000);
      const ot = r2(5 * Number(OT15) * ph);
      console.log(`   ค่าจ้างต่อชั่วโมง = 20000 ÷ 30 ÷ ${HOURS} = ${r2(ph)}`);
      console.log(`   โอที = 5 ชม. × ${OT15} × ${r2(ph)} = ${ot}`);
      const ss = ssOf(base);
      console.log(`   ประกันสังคมคิดจากฐานเท่านั้น ไม่รวมโอที = ${ss}`);
      const gross = r2(base + ot);
      const net = r2(gross - ss);
      console.log(`   รวมก่อนหัก = ${base} + ${ot} = ${gross} · สุทธิ = ${gross} − ${ss} = ${net}`);
      cmp("โอที", ot, r.ot); cmp("รวมก่อนหัก", gross, r.gross); cmp("ประกันสังคม", ss, r.ss); cmp("สุทธิ", net, r.net);
    }

    head("กรณีที่ 3 · ทดลองงาน (จ่ายรายวัน) เงินเดือนตามสัญญา 15,000 · มาทำงาน 5 วัน");
    {
      const r = by.get("R290-3");
      const rate = r2(15000 / Number(DPM));
      const base = r2(rate * 5);
      console.log(`   ค่าแรงต่อวัน = 15000 ÷ ${DPM} = ${rate}`);
      console.log(`   ฐาน = ${rate} × 5 วัน = ${base}`);
      const ss = ssOf(base);
      console.log(`   ประกันสังคม = min(${base}, ${CEIL}) × ${SSR} = ${ss}`);
      const net = r2(base - ss);
      cmp("ค่าแรงต่อวัน", rate, r.rate); cmp("วันที่มาทำงาน", 5, r.days);
      cmp("ฐาน", base, r.base); cmp("ประกันสังคม", ss, r.ss); cmp("สุทธิ", net, r.net);
      console.log("   ข้อสังเกตตามกฎหมาย: ประกันสังคมมีฐานขั้นต่ำ 1,650 บาท/เดือน");
      console.log(`   ถ้าฐานต่ำกว่านั้น กฎหมายให้คิด 1,650 × ${SSR} = ${r2(1650 * Number(SSR))} บาท`);
      console.log(`   แต่สูตรของระบบใช้ min(ฐาน, เพดาน) ไม่มีขั้นต่ำ — ฐาน 1,000 จะได้ ${r2(1000 * Number(SSR))} บาท`);
    }

    head("กรณีที่ 4 · ลาไม่รับค่าจ้าง 2 วัน เงินเดือน 20,000");
    {
      const r = by.get("R290-4");
      const base = 20000;
      const pd = perDay(20000);
      const unpaid = r2(2 * pd);
      console.log(`   ค่าจ้างต่อวันที่ใช้หัก = 20000 ÷ 30 = ${r2(pd)}`);
      console.log(`   หักลาไม่รับค่าจ้าง = 2 วัน × ${r2(pd)} = ${unpaid}`);
      const ss = ssOf(base);
      const net = r2(base - ss - unpaid);
      console.log(`   สุทธิ = ${base} − ${ss} − ${unpaid} = ${net}`);
      cmp("วันลาไม่รับค่าจ้าง", 2, r.unpaid_days); cmp("ยอดหัก", unpaid, r.unpaid);
      cmp("ประกันสังคม", ss, r.ss); cmp("สุทธิ", net, r.net);
    }

    head("กรณีที่ 5 · ฐานสูงกว่าเพดานประกันสังคม เงินเดือน 60,000 · และภาษีหัก ณ ที่จ่าย");
    {
      const r = by.get("R290-5");
      const base = 60000;
      const ss = ssOf(base);
      console.log(`   ประกันสังคม = min(${base}, ${CEIL}) × ${SSR} = ${ss} (ติดเพดาน)`);
      const net = r2(base - ss);
      cmp("ฐาน", base, r.base); cmp("ประกันสังคม", ss, r.ss); cmp("สุทธิ", net, r.net);
      /* ภาษีหัก ณ ที่จ่ายตามวิธีคำนวณของกรมสรรพากร (ม.50(1)) */
      const year = base * 12;
      const expense = Math.min(year * 0.5, 100000);
      const personal = 60000;
      const ssYear = Math.min(ss * 12, 9000);
      const taxable = year - expense - personal - ssYear;
      const steps = [[150000, 0], [150000, 0.05], [200000, 0.1], [250000, 0.15], [250000, 0.2]];
      let left = taxable, tax = 0, show = [];
      for (const [width, rate] of steps) {
        const part = Math.max(0, Math.min(left, width));
        if (part > 0) { tax += part * rate; show.push(`${part.toLocaleString()}×${rate * 100}%`); }
        left -= part;
        if (left <= 0) break;
      }
      console.log(`   เงินได้ทั้งปี = 60000 × 12 = ${year.toLocaleString()}`);
      console.log(`   หักค่าใช้จ่าย 50% ไม่เกิน 100,000 = ${expense.toLocaleString()} · ลดหย่อนส่วนตัว ${personal.toLocaleString()} · ประกันสังคมทั้งปี ${ssYear.toLocaleString()}`);
      console.log(`   เงินได้สุทธิ = ${taxable.toLocaleString()}`);
      console.log(`   ภาษีขั้นบันได = ${show.join(" + ")} = ${r2(tax).toLocaleString()} บาท/ปี`);
      console.log(`   ต้องหักต่อเดือน = ${r2(tax / 12)} บาท`);
      console.log(`   ระบบหักภาษีจริง = 0.00 (ไม่มีช่องภาษีในผลลัพธ์เลย)`);
      console.log("   หมายเหตุ: ในโค้ดเขียนไว้ว่าภาษีหัก ณ ที่จ่ายไม่ทำในระบบ สำนักงานบัญชีทำ — เป็นการตัดสินใจของเจ้าของ ไม่ใช่ความผิดพลาดของสูตร");
      const hasTax = Object.keys(r).some((k) => /tax|wht|withhold/i.test(k));
      console.log(`   ตรวจช่องในผลลัพธ์: มีช่องภาษีไหม = ${hasTax ? "มี" : "ไม่มี"}`);
    }

    head(`กรณีที่ 6 · ค่าจ้างในงวดต่ำกว่าฐานขั้นต่ำ ${LAW_SS_FLOOR} บาท (ทดลองงาน มาทำงาน 2 วัน)`);
    {
      const r = by.get("R290-6");
      const rate = r2(15000 / Number(DPM));
      const base = r2(rate * 2);
      console.log(`   ค่าแรงต่อวัน = 15000 ÷ ${DPM} = ${rate}`);
      console.log(`   ฐาน = ${rate} × 2 วัน = ${base} (ต่ำกว่าขั้นต่ำ ${LAW_SS_FLOOR})`);
      const ss = ssOf(base);
      console.log(`   กฎหมาย: ฐานคิดเงินสมทบดันขึ้นเป็น ${LAW_SS_FLOOR} → ${LAW_SS_FLOOR} × ${LAW_SS_RATE} = ${ss}`);
      cmp("ฐานค่าจ้าง", base, r.base);
      cmp("ประกันสังคม (กฎหมายบอก 82.50)", 82.5, r.ss);
      cmp("สุทธิ", r2(base - ss), r.net);
    }

    console.log(`\nเทียบทั้งหมด ตรง ${pass} · ต่าง ${fail}`);
    throw { rollback: true };
  }).catch((e) => { if (!e || e.rollback !== true) throw e; });
  console.log("ถอยคืนธุรกรรมแล้ว ไม่มีพนักงานทดสอบค้างในฐานข้อมูล");
} finally {
  await sql.end();
}
process.exit(fail ? 1 : 0);
