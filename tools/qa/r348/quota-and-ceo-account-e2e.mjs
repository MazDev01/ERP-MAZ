#!/usr/bin/env node
/*
 * สิทธิ์ลารายคนมีผลกับเงินเดือน + ผู้บริหารจัดการบัญชีผู้ใช้ได้
 * คู่มือทดสอบ HRM-P02 / HRM-P05 (รอบที่ 348)
 *
 *   node --env-file=.env.local tools/qa/r348/quota-and-ceo-account-e2e.mjs
 *
 * ทั้งหมดอยู่ในธุรกรรมเดียวแล้วถอยคืน ของจริงบนระบบไม่ถูกแตะ
 * ห้ามเอาไฟล์ไมเกรชันมารันในธุรกรรมนี้ — ไฟล์ไมเกรชันของโปรเจคห่อด้วย begin/commit
 * ตัวที่แก้จึงคัดมาไว้ในไฟล์นี้ตรง ๆ (ต้องตรงกับ 20261215140001_round348_self_edit_and_editor.sql)
 */
import postgres from "postgres";
import { readFileSync } from "node:fs";

let bad = 0;
const ok = (id, name, pass, got = "") => {
  if (!pass) bad += 1;
  console.log(`${pass ? "ผ่าน  " : "ไม่ผ่าน"} ${id.padEnd(9)} ${name.padEnd(58)}${got ? " " + got : ""}`);
};

const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false, onnotice: () => {} });
const uid = (k) => `00000000-0000-4000-8000-${String(948400000000 + k)}`;
const eid = (k) => `00000000-0000-4000-9000-${String(948400000000 + k)}`;
const HRM = 1, CEO = 2, MAN = 3;

/* คัดเฉพาะสองฟังก์ชันกับนโยบายที่รอบนี้แก้ ออกมาจากไฟล์ไมเกรชัน (ตัด begin/commit ทิ้ง) */
const FILE = readFileSync("supabase/migrations/20261215140001_round348_self_edit_and_editor.sql", "utf8");
const cut = (from, to) => {
  const a = FILE.indexOf(from);
  const b = to ? FILE.indexOf(to, a) : FILE.length;
  if (a < 0) throw new Error(`หาไม่เจอในไฟล์ไมเกรชัน: ${from}`);
  return FILE.slice(a, b < 0 ? FILE.length : b);
};
const FIXED = [
  cut("create or replace function public.can_set_account", "/*\n * HRM-P02"),
  cut("create or replace function public.leave_quota_base", "\ncommit;"),
]
  .join("\n")
  .replace(/^\s*commit;\s*$/gm, "");
const POLICY = `
drop policy if exists accounts_read on public.user_accounts;
create policy accounts_read on public.user_accounts for select
  using (user_id = auth.uid() or public.has_role('hr') or public.has_role('ceo'));`;

