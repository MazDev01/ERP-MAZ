#!/usr/bin/env node
/*
 * ด่านความปลอดภัยของฐานข้อมูลจริง (รอบที่ 316)
 *
 *   node --env-file=.env.local tools/qa/r316/live-security.mjs
 *
 * อ่านอย่างเดียวทั้งหมด ไม่เขียนอะไรลงฐานจริง
 */
import { readFileSync } from "node:fs";
import postgres from "postgres";

/* นิยามของโปรเจคเอง — ตารางที่ต้องสำรอง และตารางที่ตั้งใจไม่สำรอง */
const keep = JSON.parse(readFileSync("src/lib/backup-tables.json", "utf8")).tables;
const skip = JSON.parse(readFileSync("src/lib/backup-skipped.json", "utf8"));
const skipped = [...skip.secret, ...skip.ephemeral];
const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false, onnotice: () => {} });
let bad = 0;
const ok = (name, got, want) => {
  const pass = String(got) === String(want);
  if (!pass) bad += 1;
  console.log(`${pass ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(54)} ได้ ${String(got).padEnd(8)} ต้องได้ ${want}`);
};

ok("ตารางที่ไม่ได้เปิดกติกาแถว (RLS)",
  (await sql`select count(*) n from pg_tables t
      join pg_class c on c.relname = t.tablename and c.relnamespace = 'public'::regnamespace
     where t.schemaname = 'public' and not c.relrowsecurity`)[0].n, 0);

/*
 * เปิด RLS แล้วไม่มี policy = ปฏิเสธทุกคนโดยปริยาย ซึ่งปลอดภัยและตั้งใจ
 * ตารางพวกนี้เขียนผ่านฟังก์ชันของระบบเท่านั้น (ตัวนับเลข · กันยิงซ้ำ · คิวแจ้งเตือน)
 * ที่ต้องกันคือ "ตารางข้อมูลงาน" หลุดมาอยู่ในสภาพนี้ แล้วไม่มีใครอ่านได้เลย
 */
{
  const stuck = await sql`select c.relname from pg_class c
     where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relrowsecurity
       and not exists (select 1 from pg_policy p where p.polrelid = c.oid)`;
  const names = stuck.map((r) => r.relname);
  /*
   * doc_counters อยู่ในชุดสำรอง (ต้องกู้คืนเลขที่เอกสารได้) แต่ห้ามให้ใครอ่านหรือแก้ตรง ๆ
   * เลขที่เอกสารออกผ่าน next_doc_no ซึ่งเป็น security definer เท่านั้น จึงถูกต้องที่ไม่มี policy
   */
  const expected = ["doc_counters"];
  const business = names.filter((n) => keep.includes(n) && !expected.includes(n));
  ok("ตารางข้อมูลงานที่ไม่มีใครอ่านได้เลย", business.length, 0);
  if (business.length) console.log(`       ติดอยู่: ${business.join(" · ")}`);
  console.log(`ข้อมูล  ตารางภายในที่ปฏิเสธทุกคนโดยตั้งใจ ${names.length} ตาราง (รวม doc_counters ที่ออกเลขผ่านฟังก์ชันเท่านั้น)`);
}

ok("สิทธิ์ที่เปิดให้บทบาท anon บนตาราง",
  (await sql`select count(*) n from information_schema.role_table_grants
     where table_schema = 'public' and grantee = 'anon'`)[0].n, 0);

ok("ฟังก์ชัน security definer ที่ไม่ได้ล็อก search_path",
  (await sql`select count(*) n from pg_proc p
     where p.pronamespace = 'public'::regnamespace and p.prosecdef
       and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) x where x like 'search_path=%')`)[0].n, 0);

/*
 * ตารางที่ "ตั้งใจไม่สำรอง" มีรายชื่ออยู่ใน src/lib/backup-skipped.json อยู่แล้ว
 * (ของลับกับของชั่วคราว เช่นตัวกันยิงซ้ำและคิวแจ้งเตือน) นับเป็นขาดไม่ได้
 * ใช้ to_regclass กัน 42P01 ตอนมีตารางหายระหว่างอ่าน
 */
{
  const rows = await sql`select x.r::text t from (
       select to_regclass(format('public.%I', t.tablename)) r from pg_tables t where t.schemaname = 'public'
     ) x where x.r is not null and not has_table_privilege('backup_reader', x.r, 'SELECT')`;
  const missing = rows.map((r) => r.t.replace(/^public\./, "")).filter((n) => !skipped.includes(n));
  ok("ตารางข้อมูลงานที่ยังไม่เข้าชุดสำรอง", missing.length, 0);
  if (missing.length) console.log(`       ขาด: ${missing.join(" · ")}`);
}

const v = (await sql`select count(*) n from pg_views where schemaname = 'public'
   and definition ilike '%security_definer%'`)[0].n;
ok("วิวที่ทำงานด้วยสิทธิ์เจ้าของ (security definer)", v, 0);

console.log(bad === 0 ? "\nผลรวม: ด่านความปลอดภัยของฐานจริงผ่านทั้งหมด" : `\nผลรวม: ไม่ผ่าน ${bad} ข้อ`);
await sql.end();
process.exit(bad === 0 ? 0 : 1);
