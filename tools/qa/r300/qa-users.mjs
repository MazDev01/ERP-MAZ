#!/usr/bin/env node
/*
 * พิมพ์รายชื่อผู้ใช้ที่ยังใช้งานได้ คั่นด้วยคอมมา สำหรับส่งเข้า QA_USERS
 *
 *   QA_USERS=$(node --env-file=.env.local tools/qa/r300/qa-users.mjs) \
 *   QA_PW=<รหัส> node tools/qa/r300/mobile-smoke.mjs --url https://erp-maz.vercel.app
 *
 * อ่านอย่างเดียว · ไม่ฝังชื่อคนจริงไว้ในไฟล์ · ที่อยู่ฐานข้อมูลมาจาก DATABASE_URL
 */
import postgres from "postgres";
const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false, onnotice: () => {} });
const rows = await sql`select username from public.user_accounts where status = 'active' order by username`;
console.log(rows.map((r) => r.username).join(","));
await sql.end();
