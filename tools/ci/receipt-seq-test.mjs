#!/usr/bin/env node
/*
 * ใบเสร็จต้องค้นด้วย "เลขใบแจ้งหนี้ + งวด" (รอบที่ 300)
 *
 *   node tools/ci/receipt-seq-test.mjs
 *
 * ทุกงวดของดีลใช้เลขใบแจ้งหนี้เดียวกัน (รอบที่ 117)
 * ถ้าค้นใบเสร็จด้วยเลขอย่างเดียว งวดที่ 2 จะถูกตีว่า "ไม่ใช่ใบเสร็จใบแรก"
 * ค่าตั้งต้นของภาษีหัก ณ ที่จ่ายจึงเป็น 0 กดยืนยันตามค่าตั้งต้นแล้วบันทึกเงินเกิน
 *
 * เทสต์นี้อ่านซอร์สจริง ไม่ต้องมีฐานข้อมูล
 */
import { readFileSync } from "node:fs";

let failed = 0;
const check = (name, got, want) => {
  const ok = String(got) === String(want);
  if (!ok) failed += 1;
  console.log(`${ok ? "ผ่าน  " : "ไม่ผ่าน"} ${name.padEnd(58)} ได้ ${String(got).padStart(6)}  ต้องได้ ${want}`);
};
const read = (p) => readFileSync(new URL("../../" + p, import.meta.url), "utf8");

const store = read("src/lib/acc-store.ts");

/* ── ข้อ 1: ตัวค้นทั้งสามต้องรับงวด ── */
for (const fn of ["paymentOf", "receiptOf", "receiptsOf"]) {
  const m = store.match(new RegExp(`export function ${fn}\\(([^)]*)\\)`));
  check(`${fn} รับงวดด้วย`, /seq:\s*number/.test(m?.[1] ?? ""), true);
}

/* ── ข้อ 2: ตัวค้นต้องเทียบงวดในตัวจริง ไม่ใช่รับมาแล้วทิ้ง ── */
for (const [fn, field] of [["paymentOf", "p"], ["receiptOf", "r"], ["receiptsOf", "r"]]) {
  const body = store.slice(store.indexOf(`export function ${fn}(`));
  const one = body.slice(0, body.indexOf("\n}"));
  check(`${fn} เทียบงวดจริง`, new RegExp(`${field}\\.seq === seq`).test(one), true);
}

/* ── ข้อ 3: ไม่มีที่ไหนเรียกด้วยสองอาร์กิวเมนต์อีก ── */
const FILES = [
  "src/lib/acc-store.ts",
  "src/components/acc-billing-page.tsx",
  "src/components/acc-receipts-page.tsx",
];
let two = [];
for (const f of FILES) {
  const src = read(f);
  for (const fn of ["paymentOf", "receiptOf", "receiptsOf"]) {
    const re = new RegExp(`(?<!function )\\b${fn}\\(([^()]*)\\)`, "g");
    for (const m of src.matchAll(re)) {
      const args = m[1].split(",").map((x) => x.trim()).filter(Boolean);
      if (args.length < 3) two.push(`${f}: ${m[0]}`);
    }
  }
}
check("ไม่มีที่ไหนค้นใบเสร็จด้วยเลขอย่างเดียว", two.length === 0 ? 0 : two.join(" · "), 0);

/* ── ข้อ 4: ข้อสมมติยังจริง — ทุกงวดของดีลใช้เลขใบแจ้งหนี้เดียวกัน ── */
check("เลขใบแจ้งหนี้ยังมาจากเลขใบเสนอราคาของดีล",
  /no:\s*deal\.quo[\s\S]{0,120}invoiceDocNoOf\(deal\.quo\)/.test(store), true);

/* ── ข้อ 5: ฝั่งฐานข้อมูลผูกใบเสร็จกับแถวใบแจ้งหนี้ของงวดนั้น ── */
const acc = read("src/lib/supabase/acc.ts");
check("sbIssueReceipt หาแถวใบแจ้งหนี้ด้วยเลข + งวด",
  /invoiceIdOf\(input\.invoiceNo,\s*input\.seq\)/.test(acc), true);

console.log(failed === 0 ? "\nใบเสร็จค้นด้วยเลข + งวดครบทุกจุด" : `\nไม่ผ่าน ${failed} ข้อ`);
process.exit(failed === 0 ? 0 : 1);
