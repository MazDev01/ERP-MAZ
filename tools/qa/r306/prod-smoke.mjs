#!/usr/bin/env node
/*
 * ชุดทดลองบนระบบจริงหลังลงไมเกรชัน 32 ไฟล์ (รอบที่ 306)
 *
 *   node --env-file=.env.local tools/qa/r306/prod-smoke.mjs
 *
 * สร้างข้อมูลทดสอบจริง (บัญชี + ทะเบียนพนักงาน + ใบลา + รอบเงินเดือน) แล้วเดินตามงาน
 * ทุกอย่างอยู่ใน "ธุรกรรมเดียวที่ถอยคืนทุกครั้ง" — จบแล้วฐานข้อมูลเหมือนก่อนรัน
 * ไม่ต้องลบตามหลัง เพราะไม่มีอะไรถูกเขียนลงจริง และตรวจซ้ำให้ดูหลังถอยคืน
 *
 * ที่อยู่ฐานข้อมูลอ่านจาก env (DATABASE_URL) เท่านั้น ไม่ฝังในไฟล์ ไม่พิมพ์ออกมา
 */
import postgres from "postgres";

const url = process.env.DATABASE_URL;
if (!url) { console.error("ไม่มี DATABASE_URL ใน env"); process.exit(2); }

const U = { staff: "00000000-0000-4000-8000-00000000ff01",
            hr:    "00000000-0000-4000-8000-00000000ff02",
            ceo:   "00000000-0000-4000-8000-00000000ff03",
            boss:  "00000000-0000-4000-8000-00000000ff04" };
const E = { staff: "00000000-0000-4000-9000-00000000ff01",
            hr:    "00000000-0000-4000-9000-00000000ff02" };

