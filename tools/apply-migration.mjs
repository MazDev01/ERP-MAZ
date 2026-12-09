#!/usr/bin/env node
/*
 * ลง migration หนึ่งไฟล์เข้าฐานข้อมูลจริง
 *
 *   node tools/apply-migration.mjs supabase/migrations/<ไฟล์>.sql
 *   node tools/apply-migration.mjs <ไฟล์> --dry   ตรวจด่านแล้วหยุด ไม่ลงจริง
 *
 * เส้นทางฐานข้อมูลอ่านจาก DATABASE_URL ใน .env.local เท่านั้น
 * ไม่รับทาง argument และไม่พิมพ์ค่าออกมาเลย บอกแค่ชื่อเครื่องกับชื่อฐานข้อมูล
 *
 * ด่านก่อนลง (ไม่ผ่านข้อไหนก็หยุด ไม่แตะฐานข้อมูล)
 *   1. ไฟล์ต้องมีอยู่ใน origin/main แล้ว และเนื้อในต้องตรงกับที่อยู่ใน origin/main
 *      (กันการลงของที่ยังไม่ merge หรือแก้ในเครื่องแล้วลืม push)
 *   2. commit ที่กำลังทำงานอยู่ต้องผ่าน tools/ci-gate.mjs
 *
 * ลงในธุรกรรมเดียว ผิดที่ไหนถอยทั้งไฟล์
 * ลงเสร็จบันทึกเลขรุ่นลง supabase_migrations.schema_migrations ถ้ามีตารางนั้น
 */
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { basename } from "node:path";
import postgres from "postgres";
import { ciGate } from "./ci-gate.mjs";

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--"));
const dry = args.includes("--dry");
if (!file) {
  console.error("บอกไฟล์ที่จะลง: node tools/apply-migration.mjs supabase/migrations/<ไฟล์>.sql");
  process.exit(2);
}

const run = (cmd, a) => execFileSync(cmd, a, { encoding: "utf8" }).trim();

/* ── เส้นทางฐานข้อมูล ── */
const env = {};
for (const line of readFileSync(new URL("../.env.local", import.meta.url), "utf8").split(/\r?\n/)) {
  const m = /^([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line.trim());
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
}
const url = env.DATABASE_URL;
if (!url) {
  console.error("ไม่เจอ DATABASE_URL ใน .env.local");
  process.exit(2);
}
let where = "(อ่านชื่อเครื่องไม่ออก)";
try {
  const u = new URL(url);
  where = `${u.hostname}${u.pathname}`;
} catch {
  /* ไม่พิมพ์ค่าออกมาแม้แต่ตอนพัง */
}

/* ── ด่าน 1: ไฟล์ต้องตรงกับที่อยู่ใน origin/main ── */
try {
  run("git", ["fetch", "origin", "main", "--quiet"]);
} catch {
  /* ไม่มีเน็ตก็ใช้ของที่ fetch ไว้ล่าสุด */
}
let onMain;
try {
  onMain = run("git", ["show", `origin/main:${file}`]);
} catch {
  console.error(`ไม่ผ่านด่าน · ไม่เจอ ${file} ใน origin/main — ต้อง merge ก่อน`);
  process.exit(1);
}
const local = readFileSync(file, "utf8");
/* run() ตัดช่องว่างท้ายออกไปแล้ว จึงต้องตัดทั้งสองฝั่งให้เหมือนกัน */
const norm = (s) => s.replace(/\r\n/g, "\n").trimEnd();
if (norm(onMain) !== norm(local)) {
  console.error(`ไม่ผ่านด่าน · ${file} ในเครื่องไม่ตรงกับใน origin/main — ของที่จะลงต้องเป็นของที่ merge แล้ว`);
  process.exit(1);
}

/* ── ด่าน 2: CI ── */
const gate = ciGate();
console.log(gate.ok ? `ผ่านด่าน CI · commit ${gate.head.slice(0, 7)}` : `ไม่ผ่านด่าน CI · ${gate.why}`);
if (!gate.ok) process.exit(1);

console.log(`ไฟล์     ${basename(file)}`);
console.log(`ปลายทาง  ${where}`);
if (dry) {
  console.log("โหมด --dry · ผ่านด่านครบ ยังไม่ลงจริง");
  process.exit(0);
}

const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
try {
  await sql.begin(async (tx) => {
    await tx.unsafe(local);
  });
  console.log("ลงแล้ว · ธุรกรรมเดียว จบครบ");

  /* บันทึกเลขรุ่น ถ้าฐานข้อมูลนี้เก็บทะเบียน migration ไว้ */
  const version = /^(\d+)_/.exec(basename(file))?.[1];
  const [reg] = await sql`select to_regclass('supabase_migrations.schema_migrations') t`;
  if (reg?.t && version) {
    const [had] = await sql`select 1 x from supabase_migrations.schema_migrations where version = ${version}`;
    if (had) {
      console.log(`ทะเบียน migration มีรุ่น ${version} อยู่แล้ว`);
    } else {
      await sql`insert into supabase_migrations.schema_migrations (version, name)
        values (${version}, ${basename(file).replace(/^\d+_/, "").replace(/\.sql$/, "")})`;
      console.log(`บันทึกรุ่น ${version} ลงทะเบียน migration แล้ว`);
    }
  }
} catch (e) {
  /* ข้อความพังของ postgres.js ไม่มีเส้นทางอยู่ในนั้น แต่ตัดให้สั้นไว้อีกชั้น */
  console.error(`ลงไม่สำเร็จ · ${e.code ?? ""} ${String(e.message).split("\n")[0].slice(0, 160)}`);
  console.error("ธุรกรรมถอยคืนแล้ว ฐานข้อมูลยังเป็นของเดิม");
  process.exitCode = 1;
} finally {
  await sql.end();
}
