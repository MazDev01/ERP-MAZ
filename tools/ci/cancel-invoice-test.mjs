#!/usr/bin/env node
/*
 * ยกเลิกดีลแล้วใบแจ้งหนี้ที่ยังค้างต้องถูกยกเลิกจริง (รอบที่ 303 · #39)
 *
 *   node tools/ci/cancel-invoice-test.mjs --url <ที่อยู่ฐานข้อมูลทดสอบ>
 *
 * ของเดิมหน้าเว็บเป็นคนยกเลิกใบ ฝ่ายขายไม่มีสิทธิ์เขียนใบแจ้งหนี้ อัปเดตจึงโดน 0 แถว
 * โดยไม่มีข้อผิดพลาด หน้าเว็บบอกสำเร็จ แต่ใบยังค้างในลูกหนี้และยังรับเงินได้
 */
import { loadApp } from "./lib-fake-supabase.mjs";
import { as, check, connect, finish, newDeal, outcome, reply, rolledBack, WHO } from "./lib-sales-scene.mjs";

const sql = connect();

/** ดีล 104,000 สองงวด ออกบิลงวดแรกแล้ว */
async function billed(tx) {
  const deal = await newDeal(tx);
  const plan = reply(await as(tx, WHO.acc,
    `select public.save_installments('${deal.no}',
       '[{"seq":1,"pct":50,"amount":52000},{"seq":2,"pct":50,"amount":52000}]') r`));
  if (!plan.ok) throw new Error("บันทึกแผนงวดไม่ได้: " + plan.reason);
  return { deal, inv: await bill(tx, deal, 1) };
}
async function bill(tx, deal, seq) {
  const made = await as(tx, WHO.acc,
    `insert into public.invoices (deal_id, seq, issue, due, base, vat, wht, total)
     values ('${deal.id}', ${seq}, current_date, current_date + 7, 50000, 3500, 1500, 52000) returning id`);
  if (made.error) throw new Error("ออกบิลไม่ได้: " + made.error);
  return made[0].id;
}
const invoiceOf = async (tx, id) =>
  (await tx`select status, outstanding::float o, cancel_by, cancel_why, cancel_note, cancel_at from public.invoices where id = ${id}`)[0];
const pay = (tx, inv, amount) => as(tx, WHO.acc,
  `insert into public.payments (invoice_id, on_date, received) values ('${inv}', current_date, ${amount})`);
const note = (tx, who, no, text) => as(tx, who, `select public.note_invoice_cancel('${no}', '${text}') r`);

/* ── ฝ่ายขายยกเลิกดีลที่ยังไม่ได้เงิน ── */
await rolledBack(sql, async (tx) => {
  const { deal, inv } = await billed(tx);
  check("ฝ่ายขายยกเลิกดีลได้",
    reply(await as(tx, WHO.sales, `select public.cancel_deal('${deal.no}', 'ลูกค้าชะลอ', 'ฝ่ายขาย') r`)).ok, true);
  const v = await invoiceOf(tx, inv);
  check("ใบแจ้งหนี้ที่ยังไม่จ่ายถูกยกเลิก", v.status, "cancelled");
  check("ยอดค้างเป็นศูนย์", v.o, 0);
  check("จดคนยกเลิก เหตุผล และเวลา", `${v.cancel_by}/${v.cancel_why}/${v.cancel_at !== null}`, "ฝ่ายขาย/ลูกค้าชะลอ/true");
  check("รับเงินเข้าใบที่ยกเลิกไม่ได้", outcome(await pay(tx, inv, 100)), "ถูกกัน");

  check("ฝ่ายโครงการจดบันทึกการยกเลิกไม่ได้", reply(await note(tx, WHO.pm, deal.no, "x")).ok, false);
  check("ฝ่ายขายจดบันทึกเพิ่มเติมได้ และรู้ว่าลงกี่ใบ", reply(await note(tx, WHO.sales, deal.no, "แจ้งทางไลน์แล้ว")).n, 1);
  check("บันทึกลงที่ใบจริง", (await invoiceOf(tx, inv)).cancel_note, "แจ้งทางไลน์แล้ว");
  check("เขียนทับบันทึกเดิมไม่ได้", reply(await note(tx, WHO.sales, deal.no, "อื่น")).n, 0);
});

/* ── รับเงินมาแล้ว บัญชียกเลิก: ใบที่จ่ายครบอยู่ตามเดิม ใบที่ยังค้างถูกยกเลิก ── */
await rolledBack(sql, async (tx) => {
  const { deal, inv } = await billed(tx);
  await pay(tx, inv, 53500);
  const second = await bill(tx, deal, 2);
  await pay(tx, second, 10000);
  check("ยังจดบันทึกไม่ได้เมื่อดีลยังไม่ยกเลิก", reply(await note(tx, WHO.acc, deal.no, "x")).ok, false);
  check("บัญชียกเลิกดีลที่รับเงินแล้วได้",
    reply(await as(tx, WHO.acc, `select public.cancel_deal('${deal.no}', 'ยุติงาน', 'ฝ่ายบัญชี') r`)).ok, true);
  check("งวดที่จ่ายครบยังเป็นจ่ายครบ", (await invoiceOf(tx, inv)).status, "paid");
  check("งวดที่จ่ายบางส่วนถูกยกเลิกส่วนที่เหลือ", (await invoiceOf(tx, second)).status, "cancelled");
});

/* ── หน้าเว็บ ── */
const app = loadApp({
  answer: (c) => (c.rpc === "cancel_deal" ? { data: { ok: false, reason: "paid_acc_only" }, error: null } : undefined),
});
const book = await app.load("lib/acc-store.ts");
await book.cancelDealBilling("DL-1", { at: "2026-12-10 10:00", by: "ฝ่ายขาย", why: "x", note: "ตกลงแล้ว" });
check("หน้าเว็บไม่ยกเลิกใบเอง", app.writes("invoices").length, 0);
check("หน้าเว็บส่งบันทึกเพิ่มเติมผ่านฟังก์ชันของฐานข้อมูล", app.rpcs("note_invoice_cancel")[0]?.args.p_note, "ตกลงแล้ว");
const crm = await app.load("lib/crm-store.ts");
check("ฐานข้อมูลไม่รับการยกเลิก หน้าเว็บต้องรู้ว่าไม่สำเร็จ",
  (await crm.cancelDeal("DL-1", { at: "2026-12-10 10:00", by: "ฝ่ายขาย", why: "x" })).ok, false);

await sql.end();
finish("ยกเลิกดีลแล้วใบแจ้งหนี้ถูกยกเลิกจริง");
