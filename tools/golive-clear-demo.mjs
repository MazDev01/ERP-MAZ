#!/usr/bin/env node
/*
 * ล้างคนสาธิตออกจากฐานจริงตอนขึ้นระบบ (รอบที่ 328)
 *
 *   node --env-file=.env.local tools/golive-clear-demo.mjs            ← ดูอย่างเดียว ไม่ลบ
 *   node --env-file=.env.local tools/golive-clear-demo.mjs --ลบจริง   ← ลบจริง
 *   เติม --รวมคนทดสอบ เพื่อนับคนที่ชื่อขึ้นต้น "ทดสอบ" เข้าไปด้วย (รายงานปัญหา GEN-P02)
 *
 * ทำไมต้องใส่ธงเอง ไม่นับให้อัตโนมัติ
 *   คนที่ผู้ทดสอบเพิ่มผ่านหน้าเว็บไม่มีธง is_demo เครื่องมือนี้จึงไม่เคยเห็น
 *   แต่การนับชื่อโดยไม่ถามก็เสี่ยงลบคนจริงที่บังเอิญชื่อขึ้นต้นแบบนั้น
 *   จึงทำเป็นธงที่ต้องเติมเอง และยังขึ้นรายชื่อให้ดูก่อนลบเหมือนเดิม
 *
 * ค่าเริ่มต้นคือดูอย่างเดียวเสมอ ไม่ใส่ธงก็ไม่มีอะไรหาย
 *
 * ทำไมต้องมีเครื่องมือนี้
 *   supabase/seed.sql บอกทางล้างไว้ว่า  delete from public.employees where is_demo
 *   แต่สั่งแบบนั้นบนฐานที่มีการใช้งานแล้วจะล้มทันที เพราะมีตารางอ้างถึง employees
 *   แบบ no action / restrict อยู่หลายสิบตาราง เช่น punches, leave_requests,
 *   payslip_lines, user_accounts ฐานข้อมูลจะไม่ยอมให้ลบคนที่ยังมีร่องรอยอยู่
 *
 *   เครื่องมือนี้จึงไล่ลบจากปลายทางเข้าหาต้นทาง ในธุรกรรมเดียว
 *   ถ้ามีตารางไหนล้ม ทุกอย่างถอยคืนหมด ไม่เหลือข้อมูลครึ่ง ๆ กลาง ๆ
 *
 * ขอบเขต: ลบเฉพาะแถวที่โยงกับคนที่ติดธง is_demo เท่านั้น
 *   เอกสารที่คนสาธิตเป็นคนออก (ใบเสนอราคา ใบแจ้งหนี้ โปรเจค) ไม่ถูกลบตาม
 *   แต่ช่องผู้ออกจะถูกตั้งเป็นว่าง ตามกฎ on delete set null ของฐานข้อมูลเอง
 *   ถ้าต้องการล้างเอกสารสมมติด้วย ให้ล้างแยกต่างหาก เครื่องมือนี้ไม่แตะ
 */
import postgres from "postgres";
import { STEPS, clearDemo } from "./lib/demo-clear-steps.mjs";

const DO_IT = process.argv.includes("--ลบจริง") || process.argv.includes("--yes");
/* ซ้อมลบจริงทุกขั้นแล้วถอยคืน ใช้พิสูจน์ว่าลำดับการลบถูกต้องก่อนวันขึ้นระบบ */
const REHEARSE = process.argv.includes("--ซ้อม") || process.argv.includes("--rehearse");
const url = process.env.DATABASE_URL;
if (!url) { console.error("ไม่มี DATABASE_URL — ใช้ node --env-file=.env.local"); process.exit(2); }

const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });

/* คนที่ผู้ทดสอบเพิ่มตามคู่มือ ชื่อขึ้นต้นว่า "ทดสอบ" (รายงานปัญหา GEN-P02) */
const WITH_TEST = process.argv.includes("--รวมคนทดสอบ") || process.argv.includes("--with-test");

const demo = WITH_TEST
  ? await sql`select id, emp_no, first_name, last_name, status
      from public.employees
     where is_demo or first_name like 'ทดสอบ%' or last_name like 'ทดสอบ%'
     order by emp_no`
  : await sql`select id, emp_no, first_name, last_name, status
      from public.employees where is_demo order by emp_no`;

