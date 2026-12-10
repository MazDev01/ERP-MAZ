#!/usr/bin/env node
/*
 * ชุดทดสอบ "ลาแล้วแต่มีตอกบัตร" (รอบที่ 296)
 *
 *   node tools/ci/hr-clash-test.mjs
 *
 * ไม่ต้องใช้ฐานข้อมูล — ตัวตรวจเป็นฟังก์ชันล้วนใน src/lib/hr-clash.ts
 *
 * ที่มา: ERP_Test มีตัวเตือนนี้ main ไม่มี (Issue #1)
 * วันที่ "ลาเต็มวันแต่มีตอกบัตรเข้า" หมายถึงมีอย่างน้อยหนึ่งอย่างผิด
 * ฝ่ายบุคคลต้องเห็นก่อนปิดรอบเวลา เพราะปิดแล้วแก้ไม่ได้
 *
 * ชุดนี้ต้องแดงกับโค้ดเดิม (ยังไม่มีไฟล์ hr-clash.ts) และเขียวกับโค้ดใหม่
 */
import { pathToFileURL } from "node:url";
import { readFileSync, writeFileSync, rmSync, mkdtempSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

let failed = 0;
const check = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(52)} ได้ ${JSON.stringify(got)}`.slice(0, 150) +
    (ok ? "" : ` ต้องได้ ${JSON.stringify(want)}`));
};

/* คอมไพล์ด้วย tsc จริง ไม่ใช่ตัดข้อความเอง — ไฟล์นี้ไม่มี import อื่น จึงคอมไพล์เดี่ยวได้ */
function loadTs(file) {
  if (!existsSync(file)) return null;
  const dir = mkdtempSync(join(tmpdir(), "hrclash-"));
  const r = spawnSync(process.platform === "win32" ? "npx.cmd" : "npx",
    ["tsc", file, "--outDir", dir, "--module", "esnext", "--target", "es2022", "--moduleResolution", "bundler"],
    { encoding: "utf8", shell: process.platform === "win32" });
  const out = join(dir, "hr-clash.js");
  if (!existsSync(out)) {
    console.log("คอมไพล์ไม่ผ่าน →", String(r.stdout || r.stderr).slice(0, 200));
    return null;
  }
  /* นามสกุล .js ในโฟลเดอร์ชั่วคราวไม่มี package.json บอกว่าเป็น module — เปลี่ยนเป็น .mjs */
  const mjs = join(dir, "hr-clash.mjs");
  writeFileSync(mjs, readFileSync(out, "utf8"), "utf8");
  return { url: pathToFileURL(mjs).href, dir };
}

const loaded = loadTs("src/lib/hr-clash.ts");
if (!loaded) {
  console.log("ไม่ผ่าน ไม่มีไฟล์ src/lib/hr-clash.ts — ยังไม่มีตัวตรวจ \"ลาแล้วแต่มีตอกบัตร\"");
  process.exit(1);
}

let mod;
try {
  mod = await import(loaded.url);
} catch (e) {
  console.log("ไม่ผ่าน อ่านไฟล์ตัวตรวจไม่ได้ →", String(e.message).slice(0, 120));
  rmSync(loaded.dir, { recursive: true, force: true });
  process.exit(1);
}
const { leaveClashesOf, leaveClashes, isFullDayLeave } = mod;

const full = { id: "L1", date: "2026-12-07", toDate: "2026-12-07", status: "approved", type: "ลากิจ", no: "LV-1" };
const span = { id: "L2", date: "2026-12-09", toDate: "2026-12-11", status: "approved", type: "ลาพักร้อน", no: "LV-2" };
const half = { id: "L3", date: "2026-12-07", toDate: "2026-12-07", status: "approved", half: "morning" };
const hourly = { id: "L4", date: "2026-12-07", toDate: "2026-12-07", status: "approved", hours: 2 };
const pending = { id: "L5", date: "2026-12-07", toDate: "2026-12-07", status: "pending" };
const pin = (d, at) => ({ type: "in", workDate: d, at: at ?? `${d}T08:55:00+07:00` });
const pout = (d) => ({ type: "out", workDate: d, at: `${d}T18:00:00+07:00` });

check("ลาเต็มวันแล้วมีตอกบัตรเข้า → เจอ 1 วัน",
  leaveClashesOf("E01", [full], [pin("2026-12-07")]).map((c) => c.date), ["2026-12-07"]);

check("ลาเต็มวันแต่ไม่มีตอกบัตร → ไม่เจอ",
  leaveClashesOf("E01", [full], []).length, 0);

check("มีแต่ตอกบัตรออก (ลืมกดเข้า) → ไม่นับว่าขัดกัน",
  leaveClashesOf("E01", [full], [pout("2026-12-07")]).length, 0);

check("ลาครึ่งวัน → ไม่นับ เพราะต้องมาทำงานอีกครึ่ง",
  leaveClashesOf("E01", [half], [pin("2026-12-07")]).length, 0);

check("ลาเป็นชั่วโมง → ไม่นับ",
  leaveClashesOf("E01", [hourly], [pin("2026-12-07")]).length, 0);

check("ใบที่ยังไม่อนุมัติ → ไม่นับ",
  leaveClashesOf("E01", [pending], [pin("2026-12-07")]).length, 0);

check("ลาคร่อมหลายวัน เจอเฉพาะวันที่มีตอกบัตร",
  leaveClashesOf("E01", [span], [pin("2026-12-10")]).map((c) => c.date), ["2026-12-10"]);

check("ตอกบัตรวันอื่นที่ไม่ได้ลา → ไม่เจอ",
  leaveClashesOf("E01", [full], [pin("2026-12-08")]).length, 0);

const many = leaveClashesOf("E01", [full], [pin("2026-12-07", "2026-12-07T09:30:00+07:00"), pin("2026-12-07", "2026-12-07T08:40:00+07:00")]);
check("ตอกบัตรหลายครั้งในวันเดียว นับเป็นวันเดียวและนับจำนวนไว้", [many.length, many[0]?.punches], [1, 2]);
check("บอกเวลาตอกบัตรครั้งแรกของวันนั้น", many[0]?.firstAt, "2026-12-07T08:40:00+07:00");
check("บอกเลขที่ใบลาและประเภทไว้ด้วย", [many[0]?.leaveNo, many[0]?.leaveType], ["LV-1", "ลากิจ"]);

check("isFullDayLeave แยกใบเต็มวันกับครึ่งวันได้",
  [isFullDayLeave(full), isFullDayLeave(half), isFullDayLeave(hourly), isFullDayLeave(pending)],
  [true, false, false, false]);

/* ทั้งองค์กร และคัดตามรอบเดือน */
const byWho = { E01: [full], E02: [span] };
const punchBy = { E01: [pin("2026-12-07")], E02: [pin("2026-12-10")] };
check("ดูทั้งองค์กร เรียงตามวันที่",
  leaveClashes(byWho, punchBy).map((c) => `${c.who}:${c.date}`), ["E01:2026-12-07", "E02:2026-12-10"]);
check("คัดเฉพาะรอบเดือนที่ขอ",
  leaveClashes(byWho, punchBy, "2026-11").length, 0);
check("คนที่ไม่มีข้อมูลตอกบัตรเลย ไม่ทำให้ล้ม",
  leaveClashes({ E03: [full] }, {}).length, 0);

rmSync(loaded.dir, { recursive: true, force: true });
console.log(failed ? `\nผลรวม: ไม่ผ่าน ${failed} ข้อ` : "\nผลรวม: ผ่านทั้งหมด");
process.exit(failed ? 1 : 0);
