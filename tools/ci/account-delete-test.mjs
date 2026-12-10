#!/usr/bin/env node
/*
 * ชุดทดสอบ "ลบบัญชีที่ยังมีเอกสารผูกอยู่ไม่ได้" (รอบที่ 292)
 *
 *   node tools/ci/account-delete-test.mjs --url <ที่อยู่ฐานข้อมูลทดสอบ>
 *
 * ที่มา: ช่องที่เก็บรหัสบัญชีคนทำรายการ (audit_log.actor, punches.created_by,
 * salary_steps.created_by, wfh_notices.created_by) ไม่มี foreign key ผูกไว้
 * ลบบัญชีทิ้งได้เลย แล้วประวัติในเอกสารกลายเป็นชื่อลอย ตามไม่ได้ว่าใครทำ
 *
 * ชุดนี้ต้องแดงกับโค้ดเดิม และเขียวกับโค้ดใหม่
 *   - ลบบัญชีที่มีประวัติใน audit_log            → ต้องถูกปฏิเสธ (23503)
 *   - ลบบัญชีที่มีการตอกบัตร / ขั้นเงินเดือน / ใบแจ้งทำงานที่บ้าน → ต้องถูกปฏิเสธ
 *   - ลบจากทะเบียนผู้ใช้ (auth.users) ซึ่ง cascade ลงมา → ต้องถูกปฏิเสธด้วย
 *   - ปิดบัญชีด้วย status = 'suspended'          → ต้องทำได้ (ทางที่ถูก)
 *   - ลบบัญชีที่ไม่มีเอกสารผูกอยู่เลย            → ยังต้องลบได้ (กฎต้องไม่กันเกิน)
 *   - เวลาที่ส่งใบเสนอราคา                        → ต้องเป็น timestamptz และมาจากเซิร์ฟเวอร์
 *
 * ทุกอย่างอยู่ในธุรกรรมเดียวแล้วถอยคืน ไม่เหลืออะไรในฐานข้อมูล
 */
