#!/usr/bin/env node
/*
 * ฝ่ายขายแก้ดีล/ใบเสนอราคาตรงผ่าน API ไม่ได้ (รอบที่ 303 · #31)
 *
 *   node tools/ci/deal-lock-test.mjs --url <ที่อยู่ฐานข้อมูลทดสอบ>
 *
 * ของเดิมฝ่ายขายยกเลิก/ชุบดีลเอง เปลี่ยนคนขาย (ค่าคอมย้ายตาม) สร้างดีลเอง
 * และเปิดใบเสนอราคาที่ตอบรับแล้วกลับมาตอบรับซ้ำจนได้ดีลที่สองจากใบเดียว
 */
import { loadApp } from "./lib-fake-supabase.mjs";
import {
  accept, as, check, connect, EMP, finish, newDeal, newQuotation, outcome, reply, rolledBack, WHO,
} from "./lib-sales-scene.mjs";

const sql = connect();

await rolledBack(sql, async (tx) => {
  const deal = await newDeal(tx);
  const quo = deal.quo;
  const sales = (stmt) => as(tx, WHO.sales, stmt);
  const setDeal = async (set) => outcome(await sales(`update public.deals set ${set} where id = '${deal.id}'`));
  const setQuo = async (set, id = quo.id) => outcome(await sales(`update public.quotations set ${set} where id = '${id}'`));

  /* ── ดีล: สถานะ คนขาย ลูกค้า ที่มา ── */
  check("ยกเลิกดีลด้วยการเขียนสถานะตรง", await setDeal("status = 'ยกเลิก', cancel_why = 'x'"), "ถูกกัน");
  check("เปลี่ยนคนขาย (รหัส)", await setDeal(`seller_id = '${EMP(1)}'`), "ถูกกัน");
  check("เปลี่ยนคนขาย (ชื่อ)", await setDeal("seller = 'คนอื่น'"), "ถูกกัน");
  check("ถอดใบเสนอราคาออกจากดีล", await setDeal("quotation_id = null"), "ถูกกัน");
  const other = await newQuotation(tx);
  check("ย้ายดีลไปลูกค้ารายอื่น", await setDeal(`customer_id = '${other.customerId}'`), "ถูกกัน");
  check("ย้ายเดือนที่ปิดการขาย (เดือนของค่าคอม)", await setDeal("closed_at = current_date - 60"), "ถูกกัน");
  check("ฝ่ายขายยังบันทึกเลข PO ของลูกค้าได้", await setDeal("po_ref = 'PO-1'"), "ทำได้");

  /* ── สร้างดีลเอง ── */
  check("สร้างดีลเองจากใบเสนอราคาที่ยังเปิดอยู่", outcome(await sales(
    `insert into public.deals (no, customer_id, quotation_id, total) values ('', '${other.customerId}', '${other.id}', 1)`)), "ถูกกัน");
  check("ใบนั้นยังตอบรับตามปกติได้", (await accept(tx, other.no)).ok, true);

  /* ── ใบเสนอราคาที่ตอบรับแล้ว ── */
  check("เปิดใบที่ตอบรับแล้วกลับเป็นส่งแล้ว", await setQuo("status = 'ส่งแล้ว'"), "ถูกกัน");
  check("ตอบรับใบเดิมซ้ำ", (await accept(tx, quo.no)).ok, false);
  check("ใบเดียวมีดีลเดียว",
    (await tx`select count(*)::int n from public.deals where quotation_id = ${quo.id}`)[0].n, 1);
  check("ออกใบใหม่แทนใบที่ตอบรับแล้ว ยังจดว่าแทนด้วยใบไหนได้", await setQuo(`replaced_by = '${other.no}'`), "ทำได้");
  check("ใบแทนที่จดแล้วแก้ไม่ได้", await setQuo("replaced_by = null"), "ถูกกัน");

  /* ── ฟิลด์ที่เหลือหลังออกใบ ── */
  const open = await newQuotation(tx);
  for (const [name, set] of [
    ["ยืดวันหมดอายุ", "valid_until = valid_until + 365"],
    ["เปลี่ยนประเภทผู้ซื้อ", "buyer_type = 'individual'"],
    ["เปลี่ยนคนขายบนใบ", `seller_id = '${EMP(1)}'`],
    ["เปลี่ยนวันที่ส่ง", "sent_at = now() + interval '1 day'"],
    ["ตั้งว่าตอบรับเองโดยไม่ผ่านการตอบรับ", "status = 'ตอบรับ'"],
    ["จดใบแทนโดยใบยังเปิดอยู่", "replaced_by = 'MAZ-X'"],
  ]) check(name, await setQuo(set, open.id), "ถูกกัน");

  check("ลูกค้าปฏิเสธ ยังบันทึกได้",
    await setQuo("status = 'ปฏิเสธ', rejected_at = now(), reject_reason = 'แพง'", open.id), "ทำได้");
  check("ใบที่ปฏิเสธแล้วเปิดกลับไม่ได้", await setQuo("status = 'ส่งแล้ว'", open.id), "ถูกกัน");
  check("ออกใบใหม่แทนใบที่ปฏิเสธ ยังทำได้",
    await setQuo(`status = 'แทนที่แล้ว', replaced_by = '${other.no}'`, open.id), "ทำได้");

  /* ── ตอบรับใบที่หมดอายุ / ถูกแทนแล้ว ── */
  const old = await newQuotation(tx, { issued: "current_date - 40" });
  /* ใบเก่าที่ไม่มีเวลาส่ง ใช้วันยืนราคาบนใบ */
  await tx`update public.quotations set sent_at = null where id = ${old.id}`;
  check("ตอบรับใบที่หมดอายุแล้ว", (await accept(tx, old.no)).reason, "expired");

  const swapped = await newQuotation(tx);
  await tx`update public.quotations set replaced_by = 'MAZ-NEW' where id = ${swapped.id}`;
  check("ตอบรับใบที่ถูกออกใบใหม่แทนแล้ว", (await accept(tx, swapped.no)).reason, "replaced");

  /* ── ยกเลิกผ่านทางที่ถูก และห้ามชุบกลับ ── */
  check("ยกเลิกดีลผ่าน cancel_deal ยังได้",
    reply(await sales(`select public.cancel_deal('${deal.no}', 'ลูกค้าชะลอ', 'ฝ่ายขาย') r`)).ok, true);
  check("ชุบดีลที่ยกเลิกกลับมา", await setDeal("status = 'ปิดการขาย'"), "ถูกกัน");
  check("เขียนทับเหตุผลที่ยกเลิก", await setDeal("cancel_why = 'อย่างอื่น'"), "ถูกกัน");
});

