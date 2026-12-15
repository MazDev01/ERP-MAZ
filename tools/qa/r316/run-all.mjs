#!/usr/bin/env node
/*
 * รันทุกชุดตรวจที่ปลอดภัยกับระบบจริง แล้วสรุปที่เดียว (รอบที่ 316)
 *
 *   node --env-file=.env.local tools/qa/r316/run-all.mjs
 *
 * รวมสามกลุ่ม
 *   1. ชุดอ่านไฟล์อย่างเดียว — ไม่แตะฐานข้อมูลเลย รันได้ทุกเมื่อ
 *   2. ชุดที่ถอยคืนทุกครั้ง — เขียนจริงบนฐานจริงแล้วถอยคืนในธุรกรรมเดียว
 *   3. ชุดบนเว็บจริง — กวาดหน้าแบบล็อกอินและแบบคนนอก
 *
 * ไม่รวมชุดที่ต้องมีฐานข้อมูลทดสอบในเครื่อง (docker) เพราะที่นี่ไม่มี
 * และไม่รวมชุดที่เขียนข้อมูลค้างบนระบบจริง
 */
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";

const run = (args, env = {}) =>
  spawnSync(process.execPath, args, {
    encoding: "utf8",
    env: { ...process.env, ...env },
    maxBuffer: 32 << 20,
  });

/*
 * กติการหัสจบของทุกชุด
 *   0 = ผ่าน · 1 = ไม่ผ่าน · 2 = ข้าม เพราะขาดของที่ต้องใช้ เช่นบัญชีทดสอบใน env
 *
 * แยก "ข้าม" ออกจาก "ไม่ผ่าน" เพราะสองอย่างนี้ต้องทำคนละเรื่อง
 * ไม่ผ่าน = มีบั๊กต้องแก้ · ข้าม = ยังไม่ได้ตรวจ ต้องหาทางให้ตรวจได้
 * ถ้านับรวมกันจะอ่านไม่ออกว่าระบบมีปัญหา หรือแค่เราตรวจไม่ถึง
 */
const rows = [];
const add = (group, name, res) => {
  const out = `${res.stdout ?? ""}${res.stderr ?? ""}`;
  const skip = res.status === 2;
  const pass = res.status === 0;
  const why = pass ? ""
    : (out.split(/\r?\n/).filter((l) => (skip ? l.trim() : /ไม่ผ่าน|Error|error/.test(l)))[0] ?? "").trim().slice(0, 90);
  rows.push({ group, name, pass, skip, why });
  process.stdout.write(pass ? "." : skip ? "-" : "x");
};

/* ── 1. ชุดอ่านไฟล์อย่างเดียว ── */
const files = readdirSync("tools/ci").filter((f) => f.endsWith(".mjs"));
const staticOnes = files.filter((f) => !readFileSync(`tools/ci/${f}`, "utf8").includes("--url"));
console.log(`กลุ่ม 1 · ชุดอ่านไฟล์ ${staticOnes.length} ชุด`);
for (const f of staticOnes) add("อ่านไฟล์", f, run([`tools/ci/${f}`]));
console.log();

/* ── 2. ชุดที่ถอยคืน รันกับฐานจริง ── */
const rollback = [
  ["tools/qa/r306/prod-smoke.mjs", []],
  ["tools/ci/pay-decisions-test.mjs", ["--allow-prod"]],
  ["tools/ci/bike-fuel-test.mjs", ["--allow-prod"]],
];
console.log(`กลุ่ม 2 · ชุดที่เขียนจริงแล้วถอยคืน ${rollback.length} ชุด`);
for (const [f, extra] of rollback) add("ฐานจริง (ถอยคืน)", f.split("/").pop(), run([f, ...extra]));
console.log();

