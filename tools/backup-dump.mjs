#!/usr/bin/env node
/*
 * สำรองข้อมูลจากฐานข้อมูลตรง ๆ สำหรับงานอัตโนมัติ (รอบที่ 282)
 *
 *   node tools/backup-dump.mjs --url "postgresql://..." --out backup.json
 *
 * ทำไมไม่เรียก /api/backup — ทางนั้นต้องล็อกอินเป็นฝ่ายบุคคลหรือผู้บริหาร
 * งานตามเวลาไม่มีคนนั่งล็อกอินให้ ตัวนี้จึงอ่านจากฐานข้อมูลโดยตรง
 * แต่ต้องได้ไฟล์หน้าตาเดียวกันทุกช่อง เพราะ tools/restore.mjs กู้จากไฟล์แบบนั้น
 * รายชื่อตารางอ่านจาก src/lib/backup-tables.json ไฟล์เดียวกับที่ /api/backup ใช้
 * เพิ่มตารางที่หน้าเว็บแล้วงานอัตโนมัติจะตามเองทันที ไม่มีทางหลุดคนละชุด
 *
 * ไม่เก็บรหัสผ่านที่เข้ารหัสไว้และ token ใด ๆ ของ auth.users เหมือนทาง /api/backup
 * กู้คืนแล้วทุกคนต้องตั้งรหัสผ่านใหม่ — ตั้งใจให้เป็นแบบนั้น
 */
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import postgres from "postgres";

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const URL_IN = arg("--url") || process.env.DB_URL || process.env.DATABASE_URL;
const OUT = arg("--out") || "backup.json";
if (!URL_IN) {
  console.error("ต้องบอกที่อยู่ฐานข้อมูล: --url <...> หรือตัวแปร DATABASE_URL");
  process.exit(2);
}

const here = dirname(fileURLToPath(import.meta.url));
const TABLES = JSON.parse(readFileSync(join(here, "..", "src", "lib", "backup-tables.json"), "utf8")).tables;

const sql = postgres(URL_IN, { max: 1, prepare: false, onnotice: () => {} });

try {
  const tables = {};
  const counts = {};
  const total = {};
  const trouble = [];

  for (const name of TABLES) {
    try {
      const rows = await sql.unsafe(`select * from public."${name}"`);
      tables[name] = rows;
      counts[name] = rows.length;
      total[name] = rows.length;
    } catch (e) {
      trouble.push(`${name}: ${String(e.message).split("\n")[0]}`);
    }
  }

  /*
   * ทะเบียนผู้ใช้ต้องมาก่อนทุกตารางตอนกู้คืน เก็บแยกช่องไว้ไม่ปนกับตารางงาน
   *
   * บัญชี backup_reader แตะสคีมา auth ตรง ๆ ไม่ได้ตามตั้งใจ (รอบที่ 283)
   * จึงอ่านผ่านฟังก์ชันที่คืนเฉพาะช่องที่ต้องใช้ ไม่มีรหัสผ่านและ token
   * ถ้าเป็นบัญชีที่อ่าน auth.users ได้อยู่แล้ว (เช่นรันในเครื่องด้วย postgres)
   * ก็ถอยไปอ่านตรง ๆ ได้ ผลลัพธ์เหมือนกันทุกช่อง
   */
  let authUsers = [];
  try {
    authUsers = await sql`select * from public.backup_auth_users()`;
  } catch {
    try {
      authUsers = await sql`select id, email, phone, created_at, raw_user_meta_data, raw_app_meta_data
        from auth.users order by created_at`;
    } catch (e) {
      trouble.push(`auth.users: ${String(e.message).split("\n")[0]}`);
    }
  }
  counts["auth.users"] = authUsers.length;
  total["auth.users"] = authUsers.length;

  const rows = Object.values(counts).reduce((a, b) => a + b, 0);

  /* อ่านมาไม่ครบ = ไม่สร้างไฟล์เลย ไฟล์ที่กู้ไม่ได้อันตรายกว่าไม่มีไฟล์ */
  if (trouble.length) {
    console.error("อ่านข้อมูลมาไม่ครบ จึงไม่สร้างไฟล์สำรอง:");
    for (const t of trouble) console.error("  - " + t);
    process.exit(1);
  }

  /* ลายนิ้วมือของเนื้อไฟล์ — สูตรเดียวกับ /api/backup ตัวกู้คืนจึงตรวจได้เหมือนกัน */
  const digestBody = { counts, auth_users: authUsers };
  for (const name of Object.keys(tables).sort()) digestBody[`t:${name}`] = tables[name];
  const digest = "sha256:" + createHash("sha256").update(JSON.stringify(digestBody)).digest("hex");

  const file = {
    ok: true,
    app: "ERP MAZ",
    kind: "database",
    format: 3,
    at: new Date().toISOString(),
    rows,
    counts,
    total,
    trouble,
    complete: true,
    digest,
    note: "ไฟล์นี้คือข้อมูลในฐานข้อมูล ไม่รวมตัวไฟล์แนบในถังและรหัสผ่าน",
    source: "backup-dump",
    auth_users: authUsers,
    tables,
  };
  writeFileSync(OUT, JSON.stringify(file));
  console.log(`สำรองแล้ว ${Object.keys(tables).length} ตาราง · ${rows} แถว · ${OUT}`);
} finally {
  await sql.end();
}
