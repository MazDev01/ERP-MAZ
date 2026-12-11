#!/usr/bin/env node
/*
 * ทุกตารางใน public ต้องมีคำตอบว่า "สำรองหรือไม่สำรอง" (รอบที่ 301)
 *
 *   node tools/ci/backup-coverage-test.mjs --url <ที่อยู่ฐานข้อมูลทดสอบ>
 *
 * ที่มา: ซ้อมกู้ไฟล์สำรองรอบที่ 300 เจอ 14 ตารางที่ไม่อยู่ในชุดสำรอง
 * ส่วนใหญ่ตั้งใจไม่สำรอง แต่ ss_wage_bands หลุดออกไปโดยไม่มีใครรู้
 * ซึ่งตั้งแต่รอบที่ 300 ตารางนั้นเป็นแหล่งเดียวของเพดานประกันสังคม
 * กู้ไฟล์สำรองแล้วค่าที่ฝ่ายบุคคลแก้ไว้จะหายกลับไปเป็นค่าตั้งต้นของ migration
 *
 * ด่านนี้บังคับว่าตารางใหม่ต้องถูกใส่ในรายการใดรายการหนึ่ง จะลืมเงียบ ๆ ไม่ได้
 */
import { readFileSync } from "node:fs";
import postgres from "postgres";

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const URL_IN = arg("--url") || process.env.DB_URL || process.env.DBURL;
if (!URL_IN) { console.error("ต้องบอกที่อยู่ฐานข้อมูล: --url <...> หรือ DB_URL"); process.exit(2); }
const sql = postgres(URL_IN, { max: 1, prepare: false, onnotice: () => {} });

let failed = 0;
const check = (name, got, want) => {
  const ok = String(got) === String(want);
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(52)} ได้ ${String(got).padEnd(14)} ต้องได้ ${want}`);
};
const read = (p) => JSON.parse(readFileSync(new URL("../../" + p, import.meta.url), "utf8"));

const kept = read("src/lib/backup-tables.json").tables;
const skip = read("src/lib/backup-skipped.json");
const skipped = [...skip.secret, ...skip.ephemeral];

const all = (await sql`select table_name from information_schema.tables
                        where table_schema = 'public' and table_type = 'BASE TABLE'
                        order by table_name`).map((r) => r.table_name);
await sql.end();

console.log(`ตารางใน public ${all.length} · ชุดสำรอง ${kept.length} · ตั้งใจไม่สำรอง ${skipped.length}`);

/* ── 1. ไม่มีตารางไหนตกหล่นจากทั้งสองรายการ ── */
const orphan = all.filter((t) => !kept.includes(t) && !skipped.includes(t));
check("ทุกตารางมีคำตอบว่าสำรองหรือไม่", orphan.length === 0 ? 0 : orphan.join(", "), 0);

/* ── 2. ไม่มีชื่อซ้ำอยู่สองรายการ ── */
const both = kept.filter((t) => skipped.includes(t));
check("ไม่มีตารางอยู่ทั้งสองรายการ", both.length === 0 ? 0 : both.join(", "), 0);

/* ── 3. ไม่มีชื่อผีในรายการ (ตารางถูกลบไปแล้วแต่ชื่อยังค้าง) ── */
const ghostKept = kept.filter((t) => !all.includes(t));
const ghostSkip = skipped.filter((t) => !all.includes(t));
check("ชุดสำรองไม่มีชื่อตารางที่ไม่มีจริง", ghostKept.length === 0 ? 0 : ghostKept.join(", "), 0);
check("รายการไม่สำรองไม่มีชื่อตารางที่ไม่มีจริง", ghostSkip.length === 0 ? 0 : ghostSkip.join(", "), 0);

/*
 * ── 4. ของที่เป็นค่าตั้งค่าธุรกิจต้องอยู่ในชุดสำรองเสมอ ──
 * ตารางพวกนี้คนแก้ได้จากหน้าเว็บ ค่าที่แก้ไม่มีอยู่ใน migration
 * หลุดจากชุดสำรองแล้วกู้กลับมาจะได้ค่าตั้งต้น ไม่ใช่ค่าที่ใช้งานจริง
 */
for (const t of ["ss_wage_bands", "system_settings", "holidays", "approval_routes"]) {
  if (!all.includes(t)) continue;
  check(`${t} อยู่ในชุดสำรอง`, kept.includes(t), true);
}

/* ── 5. ของลับต้องไม่อยู่ในชุดสำรอง เพราะไฟล์สำรองดาวน์โหลดได้ ── */
for (const t of skip.secret) {
  if (!all.includes(t)) continue;
  check(`${t} ต้องไม่อยู่ในชุดสำรอง (เป็นของลับ)`, kept.includes(t), false);
}

/* ── 6. RESTORE.md ต้องอธิบายรายการที่ไม่สำรองไว้ครบทุกชื่อ ── */
const doc = readFileSync(new URL("../../tools/RESTORE.md", import.meta.url), "utf8");
const undoc = skipped.filter((t) => !doc.includes(t));
check("RESTORE.md อธิบายไว้ครบทุกตารางที่ไม่สำรอง", undoc.length === 0 ? 0 : undoc.join(", "), 0);

console.log(failed === 0 ? "\nชุดสำรองครอบคลุมครบ ไม่มีตารางตกหล่น" : `\nไม่ผ่าน ${failed} ข้อ`);
process.exit(failed === 0 ? 0 : 1);
