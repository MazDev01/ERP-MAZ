#!/usr/bin/env node
/*
 * พนักงานที่พ้นสภาพแล้วต้องเข้าระบบไม่ได้ — คู่มือทดสอบ HRM-P01 (รอบที่ 347)
 *
 *   node --env-file=.env.local tools/qa/r347/left-employee-login-e2e.mjs
 *
 * ทั้งหมดอยู่ในธุรกรรมเดียวแล้วถอยคืน ของจริงบนระบบไม่ถูกแตะ
 * ห้ามเอาไฟล์ไมเกรชันมารันในธุรกรรมนี้ — ไฟล์ไมเกรชันของโปรเจคห่อด้วย begin/commit
 * ตัวฟังก์ชันที่แก้จึงคัดมาไว้ในไฟล์นี้ตรง ๆ (ต้องตรงกับ 20261215130001_round347_login_left_employee.sql)
 */
import postgres from "postgres";

let bad = 0;
const ok = (id, name, pass, got = "") => {
  if (!pass) bad += 1;
  console.log(`${pass ? "ผ่าน  " : "ไม่ผ่าน"} ${id.padEnd(11)} ${name.padEnd(56)}${got ? " " + got : ""}`);
};

const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false, onnotice: () => {} });
const uid = (k) => `00000000-0000-4000-8000-${String(947300000000 + k)}`;
const eid = (k) => `00000000-0000-4000-9000-${String(947300000000 + k)}`;
const HERE = 1, GONE = 2, SOON = 3;

const FIXED = `
create or replace function public.login_account(p_username text)
returns jsonb language sql stable security definer set search_path to '' as $function$
  select jsonb_build_object(
           'user_id', a.user_id,
           'username', a.username,
           'roles', a.roles,
           'status', a.status,
           'must_change_password', a.must_change_password,
           'emp_status', e.status,
           'left_at', e.left_at)
    from public.user_accounts a
    left join public.employees e on e.id = a.employee_id
   where lower(a.username) = lower(btrim(coalesce(p_username, '')))
   limit 1
$function$;`;

/* ด่านของ /api/login — ต้องตรงกับ src/app/api/login/route.ts */
const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
const refused = (acc) =>
  acc.status === "suspended" ||
  (acc.emp_status === "left" && String(acc.left_at ?? "").slice(0, 10) <= today);

try {
  await sql.begin(async (tx) => {
    const mk = async (k, name) => {
      await tx.unsafe(`insert into auth.users (instance_id, id, aud, role, email, encrypted_password, created_at, updated_at)
        values ('00000000-0000-0000-0000-000000000000', '${uid(k)}', 'authenticated', 'authenticated',
                'zz-left-${k}@example.invalid', crypt('x', gen_salt('bf')), now(), now())`);
      await tx.unsafe(`insert into public.employees (id, emp_no, first_name, last_name, position, pos_key, emp_type, status, started_at, is_demo)
        values ('${eid(k)}', 'ZL${k}', 'ทดสอบ', '${name}', 'staff', 'graphic', 'full', 'active', date '2026-01-01', true)`);
      await tx.unsafe(`insert into public.user_accounts (user_id, employee_id, username, roles, status, display_name)
        values ('${uid(k)}', '${eid(k)}', 'zz-left-${k}', array['staff'], 'active', 'ทดสอบ ${name}')`);
    };
    await mk(HERE, "ยังอยู่");
    await mk(GONE, "ลาออกแล้ว");
    await mk(SOON, "ลาออกวันหน้า");
    ok("เตรียม", "พนักงานสามคน บัญชีเปิดอยู่ทั้งหมด", true);

    const login = async (k) => {
      const [r] = await tx.unsafe(`select public.login_account('zz-left-${k}') as a`);
      return r.a;
    };

    /* ── ของเดิม ── */
    await tx.unsafe(`update public.employees set status = 'left', left_at = current_date - 1, left_why = 'ทดสอบ'
                      where id = '${eid(GONE)}'`);
    const before = await login(GONE);
    ok("HRM-P01", "ของเดิม: ข้อมูลล็อกอินไม่บอกว่าพนักงานพ้นสภาพแล้ว", before.emp_status === undefined,
      `emp_status=${JSON.stringify(before.emp_status)}`);

    /* ── หลังแก้ ── */
    await tx.unsafe(FIXED);

    const gone = await login(GONE);
    ok("HRM-P01", "พ้นสภาพเมื่อวาน บัญชียังเปิด แต่ล็อกอินถูกปฏิเสธ", refused(gone),
      `emp_status=${gone.emp_status} left_at=${String(gone.left_at).slice(0, 10)}`);
    ok("HRM-P01", "บัญชียังเปิดอยู่จริง ไม่ได้อาศัยการระงับบัญชี", gone.status === "active");

    const here = await login(HERE);
    ok("HRM-P01", "คนที่ยังอยู่ล็อกอินได้เหมือนเดิม", !refused(here), `emp_status=${here.emp_status}`);

    await tx.unsafe(`update public.employees set status = 'left', left_at = current_date + 30, left_why = 'ทดสอบ'
                      where id = '${eid(SOON)}'`);
    const soon = await login(SOON);
    ok("HRM-P01", "วันพ้นสภาพล่วงหน้า ยังล็อกอินได้จนถึงวันนั้น", !refused(soon),
      `left_at=${String(soon.left_at).slice(0, 10)}`);

    await tx.unsafe(`update public.user_accounts set status = 'suspended' where user_id = '${uid(HERE)}'`);
    ok("HRM-P01", "บัญชีที่ฝ่ายบุคคลระงับเองยังถูกปฏิเสธเหมือนเดิม", refused(await login(HERE)));

    /* บัญชีที่ไม่ผูกทะเบียนพนักงาน (ผู้บริหาร) ต้องไม่โดนด่านนี้ */
    await tx.unsafe(`update public.user_accounts set employee_id = null, status = 'active' where user_id = '${uid(GONE)}'`);
    const noEmp = await login(GONE);
    ok("CEO", "บัญชีที่ไม่ผูกทะเบียนพนักงานยังล็อกอินได้", !refused(noEmp),
      `emp_status=${JSON.stringify(noEmp.emp_status)}`);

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
