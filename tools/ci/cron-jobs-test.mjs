#!/usr/bin/env node
/*
 * ชุดทดสอบ "งานตั้งเวลาครบตามที่ migration ประกาศไว้" (รอบที่ 300)
 *
 *   node tools/ci/cron-jobs-test.mjs --url <ที่อยู่ฐานข้อมูลทดสอบ>
 *
 * ที่มา: บนระบบจริงมีงาน pg_cron สี่งาน แต่ใน migration มีแค่สอง
 * (push-retry กับ task-overdue) อีกสองงานถูกสร้างด้วยมือ
 * สร้างระบบใหม่จาก repository ตามคู่มือกู้คืน แล้วเตือนตอกบัตรหายไปเงียบ ๆ
 *
 * ชุดนี้เทียบ cron.job ในฐานข้อมูลที่ลง migration ครบแล้ว กับรายการที่คาดไว้
 * ใน tools/ci/cron-jobs.json — ต้องแดงกับโค้ดเดิม
 *
 * อ่านอย่างเดียว ไม่แก้อะไรในฐานข้อมูล
 */
import postgres from "postgres";
import { readFileSync } from "node:fs";

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const URL_IN = arg("--url") || process.env.DB_URL || process.env.DBURL;
if (!URL_IN) { console.error("ต้องบอกที่อยู่ฐานข้อมูล: --url <...> หรือ DB_URL"); process.exit(2); }
const want = JSON.parse(readFileSync("tools/ci/cron-jobs.json", "utf8"));
const sql = postgres(URL_IN, { max: 1, prepare: false, onnotice: () => {} });

let failed = 0;
const check = (name, got, expect) => {
  const ok = String(got) === String(expect);
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(46)} ได้ ${String(got).padEnd(26)} ต้องได้ ${expect}`);
};

const jobs = await sql`select jobname, schedule, command, active from cron.job order by jobname`;
const byName = Object.fromEntries(jobs.map((j) => [j.jobname, j]));

console.log(`งานที่อยู่ในฐานข้อมูล ${jobs.length} งาน · ที่คาดไว้ ${want.jobs.length} งาน`);
for (const w of want.jobs) {
  const got = byName[w.jobname];
  if (!got) { check(`มีงาน ${w.jobname}`, "ไม่มี", "มี"); continue; }
  check(`${w.jobname} · เวลา`, got.schedule, w.schedule);
  check(`${w.jobname} · คำสั่ง`, got.command.replace(/\s+/g, " ").trim(), w.command);
  check(`${w.jobname} · เปิดอยู่`, got.active, true);
}
const extra = jobs.map((j) => j.jobname).filter((n) => !want.jobs.some((w) => w.jobname === n));
check("ไม่มีงานแปลกปลอมที่ไม่ได้ประกาศไว้", extra.length ? extra.join(",") : "ไม่มี", "ไม่มี");

/* ฟังก์ชันที่งานเรียก ต้องมีจริงและเรียกได้ */
for (const w of want.jobs) {
  const fn = w.command.replace(/^select\s+public\./, "").replace(/\(\).*$/, "");
  const has = await sql`select count(*)::int n from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
                         where ns.nspname = 'public' and p.proname = ${fn}`;
  check(`มีฟังก์ชัน ${fn}()`, has[0].n, 1);
}

/* pg_cron นับเวลาเป็น GMT — ถ้าวันหนึ่งเปลี่ยนเป็นเขตเวลาอื่น เวลาในตารางงานจะเลื่อนไป 7 ชั่วโมง */
check("เขตเวลาที่ pg_cron ใช้", (await sql`select setting from pg_settings where name = 'cron.timezone'`)[0].setting, want.timezone);

console.log(failed === 0 ? "\nครบทุกข้อ" : `\nไม่ผ่าน ${failed} ข้อ`);
await sql.end();
process.exit(failed === 0 ? 0 : 1);
