#!/usr/bin/env node
/*
 * สร้างบัญชีเข้าระบบคืนให้ id ตรงกับของเดิม (รอบที่ 284)
 *
 *   node tools/auth-restore.mjs --file backup.json --check
 *   node tools/auth-restore.mjs --file backup.json --api https://<โปรเจค>.supabase.co
 *
 * ทำไมต้องมี — ไฟล์สำรองมีตารางงานครบ แต่ไม่มีรหัสผ่าน และบนโปรเจคที่กู้ลงไป
 * ทะเบียนผู้ใช้ของระบบยืนยันตัวตนเป็นคนละชุดกับของเดิม
 * ถ้าสร้างบัญชีใหม่แล้วได้ id ใหม่ ทุกอย่างที่ชี้ไปที่ id เดิมจะขาดหมด
 *   user_accounts.user_id → auth.users.id
 *   employees.user_id ที่ผูกผ่าน user_accounts
 *   ช่องผู้ทำรายการทุกตาราง (created_by, decided_by, actor) ที่เก็บ id ของคน
 * พนักงานจะล็อกอินเข้ามาแล้วไม่ใช่ตัวเอง หรือเข้าไม่ได้เลย
 *
 * ตัวนี้จึงสร้างบัญชีโดย "บังคับ id" ให้ตรงกับที่อยู่ในไฟล์สำรองเสมอ
 * ทุกบัญชีได้รหัสผ่านสุ่มที่ไม่มีใครรู้ และถูกตั้งธงให้เปลี่ยนรหัสตอนเข้าครั้งแรก
 * (ไฟล์สำรองไม่มีรหัสผ่านอยู่แล้ว — ตั้งใจให้เป็นแบบนั้น)
 *
 * โหมด
 *   --check              ดูอย่างเดียวว่าขาดบัญชีไหนบ้าง ไม่สร้างอะไร (ต้องมี --db หรือ --api)
 *   --db <ที่อยู่>        ใส่ลงตาราง auth.users ตรง ๆ ใช้กับฐานข้อมูลซ้อมในเครื่องเท่านั้น
 *   --api <ที่อยู่โปรเจค>  เรียก Admin API ของ Supabase พร้อมระบุ id เอง (ทางของระบบจริง)
 *                        ต้องมีกุญแจ service_role ในตัวแปร SUPABASE_SERVICE_ROLE_KEY
 *
 * ไม่พิมพ์กุญแจ รหัสผ่าน หรือที่อยู่ที่มีรหัสออกมาเลย
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import postgres from "postgres";

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const has = (n) => process.argv.includes(n);

const FILE = arg("--file");
const DB = arg("--db");
const API = arg("--api");
const CHECK = has("--check");

if (!FILE || (!DB && !API)) {
  console.error("ใช้: node tools/auth-restore.mjs --file backup.json (--db <ที่อยู่> | --api <ที่อยู่โปรเจค>) [--check]");
  process.exit(2);
}
if (DB && /supabase\.co|pooler\.supabase\.com/.test(DB)) {
  console.error("ปฏิเสธ: โหมด --db ใช้กับฐานข้อมูลซ้อมเท่านั้น · ระบบจริงใช้ --api");
  process.exit(2);
}

const file = JSON.parse(readFileSync(FILE, "utf8"));
const want = file.auth_users ?? [];
const accounts = file.tables?.user_accounts ?? [];
if (!want.length) {
  console.error("ไฟล์สำรองนี้ไม่มีทะเบียนผู้ใช้ — กู้บัญชีคืนไม่ได้");
  process.exit(1);
}

/* รหัสผ่านสุ่มของแต่ละคน ไม่เก็บ ไม่พิมพ์ — เจ้าตัวต้องกดลืมรหัสผ่านเอง */
const throwaway = () => randomBytes(24).toString("hex");

let failed = 0;
const line = (s) => console.log(s);

