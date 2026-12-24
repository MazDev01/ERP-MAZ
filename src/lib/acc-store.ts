"use client";

/*
 * งานบัญชีทั้งสายอยู่ในสโตร์เดียว เพราะเอกสารอ้างกันเป็นทอด ๆ
 * ดีล → งวดชำระ → ใบแจ้งหนี้ → ใบเสร็จ (ออกใบเสร็จ = รับชำระ ไม่มีขั้นบันทึกรับเงินแยก)
 * ถ้าแยกสโตร์จะเกิดสถานะที่ขัดกันเอง เช่น มีใบเสร็จทั้งที่ยังไม่มีใบแจ้งหนี้
 */

import { settings } from "./system-settings";
import { useSyncExternalStore } from "react";
import {
  ACC_DEALS,
  ACC_INVOICES,
  ACC_PAYMENTS,
  ACC_RECEIPTS,
  ACC_WHT,
  invoiceAmounts,
  ISSUER_VAT,
  type AccDeal,
  type Collection,
  type Installment,
  type Invoice,
  type Payment,
  type Receipt,
  type WhtRow,
} from "./acc-data";
import {
  bkkNow,
  invoiceDocNoOf,
  quotationDocNo,
  receiptDocNo,
  round2,
  toIsoDate,
  todayIso,
} from "./format";
import { createPersistedStore } from "./persisted-store";
import { hasBackend } from "./supabase/env";
import {
  EMPTY_BILLING,
  fetchAccBilling,
  sbNoteCancelledInvoices,
  sbIssueInvoice,
  sbIssueReceipt,
  sbRecordPayment,
  sbLogCollection,
  sbMarkDealsSeen,
  sbMarkCert,
  sbRemoveWht,
  sbSavePlan,
  sbIssueWht,
  sbSaveWht,
  ACC_REASON,
  type AccBilling,
} from "./supabase/acc";

/** ผลของการเขียนเอกสารการเงิน — หน้าจอต้องบอกผู้ใช้เสมอเมื่อไม่สำเร็จ */
export type AccResult = { ok: true } | { ok: false; message: string };

/* ข้อความจากฐานข้อมูลที่ไม่ได้อยู่ในตารางแปลเดิม — เติมของด่านวันที่เอกสาร (รอบที่ 194) */
function accWhy(reason: string) {
  if (ACC_REASON[reason]) return ACC_REASON[reason];
  if (/invoices_due_fit/.test(reason)) return "วันครบกำหนดชำระต้องไม่อยู่ก่อนวันที่ออกใบแจ้งหนี้";
  if (/installment_over_deal/.test(reason)) return "ยอดงวดมากกว่ามูลค่าดีล";
  /* งวดยอด 0 หรือติดลบ — ฐานข้อมูลปฏิเสธทั้งแผน (ACC-P06) */
  if (/bad_amount/.test(reason)) return "ทุกงวดต้องมียอดมากกว่า 0 บาท";
  if (/sum_mismatch|amount_sum/.test(reason)) return "ยอดรวมทุกงวดต้องเท่ากับมูลค่าดีลพอดี";
  /* ชนดัชนีกันซ้ำของใบแจ้งหนี้ — มักเกิดเมื่อสองหน้าต่างออกงวดเดียวกันพร้อมกัน (ACC-P22) */
  if (/duplicate key|invoices_deal_id_seq|invoices_no_seq/.test(reason))
    return "งวดนี้ออกใบแจ้งหนี้ไปแล้ว — โหลดหน้าใหม่แล้วตรวจอีกครั้ง";
  return reason || "บันทึกไม่สำเร็จ";
}

export type AccState = {
  deals: AccDeal[];
  invoices: Invoice[];
  payments: Payment[];
  receipts: Receipt[];
  wht: WhtRow[];
};

const INITIAL: AccState = {
  deals: ACC_DEALS,
  invoices: ACC_INVOICES,
  payments: ACC_PAYMENTS,
  receipts: ACC_RECEIPTS,
  wht: ACC_WHT,
};

function isAccState(value: unknown): value is AccState {
  if (typeof value !== "object" || value === null) return false;
  const s = value as Record<string, unknown>;
  return (["deals", "invoices", "payments", "receipts", "wht"] as const).every(
    (k) => Array.isArray(s[k]),
  );
}

/*
 * v4 (21 ก.ย. 2569) — ออกใบเสร็จ = รับชำระ (AC-BR-05) ข้อมูลเก่าที่รับเงินแยกไว้โดยยังไม่มีใบเสร็จใช้ต่อไม่ได้
 * v5 (23 ก.ย. 2569) — ดีลเก็บ "ยอดหักภาษี ณ ที่จ่าย" ที่ยกมาจากใบเสนอราคาแทนธงจริง/เท็จ
 *                     และใบเสร็จเก็บเงินที่รับจริงแยกจากภาษีที่ลูกค้าหักไว้
 *                     ของเก่าคนละรูปแบบ แปลงแล้วได้ตัวเลขที่เดาเอาเอง จึงเริ่มจากชุดตั้งต้นใหม่
 */
