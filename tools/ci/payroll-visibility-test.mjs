#!/usr/bin/env node
/*
 * ฟังก์ชันที่อยู่ในสายเงินเดือนเดียวกัน ต้องเปิดให้บทบาทชุดเดียวกันเห็น (รอบที่ 327)
 *
 *   node tools/ci/payroll-visibility-test.mjs --url <ฐานข้อมูลทดสอบ>
 *   node tools/ci/payroll-visibility-test.mjs --url <ฐานจริง> --allow-prod
 *
 * อ่านอย่างเดียว ไม่เขียนอะไรเลย
 *
 * ที่มา: timesheet() เปิดให้แค่ hr ส่วน payroll_lines() เปิดให้ทั้ง hr และ ceo
 * ผล คือ CEO คิดนาทีมาสายได้ 0 เสมอ ยอดจึงไม่ตรงกับที่ฝ่ายบุคคลส่ง
 * แล้ว decide_payroll เห็นยอดต่างก็ล้มการอนุมัติทิ้งเป็น approval_stale
 * เดือนไหนมีคนมาสายแม้นาทีเดียว อนุมัติเงินเดือนไม่ได้เลย และส่งใหม่กี่รอบก็วนอยู่อย่างนั้น
 *
 * ชุดนี้ดึงด่านบทบาทจากตัวฟังก์ชันจริง แล้วเทียบว่าทุกตัวในสายเดียวกันเปิดให้ใครเท่ากัน
 * ใครเพิ่มหรือลืมบทบาทในตัวใดตัวหนึ่ง ชุดนี้จะแดง
 */
import postgres from "postgres";

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const url = arg("--url") || process.env.DB_URL || process.env.DBURL || process.env.DATABASE_URL;
if (!url) { console.error("ต้องบอกที่อยู่ฐานข้อมูล: --url <...>"); process.exit(2); }
if (/supabase\.co|pooler\.supabase/.test(url) && !process.argv.includes("--allow-prod")) {
  console.error("นี่คือฐานจริง — ใส่ --allow-prod มาเองถ้าตั้งใจ (ชุดนี้อ่านอย่างเดียว)");
  process.exit(2);
}

/* ฟังก์ชันที่ยอดของมันต้องตรงกันทั้งสาย: ฝ่ายบุคคลคิด → ส่ง → CEO คิดเองแล้วเทียบ → อนุมัติ
 * รอบ 562: ด่านบทบาทย้ายไปอยู่ที่แกน timesheet_span (timesheet แค่ delegate มาที่แกนนี้)
 * จึงตรวจที่ตัวแกนซึ่งเป็นคนกรองแถวจริง */
const CHAIN = ["timesheet_span", "payroll_lines", "week_lines"];

const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
let failed = 0;
const seen = {};

for (const fn of CHAIN) {
  const rows = await sql`select pg_get_functiondef(p.oid) d from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = ${fn}`;
  if (!rows.length) { failed += 1; console.log(`ไม่ผ่าน ไม่มีฟังก์ชัน ${fn} ในฐานข้อมูล`); continue; }

  /* ด่านหน้าตาแบบนี้: (e.id = public.my_employee_id() or public.has_role('hr') or ...) */
  const def = rows.map((r) => r.d).join("\n");
  const m = def.match(/my_employee_id\(\)((?:\s*or\s*public\.has_role\('[a-z_]+'\))*)\s*\)/);
  if (!m) { failed += 1; console.log(`ไม่ผ่าน ${fn.padEnd(16)} หาด่านบทบาทในฟังก์ชันไม่เจอ (เขียนด่านแบบอื่นหรือไม่มีด่าน)`); continue; }
  seen[fn] = [...m[1].matchAll(/has_role\('([a-z_]+)'\)/g)].map((x) => x[1]).sort();
}

const got = Object.keys(seen);
if (got.length === CHAIN.length) {
  const first = seen[got[0]].join(" ");
  for (const fn of got.slice(1)) {
    const same = seen[fn].join(" ") === first;
    if (!same) failed += 1;
    console.log(`${same ? "ผ่าน  " : "ไม่ผ่าน"} ${fn.padEnd(16)} เปิดให้ [${seen[fn].join(" ") || "ไม่มีใคร"}] · ${got[0]} เปิดให้ [${first || "ไม่มีใคร"}]`);
  }
  /* ทั้งสายต้องมีอย่างน้อย hr กับ ceo เพราะสองคนนี้ต้องเห็นยอดชุดเดียวกันถึงจะอนุมัติผ่าน */
  for (const need of ["hr", "ceo"]) {
    const miss = got.filter((fn) => !seen[fn].includes(need));
    if (miss.length) failed += 1;
    console.log(`${miss.length ? "ไม่ผ่าน" : "ผ่าน  "} ทุกตัวในสายเปิดให้ ${need.padEnd(10)}${miss.length ? ` — ขาดใน ${miss.join(" ")}` : ""}`);
  }
}

await sql.end();
console.log(failed === 0 ? "\nผ่าน: สายเงินเดือนเปิดให้บทบาทชุดเดียวกันทั้งเส้น" : `\nไม่ผ่าน ${failed} ข้อ`);
process.exit(failed === 0 ? 0 : 1);
