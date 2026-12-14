#!/usr/bin/env node
/*
 * เหตุผลที่ฐานข้อมูลตอบ ต้องมีคำแปลไทยบนหน้าจอ (รอบที่ 326)
 *
 *   node tools/ci/reason-say-test.mjs --url <ฐานข้อมูลทดสอบ>
 *   node tools/ci/reason-say-test.mjs --url <ฐานจริง> --allow-prod
 *
 * อ่านอย่างเดียว ไม่เขียนอะไรเลย
 *
 * ที่มา: กดส่งใบเสนอราคาไปวางบิลแล้วฐานข้อมูลไม่รับ กล่องปิดตัวเองเงียบ ๆ
 * ไม่บอกอะไรเลย เพราะ CRM_REASON ไม่มีคำแปลของ already_billed expired replaced not_open
 * และกดปิดรอบก่อนพ้นวันตัดรอบขึ้น "ลองใหม่อีกครั้ง" ทั้งที่ลองกี่ครั้งก็ไม่ผ่าน
 *
 * ชุดนี้ดึงเหตุผลจากตัวฟังก์ชันจริง แล้วเทียบกับตารางคำแปลในโค้ด
 * เพิ่มเหตุผลใหม่ในฟังก์ชันโดยลืมเติมคำแปล ชุดนี้จะแดง
 */
import { readFileSync } from "node:fs";
import postgres from "postgres";

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const url = arg("--url") || process.env.DB_URL || process.env.DBURL || process.env.DATABASE_URL;
if (!url) { console.error("ต้องบอกที่อยู่ฐานข้อมูล: --url <...>"); process.exit(2); }
if (/supabase\.co|pooler\.supabase/.test(url) && !process.argv.includes("--allow-prod")) {
  console.error("นี่คือฐานจริง — ใส่ --allow-prod มาเองถ้าตั้งใจ (ชุดนี้อ่านอย่างเดียว)");
  process.exit(2);
}

/* ฟังก์ชันที่ผู้ใช้กดแล้วเห็นผลตรง ๆ → ไฟล์ที่เก็บตารางคำแปลของเส้นทางนั้น */
const PAIRS = [
  { fns: ["accept_quotation"], file: "src/lib/supabase/crm.ts", map: "CRM_REASON" },
  { fns: ["close_period", "reopen_period"], file: "src/lib/supabase/periods.ts", map: "PERIOD_REASON" },
];

/* เหตุผลที่ไม่ต้องแปล เพราะหน้าจอไม่เคยเห็น — ต้องเขียนเหตุผลกำกับไว้เสมอ */
const SKIP = {
  /* ด่านสิทธิ์ของฟังก์ชันนี้คือ can_write_quotation ซึ่งหน้าขายผ่านอยู่แล้ว
     แต่แปลไว้ด้วยอยู่ดีผ่านคีย์ denied ของตารางเดียวกัน */
};

const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
let failed = 0;

for (const { fns, file, map } of PAIRS) {
  const src = readFileSync(file, "utf8");
  const start = src.indexOf(`${map}: Record<string, string> = {`);
  if (start < 0) { failed += 1; console.log(`ไม่ผ่าน หาตาราง ${map} ใน ${file} ไม่เจอ`); continue; }
  const block = src.slice(start, src.indexOf("};", start));
  const keys = new Set([...block.matchAll(/^\s*([a-z_0-9]+):/gm)].map((m) => m[1]));

  for (const fn of fns) {
    const rows = await sql`select pg_get_functiondef(p.oid) d from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = ${fn}`;
    if (!rows.length) { failed += 1; console.log(`ไม่ผ่าน ไม่มีฟังก์ชัน ${fn} ในฐานข้อมูล`); continue; }
    const def = rows.map((r) => r.d).join("\n");
    const reasons = [...new Set([...def.matchAll(/'reason',\s*'([a-z_0-9]+)'/g)].map((m) => m[1]))].sort();
    const missing = reasons.filter((r) => !keys.has(r) && !SKIP[r]);
    const ok = missing.length === 0;
    if (!ok) failed += 1;
    console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${fn.padEnd(16)} ตอบ ${String(reasons.length).padStart(2)} เหตุผล · ${map} แปลครบ${ok ? "" : ` — ขาด ${missing.join(" ")}`}`);
  }
}

await sql.end();
console.log(failed === 0 ? "\nทุกเหตุผลที่ผู้ใช้เจอได้มีคำแปลไทยครบ" : `\nไม่ผ่าน ${failed} ข้อ`);
process.exit(failed === 0 ? 0 : 1);
