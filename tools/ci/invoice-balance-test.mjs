#!/usr/bin/env node
/*
 * ยอดค้างของใบแจ้งหนี้ฐานข้อมูลเป็นคนคิดคนเดียว และรับเงินเกินยอดไม่ได้ (รอบที่ 303 · #38)
 *
 *   node tools/ci/invoice-balance-test.mjs --url <ที่อยู่ฐานข้อมูลทดสอบ>
 *
 * ของเดิมบัญชีเขียน outstanding=0 status='paid' เองได้ แล้วงวดถัดไปกับงานเข้า PM ก็ไปต่อ
 * ทั้งที่ยังไม่ได้เงิน · หน้าเว็บเขียนยอดที่ตัวเองคิดทับของฐานข้อมูล (แท็บเก่าทับแท็บใหม่)
 * และสองแท็บรับเงินก้อนเดียวกันซ้อนกันได้
 */
import { loadApp } from "./lib-fake-supabase.mjs";
import { as, check, connect, finish, newDeal, outcome, reply, rolledBack, WHO } from "./lib-sales-scene.mjs";

const sql = connect(3);

/** ดีล 104,000 แบ่งสองงวด แล้วออกบิลงวดแรก — ฐาน 50,000 VAT 3,500 หัก 1,500 ยอดโอน 52,000 */
async function billed(tx) {
  const deal = await newDeal(tx);
  const plan = reply(await as(tx, WHO.acc,
    `select public.save_installments('${deal.no}',
       '[{"seq":1,"pct":50,"amount":52000},{"seq":2,"pct":50,"amount":52000}]') r`));
  if (!plan.ok) throw new Error("บันทึกแผนงวดไม่ได้: " + plan.reason);
  /* ส่งยอดค้าง 0 และสถานะจ่ายแล้วมาด้วย อย่างที่คนยิงตรงจะทำ */
  const made = await as(tx, WHO.acc,
    `insert into public.invoices (deal_id, seq, issue, due, base, vat, wht, total, outstanding, status)
     values ('${deal.id}', 1, current_date, current_date + 7, 50000, 3500, 1500, 52000, 0, 'paid') returning id`);
  if (made.error) throw new Error("ออกบิลไม่ได้: " + made.error);
  return { deal, inv: made[0].id };
}

const pay = (inv, received, wht) =>
  `insert into public.payments (invoice_id, on_date, received, wht) values ('${inv}', current_date, ${received}, ${wht})`;
/*
 * ใบเสร็จต้องผูกกับเงินของใบเดียวกันเสมอ (รอบที่ 332)
 * จึงอ้างถึงรายการรับเงินล่าสุดของใบนั้น ชุดนี้จะได้ยังวัดด่านยอดเกินได้ตรงเรื่อง
 */
const receipt = (inv, total, wht) =>
  `insert into public.receipts (no, invoice_id, payment_id, on_date, total, wht)
   values ('', '${inv}',
     (select id from public.payments where invoice_id = '${inv}' order by created_at desc limit 1),
     current_date, ${total}, ${wht})`;
const balance = async (tx, inv) => {
  const [r] = await tx`select outstanding::float o, status s from public.invoices where id = ${inv}`;
  return `${r.o}/${r.s}`;
};

await rolledBack(sql, async (tx) => {
  const { inv } = await billed(tx);
  const acc = async (stmt) => outcome(await as(tx, WHO.acc, stmt));

  check("ใบใหม่ค้างเต็มจำนวนเสมอ ไม่ว่าส่งอะไรมา", await balance(tx, inv), "53500/pending");
  check("ตั้งยอดค้างเป็นศูนย์เอง", await acc(`update public.invoices set outstanding = 0 where id = '${inv}'`), "ถูกกัน");
  check("ตั้งสถานะจ่ายครบเอง", await acc(`update public.invoices set status = 'paid' where id = '${inv}'`), "ถูกกัน");
  check("ยกเลิกใบเองนอกการยกเลิกดีล",
    await acc(`update public.invoices set status = 'cancelled', cancel_why = 'x' where id = '${inv}'`), "ถูกกัน");

  check("รับเงินเกินยอดใบ", await acc(pay(inv, 52001, 1500)), "ถูกกัน");
  check("รับบางส่วนได้", await acc(pay(inv, 10000, 0)), "ทำได้");
  check("ฐานข้อมูลคิดยอดค้างให้เอง", await balance(tx, inv), "43500/partial");
  /* ย้ายมาไว้หลังมีเงินจริงในใบ (รอบที่ 333) ไม่งั้นจะถูกกันเพราะไม่มีเงินให้อ้าง ไม่ใช่เพราะยอดเกิน */
  check("ออกใบเสร็จเกินยอดใบ", await acc(receipt(inv, 52001, 1500)), "ถูกกัน");
  check("แท็บเก่ารับเต็มยอดซ้อน", await acc(pay(inv, 52000, 1500)), "ถูกกัน");
  check("รับส่วนที่เหลือได้", await acc(pay(inv, 42000, 1500)), "ทำได้");
  check("จ่ายครบแล้ว", await balance(tx, inv), "0/paid");
  check("ใบเสร็จของเงินที่รับจริงออกได้", await acc(receipt(inv, 52000, 1500)), "ทำได้");

  /* ใบที่ถูกยกเลิกแล้ว (งานดูแลระบบตั้งให้) */
  await tx`update public.invoices set status = 'cancelled', cancel_why = 'ทดสอบ', outstanding = 0 where id = ${inv}`;
  check("ยกเลิกการยกเลิกเอง", await acc(`update public.invoices set status = 'pending' where id = '${inv}'`), "ถูกกัน");
  await tx`delete from public.receipts where invoice_id = ${inv}`;
  await tx`delete from public.payments where invoice_id = ${inv}`;
  check("รับเงินเข้าใบที่ยกเลิกแล้ว", await acc(pay(inv, 100, 0)), "ถูกกัน");
});

