#!/usr/bin/env node
/*
 * ชุดทดสอบด่านปลายทางของเครื่องมือกู้คืน (รอบที่ 283)
 *
 *   node tools/ci/restore-guard-test.mjs
 *
 * tools/restore.mjs ใส่ข้อมูลทับและมี --wipe ที่ล้างตารางก่อนใส่
 * ถ้าเผลอชี้ไปฐานข้อมูลจริงของ Supabase คือจบ ชุดนี้พิสูจน์ว่าชี้ไม่ได้
 * ไม่ว่าจะพยายามด้วยธงไหน และต้องหยุดตั้งแต่ก่อนต่อฐานข้อมูล
 *
 * ที่อยู่ในชุดนี้ประกอบจากชิ้นส่วนและไม่มีรหัสผ่าน จึงไม่มีความลับจริงอยู่ในไฟล์
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const RESTORE = join(here, "..", "restore.mjs");
const FAKE_FILE = join(here, "..", "..", "package.json"); // ไม่ได้ถูกอ่าน ด่านหยุดก่อน

const hosts = [
  ["โฮสต์ตรงของโปรเจค", "db.qaproject.supabase.co"],
  ["โฮสต์ pooler", "aws-0-ap-southeast-1.pooler.supabase.com"],
];
const flagSets = [
  ["ไม่ใส่ธงอะไร", []],
  ["ใส่ --wipe", ["--wipe"]],
  ["ใส่ --allow-target ให้ตรงชื่อ", null],
  ["ใส่ทั้ง --allow-target และ --wipe", null],
];

let failed = 0;
const check = (name, ok, got) => {
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name}${got === undefined ? "" : ` · ${got}`}`);
};

for (const [hostLabel, host] of hosts) {
  /* ประกอบที่อยู่ตอนรัน ไม่มีรหัสผ่าน ด่านดูแค่ชื่อโฮสต์ */
  const url = `postgresql://backup_reader@${host}:5432/postgres`;
  for (const [flagLabel, preset] of flagSets) {
    const flags = preset ?? (flagLabel.includes("--wipe")
      ? ["--allow-target", host, "--wipe"]
      : ["--allow-target", host]);
    const r = spawnSync(process.execPath, [RESTORE, "--file", FAKE_FILE, "--url", url, ...flags], {
      encoding: "utf8",
      timeout: 60_000,
    });
    const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
    const stopped = r.status !== 0 && /ปฏิเสธ|Supabase/.test(out);
    check(`${hostLabel} · ${flagLabel} → ถูกปฏิเสธ`, stopped,
      stopped ? `คืนรหัส ${r.status}` : `คืนรหัส ${r.status} · ${out.split("\n").find(Boolean)?.slice(0, 70)}`);
  }
}

/* ของเดิมต้องไม่พัง — ปลายทางบนเครื่องตัวเองยังต้องเดินต่อไปถึงขั้นอ่านไฟล์ */
const ok = spawnSync(process.execPath, [RESTORE, "--file", "ไม่มีไฟล์นี้.json", "--url",
  "postgresql://postgres@127.0.0.1:5432/postgres"], { encoding: "utf8", timeout: 60_000 });
const okOut = `${ok.stdout ?? ""}${ok.stderr ?? ""}`;
check("ปลายทางบนเครื่องตัวเองยังผ่านด่านโฮสต์ไปต่อได้", !/Supabase/.test(okOut),
  okOut.split("\n").find(Boolean)?.slice(0, 60));

console.log(failed ? `\nผลรวม: ไม่ผ่าน ${failed} ข้อ` : "\nผลรวม: ผ่านทั้งหมด");
process.exit(failed ? 1 : 0);
