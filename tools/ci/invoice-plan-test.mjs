#!/usr/bin/env node
/*
 * แผนงวดแก้ได้ทาง save_installments ทางเดียว และยอดใบแจ้งหนี้ต้องตรงกับงวด (รอบที่ 303 · #50)
 *
 *   node tools/ci/invoice-plan-test.mjs --url <ที่อยู่ฐานข้อมูลทดสอบ>
 *
 * ของเดิมบัญชีแก้ทุกงวดเป็นยอดดีลเต็มแล้วออกบิลทั้งสองใบได้ (เรียกเก็บสองเท่า)
 * และยอดบนใบจะเป็นเท่าไรก็ได้ ไม่มีใครเทียบกับงวดหรือใบเสนอราคา
 */
import { loadApp } from "./lib-fake-supabase.mjs";
import {
  accept, as, check, connect, finish, newDeal, newQuotation, outcome, reply, rolledBack, settings, WHO,
} from "./lib-sales-scene.mjs";

const sql = connect();

const savePlan = async (tx, no, amounts) => reply(await as(tx, WHO.acc,
  `select public.save_installments('${no}',
     '${JSON.stringify(amounts.map((amount, i) => ({ seq: i + 1, amount })))}') r`));

const bill = (tx, deal, seq, { base, vat, wht, total }) => as(tx, WHO.acc,
  `insert into public.invoices (deal_id, seq, issue, due, base, vat, wht, total)
   values ('${deal.id}', ${seq}, current_date, current_date + 7, ${base}, ${vat}, ${wht}, ${total}) returning id`);

/* งวดละครึ่งของ 100,000 + VAT 7,000 − หัก 3,000 */
const HALF = { base: 50000, vat: 3500, wht: 1500, total: 52000 };

