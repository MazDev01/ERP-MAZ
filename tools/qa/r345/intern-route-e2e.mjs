#!/usr/bin/env node
/*
 * ใบของนักศึกษาฝึกงานต้องถึงฝ่ายบุคคล — คู่มือทดสอบ ME-P07 / APV-ROU-08 / HRM-DSH-01 (รอบที่ 345)
 *
 *   node --env-file=.env.local tools/qa/r345/intern-route-e2e.mjs
 *
 * ทั้งหมดอยู่ในธุรกรรมเดียวแล้วถอยคืน ของจริงบนระบบไม่ถูกแตะ
 * ห้ามเอาไฟล์ไมเกรชันมารันในธุรกรรมนี้ — ไฟล์ไมเกรชันของโปรเจคห่อด้วย begin/commit
 * ตัวฟังก์ชันที่แก้จึงคัดมาไว้ในไฟล์นี้ตรง ๆ (ต้องตรงกับ 20261215120001_round345_intern_route.sql)
 */
import postgres from "postgres";

let bad = 0;
const ok = (id, name, pass, got = "") => {
  if (!pass) bad += 1;
  console.log(`${pass ? "ผ่าน  " : "ไม่ผ่าน"} ${id.padEnd(11)} ${name.padEnd(54)}${got ? " " + got : ""}`);
};

/* ── ฝั่งฐานข้อมูล ── */
const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false, onnotice: () => {} });
const uid = (k) => `00000000-0000-4000-8000-${String(945300000000 + k)}`;
const eid = (k) => `00000000-0000-4000-9000-${String(945300000000 + k)}`;
const INTERN = 1, STAFF = 2, HRM = 3;

const FIXED = `
create or replace function public.route_of(p_kind text, p_employee uuid)
returns text language sql stable security definer set search_path to '' as $function$
  select coalesce(
    (select r.approver_role
       from public.employees e
       join public.approval_routes r on r.kind = p_kind and r.from_role = 'intern'
      where e.id = p_employee and e.emp_type = 'intern'),
    (select p.approver_role
       from public.employees e
       join public.approval_routes_pos p on p.kind = p_kind and p.pos_key = e.pos_key
      where e.id = p_employee),
    (select r.approver_role
       from public.employees e
       join public.approval_routes r on r.kind = p_kind and r.from_role = e.position
      where e.id = p_employee)
  )
$function$;`;

