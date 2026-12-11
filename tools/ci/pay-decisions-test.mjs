#!/usr/bin/env node
/*
 * สามข้อที่เจ้าของตัดสินในตั๋ว #53 (รอบที่ 308)
 *
 *   node tools/ci/pay-decisions-test.mjs --url <ฐานข้อมูลทดสอบ>
 *   node tools/ci/pay-decisions-test.mjs --url <ฐานจริง> --allow-prod   (ตรวจของจริง)
 *
 * ทุกอย่างอยู่ในธุรกรรมเดียวแล้วถอยคืน ฐานข้อมูลหลังรันเหมือนก่อนรัน
 * ชี้ไปฐานจริงได้เฉพาะเมื่อใส่ --allow-prod มาเอง เพื่อไม่ให้เผลอ
 *
 * 4. เงินสมทบประกันสังคมปัดเป็นบาท (เดิมปัดสองตำแหน่ง)
 * 5. ค่าน้ำมันรถยนต์สำรอง 5 บาท/กม. ให้ตรงกับค่าตั้งต้นของหน้าเว็บ
 * 6. พักร้อนใช้ได้หลังพ้นทดลองงานเท่านั้น — กันที่วันที่ลา ไม่ใช่แค่สิทธิ์รายปี
 */
import postgres from "postgres";

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const url = arg("--url") || process.env.DB_URL || process.env.DBURL || process.env.DATABASE_URL;
if (!url) { console.error("ต้องบอกที่อยู่ฐานข้อมูล: --url <...>"); process.exit(2); }
if (/supabase\.co|pooler\.supabase/.test(url) && !process.argv.includes("--allow-prod")) {
  console.error("นี่คือฐานจริง — ใส่ --allow-prod มาเองถ้าตั้งใจ (ชุดนี้ถอยคืนทุกครั้ง)");
  process.exit(2);
}