try {
  await sql.begin(async (tx) => {
    const mk = async (k, role, name) => {
      await tx.unsafe(`insert into auth.users (instance_id, id, aud, role, email, encrypted_password, created_at, updated_at)
        values ('00000000-0000-0000-0000-000000000000', '${uid(k)}', 'authenticated', 'authenticated',
                'zz-quota-${k}@example.invalid', crypt('x', gen_salt('bf')), now(), now())`);
      await tx.unsafe(`insert into public.employees (id, emp_no, first_name, last_name, position, pos_key, emp_type, status, started_at, is_demo)
        values ('${eid(k)}', 'ZQ${k}', 'ทดสอบ', '${name}', '${role}', '${role}', 'full', 'active', date '2026-01-01', true)`);
      await tx.unsafe(`insert into public.user_accounts (user_id, employee_id, username, roles, status, display_name)
        values ('${uid(k)}', '${eid(k)}', 'zz-quota-${k}', array['${role}'], 'active', 'ทดสอบ ${name}')`);
    };
    await mk(HRM, "hr", "บุคคล");
    await mk(CEO, "ceo", "ผู้บริหาร");
    await mk(MAN, "staff", "ทีมงาน");
    ok("เตรียม", "ฝ่ายบุคคล ผู้บริหาร และทีมงาน อย่างละหนึ่งคน", true);

    const be = async (k) => {
      await tx.unsafe(`set local role authenticated`);
      await tx.unsafe(`select set_config('request.jwt.claims', '{"sub":"${uid(k)}","role":"authenticated"}', true)`);
    };
    const beOwner = async () => {
      await tx.unsafe(`reset role`);
      await tx.unsafe(`select set_config('request.jwt.claims', '', true)`);
    };
    const quota = async () =>
      Number(
        (await tx.unsafe(`select public.leave_quota_base('${eid(MAN)}', 'ลาพักร้อน', 2569) q`))[0].q,
      );
    const guard = async (k, target) => {
      await be(k);
      const [r] = await tx.unsafe(`select public.can_set_account('${target}') r`);
      await beOwner();
      return r.r;
    };

    /* ── ของเดิม ── */
    await tx.unsafe(`update public.employees set leave_days = '{"ลาพักร้อน": 12}'::jsonb where id = '${eid(MAN)}'`);
    const was = await quota();
    ok("HRM-P02", "ของเดิม: ตั้งสิทธิ์ลาให้คนนี้ 12 วัน แต่เงินเดือนยังใช้ค่ากลาง", was !== 12, `ได้ ${was} วัน`);
    const wasCeo = await guard(CEO, eid(MAN));
    ok("HRM-P05", "ของเดิม: ผู้บริหารจัดการบัญชีผู้ใช้ไม่ได้", wasCeo === "not_hr", String(wasCeo));

    await tx.unsafe(FIXED);
    await tx.unsafe(POLICY);

    /* ── หลังแก้ ── */
    ok("HRM-P02", "สิทธิ์ลาที่ตั้งเฉพาะคน มีผลกับฝั่งเงินเดือนแล้ว", (await quota()) === 12, "12 วัน");

    await tx.unsafe(`update public.employees set leave_days = '{}'::jsonb where id = '${eid(MAN)}'`);
    const flat = await quota();
    ok("HRM-P02", "ไม่ได้ตั้งเฉพาะคน ยังใช้ค่ากลางเหมือนเดิม", flat === was, `${flat} วัน`);

    await tx.unsafe(`insert into public.leave_entitlements (employee_id, leave_type, year_be, days)
      values ('${eid(MAN)}', 'ลาพักร้อน', 2569, 9)`);
    ok("HRM-P02", "สิทธิ์ที่ยกมาจากระบบเดิม (leave_entitlements) ยังใช้ได้", (await quota()) === 9, "9 วัน");

    await tx.unsafe(`update public.employees set leave_days = '{"ลาพักร้อน": 12}'::jsonb where id = '${eid(MAN)}'`);
    ok("HRM-P02", "ตั้งเฉพาะคนมาก่อนของที่ยกมา (ลำดับเดียวกับหน้าจอ)", (await quota()) === 12, "12 วัน");

    ok("HRM-P05", "ผู้บริหารแก้บัญชีคนอื่นได้แล้ว", (await guard(CEO, eid(MAN))) === null, "ไม่ติดด่าน");
    ok("HRM-P05", "ผู้บริหารแก้บัญชีของตัวเองยังไม่ได้", (await guard(CEO, eid(CEO))) === "own_account");
    ok("HRM-P05", "ฝ่ายบุคคลยังแก้บัญชีคนอื่นได้เหมือนเดิม", (await guard(HRM, eid(MAN))) === null, "ไม่ติดด่าน");
    ok("HRM-P05", "ฝ่ายบุคคลยังแก้บัญชีของตัวเองไม่ได้", (await guard(HRM, eid(HRM))) === "own_account");
    ok("HRM-P05", "ฝ่ายบุคคลแตะบัญชีผู้บริหารไม่ได้", (await guard(HRM, eid(CEO))) === "ceo_only");
    ok("HRM-P05", "ทีมงานทั่วไปยังจัดการบัญชีไม่ได้", (await guard(MAN, eid(HRM))) === "not_hr");

    await be(CEO);
    const seen = await tx.unsafe(`select count(*)::int n from public.user_accounts where employee_id = '${eid(MAN)}'`);
    await beOwner();
    ok("HRM-P05", "ผู้บริหารอ่านรายชื่อบัญชีในหน้าจัดการบัญชีได้", seen[0].n === 1, `เห็น ${seen[0].n} แถว`);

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
