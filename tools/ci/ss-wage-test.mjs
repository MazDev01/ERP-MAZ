#!/usr/bin/env node
/*
 * ชุดทดสอบ "ฐานขั้นต่ำและเพดานประกันสังคม" (รอบที่ 291)
 *
 *   node tools/ci/ss-wage-test.mjs --url <ที่อยู่ฐานข้อมูลทดสอบ>
 *
 * ที่มา (รอบสำรวจที่ 290): สูตรใช้ least(ฐาน, เพดาน) × อัตรา ไม่มีฐานขั้นต่ำ
 * 1,650 บาทตามกฎหมาย คนที่ค่าจ้างในงวดต่ำกว่า 1,650 จึงถูกหักต่ำกว่าที่ต้องส่ง
 * และตัวเลขเพดาน 17500/20000/23000 เขียนค้างอยู่ในตัวฟังก์ชัน
 *
 * ค่าที่คาดหวังทุกบรรทัดมาจากประกาศกระทรวงแรงงาน ไม่ได้มาจากค่าที่ระบบคืนมา
 *   อัตราลูกจ้าง 5% · ขั้นต่ำ 1,650 ทุกช่วง
 *   ถึง 31 ธ.ค. 2568            เพดาน 15,000 → สมทบสูงสุด 750
 *   1 ม.ค. 2569 – 31 ธ.ค. 2571  เพดาน 17,500 → สมทบสูงสุด 875
 *   1 ม.ค. 2572 – 31 ธ.ค. 2574  เพดาน 20,000 → สมทบสูงสุด 1,000
 *   1 ม.ค. 2575 เป็นต้นไป        เพดาน 23,000 → สมทบสูงสุด 1,150
 *
 * ชุดนี้ต้องแดงกับโค้ดเดิม และเขียวกับโค้ดใหม่
 */
import postgres from "postgres";

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const URL_IN = arg("--url") || process.env.DB_URL || process.env.DBURL;
if (!URL_IN) {
  console.error("ต้องบอกที่อยู่ฐานข้อมูล: --url <...> หรือตัวแปร DB_URL");
  process.exit(2);
}
const sql = postgres(URL_IN, { max: 1, prepare: false, onnotice: () => {} });

