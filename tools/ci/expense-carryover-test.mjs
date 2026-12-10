#!/usr/bin/env node
/*
 * ใบเบิกต้องไม่หายระหว่างรอบ (รอบที่ 300)
 *
 *   node tools/ci/expense-carryover-test.mjs --url <ที่อยู่ฐานข้อมูลใน Docker พอร์ต 55432>
 *
 * payroll_lines นับใบเบิกที่ยังไม่จ่ายเฉพาะใบที่อนุมัติไม่เกินวันตัดรอบ
 * แต่ close_payrun ของเดิมประทับ paid_in ให้ทุกใบที่อนุมัติและเดือน <= รอบนี้
 * ใบที่อนุมัติหลังวันตัดรอบจึงไม่เข้าสลิปรอบนี้ และถูกตีว่าจ่ายแล้วจนไม่เข้ารอบถัดไปด้วย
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
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(52)} ได้ ${String(got).padStart(10)}  ต้องได้ ${want}`);
};

const MONTH = "2026-11";      // รอบ 26 ต.ค. – 25 พ.ย. 2569
const NEXT = "2026-12";
const LATE_DECIDED = "2026-11-26";  // อนุมัติหลังวันตัดรอบหนึ่งวัน
const IN_DECIDED = "2026-11-20";    // อนุมัติก่อนวันตัดรอบ
const AMOUNT = 777;

const U_HR = "00000000-0000-4000-8000-000000000002";
const U_CEO = "00000000-0000-4000-8000-0000000000ce";

try {
  await sql.begin(async (tx) => {
    /* ── ผู้เล่น: คนกลุ่มรายเดือนหนึ่งคน คนกลุ่มรายวันหนึ่งคน ── */
    /* เดือนทดสอบต้องว่าง — ลบของเดิมในธุรกรรมนี้ แล้วถอยคืนทั้งหมดตอนจบ */
    await tx`delete from public.payslip_lines where month = ${MONTH}`;
    await tx`delete from public.payslips where month = ${MONTH}`;
    await tx`delete from public.payruns where month = ${MONTH}`;
    await tx`delete from public.pay_approvals where month = ${MONTH}`;
    await tx`delete from public.pay_periods where month = ${MONTH}`;
    await tx`delete from public.expense_claims where month in (${MONTH}, ${NEXT})`;

    /*
     * กลุ่มจ่าย: ทดลองงาน (probat) = รายวัน · ที่เหลือ = รายเดือน (ชุดเดียวกับ payroll_lines)
     * ฐานข้อมูลใน CI มีแต่คนประจำ จึงตั้งคนหนึ่งเป็นทดลองงานเองในธุรกรรมที่ถอยคืน
     */
    const pick = await tx`select id, emp_no from public.employees
                           where emp_type <> 'intern' and left_at is null
                           order by emp_no limit 2`;
    if (pick.length < 2) throw new Error("ฐานข้อมูลทดสอบมีพนักงานไม่ถึงสองคน");
    const [mon, day] = pick;
    await tx`update public.employees set emp_type = 'full'   where id = ${mon.id}`;
    await tx`update public.employees set emp_type = 'probat' where id = ${day.id}`;
    console.log(`คนรายเดือน ${mon.emp_no} · คนรายวัน ${day.emp_no} · รอบ ${MONTH} (ตัดรอบ 25)`);

    const mkClaim = async (emp, decided) => {
      const [c] = await tx`insert into public.expense_claims
                            (employee_id, month, status, approver_role, decided_by, decided_at)
                           values (${emp}, ${MONTH}, 'approved', 'ceo', ${emp},
                                   ${decided + " 10:00+07"}::timestamptz)
                           returning id`;
      await tx`insert into public.expense_other_rows (claim_id, on_date, kind, item, amount)
               values (${c.id}, ${MONTH + "-10"}::date, 'อื่น ๆ', 'ทดสอบรอบที่ 300', ${AMOUNT})`;
      return c.id;
    };
    const lateClaim = await mkClaim(mon.id, LATE_DECIDED);
    const dayClaim = await mkClaim(day.id, IN_DECIDED);

    const cut = (await tx`select public.cycle_to(${MONTH}) d`)[0].d.toISOString().slice(0, 10);
    check("วันตัดรอบของเดือนนี้", cut, "2026-11-25");

    /* ── ในฐานะฝ่ายบุคคล ── */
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
        return { error: (e.code ?? "-") + " " + String(e.message).slice(0, 120) };
      }
    };
    const one = (r) => (r.error ? r.error : JSON.stringify(Object.values(r[0])[0]));

    /* ── ข้อ 1: ใบที่อนุมัติหลังวันตัดรอบ ไม่เข้าสลิปรอบนี้ (กติกาของรอบที่ 291) ── */
    const linesNow = await asUser(U_HR, `select * from public.payroll_lines('${MONTH}')`);
    if (linesNow.error) throw new Error("payroll_lines: " + linesNow.error);
    const lineOf = (id, rows) => rows.find((l) => l.employee_id === id);
    check("ใบอนุมัติหลังวันตัดรอบ ไม่เข้าสลิปรอบนี้", Number(lineOf(mon.id, linesNow)?.reimb ?? -1), 0);
    check("ใบของคนรายวันอนุมัติทัน เข้าสลิปรอบนี้", Number(lineOf(day.id, linesNow)?.reimb ?? -1), AMOUNT);

    /* ── ปิดรอบเวลา → CEO อนุมัติ → ปิดเงินเดือน เฉพาะกลุ่มรายเดือน ── */
    const G = "month";
    const tot = (await asUser(U_HR, `select * from public.payroll_total('${MONTH}', '${G}')`))[0];
    check("ปิดรอบเวลากลุ่มรายเดือน",
      one(await asUser(U_HR, `select public.close_period('${MONTH}','${G}','{}'::jsonb) r`)), '{"ok":true}');
    check("ส่งยอดให้ CEO",
      one(await asUser(U_HR, `select public.send_payroll('${MONTH}','${G}', ${tot.people}, ${tot.net}, ${tot.ss}) r`)),
      '{"ok":true}');
    check("CEO อนุมัติ",
      one(await asUser(U_CEO, `select public.decide_payroll('${MONTH}','${G}', true) r`)), '{"ok":true}');

    const rows = (await asUser(U_HR, `select employee_id, net from public.payroll_lines('${MONTH}') where pay_group = '${G}'`))
      .map((r) => ({ employee_id: r.employee_id, net: Number(r.net), line: {} }));
    const payload = JSON.stringify(rows).replace(/'/g, "''");
    const closed = one(await asUser(U_HR,
      `select public.close_payrun('${MONTH}','${G}', '{"net":${tot.net}}'::jsonb, '${payload}'::jsonb) r`));
    check("ปิดเงินเดือนกลุ่มรายเดือน", /"ok":true/.test(closed) ? "ปิดได้" : closed, "ปิดได้");

    /* ── ข้อ 2: ใบที่ตกรอบต้องยังไม่ถูกประทับว่าจ่ายแล้ว ── */
    const paidOf = async (id) =>
      (await tx`select paid_in from public.expense_claims where id = ${id}`)[0].paid_in ?? "ยังไม่จ่าย";
    check("ใบที่ตกรอบยังไม่ถูกตีว่าจ่ายแล้ว", await paidOf(lateClaim), "ยังไม่จ่าย");
    check("ปิดกลุ่มรายเดือนแล้วใบของคนรายวันต้องไม่ถูกประทับ", await paidOf(dayClaim), "ยังไม่จ่าย");

    /* ── ข้อ 3: รอบถัดไปต้องเห็นเงินก้อนนี้ ── */
    const linesNext = await asUser(U_HR, `select * from public.payroll_lines('${NEXT}')`);
    check("ใบที่ตกรอบไปโผล่ในรอบถัดไป", Number(lineOf(mon.id, linesNext)?.reimb ?? -1), AMOUNT);

    throw new Error("ROLLBACK_ON_PURPOSE");
  });
} catch (e) {
  if (!/ROLLBACK_ON_PURPOSE/.test(String(e.message))) {
    console.error("ล้มกลางทาง:", e.message);
    failed += 1;
  }
}

/* ฐานข้อมูลต้องไม่เหลือร่องรอย */
const left = (await sql`select count(*)::int n from public.expense_claims where month in (${MONTH}, ${NEXT})`)[0].n;
check("ถอยคืนหมด ไม่เหลือใบเบิกของเดือนทดสอบ", left, 0);

await sql.end();
console.log(failed === 0 ? "\nใบเบิกไม่หายระหว่างรอบ — ผ่านทุกข้อ" : `\nไม่ผ่าน ${failed} ข้อ`);
process.exit(failed === 0 ? 0 : 1);
