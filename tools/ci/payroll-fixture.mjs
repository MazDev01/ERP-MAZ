/*
 * ของใช้ร่วมของชุดตรวจเงินเดือน (รอบที่ 301)
 *
 * ทุกชุดทำในธุรกรรมเดียวแล้วถอยคืนหมด เรียกฟังก์ชันของฐานข้อมูลในบทบาท authenticated
 * แบบเดียวกับที่หน้าเว็บเรียกจริง ไม่ได้แอบอ่านข้างหลังด้วยสิทธิ์ผู้ดูแลเพื่อตัดสินผล
 */
import postgres from "postgres";

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };

/** บัญชีและพนักงานจำลองจาก tools/ci/seed.sql */
export const user = (n) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
export const emp = (n) => `00000000-0000-4000-9000-0000000000${String(n).padStart(2, "0")}`;
export const CEO = "00000000-0000-4000-8000-0000000000ce";
export const GM = user(1);
export const HR = user(2);
export const ACC = user(3);
export const SALES = user(4);
export const PM = user(5);

let failed = 0;
export const check = (name, got, want) => {
  const ok = String(got) === String(want);
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(56)} ได้ ${String(got).padStart(10)}  ต้องได้ ${want}`);
};

/** รันชุดตรวจในธุรกรรมที่ถอยคืน แล้วจบโปรเซสด้วยผลรวม */
export async function run(title, body) {
  const url = arg("--url") || process.env.DB_URL;
  if (!url || /supabase\.co|pooler\.supabase/.test(url)) {
    console.error("ต้องเป็นฐานข้อมูลทดสอบในเครื่อง — ห้ามชี้ไปที่ระบบจริง");
    process.exit(2);
  }
  const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
  try {
    await sql.begin(async (tx) => {
      await body(context(tx), tx);
      throw new Error("ROLLBACK_ON_PURPOSE");
    });
  } catch (e) {
    if (!/ROLLBACK_ON_PURPOSE/.test(String(e.message))) {
      console.error("ล้มกลางทาง:", e.message);
      failed += 1;
    }
  }
  await sql.end();
  console.log(failed === 0 ? `\n${title} — ผ่านทุกข้อ` : `\nไม่ผ่าน ${failed} ข้อ`);
  process.exit(failed === 0 ? 0 : 1);
}

function context(tx) {
  /** คำสั่งหนึ่งชุดในนามผู้ใช้หนึ่งคน · พังก็ถอยแค่คำสั่งนี้ แล้วคืนข้อความผิดพลาด */
  const asUser = async (uid, stmt) => {
    await tx.unsafe("savepoint sp_as");
    try {
      await tx.unsafe("set local role authenticated");
      await tx.unsafe(`select set_config('request.jwt.claims','{"sub":"${uid}","role":"authenticated"}', true)`);
      const r = await tx.unsafe(stmt);
      await tx.unsafe("reset role");
      await tx.unsafe("select set_config('request.jwt.claims','', true)");
      await tx.unsafe("release savepoint sp_as");
      return r;
    } catch (e) {
      await tx.unsafe("rollback to savepoint sp_as");
      return { error: (e.code ?? "-") + " " + String(e.message).split("\n")[0].slice(0, 160) };
    }
  };

  const q = (v) => `'${String(v).replace(/'/g, "''")}'`;
  const json = (v) => `${q(JSON.stringify(v))}::jsonb`;

  /** เรียก RPC ที่คืน jsonb — คืนเป็นก้อนคำตอบ หรือ { ok:false, error } */
  const rpc = async (uid, call) => {
    const r = await asUser(uid, `select ${call} r`);
    return r.error ? { ok: false, error: r.error } : r[0].r;
  };
  /** ผลสั้น ๆ ไว้เทียบ: "ok" หรือเหตุที่ถูกปฏิเสธ */
  const word = (res) => (res.ok ? "ok" : (res.reason ?? res.error));

  /** บรรทัดเงินเดือนที่ฐานข้อมูลคิด (ในนามฝ่ายบุคคล) */
  const lines = async (month, absent = {}) => {
    const r = await asUser(HR, `select * from public.payroll_lines(${q(month)}, '{}'::jsonb, ${json(absent)})`);
    if (r.error) throw new Error("payroll_lines: " + r.error);
    return r;
  };

  /** เคลียร์เดือนทดสอบให้ว่าง (ถอยคืนตอนจบ) */
  const clearMonth = async (...months) => {
    for (const t of ["payslip_lines", "payslips", "payruns", "pay_approvals", "pay_periods", "pay_adjusts", "pay_extras"])
      await tx.unsafe(`delete from public.${t} where month = any($1)`, [months]);
    await tx`delete from public.expense_claims where month = any(${months})`;
    await tx`delete from public.commissions where month = any(${months}) or pay_month = any(${months})`;
  };

  /** ตั้งประเภทการจ้างและเงินเดือนของพนักงานจำลอง */
  const staff = async (id, type, salary) => {
    await tx`update public.employees set emp_type = ${type}, left_at = null where id = ${id}`;
    await tx`delete from public.salary_steps where employee_id = ${id}`;
    await tx`insert into public.salary_steps (employee_id, effective, position, salary)
             values (${id}, '2026-01-01', 'staff', ${salary})`;
  };

  /** ใบเบิกที่อนุมัติแล้ว */
  const claim = async (empId, month, amount, decidedOn) => {
    const [c] = await tx`insert into public.expense_claims
                          (employee_id, month, status, approver_role, decided_by, decided_at)
                         values (${empId}, ${month}, 'approved', 'ceo', ${empId},
                                 ${decidedOn + " 10:00+07"}::timestamptz)
                         returning id`;
    await tx`insert into public.expense_other_rows (claim_id, on_date, kind, item, amount)
             values (${c.id}, ${month + "-10"}::date, 'อื่น ๆ', 'ชุดตรวจเงินเดือน', ${amount})`;
    return c.id;
  };

  const closePeriod = (month, group) => rpc(HR, `public.close_period(${q(month)}, ${q(group)}, '{}'::jsonb)`);

  const totals = async (month, group, absent = {}) => {
    const rows = (await lines(month, absent)).filter((l) => l.pay_group === group);
    const sum = (k) => Math.round(rows.reduce((a, l) => a + Number(l[k]), 0) * 100) / 100;
    return { rows, people: rows.length, net: sum("net"), ss: sum("ss") };
  };

  const send = async (month, group, absent = {}) => {
    const t = await totals(month, group, absent);
    return rpc(HR, `public.send_payroll(${q(month)}, ${q(group)}, ${t.people}, ${t.net}, ${t.ss}, '{}'::jsonb, ${json(absent)})`);
  };
  const decide = (month, group, ok = true, why = "") =>
    rpc(CEO, `public.decide_payroll(${q(month)}, ${q(group)}, ${ok}, ${q(why)})`);

  /** ปิดรอบจ่ายแบบที่หน้าเว็บทำ — ส่งยอดรวมและยอดรายคนที่คิดได้ ณ ตอนกด */
  const close = async (month, group, absent = {}, makeLine = () => ({})) => {
    const t = await totals(month, group, absent);
    const payload = t.rows.map((l) => ({ employee_id: l.employee_id, net: Number(l.net), line: makeLine(l) }));
    return rpc(HR, `public.close_payrun(${q(month)}, ${q(group)}, ${json({ net: t.net })}, ${json(payload)}, '{}'::jsonb, ${json(absent)})`);
  };

  const reopen = (month, group, why = "ชุดตรวจ") =>
    rpc(HR, `public.reopen_payrun(${q(month)}, ${q(group)}, ${q(why)})`);

  /** ปิดรอบเวลา → ส่งยอด → CEO อนุมัติ → ปิดรอบจ่าย */
  const payThrough = async (month, group) => {
    const steps = [await closePeriod(month, group), await send(month, group), await decide(month, group), await close(month, group)];
    return steps.map(word).join(",");
  };

  return { asUser, rpc, word, q, json, lines, totals, clearMonth, staff, claim, closePeriod, send, decide, close, reopen, payThrough };
}
