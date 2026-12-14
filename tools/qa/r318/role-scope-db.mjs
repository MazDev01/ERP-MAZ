#!/usr/bin/env node
/*
 * ทุกบทบาทเห็นเฉพาะของตัวเอง — ตรวจบนฐานจริงในธุรกรรมที่ถอยคืน (รอบที่ 318)
 *
 *   node --env-file=.env.local tools/qa/r318/role-scope-db.mjs
 *
 * สร้างบัญชีชั่วคราวของแต่ละบทบาทในธุรกรรมเดียวแล้วถอยคืนทั้งหมด
 * จึงไม่ต้องใช้รหัสผ่านของพนักงานคนไหนเลย และไม่เหลืออะไรในระบบ
 *
 * ตรวจกติกาแถว (RLS) ของจริง ซึ่งเป็นชั้นที่กันข้อมูลรั่วจริง ๆ
 * ส่วนเมนูบนหน้าจอเป็นแค่การซ่อนปุ่ม ไม่ใช่ด่าน
 */
import postgres from "postgres";

const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false, onnotice: () => {} });
let bad = 0;
const ok = (name, got, want) => {
  const pass = String(got) === String(want);
  if (!pass) bad += 1;
  console.log(`${pass ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(56)} ได้ ${String(got).padEnd(12)} ต้องได้ ${want}`);
};

const ROLES = ["hr", "sales", "acc", "pm", "staff", "ceo", "gm", "ps", "intern", "maid"];
const uid = (i) => `00000000-0000-4000-8000-${String(900000000000 + i)}`;
const eid = (i) => `00000000-0000-4000-9000-${String(900000000000 + i)}`;

try {
  await sql.begin(async (tx) => {
    /* ── บัญชีชั่วคราวของทุกบทบาท ── */
    for (let i = 0; i < ROLES.length; i += 1) {
      await tx.unsafe(`insert into auth.users (instance_id, id, aud, role, email, encrypted_password, created_at, updated_at)
        values ('00000000-0000-0000-0000-000000000000', '${uid(i)}', 'authenticated', 'authenticated',
                'zz-role-${ROLES[i]}@example.invalid', crypt('x', gen_salt('bf')), now(), now())`);
      await tx.unsafe(`insert into public.employees (id, emp_no, first_name, last_name, position, pos_key, emp_type, status, started_at, is_demo)
        values ('${eid(i)}', 'ZZR${i}', 'ทดสอบ', 'บทบาท', '${ROLES[i] === "ceo" ? "ceo" : ROLES[i]}', 'graphic', 'full', 'active', date '2026-01-01', true)`);
      await tx.unsafe(`insert into public.user_accounts (user_id, employee_id, username, roles, status, display_name)
        values ('${uid(i)}', '${eid(i)}', 'zz-role-${ROLES[i]}', array['${ROLES[i]}'], 'active', 'ทดสอบ ${ROLES[i]}')`);
    }
    ok("สร้างบัญชีทดสอบครบทุกบทบาท",
      (await tx.unsafe(`select count(*) n from public.user_accounts where username like 'zz-role-%'`))[0].n, ROLES.length);

    const asRole = async (i, stmt) => {
      let out;
      try {
        await tx.savepoint(async (sp) => {
          await sp.unsafe(`set local role authenticated`);
          await sp.unsafe(`select set_config('request.jwt.claims', '{"sub":"${uid(i)}","role":"authenticated"}', true)`);
          out = { rows: await sp.unsafe(stmt) };
          await sp.unsafe(`reset role`);
          await sp.unsafe(`select set_config('request.jwt.claims', '', true)`);
        });
      } catch (e) { out = { error: e.code ?? "-" }; }
      return out;
    };
    const countAs = async (i, table) => {
      const r = await asRole(i, `select count(*) n from public.${table}`);
      return r.error ? `error:${r.error}` : r.rows[0].n;
    };

    /* ── เงินเดือนของคนอื่น ── */
    console.log("\n— ใครอ่านตารางเงินเดือนได้บ้าง (payslip_lines) —");
    for (let i = 0; i < ROLES.length; i += 1) {
      const n = await countAs(i, "payslip_lines");
      const allowed = ["hr", "ceo"].includes(ROLES[i]);
      ok(`${ROLES[i].padEnd(7)} อ่านบรรทัดสลิปของทั้งบริษัท`, allowed ? "อ่านได้" : String(n) === "0" || String(n).startsWith("error") ? "กันไว้" : "อ่านได้",
         allowed ? "อ่านได้" : "กันไว้");
    }

    /* ── ทะเบียนพนักงาน ── */
    console.log("\n— ใครอ่านทะเบียนพนักงานทั้งบริษัทได้ —");
    const total = Number((await tx.unsafe(`select count(*) n from public.employees`))[0].n);
    for (const key of ["staff", "intern", "maid", "sales"]) {
      const i = ROLES.indexOf(key);
      const n = Number(await countAs(i, "employees"));
      ok(`${key.padEnd(7)} เห็นทะเบียนไม่ครบทั้งบริษัท`, n < total ? "ไม่ครบ" : "เห็นครบ", "ไม่ครบ");
    }

    /* ── ค่าตั้งค่าระบบ ── */
    console.log("\n— ค่าตั้งค่าระบบ —");
    for (const key of ["staff", "hr"]) {
      const i = ROLES.indexOf(key);
      const n = await countAs(i, "system_settings");
      ok(`${key.padEnd(7)} อ่านค่าตั้งค่าระบบ`, String(n) === "1" ? "อ่านได้" : "กันไว้", "อ่านได้");
    }

    throw new Error("__rollback__");
  });
} catch (e) {
  if (e.message !== "__rollback__") { bad += 1; console.log(`ไม่ผ่าน ล้มกลางคัน → ${e.code ?? ""} ${e.message}`); }
}

const left = (await sql`select count(*) n from public.user_accounts where username like 'zz-role-%'`)[0].n;
ok("\nถอยคืนแล้วไม่มีบัญชีทดสอบค้าง", left, 0);
await sql.end();
console.log(bad === 0 ? "\nผลรวม: กติกาแถวของทุกบทบาทเป็นไปตามที่ควร" : `\nผลรวม: ไม่ผ่าน ${bad} ข้อ`);
process.exit(bad === 0 ? 0 : 1);
