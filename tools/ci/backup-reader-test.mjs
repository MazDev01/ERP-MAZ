#!/usr/bin/env node
/*
 * ชุดทดสอบบัญชีอ่านอย่างเดียวของงานสำรองข้อมูล (รอบที่ 283)
 *
 *   node tools/ci/backup-reader-test.mjs --url <ที่อยู่ฐานข้อมูลทดสอบ>
 *
 * บัญชี backup_reader ใช้ในงานสำรองรายวัน ความลับของมันอยู่ใน GitHub
 * ถ้าหลุดต้องเสียหายแค่ "ข้อมูลถูกอ่าน" ไม่ใช่ "ระบบถูกแก้"
 * ชุดนี้จึงพิสูจน์ทุกครั้งว่ามันเขียนอะไรไม่ได้เลยจริง ๆ
 *
 *   - คุณสมบัติของบัญชี: ไม่ superuser ไม่สร้างบัญชี ไม่สร้างฐานข้อมูล ไม่ replication
 *   - อ่านได้ครบทุกตารางในชุดสำรอง (src/lib/backup-tables.json) และ auth.users
 *   - อ่านตารางนอกชุดสำรองไม่ได้ (hook_config เก็บกุญแจ · push_devices เก็บที่อยู่เครื่อง)
 *   - insert / update / delete / truncate / drop / create ต้องถูกปฏิเสธทุกคำสั่ง
 *
 * ตั้งรหัสผ่านชั่วคราวให้บัญชีนี้เองระหว่างทดสอบ แล้วล้างทิ้งตอนจบ
 * ใช้กับฐานข้อมูลทดสอบบนเครื่องตัวเองเท่านั้น
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import postgres from "postgres";

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const URL_IN = arg("--url") || process.env.DB_URL || process.env.DBURL;
if (!URL_IN) {
  console.error("ต้องบอกที่อยู่ฐานข้อมูล: --url <...> หรือตัวแปร DB_URL");
  process.exit(2);
}
if (/supabase\.co|pooler\.supabase\.com/.test(URL_IN)) {
  console.error("ปฏิเสธ: ชุดนี้ตั้งรหัสผ่านให้บัญชี จึงใช้กับฐานข้อมูลทดสอบเท่านั้น");
  process.exit(2);
}

const here = dirname(fileURLToPath(import.meta.url));
const TABLES = JSON.parse(readFileSync(join(here, "..", "..", "src", "lib", "backup-tables.json"), "utf8")).tables;

let failed = 0;
const check = (name, ok, got) => {
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name}${got === undefined ? "" : ` · ${got}`}`);
};

const admin = postgres(URL_IN, { max: 1, prepare: false, onnotice: () => {} });
const pass = randomBytes(18).toString("base64url");
let reader;

try {
  const [role] = await admin`select rolcanlogin, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolreplication
    from pg_roles where rolname = 'backup_reader'`;
  if (!role) {
    console.error("ไม่มีบัญชี backup_reader — migration รอบที่ 283 ยังไม่ได้ลง");
    process.exit(1);
  }
  check("ล็อกอินได้", role.rolcanlogin === true);
  check("ไม่ใช่ superuser", role.rolsuper === false);
  check("สร้างบัญชีอื่นไม่ได้", role.rolcreaterole === false);
  check("สร้างฐานข้อมูลไม่ได้", role.rolcreatedb === false);
  check("ทำ replication ไม่ได้", role.rolreplication === false);
  check("อ่านข้ามนโยบายแถวได้ (ไฟล์สำรองจะได้ครบทุกแถว)", role.rolbypassrls === true);

  await admin.unsafe(`alter role backup_reader with password '${pass}'`);
  const url = new URL(URL_IN.replace(/^postgres:/, "postgresql:"));
  url.username = "backup_reader";
  url.password = pass;
  reader = postgres(url.toString(), { max: 1, prepare: false, onnotice: () => {} });

  /* อ่านได้ครบทุกตารางในชุดสำรอง */
  const cannotRead = [];
  for (const t of TABLES) {
    try {
      await reader.unsafe(`select * from public."${t}" limit 1`);
    } catch (e) {
      if (!/does not exist/.test(e.message)) cannotRead.push(`${t} (${e.code})`);
    }
  }
  check(`อ่านตารางในชุดสำรองได้ครบ ${TABLES.length} ตาราง`, cannotRead.length === 0, cannotRead.slice(0, 5).join(", "));

  /* ทะเบียนผู้ใช้อ่านผ่านฟังก์ชันเท่านั้น สคีมา auth ต้องยังแตะไม่ได้ */
  try {
    const rows = await reader`select id from public.backup_auth_users() limit 1`;
    check("อ่านทะเบียนผู้ใช้ผ่าน backup_auth_users() ได้", Array.isArray(rows));
  } catch (e) {
    check("อ่านทะเบียนผู้ใช้ผ่าน backup_auth_users() ได้", false, String(e.message).split("\n")[0].slice(0, 60));
  }
  let authDenied = false;
  try {
    await reader`select id from auth.users limit 1`;
  } catch (e) {
    authDenied = e.code === "42501";
  }
  check("แตะสคีมา auth ตรง ๆ ไม่ได้", authDenied);

  /* ตารางนอกชุดสำรองต้องอ่านไม่ได้ */
  for (const t of ["hook_config", "push_devices"]) {
    let denied = false;
    try {
      await reader.unsafe(`select * from public."${t}" limit 1`);
    } catch (e) {
      denied = e.code === "42501";
    }
    check(`อ่านตารางนอกชุดสำรองไม่ได้ (${t})`, denied);
  }

  /* เขียนอะไรไม่ได้เลย */
  const writes = [
    ["insert", `insert into public.holidays (on_date, name) values (current_date, 'qa')`],
    ["update", `update public.employees set nick = nick`],
    ["delete", `delete from public.audit_log`],
    ["truncate", `truncate public.audit_log`],
    ["drop table", `drop table public.audit_log`],
    ["create table", `create table public.qa_probe_tbl (a int)`],
    ["alter table", `alter table public.employees add column qa_probe int`],
    ["create role", `create role qa_probe_role`],
  ];
  for (const [label, stmt] of writes) {
    let denied = false;
    let why = "";
    try {
      await reader.unsafe(stmt);
    } catch (e) {
      why = `${e.code}`;
      denied = e.code === "42501" || e.code === "0A000";
    }
    check(`ถูกปฏิเสธ: ${label}`, denied, denied ? why : "ทำสำเร็จ — ต้องไม่สำเร็จ");
  }
} catch (e) {
  console.error("ล้มกลางคัน →", String(e.message).split("\n")[0]);
  failed += 1;
} finally {
  if (reader) await reader.end();
  /* ล้างรหัสผ่านทิ้ง บัญชีกลับไปล็อกอินไม่ได้เหมือนตอนเพิ่งสร้าง */
  try { await admin.unsafe("alter role backup_reader with password null"); } catch { /* ช่างมัน */ }
  await admin.end();
}

console.log(failed ? `\nผลรวม: ไม่ผ่าน ${failed} ข้อ` : "\nผลรวม: ผ่านทั้งหมด");
process.exit(failed ? 1 : 0);
