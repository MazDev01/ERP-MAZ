#!/usr/bin/env node
/*
 * ชุดทดสอบ "ช่องเวลาเก็บเวลา ช่องวันที่เก็บวันที่" (รอบที่ 294)
 *
 *   node tools/ci/moment-columns-test.mjs --url <ที่อยู่ฐานข้อมูลทดสอบ>
 *
 * สองทางที่ผิดได้ ชุดนี้จับทั้งสองทาง
 *   ก. ช่องที่บันทึก "ตอนที่ระบบทำให้" กลับไปเป็น date → เวลาหาย
 *   ข. ช่องที่เป็นวันตามเอกสาร (วันเริ่มงาน วันปิดการขาย วันหมดอายุ)
 *      ถูกเปลี่ยนเป็นเวลา → รายงานรายวันเคลื่อน และต้องเดาเวลาที่ไม่มีใครรู้
 *
 * และตรวจว่าเวลาที่ประทับมาจากนาฬิกาเซิร์ฟเวอร์ ไม่ใช่ค่าที่ผู้เรียกส่งมา
 *
 * ทุกอย่างอยู่ในธุรกรรมเดียวแล้วถอยคืน ไม่เหลืออะไรในฐานข้อมูล
 */
import postgres from "postgres";
import { randomUUID } from "node:crypto";

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const URL_IN = arg("--url") || process.env.DB_URL || process.env.DBURL;
if (!URL_IN) { console.error("ต้องบอกที่อยู่ฐานข้อมูล: --url <...> หรือ DB_URL"); process.exit(2); }
const sql = postgres(URL_IN, { max: 1, prepare: false, onnotice: () => {} });

let failed = 0;
const check = (name, got, want) => {
  const ok = String(got) === String(want);
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(46)} ได้ ${String(got).padEnd(26)} ต้องได้ ${want}`);
};

/* ช่องที่ต้องเก็บเวลา — ระบบประทับให้ตอนมีคนกดทำ */
const MOMENT = [
  ["customers", "rejected_at"],
  ["quotations", "rejected_at"],
  ["quotation_revisions", "at"],
  ["presales_rounds", "at"],
  ["deals", "cancel_at"],
  ["projects", "cancel_at"],
  ["projects", "cap_at"],
  ["project_inbox", "sent_at"],
  ["project_inbox", "taken_at"],
];

/* ช่องที่ต้องคงเป็นวันที่ — วันตามเอกสารหรือตามสัญญา ไม่ใช่เวลาที่กดปุ่ม */
const PLAIN_DATE = [
  ["employees", "started_at"],
  ["employees", "left_at"],
  ["review_rounds", "expires_at"],
  ["deals", "closed_at"],
  ["project_inbox", "paid_at"],
  ["ad_runs", "ordered_at"],
  ["deal_contracts", "at"],
  ["quotations", "issued"],
];

const typeOf = async (t, c) =>
  (await sql`select data_type from information_schema.columns
     where table_schema = 'public' and table_name = ${t} and column_name = ${c}`)[0]?.data_type ?? "ไม่มีช่องนี้";

try {
  console.log("── ช่องที่ต้องเก็บเวลา ──");
  for (const [t, c] of MOMENT) check(`${t}.${c}`, await typeOf(t, c), "timestamp with time zone");

  console.log("\n── ช่องที่ต้องคงเป็นวันที่ ──");
  for (const [t, c] of PLAIN_DATE) check(`${t}.${c}`, await typeOf(t, c), "date");

  console.log("\n── เวลาที่ประทับต้องมาจากเซิร์ฟเวอร์ ──");
  await sql.begin(async (tx) => {
    /* ลูกค้าถูกตีตก — ทริกเกอร์ของตารางนี้ประทับเวลาให้เอง และค่าที่ส่งมาต้องไม่ถูกใช้ */
    const [cus] = await tx`insert into public.customers (code, name, buyer_type, status, rejected_at)
      values (${"QA294-" + randomUUID().slice(0, 4)}, 'ลูกค้าทดสอบเวลาที่ตีตก', 'juristic', 'ปฏิเสธ',
              '2000-01-01 00:00+07')
      returning rejected_at, (abs(extract(epoch from (now() - rejected_at))) < 60) as fresh`;
    check("ค่าที่ส่งมาถูกเขียนทับด้วยเวลาเซิร์ฟเวอร์", cus.fresh, true);

    /* ช่องที่ยังไม่ได้ตั้งค่า ต้องไม่ถูกประทับเวลาให้เอง */
    const [cus2] = await tx`insert into public.customers (code, name, buyer_type, status)
      values (${"QA294B-" + randomUUID().slice(0, 4)}, 'ลูกค้าทดสอบยังไม่ตีตก', 'juristic', 'รอนัดหมาย')
      returning rejected_at`;
    check("ยังไม่ตีตก ช่องเวลาต้องว่าง", cus2.rejected_at === null ? "ว่าง" : String(cus2.rejected_at), "ว่าง");

    throw new Error("ROLLBACK");
  }).catch((e) => { if (!String(e.message).includes("ROLLBACK")) throw e; });
} catch (e) {
  console.error("ล้มกลางคัน →", e.message);
  failed += 1;
} finally {
  await sql.end();
}

console.log(failed ? `\nผลรวม: ไม่ผ่าน ${failed} ข้อ` : "\nผลรวม: ผ่านทั้งหมด");
process.exit(failed ? 1 : 0);
