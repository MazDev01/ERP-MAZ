#!/usr/bin/env node
/*
 * ใบทุกชนิดต้องให้ฐานข้อมูลประทับสายอนุมัติเอง (รอบที่ 330)
 *
 *   node tools/ci/request-route-test.mjs --url <ฐานข้อมูลทดสอบ>
 *   node tools/ci/request-route-test.mjs --url <ฐานจริง> --allow-prod
 *
 * อ่านอย่างเดียว ไม่เขียนอะไรเลย
 *
 * ที่มา: expense_claims ไม่มีด่านประทับ approver_role ต่างจาก leave_requests กับ ot_requests
 * พนักงานจึงยิงคำขอเพิ่มแถวตรงเข้า PostgREST แล้วใส่ approver_role เป็นบทบาทอะไรก็ได้
 * พิสูจน์บนฐานจริงแล้วว่าเพื่อนร่วมระดับกดอนุมัติใบเบิกให้กันเองได้จริง
 *
 * ชุดนี้ตรวจว่าทั้งสามตารางมีด่าน before insert ที่สั่ง new.approver_role := route_of(...)
 * ตารางใบชนิดใหม่ที่ลืมใส่ด่านนี้ ชุดนี้จะแดง
 */
import postgres from "postgres";

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const url = arg("--url") || process.env.DB_URL || process.env.DBURL || process.env.DATABASE_URL;
if (!url) { console.error("ต้องบอกที่อยู่ฐานข้อมูล: --url <...>"); process.exit(2); }
if (/supabase\.co|pooler\.supabase/.test(url) && !process.argv.includes("--allow-prod")) {
  console.error("นี่คือฐานจริง — ใส่ --allow-prod มาเองถ้าตั้งใจ (ชุดนี้อ่านอย่างเดียว)");
  process.exit(2);
}

/* ตารางใบ → ชนิดที่ใช้เรียก route_of */
const TABLES = [
  { t: "leave_requests", kind: "leave" },
  { t: "ot_requests", kind: "ot" },
  { t: "expense_claims", kind: "expense" },
];

const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
let failed = 0;

for (const { t, kind } of TABLES) {
  /* ฟังก์ชันของทุกด่าน before insert บนตารางนี้ รวมกันแล้วต้องมีการประทับ */
  const rows = await sql`
    select p.proname, pg_get_functiondef(p.oid) d
      from pg_trigger tg
      join pg_class c on c.oid = tg.tgrelid
      join pg_proc p on p.oid = tg.tgfoid
     where c.relname = ${t} and not tg.tgisinternal and (tg.tgtype & 2) <> 0`;

  const stamps = rows.filter((r) =>
    /new\.approver_role\s*:=/.test(r.d) && r.d.includes(`route_of('${kind}'`));
  const ok = stamps.length > 0;
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${t.padEnd(16)} ` +
    (ok ? `ประทับสายอนุมัติใน ${stamps.map((s) => s.proname).join(", ")}`
        : `ไม่มีด่านไหนสั่ง new.approver_role := route_of('${kind}', ...) — คนยื่นเลือกผู้อนุมัติเองได้`));

  /* ไม่มีสายอนุมัติต้องไม่ปล่อยผ่านเงียบ ๆ ต้องตอบ no_route */
  const says = stamps.some((s) => s.d.includes("no_route"));
  if (!says) failed += 1;
  console.log(`${says ? "ผ่าน  " : "ไม่ผ่าน"} ${t.padEnd(16)} ตำแหน่งที่ยังไม่ได้ตั้งสายอนุมัติ ตอบ no_route`);
}

await sql.end();
console.log(failed === 0 ? "\nผ่าน: ใบทุกชนิดให้ฐานข้อมูลประทับสายอนุมัติเอง" : `\nไม่ผ่าน ${failed} ข้อ`);
process.exit(failed === 0 ? 0 : 1);
