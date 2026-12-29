#!/usr/bin/env node
/*
 * ชุดทดสอบ "ช่วงรอบจ่ายรายสัปดาห์" (ME-P15 เฟสที่ 1 · รอบที่ 559)
 *
 *   node tools/ci/week-span-test.mjs --url <ที่อยู่ฐานข้อมูลทดสอบ>
 *
 * week_span(วันที่) ต้องคืน
 *   wk_start = วันจันทร์ต้นสัปดาห์   (ISO dow = 1)
 *   wk_end   = วันอาทิตย์            (จันทร์ + 6 · ISO dow = 7)
 *   pay_date = วันศุกร์ถัดไป          (อาทิตย์ + 5 · ISO dow = 5)
 * และวันที่ที่ส่งเข้าไปต้องอยู่ในช่วง wk_start..wk_end เสมอ
 * week_key = วันจันทร์ต้นสัปดาห์เป็นข้อความ · week_pay_month = เดือนของวันจ่าย
 *
 * อ่านอย่างเดียว ไม่เขียนอะไรลงฐานข้อมูล
 */
import postgres from "postgres";

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const URL_IN = arg("--url") || process.env.DB_URL || process.env.DBURL;
if (!URL_IN) { console.error("ต้องบอกที่อยู่ฐานข้อมูล: --url <...> หรือ DB_URL"); process.exit(2); }
const sql = postgres(URL_IN, { max: 1, prepare: false, onnotice: () => {} });

let failed = 0;
const check = (name, got, want) => {
  const ok = String(got) === String(want);
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(52)} ได้ ${String(got).padEnd(12)} ต้องได้ ${want}`);
};

/* วันตัวอย่าง: กลางสัปดาห์, วันจันทร์, วันอาทิตย์, คร่อมปี, คร่อมเดือน */
const DATES = [
  "2026-12-30", // พุธ คร่อมปี
  "2026-12-28", // จันทร์
  "2027-01-03", // อาทิตย์ (สัปดาห์เดียวกับ 2026-12-28)
  "2026-07-15", // พุธ กลางปี
  "2026-02-28", // เสาร์ คร่อมเดือน
  "2026-01-01", // พฤหัส
];

try {
  for (const d of DATES) {
    const [r] = await sql`
      select
        wk_start::text                              as wk_start,
        wk_end::text                                as wk_end,
        pay_date::text                              as pay_date,
        extract(isodow from wk_start)::int          as dow_start,
        extract(isodow from wk_end)::int            as dow_end,
        extract(isodow from pay_date)::int          as dow_pay,
        (wk_end - wk_start)::int                    as span_len,
        (pay_date - wk_end)::int                    as pay_gap,
        (${d}::date >= wk_start and ${d}::date <= wk_end) as in_span,
        public.week_key(${d}::date)                 as wk_key,
        public.week_pay_month(${d}::date)           as pay_month
      from public.week_span(${d}::date)`;

    check(`${d} · wk_start เป็นวันจันทร์`, r.dow_start, 1);
    check(`${d} · wk_end เป็นวันอาทิตย์`, r.dow_end, 7);
    check(`${d} · pay_date เป็นวันศุกร์`, r.dow_pay, 5);
    check(`${d} · ช่วงยาว 6 วัน`, r.span_len, 6);
    check(`${d} · วันจ่ายห่างปลายสัปดาห์ 5 วัน`, r.pay_gap, 5);
    check(`${d} · วันที่อยู่ในช่วงสัปดาห์`, r.in_span, true);
    check(`${d} · week_key = วันจันทร์ต้นสัปดาห์`, r.wk_key, r.wk_start);
    check(`${d} · pay_month = เดือนของวันจ่าย`, r.pay_month, r.pay_date.slice(0, 7));
  }

  /* ค่าที่คำนวณด้วยมือสำหรับสัปดาห์คร่อมปี: 28 ธ.ค. 2569 (จ.) – 3 ม.ค. 2570 (อา.) จ่าย 8 ม.ค. 2570 (ศ.) */
  const [y] = await sql`select wk_start::text s, wk_end::text e, pay_date::text p from public.week_span('2026-12-30'::date)`;
  check("สัปดาห์คร่อมปี · จันทร์ต้นสัปดาห์", y.s, "2026-12-28");
  check("สัปดาห์คร่อมปี · อาทิตย์ปลายสัปดาห์", y.e, "2027-01-03");
  check("สัปดาห์คร่อมปี · วันจ่ายศุกร์ถัดไป", y.p, "2027-01-08");
  check("สัปดาห์คร่อมปี · เดือนของวันจ่าย", (await sql`select public.week_pay_month('2026-12-30'::date) m`)[0].m, "2027-01");
} catch (e) {
  console.error("เทสต์ล้ม:", e.message);
  failed += 1;
} finally {
  await sql.end({ timeout: 5 });
}

console.log(failed ? `\nไม่ผ่าน ${failed} ข้อ` : "\nผ่านทั้งหมด");
process.exit(failed ? 1 : 0);
