#!/usr/bin/env node
/*
 * ซ้อมล้างคนสาธิตบนฐานจริง แล้วถอยคืนทุกครั้ง (รอบที่ 328)
 *
 *   node --env-file=.env.local tools/qa/r328/clear-demo-rehearsal.mjs
 *   CLEAR_PRELOAD=supabase/migrations/xxxx.sql node --env-file=.env.local tools/qa/r328/clear-demo-rehearsal.mjs
 *
 * seed.sql บอกทางล้างไว้ว่า delete from public.employees where is_demo
 * แต่บนฐานที่มีการใช้งานแล้วสั่งแบบนั้นจะล้มทันที เพราะมีตารางอ้างถึง employees
 * แบบ no action / restrict อยู่หลายสิบตาราง
 *
 * ชุดนี้พิสูจน์สามเรื่องในธุรกรรมเดียวแล้วถอยคืน
 *   1. สั่งลบตรง ๆ ตามที่ seed.sql เขียนไว้ ล้มจริงไหม
 *   2. ลำดับการลบใน tools/lib/demo-clear-steps.mjs ผ่านได้จริงไหม
 *   3. ลบแล้วไม่มีคนสาธิตเหลือ และบัญชีเข้าระบบของคนพวกนั้นหายตามไปด้วย
 */
import { readFileSync } from "node:fs";
import postgres from "postgres";
import { clearDemo, STEPS, DETACH_EMP } from "../../lib/demo-clear-steps.mjs";

const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false, onnotice: () => {} });
let bad = 0;
const ok = (name, pass, got = "") => {
  if (!pass) bad += 1;
  console.log(`${pass ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(54)}${got ? " " + got : ""}`);
};

try {
  await sql.begin(async (tx) => {
    if (process.env.CLEAR_PRELOAD) {
      await tx.unsafe(readFileSync(process.env.CLEAR_PRELOAD, "utf8"));
      console.log(`(ลง ${process.env.CLEAR_PRELOAD} ไว้ก่อนในธุรกรรมนี้)`);
    }

    /*
     * ด่านกันลืม: ตารางใหม่ที่อ้างถึง employees แบบ no action / restrict
     * ต้องถูกใส่ไว้ในรายการล้างเสมอ ไม่งั้นวันขึ้นระบบจะล้มตอนลบ
     */
    const fks = await tx.unsafe(`
      select tc.table_name t, kcu.column_name c
        from information_schema.table_constraints tc
        join information_schema.key_column_usage kcu on kcu.constraint_name = tc.constraint_name
        join information_schema.constraint_column_usage ccu on ccu.constraint_name = tc.constraint_name
        join information_schema.referential_constraints rc on rc.constraint_name = tc.constraint_name
       where tc.constraint_type = 'FOREIGN KEY' and ccu.table_name = 'employees'
         and tc.table_schema = 'public' and rc.delete_rule in ('NO ACTION', 'RESTRICT')`);
    const known = new Set([
      ...STEPS.map((s) => `${s.t}.${s.c}`),
      ...DETACH_EMP.map((s) => `${s.t}.${s.c}`),
      "employees.boss_id",          /* ปล่อยหัวหน้าก่อนลบ อยู่ในตัว clearDemo */
      "user_accounts.employee_id",  /* ลบทีหลัง DETACH อยู่ในตัว clearDemo */
    ]);
    const unknown = fks.map((f) => `${f.t}.${f.c}`).filter((k) => !known.has(k)).sort();
    ok("ทุกช่องที่กันการลบไว้ อยู่ในรายการล้างครบ", unknown.length === 0,
       unknown.length ? `ขาด ${unknown.join(" ")}` : `${fks.length} ช่อง`);

    const demo = await tx.unsafe(`select id, emp_no from public.employees where is_demo order by emp_no`);
    ok("มีคนที่ติดธงข้อมูลสาธิตให้ล้าง", demo.length > 0, `${demo.length} คน ${demo.map((p) => p.emp_no).join(" ")}`);
    if (!demo.length) throw new Error("__rollback__");
    const ids = demo.map((p) => p.id);

    /* 1. ทางที่ seed.sql เขียนไว้ ใช้ไม่ได้จริงบนฐานที่มีการใช้งานแล้ว */
    let blocked = null;
    try {
      await tx.savepoint(async (sp) => {
        await sp.unsafe(`delete from public.employees where is_demo`);
      });
    } catch (e) { blocked = `${e.code} ${String(e.table ?? "").slice(0, 24)}`; }
    ok("สั่งลบตรง ๆ ตาม seed.sql ถูกฐานข้อมูลกันไว้", blocked !== null,
       blocked ?? "ลบผ่าน — คำเตือนในไฟล์นี้ล้าสมัยแล้ว");

    /* 2. ลำดับของเครื่องมือล้างจริง ต้องผ่านตลอดเส้น */
    const accs = await tx.unsafe(
      `select user_id, username from public.user_accounts where employee_id = any($1::uuid[])`, [ids]);
    let done = null, why = null;
    try {
      done = await clearDemo(tx, ids, accs);
    } catch (e) { why = `${e.code ?? ""} ${String(e.message).slice(0, 70)}`; }
    ok("ลำดับการลบของเครื่องมือล้าง ผ่านตลอดเส้น", why === null, why ?? `แตะ ${done.length} ตาราง`);
    if (why) throw new Error("__rollback__");

    /* 3. ล้างแล้วต้องไม่เหลืออะไรของคนสาธิต */
    const left = await tx.unsafe(`select count(*)::int n from public.employees where is_demo`);
    ok("ล้างแล้วไม่มีคนสาธิตเหลือ", Number(left[0].n) === 0, `เหลือ ${left[0].n} คน`);

    const leftAcc = await tx.unsafe(
      `select count(*)::int n from public.user_accounts where employee_id = any($1::uuid[])`, [ids]);
    ok("บัญชีเข้าระบบของคนสาธิตหายตามไปด้วย", Number(leftAcc[0].n) === 0, `เหลือ ${leftAcc[0].n} ใบ`);

    const leftAuth = await tx.unsafe(
      `select count(*)::int n from auth.users where id = any($1::uuid[])`,
      [accs.map((a) => a.user_id)]);
    ok("บัญชีใน auth.users หายตามไปด้วย", Number(leftAuth[0].n) === 0, `เหลือ ${leftAuth[0].n} ใบ`);

    /* พนักงานที่เหลือต้องไม่มีใครชี้หัวหน้าไปหาคนที่ลบไปแล้ว */
    const orphan = await tx.unsafe(`select count(*)::int n from public.employees e
      where e.boss_id is not null
        and not exists (select 1 from public.employees b where b.id = e.boss_id)`);
    ok("ไม่มีพนักงานที่ชี้หัวหน้าไปหาคนที่ถูกลบ", Number(orphan[0].n) === 0, `ค้าง ${orphan[0].n} คน`);

    throw new Error("__rollback__");
  });
} catch (e) {
  if (e.message !== "__rollback__") { bad += 1; console.log(`ไม่ผ่าน ล้มกลางคัน → ${e.code ?? ""} ${e.message}`); }
}

const back = await sql`select count(*)::int n from public.employees`;
ok("ถอยคืนแล้ว ทะเบียนพนักงานยังอยู่ครบ", Number(back[0].n) > 0, `${back[0].n} คน`);
await sql.end();
console.log(bad === 0 ? "\nผลรวม: ล้างคนสาธิตได้จริงตอนขึ้นระบบ" : `\nผลรวม: ไม่ผ่าน ${bad} ข้อ`);
process.exit(bad === 0 ? 0 : 1);