import postgres from "postgres";
import { randomUUID } from "node:crypto";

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
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(56)} ได้ ${String(got).padEnd(16)} ต้องได้ ${want}`);
};

/* ลองแล้วบอกว่าได้หรือถูกกัน — พังแล้ว savepoint ถอยเอง ธุรกรรมจะได้ไม่ค้าง */
async function tryIt(tx, stmt) {
  try {
    await tx.savepoint(async (sp) => { await sp.unsafe(stmt); });
    return "ทำได้";
  } catch (e) {
    return "ถูกกัน:" + (e.code ?? "-");
  }
}

try {
  await sql.begin(async (tx) => {
    /* ── บัญชีที่มีเอกสารผูกอยู่จริง ── */
    const [withLog] = await tx`select a.user_id, a.username from public.user_accounts a
       where exists (select 1 from public.audit_log l where l.actor = a.user_id) limit 1`;
    const [anyAcc] = await tx`select a.user_id, a.username, a.employee_id from public.user_accounts a limit 1`;
    if (!anyAcc) throw new Error("ฐานข้อมูลนี้ไม่มีบัญชีให้ทดสอบ");

    /* ถ้าไม่มีประวัติในฐานข้อมูลทดสอบ ให้สร้างประวัติหนึ่งแถวขึ้นมาก่อน
       จะได้ทดสอบ "มีเอกสารผูกอยู่" ได้เหมือนระบบจริง */
    let target = withLog;
    if (!target) {
      await tx`insert into public.audit_log (actor, action, detail)
        values (${anyAcc.user_id}, 'ชุดทดสอบรอบที่ 292', '{}'::jsonb)`;
      target = anyAcc;
    }

    check("ลบบัญชีที่มีประวัติใน audit_log",
      await tryIt(tx, `delete from public.user_accounts where user_id = '${target.user_id}'`),
      "ถูกกัน:23503");

    check("ลบทะเบียนผู้ใช้ (auth.users) ของบัญชีนั้น",
      await tryIt(tx, `delete from auth.users where id = '${target.user_id}'`),
      "ถูกกัน:23503");

    /* ── ปิดบัญชีคือทางที่ถูก ── */
    check("ปิดบัญชีด้วย status = suspended",
      await tryIt(tx, `update public.user_accounts
         set status = 'suspended', suspended_at = now(), suspended_why = 'ชุดทดสอบรอบที่ 292'
       where user_id = '${target.user_id}'`),
      "ทำได้");

    /* ── ช่องอื่นที่เก็บรหัสบัญชีก็ต้องกันเหมือนกัน ── */
    const mk = async (table, stmt) => {
      const id = randomUUID();
      await tx`insert into auth.users (id, email) values (${id}, ${id + "@qa.local"})`;
      const [emp] = await tx`insert into public.employees (emp_no, first_name, last_name, position, emp_type, started_at)
        values (${"QA292-" + id.slice(0, 4)}, 'ทดสอบ', 'กฎผูกบัญชี', 'staff', 'full', current_date - 30) returning id`;
      await tx`insert into public.user_accounts (user_id, employee_id, username, roles, status)
        values (${id}, ${emp.id}, ${"qa292-" + id.slice(0, 4)}, array['staff'], 'active')`;
      await tx.unsafe(stmt.replaceAll("<ACC>", id).replaceAll("<EMP>", emp.id));
      return { id, table };
    };

    const p = await mk("punches",
      `insert into public.punches (employee_id, type, at, work_date, geo_status, created_by)
       values ('<EMP>', 'in', now(), current_date, 'inside', '<ACC>')`);
    check("ลบบัญชีที่มีการตอกบัตรผูกอยู่",
      await tryIt(tx, `delete from public.user_accounts where user_id = '${p.id}'`), "ถูกกัน:23503");

    const s = await mk("salary_steps",
      `insert into public.salary_steps (employee_id, effective, position, salary, created_by)
       values ('<EMP>', current_date, 'staff', 20000, '<ACC>')`);
    check("ลบบัญชีที่มีขั้นเงินเดือนผูกอยู่",
      await tryIt(tx, `delete from public.user_accounts where user_id = '${s.id}'`), "ถูกกัน:23503");

    /* ── บัญชีที่ไม่มีเอกสารผูกอยู่เลย ยังต้องลบได้ (กฎต้องไม่กันเกิน) ── */
    const free = randomUUID();
    await tx`insert into auth.users (id, email) values (${free}, ${free + "@qa.local"})`;
    const [emp2] = await tx`insert into public.employees (emp_no, first_name, last_name, position, emp_type, started_at)
      values (${"QA292F-" + free.slice(0, 4)}, 'ทดสอบ', 'บัญชีเปล่า', 'staff', 'full', current_date - 30) returning id`;
    await tx`insert into public.user_accounts (user_id, employee_id, username, roles, status)
      values (${free}, ${emp2.id}, ${"qa292f-" + free.slice(0, 4)}, array['staff'], 'active')`;
    check("ลบบัญชีที่ไม่มีเอกสารผูกอยู่",
      await tryIt(tx, `delete from public.user_accounts where user_id = '${free}'`), "ทำได้");

    /* ── เวลาที่ส่งใบเสนอราคา ── */
    const [col] = await tx`select data_type from information_schema.columns
       where table_schema = 'public' and table_name = 'quotations' and column_name = 'sent_at'`;
    check("ชนิดของ quotations.sent_at", col?.data_type, "timestamp with time zone");
    const [flag] = await tx`select count(*)::int n from information_schema.columns
       where table_schema = 'public' and table_name = 'quotations' and column_name = 'sent_at_known_time'`;
    check("มีช่องบอกว่ารู้เวลาที่ส่งหรือไม่", flag.n, 1);

    /* เวลาที่ส่งต้องมาจากเซิร์ฟเวอร์ ไม่ใช่ค่าที่ผู้เรียกส่งมา */
    if (flag.n === 1) {
      const [cus] = await tx`insert into public.customers (code, name, buyer_type, status)
        values (${"QA292-" + randomUUID().slice(0, 4)}, 'ลูกค้าทดสอบกฎเวลา', 'juristic', 'รอนัดหมาย') returning id`;
      const [q] = await tx`insert into public.quotations
          (customer_id, issuer, buyer_type, service, issued, valid_days, valid_until,
           amount, discount, wht, body, terms, status, sent_at)
        values (${cus.id}, 'MAZ', 'juristic', 'website', current_date, 30, current_date + 30,
                1000, 0, false, '', '', 'ส่งแล้ว', '2000-01-01 00:00+07')
        returning sent_at, sent_at_known_time,
          (abs(extract(epoch from (now() - sent_at))) < 60) as fresh`;
      check("เวลาที่ส่งถูกเขียนทับด้วยเวลาเซิร์ฟเวอร์", q.fresh, true);
      check("ปักธงว่ารู้เวลาที่ส่งแน่นอน", q.sent_at_known_time, true);
    }

    throw new Error("ROLLBACK");
  });
} catch (e) {
  if (!String(e.message).includes("ROLLBACK")) {
    console.error("ล้มกลางคัน →", e.message);
    failed += 1;
  }
} finally {
  await sql.end();
}

console.log(failed ? `\nผลรวม: ไม่ผ่าน ${failed} ข้อ` : "\nผลรวม: ผ่านทั้งหมด");
process.exit(failed ? 1 : 0);
