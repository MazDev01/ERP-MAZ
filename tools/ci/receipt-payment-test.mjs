#!/usr/bin/env node
/*
 * ใบเสร็จต้องมีเงินรองรับเสมอ (รอบที่ 332)
 *
 *   node tools/ci/receipt-payment-test.mjs --url <ฐานข้อมูลทดสอบ>
 *   node tools/ci/receipt-payment-test.mjs --url <ฐานจริง> --allow-prod
 *
 * อ่านอย่างเดียว ไม่เขียนอะไรเลย
 *
 * ที่มา: ยิงคำขอเข้า PostgREST ตรง ๆ แล้วออกใบเสร็จได้สองแบบที่ไม่ควรได้
 *   payment_id ว่าง → ใบเสร็จลอย ไม่มีเงินเข้าสักบาท
 *   payment_id ชี้ไปเงินของใบแจ้งหนี้คนละใบ → ยอดไปโผล่ผิดใบผิดลูกค้า
 *
 * ชุดนี้ตรวจว่าด่านทั้งสามยังอยู่ครบ และไม่มีใบเสร็จผิดรูปค้างอยู่บนฐาน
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

const [col] = await sql`select is_nullable from information_schema.columns
  where table_schema = 'public' and table_name = 'receipts' and column_name = 'payment_id'`;
ok("ช่องรายการรับเงินของใบเสร็จว่างไม่ได้", col?.is_nullable === "NO", `null ได้: ${col?.is_nullable ?? "ไม่มีช่องนี้"}`);

const [fk] = await sql`select rc.delete_rule from information_schema.referential_constraints rc
  where rc.constraint_name = 'receipts_payment_id_fkey'`;
ok("ลบเงินที่ออกใบเสร็จไปแล้วไม่ได้", fk?.delete_rule === "RESTRICT",
   `on delete ${fk?.delete_rule ?? "ไม่มีกุญแจนอกนี้"}`);

const trg = await sql`select p.proname, pg_get_functiondef(p.oid) d
  from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_proc p on p.oid = t.tgfoid
 where c.relname = 'receipts' and not t.tgisinternal and (t.tgtype & 2) <> 0`;
const same = trg.filter((r) => /invoice_id/.test(r.d) && /receipt_payment_other_invoice/.test(r.d));
ok("มีด่านตรวจว่าเงินเป็นของใบแจ้งหนี้ใบเดียวกัน", same.length > 0,
   same.length ? same.map((s) => s.proname).join(", ") : "ไม่มีด่านไหนเทียบ invoice_id ของเงินกับของใบเสร็จ");

const [rows] = await sql`select count(*)::int total,
  count(*) filter (where payment_id is null)::int no_pay,
  count(*) filter (where payment_id is not null and not exists (
    select 1 from public.payments p where p.id = r.payment_id and p.invoice_id = r.invoice_id))::int wrong_inv
  from public.receipts r`;
ok("ไม่มีใบเสร็จลอยค้างอยู่บนฐาน", rows.no_pay === 0, `ใบเสร็จทั้งหมด ${rows.total} · ไม่ผูกเงิน ${rows.no_pay}`);
ok("ไม่มีใบเสร็จที่ชี้ไปเงินของใบอื่น", rows.wrong_inv === 0, `ผิดใบ ${rows.wrong_inv}`);

await sql.end();
console.log(failed === 0 ? "\nผ่าน: ใบเสร็จทุกใบมีเงินรองรับและอยู่ถูกใบ" : `\nไม่ผ่าน ${failed} ข้อ`);
process.exit(failed === 0 ? 0 : 1);