/*
 * v6 (24 ก.ย. 2569) — ใบลดหนี้ ใบเพิ่มหนี้ และการคืนเงิน
 *                     ของเก่าเก็บใบแจ้งหนี้ที่ยกเลิกไว้เฉย ๆ โดยไม่มีเอกสารกลับรายการ (ขัด AC-BR-10)
 *                     เติมย้อนหลังให้เองไม่ได้ เพราะใบลดหนี้ต้องผ่านผู้บริหารและต้องมีวันที่ออกจริง
 * v7 (24 ก.ย. 2569) — ใบเพิ่มหนี้ต้องผ่านผู้บริหารเหมือนกัน (เจ้าของระบบขยายข้อ 4)
 *                     ของเก่าเก็บใบเพิ่มหนี้ที่ออกเลขไปแล้วโดยไม่มีคนอนุมัติ ย้อนไปหาคนเซ็นไม่ได้
 * v8 (24 ก.ย. 2569) — การคืนเงินเรียงใหม่เป็น ขอ → อนุมัติ → โอน → บันทึกหลักฐาน
 *                     ของเก่าเก็บวันที่โอนไว้ตั้งแต่ตอนขอ แยกไม่ออกว่ารายการไหนโอนจริงไปแล้ว
 *                     และรายการไหนแค่กรอกวันที่ล่วงหน้าไว้ เดาแทนคนที่โอนไม่ได้
 * v9 (24 ก.ย. 2569) — เจ้าของระบบสั่งพักใบลดหนี้ ใบเพิ่มหนี้ และการคืนเงินทั้งหมด
 *                     กลับไปยกเลิกใบแจ้งหนี้ที่ยังไม่ชำระพร้อมดีลเหมือนเดิม และใบแจ้งหนี้เก็บ
 *                     ชื่อคนยกเลิกกับเวลาเพิ่มขึ้นมา · ของเก่า v6–v8 ค้างคำขอที่ไม่มีหน้าจอรับแล้ว
 *                     และใบที่รอใบลดหนี้อนุมัติยังไม่เคยถูกยกเลิกจริง เดาแทนคนยกเลิกไม่ได้
 */
/*
 * เติมวางบิลงวดแรกของโปรเจคตั้งต้นที่เพิ่มเข้าชุดตั้งต้นทีหลัง (ผู้ใช้สั่ง 5 ต.ค. 2569)
 * โปรเจคผูกกับใบแจ้งหนี้งวดแรก เครื่องที่เก็บข้อมูลบัญชีไว้ก่อนจึงต้องมีใบพวกนี้ด้วย
 * กติกา "เติมของที่หาย ไม่ทับของที่มี" — ดีลที่มีอยู่แล้ว หรือเลขที่เอกสารที่ถูกใช้ไปแล้วในเครื่อง ข้ามทั้งชุด
 */
function migrateAcc(v: AccState): AccState {
  const haveDeal = new Set(v.deals.map((d) => d.no));
  const usedInv = new Set(v.invoices.map((x) => x.no));
  const usedRcp = new Set(v.receipts.map((x) => x.no));
  const add = ACC_DEALS.filter((d) => {
    if (haveDeal.has(d.no)) return false;
    const inv = ACC_INVOICES.filter((x) => x.deal === d.no);
    const rcp = ACC_RECEIPTS.filter((x) => x.deal === d.no);
    return !inv.some((x) => usedInv.has(x.no)) && !rcp.some((x) => usedRcp.has(x.no));
  });
  if (!add.length) return v;
  const nos = new Set(add.map((d) => d.no));
  const invNos = new Set(ACC_INVOICES.filter((x) => nos.has(x.deal)).map((x) => x.no));
  return {
    ...v,
    deals: [...v.deals, ...add.map((d) => ({ ...d, accSeen: true }))],
    invoices: [...v.invoices, ...ACC_INVOICES.filter((x) => nos.has(x.deal))],
    receipts: [...v.receipts, ...ACC_RECEIPTS.filter((x) => nos.has(x.deal))],
    payments: [...v.payments, ...ACC_PAYMENTS.filter((x) => invNos.has(x.inv))],
  };
}

const store = createPersistedStore<AccState>("maz-erp.acc.v9", INITIAL, isAccState, migrateAcc);

/* ─── สายวางบิลจากฐานข้อมูล (รอบที่ 99–100) ─────────────────────────
 *
 * ต่อฐานข้อมูลแล้ว ห้ากองนี้อ่านจากฐานข้อมูลแทนเครื่อง
 * ดีลที่รอวางบิล · ใบแจ้งหนี้ · รับชำระ · ใบเสร็จ · ภาษีหัก ณ ที่จ่าย
 * ส่วนใบลดหนี้ ใบเพิ่มหนี้ และการคืนเงิน พักไว้ทั้งก้อนตั้งแต่ 24 ก.ย. 2569 จึงยังไม่ต่อ
 *
 * ระหว่างยังโหลดไม่เสร็จให้เป็นกองว่างไว้ก่อน ไม่ใช่ข้อมูลตัวอย่างในเครื่อง
 */
const live = hasBackend;
let billing: AccBilling | null = null;
let loading = false;
const watchers = new Set<() => void>();

function tell() {
  for (const fn of watchers) fn();
}

function loadBilling() {
  if (!live || loading || billing !== null) return;
  loading = true;
  void fetchAccBilling()
    .then((got) => {
      billing = got;
    })
    .catch(() => {
      billing = EMPTY_BILLING;
    })
    .finally(() => {
      loading = false;
      tell();
    });
}

/*
 * ขอข้อมูลใหม่หลังเขียน — โหลดชุดใหม่ให้เสร็จก่อนแล้วค่อยสลับ ไม่ตั้ง null ระหว่างทาง
 * ของเดิมตั้ง billing = null ทำให้ snapshot() คืนรายการว่างชั่วขณะ หน้าวางบิล/ใบเสร็จ
 * ขึ้น "ไม่มีรายการ" และหน้าเอกสารขึ้น "ไม่พบใบแจ้งหนี้นี้" ก่อนข้อมูลกลับมา
 * (รายงานปัญหา ACC-P16 · แนวเดียวกับ SAL-P08) · โหลดล้มเหลวคงข้อมูลเดิมไว้
 */
function refreshBilling() {
  if (!live) return;
  void fetchAccBilling()
    .then((got) => {
      billing = got;
    })
    .catch(() => {
      /* อ่านชุดใหม่ไม่ได้ — คงของเดิมบนจอไว้ */
    })
    .finally(() => {
      tell();
    });
}

