#!/usr/bin/env node
/*
 * ชุดทดสอบ "ด่านก่อนเปิดใช้จริงตรวจงานตั้งเวลาด้วย" (รอบที่ 305 · #61)
 *
 *   node tools/ci/golive-cron-test.mjs --url <ที่อยู่ฐานข้อมูลทดสอบ>
 *
 * migration ตั้งงานครบแล้วตั้งแต่รอบที่ 300 แต่ tools/golive-check.mjs ยังไม่ดูระบบจริง
 * ว่ามีงานครบไหม — กู้ฐานผิดวิธีแล้วเตือนตอกบัตรหายไปจะไม่มีอะไรดัง
 *
 * รันคำสั่งจริงในโฟลเดอร์จำลองที่มี .env.local ชี้ฐานทดสอบ และ gh ปลอมที่ตอบไม่ได้
 * จึงไม่อ่านไฟล์ลับของใครและไม่ถาม GitHub · ปิดงานชั่วคราวแล้วเปิดคืนเสมอ
 */
import postgres from "postgres";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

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

const box = mkdtempSync(join(tmpdir(), "maz-golive-"));
mkdirSync(join(box, "tools", "ci"), { recursive: true });
mkdirSync(join(box, "bin"));
copyFileSync("tools/golive-check.mjs", join(box, "tools", "golive-check.mjs"));
copyFileSync("tools/ci/cron-jobs.json", join(box, "tools", "ci", "cron-jobs.json"));
symlinkSync(resolve("node_modules"), join(box, "node_modules"), "dir");
writeFileSync(join(box, ".env.local"), `DATABASE_URL=${URL_IN}\n`);
writeFileSync(join(box, "bin", "gh"), "#!/bin/sh\nexit 1\n");
chmodSync(join(box, "bin", "gh"), 0o755);
spawnSync("git", ["init", "-q"], { cwd: box });

/*
 * ผลข้อ "งานตั้งเวลาครบตามที่ประกาศไว้" ของด่าน: สีและเหตุผล
 * หาแถวด้วยชื่อข้อ ไม่ใช่เลขข้อ — เลขข้อขยับได้เมื่อมีคนเพิ่มข้ออื่นเข้ามาก่อนหน้า
 * (รวม main เข้ามาแล้วข้อนี้เลื่อนจาก 10 เป็น 11 เพราะ main เพิ่มข้อบัญชีทดสอบค้าง)
 */
const gate = () => {
  const run = spawnSync(process.execPath, ["tools/golive-check.mjs"], {
    cwd: box, encoding: "utf8", env: { ...process.env, PATH: `${join(box, "bin")}:${process.env.PATH}` },
  });
  const m = /^\s+(เขียว|แดง)\s+\d+\. งานตั้งเวลาครบตามที่ประกาศไว้\s*\n\s+(.*)$/m.exec(run.stdout);
  return m ? { mark: m[1], why: m[2] } : { mark: "ไม่มีข้องานตั้งเวลา", why: "" };
};

const [job] = await sql`select jobid, jobname from cron.job where jobname = 'punch-reminders'`;
try {
  check("ฐานที่ลง migration ครบ", gate().mark, "เขียว");

  await sql`select cron.alter_job(${job.jobid}, active := false)`;
  const off = gate();
  check("งานเตือนตอกบัตรถูกปิด", off.mark, "แดง");
  check("บอกชื่องานที่มีปัญหา", off.why.includes("punch-reminders"), true);
  await sql`select cron.alter_job(${job.jobid}, active := true)`;

  await sql`select cron.schedule('qa305-by-hand', '0 0 1 1 *', 'select 1')`;
  const extra = gate();
  await sql`select cron.unschedule('qa305-by-hand')`;
  check("มีงานที่สร้างด้วยมือไม่อยู่ในรายการ", extra.mark, "แดง");
  check("บอกชื่องานแปลกปลอม", extra.why.includes("qa305-by-hand"), true);

  check("เปิดคืนแล้วเขียว", gate().mark, "เขียว");
} catch (e) {
  failed += 1;
  console.log("ไม่ผ่าน ชุดทดสอบล้มกลางคัน →", e.message);
} finally {
  if (job) await sql`select cron.alter_job(${job.jobid}, active := true)`;
  await sql.end();
  rmSync(box, { recursive: true, force: true });
}
console.log(failed ? `\nผลรวม: ไม่ผ่าน ${failed} ข้อ` : "\nผลรวม: ผ่านทั้งหมด");
process.exit(failed ? 1 : 0);
