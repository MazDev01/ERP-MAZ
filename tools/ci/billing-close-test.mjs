#!/usr/bin/env node
/*
 * ปิดคำขอวางบิลว่า "ออกเอกสารแล้ว" ต้องเป็นฝ่ายบัญชีเท่านั้น (รอบที่ 337)
 *
 *   node tools/ci/billing-close-test.mjs --url <ฐานข้อมูลทดสอบ>
 *   node tools/ci/billing-close-test.mjs --url <ฐานจริง> --allow-prod
 *
 * อ่านอย่างเดียว ไม่เขียนอะไรเลย
 *
 * ที่มา: นโยบาย billing_req_close ยอมให้คนที่แจ้งคำขอเอง (by_id) แก้แถวได้
 * ด่านบทบาทอยู่ในฟังก์ชัน billing_request_done() อย่างเดียว ยิง UPDATE
 * เข้าตารางตรง ๆ จึงปิดคำขอของตัวเองพร้อมเลขเอกสารปลอมได้
 */
import postgres from "postgres";

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const url = arg("--url") || process.env.DB_URL || process.env.DBURL || process.env.DATABASE_URL;
if (!url) { console.error("ต้องบอกที่อยู่ฐานข้อมูล: --url <...>"); process.exit(2); }
if (/supabase\.co|pooler\.supabase/.test(url) && !process.argv.includes("--allow-prod")) {
  console.error("นี่คือฐานจริง — ใส่ --allow-prod มาเองถ้าตั้งใจ (ชุดนี้อ่านอย่างเดียว)");
  process.exit(2);
}

const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
let failed = 0;
const ok = (name, pass, got = "") => {
  if (!pass) failed += 1;
  console.log(`${pass ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(52)}${got ? " " + got : ""}`);
};

const [fn] = await sql`select pg_get_functiondef(p.oid) d from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname = 'billing_request_closed'`;
const def = fn?.d ?? "";
ok("มีด่านตอนปิดคำขอวางบิล", def !== "", def ? "billing_request_closed" : "ไม่มีฟังก์ชันนี้");
ok("ปิดว่าออกเอกสารแล้วได้เฉพาะฝ่ายบัญชี",
   /new\.status = 'done' and not public\.has_role\('acc'\)/.test(def), "request_acc_only");
ok("แตะเลขเอกสารได้เฉพาะฝ่ายบัญชี",
   /new\.doc_no is distinct from old\.doc_no and not public\.has_role\('acc'\)/.test(def), "");
ok("ปิดคำขอต้องมีเลขเอกสารจริง", /need_doc/.test(def), "");
ok("ยกเลิกคำขอต้องบอกเหตุผล", /need_cancel_reason/.test(def), "");
ok("ชื่อคนปิดประทับเอง ส่งมาเองไม่มีผล",
   /new\.closed_by\s*:=/.test(def) && /new\.closed_at\s*:=/.test(def), "");
ok("ย้ายคำขอไปโปรเจคอื่นไม่ได้",
   /new\.project_id is distinct from old\.project_id/.test(def), "request_locked");
ok("ด่านนี้อ่านบทบาทได้จริง (security definer)",
   /SECURITY DEFINER/i.test(def) && /SET search_path TO ''/i.test(def), "");

const trg = await sql`select pg_get_triggerdef(t.oid) d from pg_trigger t join pg_class c on c.oid = t.tgrelid
 where c.relname = 'billing_requests' and not t.tgisinternal and t.tgname = 'billing_requests_closed'`;
ok("ทริกเกอร์ยังผูกกับตารางอยู่", trg.length === 1 && /BEFORE UPDATE/i.test(trg[0].d), "billing_requests_closed");

const [rows] = await sql`select
  (select count(*) from public.billing_requests)::int total,
  (select count(*) from public.billing_requests where status = 'done' and coalesce(btrim(doc_no), '') = '')::int no_doc,
  (select count(*) from public.billing_requests where status = 'cancelled' and coalesce(btrim(why), '') = '')::int no_why`;
ok("ไม่มีคำขอที่ปิดแล้วแต่ไม่มีเลขเอกสาร", rows.no_doc === 0, `คำขอทั้งหมด ${rows.total} · ไม่มีเลข ${rows.no_doc}`);
ok("ไม่มีคำขอที่ยกเลิกแล้วแต่ไม่บอกเหตุผล", rows.no_why === 0, `${rows.no_why} ใบ`);

await sql.end();
console.log(failed === 0 ? "\nผ่าน: ปิดคำขอวางบิลได้เฉพาะฝ่ายบัญชีและต้องมีเอกสารจริง" : `\nไม่ผ่าน ${failed} ข้อ`);
process.exit(failed === 0 ? 0 : 1);