const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
let failed = 0;
const check = (name, got, want) => {
  /* ตัวเลขจากฐานข้อมูลกลับมาเป็นข้อความ ("500.00") เทียบเป็นตัวเลขเมื่อทั้งคู่เป็นตัวเลข */
  const num = typeof want === "number" && Number.isFinite(Number(got));
  const ok = want instanceof RegExp ? want.test(String(got))
    : num ? Number(got) === want : String(got) === String(want);
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(52)} ได้ ${String(got).slice(0, 36).padEnd(36)} ต้องได้ ${want}`);
};

const E = { probat: "00000000-0000-4000-9000-00000000fe01" };

try {
  await sql.begin(async (tx) => {
    const one = async (stmt) => (await tx.unsafe(stmt))[0];

    /* ── ข้อ 4 · ปัดเศษเป็นบาท ── */
    const d = "date '2026-12-01'";
    check("เงินเดือน 10,000 สมทบ 5%", (await one(`select public.ss_amount_on(${d}, 10000, 0.05) r`)).r, 500);
    check("เกินเพดาน 20,000 ตันที่ 875", (await one(`select public.ss_amount_on(${d}, 20000, 0.05) r`)).r, 875);
    /* 9,999 × 5% = 499.95 — ของเดิมตอบ 499.95 ตอนนี้ต้องเป็น 500 */
    check("ค่าที่มีเศษต้องปัดเป็นบาท", (await one(`select public.ss_amount_on(${d}, 9999, 0.05) r`)).r, 500);
    check("ไม่มีค่าจ้างในงวด ไม่ต้องสมทบ", (await one(`select public.ss_amount_on(${d}, 0, 0.05) r`)).r, 0);
    check("เงินสมทบไม่มีทศนิยมเหลือ",
      (await one(`select (public.ss_amount_on(${d}, 12345, 0.05) % 1 = 0) r`)).r, true);

    /* ── ข้อ 5 · ค่าน้ำมันสำรอง ── */
    /*
     * รอบที่ 309 ย้ายอัตราไปไว้ใน fuel_rate_of แล้ว สูตรเงินเดือนจึงไม่มีเลขฝังอีก
     * ตรวจที่กติกาจริง (รถยนต์ได้ 5 ไม่ใช่ 4) แทนการตรวจรูปหน้าตาของโค้ด
     */
    check("ค่าน้ำมันรถยนต์ที่สูตรเงินเดือนใช้คือ 5",
      (await one(`select public.fuel_rate_of('car') r`)).r, 5);
    check("สูตรเงินเดือนไม่ฝังอัตราไว้เอง",
      (await one(`select (pg_get_functiondef(p.oid) not like '%fuelPerKm''], 4)%') r
                   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                  where n.nspname = 'public' and p.proname = 'payroll_lines'`)).r, true);
    /*
     * ค่าที่ใช้อยู่จริงต้องเป็น 5 ด้วย ถ้ามีตั้งไว้
     * ฐานข้อมูลของ CI ไม่มีคีย์นี้ในก้อนตั้งค่า (seed ไม่ได้ใส่) จึงตกไปใช้ค่าสำรอง
     * ซึ่งเป็นสิ่งที่ข้อข้างบนตรวจอยู่แล้ว กรณีนั้นจึงไม่ใช่ความผิด
     */
    check("ค่าน้ำมันที่ตั้งไว้จริง (ถ้ามี) เป็น 5",
      (await one(`select coalesce((data -> 'rates' -> 'fuelPerKm')::text, 'ไม่ได้ตั้งไว้') r
                   from public.system_settings limit 1`)).r, /^(5|ไม่ได้ตั้งไว้)$/);

    /* ── ข้อ 6 · พักร้อนก่อนพ้นทดลองงาน ── */
    check("พักร้อนตั้งเป็นประเภทหลังพ้นทดลองงาน",
      (await one(`select from_probat r from public.leave_types where code = 'ลาพักร้อน'`)).r, true);

    /* พนักงานทดลองงานที่เริ่มงานวันนี้ — พ้นทดลองงานอีก 3 เดือน */
    await tx.unsafe(`insert into public.employees
      (id, emp_no, first_name, last_name, position, pos_key, emp_type, status, started_at, is_demo)
      values ('${E.probat}', 'ZZP1', 'ทดสอบ', 'ทดลองงาน', 'staff', 'graphic', 'probat', 'active', current_date, true)`);
    const ok = await one(`select (current_date + (public.probation_months() || ' months')::interval)::date r`);
    const okAt = ok.r.toISOString().slice(0, 10);

    const file = async (from, to) => {
      try {
        await tx.savepoint(async (sp) => {
          await sp.unsafe(`insert into public.leave_requests
            (employee_id, leave_type, from_date, to_date, days, reason, status, approver_role, submitted_at)
            values ('${E.probat}', 'ลาพักร้อน', date '${from}', date '${to}', 1, 'ทดสอบถอยคืน', 'pending', 'hr', now())`);
        });
        return "ok";
      } catch (e) { return String(e.message).split("\n")[0].slice(0, 36); }
    };
    /* วันทำงานถัดไปที่ยังอยู่ในช่วงทดลองงาน และวันทำงานแรกหลังพ้นทดลองงาน */
    const before = (await one(`select min(w)::text r from public.workdays_in(current_date + 1, date '${okAt}' - 1) w`)).r;
    const after = (await one(`select min(w)::text r from public.workdays_in(date '${okAt}', date '${okAt}' + 20) w`)).r;
    check("ลาพักร้อนตอนยังทดลองงานไม่ได้", await file(before, before), /before_probation/);
    check("ลาพักร้อนหลังพ้นทดลองงานได้", await file(after, after), "ok");
    /* คนละวันกับใบพักร้อนข้างบน ไม่งั้นติดด่านวันซ้อน ไม่ได้วัดสิ่งที่ต้องการ */
    const before2 = (await one(`select min(w)::text r from public.workdays_in(date '${before}' + 1, date '${okAt}' - 1) w`)).r;
    check("ลาป่วยตอนทดลองงานยังได้ตามเดิม",
      await (async () => {
        try {
          await tx.savepoint(async (sp) => {
            await sp.unsafe(`insert into public.leave_requests
              (employee_id, leave_type, from_date, to_date, days, reason, status, approver_role, submitted_at)
              values ('${E.probat}', 'ลาป่วย', date '${before2}', date '${before2}', 1, 'ทดสอบถอยคืน', 'pending', 'hr', now())`);
          });
          return "ok";
        } catch (e) { return String(e.message).split("\n")[0].slice(0, 36); }
      })(), "ok");

    throw new Error("__rollback__");
  });
} catch (e) {
  if (e.message !== "__rollback__") { failed += 1; console.log(`ไม่ผ่าน ชุดทดสอบล้มกลางคัน → ${e.code ?? ""} ${e.message}`); }
}

const left = await sql`select count(*) n from public.employees where emp_no = 'ZZP1'`;
check("ถอยคืนแล้วไม่มีข้อมูลทดสอบค้าง", left[0].n, 0);
await sql.end();
console.log(failed === 0 ? "\nผลรวม: ผ่านทั้งหมด" : `\nผลรวม: ไม่ผ่าน ${failed} ข้อ`);
process.exit(failed === 0 ? 0 : 1);