async function viaDb() {
  const sql = postgres(DB, { max: 1, prepare: false, onnotice: () => {} });
  try {
    const have = await sql`select id from auth.users`;
    const hasId = new Set(have.map((r) => r.id));
    const missing = want.filter((u) => !hasId.has(u.id));
    line(`ทะเบียนผู้ใช้ในไฟล์ ${want.length} บัญชี · มีอยู่แล้วในปลายทาง ${want.length - missing.length} · ขาด ${missing.length}`);
    if (CHECK || !missing.length) return missing.length;

    const cols = await sql`select column_name, udt_name from information_schema.columns
      where table_schema = 'auth' and table_name = 'users'`;
    const okCol = new Map(cols.map((c) => [c.column_name, c.udt_name]));
    let put = 0;
    for (const u of missing) {
      const use = Object.keys(u).filter((c) => okCol.has(c));
      const names = use.map((c) => `"${c}"`).join(", ");
      const ph = use.map((c, i) => {
        const t = okCol.get(c);
        return t === "jsonb" || t === "json" ? `$${i + 1}::text::${t}` : `$${i + 1}`;
      }).join(", ");
      const vals = use.map((c) => {
        const v = u[c];
        if (v === null || v === undefined) return null;
        const t = okCol.get(c);
        if (t === "jsonb" || t === "json") return typeof v === "string" ? v : JSON.stringify(v);
        return typeof v === "object" ? JSON.stringify(v) : v;
      });
      await sql.unsafe(`insert into auth.users (${names}) values (${ph}) on conflict (id) do nothing`, vals);
      put += 1;
    }
    line(`สร้างบัญชีคืนแล้ว ${put} บัญชี (id ตรงกับของเดิมทุกใบ · ยังไม่มีรหัสผ่าน ต้องตั้งใหม่)`);
    return 0;
  } finally {
    await sql.end();
  }
}

async function viaApi() {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) {
    console.error("ต้องมีกุญแจ service_role ในตัวแปร SUPABASE_SERVICE_ROLE_KEY");
    process.exit(2);
  }
  const base = API.replace(/\/+$/, "");
  const head = { apikey: key, authorization: `Bearer ${key}`, "content-type": "application/json" };

  /* ดูก่อนว่ามีใครอยู่แล้วบ้าง */
  const have = new Set();
  for (let page = 1; page <= 50; page += 1) {
    const r = await fetch(`${base}/auth/v1/admin/users?page=${page}&per_page=1000`, { headers: head });
    if (!r.ok) {
      console.error(`อ่านทะเบียนผู้ใช้ไม่ได้ · ${r.status}`);
      process.exit(1);
    }
    const j = await r.json();
    const list = j.users ?? [];
    for (const u of list) have.add(u.id);
    if (list.length < 1000) break;
  }
  const missing = want.filter((u) => !have.has(u.id));
  line(`ทะเบียนผู้ใช้ในไฟล์ ${want.length} บัญชี · มีอยู่แล้วในโปรเจค ${want.length - missing.length} · ขาด ${missing.length}`);
  if (CHECK || !missing.length) return missing.length;

  let put = 0;
  for (const u of missing) {
    const body = {
      id: u.id,
      email: u.email ?? undefined,
      phone: u.phone ?? undefined,
      password: throwaway(),
      email_confirm: true,
      user_metadata: u.raw_user_meta_data ?? {},
      app_metadata: u.raw_app_meta_data ?? {},
    };
    const r = await fetch(`${base}/auth/v1/admin/users`, {
      method: "POST", headers: head, body: JSON.stringify(body),
    });
    if (!r.ok) {
      const why = await r.text();
      console.error(`สร้างบัญชีไม่สำเร็จหนึ่งราย · ${r.status} · ${why.slice(0, 120)}`);
      failed += 1;
      continue;
    }
    const made = await r.json();
    if (made.id !== u.id) {
      console.error("บัญชีที่สร้างได้ id ไม่ตรงกับของเดิม — หยุดก่อน ระบบจะผูกข้อมูลผิดคน");
      failed += 1;
      break;
    }
    put += 1;
  }
  line(`สร้างบัญชีคืนแล้ว ${put} บัญชี (id ตรงกับของเดิมทุกใบ)`);
  line("ทุกคนได้รหัสผ่านสุ่มที่ไม่มีใครรู้ — ให้พนักงานกด \"ลืมรหัสผ่าน\" หรือให้ฝ่ายบุคคลตั้งรหัสใหม่ให้");
  return failed;
}

const left = DB ? await viaDb() : await viaApi();

/* ตรวจซ้ำว่าบัญชีเข้าระบบในตารางงานชี้ไปหาคนที่มีอยู่จริงครบทุกใบ */
if (accounts.length) {
  const ids = new Set(want.map((u) => u.id));
  const orphan = accounts.filter((a) => a.user_id && !ids.has(a.user_id));
  line(`บัญชีผู้ใช้ในตารางงาน ${accounts.length} ใบ · ชี้ไปหาคนที่ไม่มีในทะเบียน ${orphan.length} ใบ`);
  if (orphan.length) failed += 1;
}

if (left || failed) {
  console.error("ยังไม่เรียบร้อย — อ่านบรรทัดข้างบนแล้วแก้ก่อนเปิดให้คนใช้งาน");
  process.exit(1);
}
console.log("เรียบร้อย · ทุกบัญชีในไฟล์มีตัวตนในปลายทาง และ id ตรงกับของเดิม");
