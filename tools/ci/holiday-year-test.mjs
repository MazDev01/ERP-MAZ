#!/usr/bin/env node
/*
 * ชุดทดสอบ "ด่านกันลืมวันหยุดปีหน้า" (รอบที่ 300)
 *
 *   node tools/ci/holiday-year-test.mjs --url <ที่อยู่ฐานข้อมูลทดสอบ>
 *
 * ที่มา: ระบบจริงไม่มีวันหยุดปี 2570 เลย สูตรเงินเดือนนับวันทำงานจากตาราง holidays
 * ปีหน้าว่าง = 1 ม.ค. เป็นวันทำการ ค่าล่วงเวลาวันนั้นคิด ×1.5 แทน ×3
 * และใบลาที่คร่อมปีกินสิทธิ์เกินจริง เส้นตายคือ 31 ธ.ค.
 *
 * ชุดนี้ต้องแดงกับโค้ดเดิม (ยังไม่มี holidays_year_ok / holiday_year_due / holiday_year_tick)
 * ทุกอย่างอยู่ในธุรกรรมเดียวแล้วถอยคืน ไม่เหลืออะไรในฐานข้อมูล
 */
import postgres from "postgres";
import { readFileSync } from "node:fs";

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const URL_IN = arg("--url") || process.env.DB_URL || process.env.DBURL;
if (!URL_IN) { console.error("ต้องบอกที่อยู่ฐานข้อมูล: --url <...> หรือ DB_URL"); process.exit(2); }
const sql = postgres(URL_IN, { max: 1, prepare: false, onnotice: () => {} });