const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
let failed = 0;
const check = (name, got, want) => {
  const ok = want instanceof RegExp ? want.test(String(got)) : String(got) === String(want);
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(52)} ได้ ${String(got).slice(0, 40).padEnd(40)} ต้องได้ ${want}`);
};

try {
  await sql.begin(async (tx) => {
    const as = async (user, stmt) => {
      let out;
      try {
        await tx.savepoint(async (sp) => {
          await sp.unsafe(`set local role authenticated`);
          await sp.unsafe(`select set_config('request.jwt.claims', '{"sub":"${user}","role":"authenticated"}', true)`);
          out = { rows: await sp.unsafe(stmt) };
          await sp.unsafe(`reset role`);
          await sp.unsafe(`select set_config('request.jwt.claims', '', true)`);
        });
      } catch (e) { out = { error: e.code ?? "-", message: String(e.message).split("\n")[0] }; }
      return out;
    };
    const rpc = async (user, call) => {
      const r = await as(user, `select public.${call} r`);
      if (r.error) return `error:${r.error} ${r.message}`;
      const v = r.rows[0].r;
      return v && typeof v === "object" ? (v.ok ? "ok" : (v.reason ?? JSON.stringify(v))) : String(v);
    };

    /* ---------- สร้างข้อมูลทดสอบ ---------- */
    await tx.unsafe(`
      insert into auth.users (instance_id, id, aud, role, email, encrypted_password, created_at, updated_at)
      values ('00000000-0000-0000-0000-000000000000', '${U.staff}', 'authenticated', 'authenticated',
              'zz-smoke-staff@example.invalid', crypt('x', gen_salt('bf')), now(), now()),
             ('00000000-0000-0000-0000-000000000000', '${U.hr}', 'authenticated', 'authenticated',
              'zz-smoke-hr@example.invalid', crypt('x', gen_salt('bf')), now(), now()),
             ('00000000-0000-0000-0000-000000000000', '${U.ceo}', 'authenticated', 'authenticated',
              'zz-smoke-ceo@example.invalid', crypt('x', gen_salt('bf')), now(), now()),
             ('00000000-0000-0000-0000-000000000000', '${U.boss}', 'authenticated', 'authenticated',
              'zz-smoke-boss@example.invalid', crypt('x', gen_salt('bf')), now(), now())`);
    await tx.unsafe(`
      insert into public.employees (id, emp_no, first_name, last_name, position, pos_key, emp_type, status, started_at, is_demo)
      values ('${E.staff}', 'ZZ01', 'ทดสอบ', 'ถอยคืน', 'staff', 'graphic', 'full', 'active', date '2026-01-01', true),
             ('${E.hr}',    'ZZ02', 'ทดสอบ', 'บุคคล',  'hr',    'hr',      'full', 'active', date '2026-01-01', true)`);
    await tx.unsafe(`
      insert into public.user_accounts (user_id, employee_id, username, roles, status, display_name)
      values ('${U.staff}', '${E.staff}', 'zz-smoke-staff', array['staff'], 'active', 'ทดสอบ ถอยคืน'),
             ('${U.hr}',    '${E.hr}',    'zz-smoke-hr',    array['hr'],    'active', 'ทดสอบ บุคคล'),
             ('${U.ceo}',   null,         'zz-smoke-ceo',   array['ceo'],   'active', 'ทดสอบ ผู้บริหาร')`);
    /* บัญชีผู้อนุมัติของใบนี้ — บทบาทตามสายอนุมัติจริงที่ route_of บอก ไม่ได้ตั้งเอง */
    const route = (await tx.unsafe(`select public.route_of('leave','${E.staff}') r`))[0].r;
    await tx.unsafe(`insert into public.user_accounts (user_id, employee_id, username, roles, status, display_name)
      values ('${U.boss}', null, 'zz-smoke-boss', array['${route}'], 'active', 'ทดสอบ ผู้อนุมัติ')`);
    const seen = await tx.unsafe(`select count(*) n from public.employees where emp_no like 'ZZ%'`);
    check("สร้างข้อมูลทดสอบในฐานจริงได้", seen[0].n, 2);

    /* ---------- รอบที่ 305 — เข้าระบบและสิทธิ์ ---------- */
    check("หาบัญชีด้วยชื่อผู้ใช้ตรงตัว", (await tx.unsafe(`select coalesce(public.login_account('zz-smoke-staff')->>'username','-') f`))[0].f, "zz-smoke-staff");
    check("ชื่อผู้ใช้ใส่ % แล้วหาไม่เจอ", (await tx.unsafe(`select coalesce(public.login_account('zz-smoke-sta%')->>'username','-') f`))[0].f, "-");
    check("พนักงานเรียก login_account เองไม่ได้", (await as(U.staff, `select public.login_account('zz-smoke-hr') r`)).error ?? "เรียกได้", "42501");
    check("my_roles() ของพนักงาน", JSON.stringify((await as(U.staff, `select public.my_roles() r`)).rows?.[0]?.r), '["staff"]');
    check("is_member() ของพนักงาน", (await as(U.staff, `select public.is_member() r`)).rows?.[0]?.r, "true");
    check("line_link_code() เรียกได้", await rpc(U.staff, "line_link_code()"), /^(ok|[^e])/);

    /* ---------- รอบที่ 301 — ชั้นเงินเดือนและลำดับปิดรอบ ---------- */
    check("pay_class('probat') = รายวัน", (await tx.unsafe(`select public.pay_class('probat') r`))[0].r, "day");
    check("pay_class('intern') = ไม่คิดเงิน", (await tx.unsafe(`select coalesce(public.pay_class('intern'),'-') r`))[0].r, "-");
    check("ปิดเงินเดือนก่อน CEO อนุมัติไม่ได้", await rpc(U.hr, `close_payrun('2569-12','month','{}'::jsonb,'[]'::jsonb)`), /^(?!ok$)/);
    check("พนักงานส่งเงินเดือนให้อนุมัติไม่ได้", await rpc(U.staff, `decide_payroll('2569-12','month',true,'ทดสอบ')`), /^(?!ok$)/);
    check("พนักงานเปิดรอบที่ปิดแล้วไม่ได้", await rpc(U.staff, `reopen_payrun('2569-11','month','ทดสอบ')`), /^(?!ok$)/);

    /* ---------- รอบที่ 302 — ใบลา OT และคนยื่นห้ามอนุมัติ ---------- */
    check("ชั่วโมง OT หักพักตามตำแหน่ง", (await tx.unsafe(`select public.ot_net_hours('staff', 1020, 1320) r`))[0].r, /^[0-9.]+$/);
    check("ฝ่ายบุคคลลงลาให้ตัวเองไม่ได้", await rpc(U.hr, `hr_record_leave('${E.hr}','ลากิจ',date '2026-12-15',date '2026-12-15',1,'ทดสอบ')`), /^(?!ok$)/);
    const mk = await as(U.hr, `select public.hr_record_leave('${E.staff}','ลากิจ',date '2026-12-15',date '2026-12-15',1,'ทดสอบถอยคืน') r`);
    const made = mk.error ? `error:${mk.error}` : (mk.rows[0].r.ok ? "ok" : mk.rows[0].r.reason);
    check("ฝ่ายบุคคลลงลาให้พนักงานได้", made, "ok");
    const lv = await tx.unsafe(`select id, no, status from public.leave_requests where employee_id = '${E.staff}'`);
    check("ใบลาเข้าระบบพร้อมเลขที่", lv[0]?.no ?? "-", /^LV/);
    const own = await as(U.staff, `insert into public.leave_requests
      (employee_id, leave_type, from_date, to_date, days, reason, status, approver_role, created_by, filed_by, submitted_at)
      values ('${E.staff}','ลากิจ',date '2026-12-18',date '2026-12-18',1,'ทดสอบถอยคืน','pending','hr','${U.staff}','${U.staff}',now())
      returning id`);
    check("พนักงานยื่นใบลาของตัวเองได้", own.error ? `error:${own.error}` : "ok", "ok");
    if (own.rows?.[0]) {
      check("คนยื่นเองอนุมัติใบตัวเองไม่ได้", await rpc(U.staff, `decide_request('leave','${own.rows[0].id}',true,'ทดสอบ')`), /^(?!ok$)/);
      check("บทบาทนอกสายอนุมัติตัดสินไม่ได้", await rpc(U.hr, `decide_request('leave','${own.rows[0].id}',true,'ทดสอบ')`), route === "hr" ? "ok" : "not_approver");
      check(`ผู้อนุมัติตามสาย (${route}) อนุมัติได้`, await rpc(U.boss, `decide_request('leave','${own.rows[0].id}',true,'ทดสอบ')`), route === "hr" ? "not_pending" : "ok");
    }
    if (lv[0]) {
      check("นับวันลาที่ชนกันได้", (await as(U.hr, `select public.leave_clash_count(date '2026-12-15', date '2026-12-15') r`)).rows?.[0]?.r, /^[0-9]+$/);
    }

    /* ---------- รอบที่ 302/303/304 — บันทึกเวลาและสิทธิ์ข้ามฝ่าย ---------- */
    check("กดเวลาเข้างานเรียกได้ (ตอบตามรัศมี)", await rpc(U.staff, `clock_punch('in', 13.7, 100.5, 10)`), /^(?!error)/);
    check("พนักงานสร้างโครงการไม่ได้", await rpc(U.staff, `pm_project_create('{}'::jsonb)`), /^(?!ok$)/);

    throw new Error("__rollback__");
  });
} catch (e) {
  if (e.message !== "__rollback__") { failed += 1; console.log(`ไม่ผ่าน ชุดทดสอบล้มกลางคัน → ${e.code ?? ""} ${e.message}`); }
}

/* ---------- ตรวจหลังถอยคืน — ต้องไม่มีอะไรค้าง ---------- */
const left = await sql`select
  (select count(*) from public.employees where emp_no like 'ZZ%') e,
  (select count(*) from public.user_accounts where username like 'zz-smoke%') u,
  (select count(*) from public.leave_requests where reason = 'ทดสอบถอยคืน') l,
  (select count(*) from auth.users where email like 'zz-smoke%') a`;
const l = left[0];
check("ถอยคืนแล้วไม่มีข้อมูลทดสอบค้าง", `${l.e}/${l.u}/${l.l}/${l.a}`, "0/0/0/0");
await sql.end();

console.log(failed === 0 ? "\nผลรวม: ผ่านทั้งหมด" : `\nผลรวม: ไม่ผ่าน ${failed} ข้อ`);
process.exit(failed === 0 ? 0 : 1);
