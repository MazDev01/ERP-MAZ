#!/usr/bin/env node
/*
 * เลขที่ใบแจ้งหนี้ต้องออกจากระบบและห้ามซ้ำ (รอบที่ 335)
 *
 *   node tools/ci/invoice-no-test.mjs --url <ฐานข้อมูลทดสอบ>
 *   node tools/ci/invoice-no-test.mjs --url <ฐานจริง> --allow-prod
 *
 * อ่านอย่างเดียว ไม่เขียนอะไรเลย
 *
 * ที่มา: stamp_invoice_no() ของเดิมเติมเลขให้เฉพาะตอนที่ส่งมาว่าง และตาราง
 * invoices ไม่มีดัชนีกันเลขซ้ำ จึงออกใบแจ้งหนี้ของสองดีลด้วยเลขเดียวกันได้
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
  console.log(`${pass ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(50)}${got ? " " + got : ""}`);
};

const [fn] = await sql`select pg_get_functiondef(p.oid) d from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname = 'stamp_invoice_no'`;
const def = fn?.d ?? "";
ok("มีด่านประทับเลขที่ใบแจ้งหนี้", def !== "", def ? "stamp_invoice_no" : "ไม่มีฟังก์ชันนี้");

/*
 * ของเดิมเติมเลขให้เฉพาะตอนที่ส่งมาว่าง ทุกทางเหมือนกันหมด
 * ตอนนี้ทางของผู้ใช้ที่ล็อกอินต้องแยกออกมาและประทับทับเสมอ
 */
const web = def.split(/tg_argv\[0\]\s*=\s*'web'/)[1]?.split(/\belse\b/)[0] ?? "";
ok("ทางของผู้ใช้ที่ล็อกอินแยกออกมาต่างหาก", web !== "",
   web ? "มีสาขา web" : "ไม่แยกทาง — ของที่ส่งมาจากหน้าจอยังมีผล");
ok("ทางหน้าเว็บประทับเลขทับเสมอ", /new\.no\s*:=\s*v_no\s*;/.test(web),
   /new\.no\s*:=/.test(web) ? "ประทับทับ" : "ไม่ประทับทับ");
ok("ทางหน้าเว็บไม่เติมให้เฉพาะตอนที่ส่งมาว่าง",
   !/if\s+new\.no\s+is\s+null\s+or\s+new\.no\s*=\s*''/i.test(web), "");
ok("มีด่านกันเลขที่ซ้ำข้ามดีล", /invoice_no_taken/.test(def),
   /invoice_no_taken/.test(def) ? "invoice_no_taken" : "ไม่มี");
ok("ออกเลขไม่ได้แล้วต้องหยุด ไม่ปล่อยเลขว่าง", /invoice_no_missing/.test(def),
   /invoice_no_missing/.test(def) ? "invoice_no_missing" : "ไม่มี");

/* เงื่อนไขว่าใครเป็นคนยิงต้องอยู่ในวรรค when ของทริกเกอร์ ไม่ใช่ข้างในฟังก์ชัน */
const trg = await sql`select t.tgname, pg_get_triggerdef(t.oid) d
  from pg_trigger t join pg_class c on c.oid = t.tgrelid
 where c.relname = 'invoices' and not t.tgisinternal and t.tgname like 'invoices_no%'
 order by t.tgname`;
const webTrg = trg.find((r) => /'web'/.test(r.d));
const srvTrg = trg.find((r) => /'srv'/.test(r.d));
ok("ทริกเกอร์ทางหน้าเว็บจำกัดด้วยวรรค when",
   Boolean(webTrg) && /when .*authenticated/i.test(webTrg.d) && /= any/i.test(webTrg.d),
   webTrg?.tgname ?? "ไม่มีทริกเกอร์ที่ส่ง 'web'");
ok("ทริกเกอร์ฝั่งเซิร์ฟเวอร์เป็นคนละวรรค when",
   Boolean(srvTrg) && /<> all/i.test(srvTrg.d), srvTrg?.tgname ?? "ไม่มีทริกเกอร์ที่ส่ง 'srv'");

const idx = await sql`select indexdef from pg_indexes
  where schemaname = 'public' and tablename = 'invoices' and indexname = 'invoices_no_seq_idx'`;
ok("มีดัชนีกันเลขที่ซ้ำงวดเดียวกัน", idx.length === 1 && /unique/i.test(idx[0].indexdef),
   idx.length ? "invoices_no_seq_idx" : "ไม่มีดัชนีนี้");

/* แก้เลขที่หลังออกใบไปแล้วไม่ได้ — ด่านเดิมของรอบก่อน ต้องยังอยู่ */
const [lock] = await sql`select pg_get_functiondef(p.oid) d from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname = 'lock_invoice_edit'`;
ok("แก้เลขที่ของใบที่ออกไปแล้วไม่ได้",
   /new\.no\s+is\s+distinct\s+from\s+old\.no/i.test(lock?.d ?? ""), "lock_invoice_edit");

const [rows] = await sql`select
  (select count(*) from public.invoices)::int total,
  (select count(*) from public.invoices where coalesce(no, '') = '')::int blank,
  (select count(*) from (select no from public.invoices where coalesce(no, '') <> ''
     group by no having count(distinct deal_id) > 1) z)::int shared,
  (select count(*) from (select no, seq from public.invoices where coalesce(no, '') <> ''
     group by no, seq having count(*) > 1) z)::int dup`;
ok("ไม่มีใบแจ้งหนี้ที่ไม่มีเลขที่", rows.blank === 0, `ใบทั้งหมด ${rows.total} · ไม่มีเลข ${rows.blank}`);
ok("ไม่มีเลขที่ที่ถูกใช้ข้ามดีล", rows.shared === 0, `${rows.shared} เลข`);
ok("ไม่มีเลขที่ซ้ำงวดเดียวกัน", rows.dup === 0, `${rows.dup} ชุด`);

await sql.end();
console.log(failed === 0 ? "\nผ่าน: เลขที่ใบแจ้งหนี้ออกจากระบบและไม่ซ้ำ" : `\nไม่ผ่าน ${failed} ข้อ`);
process.exit(failed === 0 ? 0 : 1);
