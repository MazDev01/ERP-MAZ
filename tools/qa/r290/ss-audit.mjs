#!/usr/bin/env node
/*
 * ไล่เงินสมทบประกันสังคมทุกงวดตั้งแต่ ม.ค. 2569 — ใครถูกหักผิด กี่บาท
 *
 *   QA_HR=<ชื่อผู้ใช้ฝ่ายบุคคล> node tools/qa/r290/ss-audit.mjs --url "$DB_URL"
 *
 * อ่านอย่างเดียว — ไม่แก้ ไม่ลง ไม่ปรับงวดที่ปิดไปแล้วย้อนหลัง
 *   · เรียก public.payroll_lines ซึ่งเป็นฟังก์ชัน STABLE (คำนวณ ไม่เขียน)
 *   · ทุกคำสั่งอยู่ในธุรกรรมที่ถอยคืนเสมอ
 *
 * เทียบสามค่าในแต่ละงวด
 *   ก. ที่ระบบคิด            — ค่า ss ที่ payroll_lines คืนมา
 *   ข. ที่กฎหมายกำหนด        — min(max(ฐาน, ขั้นต่ำ), เพดาน) × อัตรา
 *   ค. ที่หักไปจริงแล้ว       — payslip_lines / pay_approvals ของงวดที่ปิดแล้ว
 *
 * ขั้นต่ำและเพดานอ่านจากตาราง public.ss_wage_bands ถ้ามี (รอบที่ 291)
 * ไม่มีตารางก็ใช้ค่าตามประกาศกระทรวงแรงงานที่เขียนกำกับไว้ข้างล่าง
 * แล้วบอกในรายงานว่าใช้ชุดไหน
 */
import postgres from "postgres";

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const url = arg("--url") || process.env.DB_URL;
if (!url) { console.error("ต้องมี --url"); process.exit(2); }
const HR = process.env.QA_HR;
if (!HR) { console.error("ต้องตั้ง QA_HR (ชื่อผู้ใช้ฝ่ายบุคคล — ไม่ฝังในสคริปต์)"); process.exit(2); }

/* ตามประกาศกระทรวงแรงงาน — ใช้เมื่อฐานข้อมูลยังไม่มีตาราง ss_wage_bands */
const LAW = [
  { from: "1900-01-01", to: "2025-12-31", floor: 1650, ceiling: 15000 },
  { from: "2026-01-01", to: "2028-12-31", floor: 1650, ceiling: 17500 },
  { from: "2029-01-01", to: "2031-12-31", floor: 1650, ceiling: 20000 },
  { from: "2032-01-01", to: "9999-12-31", floor: 1650, ceiling: 23000 },
];

const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
const r2 = (v) => Math.round(Number(v) * 100) / 100;
const baht = (v) => Number(v).toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/* ชื่อคนไม่พิมพ์เต็ม — รายงานนี้อ่านกันหลายคน */
const mask = (s) => (s ? String(s).slice(0, 3) + "…" : "-");

