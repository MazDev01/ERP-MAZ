#!/usr/bin/env node
/*
 * โปรเจคที่ตั้งเองต้องมีชื่อ (รอบที่ 323)
 *
 *   node tools/ci/project-need-name-test.mjs --url <ฐานข้อมูลทดสอบ>
 *   node tools/ci/project-need-name-test.mjs --url <ฐานจริง> --allow-prod
 *
 * ทุกอย่างอยู่ในธุรกรรมเดียวแล้วถอยคืน ฐานข้อมูลหลังรันเหมือนก่อนรัน
 *
 * ก่อนแก้ pm_project_create('{}') ในนาม pm ตอบ ok พร้อมเลขที่โปรเจคจริง
 * แถวที่ได้ไม่มีชื่อ ไม่มีลูกค้า แต่กินเลขที่ไปแล้วหนึ่งเลขซึ่งเอาคืนไม่ได้
 */
import postgres from "postgres";

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const url = arg("--url") || process.env.DB_URL || process.env.DBURL || process.env.DATABASE_URL;
if (!url) { console.error("ต้องบอกที่อยู่ฐานข้อมูล: --url <...>"); process.exit(2); }
if (/supabase\.co|pooler\.supabase/.test(url) && !process.argv.includes("--allow-prod")) {
  console.error("นี่คือฐานจริง — ใส่ --allow-prod มาเองถ้าตั้งใจ (ชุดนี้ถอยคืนทุกครั้ง)");
  process.exit(2);
}

const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
let failed = 0;
const check = (name, got, want) => {
  const ok = want instanceof RegExp ? want.test(String(got)) : String(got) === String(want);
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(52)} ได้ ${String(got).slice(0, 24).padEnd(24)} ต้องได้ ${want}`);
};

const U = "00000000-0000-4000-8000-923000000001";
const E = "00000000-0000-4000-9000-923000000001";

try {
  await sql.begin(async (tx) => {
    await tx.unsafe(`insert into auth.users (instance_id, id, aud, role, email, encrypted_password, created_at, updated_at)
      values ('00000000-0000-0000-0000-000000000000', '${U}', 'authenticated', 'authenticated',
              'zz-needname@example.invalid', crypt('x', gen_salt('bf')), now(), now())`);
    await tx.unsafe(`insert into public.employees (id, emp_no, first_name, last_name, position, pos_key, emp_type, status, started_at, is_demo)
      values ('${E}', 'ZZN1', 'ทดสอบ', 'ชื่อโปรเจค', 'pm', 'graphic', 'full', 'active', date '2026-01-01', true)`);
    await tx.unsafe(`insert into public.user_accounts (user_id, employee_id, username, roles, status, display_name)
      values ('${U}', '${E}', 'zz-needname', array['pm'], 'active', 'ทดสอบ')`);

    const asPm = async (payload) => {
      let out;
      await tx.savepoint(async (sp) => {
        await sp.unsafe(`set local role authenticated`);
        await sp.unsafe(`select set_config('request.jwt.claims', '{"sub":"${U}","role":"authenticated"}', true)`);
        out = (await sp.unsafe(`select public.pm_project_create($$${payload}$$::jsonb) r`))[0].r;
        await sp.unsafe(`reset role`);
        await sp.unsafe(`select set_config('request.jwt.claims', '', true)`);
      });
      return out;
    };

    const before = Number((await tx.unsafe(`select count(*) n from public.projects`))[0].n);

    const blank = await asPm("{}");
    check("ก้อนเปล่าถูกปฏิเสธ", blank.reason ?? "ok", "need_name");
    check("ก้อนเปล่าไม่ได้สร้างโปรเจค", blank.ok, "false");

    const spaces = await asPm('{"name":"   "}');
    check("ชื่อที่มีแต่ช่องว่างถูกปฏิเสธ", spaces.reason ?? "ok", "need_name");

    const made = await asPm('{"name":"โปรเจคทดสอบชื่อ","cus":"ลูกค้าทดสอบ"}');
    check("มีชื่อแล้วเปิดได้", made.ok, "true");
    check("ได้เลขที่โปรเจคมาด้วย", made.pj, /^PJ-\d{4}-\d{4}$/);

    const after = Number((await tx.unsafe(`select count(*) n from public.projects`))[0].n);
    check("เพิ่มขึ้นแค่โปรเจคที่มีชื่อใบเดียว", after - before, 1);

    const row = (await tx.unsafe(`select name from public.projects where id = '${made.id}'`))[0];
    check("โปรเจคที่เปิดได้มีชื่อจริง", row.name, "โปรเจคทดสอบชื่อ");

    /* ทางที่มาจากกล่องงานต้องไม่ถูกด่านนี้กระทบ — ไม่มีงานในกล่องจึงต้องตอบ not_in_inbox ไม่ใช่ need_name */
    const fromInbox = await asPm('{"pj":"PJ-ไม่มีจริง"}');
    check("ทางกล่องงานยังตอบเหตุผลเดิม", fromInbox.reason ?? "ok", "not_in_inbox");

    throw new Error("__rollback__");
  });
} catch (e) {
  if (e.message !== "__rollback__") { failed += 1; console.log(`ไม่ผ่าน ล้มกลางคัน → ${e.code ?? ""} ${e.message}`); }
}

const left = (await sql`select count(*) n from public.user_accounts where username = 'zz-needname'`)[0].n;
check("ถอยคืนแล้วไม่มีบัญชีทดสอบค้าง", left, 0);
await sql.end();
console.log(failed === 0 ? "\nผ่านทั้งหมด" : `\nไม่ผ่าน ${failed} ข้อ`);
process.exit(failed === 0 ? 0 : 1);