/* useSyncExternalStore ต้องได้ snapshot ตัวเดิมเมื่อข้อมูลไม่เปลี่ยน ไม่งั้นวาดวนไม่หยุด */
let lastLocal: AccState | null = null;
let lastBilling: AccBilling | null = null;
let lastMerged: AccState | null = null;

function snapshot(): AccState {
  const local = store.get();
  if (!live) return local;
  loadBilling();
  if (lastMerged && lastLocal === local && lastBilling === billing) return lastMerged;
  lastLocal = local;
  lastBilling = billing;
  lastMerged = {
    ...local,
    deals: billing?.deals ?? [],
    invoices: billing?.invoices ?? [],
    payments: billing?.payments ?? [],
    receipts: billing?.receipts ?? [],
    wht: billing?.wht ?? [],
  };
  return lastMerged;
}

function subscribeAll(onChange: () => void) {
  const off = store.subscribe(onChange);
  watchers.add(onChange);
  return () => {
    off();
    watchers.delete(onChange);
  };
}

export function useAcc() {
  return useSyncExternalStore(subscribeAll, snapshot, store.getServer);
}

export function resetAcc() {
  store.reset();
  refreshBilling();
}

/** อ่านค่าปัจจุบันนอกคอมโพเนนต์ — ใช้ตอนส่งงานข้ามฝ่าย (ดู flow.ts) */
export function accSnapshot() {
  return snapshot();
}

/**
 * ดีลที่ฝ่ายขายเพิ่งปิดการขาย เข้ามารอวางบิล
 * ยังไม่มีงวดชำระ เพราะการแบ่งงวดเป็นหน้าที่ของบัญชี ไม่ใช่ของฝ่ายขาย
 */
export function openDealForBilling(deal: AccDeal) {
  /* ต่อฐานข้อมูลแล้วดีลที่รอวางบิลอ่านจากดีลของฝ่ายขายโดยตรง ไม่ต้องทำสำเนาไว้ฝั่งบัญชีอีก */
  if (live) {
    refreshBilling();
    return;
  }
  store.update((s) =>
    s.deals.some((d) => d.no === deal.no)
      ? s
      : { ...s, deals: [{ ...deal, accSeen: false }, ...s.deals] },
  );
}

/** ดีลใหม่ที่ฝ่ายบัญชียังไม่ได้เปิดดู — จุดแดงที่เมนูวางบิลและแท็บรอวางบิล (AC-BR-01) */
export function unseenDeals(s: AccState) {
  return s.deals.filter((d) => d.accSeen === false && !d.cancelled);
}

/** ฝ่ายบัญชีเปิดแท็บรอวางบิลแล้ว — ถือว่าเห็นดีลใหม่ทุกใบ จุดแดงหายไป */
export async function markDealsSeen() {
  if (live) {
    /* ไม่มีสิทธิ์ล้างจุดแดง (เช่น GM เปิดดูหน้า) ไม่ต้องอ่านใหม่ */
    if ((await sbMarkDealsSeen()).ok) refreshBilling();
    return;
  }
  store.update((s) =>
    s.deals.some((d) => d.accSeen === false)
      ? { ...s, deals: s.deals.map((d) => (d.accSeen === false ? { ...d, accSeen: true } : d)) }
      : s,
  );
}

// ─── ตัวช่วยที่หลายหน้าใช้ร่วมกัน ──────────────────────────────────
/** ดีลนี้รับเงินจากลูกค้าไปแล้วหรือยัง — ตัดสินว่าใครเป็นคนยกเลิกดีลได้ (ก่อนรับเงิน = ฝ่ายขาย · หลังรับเงิน = ฝ่ายบัญชี) */
/** ยอดที่ลูกค้าจ่ายมาแล้วของดีลนี้ (บาท) — ตรงกับ deal_paid() ของฐานข้อมูล (รอบที่ 140) */
export function dealPaidAmount(s: AccState, deal: string) {
  const nos = new Set(s.invoices.filter((v) => v.deal === deal).map((v) => v.no));
  return s.payments.filter((p) => nos.has(p.inv)).reduce((a, p) => a + p.received, 0);
}

export function dealPaid(s: AccState, deal: string) {
  /*
   * รับชำระแล้วคือรับเงินแล้ว — ไม่ใช่ "มีใบเสร็จ" (รอบที่ 140)
   * รอบที่ 118 เปิดให้บันทึกรับชำระโดยไม่ออกใบเสร็จ (บุคคลกับบุคคล)
   * ถ้าดูแต่ใบเสร็จ หน้าจอจะคิดว่ายังไม่รับเงินแล้วส่งฝ่ายขายไปกดยกเลิก ซึ่งฐานข้อมูลปฏิเสธ
   */
  return s.receipts.some((r) => r.deal === deal) || dealPaidAmount(s, deal) > 0;
}

/**
 * ยกเลิกดีลฝั่งบัญชี — งวดที่ยังไม่ออกบิลออกไม่ได้อีก
 *
 * ใบแจ้งหนี้ที่ยัง "ไม่ได้รับชำระ" ถูกยกเลิกไปพร้อมดีล พร้อมบันทึกว่าใครยกเลิกและเมื่อไร
 * ยอดค้างเป็นศูนย์ทันทีตรงนี้ ไม่มีขั้นรออนุมัติคั่น
 * ใบเสร็จที่ออกไปแล้วและเงินที่รับมาแล้วไม่แตะ และระบบไม่คืนเงินให้เอง (ผู้ใช้กำหนด 21 ก.ย. 2569)
 * เรียกผ่าน cancelDealFlow เท่านั้น
 */