/* ── หน้าเว็บ: ออกใบใหม่แทนใบที่ตอบรับแล้ว ต้องไม่ส่งสถานะไปทับใบที่ตอบรับ ── */
const app = loadApp();
const crm = await app.load("lib/supabase/crm.ts");
await crm.sbAddQuotation({
  customerCode: "C", issuer: "MAZ", prefixKey: "quotationMaz", prefix: "MAZ", buyer: "juristic", service: "website",
  issued: "2026-12-01", validDays: 30, validUntil: "2026-12-31", amount: 1, discount: 0, wht: false,
  body: "", terms: "", replaces: "OLD-1",
});
const marks = app.writes("quotations").filter((c) => c.ops.some(([op]) => op === "update"));
const patch = (c) => c.ops.find(([op]) => op === "update")[1];
const filtered = (c, op) => c.ops.some(([o, col, v]) => o === op && col === "status" && v === "ตอบรับ");
check("จดใบแทนให้ใบเดิมทุกสถานะ",
  marks.some((c) => patch(c).replaced_by && !("status" in patch(c))), true);
check("เปลี่ยนสถานะเฉพาะใบที่ยังไม่ตอบรับ",
  marks.filter((c) => "status" in patch(c)).every((c) => filtered(c, "neq")), true);

await sql.end();
finish("ดีลและใบเสนอราคาแก้ตรงไม่ได้");