await rolledBack(sql, async (tx) => {
  const deal = await newDeal(tx);
  const acc = async (stmt) => outcome(await as(tx, WHO.acc, stmt));
  check("บันทึกแผนผ่าน save_installments ได้", (await savePlan(tx, deal.no, [52000, 52000])).ok, true);

  check("แก้ยอดงวดตรง ๆ", await acc(`update public.deal_installments set amount = 104000 where deal_id = '${deal.id}'`), "ถูกกัน");
  check("เพิ่มงวดตรง ๆ", await acc(`insert into public.deal_installments (deal_id, seq, amount) values ('${deal.id}', 3, 1000)`), "ถูกกัน");
  check("ลบงวดตรง ๆ", await acc(`delete from public.deal_installments where deal_id = '${deal.id}' and seq = 2`), "ถูกกัน");

  for (const [name, seq, money] of [
    ["ยอดใบไม่ตรงกับงวด", 1, { base: 100000, vat: 7000, wht: 3000, total: 104000 }],
    ["ยอดโอนไม่เท่าฐาน + VAT − หัก", 1, { base: 90000, vat: 6300, wht: 1500, total: 52000 }],
    ["พองฐานกับภาษีหัก (ยอดเรียกเก็บโต)", 1, { base: 90000, vat: 3500, wht: 41500, total: 52000 }],
    ["ตัดภาษีหัก ณ ที่จ่ายทิ้ง", 1, { base: 48598.13, vat: 3401.87, wht: 0, total: 52000 }],
    ["ย้าย VAT ไปเป็นฐาน", 1, { base: 53500, vat: 0, wht: 1500, total: 52000 }],
    ["ออกบิลงวดที่ไม่มีในแผน", 3, HALF],
  ]) {
    /* งวด 3 ติดด่านลำดับงวดอยู่แล้ว จึงลองงวด 1 ของดีลที่ยังไม่มีแผนแทน */
    if (seq === 3) {
      const bare = await newDeal(tx);
      check(name, outcome(await bill(tx, bare, 1, money)), "ถูกกัน");
    } else {
      check(name, outcome(await bill(tx, deal, seq, money)), "ถูกกัน");
    }
  }

  const ok = await bill(tx, deal, 1, HALF);
  check("ใบที่ตรงกับงวดออกได้", ok.error ?? "ออกได้", "ออกได้");
  check("วันครบกำหนดของงวดเดินตามใบ",
    (await tx`select due = current_date + 7 d from public.deal_installments where deal_id = ${deal.id} and seq = 1`)[0].d, true);
  check("แก้ยอดงวดที่ออกบิลแล้ว", (await savePlan(tx, deal.no, [51000, 53000])).ok, false);

  /* ── สามงวดที่มีเศษสตางค์ (ตัวเลขตามที่หน้าจอคิด) ต้องออกได้ครบ ── */
  const three = await newDeal(tx);
  await savePlan(tx, three.no, [34666.67, 34666.67, 34666.66]);
  for (const [seq, money] of [
    [1, { base: 33333.34, vat: 2333.33, wht: 1000, total: 34666.67 }],
    [2, { base: 33333.34, vat: 2333.33, wht: 1000, total: 34666.67 }],
    [3, { base: 33333.33, vat: 2333.33, wht: 1000, total: 34666.66 }],
  ]) {
    const made = await bill(tx, three, seq, money);
    check(`งวดมีเศษ ${seq}/3 ออกได้`, made.error ?? "ออกได้", "ออกได้");
    if (made.error) break;
    /* ใบเสร็จต้องผูกกับเงินของใบเดียวกันเสมอ (รอบที่ 332) */
    const got = await as(tx, WHO.acc, `insert into public.payments (invoice_id, on_date, received, wht)
      values ('${made[0].id}', current_date, ${money.total}, ${money.wht}) returning id`);
    await as(tx, WHO.acc, `insert into public.receipts (no, invoice_id, payment_id, on_date, total, wht)
      values ('', '${made[0].id}', '${got[0].id}', current_date, ${money.total}, ${money.wht})`);
  }

  /* ── อัตรา VAT เปลี่ยนหลังปิดดีล: หน้าจอถอดยอดด้วยอัตราใหม่ ต้องยังออกบิลได้ ── */
  const changed = await newDeal(tx);
  await savePlan(tx, changed.no, [52000, 52000]);
  await tx`update public.system_settings set data = jsonb_set(data, '{rates,vat}', '10')`;
  /* ยอดสุทธิตามอัตราใหม่ 107,000 · สัดส่วนงวด 52,000/107,000 */
  const after = await bill(tx, changed, 1, { base: 48598.13, vat: 4859.81, wht: 1457.94, total: 52000 });
  check("อัตรา VAT เปลี่ยนหลังปิดดีล ยังออกบิลได้", after.error ?? "ออกได้", "ออกได้");

  /* ── ผู้ออกเอกสารไม่จด VAT: ฐาน = ยอดโอน + ภาษีหัก ── */
  await settings(tx);
  await tx`update public.system_settings set data = data || '{"issuers":[{"code":"MAZ","vat":false}]}'::jsonb`;
  const quo = await newQuotation(tx);
  const got = await accept(tx, quo.no);
  const [plain] = await tx`select id, no, total::float total from public.deals where no = ${got.deal}`;
  check("ยอดดีลของผู้ออกไม่จด VAT", plain.total, 97000);
  await savePlan(tx, plain.no, [97000]);
  const made = await bill(tx, plain, 1, { base: 100000, vat: 0, wht: 3000, total: 97000 });
  check("ใบของผู้ออกไม่จด VAT ออกได้", made.error ?? "ออกได้", "ออกได้");
});

/* ── หน้าเว็บไม่เขียนตารางแผนงวดเอง ── */
const app = loadApp();
const accApi = await app.load("lib/supabase/acc.ts");
await accApi.sbIssueInvoice({ dealNo: "DL", seq: 1, issue: "2026-12-01", due: "2026-12-08", base: 1, vat: 0, wht: 0, total: 1 });
check("ออกบิลแล้วหน้าเว็บไม่เขียนแผนงวด", app.writes("deal_installments").length, 0);

await sql.end();
finish("ยอดใบแจ้งหนี้ผูกกับแผนงวด");