if (!demo.length) {
  console.log(
    WITH_TEST
      ? "ไม่มีคนสาธิตหรือคนทดสอบเหลืออยู่ — ไม่มีอะไรต้องล้าง"
      : "ไม่มีคนที่ติดธงข้อมูลสาธิตเหลืออยู่ — ไม่มีอะไรต้องล้าง",
  );
  await sql.end();
  process.exit(0);
}

console.log(
  WITH_TEST
    ? `คนที่ติดธงข้อมูลสาธิต และคนที่ชื่อขึ้นต้น "ทดสอบ" รวม ${demo.length} คน`
    : `คนที่ติดธงข้อมูลสาธิต ${demo.length} คน`,
);
for (const p of demo) console.log(`  ${p.emp_no}\t${p.first_name} ${p.last_name}\t(${p.status})`);

const ids = demo.map((p) => p.id);

console.log("\nร่องรอยที่โยงกับคนพวกนี้");
let total = 0;
for (const s of STEPS) {
  const [{ n }] = await sql.unsafe(
    `select count(*)::int n from public.${s.t} where ${s.c} = any($1::uuid[])`, [ids]);
  total += n;
  if (n) console.log(`  ${s.t.padEnd(16)} ${String(n).padStart(5)} แถว`);
}
console.log(`  ${"รวม".padEnd(16)} ${String(total).padStart(5)} แถว + ทะเบียนพนักงาน ${demo.length} ใบ`);

/* บัญชีเข้าระบบของคนสาธิต ต้องหายไปด้วย ไม่งั้นรหัสเก่ายังเข้าได้ */
const accs = await sql`select user_id, username from public.user_accounts
  where employee_id = any(${ids}::uuid[])`;
if (accs.length) console.log(`\nบัญชีเข้าระบบที่จะถูกลบ ${accs.length} ใบ: ${accs.map((a) => a.username).join(", ")}`);

if (!DO_IT && !REHEARSE) {
  console.log("\nดูอย่างเดียว ยังไม่ลบอะไร");
  console.log("ซ้อมลบแล้วถอยคืน: node --env-file=.env.local tools/golive-clear-demo.mjs --ซ้อม");
  console.log("ลบจริงเมื่อพร้อมขึ้นระบบ: node --env-file=.env.local tools/golive-clear-demo.mjs --ลบจริง");
  await sql.end();
  process.exit(0);
}

console.log(REHEARSE
  ? "\nซ้อมลบ (ลบจริงทุกขั้นแล้วถอยคืนตอนจบ ข้อมูลไม่หาย)"
  : "\nเริ่มลบ (ธุรกรรมเดียว ล้มที่ไหนถอยคืนหมด)");
try {
  await sql.begin(async (tx) => {
    await clearDemo(tx, ids, accs, (line) => console.log(line));
    if (REHEARSE) throw new Error("__ซ้อมเสร็จ__");
  });
  console.log("ล้างเสร็จ");
} catch (e) {
  if (e.message === "__ซ้อมเสร็จ__") {
    console.log("\nซ้อมผ่าน ลำดับการลบถูกต้อง ถอยคืนเรียบร้อย ข้อมูลยังอยู่ครบ");
    const back = await sql`select count(*)::int n from public.employees where is_demo`;
    console.log(`ตรวจซ้ำ: คนที่ติดธงข้อมูลสาธิตยังอยู่ ${back[0].n} คน`);
    await sql.end();
    process.exit(0);
  }
  console.error(`\nล้มกลางคัน ถอยคืนหมดแล้ว ไม่มีอะไรหาย\n  ${e.code ?? ""} ${e.message}`);
  console.error("ถ้าติดตารางที่ยังไม่อยู่ในรายการ ให้เพิ่มตารางนั้นใน STEPS แล้วรันใหม่");
  await sql.end();
  process.exit(1);
}

const left = await sql`select count(*)::int n from public.employees where is_demo`;
console.log(`เหลือคนที่ติดธงข้อมูลสาธิต ${left[0].n} คน`);
await sql.end();
process.exit(0);