let failed = 0;
const check = (name, got, want) => {
  const ok = String(got) === String(want);
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(54)} ได้ ${String(got).padEnd(10)} ต้องได้ ${want}`);
};
const readOr = (p) => { try { return readFileSync(p, "utf8"); } catch { return ""; } };

/* วันนี้ตามหน้าปัดไทย — ด่านนี้ดังตั้งแต่ 1 ธ.ค. ของทุกปี ชุดทดสอบจึงต้องรู้เองว่าวันนี้ถึงหรือยัง */
const bkk = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
const NEXT_CE = Number(bkk.slice(0, 4)) + 1;
const DUE_NOW = bkk.slice(5) >= "12-01";
console.log(`วันนี้ตามเวลาไทย ${bkk} · ปีหน้า ${NEXT_CE} (พ.ศ. ${NEXT_CE + 543}) · ถึงช่วงเตือนแล้ว: ${DUE_NOW ? "ใช่" : "ยังไม่ถึง"}`);

try {
  await sql.begin(async (tx) => {
    /* ── ตั้งฉาก: ปีนี้มีวันหยุดอยู่ · ปีหน้ายังว่าง (ฐานข้อมูลเปล่าใน CI ไม่มีวันหยุดเลย) ── */
    await tx`insert into public.holidays (on_date, name)
             values ((${bkk}::date - interval '1 day')::date, 'วันหยุดของปีนี้')
             on conflict (on_date) do update set name = excluded.name`;
    await tx`delete from public.holidays where extract(year from on_date)::int = ${NEXT_CE}`;
    check("ปีหน้ายังไม่มีวันหยุด", (await tx`select public.holidays_year_ok(${NEXT_CE}) ok`)[0].ok, false);
    check("ปีนี้มีวันหยุดอยู่แล้ว", (await tx`select public.holidays_year_ok(${Number(bkk.slice(0, 4))}) ok`)[0].ok, true);

    let due = await tx`select * from public.holiday_year_due()`;
    check("ด่านดังเมื่อถึงช่วงเตือนและปีหน้ายังว่าง", due.length, DUE_NOW ? 1 : 0);
    if (DUE_NOW) {
      check("บอกปี พ.ศ. ที่ต้องลง", due[0].year_be, NEXT_CE + 543);
      check("นับวันที่เหลือก่อนขึ้นปีใหม่ได้", Number(due[0].days_left) > 0, true);
    }

    /* ── ลงวันหยุดปีหน้าแล้วด่านต้องเงียบ ── */
    await tx`insert into public.holidays (on_date, name)
             values (make_date(${NEXT_CE}, 1, 1), 'วันขึ้นปีใหม่')
             on conflict (on_date) do update set name = excluded.name`;
    check("ลงวันหยุดปีหน้าแล้ว ตัวตรวจเห็น", (await tx`select public.holidays_year_ok(${NEXT_CE}) ok`)[0].ok, true);
    due = await tx`select * from public.holiday_year_due()`;
    check("ลงแล้วด่านเงียบ", due.length, 0);

    /* 1 ม.ค. ปีหน้าต้องเป็นวันหยุด ไม่ใช่วันทำการ และโอทีวันนั้นคิดอัตรานักขัตฤกษ์ */
    const d1 = `${NEXT_CE}-01-01`;
    check("1 ม.ค. ปีหน้าไม่ถูกนับเป็นวันทำการ",
      (await tx`select count(*)::int n from public.workdays_in(${d1}::date, ${d1}::date)`)[0].n, 0);
    check("ค่าล่วงเวลา 1 ม.ค. ปีหน้าคิดอัตราวันหยุดนักขัตฤกษ์",
      (await tx`select public.ot_kind_of(${d1}::date) k`)[0].k, "public");

    /* ── เอาออกอีกครั้ง ด่านต้องดังเหมือนเดิม (ทดสอบตามที่เจ้าของสั่ง) ── */
    await tx`delete from public.holidays where extract(year from on_date)::int = ${NEXT_CE}`;
    check("ลบวันหยุดปีหน้าแล้วด่านดังอีก",
      (await tx`select count(*)::int n from public.holiday_year_due()`)[0].n, DUE_NOW ? 1 : 0);
    check("1 ม.ค. ปีหน้ากลับเป็นวันทำการ (อาการที่ด่านนี้กันอยู่)",
      (await tx`select count(*)::int n from public.workdays_in(${d1}::date, ${d1}::date)`)[0].n, 1);

    /* ── นาฬิกาและทางเดินของการแจ้งเตือน ── */
    check("มีงานตั้งเวลา holiday-year",
      (await tx`select count(*)::int n from cron.job where jobname = 'holiday-year'`)[0].n, 1);
    check("holiday_year_tick() เรียกได้ไม่พัง (ไม่มี hook ก็ไม่ยิง)",
      await (async () => { try { await tx`select public.holiday_year_tick()`; return "ทำได้"; } catch (e) { return "พัง:" + e.code; } })(), "ทำได้");
    check("คนที่ล็อกอินเรียก holiday_year_tick() เองไม่ได้",
      (await tx`select has_function_privilege('authenticated', 'public.holiday_year_tick()', 'execute') ok`)[0].ok, false);

    throw new Error("ROLLBACK_ON_PURPOSE");
  });
} catch (e) {
  if (!String(e.message).includes("ROLLBACK_ON_PURPOSE")) {
    console.log("ไม่ผ่าน ชุดทดสอบล้ม →", String(e.message).slice(0, 200));
    failed += 1;
  }
}

/* ── ฝั่งเว็บ: ต้องมีคนรับเรื่องไปส่งแจ้งเตือนจริง ── */
const hook = readOr("src/app/api/push/hook/route.ts");
const push = readOr("src/lib/supabase/push-holiday.ts");
const golive = readOr("tools/golive-check.mjs");
check("ทางเข้า hook รับเรื่อง holiday_year", /holiday_year/.test(hook), true);
check("มีตัวส่งแจ้งเตือนให้ฝ่ายบุคคล", /notifyHolidayYear/.test(hook) && /pushToEmployees/.test(push), true);
check("ส่งให้คนที่มีบทบาท hr ตามทะเบียนบัญชี", /contains\("roles", \["hr"\]\)/.test(push), true);
check("ด่านก่อนเปิดใช้งานจริงมีข้อวันหยุดปีหน้า", /วันหยุดของปีหน้าลงไว้แล้ว/.test(golive), true);

console.log(failed === 0 ? "\nครบทุกข้อ · ถอยคืนธุรกรรมแล้ว" : `\nไม่ผ่าน ${failed} ข้อ · ถอยคืนธุรกรรมแล้ว`);
await sql.end();
process.exit(failed === 0 ? 0 : 1);
