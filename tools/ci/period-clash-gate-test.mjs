#!/usr/bin/env node
/*
 * ด่าน "ลาชนตอกบัตรต้องยืนยันก่อนปิดรอบ" ต้องกันได้จริง (รอบที่ 302 · issue #56)
 *
 *   node tools/ci/period-clash-gate-test.mjs --url <ที่อยู่ฐานข้อมูลใน Docker พอร์ต 55433>
 *
 * ของเดิมด่านเป็น trigger before update on pay_periods อย่างเดียว
 * แต่ close_period ปิดรอบครั้งแรกด้วย INSERT ... on conflict do update
 * ครั้งแรกจึงเป็น INSERT แท้ ๆ trigger ไม่ทำงาน ปิดรอบหลุดไปทั้งที่ยังมีวันชนค้าง
 * และของเดิมยังนับวันชนด้วยเดือนปฏิทิน ไม่ใช่รอบ 26–25 วันต้นรอบจึงหลุดด้วย
 *
 * ทุกอย่างทำในธุรกรรมเดียวแล้วถอยคืนหมด ฐานข้อมูลหลังรันต้องเหมือนก่อนรัน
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
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(54)} ได้ ${String(got).padStart(12)}  ต้องได้ ${want}`);
};

const MONTH = "2026-11";          // รอบ 26 ต.ค. – 25 พ.ย. 2569
const G = "month";
const DAY_MID = "2026-11-20";     // วันชนกลางรอบ (อยู่ในเดือนปฏิทินเดียวกัน)
const DAY_HEAD = "2026-10-28";    // วันชนต้นรอบ (อยู่ในเดือนปฏิทินก่อนหน้า)
const U_HR = "00000000-0000-4000-8000-000000000002";

try {
  await sql.begin(async (tx) => {
    /* ── ล้างช่วงทดสอบให้สะอาด ทุกอย่างถอยคืนตอนจบ ── */
    await tx`delete from public.pay_periods where month = ${MONTH}`;
    await tx`delete from public.punches where work_date between '2026-10-01' and '2026-12-31'`;
    await tx`delete from public.leave_requests
              where from_date <= '2026-12-31' and to_date >= '2026-10-01'`;

    const [emp] = await tx`select id, emp_no from public.employees
                            where emp_type <> 'intern' and left_at is null
                            order by emp_no limit 1`;
    if (!emp) throw new Error("ฐานข้อมูลทดสอบไม่มีพนักงาน");

    const clashOn = async (d, no) => {
      await tx`insert into public.leave_requests
                (no, employee_id, leave_type, from_date, to_date, days, reason,
                 status, approver_role, decided_at)
               values (${no}, ${emp.id}, 'ลาป่วย', ${d}::date, ${d}::date, 1, 'ทดสอบ issue #56',
                       'approved', 'hr', now())`;
      await tx`insert into public.punches (employee_id, type, at, work_date, note, by_hr, hr_why)
               values (${emp.id}, 'in', ${d + " 08:30+07"}::timestamptz, ${d}::date,
                       'ทดสอบ issue #56', true, 'ทดสอบ')`;
    };

    const asUser = async (uid, stmt) => {
      await tx.unsafe("savepoint sp_as");
      try {
        await tx.unsafe("set local role authenticated");
        await tx.unsafe(`select set_config('request.jwt.claims','{"sub":"${uid}","role":"authenticated"}', true)`);
        const r = await tx.unsafe(stmt);
        await tx.unsafe("reset role");
        await tx.unsafe("release savepoint sp_as");
        return r;
      } catch (e) {
        await tx.unsafe("rollback to savepoint sp_as");
        return { error: (e.code ?? "-") + " " + String(e.message).slice(0, 160) };
      }
    };
    const closeIt = async () => {
      const r = await asUser(U_HR, `select public.close_period('${MONTH}','${G}','{}'::jsonb) r`);
      if (r.error) return /ปิดรอบเวลาไม่ได้/.test(r.error) ? "ถูกกัน" : "พังด้วยเหตุอื่น: " + r.error;
      const v = JSON.stringify(Object.values(r[0])[0]);
      return /"ok":true/.test(v) ? "ปิดได้" : "ถูกกัน (" + v + ")";
    };
    const closedNow = async () =>
      (await tx`select count(*)::int n from public.pay_periods
                 where month = ${MONTH} and pay_group = ${G} and closed`)[0].n;

    /* ── ข้อ 1: วันชนกลางรอบ · ปิดรอบ "ครั้งแรก" ต้องถูกปฏิเสธ ── */
    await clashOn(DAY_MID, "LV-T56-1");
    check("นับวันชนในรอบได้", (await tx`select public.leave_clash_count(
      (public.cycle_to(${MONTH}) - interval '1 month' + interval '1 day')::date,
      public.cycle_to(${MONTH})) n`)[0].n, 1);
    check("ปิดรอบครั้งแรกทั้งที่ยังมีวันชน", await closeIt(), "ถูกกัน");
    check("ไม่มีแถวรอบที่ปิดค้างไว้", await closedNow(), 0);

    /* ── ข้อ 2: ยืนยันวันชนแล้วต้องปิดได้ ── */
    await tx`insert into public.leave_clash_ok (employee_id, on_date, why, by_name)
             values (${emp.id}, ${DAY_MID}::date, 'ทดสอบ', 'ทดสอบ')`;
    check("ยืนยันครบแล้วปิดรอบได้", await closeIt(), "ปิดได้");

    /* ── ข้อ 3: วันชนต้นรอบ (เดือนปฏิทินก่อนหน้า) ก็ต้องกัน ── */
    await tx`delete from public.pay_periods where month = ${MONTH}`;
    await clashOn(DAY_HEAD, "LV-T56-2");
    check("ปิดรอบทั้งที่วันชนอยู่ต้นรอบ (26–31 ของเดือนก่อน)", await closeIt(), "ถูกกัน");

    /* ── ข้อ 4: ปิดรอบรอบที่สอง (มีแถวอยู่แล้วแต่ยังไม่ปิด) ก็ต้องกัน ── */
    await tx`delete from public.pay_periods where month = ${MONTH}`;
    await tx`insert into public.pay_periods (month, pay_group, closed) values (${MONTH}, ${G}, false)`;
    check("ปิดรอบตอนมีแถวเปิดอยู่แล้ว", await closeIt(), "ถูกกัน");

    /* ── ข้อ 5: ไม่มีวันชนเลย ต้องปิดได้ตามปกติ ── */
    await tx`delete from public.pay_periods where month = ${MONTH}`;
    await tx`delete from public.punches where work_date between '2026-10-01' and '2026-12-31'`;
    check("ไม่มีวันชน ปิดรอบได้ปกติ", await closeIt(), "ปิดได้");

    throw new Error("ROLLBACK_ON_PURPOSE");
  });
} catch (e) {
  if (!/ROLLBACK_ON_PURPOSE/.test(String(e.message))) {
    console.error("ล้มกลางทาง:", e.message);
    failed += 1;
  }
}

/* ฐานข้อมูลต้องไม่เหลือร่องรอย */
const left = (await sql`select count(*)::int n from public.leave_requests where no like 'LV-T56-%'`)[0].n;
check("ถอยคืนหมด ไม่เหลือใบลาทดสอบ", left, 0);

await sql.end();
console.log(failed === 0 ? "\nด่านลาชนตอกบัตรกันได้จริง — ผ่านทุกข้อ" : `\nไม่ผ่าน ${failed} ข้อ`);
process.exit(failed === 0 ? 0 : 1);