export async function cancelDealBilling(
  deal: string,
  c: { at: string; by: string; why: string; note?: string },
) {
  if (live) {
    /* cancel_deal ยกเลิกใบแจ้งหนี้ที่ยังค้างให้ในตัวแล้ว (รอบที่ 303) เหลือแค่บันทึกเพิ่มเติม */
    if (c.note) await sbNoteCancelledInvoices(deal, c.note);
    refreshBilling();
    return;
  }
  store.update((s) => ({
    ...s,
    deals: s.deals.map((d) => (d.no === deal ? { ...d, cancelled: c } : d)),
    invoices: s.invoices.map((v) =>
      /* ใบที่รับเงินครบแล้วยอดค้างเป็นศูนย์อยู่แล้ว ไม่ต้องแตะ — ใบที่ยังค้างเท่านั้นที่ยกเลิก */
      v.deal === deal && v.status !== "cancelled" && v.outstanding > 0
        ? { ...v, status: "cancelled" as const, outstanding: 0, cancelled: c }
        : v,
    ),
  }));
}

/*
 * ใบลดหนี้ · ใบเพิ่มหนี้ · คืนเงิน — ลบออกแล้วเมื่อ 10 ธ.ค. 2569 (รอบที่ 298)
 * เจ้าของระบบสั่งพักไว้ตั้งแต่ 24 ก.ย. 2569 (เอกสารออกจากโปรแกรมบัญชีของฝ่ายบัญชีเอง)
 * แล้วไม่มีใครเรียกใช้อีกเลย · โค้ดเดิมยังอยู่ในประวัติ git ถ้าจะเปิดใช้ใหม่
 */

// ─── ยอดลูกหนี้ของใบแจ้งหนี้หนึ่งใบ ────────────────────────────────
/**
 * ยอดที่ยังต้องเก็บจากลูกค้าของใบแจ้งหนี้ใบหนึ่ง — ทุกหน้าที่พูดถึงลูกหนี้ต้องอ่านค่านี้ค่าเดียว
 *
 * คิดก่อนหักภาษี ณ ที่จ่าย (ฐาน + VAT) และขยับตามใบเสร็จ ใบลดหนี้ และใบเพิ่มหนี้ไปแล้ว
 * ห้ามหน้าไหนเอา "ยอดตามใบแจ้งหนี้" (v.total) มาแสดงเป็นยอดที่ต้องเก็บ
 * เพราะใบที่รับชำระไปบางส่วนแล้วจะโชว์ยอดเต็มค้างอยู่ทั้งที่เงินเข้ามาแล้ว (สองหน้าจะไม่ตรงกัน)
 */
export function invoiceDue(v: Invoice) {
  return Math.max(0, round2(v.outstanding));
}

/**
 * สถานะจริงของใบแจ้งหนี้ — คิดจากยอดค้างและใบเสร็จเสมอ ไม่อ่านค่าที่เก็บไว้ในเอกสาร
 *
 * ค่าที่เก็บไว้บันทึกตอนออกใบเสร็จครั้งสุดท้ายเท่านั้น คิดสดทุกครั้งแทน
 * ทุกหน้าจะได้อ่านสถานะชุดเดียวกัน ไม่ใช่ต่างคนต่างตีความค่าที่ค้างอยู่ในเอกสาร
 * เก็บไว้อ่านอย่างเดียวคือ "ยกเลิก" เพราะการยกเลิกไม่มีทางคิดย้อนจากตัวเลขได้
 */
export function invoiceStatus(s: AccState, v: Invoice): Invoice["status"] {
  if (v.status === "cancelled") return "cancelled";
  if (invoiceDue(v) > 0) return receiptsOf(s, v.no, v.seq).length > 0 ? "partial" : "pending";
  return "paid";
}

export function invoiceOf(s: AccState, deal: string, seq: number) {
  return s.invoices.find((v) => v.deal === deal && v.seq === seq) ?? null;
}

/**
 * ผู้ออกเอกสารของดีลนี้จด VAT ไหม — ตัดสินว่าใบเสร็จเป็น "ใบกำกับภาษี" หรือ "ใบเสร็จรับเงิน" ธรรมดา
 * ค่ามาจากผู้ออกใบเสนอราคา (AccDeal.vat) ไม่ใช่ค่าคงที่ ISSUER_VAT (รายงานปัญหา ACC-P02)
 * หาดีลไม่เจอค่อยตกไปใช้ค่าตั้งต้นเดิม
 */
export function dealVat(s: AccState, dealNo: string): boolean {
  const d = s.deals.find((x) => x.no === dealNo);
  return d ? d.vat : ISSUER_VAT;
}

/**
 * ดีลที่ยัง "รอวางบิล" — ยังไม่ถูกยกเลิก และยังแบ่งงวดไม่ครบ หรือมีงวดที่ยังออกใบแจ้งหนี้ไม่ได้
 * ชุดเดียวกับแท็บ "รอวางบิล" ของหน้าวางบิล (หน้าหลักมือถือเคยนับแค่ดีลที่ยังไม่แบ่งงวด ACC-P20)
 */
export function pendingBillDeals(s: AccState): AccDeal[] {
  return s.deals.filter(
    (d) =>
      !d.cancelled &&
      (d.plan.length === 0 || d.plan.some((p) => seqStatus(s, d.no, p.seq) === "pending")),
  );
}

/**
 * เงินที่รับชำระมาแล้ว — นับจากการรับเงินทุกแบบ รวม "รับชำระ (ไม่ออกใบเสร็จ)" ที่ไม่มีใบเสร็จ (ACC-P20)
 * ระบุเดือน (YYYY-MM) เพื่อนับเฉพาะเดือนนั้น ไม่ระบุ = ทั้งหมด
 */
