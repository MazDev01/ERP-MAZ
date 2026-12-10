#!/usr/bin/env node
/*
 * สำรวจฝั่งฐานข้อมูล รอบที่ 290 — อ่านอย่างเดียว ไม่มีธุรกรรมที่เขียน
 *
 *   node tools/qa/r290/db-survey.mjs --url "$DATABASE_URL"
 *
 * ครอบข้อ 7 (ใครแก้ audit_log ได้) ข้อ 9 (งาน pg_cron) และข้อมูลพื้นฐานของข้อ 2
 * ไม่ฝังรหัสผ่านหรือที่อยู่ฐานข้อมูลไว้ในไฟล์ — ส่งผ่าน --url หรือ DATABASE_URL
 */
import postgres from "postgres";

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const url = arg("--url") || process.env.DATABASE_URL;
if (!url) { console.error("ต้องมี --url หรือ DATABASE_URL"); process.exit(2); }

const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
const head = (s) => console.log("\n── " + s + " ──");

try {
  head("ข้อ 7 · สิทธิ์บน audit_log");
  const g = await sql`
    select grantee, string_agg(privilege_type, ',' order by privilege_type) p
      from information_schema.role_table_grants
     where table_schema = 'public' and table_name = 'audit_log'
     group by grantee order by grantee`;
  for (const r of g) console.log(`  ${r.grantee}: ${r.p}`);
  const pol = await sql`
    select policyname, cmd, roles::text, qual, with_check
      from pg_policies where schemaname='public' and tablename='audit_log' order by policyname`;
  console.log(`  นโยบาย RLS ${pol.length} ข้อ`);
  for (const r of pol) console.log(`    ${r.cmd} · ${r.policyname} · roles=${r.roles} · using=${(r.qual ?? "-").slice(0,60)} · check=${(r.with_check ?? "-").slice(0,60)}`);
  const [rls] = await sql`select relrowsecurity, relforcerowsecurity from pg_class where oid='public.audit_log'::regclass`;
  console.log(`  RLS เปิด=${rls.relrowsecurity} บังคับกับเจ้าของตารางด้วย=${rls.relforcerowsecurity}`);

  head("ข้อ 9 · งาน pg_cron");
  let jobs = [];
  try {
    jobs = await sql`select jobid, schedule, command, nodename, username, active from cron.job order by jobid`;
  } catch (e) { console.log("  อ่าน cron.job ไม่ได้ · " + String(e.message).slice(0, 80)); }
  for (const j of jobs) {
    console.log(`  #${j.jobid} ${j.active ? "เปิด" : "ปิด"} · ${j.schedule} · รันเป็น ${j.username}`);
    console.log(`     ${String(j.command).replace(/\s+/g, " ").trim().slice(0, 150)}`);
  }
  if (jobs.length) {
    const fns = [...new Set(String(jobs.map(j=>j.command).join(" ")).match(/[a-z_]+\.[a-z_]+\s*\(/g) ?? [])]
      .map((s) => s.replace(/\s*\($/, ""));
    console.log("  ฟังก์ชันที่งานเรียก: " + fns.join(", "));
    for (const f of fns) {
      const [row] = await sql`
        select p.prosecdef, pg_get_userbyid(p.proowner) owner, p.proconfig::text cfg
          from pg_proc p join pg_namespace n on n.oid=p.pronamespace
         where n.nspname = split_part(${f}, '.', 1) and p.proname = split_part(${f}, '.', 2)
         limit 1`;
      if (row) console.log(`    ${f} · security definer=${row.prosecdef} · เจ้าของ=${row.owner} · ${row.cfg ?? "ไม่ตั้ง search_path"}`);
    }
  }

  head("ตารางลิงก์ตรวจงานลูกค้า (ข้อ 2)");
  const cols = await sql`
    select table_name, column_name, data_type
      from information_schema.columns
     where table_schema='public' and table_name like 'review%'
     order by table_name, ordinal_position`;
  let cur = "";
  for (const c of cols) { if (c.table_name !== cur) { cur = c.table_name; process.stdout.write(`\n  ${cur}: `); } process.stdout.write(`${c.column_name} `); }
  console.log();
  const rp = await sql`select tablename, policyname, cmd, roles::text from pg_policies where schemaname='public' and tablename like 'review%' order by tablename, policyname`;
  console.log(`  นโยบาย RLS ${rp.length} ข้อ`);
  for (const r of rp) console.log(`    ${r.tablename} · ${r.cmd} · ${r.policyname} · roles=${r.roles}`);

  head("push_devices · RLS");
  const pd = await sql`select policyname, cmd, roles::text, qual from pg_policies where schemaname='public' and tablename='push_devices'`;
  for (const r of pd) console.log(`  ${r.cmd} · ${r.policyname} · roles=${r.roles} · using=${(r.qual ?? "-").slice(0,80)}`);
  const pdg = await sql`select grantee, string_agg(privilege_type,',' order by privilege_type) p
    from information_schema.role_table_grants where table_schema='public' and table_name='push_devices' group by grantee`;
  for (const r of pdg) console.log(`  สิทธิ์ ${r.grantee}: ${r.p}`);
} finally {
  await sql.end();
}
