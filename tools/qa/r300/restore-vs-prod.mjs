#!/usr/bin/env node
/*
 * นับแถวทุกตารางในฐานข้อมูลที่กู้มา แล้วเทียบกับระบบจริง (รอบที่ 300 ข้อ 1)
 *
 *   node --env-file=.env.local tools/qa/r300/restore-vs-prod.mjs \
 *        --restored <ที่อยู่ฐานข้อมูลใน Docker พอร์ต 55434>
 *
 * ระบบจริงอ่านอย่างเดียว (DATABASE_URL) · ไม่พิมพ์ข้อมูลในแถว พิมพ์แต่จำนวน
 * ไฟล์สำรองเก่ากว่าตอนนี้เสมอ ตารางที่มีงานเดินอยู่จึงต่างกันได้ — สคริปต์แยกให้ดู
 */
import postgres from "postgres";
const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const R_URL = arg("--restored") || process.env.RESTORED_URL;
if (!R_URL) { console.error("ต้องระบุ --restored หรือ RESTORED_URL"); process.exit(2); }
if (/supabase\.co|pooler\.supabase/.test(R_URL)) { console.error("--restored ต้องเป็นฐานข้อมูลในเครื่อง"); process.exit(2); }
if (!process.env.DATABASE_URL) { console.error("ต้องมี DATABASE_URL (ใช้ --env-file=.env.local)"); process.exit(2); }

const counts = async (sql) => {
  const t = await sql`select table_name from information_schema.tables
                       where table_schema = 'public' and table_type = 'BASE TABLE' order by table_name`;
  const out = {};
  for (const { table_name } of t) {
    const r = await sql.unsafe(`select count(*)::int n from public."${table_name}"`);
    out[table_name] = r[0].n;
  }
  return out;
};

const prod = postgres(process.env.DATABASE_URL, { max: 1, prepare: false, onnotice: () => {} });
const rest = postgres(R_URL, { max: 1, prepare: false, onnotice: () => {} });
const stamp = (await prod`select now() at time zone 'Asia/Bangkok' t`)[0].t;
const [p, r] = [await counts(prod), await counts(rest)];
await prod.end(); await rest.end();

const names = [...new Set([...Object.keys(p), ...Object.keys(r)])].sort();
const same = [], diff = [], missing = [];
for (const n of names) {
  if (!(n in p)) { missing.push(`${n} (ไม่มีในระบบจริง)`); continue; }
  if (!(n in r)) { missing.push(`${n} (ไม่มีในฐานข้อมูลที่กู้)`); continue; }
  (p[n] === r[n] ? same : diff).push({ n, prod: p[n], rest: r[n] });
}
console.log(`เทียบกับระบบจริง ณ ${String(stamp).slice(0, 19)}`);
console.log(`ตารางทั้งหมด ${names.length} · ตรงกัน ${same.length} · ไม่ตรง ${diff.length} · ขาดฝั่งใดฝั่งหนึ่ง ${missing.length}`);
const rowsProd = Object.values(p).reduce((a, b) => a + b, 0);
const rowsRest = Object.values(r).reduce((a, b) => a + b, 0);
console.log(`แถวรวม: ระบบจริง ${rowsProd} · ที่กู้มา ${rowsRest} · ต่าง ${rowsProd - rowsRest}`);
if (missing.length) { console.log("\nตารางที่ขาด:"); for (const m of missing) console.log("   " + m); }
if (diff.length) {
  console.log("\nตารางที่จำนวนไม่ตรง (ของใหม่ที่เกิดหลังเวลาสำรอง จะอยู่ในนี้):");
  for (const d of diff.sort((a, b) => Math.abs(b.prod - b.rest) - Math.abs(a.prod - a.rest))) {
    console.log(`   ${d.n.padEnd(30)} ระบบจริง ${String(d.prod).padStart(6)} · ที่กู้มา ${String(d.rest).padStart(6)} · ต่าง ${d.prod - d.rest}`);
  }
}
process.exit(missing.length ? 1 : 0);
