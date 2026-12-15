#!/usr/bin/env node
/*
 * "รับช่วงดูแล" ต้องย้ายเจ้าของจริง (owner_id) ไม่ใช่แค่ชื่อบนจอ
 * คู่มือทดสอบ SAL-P01 (รอบที่ 349)
 *
 *   node --env-file=.env.local tools/qa/r349/owner-move-e2e.mjs
 *
 * อยู่ในธุรกรรมเดียวแล้วถอยคืน ของจริงบนระบบไม่ถูกแตะ
 * ตัว move_customer คัดมาจากไฟล์ไมเกรชัน (ตัด begin/commit) — ต้องตรงกับ
 * supabase/migrations/20261215150001_round349_sales_owner.sql
 */
import postgres from "postgres";
import { readFileSync } from "node:fs";

let bad = 0;
const ok = (id, name, pass, got = "") => {
  if (!pass) bad += 1;
  console.log(`${pass ? "ผ่าน  " : "ไม่ผ่าน"} ${id.padEnd(9)} ${name.padEnd(54)}${got ? " " + got : ""}`);
};

const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false, onnotice: () => {} });
const uid = (k) => `00000000-0000-4000-8000-${String(949100000000 + k)}`;
const eid = (k) => `00000000-0000-4000-9000-${String(949100000000 + k)}`;
const A = 1, B = 2; // พนักงานขายสองคน

const FILE = readFileSync("supabase/migrations/20261215150001_round349_sales_owner.sql", "utf8");
const FIXED = FILE
  .slice(FILE.indexOf("create or replace function public.move_customer"))
  .replace(/\ncommit;\s*$/, "");

try {
  await sql.begin(async (tx) => {
    const mk = async (k, name) => {
      await tx.unsafe(`insert into auth.users (instance_id, id, aud, role, email, encrypted_password, created_at, updated_at)
        values ('00000000-0000-0000-0000-000000000000', '${uid(k)}', 'authenticated', 'authenticated',
                'zz-own-${k}@example.invalid', crypt('x', gen_salt('bf')), now(), now())`);
      await tx.unsafe(`insert into public.employees (id, emp_no, first_name, last_name, position, pos_key, emp_type, status, started_at, is_demo)
        values ('${eid(k)}', 'ZO${k}', 'ขาย', '${name}', 'sales', 'sales', 'full', 'active', date '2026-01-01', true)`);
      await tx.unsafe(`insert into public.user_accounts (user_id, employee_id, username, roles, status, display_name)
        values ('${uid(k)}', '${eid(k)}', 'zz-own-${k}', array['sales'], 'active', 'ขาย ${name}')`);
    };
    await mk(A, "เอ");
    await mk(B, "บี");
    const nameA = "ขาย เอ", nameB = "ขาย บี";
    await tx.unsafe(`insert into public.customers (code, name, owner, owner_id, status)
      values ('ZO-LEAD-001', 'ลูกค้าทดสอบ', '${nameA}', '${eid(A)}', 'รอนัดหมาย')`);
    ok("เตรียม", "พนักงานขายสองคน + ผู้สนใจของคนแรก", true);

    const beB = async () => {
      await tx.unsafe(`set local role authenticated`);
      await tx.unsafe(`select set_config('request.jwt.claims', '{"sub":"${uid(B)}","role":"authenticated"}', true)`);
    };
    const beOwner = async () => {
      await tx.unsafe(`reset role`);
      await tx.unsafe(`select set_config('request.jwt.claims', '', true)`);
    };
    const row = async () =>
      (await tx.unsafe(`select owner, owner_id from public.customers where code = 'ZO-LEAD-001'`))[0];

    /* ── ของเดิม: เปลี่ยนแต่ owner ── */
    await beOwner();
    await tx.unsafe(`update public.customers set owner = '${nameB}' where code = 'ZO-LEAD-001'`);
    const was = await row();
    ok("SAL-P01", "ของเดิม: เปลี่ยนชื่อผู้ดูแลแต่ owner_id ยังเป็นคนเดิม",
      was.owner === nameB && was.owner_id === eid(A), `owner_id=${String(was.owner_id).slice(-4)}`);
    await tx.unsafe(`update public.customers set owner = '${nameA}', owner_id = '${eid(A)}' where code = 'ZO-LEAD-001'`);

    await tx.unsafe(FIXED);

    /* ── หลังแก้: บีรับช่วง ── */
    await beB();
    const r = await tx.unsafe(`select public.move_customer('${(await tx.unsafe(`select id from public.customers where code='ZO-LEAD-001'`))[0].id}', 'owner', '${nameB}', 'รับช่วงแทน') j`);
    await beOwner();
    ok("SAL-P01", "move_customer ตอบสำเร็จ", r[0].j?.ok === true, JSON.stringify(r[0].j));

    const now = await row();
    ok("SAL-P01", "รับช่วงแล้ว owner_id ย้ายเป็นคนที่รับช่วง",
      now.owner === nameB && now.owner_id === eid(B), `owner_id=${String(now.owner_id).slice(-4)} (บี=${eid(B).slice(-4)})`);

    const log = await tx.unsafe(`select kind, from_value, to_value, by_id from public.customer_changes
       where customer_id = (select id from public.customers where code='ZO-LEAD-001') order by at desc limit 1`);
    ok("SAL-P01", "ลงประวัติการเปลี่ยนผู้ดูแลให้ด้วย",
      log[0]?.kind === "owner" && log[0]?.to_value === nameB && log[0]?.by_id === eid(B));

    /* ── ชื่อไม่ตรงทะเบียน → owner_id ว่างไว้ ดีกว่าค้างคนเดิม ── */
    await beB();
    await tx.unsafe(`select public.move_customer('${(await tx.unsafe(`select id from public.customers where code='ZO-LEAD-001'`))[0].id}', 'owner', 'ชื่อที่ไม่มีในทะเบียน', 'ทดสอบ')`);
    await beOwner();
    const ghost = await row();
    ok("SAL-P01", "ผู้ดูแลที่ชื่อไม่ตรงทะเบียน owner_id เป็นค่าว่าง",
      ghost.owner === "ชื่อที่ไม่มีในทะเบียน" && ghost.owner_id === null, `owner_id=${ghost.owner_id}`);

    throw new Error("rollback");
  });
} catch (e) {
  if (!/rollback/.test(String(e.message))) {
    console.error("ไม่ผ่าน  ทำงานไม่จบ:", e.message);
    bad += 1;
  }
}
await sql.end();
console.log(bad ? `\nไม่ผ่าน ${bad} ข้อ` : "\nผ่านทุกข้อ");
process.exit(bad ? 1 : 0);