export function collected(s: AccState, monthPrefix?: string): number {
  return s.payments
    .filter((p) => !monthPrefix || p.date.startsWith(monthPrefix))
    .reduce((a, p) => a + p.received, 0);
}

/* "รับชำระแล้ว" แบบรวมภาษีหัก ณ ที่จ่าย (received + wht) — ให้ตรงกับการ์ดแดชบอร์ดผู้บริหาร
   ที่ใช้ received + wht ไม่งั้นหน้าหลักมือถือกับแดชบอร์ดโชว์ยอดชื่อเดียวกันไม่เท่ากัน (รายงานปัญหา EXE-P09) */
export function collectedGross(s: AccState, monthPrefix?: string): number {
  return s.payments
    .filter((p) => !monthPrefix || p.date.startsWith(monthPrefix))
    .reduce((a, p) => a + p.received + p.wht, 0);
}

/** สถานะของงวด — คิดจากใบแจ้งหนี้ ใบเสร็จ และการรับเงินเสมอ ไม่เก็บซ้ำในตัวงวด */
export function seqStatus(s: AccState, deal: string, seq: number) {
  const v = invoiceOf(s, deal, seq);
  if (!v) return "pending" as const;
  /*
   * ปิดงวดเมื่อรับเงินครบ (ยอดค้างเป็นศูนย์) และมีการรับเงินจริง — ไม่ว่าจะออกใบเสร็จ
   * หรือรับแบบ "รับชำระ (ไม่ออกใบเสร็จ)" สำหรับงานบุคคลกับบุคคล (รอบที่ 123 ฐานข้อมูล
   * ยอมให้งวดถัดไปอยู่แล้ว · หน้าจอเดิมบังคับต้องมีใบเสร็จ งวดที่รับเงินสดจึงค้างถาวร ACC-P01)
   * ชำระบางส่วน (ยอดค้าง > 0) หรือใบที่ถูกยกเลิกยังไม่ถือว่าปิดงวด
   */
  const paid = invoiceStatus(s, v) === "paid"
    && (receiptsOf(s, v.no, v.seq).length > 0 || paymentOf(s, v.no, v.seq) !== null);
  return paid ? ("paid" as const) : ("invoiced" as const);
}

/**
 * ออกใบแจ้งหนี้งวดถัดไปได้ก็ต่อเมื่องวดก่อนหน้าออกใบเสร็จแล้ว (AC-BR-04)
 * กันไม่ให้ทวงพร้อมกันหลายงวดจนลูกค้าสับสนว่าต้องจ่ายใบไหนก่อน
 */
export function canBill(s: AccState, deal: AccDeal, index: number) {
  /* ดีลที่ยกเลิกแล้วออกใบแจ้งหนี้งวดต่อไม่ได้ */
  if (deal.cancelled) return false;
  if (seqStatus(s, deal.no, deal.plan[index].seq) !== "pending") return false;
  return deal.plan.slice(0, index).every((p) => seqStatus(s, deal.no, p.seq) === "paid");
}

/** งวดนี้ออกใบแจ้งหนี้ไปแล้ว (ไม่นับใบที่ยกเลิก) — แก้หรือลบในหน้าแบ่งงวดไม่ได้ (AC-BR-03) */
export function seqLocked(s: AccState, deal: string, seq: number) {
  return s.invoices.some((v) => v.deal === deal && v.seq === seq && v.status !== "cancelled");
}

/**
 * ใบแจ้งหนี้ที่รอออกใบเสร็จ — ยังไม่ถูกยกเลิกและยังรับเงินไม่ครบ (ชำระบางส่วนยังต้องตามเก็บส่วนที่เหลือ)
 * เงื่อนไขชุดเดียวกับที่หน้าวางบิลและกระดิ่งใช้ ทุกที่จึงได้ยอดลูกหนี้ตรงกัน
 */
export function awaitingReceipt(s: AccState) {
  return s.invoices.filter((v) => invoiceStatus(s, v) !== "cancelled" && invoiceDue(v) > 0);
}

/*
 * ทุกงวดของดีลใช้เลขใบแจ้งหนี้เดียวกัน (รอบที่ 117) จึงต้องค้นด้วยเลข + งวดเสมอ
 * ค้นด้วยเลขอย่างเดียวจะเจอใบเสร็จของงวดก่อน แล้วงวดนี้กลายเป็น "ไม่ใช่ใบแรก"
 * ผลคือค่าตั้งต้นของภาษีหัก ณ ที่จ่ายเป็น 0 ถ้ากดยืนยันตามค่าตั้งต้นจะบันทึกเงินเกิน (รอบที่ 300)
 */
export function paymentOf(s: AccState, invoiceNo: string, seq: number) {
  return s.payments.find((p) => p.inv === invoiceNo && p.seq === seq) ?? null;
}

export function receiptOf(s: AccState, invoiceNo: string, seq: number) {
  return s.receipts.find((r) => r.inv === invoiceNo && r.seq === seq) ?? null;
}

/** ใบเสร็จทุกใบของใบแจ้งหนี้หนึ่งงวด — งวดที่ลูกค้าทยอยจ่ายมีได้หลายใบ */
export function receiptsOf(s: AccState, invoiceNo: string, seq: number) {
  return s.receipts.filter((r) => r.inv === invoiceNo && r.seq === seq);
}

// ─── การกระทำ ────────────────────────────────────────────────────
/**
 * ตั้งหรือแก้งวดชำระของดีล — ยอดรวมทุกงวดต้องเท่ากับยอดดีลพอดี (AC-BR-03)
 * งวดที่ออกใบแจ้งหนี้แล้วคงค่าเดิมเสมอ ไม่ว่าหน้าจอส่งอะไรมา เพราะเอกสารออกเลขไปแล้ว
 */
