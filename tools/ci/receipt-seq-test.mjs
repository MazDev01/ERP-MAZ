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
 * เทสต์นี้อ่านซอร์สจริงและรันสโตร์บัญชีโหมดในเครื่อง ไม่ต้องมีฐานข้อมูล
 */
import { readFileSync } from "node:fs";
import { loadApp } from "./lib-fake-supabase.mjs";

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

/* ── ข้อ 6: โหมดข้อมูลในเครื่อง รับเงินงวด 2 ต้องไม่ไปทับงวด 1 (รอบที่ 303 · #32) ── */
const local = loadApp({ backend: false });
const book = await local.load("lib/acc-store.ts");
book.openDealForBilling({
  no: "DL-T303", cus: "ลูกค้าทดสอบ", quo: "MAZ69-120303", quoDate: "2026-12-01",
  base: 100000, vat: true, wht: 3000, whtPct: 3, net: 104000, scope: "ทดสอบ", plan: [],
});
await book.savePlan("DL-T303", [
  { seq: 1, pct: 50, amount: 52000, due: "" },
  { seq: 2, pct: 50, amount: 52000, due: "" },
]);
const bill = (seq) => book.accSnapshot().invoices.find((v) => v.deal === "DL-T303" && v.seq === seq);
await book.issueInvoice("DL-T303", 1, "2026-12-31");
const invNo = bill(1).no;
await book.issueReceipt(invNo, 1, "2026-12-02", 52000, 1500);
await book.issueInvoice("DL-T303", 2, "2026-12-31");
check("ภาษีหัก ณ ที่จ่ายตั้งต้นของงวด 2 มาจากใบแจ้งหนี้งวด 2",
  book.receiptsOf(book.accSnapshot(), invNo, 2).length === 0 ? bill(2).wht : 0, 1500);
await book.issueReceipt(invNo, 2, "2026-12-03", 20000, 0);
check("งวด 1 ยังจ่ายครบอยู่หลังรับเงินงวด 2", `${bill(1).outstanding}/${bill(1).status}`, "0/paid");
check("งวด 2 ค้างเฉพาะส่วนของตัวเอง", `${bill(2).outstanding}/${bill(2).status}`, "33500/partial");
check("รายการรับชำระของงวด 1 ไม่หาย", book.paymentOf(book.accSnapshot(), invNo, 1)?.received ?? "หาย", 52000);

/* ── ข้อ 7: เปิดโปรเจคต้องผูกใบแจ้งหนี้งวดแรก ──
   หน้าเว็บไม่ค้นใบเองแล้ว (รอบที่ 304 · #41) ฐานข้อมูลหยิบใบจากงานในกล่องซึ่งเป็นงวด 1 เสมอ
   ผลจริงตรวจใน project-gate-test.mjs */
const live = loadApp();
const pm = await live.load("lib/supabase/pm.ts");
await pm.sbCreateProject({
  project: { pj: "PJ-T303", bill: invNo, deal: "DL-T303", phases: [] }, tasks: [], firstAct: {},
});
check("หน้าเว็บไม่ค้นใบแจ้งหนี้ด้วยเลขเอง", live.calls.filter((c) => c.table === "invoices").length, 0);
check("เปิดโปรเจคผ่านฟังก์ชันของฐานข้อมูล", live.rpcs("pm_project_create").length, 1);

console.log(failed === 0 ? "\nใบเสร็จค้นด้วยเลข + งวดครบทุกจุด" : `\nไม่ผ่าน ${failed} ข้อ`);
process.exit(failed === 0 ? 0 : 1);
