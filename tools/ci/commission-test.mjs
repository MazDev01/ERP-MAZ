#!/usr/bin/env node
/*
 * ค่าคอมมิชชัน (#44 · รอบที่ 301)
 *
 *   node tools/ci/commission-test.mjs --url <ฐานข้อมูลทดสอบ>
 *
 * ฝ่ายบุคคลคิดยอดได้ · ผู้ได้ค่าคอมแก้ตัวเองเข้าโปรเจคไม่ได้ · ดีลหนึ่งมีโปรเจคที่ใช้งานได้หนึ่งเดียว
 * ผู้บริหารเซ็นค่าคอมของ GM ได้ · เงินที่รับเพิ่มหลังอนุมัติเป็นรายการส่วนต่าง
 * อนุมัติหลังรอบจ่ายปิดต้องเลื่อนไปงวดถัดไป · ดีลที่ยกเลิกแล้วอนุมัติไม่ได้
 */
import { ACC, CEO, check, emp, GM, HR, PM, run } from "./payroll-fixture.mjs";

const MONTH = "2026-10";   // เดือนที่ลูกค้าชำระ
const PAY = "2026-11";     // งวดที่จ่าย
const NEXT = "2026-12";

await run("ค่าคอมมิชชันไม่หาย ไม่ซ้ำ และแก้เจ้าของเองไม่ได้", async (t, tx) => {
  const gmEmp = emp(1);
  const salesEmp = emp(4);
  const pmEmp = emp(5);
  await t.clearMonth(MONTH, PAY, NEXT);
  await tx`delete from public.payments where to_char(on_date, 'YYYY-MM') = ${MONTH}`;

  const [cus] = await tx`insert into public.customers (code, name) values ('T301-CUS', 'ลูกค้าชุดตรวจ') returning id`;
  const mkDeal = async (no, seller, pmId, received) => {
    const [d] = await tx`insert into public.deals (no, customer_id, seller_id) values (${no}, ${cus.id}, ${seller}) returning id`;
    const [i] = await tx`insert into public.invoices (no, deal_id, seq, issue) values (${"INV-" + no}, ${d.id}, 1, ${MONTH + "-01"}) returning id`;
    await tx`insert into public.payments (invoice_id, on_date, received) values (${i.id}, ${MONTH + "-05"}, ${received})`;
    const [p] = await tx`insert into public.projects (pj, name, deal_id, pm_id) values (${"PJ-" + no}, ${no}, ${d.id}, ${pmId}) returning id`;
    return { deal: d.id, invoice: i.id, project: p.id };
  };
  const a = await mkDeal("T301-A", salesEmp, pmEmp, 100000);
  const b = await mkDeal("T301-B", gmEmp, null, 40000);

  const rowsOf = (deal, role) => tx`select id, employee_id, base::float8 base, amount::float8 amount, status, pay_month
                                      from public.commissions
                                     where month = ${MONTH} and deal_id = ${deal} and role = ${role}
                                     order by status, base`;
  const one = async (deal, role, status = "pending") => (await rowsOf(deal, role)).find((r) => r.status === status);
  const build = (uid = HR) => t.rpc(uid, `public.commission_build('${MONTH}')`);
  const decide = (uid, id, ok = true) =>
    t.rpc(uid, `public.commission_decide('${id}', ${ok}, 'ชุดตรวจ')`);
  const signable = async (uid) => {
    const r = await t.asUser(uid, `select public.commission_signable() id`);
    return r.error ? [] : r.map((x) => x.id);
  };

  /* ── ฝ่ายบุคคลคิดยอดได้ แต่ยังไม่เห็นฐานดิบเหมือนเดิม ── */
  check("ฝ่ายบุคคลกดคิดยอด", (await build()).rows, 3);
  check("ฝ่ายขายได้ 5% ของเงินที่รับ", (await one(a.deal, "sales"))?.amount, 5000);
  check("ผู้จัดการโครงการได้ 2.5%", (await one(a.deal, "pm"))?.amount, 2500);
  check("ฝ่ายบุคคลยังอ่านฐานค่าคอมตรง ๆ ไม่ได้",
    (await t.asUser(HR, `select * from public.commission_base('${MONTH}')`)).length, 0);
  check("บัญชียังอ่านฐานค่าคอมได้", (await t.asUser(ACC, `select * from public.commission_base('${MONTH}')`)).length, 2);

  /* ── ฐานค่าคอมแก้เองไม่ได้ ── */
  const edit = async (set) => {
    const r = await t.asUser(PM, `update public.projects set ${set} where id = '${b.project}' returning id`);
    return r.error ? (/commission_owner_locked/.test(r.error) ? "locked" : r.error) : (r.length ? "ok" : "no_row");
  };
  check("PM ใส่ตัวเองเป็นเจ้าของโปรเจคของคนอื่น", await edit(`pm_id = '${pmEmp}'`), "locked");
  check("PM ย้ายโปรเจคไปผูกดีลอื่น", await edit(`deal_id = null`), "locked");
  check("PM ยังแก้ข้อมูลอื่นของโปรเจคได้", await edit(`name = 'แก้ชื่อ'`), "ok");

  /* รอบที่ 304 ถอนสิทธิ์ insert โปรเจคของฝ่ายโครงการแล้ว จึงใส่ในนามระบบ — ดัชนีต้องกันทุกทางเขียน */
  const second = async (status, why = "") => {
    try {
      await tx.savepoint((sp) => sp`insert into public.projects (pj, name, deal_id, status, cancel_why)
                                     values (${"PJ-T301-" + status}, 'ซ้ำ', ${a.deal}, ${status}, ${why})`);
      return "ok";
    } catch (e) {
      return e.code ?? "-";
    }
  };
  check("ดีลเดียวสองโปรเจคที่ใช้งานอยู่", await second("running"), "23505");
  check("โปรเจคที่ยกเลิกแล้วไม่นับ", await second("cancelled", "ชุดตรวจ"), "ok");

  /* ── ค่าคอมของ GM เอง ผู้บริหารเซ็น ── */
  const gmRow = await one(b.deal, "sales");
  const salesRow = await one(a.deal, "sales");
  const pmRow = await one(a.deal, "pm");
  check("GM เซ็นของตัวเองไม่ได้", t.word(await decide(GM, gmRow.id)), "own_commission");
  check("ผู้บริหารเซ็นของคนอื่นที่ GM เซ็นได้อยู่แล้ว ไม่ได้", t.word(await decide(CEO, salesRow.id)), "not_gm");
  check("รายการที่ผู้บริหารต้องเซ็น", (await signable(CEO)).join(), gmRow.id);
  check("รายการที่ GM เซ็นได้", (await signable(GM)).sort().join(), [salesRow.id, pmRow.id].sort().join());
  check("ฝ่ายบุคคลเซ็นไม่ได้สักรายการ", (await signable(HR)).length, 0);
  check("ผู้บริหารเซ็นค่าคอมของ GM", t.word(await decide(CEO, gmRow.id)), "ok");

  /* ── คนรับพ้นสภาพก่อนงวดที่จ่าย ไม่มีสลิปให้เข้า ── */
  await tx`update public.employees set left_at = '2026-10-15' where id = ${pmEmp}`;
  check("อนุมัติให้คนที่ไม่อยู่ในรอบเงินเดือน", t.word(await decide(GM, pmRow.id)), "not_on_payroll");
  await tx`update public.employees set left_at = null where id = ${pmEmp}`;

  /* ── รับเงินเพิ่มหลังอนุมัติ = รายการส่วนต่าง ── */
  check("GM อนุมัติของฝ่ายขาย", t.word(await decide(GM, salesRow.id)), "ok");

  /* ── ปุ่ม "ย้อนเป็นรออนุมัติ" โชว์เฉพาะแถวที่คนนั้นมีสิทธิ์ย้อนจริง (รายงานปัญหา SAL-P39) ──
     ตอนนี้ gmRow (ผู้บริหารเซ็น) กับ salesRow (GM เซ็น) เป็น approved แล้ว */
  const revertable = async (uid) => {
    const r = await t.asUser(uid, `select public.commission_revertable() id`);
    return r.error ? [] : r.map((x) => x.id);
  };
  check("GM ย้อนได้เฉพาะของคนอื่นที่ตัวเองเซ็น ไม่ใช่ของตัวเอง", (await revertable(GM)).join(), salesRow.id);
  check("ผู้บริหารย้อนได้เฉพาะของ GM", (await revertable(CEO)).join(), gmRow.id);
  check("ฝ่ายบุคคลย้อนไม่ได้สักรายการ", (await revertable(HR)).length, 0);

  await tx`insert into public.payments (invoice_id, on_date, received) values (${a.invoice}, ${MONTH + "-20"}, 20000)`;
  await build();
  let sales = await rowsOf(a.deal, "sales");
  check("แถวที่อนุมัติแล้วไม่ถูกแตะ", sales.find((r) => r.status === "approved")?.base, 100000);
  check("เกิดแถวส่วนต่างของเงินที่รับเพิ่ม", sales.find((r) => r.status === "pending")?.amount, 1000);
  await build();
  sales = await rowsOf(a.deal, "sales");
  check("กดคิดยอดซ้ำไม่งอกแถว", sales.length, 2);
  check("แถวรออนุมัติของ PM ปรับตามยอดใหม่", (await one(a.deal, "pm")).amount, 3000);

  /* ── อนุมัติหลังรอบจ่ายของงวดนั้นปิดแล้ว ── */
  check("ปิดรอบจ่ายของงวดที่จะจ่าย", await t.payThrough(PAY, "month"), "ok,ok,ok,ok");
  check("GM อนุมัติหลังรอบปิด", t.word(await decide(GM, pmRow.id)), "ok");
  check("เลื่อนไปงวดถัดไป", (await one(a.deal, "pm", "approved")).pay_month, NEXT);
  check("เข้าสลิปงวดถัดไปจริง", Number((await t.lines(NEXT)).find((l) => l.employee_id === pmEmp)?.com), 3000);

  /* ── ดีลถูกยกเลิก ── */
  const delta = await one(a.deal, "sales");
  await tx`update public.deals set status = 'ยกเลิก', cancel_why = 'ชุดตรวจ' where id = ${a.deal}`;
  check("อนุมัติรายการของดีลที่ยกเลิกแล้ว", t.word(await decide(GM, delta.id)), "base_changed");
  check("ไม่อนุมัติยังทำได้ตามเดิม", t.word(await decide(GM, delta.id, false)), "ok");
  await tx`update public.commissions set status = 'pending' where id = ${delta.id}`;
  await build();
  check("คิดยอดใหม่แล้วรายการค้างของดีลที่ยกเลิกหายไป", (await one(a.deal, "sales")) ?? "ไม่มี", "ไม่มี");
  check("รายการที่อนุมัติไปแล้วยังอยู่เป็นหลักฐาน", (await rowsOf(a.deal, "sales")).length, 1);
});