/*
 * คืนผลให้หน้าจอเสมอแบบ issueInvoice (ACC-P06)
 * เดิมคืน void กด "บันทึกงวด" แล้วถ้าฐานข้อมูลปฏิเสธ (เช่นมีงวดยอด 0) กล่องปิดไปเฉย ๆ
 * สิ่งที่แก้งวดอื่นในครั้งเดียวกันหายโดยไม่มีใครรู้
 */
export async function savePlan(dealNo: string, plan: Installment[]): Promise<AccResult> {
  if (live) {
    const res = await sbSavePlan(dealNo, plan);
    refreshBilling();
    return res.ok ? { ok: true } : { ok: false, message: accWhy(res.reason) };
  }
  let ok = true;
  store.update((s) => {
    const deal = s.deals.find((d) => d.no === dealNo);
    if (!deal) {
      ok = false;
      return s;
    }
    const locked = deal.plan.filter((p) => seqLocked(s, dealNo, p.seq));
    const next = [
      ...locked,
      ...plan.filter((p) => !locked.some((l) => l.seq === p.seq)),
    ]
      .sort((a, b) => a.seq - b.seq)
      .map((p, i) => ({ ...p, seq: i + 1 }));
    /* ถ้าลำดับงวดที่ล็อกขยับ แปลว่าหน้าจอส่งมาผิด — ไม่บันทึก */
    if (locked.some((l) => next[l.seq - 1]?.amount !== l.amount)) {
      ok = false;
      return s;
    }
    /* งวดยอด 0 หรือติดลบ — เหมือนด่าน bad_amount ของฐานข้อมูล */
    if (next.some((p) => p.amount <= 0)) {
      ok = false;
      return s;
    }
    return { ...s, deals: s.deals.map((d) => (d.no === dealNo ? { ...d, plan: next } : d)) };
  });
  return ok ? { ok: true } : { ok: false, message: "ทุกงวดต้องมียอดมากกว่า 0 บาท และยอดรวมเท่ามูลค่าดีล" };
}

/**
 * ออกใบแจ้งหนี้ของงวดหนึ่ง
 *
 * เลขที่รูปแบบ INV + ปี ค.ศ. สองหลัก + ขีด + เดือนสองหลัก + ลำดับสี่หลัก
 * ยอดที่ต้องชำระ = ยอดงวดพอดี ไม่คิด VAT หรือหัก ณ ที่จ่ายซ้ำ (AC-BR-02)
 */
/*
 * ออกใบแจ้งหนี้ — คืนผลให้หน้าจอเสมอ (รอบที่ 194)
 * เดิมคืน void ฐานข้อมูลปฏิเสธแล้วกล่องปิดไปเฉย ๆ คนออกบิลนึกว่าออกแล้ว แต่ไม่มีใบ
 */
export async function issueInvoice(dealNo: string, seq: number, due: string): Promise<AccResult> {
  if (live) {
    const s = snapshot();
    const deal = s.deals.find((d) => d.no === dealNo);
    const item = deal?.plan.find((p) => p.seq === seq);
    if (!deal || !item || !canBill(s, deal, deal.plan.indexOf(item))) {
      return { ok: false, message: "งวดนี้ยังออกใบแจ้งหนี้ไม่ได้ — ต้องออกเรียงงวดและดีลต้องยังไม่ถูกยกเลิก" };
    }
    const money = invoiceAmounts(deal, item.amount);
    const res = await sbIssueInvoice({
      dealNo,
      seq,
      issue: toIsoDate(bkkNow()),
      due,
      base: money.base,
      vat: money.vat,
      wht: money.wht,
      total: money.total,
    });
    refreshBilling();
    return res.ok ? { ok: true } : { ok: false, message: accWhy(res.reason) };
  }
  let done = false;
  store.update((s) => {
    const deal = s.deals.find((d) => d.no === dealNo);
    const item = deal?.plan.find((p) => p.seq === seq);
    if (!deal || !item || !canBill(s, deal, deal.plan.indexOf(item))) return s;
    done = true;

    const money = invoiceAmounts(deal, item.amount);
    const today = bkkNow();
    const invoice: Invoice = {
      /* เลขใบแจ้งหนี้ = เลขใบเสนอราคาของดีล เปลี่ยนตัวอักษรหน้าเป็น INV (รอบที่ 117)
         ทุกงวดของดีลใช้เลขเดียวกัน · ดีลที่ไม่มีใบเสนอราคาออกเลขของเดือนนั้นให้ใหม่ */
      no: deal.quo
        ? invoiceDocNoOf(deal.quo)
        : invoiceDocNoOf(quotationDocNo(settings().docs.quotationMaz, s.invoices.map((v) => v.no))),
      deal: deal.no,
      cus: deal.cus,
      seq,
      issue: toIsoDate(today),
      due,
      base: money.base,
      vat: money.vat,
      wht: money.wht,
      total: money.total,
      /* ยอดคงเหลือคิดก่อนหักภาษี ณ ที่จ่าย — ภาษีที่ลูกค้าหักไว้ถือว่าชำระแล้ว */
      outstanding: round2(money.base + money.vat),
      status: "pending",
      col: [],
    };
    return {
      ...s,
      invoices: [...s.invoices, invoice],
      deals: s.deals.map((d) =>
        d.no === dealNo
          ? { ...d, plan: d.plan.map((p) => (p.seq === seq ? { ...p, due } : p)) }
          : d,
      ),
    };
  });
  return done ? { ok: true } : { ok: false, message: "งวดนี้ยังออกใบแจ้งหนี้ไม่ได้" };
}

