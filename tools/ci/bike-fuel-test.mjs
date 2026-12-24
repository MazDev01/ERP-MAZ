#!/usr/bin/env node
/*
 * ค่าน้ำมันแยกตามประเภทรถ (รอบที่ 309 · #53 ข้อ 5 ส่วนที่เหลือ)
 *
 *   node tools/ci/bike-fuel-test.mjs --url <ฐานข้อมูลทดสอบ>
 *   node tools/ci/bike-fuel-test.mjs --url <ฐานจริง> --allow-prod
 *
 * ทุกอย่างอยู่ในธุรกรรมเดียวแล้วถอยคืน ฐานข้อมูลหลังรันเหมือนก่อนรัน
 *
 * เจ้าของกำหนด 11 ธ.ค. 2569: รถยนต์ 5 บาท/กม. · มอเตอร์ไซค์ 2.5 บาท/กม.
 * ใบเก่าที่ไม่มีประเภทรถถือเป็นรถยนต์ ยอดของใบที่จ่ายไปแล้วจึงต้องไม่ขยับ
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
  const num = typeof want === "number" && Number.isFinite(Number(got));
  const ok = want instanceof RegExp ? want.test(String(got))
    : num ? Number(got) === want : String(got) === String(want);
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(50)} ได้ ${String(got).slice(0, 30).padEnd(30)} ต้องได้ ${want}`);
};

try {
  await sql.begin(async (tx) => {
    const one = async (s) => (await tx.unsafe(s))[0];

    /* ── อัตราต่อกิโลเมตร ── */
    check("รถยนต์ 5 บาท/กม.", (await one(`select public.fuel_rate_of('car') r`)).r, 5);
    check("มอเตอร์ไซค์ 2.5 บาท/กม.", (await one(`select public.fuel_rate_of('bike') r`)).r, 2.5);
    check("ค่าที่ไม่รู้จักคิดเป็นรถยนต์", (await one(`select public.fuel_rate_of('รถไฟ') r`)).r, 5);
    check("ไม่ระบุประเภทคิดเป็นรถยนต์", (await one(`select public.fuel_rate_of(null) r`)).r, 5);

    /* ── คอลัมน์และด่านของตาราง ── */
    check("ใบเบิกมีช่องประเภทรถ ค่าตั้งต้นรถยนต์",
      (await one(`select column_default like '%car%' r from information_schema.columns
                   where table_schema='public' and table_name='expense_claims' and column_name='vehicle'`)).r, true);
    /*
     * ต้องใช้พนักงานที่มีอยู่จริงและมีสายอนุมัติใบเบิก (รอบที่ 330)
     * เพราะด่าน guard_claim_route ทำงานก่อนด่านตรวจค่าของตาราง
     * ใบของคนที่ไม่มีสายอนุมัติจะตก no_route ไปก่อน ไม่ทันได้ตรวจประเภทรถ
     */
    const EB = "00000000-0000-4000-9000-0000000000ff";
    await tx.unsafe(`insert into public.employees (id, emp_no, first_name, last_name, position, pos_key, emp_type, status, started_at, is_demo)
      values ('${EB}', 'ZZ08', 'ทดสอบ', 'ประเภทรถ', 'staff', 'graphic', 'full', 'active', date '2026-01-01', true)`);
    const bad = await (async () => {
      try {
        await tx.savepoint(async (sp) => {
          await sp.unsafe(`insert into public.expense_claims (employee_id, month, status, vehicle, approver_role)
            values ('${EB}', '2026-12', 'draft', 'เรือ', 'hr')`);
        });
        return "เข้าได้";
      } catch (e) { return e.code; }
    })();
    check("ประเภทรถนอกสองค่าเข้าไม่ได้", bad, "23514");

    /* ── สูตรเงินเดือนคิดตามประเภทรถของใบ ── */
    check("สูตรเงินเดือนเรียก fuel_rate_on (คิดตามวันเดินทาง) ไม่ได้ฝังเลข",
      (await one(`select (pg_get_functiondef(p.oid) like '%fuel_rate_on(c.vehicle%'
                      and pg_get_functiondef(p.oid) not like '%fuelPerKm''], 5)%') r
                   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                  where n.nspname = 'public' and p.proname = 'payroll_lines'`)).r, true);

    /* ── ยอดที่คิดได้จริงของใบสองประเภท ── */
    const E = "00000000-0000-4000-9000-00000000fb01";
    await tx.unsafe(`insert into public.employees (id, emp_no, first_name, last_name, position, pos_key, emp_type, status, started_at, is_demo)
      values ('${E}', 'ZZ09', 'ทดสอบ', 'น้ำมัน', 'staff', 'graphic', 'full', 'active', date '2026-01-01', true)`);
    const bill = async (veh) => {
      const c = await one(`insert into public.expense_claims (employee_id, month, status, plate, vehicle, approver_role)
        values ('${E}', '2026-12', 'draft', 'ทดสอบ', '${veh}', 'hr') returning id`);
      await tx.unsafe(`insert into public.expense_fuel_rows (claim_id, on_date, place, work, km, note, sort)
        values ('${c.id}', date '2026-12-02', 'ออฟฟิศ–ลูกค้า', 'ทดสอบ', 40, '', 1)`);
      const r = await one(`select sum(f.km * public.fuel_rate_on(c.vehicle, f.on_date)) r
         from public.expense_claims c join public.expense_fuel_rows f on f.claim_id = c.id
        where c.id = '${c.id}'`);
      await tx.unsafe(`delete from public.expense_claims where id = '${c.id}'`);
      return r.r;
    };
    check("ใบรถยนต์ 40 กม. = 200 บาท", await bill("car"), 200);
    check("ใบมอเตอร์ไซค์ 40 กม. = 100 บาท", await bill("bike"), 100);

    /* ── ยื่นใบผ่าน RPC ── */
    check("RPC ยื่นใบรับช่องประเภทรถแล้ว",
      (await one(`select count(*) r from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                   where n.nspname = 'public' and p.proname = 'file_claim'
                     and pg_get_function_identity_arguments(p.oid) like '%p_vehicle%'`)).r, 1);
    check("ไม่เหลือ RPC ตัวเดิมที่ไม่มีประเภทรถ",
      (await one(`select count(*) r from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                   where n.nspname = 'public' and p.proname = 'file_claim'`)).r, 1);

    throw new Error("__rollback__");
  });
} catch (e) {
  if (e.message !== "__rollback__") { failed += 1; console.log(`ไม่ผ่าน ชุดทดสอบล้มกลางคัน → ${e.code ?? ""} ${e.message}`); }
}

const left = await sql`select count(*) n from public.employees where emp_no = 'ZZ09'`;
check("ถอยคืนแล้วไม่มีข้อมูลทดสอบค้าง", left[0].n, 0);
await sql.end();
console.log(failed === 0 ? "\nผลรวม: ผ่านทั้งหมด" : `\nผลรวม: ไม่ผ่าน ${failed} ข้อ`);
process.exit(failed === 0 ? 0 : 1);
