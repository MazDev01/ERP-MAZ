#!/usr/bin/env node
/*
 * พิสูจน์ว่าชุดทดสอบสิทธิ์ "พลาดได้จริง" (รอบที่ 273)
 *
 *   node tools/ci/grants-proof.mjs --url <ที่อยู่ฐานข้อมูลทดสอบ>
 *
 * ชุดทดสอบที่ไม่เคยแดงเท่ากับไม่มีชุดทดสอบ ไฟล์นี้จึงสร้างความพลาดขึ้นมาจริง ๆ
 * ในฐานข้อมูลทดสอบ แล้วบังคับว่า tools/grants-test.mjs ต้องแดง ก่อนจะเก็บกวาดคืน
 *
 * ห้าแบบที่คนทำพลาดได้จริง
 *   1. เผลอ grant execute ให้ anon ตรง ๆ
 *   2. เผลอ grant execute ให้ PUBLIC
 *   3. เผลอลบค่าปริยายชั้น "ทุกสคีมา" ของรอบที่ 273 แล้วเพิ่มฟังก์ชันใหม่
 *      (ชั้นนี้คือตัวที่ลบ PUBLIC ออกจากของใหม่ได้จริง หายแล้วของใหม่เปิดหมด)
 *   4. เผลอคืนค่าปริยายของสคีมาให้ anon
 *   5. เพิ่มฟังก์ชันใหม่โดยไม่ให้สิทธิ์ authenticated (หน้าเว็บจะเรียกไม่ได้)
 *
 * ใช้กับฐานข้อมูลทดสอบเท่านั้น — ปฏิเสธที่อยู่ที่เป็นคลาวด์
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TEST = path.join(HERE, "..", "grants-test.mjs");

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const URL_IN = arg("--url") || process.env.DB_URL || process.env.DBURL;
if (!URL_IN) {
  console.error("ต้องบอกที่อยู่ฐานข้อมูล: --url <...>");
  process.exit(2);
}
if (/supabase\.co|pooler\.supabase\.com/.test(URL_IN)) {
  console.error("ปฏิเสธ: ที่อยู่นี้เป็นฐานข้อมูลบนคลาวด์ ไฟล์นี้ใช้กับฐานข้อมูลทดสอบเท่านั้น");
  process.exit(2);
}

const sql = postgres(URL_IN, { max: 1, prepare: false, onnotice: () => {} });
const runTest = () => spawnSync(process.execPath, [TEST, "--url", URL_IN], { encoding: "utf8" }).status;

let failed = 0;
const want = (name, got, expect) => {
  const ok = got === expect;
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(56)} ชุดทดสอบคืนรหัส ${got} · ต้องได้ ${expect}`);
};

try {
  want("ก่อนแกล้งทำพลาด ชุดทดสอบต้องเขียว", runTest(), 0);

  /*
   * ของใหม่ต้องปลอดภัยเอง — สร้างฟังก์ชันแบบธรรมดาไม่ต้อง revoke อะไร
   * ค่าปริยายสองชั้นของรอบที่ 273 ต้องกัน PUBLIC และ anon ให้อยู่แล้ว
   */
  await sql.unsafe(`create function public.qa_probe_leak() returns text
    language sql stable security definer set search_path to '' as $$ select 'ความลับ' $$`);
  want("0. ฟังก์ชันใหม่ธรรมดาต้องยังเขียว (ค่าปริยายทำงาน)", runTest(), 0);

  /* แบบที่ 1 — เผลอ grant execute ให้ anon ตรง ๆ */
  await sql.unsafe(`grant execute on function public.qa_probe_leak() to anon`);
  want("1. เผลอ grant execute ให้ anon → ต้องแดง", runTest(), 1);
  await sql.unsafe(`revoke execute on function public.qa_probe_leak() from anon`);
  want("   ถอนสิทธิ์ anon คืนแล้วต้องเขียว", runTest(), 0);

  /* แบบที่ 2 — เผลอ grant ให้ PUBLIC (ใครก็เรียกได้ รวม anon) */
  await sql.unsafe(`grant execute on function public.qa_probe_leak() to public`);
  want("2. เผลอ grant execute ให้ PUBLIC → ต้องแดง", runTest(), 1);
  await sql.unsafe(`revoke execute on function public.qa_probe_leak() from public`);
  want("   ถอนสิทธิ์ PUBLIC คืนแล้วต้องเขียว", runTest(), 0);

  /*
   * แบบที่ 3 — เผลอลบค่าปริยายชั้น "ทุกสคีมา" ที่รอบ 273 ตั้งไว้
   * (เท่ากับ ALTER DEFAULT PRIVILEGES FOR ROLE postgres GRANT ... TO PUBLIC)
   * ชั้นนี้หายแล้ว ฟังก์ชันใหม่ทุกตัวจะกลับไปเปิดให้ PUBLIC เหมือนก่อนรอบ 273
   */
  await sql.unsafe(`alter default privileges for role postgres grant execute on functions to public`);
  await sql.unsafe(`create function public.qa_probe_new() returns text
    language sql stable security definer set search_path to '' as $$ select 'ของใหม่' $$`);
  want("3. ลบค่าปริยายชั้นทุกสคีมา แล้วเพิ่มฟังก์ชันใหม่ → ต้องแดง", runTest(), 1);
  await sql.unsafe(`drop function if exists public.qa_probe_new()`);
  await sql.unsafe(`alter default privileges for role postgres revoke execute on functions from public`);
  want("   ตั้งค่าปริยายคืนแล้วต้องเขียว", runTest(), 0);

  /* แบบที่ 4 — เผลอคืนค่าปริยายของสคีมาให้ anon */
  await sql.unsafe(`alter default privileges in schema public grant execute on functions to anon`);
  want("4. เผลอคืนค่าปริยายของสคีมาให้ anon → ต้องแดง", runTest(), 1);
  await sql.unsafe(`alter default privileges in schema public revoke execute on functions from anon`);
  want("   ตั้งค่าปริยายคืนแล้วต้องเขียว", runTest(), 0);

  /* แบบที่ 5 — ฟังก์ชันใหม่ที่ไม่มีสิทธิ์ให้ authenticated (หน้าเว็บจะเรียกไม่ได้) */
  await sql.unsafe(`revoke execute on function public.qa_probe_leak() from authenticated`);
  want("5. ฟังก์ชันใหม่ที่คนล็อกอินเรียกไม่ได้ → ต้องแดง", runTest(), 1);

  await sql.unsafe(`drop function if exists public.qa_probe_leak()`);
  want("เก็บกวาดคืนแล้วต้องเขียว", runTest(), 0);
} catch (e) {
  failed += 1;
  console.error(`ไม่ผ่าน การพิสูจน์ล้มกลางคัน → ${e.code ?? ""} ${e.message}`);
} finally {
  for (const stmt of [
    `drop function if exists public.qa_probe_leak()`,
    `drop function if exists public.qa_probe_new()`,
    `alter default privileges for role postgres revoke execute on functions from public`,
    `alter default privileges in schema public revoke execute on functions from anon`,
  ]) { try { await sql.unsafe(stmt); } catch {} }
  await sql.end();
}

console.log("");
console.log(failed === 0 ? "ผลรวม: ชุดทดสอบจับความพลาดได้ทุกแบบ" : `ผลรวม: ไม่ผ่าน ${failed} ข้อ`);
process.exit(failed === 0 ? 0 : 1);
