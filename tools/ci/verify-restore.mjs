#!/usr/bin/env node
/*
 * ซ้อมกู้คืนแล้วนับแถวเทียบกับไฟล์สำรอง (รอบที่ 282)
 *
 *   node tools/ci/verify-restore.mjs --file backup.json --url "postgresql://...127.0.0.1..."
 *
 * ใช้หลัง tools/restore.mjs กู้ลงฐานข้อมูลเปล่าแล้ว ตรวจว่าทุกตารางได้แถวครบเท่าไฟล์
 * ไฟล์สำรองที่กู้ได้ไม่ครบคือไฟล์ที่ใช้ไม่ได้จริง ต้องฟ้องตั้งแต่วันที่สำรอง
 * ไม่ใช่วันที่ข้อมูลหายแล้วเพิ่งมารู้
 *
 * ปฏิเสธทันทีถ้าปลายทางไม่ใช่เครื่องตัวเอง — ตัวนี้อ่านอย่างเดียวก็จริง
 * แต่ไม่ควรมีเครื่องมือในชุดนี้ที่ชี้ไปฐานข้อมูลจริงได้เลย
 */
import { readFileSync } from "node:fs";
import postgres from "postgres";

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const FILE = arg("--file");
const URL_IN = arg("--url") || process.env.DB_URL;
if (!FILE || !URL_IN) {
  console.error("ต้องบอกทั้งไฟล์และฐานข้อมูล: --file backup.json --url <...>");
  process.exit(2);
}
if (!/@(127\.0\.0\.1|localhost)[:/]/.test(URL_IN)) {
  console.error("ปฏิเสธ: ตัวนี้ใช้กับฐานข้อมูลบนเครื่องตัวเองเท่านั้น");
  process.exit(2);
}

const file = JSON.parse(readFileSync(FILE, "utf8"));
const sql = postgres(URL_IN, { max: 1, prepare: false, onnotice: () => {} });

let bad = 0;
let same = 0;
try {
  for (const [name, want] of Object.entries(file.counts ?? {})) {
    let got = null;
    try {
      const q = name === "auth.users"
        ? await sql`select count(*)::int n from auth.users`
        : await sql.unsafe(`select count(*)::int n from public."${name}"`);
      got = q[0].n;
    } catch (e) {
      console.log(`ไม่ผ่าน ${name.padEnd(28)} อ่านไม่ได้ · ${String(e.message).split("\n")[0].slice(0, 60)}`);
      bad += 1;
      continue;
    }
    if (got === want) {
      same += 1;
      continue;
    }
    console.log(`ไม่ผ่าน ${name.padEnd(28)} ในไฟล์ ${String(want).padStart(7)} · กู้ได้ ${String(got).padStart(7)}`);
    bad += 1;
  }
} finally {
  await sql.end();
}

console.log(`\nตารางที่นับตรงกัน ${same} · ไม่ตรง ${bad}`);
if (bad) {
  console.error("ไฟล์สำรองของวันนี้กู้คืนได้ไม่ครบ — ถือว่าการสำรองล้มเหลว");
  process.exit(1);
}
console.log("ซ้อมกู้คืนผ่าน ทุกตารางนับตรงกับไฟล์สำรอง");
