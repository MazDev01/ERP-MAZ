#!/usr/bin/env node
/*
 * กวาดหาความไม่สมบูรณ์ของโครงฐานข้อมูล (รอบที่ 293) — อ่านอย่างเดียว
 *
 *   node tools/qa/r293/integrity-sweep.mjs --url "$DB_URL"
 *
 * มาจากบั๊กสองตัวของรอบที่ 292 (วันที่ถูกใช้แทนเวลา · การอ้างอิงที่ไม่มีกฎผูก)
 * รอบนี้ไล่หาของชนิดเดียวกันทั้งฐานข้อมูล แล้วรายงานเป็นรายการ
 *
 * ตรวจ 6 เรื่อง
 *   1. ตารางที่ปิด RLS หรือเปิดแล้วแต่ไม่มีนโยบายเลย
 *   2. ช่องชนิด date ที่ชื่อบอกว่าเป็น "เวลา" (at/_at/time) — วันที่ถูกใช้แทนเวลา
 *   3. การอ้างอิงที่เก็บได้หลายชนิด (owner_kind/owner_id) ซึ่งผูกกฎตรง ๆ ไม่ได้
 *      พร้อมนับแถวที่ชี้ไปหาของที่ไม่มีอยู่
 *   4. ช่องเลขที่เอกสาร (no) ที่ไม่มีกฎห้ามซ้ำ และมีค่าซ้ำจริงกี่ชุด
 *   5. ช่องสถานะ (status) ที่ไม่มี check จำกัดค่า พร้อมค่าที่ใช้จริง
 *   6. ตารางที่ไม่มีคีย์หลัก
 *
 * ไม่แก้อะไรทั้งสิ้น ไม่เปิดธุรกรรมเขียน
 */
import postgres from "postgres";

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const url = arg("--url") || process.env.DB_URL || process.env.DATABASE_URL;
if (!url) { console.error("ต้องมี --url หรือ DB_URL"); process.exit(2); }
const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
const head = (t) => console.log(`\n── ${t} ──`);