export async function logCollection(invoiceNo: string, seq: number, entry: Collection) {
  if (live) {
    await sbLogCollection(invoiceNo, seq, entry);
    refreshBilling();
    return;
  }
  store.update((s) => ({
    ...s,
    invoices: s.invoices.map((v) =>
      v.no === invoiceNo && v.seq === seq ? { ...v, col: [...v.col, entry] } : v,
    ),
  }));
}

/**
 * ออกใบเสร็จ = บันทึกว่าลูกค้าชำระงวดนั้นแล้ว (AC-BR-05)
 *
 * ใบเสร็จออกตาม "เงินที่ได้รับจริง" กับ "ภาษีที่ลูกค้าหักไว้" ที่ฝ่ายบัญชีกรอก ไม่ใช่ยอดเต็มของงวดเสมอไป
 * รับไม่ครบมูลค่างวด ใบแจ้งหนี้เป็นชำระบางส่วนและยังอยู่ในรายการรอออกใบเสร็จ ไว้ออกใบที่สองเมื่อได้เงินส่วนที่เหลือ
 * งานเข้าคิว PM เมื่องวดแรกชำระครบ — หน้าจอต้องเรียกผ่าน issueReceiptFlow ใน flow.ts
 * คืนเลขที่ใบเสร็จ หรือค่าว่างถ้าออกไม่ได้
 */
/**
 * บันทึกรับชำระโดยไม่ออกใบเสร็จ (รอบที่ 118 · งานบุคคลกับบุคคล)
 *
 * บัญชีบันทึกรายได้ในตารางภายในเอง ระบบจึงต้องรับเงินได้โดยไม่ออกเอกสารภาษี
 * คืน true เมื่อบันทึกสำเร็จ — เรียกผ่าน recordPaymentFlow (flow.ts) เพื่อให้งานเข้าคิว PM ต่อ
 */
export async function recordPayment(invoiceNo: string, seq: number, date: string, received: number, wht: number) {
  const s = snapshot();
  /* เลขที่ซ้ำกันทุกงวด (รอบที่ 117) — ต้องจับคู่ด้วยงวดด้วย ไม่งั้นได้งวดแรกที่จ่ายแล้ว */
  const v = s.invoices.find((x) => x.no === invoiceNo && x.seq === seq);
  if (!v || !date || v.status === "cancelled" || v.outstanding <= 0) return false;
  const got = round2(received);
  const tax = round2(wht);
  if (got <= 0 || tax < 0 || round2(got + tax) > v.outstanding) return false;
  const left = round2(v.outstanding - round2(got + tax));

  if (live) {
    const res = await sbRecordPayment({ invoiceNo, seq, date, received: got, wht: tax });
    refreshBilling();
    return res.ok;
  }
  store.update((st) => ({
    ...st,
    invoices: st.invoices.map((x) =>
      x.no === invoiceNo && x.seq === seq
        ? { ...x, outstanding: left, status: left > 0 ? "partial" : "paid" }
        : x,
    ),
    payments: [
      ...st.payments,
      { inv: invoiceNo, seq, date, received: got, wht: tax, certReceived: tax <= 0 },
    ],
  }));
  return true;
}

export async function issueReceipt(invoiceNo: string, seq: number, date: string, received: number, wht: number) {
  if (live) {
    const s = snapshot();
    const v = s.invoices.find((x) => x.no === invoiceNo && x.seq === seq);
    if (!v || !date || v.status === "cancelled" || v.outstanding <= 0) return "";
    const got = round2(received);
    const tax = round2(wht);
    /* ใบเสร็จที่ไม่มีเงินเข้าเลย หรือรับเกินมูลค่างวด ไม่ใช่ใบเสร็จที่ถูกต้อง */
    if (got <= 0 || tax < 0 || round2(got + tax) > v.outstanding) return "";
    /* แยกฐานภาษีกับ VAT ของยอดที่รับครั้งนี้ตามสัดส่วนของใบแจ้งหนี้ — สูตรเดียวกับของเดิม */
    const paid = round2(got + tax);
    const gross = round2(v.base + v.vat);
    const base = gross ? round2((v.base * paid) / gross) : paid;
    const res = await sbIssueReceipt({
      invoiceNo,
      seq,
      date,
      received: got,
      wht: tax,
      base,
      vatAmount: round2(paid - base),
      /* หักภาษีไว้ = ยังไม่ได้หนังสือรับรอง จนกว่าลูกค้าจะส่งมา */
      certReceived: tax <= 0,
      /* ใบกำกับภาษีเฉพาะเมื่อผู้ออกเอกสารของดีลจด VAT ไม่ใช่ทุกใบ (ACC-P02) */
      vatDoc: dealVat(s, v.deal),
    });
    refreshBilling();
    return res.ok && res.no ? res.no : "";
  }
  let issued = "";
  store.update((s) => {
    const v = s.invoices.find((x) => x.no === invoiceNo && x.seq === seq);
    if (!v || !date || v.status === "cancelled" || v.outstanding <= 0) return s;
    const got = round2(received);
    const tax = round2(wht);
    /* ใบเสร็จที่ไม่มีเงินเข้าเลย หรือรับเกินมูลค่างวด ไม่ใช่ใบเสร็จที่ถูกต้อง */
    if (got <= 0 || tax < 0 || round2(got + tax) > v.outstanding) return s;

    /* แยกฐานภาษีกับ VAT ของยอดที่รับครั้งนี้ตามสัดส่วนของใบแจ้งหนี้ ใบกำกับภาษีจะได้ขึ้นครบทุกบรรทัด */
    const paid = round2(got + tax);
    const gross = round2(v.base + v.vat);
    const base = gross ? round2((v.base * paid) / gross) : paid;
    const left = round2(v.outstanding - paid);
    const receipt: Receipt = {
      /* ใบเสร็จ {พ.ศ.}{เดือน}-{NNN} รีเซ็ตทุกเดือน (รอบที่ 117) */
      no: receiptDocNo(s.receipts.map((r) => r.no), date),
      inv: v.no,
      deal: v.deal,
      seq: v.seq,
      cus: v.cus,
      date,
      base,
      vatAmount: round2(paid - base),
      wht: tax,
      total: got,
      /* หักภาษีไว้ = ยังไม่ได้หนังสือรับรอง จนกว่าลูกค้าจะส่งมา */
      certReceived: tax <= 0,
      /* ใบกำกับภาษีเฉพาะเมื่อผู้ออกเอกสารของดีลจด VAT ไม่ใช่ทุกใบ (ACC-P02) */
      vat: dealVat(s, v.deal),
    };
    /* เงินเข้าจริงคือยอดบนใบเสร็จ ภาษีที่ถูกหักเก็บแยกไว้ให้แดชบอร์ดรวมเป็นรายได้ได้ครบ */
    const payment: Payment = {
      inv: v.no,
      seq: v.seq,
      date,
      received: got,
      wht: tax,
      certReceived: receipt.certReceived,
    };
    issued = receipt.no;
    return {
      ...s,
      receipts: [...s.receipts, receipt],
      /* ทุกงวดใช้เลขเดียวกัน — แตะเฉพาะงวดนี้ ไม่งั้นงวดก่อนถูกทับ (รอบที่ 303) */
      payments: [...s.payments.filter((p) => p.inv !== v.no || p.seq !== v.seq), payment],
      invoices: s.invoices.map((x) =>
        x.no === invoiceNo && x.seq === seq
          ? { ...x, outstanding: left, status: left > 0 ? ("partial" as const) : ("paid" as const) }
          : x,
      ),
    };
  });
  return issued;
}

