#!/usr/bin/env node
/*
 * สร้างข้อมูลทดสอบของลิงก์ตรวจงานลูกค้า (ใช้กับ http-review ของรอบ 3 และรอบถัด ๆ ไป)
 *
 *   node tools/qa/r276/seed-review-fixtures.mjs --url <ที่อยู่ฐานข้อมูลทดสอบ>
 *
 * รอบ 3 สร้างข้อมูลพวกนี้ด้วยคำสั่ง SQL สด ๆ ซึ่งหายไปทุกครั้งที่รีสตาร์ต stack
 * เก็บเป็นเครื่องมือไว้เลย ชุดทดสอบ HTTP จึงรันซ้ำได้โดยไม่ต้องรื้อสร้างใหม่
 *
 * ปฏิเสธที่อยู่ของคลาวด์ตั้งแต่ต้น · ไม่มีชื่อลูกค้าจริงและไม่มีจำนวนเงินจริง
 * รหัสของลิงก์เป็นรหัสทดสอบที่เขียนไว้ในชุดทดสอบ ไม่ใช่รหัสของงานจริง
 */
import postgres from "postgres";

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const URL_IN = arg("--url") || process.env.DB_URL || "";
if (!URL_IN) { console.error("ต้องบอกที่อยู่ฐานข้อมูล: --url <...>"); process.exit(2); }
if (/supabase\.(co|com)|pooler\./i.test(URL_IN)) {
  console.error("ปลายทางดูเหมือนคลาวด์ — เครื่องมือนี้ใช้กับฐานข้อมูลในเครื่องเท่านั้น");
  process.exit(2);
}

const PASS = "qaPass123";
const OK = "qa-r275-ok-token-0001";
const EXP = "qa-r275-exp-token-001";
const LEG = "qa-r275-legacy-tok-01";

const sql = postgres(URL_IN, { max: 1, prepare: false, onnotice: () => {} });

try {
  /* โครงงานทดสอบหนึ่งโครง — ลบของเก่าก่อนเสมอ ลิงก์จะหายตามด้วย (on delete cascade) */
  await sql.unsafe(`delete from public.projects where pj = 'PJ-QA-R276'`);
  const [pj] = await sql.unsafe(`
    insert into public.projects (pj, name, cus, status)
    values ('PJ-QA-R276', 'งานทดสอบระบบ', 'ลูกค้าทดสอบ', 'running')
    returning id`);

  /* รหัสเก็บเป็น bcrypt เหมือนของจริงตั้งแต่รอบ 275 */
  const [h] = await sql.unsafe(
    `select extensions.crypt($1, extensions.gen_salt('bf', 10)) h`, [PASS]);
  /* ลิงก์รุ่นเก่าที่ยังเก็บเป็น sha256 — ต้องยังเข้าได้ ไม่ใช่ตายไปพร้อมการอัปเกรด */
  const [s] = await sql.unsafe(`select public.review_pass_hash($1, $2) h`, [LEG, PASS]);

  const mk = (token, task, until, hash) => sql.unsafe(`
    insert into public.review_rounds
      (id, token, project_id, task_name, round, created_by, created_at, expires_at,
       message, contact, project, status, pass_hash)
    values (gen_random_uuid(), $1, $2, $3, 1, 'qa', now(), $4::date,
            'ข้อความทดสอบ', 'ผู้ติดต่อทดสอบ', 'งานทดสอบระบบ', 'open', $5)`,
    [token, pj.id, task, until, hash]);

  await mk(OK, "งานทดสอบรหัสถูก", "2099-12-31", h.h);
  await mk(EXP, "งานทดสอบหมดอายุ", "2020-01-01", h.h);
  await mk(LEG, "งานทดสอบรหัสรุ่นเก่า", "2099-12-31", s.h);

  /* ล้างตัวนับด่านของลิงก์ทดสอบ ชุดทดสอบจึงเริ่มจากศูนย์ */
  await sql.unsafe(`delete from public.review_tries where token like 'qa-r275%'`);
  await sql.unsafe(`delete from public.api_rate where key like 'qa-r275%'`);

  const [n] = await sql.unsafe(`select count(*)::int c from public.review_rounds where token like 'qa-r275%'`);
  console.log(`สร้างลิงก์ทดสอบแล้ว ${n.c} ลิงก์ · รหัสของลิงก์ทดสอบคือ ${PASS}`);
} finally {
  await sql.end();
}