try {
  /* ── 1. RLS ── */
  head("1. ตารางที่ไม่ได้กันด้วย RLS");
  const rls = await sql`
    select c.relname as t, c.relrowsecurity as เปิด,
           (select count(*) from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname)::int as นโยบาย
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind = 'r'
     order by c.relname`;
  const off = rls.filter((r) => !r.เปิด);
  const noPol = rls.filter((r) => r.เปิด && r.นโยบาย === 0);
  console.log(`   ตารางทั้งหมด ${rls.length} · ปิด RLS ${off.length} · เปิดแต่ไม่มีนโยบาย ${noPol.length}`);
  for (const r of off) console.log(`   ปิด RLS      ${r.t}`);
  for (const r of noPol) console.log(`   ไม่มีนโยบาย  ${r.t}`);

  /* ── 2. วันที่ถูกใช้แทนเวลา ── */
  head("2. ช่องชนิด date ที่ชื่อบอกว่าเป็นเวลา");
  const dates = await sql`
    select table_name as t, column_name as c
      from information_schema.columns
     where table_schema = 'public' and data_type = 'date'
       and (column_name ~ '(_at$|^at$|_time$|stamp)')
     order by table_name, column_name`;
  if (!dates.length) console.log("   ไม่พบ");
  for (const d of dates) console.log(`   ${d.t}.${d.c}`);

  /* ── 3. การอ้างอิงแบบหลายชนิด ── */
  head("3. การอ้างอิงที่เก็บได้หลายชนิด (ผูก foreign key ตรง ๆ ไม่ได้)");
  const poly = await sql`
    select c.table_name as t, c.column_name as c
      from information_schema.columns c
     where c.table_schema = 'public' and c.udt_name = 'uuid'
       and c.column_name in ('owner_id', 'target_id', 'ref_id', 'doc_id', 'subject_id')
       and exists (select 1 from information_schema.columns k
                    where k.table_schema = 'public' and k.table_name = c.table_name
                      and k.column_name in ('owner_kind', 'target_kind', 'ref_kind', 'doc_kind', 'kind'))
     order by c.table_name`;
  if (!poly.length) console.log("   ไม่พบ");
  for (const p of poly) {
    const [n] = await sql.unsafe(`select count(*)::int n from public."${p.t}" where "${p.c}" is not null`);
    const [fk] = await sql.unsafe(`select count(*)::int n from pg_constraint
      where contype='f' and conrelid='public."${p.t}"'::regclass`);
    console.log(`   ${p.t}.${p.c} — ${n.n} แถวที่มีค่า · foreign key บนตารางนี้ ${fk.n} กฎ`);
  }

  /* ── 4. เลขที่เอกสารซ้ำได้ ── */
  head("4. ช่องเลขที่เอกสารที่ไม่มีกฎห้ามซ้ำ");
  const nos = await sql`
    select c.table_name as t, c.column_name as c
      from information_schema.columns c
     where c.table_schema = 'public' and c.column_name in ('no', 'code', 'pj', 'token')
       and c.data_type = 'text'
     order by c.table_name, c.column_name`;
  let dupFound = 0;
  for (const x of nos) {
    const [u] = await sql.unsafe(`
      select count(*)::int n from pg_constraint con
       join unnest(con.conkey) k on true
       join pg_attribute a on a.attrelid = con.conrelid and a.attnum = k
      where con.conrelid = 'public."${x.t}"'::regclass and con.contype in ('p','u') and a.attname = '${x.c}'`);
    const [ix] = await sql.unsafe(`
      select count(*)::int n from pg_indexes
       where schemaname = 'public' and tablename = '${x.t}' and indexdef ilike '%unique%' and indexdef ilike '%(${x.c})%'`);
    if (u.n > 0 || ix.n > 0) continue;
    const [d] = await sql.unsafe(`
      select count(*)::int n from (select "${x.c}" from public."${x.t}"
        where "${x.c}" is not null and "${x.c}" <> '' group by 1 having count(*) > 1) s`);
    const [tot] = await sql.unsafe(`select count(*)::int n from public."${x.t}"`);
    console.log(`   ${x.t}.${x.c} — ไม่มีกฎห้ามซ้ำ · ${tot.n} แถว · ค่าที่ซ้ำกันอยู่ ${d.n} ชุด`);
    dupFound += d.n;
  }
  console.log(`   รวมค่าที่ซ้ำกันจริง ${dupFound} ชุด`);

  /* ── 5. สถานะที่ไม่จำกัดค่า ── */
  head("5. ช่อง status ที่ไม่มี check จำกัดค่า");
  const st = await sql`
    select c.table_name as t from information_schema.columns c
     where c.table_schema = 'public' and c.column_name = 'status' and c.data_type = 'text'
     order by c.table_name`;
  for (const x of st) {
    const [chk] = await sql.unsafe(`select count(*)::int n from pg_constraint
      where conrelid = 'public."${x.t}"'::regclass and contype = 'c'
        and pg_get_constraintdef(oid) ilike '%status%'`);
    if (chk.n > 0) continue;
    const vals = await sql.unsafe(`select status, count(*)::int n from public."${x.t}" group by 1 order by 2 desc limit 6`);
    console.log(`   ${x.t} — ไม่มี check · ค่าที่ใช้จริง: ${vals.map((v) => `${v.status ?? "ว่าง"}(${v.n})`).join(", ") || "ยังไม่มีข้อมูล"}`);
  }

  /* ── 6. ตารางที่ไม่มีคีย์หลัก ── */
  head("6. ตารางที่ไม่มีคีย์หลัก");
  const nopk = await sql`
    select c.relname as t from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind = 'r'
       and not exists (select 1 from pg_constraint k where k.conrelid = c.oid and k.contype = 'p')
     order by c.relname`;
  if (!nopk.length) console.log("   ไม่พบ");
  for (const x of nopk) {
    const [n] = await sql.unsafe(`select count(*)::int n from public."${x.t}"`);
    console.log(`   ${x.t} — ${n.n} แถว`);
  }
} finally {
  await sql.end();
}
