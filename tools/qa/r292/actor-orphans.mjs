#!/usr/bin/env node
/*
 * ไล่ทุกช่องที่เก็บ "รหัสคนทำรายการ" ทุกตาราง แล้วนับว่าชี้ไปหาอะไรได้จริงกี่แถว
 *
 *   node tools/qa/r292/actor-orphans.mjs --url "$DB_URL"
 *
 * อ่านอย่างเดียว — ไม่แก้ข้อมูล ไม่เพิ่มกฎ ไม่ลบอะไร
 *
 * ทำไมต้องนับก่อน: ช่องพวกนี้ไม่มี foreign key ผูกไว้ ค่าที่อยู่ในนั้นจึงอาจชี้ไปหา
 * บัญชีที่ไม่มีอยู่ (ชื่อลอย) หรือชี้ไปหา "ทะเบียนพนักงาน" แทน "บัญชีเข้าระบบ"
 * ถ้าใส่ foreign key ทันทีโดยไม่ดู จะล้มเพราะข้อมูลเก่า หรือผูกผิดตารางเป้าหมาย
 *
 * แต่ละช่องรายงาน
 *   ทั้งหมด        — แถวที่มีค่า (ไม่นับ null)
 *   ตรงบัญชี       — ค่าที่เจอใน user_accounts.user_id
 *   ตรงทะเบียนผู้ใช้ — ค่าที่เจอใน auth.users.id
 *   ตรงพนักงาน     — ค่าที่เจอใน employees.id
 *   ลอย            — ไม่เจอในสามตารางนั้นเลย
 */
import postgres from "postgres";

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const url = arg("--url") || process.env.DB_URL || process.env.DATABASE_URL;
if (!url) { console.error("ต้องมี --url หรือ DB_URL"); process.exit(2); }

const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });

try {
  /* ช่องที่ชื่อบอกว่าเป็นคนทำรายการ และชนิดเป็น uuid */
  const cols = await sql`
    select c.table_name as t, c.column_name as c, c.is_nullable as nul
      from information_schema.columns c
      join information_schema.tables x
        on x.table_schema = c.table_schema and x.table_name = c.table_name and x.table_type = 'BASE TABLE'
     where c.table_schema = 'public'
       and c.udt_name = 'uuid'
       and (c.column_name ~ '(_by|_by_id|^by_id$|^actor$|^actor_id$|^user_id$)$'
            or c.column_name in ('seller_id', 'pm_id', 'presales_id', 'owner_id', 'approver_id', 'decider_id'))
     order by c.table_name, c.column_name`;

  /* ช่องไหนมี foreign key ผูกอยู่แล้ว ผูกไปตารางไหน */
  const fks = await sql`
    select c.conrelid::regclass::text as t, a.attname as c,
           c.confrelid::regclass::text as ref, c.confdeltype as del
      from pg_constraint c
      join unnest(c.conkey) k on true
      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k
     where c.contype = 'f' and c.connamespace = 'public'::regnamespace`;
  const fkOf = new Map(fks.map((f) => [`${f.t}.${f.c}`, `${f.ref} (ลบแล้ว=${f.del})`]));

  console.log(`ช่องที่เข้าข่าย ${cols.length} ช่อง · กำลังนับทีละช่อง\n`);
  const head = "ตาราง.ช่อง".padEnd(42) + "ทั้งหมด  บัญชี  ทะเบียน  พนักงาน  ลอย   foreign key เดิม";
  console.log(head);
  console.log("-".repeat(head.length + 10));

  let floatRows = 0;
  const floats = [];
  const noFk = [];
  for (const { t, c } of cols) {
    const q = `
      select count(v)::int as all_n,
             count(*) filter (where ua.user_id is not null)::int as acc_n,
             count(*) filter (where au.id is not null)::int as auth_n,
             count(*) filter (where em.id is not null)::int as emp_n,
             count(*) filter (where v is not null and ua.user_id is null and au.id is null and em.id is null)::int as lost_n
        from (select "${c}" as v from public."${t}") s
        left join public.user_accounts ua on ua.user_id = s.v
        left join auth.users au on au.id = s.v
        left join public.employees em on em.id = s.v
       where s.v is not null`;
    let r;
    try { r = (await sql.unsafe(q))[0]; }
    catch (e) { console.log(`${(t + "." + c).padEnd(42)} อ่านไม่ได้: ${e.code}`); continue; }
    const key = `${t}.${c}`;
    const fk = fkOf.get(key) ?? "—";
    if (r.all_n === 0 && fk === "—") continue; /* ช่องว่างทั้งตาราง ไม่มีอะไรให้ดู */
    console.log(
      key.padEnd(42) +
      String(r.all_n).padStart(6) + String(r.acc_n).padStart(7) + String(r.auth_n).padStart(8) +
      String(r.emp_n).padStart(9) + String(r.lost_n).padStart(6) + "   " + fk,
    );
    if (r.lost_n > 0) { floatRows += r.lost_n; floats.push(`${key} = ${r.lost_n} แถว`); }
    if (fk === "—" && r.all_n > 0) noFk.push(key);
  }

  console.log("\n── สรุป ──");
  console.log(`ช่องที่ยังไม่มี foreign key แต่มีข้อมูลอยู่: ${noFk.length} ช่อง`);
  if (floatRows === 0) {
    console.log("ไม่มีแถวที่ชี้ไปหาบัญชีที่ไม่มีอยู่เลย — ใส่ foreign key ได้");
  } else {
    console.log(`พบแถวที่ชี้ไปหาของที่ไม่มีอยู่ ${floatRows} แถว — ต้องตัดสินใจก่อนใส่ foreign key`);
    for (const f of floats) console.log("   " + f);
  }
} finally {
  await sql.end();
}