try {
  await sql.begin(async (tx) => {
    const mk = async (k, role, type, name) => {
      await tx.unsafe(`insert into auth.users (instance_id, id, aud, role, email, encrypted_password, created_at, updated_at)
        values ('00000000-0000-0000-0000-000000000000', '${uid(k)}', 'authenticated', 'authenticated',
                'zz-int-${k}@example.invalid', crypt('x', gen_salt('bf')), now(), now())`);
      await tx.unsafe(`insert into public.employees (id, emp_no, first_name, last_name, position, pos_key, emp_type, status, started_at, is_demo)
        values ('${eid(k)}', 'ZI${k}', 'ทดสอบ', '${name}', '${role === "hr" ? "hr" : "staff"}', '${role === "hr" ? "hr" : "graphic"}', '${type}', 'active', date '2026-01-01', true)`);
      await tx.unsafe(`insert into public.user_accounts (user_id, employee_id, username, roles, status, display_name)
        values ('${uid(k)}', '${eid(k)}', 'zz-int-${k}', array['${role}'], 'active', 'ทดสอบ ${name}')`);
    };
    await mk(INTERN, "intern", "intern", "ฝึกงาน");
    await mk(STAFF, "staff", "full", "ทีมงาน");
    await mk(HRM, "hr", "full", "บุคคล");
    ok("เตรียม", "นักศึกษาฝึกงาน ทีมงานตำแหน่งเดียวกัน และฝ่ายบุคคล", true);

    const route = async (kind, k) =>
      (await tx.unsafe(`select public.route_of('${kind}', '${eid(k)}') as r`))[0]?.r;

    /* ── ก่อนแก้: ตารางสายอนุมัติแถว intern ไม่เคยถูกใช้ ── */
    ok("ME-P07", "ของเดิม: ใบลาของนักศึกษาฝึกงานถึง GM (อาการที่คู่มือแจ้ง)",
      (await route("leave", INTERN)) === "gm", await route("leave", INTERN));

    await tx.unsafe(FIXED);

    /* ── หลังแก้ ── */
    ok("APV-ROU-08", "ใบลาของนักศึกษาฝึกงานถึงฝ่ายบุคคล", (await route("leave", INTERN)) === "hr",
      await route("leave", INTERN));
    ok("APV-ROU-08", "โอทีของนักศึกษาฝึกงานถึงฝ่ายบุคคล", (await route("ot", INTERN)) === "hr",
      await route("ot", INTERN));
    ok("APV-ROU-08", "ใบเบิกของนักศึกษาฝึกงานถึงฝ่ายบุคคล", (await route("expense", INTERN)) === "hr",
      await route("expense", INTERN));
    ok("APV-ROU-01", "ทีมงานตำแหน่งเดียวกันยังถึง GM เหมือนเดิม", (await route("leave", STAFF)) === "gm",
      await route("leave", STAFF));
    ok("APV-ROU-02", "โอทีของทีมงานยังถึงผู้บริหารเหมือนเดิม", (await route("ot", STAFF)) === "ceo",
      await route("ot", STAFF));

    /* สายอนุมัติรายตำแหน่งที่ฝ่ายบุคคลตั้งเอง ไม่ลากนักศึกษาฝึกงานไปด้วย */
    await tx.unsafe(`insert into public.approval_routes_pos (kind, pos_key, approver_role) values ('leave', 'graphic', 'pm')`);
    ok("APV-ROU-08", "ตั้งสายอนุมัติรายตำแหน่ง ฝึกงานยังถึงฝ่ายบุคคล", (await route("leave", INTERN)) === "hr",
      await route("leave", INTERN));
    ok("HRM-SET-01", "ตั้งสายอนุมัติรายตำแหน่ง ทีมงานถึงคนที่ตั้งไว้", (await route("leave", STAFF)) === "pm",
      await route("leave", STAFF));
    await tx.unsafe(`delete from public.approval_routes_pos where kind='leave' and pos_key='graphic'`);

    /* ผ่านทดลองงาน/เปลี่ยนประเภทการจ้าง → กลับไปตามตำแหน่งทันที ไม่ต้องแก้ข้อมูลอื่น */
    await tx.unsafe(`update public.employees set emp_type='probat' where id='${eid(INTERN)}'`);
    ok("HRM-EMP-09", "พ้นสภาพฝึกงานแล้ว สายอนุมัติกลับไปตามตำแหน่ง", (await route("leave", INTERN)) === "gm",
      await route("leave", INTERN));
    await tx.unsafe(`update public.employees set emp_type='intern' where id='${eid(INTERN)}'`);

    /* ใบที่ยื่นจริงถูกประทับด้วยสายอนุมัติใหม่ ไม่ว่าหน้าจอส่งอะไรมา */
    await tx.unsafe(`set local role authenticated`);
    await tx.unsafe(`select set_config('request.jwt.claims', '{"sub":"${uid(INTERN)}","role":"authenticated"}', true)`);
    const lv = await tx.unsafe(
      `insert into public.leave_requests (employee_id, leave_type, from_date, to_date, days, reason, status, approver_role, filed_by)
       values ('${eid(INTERN)}', 'ลาป่วย', date '2026-12-17', date '2026-12-17', 1, 'ทดสอบ ใบของนักศึกษาฝึกงาน', 'pending', 'gm', '${eid(INTERN)}')
       returning no, approver_role`,
    );
    await tx.unsafe(`reset role`);
    await tx.unsafe(`select set_config('request.jwt.claims', '', true)`);
    ok("APV-ROU-08", "ใบลาที่ยื่นจริงถูกประทับเป็นฝ่ายบุคคล", lv[0]?.approver_role === "hr",
      `${lv[0]?.no} → ${lv[0]?.approver_role}`);

    /* ฝ่ายบุคคลเห็นใบนั้นในคิวของตัวเอง (กล่อง "การลาของนักศึกษาฝึกงาน") */
    await tx.unsafe(`set local role authenticated`);
    await tx.unsafe(`select set_config('request.jwt.claims', '{"sub":"${uid(HRM)}","role":"authenticated"}', true)`);
    const seen = await tx.unsafe(`select no from public.leave_requests where no = '${lv[0].no}'`);
    await tx.unsafe(`reset role`);
    await tx.unsafe(`select set_config('request.jwt.claims', '', true)`);
    ok("HRM-DSH-01", "ฝ่ายบุคคลอ่านใบของนักศึกษาฝึกงานได้", seen.length === 1, `${seen.length} ใบ`);

    throw new Error("rollback");
  });
} catch (e) {
  if (!/rollback/.test(e.message)) { console.error(e); bad += 1; }
}
await sql.end();
console.log(bad ? `\nไม่ผ่าน ${bad} ข้อ` : "\nผ่านทุกข้อ");
process.exit(bad ? 1 : 0);