/**
 * ฝ่ายบัญชีบันทึกว่าได้รับหนังสือรับรองหัก ณ ที่จ่ายของใบเสร็จใบนี้แล้ว (ACC-P08)
 * หมายเหตุ "รอรับหนังสือรับรอง…" บนใบเสร็จจึงหายไป — ตั้ง certReceived ให้ทั้งใบเสร็จและการรับเงินที่ผูกกัน
 */
export async function markCertReceived(no: string): Promise<AccResult> {
  if (live) {
    const res = await sbMarkCert(no);
    refreshBilling();
    return res.ok ? { ok: true } : { ok: false, message: accWhy(res.reason) };
  }
  let done = false;
  store.update((s) => {
    const r = s.receipts.find((x) => x.no === no);
    if (!r || r.wht <= 0 || r.certReceived) return s;
    done = true;
    return {
      ...s,
      receipts: s.receipts.map((x) => (x.no === no ? { ...x, certReceived: true } : x)),
      payments: s.payments.map((p) =>
        p.inv === r.inv && p.seq === r.seq ? { ...p, certReceived: true } : p,
      ),
    };
  });
  return done ? { ok: true } : { ok: false, message: "ใบเสร็จนี้ไม่มีภาษีหัก ณ ที่จ่าย หรือบันทึกไว้แล้ว" };
}

/**
 * บันทึกหนังสือรับรอง 50 ทวิ — รายการที่ยังไม่มีเลขได้เลขใหม่และวันที่ออกเป็นวันนี้
 * รายการที่มีเลขแล้วแก้ข้อมูลได้แต่เลขเดิมคงไว้ · คืนเลขที่ของรายการ
 *
 * เลขออกจากฐานข้อมูล ไม่ใช่จากเบราว์เซอร์ สองเครื่องกดพร้อมกันจะได้ไม่ซ้ำกัน
 */
export async function issueWht(row: WhtRow): Promise<string> {
  const issued = row.issued || todayIso();
  if (live) {
    const got = await sbIssueWht({ ...row, issued });
    refreshBilling();
    /* คืนรหัสแถวจริง (ไม่ใช่เลขที่) ให้หน้าจอเปิดเอกสารที่เพิ่งออกได้ถูกใบ (ACC-P12) */
    return got.ok ? (got.id ?? row.id) : "";
  }
  let no = row.no ?? "";
  store.update((s) => {
    if (!no) {
      const head = `MAZ-WHT-${Number(issued.slice(0, 4)) + 543}-`;
      const max = s.wht
        .map((w) => w.no ?? "")
        .filter((n) => n.startsWith(head))
        .reduce((m, n) => Math.max(m, Number(n.slice(head.length)) || 0), 0);
      no = head + String(max + 1).padStart(4, "0");
    }
    const next = { ...row, no, issued };
    return {
      ...s,
      wht: s.wht.some((w) => w.id === row.id)
        ? s.wht.map((w) => (w.id === row.id ? next : w))
        : [...s.wht, next],
    };
  });
  /* คืนรหัสแถว (ให้ตรงกับโหมดต่อฐานข้อมูล) — หน้าจอใช้เปิดเอกสารที่เพิ่งออก */
  return row.id;
}

export async function saveWht(row: WhtRow) {
  if (live) {
    await sbSaveWht(row);
    refreshBilling();
    return;
  }
  store.update((s) => ({
    ...s,
    wht: s.wht.some((w) => w.id === row.id)
      ? s.wht.map((w) => (w.id === row.id ? row : w))
      : [...s.wht, row],
  }));
}

/** ลบรายการภาษีหัก ณ ที่จ่าย (ระบบไม่เก็บเลขหนังสือรับรองแล้ว — เจ้าของระบบสั่ง 8 ต.ค. 2569) */
export async function removeWht(id: string) {
  if (live) {
    await sbRemoveWht(id);
    refreshBilling();
    return;
  }
  store.update((s) => ({
    ...s,
    wht: s.wht.filter((w) => w.id !== id),
  }));
}

export function newWhtId() {
  return `W${Date.now().toString(36)}`;
}