let failed = 0;
const check = (name, got, want) => {
  const ok = String(got) === String(want);
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(56)} ได้ ${String(got).padEnd(14)} ต้องได้ ${want}`);
};
const RATE = 0.05;

try {
  /* ── 1. เพดานเก็บเป็นตารางตามช่วงวันที่ ไม่ใช่ตัวเลขในโค้ด ── */
  const [tb] = await sql`select count(*)::int n from information_schema.tables
    where table_schema = 'public' and table_name = 'ss_wage_bands'`;
  check("มีตารางช่วงค่าจ้างประกันสังคม", tb.n, 1);

  const src = await sql`select p.proname, p.prosrc from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname in ('ss_ceiling_on', 'ss_floor_on')`;
  const hard = src.filter((r) => /\b(15000|17500|20000|23000|1650)\b/.test(r.prosrc)).map((r) => r.proname);
  check("ไม่มีตัวเลขเพดาน/ขั้นต่ำฝังในตัวฟังก์ชัน", hard.join(",") || "ไม่มี", "ไม่มี");

  /* ── 2. เพดานและขั้นต่ำของแต่ละช่วงวันที่ ── */
  /* ฟังก์ชันยังไม่มี (โค้ดเดิม) ให้รายงานว่าตกทั้งแถว ไม่ใช่หยุดทั้งชุด */
  const band = async (d) => {
    try {
      return (await sql`select public.ss_floor_on(${d}::date) f,
        public.ss_ceiling_on(${d}::date) c`)[0];
    } catch (e) {
      return { f: "พัง:" + (e.code ?? "-"), c: "พัง:" + (e.code ?? "-") };
    }
  };
  for (const [d, floor, cap] of [
    ["2025-12-31", 1650, 15000],
    ["2026-01-01", 1650, 17500],
    ["2028-12-31", 1650, 17500],
    ["2029-01-01", 1650, 20000],
    ["2031-12-31", 1650, 20000],
    ["2032-01-01", 1650, 23000],
    ["2040-06-30", 1650, 23000],
  ]) {
    const b = await band(d);
    const num = (v) => (typeof v === "string" && v.startsWith("พัง") ? v : Number(v));
    check(`${d} · เพดาน`, num(b.c), cap);
    check(`${d} · ขั้นต่ำ`, num(b.f), floor);
  }

  /* ── 3. เงินสมทบที่คิดได้ ── */
  /*
   * ปัดเป็นบาท ไม่ใช่สองตำแหน่ง — เจ้าของสั่ง 11 ธ.ค. 2569 (#53 ข้อ 4 · รอบที่ 308)
   * ค่าจ้าง 1,650 × 5% = 82.50 จึงต้องได้ 83 ไม่ใช่ 82.5
   */
  const amt = async (d, wage) => {
    try {
      return Number((await sql`select public.ss_amount_on(${d}::date, ${wage}, ${RATE}) a`)[0].a);
    } catch (e) {
      return "พัง:" + (e.code ?? "-");
    }
  };
  for (const [d, wage, want, note] of [
    ["2026-12-25", 20000, 875, "เงินเดือน 20,000 ติดเพดาน 17,500"],
    ["2026-12-25", 17500, 875, "ค่าจ้างเท่าเพดานพอดี"],
    ["2026-12-25", 10000, 500, "ค่าจ้างกลางช่วง คิดตามจริง"],
    ["2026-12-25", 1650, 83, "ค่าจ้างเท่าขั้นต่ำพอดี · 82.50 ปัดเป็น 83"],
    ["2026-12-25", 1000, 83, "ค่าจ้างต่ำกว่าขั้นต่ำ ต้องคิดจาก 1,650"],
    ["2026-12-25", 0, 0, "ไม่มีค่าจ้างในงวดนั้น ไม่ต้องส่งเงินสมทบ"],
    ["2029-12-25", 60000, 1000, "ปี 2572 เพดาน 20,000"],
    ["2032-12-25", 60000, 1150, "ปี 2575 เพดาน 23,000"],
  ]) {
    check(`เงินสมทบ ${d} ค่าจ้าง ${wage} (${note})`, await amt(d, wage), want);
  }

  /* ── 4. สูตรเงินเดือนเรียกใช้ฐานเดียวกันนี้ ── */
  const [pl] = await sql`select p.prosrc from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'payroll_lines' limit 1`;
  check("สูตรเงินเดือนคิดประกันสังคมผ่าน ss_amount_on",
    /ss_amount_on/.test(pl?.prosrc ?? "") ? "ใช่" : "ไม่", "ใช่");
  check("สูตรเงินเดือนไม่ใช้ least(ฐาน, เพดาน) แบบเดิม",
    /least\(m\.base,\s*public\.ss_ceiling_on/.test(pl?.prosrc ?? "") ? "ยังใช้" : "เลิกใช้แล้ว",
    "เลิกใช้แล้ว");

  /* ── 5. กุญแจสาธารณะต้องแตะตารางนี้ไม่ได้ ── */
  const [an] = await sql`select count(*)::int n from information_schema.role_table_grants
   where table_schema = 'public' and table_name = 'ss_wage_bands' and grantee = 'anon'`;
  check("บทบาท anon ไม่มีสิทธิ์บนตารางช่วงค่าจ้าง", an.n, 0);
} catch (e) {
  console.error("ล้มกลางคัน →", e.message);
  failed += 1;
} finally {
  await sql.end();
}

console.log(failed ? `\nผลรวม: ไม่ผ่าน ${failed} ข้อ` : "\nผลรวม: ผ่านทั้งหมด");
process.exit(failed ? 1 : 0);