/* ── 3. ชุดบนเว็บจริง ── */
console.log("กลุ่ม 3 · เว็บจริงและด่านความปลอดภัย 8 ชุด");
add("เว็บจริง", "กวาดทุกหน้า (ล็อกอิน)", run(["tools/qa/r316/live-sweep.mjs"]));
add("เว็บจริง", "กวาดทุกหน้า (คนนอก)", run(["tools/qa/r316/live-sweep.mjs", "--anon"]));
add("เว็บจริง", "หน้าที่ต้องมีเลขที่ (ใส่เลขไม่มีจริง)", run(["tools/qa/r316/live-dynamic.mjs"]));
add("เว็บจริง", "อัปโหลดไฟล์ขึ้น Drive", run(["tools/qa/r315/drive-live-test.mjs"]));
add("ฐานจริง (อ่านอย่างเดียว)", "ด่านความปลอดภัยของฐานจริง", run(["tools/qa/r316/live-security.mjs"]));
add("ฐานจริง (อ่านอย่างเดียว)", "วันหยุดสองที่ตรงกัน", run(["tools/qa/r319/sync-holidays.mjs", "--dry"]));
add("ฐานจริง (ถอยคืน)", "สิทธิ์ของทุกบทบาท", run(["tools/qa/r318/role-scope-db.mjs"]));
add("เว็บจริง", "สิทธิ์ข้ามฝ่ายบนหน้าจอ 5 บทบาท", run(["tools/qa/r318/role-scope-web.mjs"]));
add("เว็บจริง", "สิทธิ์ข้ามฝ่ายบนหน้าจอ อีก 6 บัญชี", run(["tools/qa/r322/role-scope-web2.mjs"]));
add("ฐานจริง (ถอยคืน)", "ใครสั่งงานอะไรได้", run(["tools/qa/r323/role-actions-db.mjs"]));
add("ฐานจริง (ถอยคืน)", "งานหนึ่งงานตั้งแต่ต้นจนจบ", run(["tools/qa/r324/one-job-e2e.mjs"]));
add("เว็บจริง", "ทุกบทบาทเปิดทุกหน้าของตัวเอง", run(["tools/qa/r324/role-pages-web.mjs"]));
add("ฐานจริง (ถอยคืน)", "ยิงค่าผิดรูปแบบเข้าทุกฟังก์ชัน", run(["tools/qa/r325/rpc-input-fuzz.mjs"]));
add("ฐานจริง (อ่านอย่างเดียว)", "หมวดที่เก็บสองที่ตรงกัน", run(["tools/qa/r325/catalog-drift.mjs"]));
add("ฐานจริง (ถอยคืน)", "สายเงินเดือนทั้งเส้นและลำดับขั้น", run(["tools/qa/r327/payroll-e2e.mjs"]));
add("ฐานจริง (ถอยคืน)", "ซ้อมล้างคนสาธิตตอนขึ้นระบบ", run(["tools/qa/r328/clear-demo-rehearsal.mjs"]));
add("ฐานจริง (ถอยคืน)", "ใบลา/โอที/เบิก และสายอนุมัติ", run(["tools/qa/r330/request-approval-e2e.mjs"]));
add("ฐานจริง (ถอยคืน)", "รับชำระเงินและออกใบเสร็จ", run(["tools/qa/r332/money-receive-e2e.mjs"]));
add("ฐานจริง (ถอยคืน)", "เลขที่ใบแจ้งหนี้ออกจากระบบ", run(["tools/qa/r335/invoice-no-e2e.mjs"]));
add("ฐานจริง (ถอยคืน)", "ฝ่ายโครงการทั้งเส้น", run(["tools/qa/r336/pm-project-e2e.mjs"]));
add("ฐานจริง (ถอยคืน)", "คำขอวางบิล", run(["tools/qa/r337/billing-request-e2e.mjs"]));
add("ฐานจริง (ถอยคืน)", "ตั้งค่าระบบและตารางอ้างอิง", run(["tools/qa/r338/settings-e2e.mjs"]));
add("ฐานจริง (ถอยคืน)", "ลงเวลาทำงานตามคู่มือทดสอบ", run(["tools/qa/r340/attendance-guide-e2e.mjs"]));
console.log("\n");

/* ── สรุป ── */
const fail = rows.filter((r) => !r.pass && !r.skip);
const skipped = rows.filter((r) => r.skip);
for (const g of [...new Set(rows.map((r) => r.group))]) {
  const list = rows.filter((r) => r.group === g);
  const sk = list.filter((r) => r.skip).length;
  console.log(`${g.padEnd(20)} ผ่าน ${list.filter((r) => r.pass).length}/${list.length - sk}` +
    (sk ? ` · ข้าม ${sk}` : ""));
}
console.log();
if (skipped.length) {
  console.log(`ข้ามไป ${skipped.length} ชุด (ยังไม่ได้ตรวจ ไม่ใช่ว่าไม่ผ่าน)`);
  for (const r of skipped) console.log(`  ${r.name.padEnd(34)} ${r.why}`);
  console.log();
}
if (!fail.length) {
  console.log(`ผลรวม: ผ่านทั้งหมด ${rows.length - skipped.length} ชุดที่ตรวจได้`);
  process.exit(0);
}
console.log(`ผลรวม: ไม่ผ่าน ${fail.length} จาก ${rows.length - skipped.length} ชุดที่ตรวจได้`);
for (const r of fail) console.log(`  ${r.name.padEnd(34)} ${r.why}`);
process.exit(1);