/* ── สองแท็บกดรับเงินพร้อมกัน — ต้องบันทึกจริงใน DB จึงล้างเองตอนจบ ── */
const [before] = await sql`select data from public.system_settings`;
const scene = await sql.begin((tx) => billed(tx));
try {
  const asAcc = (tx) => tx.unsafe(
    `set local role authenticated;
     select set_config('request.jwt.claims','{"sub":"${WHO.acc}","role":"authenticated"}', true)`).simple();
  let release;
  const hold = new Promise((r) => { release = r; });
  let paid;
  const firstPaid = new Promise((r) => { paid = r; });
  const first = sql.begin(async (tx) => {
    await asAcc(tx);
    await tx.unsafe(pay(scene.inv, 52000, 1500));
    paid();
    await hold;
  });
  await firstPaid;
  const second = sql.begin(async (tx) => {
    await asAcc(tx);
    await tx.unsafe(pay(scene.inv, 52000, 1500));
  }).then(() => "ทำได้", () => "ถูกกัน");
  /* ให้คำสั่งที่สองไปถึงฐานข้อมูลและรอคิวก่อน แล้วค่อยให้คำสั่งแรกบันทึก */
  await new Promise((r) => setTimeout(r, 500));
  release();
  await first;
  check("รับเงินพร้อมกันสองแท็บ คำสั่งที่สองต้องไม่เข้า", await second, "ถูกกัน");
  check("เงินเข้าก้อนเดียว",
    (await sql`select coalesce(sum(received), 0)::float n from public.payments where invoice_id = ${scene.inv}`)[0].n, 52000);
} finally {
  await sql`delete from public.payments where invoice_id = ${scene.inv}`;
  await sql`delete from public.invoices where id = ${scene.inv}`;
  await sql`delete from public.deals where id = ${scene.deal.id}`;
  await sql`delete from public.quotations where id = ${scene.deal.quo.id}`;
  await sql`delete from public.customers where id = ${scene.deal.quo.customerId}`;
  await sql`update public.system_settings set data = ${sql.json(before.data)}`;
}

/* ── หน้าเว็บต้องไม่เขียนยอดค้างหรือสถานะของใบเอง ── */
const app = loadApp();
const acc = await app.load("lib/supabase/acc.ts");
const input = { invoiceNo: "INV", seq: 1, date: "2026-12-01", received: 1, wht: 0, base: 1, vatAmount: 0, certReceived: true, vatDoc: true };
await acc.sbIssueReceipt(input);
await acc.sbRecordPayment(input);
check("รับชำระ/ออกใบเสร็จไม่เขียนทับใบแจ้งหนี้", app.writes("invoices").length, 0);
await acc.sbIssueInvoice({ dealNo: "DL", seq: 1, issue: "2026-12-01", due: "2026-12-08", base: 1, vat: 0, wht: 0, total: 1 });
const sent = app.writes("invoices").flatMap((c) => c.ops.filter(([op]) => op === "insert").map(([, row]) => Object.keys(row))).flat();
check("ออกบิลไม่ส่งยอดค้างจากเบราว์เซอร์", sent.includes("outstanding"), false);

await sql.end();
finish("ยอดค้างฐานข้อมูลคิดเอง และรับเงินไม่เกินยอด");
