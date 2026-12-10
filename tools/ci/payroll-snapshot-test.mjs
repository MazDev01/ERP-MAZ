#!/usr/bin/env node
/*
 * ยอดรายคนที่ CEO เซ็น = ยอดที่จ่ายจริง (issue #29 · รอบที่ 302)
 *
 *   node tools/ci/payroll-snapshot-test.mjs --url <ที่อยู่ฐานข้อมูลใน Docker>
 *
 * ของเดิมล็อกแค่ยอดรวมของกลุ่ม ย้ายเงินระหว่างคนแล้วยอดรวมเท่าเดิม จึงปิดรอบผ่าน
 * ทุกอย่างทำในธุรกรรมเดียวแล้วถอยคืนหมด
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
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(54)} ได้ ${String(got).padStart(18)}  ต้องได้ ${want}`);
};

const MONTH = "2026-11";
const G = "month";
const U_HR = "00000000-0000-4000-8000-000000000002";
const U_CEO = "00000000-0000-4000-8000-0000000000ce";

try {
  await sql.begin(async (tx) => {
    await tx`delete from public.payslip_lines where month = ${MONTH}`;
    await tx`delete from public.payslips where month = ${MONTH}`;
    await tx`delete from public.payruns where month = ${MONTH}`;
    await tx`delete from public.pay_approvals where month = ${MONTH}`;
    await tx`delete from public.pay_adjusts where month = ${MONTH}`;
    await tx`delete from public.pay_periods where month = ${MONTH}`;
    await tx`update public.employees set emp_type = 'full' where emp_type = 'probat'`;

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
    const reason = (r) => {
      const v = r.error ? { reason: r.error } : Object.values(r[0])[0];
      return v.ok === true ? "ปิดได้" : (v.reason ?? "ไม่ทราบ");
    };

    const lines = async () =>
      (await asUser(U_HR, `select employee_id, net from public.payroll_lines('${MONTH}') where pay_group = '${G}'`))
        .map((r) => ({ employee_id: r.employee_id, net: Number(r.net), line: {} }));
    const closeIt = async () => {
      const rows = await lines();
      const tot = (await asUser(U_HR, `select * from public.payroll_total('${MONTH}', '${G}')`))[0];
      const payload = JSON.stringify(rows).replace(/'/g, "''");
      return reason(await asUser(U_HR,
        `select public.close_payrun('${MONTH}','${G}', '{"net":${tot.net}}'::jsonb, '${payload}'::jsonb) r`));
    };

    check("ปิดรอบเวลา",
      one(await asUser(U_HR, `select public.close_period('${MONTH}','${G}','{}'::jsonb) r`)), '{"ok":true}');

    const tot0 = (await asUser(U_HR, `select * from public.payroll_total('${MONTH}', '${G}')`))[0];
    check("ส่งยอดให้ CEO",
      one(await asUser(U_HR,
        `select public.send_payroll('${MONTH}','${G}', ${tot0.people}, ${tot0.net}, ${tot0.ss}) r`)), '{"ok":true}');
    check("เก็บยอดรายคนไว้ตอนส่ง",
      (await tx`select count(*)::int n from public.pay_approval_lines
                 where month = ${MONTH} and pay_group = ${G}`)[0].n, Number(tot0.people));
    check("CEO อนุมัติ",
      one(await asUser(U_CEO, `select public.decide_payroll('${MONTH}','${G}', true) r`)), '{"ok":true}');

    /* ── ย้ายเงินระหว่างคน ยอดรวมเท่าเดิม ── */
    const two = await tx`select employee_id from public.pay_approval_lines
                          where month = ${MONTH} and pay_group = ${G} order by employee_id limit 2`;
    if (two.length < 2) throw new Error("กลุ่มนี้มีคนไม่ถึงสองคน");
    const [a, b] = two;
    await tx`insert into public.pay_adjusts (month, employee_id, amount, why)
             values (${MONTH}, ${a.employee_id}, 5000, 'ทดสอบ issue #29')`;
    await tx`insert into public.pay_adjusts (month, employee_id, amount, why)
             values (${MONTH}, ${b.employee_id}, -5000, 'ทดสอบ issue #29')`;

    check("แก้รายการเงินแล้วการอนุมัติเป็นโมฆะ",
      (await tx`select status from public.pay_approvals
                 where month = ${MONTH} and pay_group = ${G}`)[0].status, "draft");
    check("ย้ายเงินระหว่างคนแล้วปิดรอบไม่ได้", await closeIt(), "not_approved");

    /* ── ปลดโมฆะด้วยมือ (จำลองคนที่ยิงคำสั่งตรง) แล้วต้องยังติดด่านรายคน ── */
    await tx`update public.pay_approvals set status = 'approved', decided_at = now()
              where month = ${MONTH} and pay_group = ${G}`;
    check("ตั้งสถานะกลับเป็นอนุมัติเอง ก็ยังติดด่านยอดรายคน", await closeIt(), "approval_stale_line");

    /* ── เอารายการที่ย้ายเงินออก ยอดรายคนกลับมาตรง ── */
    await tx`delete from public.pay_adjusts where month = ${MONTH}`;
    await tx`update public.pay_approvals set status = 'approved', decided_at = now()
              where month = ${MONTH} and pay_group = ${G}`;
    check("ยอดรายคนตรงกับที่เซ็น ปิดได้ตามปกติ", await closeIt(), "ปิดได้");

    /* ── สลิปติดลบ และวันขาดงานติดลบ ── */
    await tx`delete from public.payslip_lines where month = ${MONTH}`;
    await tx`delete from public.payslips where month = ${MONTH}`;
    await tx`delete from public.payruns where month = ${MONTH}`;
    await tx`insert into public.pay_adjusts (month, employee_id, amount, why)
             values (${MONTH}, ${a.employee_id}, -999999, 'ทดสอบ issue #29 ติดลบ')`;
    const tot1 = (await asUser(U_HR, `select * from public.payroll_total('${MONTH}', '${G}')`))[0];
    await asUser(U_HR, `select public.send_payroll('${MONTH}','${G}', ${tot1.people}, ${tot1.net}, ${tot1.ss})`);
    await asUser(U_CEO, `select public.decide_payroll('${MONTH}','${G}', true)`);
    check("สลิปติดลบปิดรอบไม่ได้", await closeIt(), "net_negative");

    check("วันขาดงานติดลบส่งอนุมัติไม่ได้",
      reason(await asUser(U_HR,
        `select public.send_payroll('${MONTH}','${G}', 1, 0, 0, '{}'::jsonb, '{"${a.employee_id}": -3}'::jsonb) r`)),
      "absent_negative");

    throw new Error("ROLLBACK_ON_PURPOSE");
  });
} catch (e) {
  if (!/ROLLBACK_ON_PURPOSE/.test(String(e.message))) {
    console.error("ล้มกลางทาง:", e.message);
    failed += 1;
  }
}

const left = (await sql`select count(*)::int n from public.pay_adjusts where month = ${MONTH}`)[0].n;
check("ถอยคืนหมด ไม่เหลือรายการทดสอบ", left, 0);

await sql.end();
console.log(failed === 0 ? "\nยอดรายคนที่ CEO เซ็นถูกล็อกจริง — ผ่านทุกข้อ" : `\nไม่ผ่าน ${failed} ข้อ`);
process.exit(failed === 0 ? 0 : 1);