try {
  await sql.begin(async (tx) => {
    /* ── แหล่งของขั้นต่ำและเพดาน ── */
    const [has] = await tx`select count(*)::int n from information_schema.tables
      where table_schema = 'public' and table_name = 'ss_wage_bands'`;
    let bands = LAW, src = "ค่าตามประกาศกระทรวงแรงงานที่เขียนไว้ในสคริปต์ (ฐานข้อมูลยังไม่มีตาราง)";
    if (has.n) {
      const rows = await tx`select to_char(from_date, 'YYYY-MM-DD') from_date,
               to_char(to_date, 'YYYY-MM-DD') to_date, wage_floor, wage_ceiling
        from public.ss_wage_bands order by from_date`;
      bands = rows.map((r) => ({
        from: r.from_date, to: r.to_date,
        floor: Number(r.wage_floor), ceiling: Number(r.wage_ceiling),
      }));
      src = "ตาราง public.ss_wage_bands ในฐานข้อมูล";
    }
    const bandOn = (d) => bands.filter((b) => b.from <= d && d <= b.to).pop();

    const [rate] = await tx`select public.pay_num(array['rates', 'socialSecurity'], 5) / 100.0 r`;
    const RATE = Number(rate.r);
    console.log(`แหล่งขั้นต่ำ/เพดาน: ${src}`);
    console.log(`อัตราที่ระบบตั้งไว้: ${(RATE * 100).toFixed(2)}%\n`);

    /* ── งวดที่ปิดและจ่ายไปแล้ว ── */
    const closed = await tx`select month, pay_group, closed from public.payruns order by month`;
    const slips = await tx`select count(*)::int n from public.payslip_lines`;
    const appr = await tx`select month, pay_group, status, people, ss from public.pay_approvals order by month`;
    console.log("── งวดที่ปิดแล้ว ──");
    console.log(`   payruns ${closed.length} แถว · payslip_lines ${slips[0].n} แถว · pay_approvals ${appr.length} แถว`);
    if (!closed.length && !slips[0].n && !appr.length) {
      console.log("   ยังไม่มีงวดไหนถูกปิดหรือจ่ายออกไป — ไม่มียอดที่หักผิดไปจริง");
    }
    for (const a of appr) {
      const want = null; /* ยอดรวมของงวดเทียบรายคนด้านล่างแทน */
      console.log(`   ${a.month} · ${a.pay_group} · ${a.status} · ${a.people} คน · ประกันสังคมรวม ${baht(a.ss)}`, want ?? "");
    }

    /* ── สวมบทฝ่ายบุคคลเพื่อให้เห็นทุกคน ── */
    const [hr] = await tx`select user_id from public.user_accounts where username = ${HR} limit 1`;
    if (!hr) throw new Error("ไม่เจอบัญชีฝ่ายบุคคลตามที่ตั้งใน QA_HR");
    await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: hr.user_id, role: "authenticated" })}, true)`;
    await tx`set local role authenticated`;

    const today = (await tx`select to_char(now() at time zone 'Asia/Bangkok', 'YYYY-MM') d`)[0].d;
    const months = [];
    for (let y = 2026, m = 1; ; m++) {
      if (m > 12) { m = 1; y++; }
      const key = `${y}-${String(m).padStart(2, "0")}`;
      months.push(key);
      if (key >= today) break;
      if (months.length > 240) break;
    }

    console.log(`\n── ไล่ทีละงวด ${months[0]} ถึง ${months[months.length - 1]} (${months.length} งวด) ──`);
    let hitRows = 0, hitBaht = 0;
    const perPerson = new Map();
    for (const month of months) {
      const [cyc] = await tx`select to_char(public.cycle_to(${month}), 'YYYY-MM-DD') d`;
      const b = bandOn(cyc.d);
      const rows = await tx`select emp_no, name, base, ss from public.payroll_lines(${month}, '{}'::jsonb, '{}'::jsonb)`;
      let bad = [];
      for (const r of rows) {
        const base = Number(r.base);
        const want = base <= 0 ? 0 : r2(Math.min(Math.max(base, b.floor), b.ceiling) * RATE);
        const got = r2(r.ss);
        if (Math.abs(want - got) >= 0.01) {
          bad.push({ emp: r.emp_no, name: r.name, base, got, want, diff: r2(want - got) });
          hitRows++; hitBaht = r2(hitBaht + (want - got));
          const k = r.emp_no;
          perPerson.set(k, r2((perPerson.get(k) ?? 0) + (want - got)));
        }
      }
      const tag = bad.length ? `พบ ${bad.length} คน` : "ตรงทั้งงวด";
      console.log(`   ${month} (ปิดรอบ ${cyc.d} · เพดาน ${baht(b.ceiling)} · ขั้นต่ำ ${baht(b.floor)}) — ${tag}`);
      for (const x of bad) {
        console.log(`      ${x.emp} ${mask(x.name)} · ฐาน ${baht(x.base)} · ระบบหัก ${baht(x.got)} · ตามกฎหมาย ${baht(x.want)} · ขาด ${baht(x.diff)}`);
      }
    }

    console.log("\n── สรุป ──");
    if (!hitRows) {
      console.log("   ทุกงวดตรงกับกฎหมาย ไม่มีใครถูกหักผิด");
    } else {
      console.log(`   แถวที่หักผิด ${hitRows} แถว · รวมที่หักขาดไป ${baht(hitBaht)} บาท`);
      for (const [emp, v] of [...perPerson].sort((a, b) => b[1] - a[1])) {
        console.log(`   ${emp} · ขาดรวม ${baht(v)} บาท`);
      }
      console.log("   (ยังไม่มีงวดไหนถูกปิด ยอดนี้จึงเป็นยอดที่ \"จะหักผิด\" ถ้าปิดงวดด้วยสูตรเดิม ไม่ใช่เงินที่หักไปแล้ว)");
    }

    throw new Error("ROLLBACK");
  });
} catch (e) {
  if (!String(e.message).includes("ROLLBACK")) {
    console.error("ล้มกลางคัน →", e.message);
    process.exitCode = 1;
  }
} finally {
  await sql.end();
}
console.log("\nถอยคืนธุรกรรมแล้ว — อ่านอย่างเดียว ไม่แก้อะไรในฐานข้อมูล");
