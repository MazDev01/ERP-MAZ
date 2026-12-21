#!/usr/bin/env node
/*
 * จองเลขเอกสารล่วงหน้าไม่ได้ (รอบที่ 303 · #37)
 *
 *   node tools/ci/doc-no-test.mjs --url <ที่อยู่ฐานข้อมูลทดสอบ>
 *
 * ของเดิมตัวออกเลขทำงานเฉพาะตอนส่ง no ว่าง ใครส่งเลขถัดไปมาเองก็ใช้ตามนั้น
 * พอระบบออกเลขเดียวกันก็ชนทุกครั้ง (ตัวนับถอยคืนด้วย) ออกเอกสารชนิดนั้นไม่ได้อีกทั้งเดือน/ปี
 */
import { accept, as, check, connect, finish, newDeal, newQuotation, outcome, rolledBack, WHO } from "./lib-sales-scene.mjs";

const sql = connect();

await rolledBack(sql, async (tx) => {
  const deal = await newDeal(tx);
  const MINE = "RESERVED-1";

  /* ── ใบเสนอราคา: เลขที่ส่งมาเองถูกทิ้ง ── */
  const open = await newQuotation(tx);
  const q = await as(tx, WHO.sales,
    `insert into public.quotations (no, customer_id, issued, valid_until, amount)
     values ('${MINE}', '${open.customerId}', current_date, current_date + 30, 100) returning no`);
  check("ใบเสนอราคาได้เลขจากระบบ ไม่ใช่เลขที่ส่งมา", q.error ?? q[0].no !== MINE, true);

  /* ── ใบสั่งงาน: ทั้งตอนสร้างและตอนแก้ ──
     ตอบรับใบเสนอราคาไม่สร้างใบงานแล้ว (รอบที่ 393 · SAL-P32) แต่ฝ่ายขายยังเพิ่มใบงานเองได้ตรง
     และตัวออกเลขยังต้องทำงาน จึงสร้างใบงานของฉากนี้เองเพื่อตรวจกติกาเลข */
  const j = await as(tx, WHO.sales,
    `insert into public.job_orders (no, deal_id, item) values ('${MINE}', '${deal.id}', 'x') returning no`);
  check("ใบสั่งงานได้เลขจากระบบ", j.error ?? j[0].no !== MINE, true);
  const jobNo = j[0]?.no;
  check("ย้ายเลขใบสั่งงานไปจองเลขถัดไปไม่ได้",
    outcome(await as(tx, WHO.sales, `update public.job_orders set no = 'JO-RESERVED' where no = '${jobNo}'`)), "ถูกกัน");
  check("ฝ่ายขายยังแก้รายการใบสั่งงานได้",
    outcome(await as(tx, WHO.sales, `update public.job_orders set item = 'y' where no = '${jobNo}'`)), "ทำได้");

  /* ── ใบเสร็จ ── */
  const [inv] = await tx`insert into public.invoices (no, deal_id, seq, issue, due, base, total)
    values ('INV-T303', ${deal.id}, 1, current_date, current_date, 100, 100) returning id`;
  /* ใบเสร็จต้องผูกกับรายการรับเงินของใบเดียวกันเสมอ (รอบที่ 332) จึงบันทึกเงินก่อน */
  const [pay] = await tx`insert into public.payments (invoice_id, on_date, received)
    values (${inv.id}, current_date, 1) returning id`;
  const r = await as(tx, WHO.acc,
    `insert into public.receipts (no, invoice_id, payment_id, on_date, total)
     values ('${MINE}', '${inv.id}', '${pay.id}', current_date, 1) returning no`);
  check("ใบเสร็จได้เลขจากระบบ", r.error ?? r[0].no !== MINE, true);

  /* ── เหตุการณ์จริง: จองเลขดีลถัดไปแล้ว คนอื่นยังปิดการขายได้ ──
     ดีลสร้างเองไม่ได้แล้ว (รอบที่ 303) จึงจองผ่านใบสั่งงานซึ่งยังเพิ่มได้ตรง */
  const next = (no) => no.replace(/\d+$/, (n) => String(Number(n) + 1).padStart(n.length, "0"));
  await as(tx, WHO.sales,
    `insert into public.job_orders (no, deal_id, item) values ('${next(jobNo)}', '${deal.id}', 'จอง')`);
  const other = await newQuotation(tx);
  check("จองเลขใบสั่งงานถัดไปแล้ว ยังตอบรับใบเสนอราคาได้", (await accept(tx, other.no)).ok, true);

  /* ── งานดูแลระบบ (กู้คืน/ย้ายข้อมูล) ยังกำหนดเลขเองได้ ── */
  const [kept] = await tx`insert into public.job_orders (no, deal_id, item) values ('JO-RESTORED', ${deal.id}, 'x') returning no`;
  check("การกู้คืนข้อมูลยังเก็บเลขเดิมได้", kept.no, "JO-RESTORED");
});

await sql.end();
finish("จองเลขเอกสารล่วงหน้าไม่ได้");
