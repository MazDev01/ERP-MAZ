"use client";

import Link from "next/link";
import { useHydrated } from "@/lib/pwa";
import { useRole } from "@/lib/role";
import { useRouter, useSearchParams } from "next/navigation";
import { useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  BUYER_TYPE,
  whtPctByBuyer,
  canBillQuotation,
  issuerOf,
  issuers,
  quotationTotals,
  quoteLinesTotal,
  whtRate,
  WHT_PCTS,
  type BuyerType,
  type Customer,
  type IssuerCode,
  type Quotation,
  type QuoteLine,
} from "@/lib/crm-data";
import { NO_WHT_NOTE } from "@/lib/acc-data";
import { addQuotation, useCrm, useCrmReady, type CrmState } from "@/lib/crm-store";
import { closeBilling } from "@/lib/billing-req-store";
import { holdsPos, rolesOfPosition } from "@/lib/hr-data";
import { useHr } from "@/lib/hr-store";
import { useRoster } from "@/lib/roster-names";
import { hasBackend } from "@/lib/supabase/env";
import { settings } from "@/lib/system-settings";
import { activeServices, type ServiceKey } from "@/lib/pm-data";
import { addDays, baht, commaInput, round2, thaiDate, todayIso } from "@/lib/format";
import { cleanHtml, htmlToText } from "@/lib/rich-text";
import { CustomerCombo } from "./customer-combo";
import { CheckIcon, ChevronLeftIcon, CloseIcon, EyeIcon, PlusIcon, TrashIcon } from "./icons";
import { Field } from "./lead-dialogs";
import { QuotationPaper } from "./quotation-paper";
import { RichEditor } from "./rich-editor";
import { ADD_VALUE, useAddOption } from "./add-option";
import { IssuerAddDialog } from "./issuer-add";

/*
 * หน้าสร้างใบเสนอราคา — ตามต้นแบบ quotation-new.html (หน้าเต็ม ไม่ใช่กล่องเด้ง)
 *
 *   ?customer=<รหัส>  เปิดจากหน้าผู้สนใจ เลือกลูกค้าไว้ให้
 *   ?ps=<เลขที่คำขอ>   ออกจากคำขอก่อนการขาย — ใบที่ออกผูกกับคำขอนั้น เอกสารของคำขอจึงตามไปถึง PM
 *   ?from= / ?replace=<เลขที่>  ออกใบใหม่แทนใบเดิม คัดลอกเฉพาะเนื้อหา เลขที่ วันที่ และภาษีคิดใหม่เสมอ
 *
 * บันทึกทางเดียว (เจ้าของแจ้ง 5 ต.ค. 2569) — กด "ออกใบเสนอราคา" แล้วออกเลขที่ทันที
 * ไม่มีร่าง ไม่มีการแก้ใบเดิม จะเปลี่ยนอะไรต้องออกใบใหม่แทนใบเดิม
 */

type Mode = { kind: "new" } | { kind: "from"; src: Quotation };

/** ค่าตั้งต้นของฟอร์มตามโหมดที่เปิดมา */
function initialOf(crm: CrmState, mode: Mode, presetCustomer?: string, ps?: string) {
  const src = mode.kind === "new" ? undefined : mode.src;
  /* ออกจากคำขอ — หาลูกค้าจากคำขอ ไม่มีก็ดูจากใบเสนอราคาที่เคยอ้างคำขอนี้ */
  const psReq = ps ? crm.presales.find((p) => p.no === ps) : undefined;
  const code =
    src?.customerCode ??
    presetCustomer ??
    psReq?.customerCode ??
    (ps ? crm.quotations.find((q) => q.ps === ps)?.customerCode : undefined);
  const customer = crm.customers.find((c) => c.code === code) ?? null;
  return {
    customer,
    service: (src?.service ?? "") as ServiceKey | "",
    /* ใบหลายบริการ — คัดลอกรายการมาด้วยตอนออกใบใหม่แทนใบเดิม (รอบที่ 138) */
    lines: (src?.lines ?? []).map((l) => ({ ...l })),
    issuer: (src?.issuer ?? "") as IssuerCode | "",
    buyer: (src?.buyer ?? customer?.type ?? "juristic") as BuyerType,
    validDays: String(src?.validDays ?? 30),
    body: src?.body ?? "",
    amount: !src ? "" : commaInput(String(round2(src.amount - src.discount))),
    /* ต้นแบบคัดลอกยอดก่อนภาษีมาเป็นจำนวนเงิน ส่วนลดเริ่มว่าง · ร่างแก้ของเดิมต่อ จึงเก็บส่วนลดไว้ */
    discount: "",
    terms: src?.terms ?? "",
    /*
     * หักภาษี ณ ที่จ่ายหรือไม่ และกี่เปอร์เซ็นต์ — ใบใหม่ตั้งให้เองจากประเภทลูกค้า
     * เอกชน 3% · ราชการ 1% · มูลนิธิ 3% · บุคคลธรรมดาไม่หัก (ผู้ใช้ยืนยัน 25 พ.ย. 2569)
     * แก้รายใบได้ถ้าตกลงกับลูกค้าเป็นอย่างอื่น
     */
    wht: src?.wht ?? (customer ? whtPctByBuyer(customer.type) > 0 : false),
    whtPct: src?.whtPct ?? (customer ? whtPctByBuyer(customer.type) || whtRate() : whtRate()),
  };
}

/** acc = ฝั่งบัญชี เลือกได้เฉพาะลูกค้าที่ปิดการขายแล้ว ห้ามมีผู้สนใจปน และลิงก์อยู่ในหน้าของบัญชี */
export function QuotationNewPage({ acc = false }: { acc?: boolean }) {
  /* รอ hydrate ก่อน — ร่างและใบที่สร้างในเครื่องอยู่ใน localStorage ตอนเรนเดอร์ฝั่งเซิร์ฟเวอร์ยังหาไม่เจอ
     แล้วโหมด/ค่าตั้งต้นของฟอร์มจะถูกจำเป็นค่าว่างไปตลอด

     ต่อฐานข้อมูลแล้วต้องรอข้อมูลมาถึงด้วย เพราะเหตุผลเดียวกันเป๊ะ
     ไม่งั้นลิงก์ "ออกใบใหม่แทนใบนี้" จะเปิดมาเป็นฟอร์มเปล่า กดบันทึกก็ไม่ไปไหน
     (เจอตอนไล่ทดสอบ 25 พ.ย. 2569) */
  const hydrated = useHydrated();
  const ready = useCrmReady();
  /* ของเดิมคืน null ระหว่างรอ จอจึงว่างเปล่าหลายวินาที — ใส่โครงหน้าไว้แทน (FE-02) */
  return hydrated && ready ? <NewPageBody acc={acc} /> : <FormSkeleton />;
}

/** โครงหน้าระหว่างรอข้อมูล — รูปร่างเดียวกับฟอร์มจริง จะได้ไม่กระตุกตอนของจริงมาถึง */
function FormSkeleton() {
  return (
    <div className="space-y-4" aria-busy="true" aria-live="polite">
      <span className="sr-only">กำลังโหลดข้อมูลใบเสนอราคา</span>
      <div className="glass h-[72px] animate-pulse rounded-[18px]" />
      <div className="glass space-y-3 rounded-[18px] p-5">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="h-11 animate-pulse rounded-[12px] bg-muted/60" />
        ))}
      </div>
      <div className="glass h-[180px] animate-pulse rounded-[18px]" />
    </div>
  );
}

function NewPageBody({ acc }: { acc: boolean }) {
  const home = acc ? "/acc/quotations" : "/quotations";
  const who = acc ? "ลูกค้า" : "ผู้สนใจ";
  const crm = useCrm();
  const params = useSearchParams();
  const router = useRouter();
  const today = todayIso();

  /* ?replace= มาจากปุ่ม "ออกใบใหม่แทนใบนี้" ในหน้ารายการ (ชื่อเดียวกับต้นแบบ) · ?from= คือลิงก์เดิม */
  const fromNo = params.get("replace") ?? params.get("from") ?? "";
  const ps = params.get("ps") ?? "";
  /* ?req= คำขอจาก PM ให้ออกใบเสนอราคาต่อบริการเดิม (รอบที่ 139) */
  const req = params.get("req") ?? "";
  const presetCustomer = params.get("customer") ?? undefined;

  const mode: Mode = useMemo(() => {
    const from = fromNo ? crm.quotations.find((q) => q.no === fromNo) : undefined;
    if (from) return { kind: "from", src: from };
    return { kind: "new" };
    /* โหมดตัดสินครั้งเดียวตอนเปิดหน้า — บันทึกแล้วรายการเปลี่ยนก็ไม่สลับโหมดกลางทาง */
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* key ใหม่ = ล้างฟอร์มทั้งหมด (ช่องค้นหาลูกค้าจำข้อความของตัวเองไว้ ต้องสร้างใหม่) */
  const [formKey, setFormKey] = useState(0);
  const [fresh, setFresh] = useState(false);
  const [done, setDone] = useState<ReactNode>(null);

  const effective: Mode = fresh ? { kind: "new" } : mode;

  return (
    <div className="space-y-4">
      <div className="bar">
        <div className="min-w-0">
          <Link href={home} className="btn glass-thin btn-mini mb-1.5">
            <ChevronLeftIcon className="size-3.5" strokeWidth={2.4} />
            ใบเสนอราคา
          </Link>
          <p>กดบันทึกแล้วออกเลขที่เอกสารทันที แก้ไม่ได้อีก ถ้าต้องเปลี่ยนให้ออกใบใหม่</p>
          {!fresh && <FromLine mode={mode} ps={ps} />}
        </div>
      </div>

      {done && (
        <p
          role="status"
          className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[14px] bg-[var(--success-soft)] px-4 py-3 text-[13.5px] font-semibold text-[var(--success)]"
        >
          <CheckIcon className="size-4 shrink-0" strokeWidth={2.4} />
          {done}
        </p>
      )}

      <QuotationForm
        key={formKey}
        crm={crm}
        acc={acc}
        home={home}
        who={who}
        today={today}
        mode={effective}
        ps={fresh ? "" : ps}
        req={fresh ? "" : req}
        presetCustomer={fresh ? undefined : presetCustomer}
        onSaved={(msg, keep) => {
          setDone(msg);
          window.scrollTo({ top: 0, behavior: "smooth" });
          /* ออกใบแล้วล้างฟอร์ม กันบันทึกซ้ำเป็นอีกเลขที่ */
          if (!keep) {
            setFresh(true);
            setFormKey((k) => k + 1);
          }
        }}
        /* ยกเลิก = ออกจากฟอร์ม กลับไปหน้ารายการใบเสนอราคา (เจ้าของแจ้ง 25 ก.ย. 2569)
           เดิมล้างฟอร์มให้ว่างเฉย ๆ ฟอร์มที่ยังไม่ได้กรอกอะไรกดแล้วจึงเหมือนปุ่มเสีย */
        onReset={() => router.push(home)}
      />
    </div>
  );
}

/** บรรทัดบอกที่มาของฟอร์มใต้หัวเรื่อง ตามต้นแบบ (.qn-from) */
function FromLine({ mode, ps }: { mode: Mode; ps: string }) {
  const lines: string[] = [];
  if (mode.kind === "from")
    lines.push(
      `ออกแทนใบ ${mode.src.no} ลงวันที่ ${thaiDate(mode.src.issued)} ยอด ${baht(quotationTotals(mode.src).grand)} บาท`,
    );
  if (ps) lines.push(`ออกจากคำขอก่อนการขาย ${ps}`);
  return (
    <>
      {lines.map((l) => (
        <p key={l} className="mt-1 text-[12.5px] font-semibold text-primary">
          {l}
        </p>
      ))}
    </>
  );
}

function QuotationForm({
  acc,
  home,
  who,
  crm,
  today,
  mode,
  ps,
  req,
  presetCustomer,
  onSaved,
  onReset,
}: {
  crm: CrmState;
  today: string;
  acc: boolean;
  /** หน้ารายการของบทบาทที่เปิดฟอร์มนี้ */
  home: string;
  /** คำเรียกคู่ค้าในหน้านี้ — ฝั่งขายคือผู้สนใจ ฝั่งบัญชีคือลูกค้า */
  who: string;
  mode: Mode;
  ps: string;
  /** เลขที่คำขอจาก PM ที่เปิดฟอร์มนี้มา — ออกใบแล้วปิดคำขอให้เลย (รอบที่ 139) */
  req: string;
  presetCustomer?: string;
  onSaved: (msg: ReactNode, keep: boolean) => void;
  onReset: () => void;
}) {
  const init = useMemo(() => initialOf(crm, mode, presetCustomer, ps), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [customer, setCustomer] = useState<Customer | null>(init.customer);
  const [service, setService] = useState<ServiceKey | "">(init.service);
  const addService = useAddOption({ catalog: "services" }, setService);
  const [issuer, setIssuer] = useState<IssuerCode | "">(init.issuer);
  const [addingIssuer, setAddingIssuer] = useState(false);
  const role = useRole();
  const [buyer, setBuyer] = useState<BuyerType>(init.buyer);
  const [validDays, setValidDays] = useState(init.validDays);
  const [body, setBody] = useState(init.body);
  const [amount, setAmount] = useState(init.amount);
  /*
   * ใบที่ขายหลายบริการ — ราคาแยกทีละบริการ (Requirement รอบ 1 · รอบที่ 138)
   * มีรายการ: จำนวนเงินของใบคิดจากผลรวม กรอกช่องจำนวนเงินเองไม่ได้
   *           และบริการหลักของใบ = บริการของบรรทัดแรก (งานเข้าใหม่ของ PM ใช้ช่องนี้)
   */
  const [lines, setLines] = useState<QuoteLine[]>(init.lines);
  const multi = lines.length > 0;
  const linesTotal = quoteLinesTotal(lines);
  const setLine = (i: number, patch: Partial<QuoteLine>) =>
    setLines((all) => all.map((l, n) => (n === i ? { ...l, ...patch } : l)));
  const [discount, setDiscount] = useState(init.discount);
  const [terms, setTerms] = useState(init.terms);
  const [wht, setWht] = useState(init.wht);
  /* อัตราหัก ณ ที่จ่ายของใบนี้ — งานคนละประเภทคนละอัตรา ต้องเลือกไว้ในใบ ไม่ใช่ให้จอปลายทางเดา */
  const [whtPct, setWhtPct] = useState(init.whtPct);
  /** ตั้งการหักภาษี ณ ที่จ่ายตามประเภทผู้ซื้อ — เอกชน 3% ราชการ 1% มูลนิธิ 3% บุคคลไม่หัก */
  function applyBuyer(t: BuyerType) {
    const pct = whtPctByBuyer(t);
    setWht(pct > 0);
    if (pct > 0) setWhtPct(pct);
  }

  /* ออกแทนใบเดิม — "new" = ใบใหม่แยก · เลขที่ = ออกแทนใบนั้น · null = ยังไม่เลือก
     ออกใบใหม่จากใบเดิม (?from=) เลือกใบต้นทางไว้ให้ก่อน เปลี่ยนได้ */
  const [rep, setRep] = useState<string | null>(mode.kind === "from" ? mode.src.no : null);
  /*
   * ขายในนามใคร (รอบที่ 125) — เฮียเป็นคนขายเอง บัญชีกรอกใบแทน
   * ว่าง = ใช้ผู้ดูแลลูกค้า (ฐานข้อมูลเติมให้) · ชื่อคนกรอกฐานข้อมูลเขียนให้เอง
   */
  const [seller, setSeller] = useState("");
  /*
   * คนที่ขายได้ — ฝ่ายขายในทะเบียน กับผู้บริหาร (ผู้บริหารไม่มีแถวในทะเบียน ใช้ชื่อจากค่าตั้งค่า)
   * ต้องเก็บ "รหัสพนักงาน" คู่ชื่อด้วย เพื่อส่ง seller_id ให้ค่าคอมเข้าคนที่เลือก "ขายในนาม"
   * ไม่ใช่ผู้ดูแลเสมอ (SAL-P02 · เจ้าของเคาะ 22 ธ.ค. 2569)
   * ต่อฐานข้อมูล: บัญชีฝ่ายขายอ่านทะเบียนทั้งก้อนไม่ได้ จึงใช้ทะเบียนชื่อย่อร่วม (invitable_staff)
   * ที่คืนรหัสพนักงานจริงของพนักงานที่ยังทำงานอยู่ · โหมดเดโมใช้ทะเบียนในเครื่อง
   */
  const hr = useHr();
  const roster = useRoster();
  const sellerOptions = useMemo(() => {
    const base = hasBackend
      ? roster
          .filter((r) => rolesOfPosition(r.posKey).includes("sales"))
          .map((r) => ({ name: r.name, id: r.id }))
      : hr.emp
          .filter((e) => e.status !== "left" && holdsPos(e, "sales"))
          .map((e) => ({ name: e.name, id: e.id }));
    /* ผู้บริหารขายในนามตัวเองได้ แต่ไม่รับค่าคอม — id ว่าง = ค่าคอมตกเป็นของผู้ดูแลผู้สนใจ */
    const exec = settings().approvers.exec?.name;
    const list = exec ? [...base, { name: exec, id: "" }] : base;
    const seen = new Set<string>();
    return list.filter((o) => Boolean(o.name) && !seen.has(o.name) && Boolean(seen.add(o.name)));
  }, [roster, hr.emp]);
  const [touched, setTouched] = useState(false);
  const [preview, setPreview] = useState(false);
  /* กำลังออกใบ — ล็อกปุ่มจนบันทึกเสร็จ กันกดซ้ำแล้วได้เลขที่ใบซ้อนสองใบ (SAL-P14) */
  const [saving, setSaving] = useState(false);
  /* ออกใบไม่สำเร็จ (เช่นผู้สนใจถูกลบ ฐานข้อมูลปฏิเสธ) — ขึ้นเหตุผล ไม่เงียบ (SAL-P15) */
  const [issueErr, setIssueErr] = useState("");
  const summaryRef = useRef<HTMLParagraphElement>(null);

  const days = Number(validDays.replace(/\D/g, "")) || 0;
  const num = (v: string) => Number(v.replace(/,/g, "")) || 0;

  /** คิดยอดสดขณะกรอก ใช้กติกาเดียวกับตอนบันทึกจริง */
  const totals = useMemo(() => {
    /* คิดด้วยกติกาเดียวกับตอนบันทึกจริง (quotationTotals) ตัวเลขที่เห็นตอนกรอกจะได้ตรงกับเอกสาร */
    const t = quotationTotals({
      amount: multi ? linesTotal : num(amount),
      discount: num(discount),
      issuer: issuer || "MAZ",
      buyer,
      wht,
      whtPct,
    });
    return { ...t, disc: t.discount };
  }, [amount, multi, linesTotal, discount, issuer, buyer, wht, whtPct]);

  /*
   * ใบของลูกค้ารายนี้ที่ส่งแล้วและยังรอคำตอบ (ยังไม่มีดีล ไม่ถูกแทน ไม่ถูกปฏิเสธ ไม่หมดอายุ)
   * มีเมื่อไรต้องเลือกว่าออกเป็นใบใหม่แยก หรือออกแทนใบเดิม · ใบต้นทางของ ?from= อยู่ในรายการเสมอถ้ายังแทนได้
   */
  const waiting = useMemo(() => {
    if (!customer) return [];
    const hasDeal = (q: Quotation) => crm.deals.some((d) => d.quotationNo === q.no);
    return crm.quotations.filter(
      (q) =>
        q.customerCode === customer.code &&
        (canBillQuotation(q, hasDeal(q), today) ||
          /* ใบที่กด "ออกใบใหม่แทนใบนี้" มาต้องเลือกแทนได้เสมอ แม้ตอบรับหรือมีดีลแล้ว ขอแค่ยังไม่ถูกแทน */
          (mode.kind === "from" && q.id === mode.src.id && Boolean(q.no) && !q.replacedBy)),
    );
  }, [crm.quotations, crm.deals, customer, mode, today]);
  const repValue = rep && (rep === "new" || waiting.some((q) => q.no === rep)) ? rep : null;

  const mainService = multi ? lines[0].service : service;
  const badLine = lines.some((l) => !l.service || !l.name.trim() || !(Number(l.price) > 0));
  const problems = {
    customer: !customer,
    service: !mainService,
    rep: waiting.length > 0 && !repValue,
    issuer: !issuer,
    /* SAL-P18: ผู้ออกที่จด VAT ต้องมีเลขผู้เสียภาษีก่อน (เช่น B1 ที่เลือกค้างมาจากใบเก่า) */
    issuerTax: Boolean(issuer) && issuerOf(issuer).vat && !issuerOf(issuer).taxId.trim(),
    days: days <= 0,
    /* ใบหลายบริการ: ต้องกรอกครบทุกบรรทัด · ใบบริการเดียว: ต้องมีรายละเอียดและจำนวนเงินเหมือนเดิม */
    items: multi ? badLine || totals.gross <= 0 : !htmlToText(body) || totals.gross <= 0,
    /*
     * ส่วนลดกินจำนวนเงินจนหมด — ยอดสุทธิเหลือ 0 (ไล่ทดสอบสายงาน 12 ต.ค. 2569)
     * เดิมตรวจแค่ยอดก่อนหักส่วนลด จึงออกใบเสนอราคา 0 บาทได้ และใบนั้นแก้ไม่ได้อีก
     * แถมส่งไปวางบิลต่อได้ด้วย ต้องกันตั้งแต่ตอนออกใบ
     */
    discount: totals.gross > 0 && totals.base <= 0,
  };
  const miss = [
    problems.customer && who,
    problems.service && "บริการ",
    problems.rep && "ออกแทนใบเดิม",
    problems.issuer && "ออกในนาม",
    problems.issuerTax && "เลขผู้เสียภาษีของผู้ออกเอกสาร (ยังไม่ได้กรอกในหน้าตั้งค่า)",
    problems.days && "จำนวนวันยืนราคา",
    problems.items && (multi ? "บริการ ชื่อรายการ และราคาของทุกบรรทัด" : "รายละเอียดและจำนวนเงิน"),
    problems.discount && "ส่วนลด",
  ].filter((x): x is string => Boolean(x));

  /** ค่าที่จะบันทึกลงใบใหม่ */
  function inputOf(c: Customer, iss: IssuerCode, svc: ServiceKey) {
    return {
      customerCode: c.code,
      issuer: iss,
      buyer,
      service: svc,
      lines: multi ? lines.map((l) => ({ ...l, name: l.name.trim(), price: Number(l.price) })) : undefined,
      validDays: days,
      amount: totals.gross,
      discount: totals.disc,
      wht,
      whtPct,
      body: cleanHtml(body),
      terms: terms.trim(),
      ps: ps || (mode.kind === "from" ? mode.src.ps : undefined),
      replaces: repValue && repValue !== "new" ? repValue : undefined,
      seller: seller.trim() || undefined,
      /* ส่งรหัสพนักงานของคนที่เลือก "ขายในนาม" ด้วย ค่าคอมจะได้เข้าคนนั้น (SAL-P02)
         ว่าง/ผู้บริหาร (id ว่าง) = ไม่ส่งรหัส ฐานข้อมูลคิดค่าคอมให้ผู้ดูแลผู้สนใจตามเดิม */
      sellerId: sellerOptions.find((o) => o.name === seller.trim())?.id || undefined,
    };
  }

  /** กรอกครบหรือยัง — ไม่ครบก็เลื่อนไปที่สรุปสิ่งที่ขาด ไม่ปล่อยให้กดแล้วเงียบ */
  function ready() {
    setTouched(true);
    if (!miss.length && customer && issuer && mainService) return { customer, issuer, service: mainService };
    window.setTimeout(() => summaryRef.current?.scrollIntoView({ block: "center", behavior: "smooth" }), 0);
    return null;
  }

  /* ออกใบเสนอราคา — ออกเลขที่ทันที แก้ไม่ได้อีก (เจ้าของแจ้ง 5 ต.ค. 2569 จึงไม่มีกล่องยืนยันคั่น) */
  async function issueNow() {
    /* กันกดซ้ำระหว่างรอฐานข้อมูล — ออกเลขที่ใบไม่ได้แล้วย้อนไม่ได้ ซ้อนสองใบจึงเสียหายกว่าคำขอ (SAL-P14) */
    if (saving) return;
    const ok = ready();
    if (!ok) return;
    setSaving(true);
    setIssueErr("");
    try {
      /* เลขที่ใบออกจากฐานข้อมูล ต้องรอคำตอบก่อนจึงบอกผู้ใช้ได้ */
      const { code: no, error } = await addQuotation(inputOf(ok.customer, ok.issuer, ok.service));
      /* เลขที่ว่าง = ฐานข้อมูลไม่รับ ปลดล็อกปุ่มให้ลองใหม่ พร้อมบอกเหตุ ไม่ขึ้นลิงก์ใบที่ไม่มีจริง (SAL-P15) */
      if (!no) {
        setSaving(false);
        setIssueErr(error || "ออกใบเสนอราคาไม่สำเร็จ ลองใหม่อีกครั้ง");
        return;
      }
      /*
       * ออกจากคำขอของ PM (?req=BR-…) — ผูกเลขที่ที่ออกกลับไปปิดคำขอให้เลย (รอบที่ 139)
       * ปิดไม่สำเร็จก็ไม่ย้อนใบที่ออกแล้ว บัญชีผูกเลขเองได้จากการ์ดคำขอ
       */
      if (req && no) await closeBilling(req, no);
      onSaved(
        <>
          ออกเลขที่ <b className="num">{no}</b> แล้ว · รวมทั้งสิ้น {baht(totals.grand)} บาท · แก้ไขไม่ได้อีก
          <Link href={`${home}/${encodeURIComponent(no)}`} className="font-semibold underline">
            เปิดเอกสารไปส่งลูกค้า
          </Link>
          <Link href={home} className="font-semibold underline">
            กลับไปรายการใบเสนอราคา
          </Link>
        </>,
        false,
      );
      /* สำเร็จแล้วฟอร์มถูกล้าง (remount) ปุ่มจึงรีเซ็ตเอง ไม่ต้องปลด saving ตรงนี้ */
    } catch {
      /* บันทึกพลาดกลางคัน — ปลดล็อกให้ลองใหม่ ยังไม่ได้ออกเลขที่ */
      setSaving(false);
      setIssueErr("ออกใบเสนอราคาไม่สำเร็จ ตรวจสัญญาณเน็ตแล้วลองใหม่อีกครั้ง");
    }
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    void issueNow();
  }

  const card = "glass rounded-2xl px-4 py-5 sm:px-6";
  const h2 = "mb-4 border-b border-border pb-3 text-[15px] font-semibold";

  return (
    <form onSubmit={submit} noValidate>
      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
        <div className="space-y-4">
          <section className={card}>
            <h2 className={h2}>{who}</h2>
            <Field label={who} required error={touched && problems.customer ? "เลือกลูกค้าก่อน" : undefined}>
              <CustomerCombo
                /* ต้นแบบ quotation-new ไม่มีรายที่ปฏิเสธแล้วในรายการ · เลือกแล้วแสดงแค่ชื่อ · มีป้ายไม่มีเลขภาษี
                   ฝั่งบัญชีออกเอกสารให้ลูกค้าที่ปิดการขายแล้วเท่านั้น (ต้นแบบ acc-quotation-new.html) */
                customers={crm.customers.filter((c) =>
                  acc ? c.status === "ปิดงาน" : c.status !== "ปฏิเสธ",
                )}
                nameOnly
                taxFlag
                value={customer}
                onChange={(c) => {
                  setCustomer(c);
                  setRep(null);
                  if (c) {
                    setBuyer(c.type);
                    /* อัตราหัก ณ ที่จ่ายตั้งตามประเภทลูกค้าให้เอง แก้ต่อได้ (รอบที่ 118) */
                    applyBuyer(c.type);
                  }
                }}
                invalid={touched && problems.customer}
              />
              {customer && !customer.taxId && (
                <p className="mt-2.5 rounded-lg bg-[var(--warning-soft)] px-3 py-2 text-[12.5px] leading-relaxed text-[var(--warning)]">
                  {who}รายนี้ยังไม่มีเลขประจำตัวผู้เสียภาษี
                </p>
              )}
            </Field>

            {waiting.length > 0 && (
              <div className="mb-[15px]" role="radiogroup" aria-labelledby="rep-label">
                <p id="rep-label" className="mb-1.5 text-[12.5px] font-semibold text-muted-foreground">
                  ลูกค้ารายนี้มีใบเสนอราคาที่รอคำตอบ
                </p>
                <div className="grid gap-2 sm:grid-cols-2">
                  <RepOption
                    checked={repValue === "new"}
                    onPick={() => setRep("new")}
                    title="ออกเป็นใบใหม่แยก"
                    sub="ใบเดิมยังรอคำตอบตามเดิม"
                    bad={touched && problems.rep}
                  />
                  {waiting.map((q) => (
                    <RepOption
                      key={q.id}
                      checked={repValue === q.no}
                      onPick={() => setRep(q.no)}
                      title={`ออกแทนใบ ${q.no}`}
                      sub={`${baht(quotationTotals(q).grand)} บาท`}
                      bad={touched && problems.rep}
                    />
                  ))}
                </div>
                {touched && problems.rep && (
                  <p className="mt-1.5 text-[12.5px] text-destructive">เลือกว่าออกเป็นใบใหม่แยก หรือออกแทนใบเดิม</p>
                )}
              </div>
            )}

            <div className="grid gap-x-5 sm:grid-cols-2">
              <Field
                label="บริการ"
                required
                error={touched && problems.service ? "เลือกบริการ" : undefined}
                hint={
                  multi
                    ? "ใบนี้ขายหลายบริการ — บริการหลักคือบรรทัดแรกของรายการบริการ"
                    : "ขายหลายบริการในใบเดียวได้ แยกราคาได้ที่หัวข้อรายการ"
                }
              >
                <select
                  value={multi ? lines[0].service : service}
                  disabled={multi}
                  onChange={(e) => addService.pick(e.target.value) || setService(e.target.value as ServiceKey)}
                  className="field-control cursor-pointer disabled:opacity-60"
                >
                  <option value="">— เลือกบริการ —</option>
                  {activeServices(multi ? lines[0].service : service).map((s) => (
                    <option key={s.key} value={s.key}>
                      {s.label}
                    </option>
                  ))}
                  {addService.option}
                </select>
              </Field>

              <Field
                label="ออกในนาม"
                required
                error={
                  touched && problems.issuer
                    ? "เลือกผู้ออกเอกสาร"
                    : touched && problems.issuerTax
                      ? "ผู้ออกรายนี้จด VAT แต่ยังไม่มีเลขผู้เสียภาษี — กรอกในหน้าตั้งค่าก่อน"
                      : undefined
                }
                hint={
                  issuer && !issuerOf(issuer).vat
                    ? "ผู้ออกรายนี้ไม่ได้จดทะเบียน VAT จึงไม่คิดภาษีมูลค่าเพิ่ม"
                    : undefined
                }
              >
                <select
                  value={issuer}
                  onChange={(e) =>
                    e.target.value === ADD_VALUE ? setAddingIssuer(true) : setIssuer(e.target.value as IssuerCode)
                  }
                  className="field-control cursor-pointer"
                >
                  <option value="">— เลือกผู้ออกเอกสาร —</option>
                  {/* SAL-P18: ไม่ให้เลือกผู้ออกที่จด VAT แต่ยังไม่มีเลขผู้เสียภาษี (เช่น B1 ที่ยังเป็นข้อมูลตัวอย่าง)
                     กันออกเอกสารด้วยข้อมูลที่ไม่ครบ — เปิดกลับมาเองเมื่อกรอกเลขผู้เสียภาษีจริงในหน้าตั้งค่า */}
                  {issuers()
                    .filter((i) => i.code === issuer || !(i.vat && !i.taxId.trim()))
                    .map(({ code: k, label }) => (
                      <option key={k} value={k}>
                        {label}
                      </option>
                    ))}
                  {/* เพิ่มผู้ออกเอกสารได้เฉพาะฝ่ายบุคคล ซึ่งเป็นผู้ดูแลการตั้งค่า (Full Proposal · M5) */}
                  {role === "hr" && (
                    <option value={ADD_VALUE} className="font-semibold text-primary">
                      ＋ เพิ่มผู้ออกเอกสารใหม่…
                    </option>
                  )}
                </select>
              </Field>

              {/* ขายในนามใคร — บัญชีกรอกใบแทนเจ้าของได้ (คำตอบพี่มิ้นท์ 25 พ.ย. 2569)
                  ว่างไว้ = ผู้ดูแลลูกค้าเป็นคนขาย */}
              <Field label="ขายในนาม" hint={seller ? undefined : customer ? `ตั้งต้น ${customer.owner}` : undefined}>
                <select
                  value={seller}
                  onChange={(e) => setSeller(e.target.value)}
                  className="field-control cursor-pointer"
                >
                  <option value="">{customer ? customer.owner : "ผู้ดูแลลูกค้า"}</option>
                  {sellerOptions
                    .filter((o) => o.name !== customer?.owner)
                    .map((o) => (
                      <option key={o.name} value={o.name}>
                        {o.name}
                      </option>
                    ))}
                </select>
              </Field>

              <Field label="ประเภทผู้ซื้อ">
                <select
                  value={buyer}
                  onChange={(e) => {
                    const t = e.target.value as BuyerType;
                    setBuyer(t);
                    applyBuyer(t);
                  }}
                  className="field-control cursor-pointer"
                >
                  {(Object.keys(BUYER_TYPE) as BuyerType[]).map((k) => (
                    <option key={k} value={k}>
                      {BUYER_TYPE[k]}
                    </option>
                  ))}
                </select>
              </Field>

              <Field
                label="ใบเสนอราคายืนราคา (วัน)"
                required
                hint={days > 0 ? `ครบกำหนด ${thaiDate(addDays(today, days))}` : undefined}
              >
                <input
                  value={validDays}
                  inputMode="numeric"
                  onChange={(e) => setValidDays(e.target.value.replace(/\D/g, "").slice(0, 3))}
                  aria-invalid={touched && problems.days}
                  className={`field-control num ${touched && problems.days ? "border-destructive" : ""}`}
                />
              </Field>
            </div>
            {addingIssuer && (
              <IssuerAddDialog
                onClose={() => setAddingIssuer(false)}
                onAdded={(code) => {
                  setIssuer(code);
                  setAddingIssuer(false);
                }}
              />
            )}
            {addService.dialog}
          </section>

          <section className={card}>
            <h2 className={h2}>รายการ</h2>

            {/* ── ราคาแยกตามบริการ (Requirement รอบ 1 · รอบที่ 138) ── */}
            <div className="mb-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[12.5px] font-semibold text-muted-foreground">
                  บริการและราคา
                  {multi && <em className="ml-0.5 text-primary not-italic">*</em>}
                </span>
                {multi ? (
                  <span className="num text-[12.5px] text-muted-foreground">รวม {baht(linesTotal)} บาท</span>
                ) : (
                  <button
                    type="button"
                    className="btn glass-thin h-8 px-2.5 text-[12.5px]"
                    onClick={() => setLines([{ service: (service || "") as ServiceKey, name: "", price: 0 }])}
                  >
                    <PlusIcon className="size-[14px]" strokeWidth={2.2} />
                    แยกราคาตามบริการ
                  </button>
                )}
              </div>

              {!multi ? (
                <p className="mt-1.5 text-[12px] text-muted-foreground">
                  ใบนี้ขายบริการเดียว ใช้จำนวนเงินก้อนเดียว · ลูกค้าซื้อหลายบริการให้กดแยกราคา
                  แล้วลูกค้าจะเห็นราคาทีละบริการบนเอกสาร
                </p>
              ) : (
                <>
                  <ul className="mt-2 space-y-2">
                    {lines.map((l, i) => (
                      <li
                        key={i}
                        className="grid grid-cols-[minmax(0,150px)_minmax(0,1fr)_120px_36px] items-start gap-2 max-sm:grid-cols-2"
                      >
                        <select
                          value={l.service}
                          aria-label={`บริการบรรทัดที่ ${i + 1}`}
                          onChange={(e) => setLine(i, { service: e.target.value as ServiceKey })}
                          className={`field-control cursor-pointer ${touched && !l.service ? "border-destructive" : ""}`}
                        >
                          <option value="">— เลือกบริการ —</option>
                          {activeServices(l.service).map((x) => (
                            <option key={x.key} value={x.key}>
                              {x.label}
                            </option>
                          ))}
                        </select>
                        <input
                          value={l.name}
                          aria-label={`ชื่อรายการบรรทัดที่ ${i + 1}`}
                          placeholder="ชื่อรายการที่ลูกค้าอ่าน เช่น เว็บไซต์องค์กร 8 หน้า"
                          onChange={(e) => setLine(i, { name: e.target.value })}
                          className={`field-control ${touched && !l.name.trim() ? "border-destructive" : ""}`}
                        />
                        <input
                          value={l.price ? commaInput(String(l.price)) : ""}
                          inputMode="decimal"
                          aria-label={`ราคาบรรทัดที่ ${i + 1}`}
                          placeholder="0"
                          onChange={(e) => setLine(i, { price: num(commaInput(e.target.value)) })}
                          className={`field-control num text-right ${touched && !(Number(l.price) > 0) ? "border-destructive" : ""}`}
                        />
                        <button
                          type="button"
                          className="iconbtn glass-thin"
                          aria-label={`ลบบรรทัดที่ ${i + 1}`}
                          onClick={() => setLines((all) => all.filter((_, n) => n !== i))}
                        >
                          <TrashIcon className="size-[15px]" strokeWidth={1.9} />
                        </button>
                      </li>
                    ))}
                  </ul>
                  <button
                    type="button"
                    className="btn glass-thin mt-2 h-8 px-2.5 text-[12.5px]"
                    onClick={() => setLines((all) => [...all, { service: "" as ServiceKey, name: "", price: 0 }])}
                  >
                    <PlusIcon className="size-[14px]" strokeWidth={2.2} />
                    เพิ่มบริการ
                  </button>
                </>
              )}
            </div>

            <label id="bodyLabel" className="mb-1.5 block text-[12.5px] font-semibold text-muted-foreground">
              รายละเอียด{!multi && <em className="ml-0.5 text-primary not-italic">*</em>}
            </label>
            <RichEditor
              value={body}
              onChange={setBody}
              labelId="bodyLabel"
              invalid={touched && !multi && !htmlToText(body)}
              placeholder="วางรายละเอียดจาก Word ได้เลย ตัวหนา ขีดเส้นใต้ จุดหัวข้อ และตัวแบ่งหน้าจะติดมาด้วย"
            />
            {touched && problems.items && (
              <p className="mt-2.5 text-[12.5px] text-destructive">
                {multi ? "กรอกบริการ ชื่อรายการ และราคาให้ครบทุกบรรทัด" : "กรอกรายละเอียดและจำนวนเงิน"}
              </p>
            )}
          </section>
        </div>

        <aside className="space-y-4 xl:sticky xl:top-[88px]">
          <section className={card}>
            <h2 className={h2}>จำนวนเงินและการชำระเงิน</h2>
            <div className="grid grid-cols-2 gap-x-4">
              <Field label="จำนวนเงิน" required hint={multi ? "คิดจากรายการบริการ" : undefined}>
                <input
                  value={multi ? commaInput(String(linesTotal)) : amount}
                  inputMode="decimal"
                  readOnly={multi}
                  onChange={(e) => setAmount(commaInput(e.target.value))}
                  placeholder="0"
                  className="field-control num text-right read-only:opacity-70"
                />
              </Field>
              <Field
                label="ส่วนลด"
                error={
                  touched && problems.discount
                    ? "ส่วนลดเท่ากับหรือมากกว่าจำนวนเงิน ยอดสุทธิเป็น 0"
                    : undefined
                }
              >
                <input
                  value={discount}
                  inputMode="decimal"
                  aria-invalid={touched && problems.discount}
                  onChange={(e) => setDiscount(commaInput(e.target.value))}
                  placeholder="0"
                  className={`field-control num text-right ${touched && problems.discount ? "border-destructive" : ""}`}
                />
              </Field>
            </div>
            <Field label="เงื่อนไขการชำระเงิน">
              <input
                value={terms}
                onChange={(e) => setTerms(e.target.value)}
                placeholder="เช่น มัดจำ 50% ก่อนเริ่มงาน ส่วนที่เหลือชำระเมื่อส่งมอบ"
                className="field-control"
              />
            </Field>
          </section>

          <section className={card}>
            <h2 className={h2}>สรุปยอด</h2>
            {/* เรียงและใช้คำให้ตรงกับกระดาษใบเสนอราคา รวมทั้งสิ้น = ฐาน + VAT − หัก ณ ที่จ่าย */}
            <dl className="text-[13.5px]">
              {totals.disc > 0 && (
                <>
                  <Row label="รวมเป็นเงิน" value={baht(totals.gross)} />
                  <Row label="หักส่วนลด" value={`-${baht(totals.disc)}`} minus />
                </>
              )}
              <Row label="รวมสุทธิก่อนภาษี" value={baht(totals.base)} />
              <Row
                label={totals.vatRate ? `ภาษีมูลค่าเพิ่ม ${totals.vatRate}%` : "ภาษีมูลค่าเพิ่ม (ไม่คิด)"}
                value={baht(totals.vat)}
              />
              {totals.whtPct > 0 ? (
                <Row label={`หัก ณ ที่จ่าย ${totals.whtPct}%`} value={`-${baht(totals.whtAmount)}`} minus />
              ) : (
                <Row label="หัก ณ ที่จ่าย" value={NO_WHT_NOTE} />
              )}
              <div className="mt-1 flex items-center justify-between gap-3 border-t-2 border-foreground pt-3.5">
                <dt className="font-semibold">รวมทั้งสิ้น</dt>
                <dd className="num text-xl font-bold">{baht(totals.grand)}</dd>
              </div>
            </dl>

            <div className="glass-thin mt-4 rounded-xl px-3.5 py-3 text-[13.5px]">
              <label className="flex cursor-pointer items-start gap-2.5">
                <input
                  type="checkbox"
                  checked={wht}
                  onChange={(e) => setWht(e.target.checked)}
                  className="mt-px size-[18px] shrink-0 accent-[var(--primary)]"
                />
                <span className="min-w-0 flex-1">
                  หักภาษี ณ ที่จ่าย
                  <small className="mt-0.5 block text-[11.5px] text-muted-foreground">
                    {buyer === "individual"
                      ? "ลูกค้าบุคคลธรรมดาไม่มีหน้าที่หักภาษี ณ ที่จ่าย"
                      : "อัตราที่เลือกจะติดไปกับใบนี้ทุกหน้าจอ"}
                  </small>
                </span>
              </label>
              {/* อัตราติดอยู่กับใบเสนอราคา ไม่ใช่ค่าตั้งค่าของระบบ ใบเก่าจึงไม่เปลี่ยนตามทีหลัง */}
              {wht && buyer !== "individual" && (
                <div className="mt-2.5 flex items-center gap-2.5">
                  <span className="text-[12.5px] text-muted-foreground">อัตราที่ลูกค้าหัก</span>
                  <select
                    value={whtPct}
                    aria-label="อัตราหักภาษี ณ ที่จ่าย"
                    onChange={(e) => setWhtPct(Number(e.target.value))}
                    className="field-control h-9 max-w-[110px] cursor-pointer text-[13.5px]"
                  >
                    {WHT_PCTS.map((r) => (
                      <option key={r} value={r}>
                        {r}%
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            <div className="mt-4 flex flex-wrap gap-2">
              <button type="button" className="btn glass-thin flex-1 justify-center" onClick={onReset}>
                ยกเลิก
              </button>
              <button type="button" className="btn glass-thin flex-1 justify-center" onClick={() => setPreview(true)}>
                <EyeIcon className="size-[15px]" strokeWidth={1.9} />
                ดูตัวอย่างเอกสาร
              </button>
              {/* ทางที่ย้อนได้อยู่ก่อน — เก็บเป็นร่างไว้ไม่กินเลขที่ */}
              <button type="submit" disabled={saving} className="btn solid btn-solid w-full justify-center">
                {saving ? (
                  <span
                    aria-label="กำลังออกใบเสนอราคา"
                    className="block size-[18px] animate-spin rounded-full border-[2.5px] border-white/30 border-t-white"
                  />
                ) : (
                  "ออกใบเสนอราคา"
                )}
              </button>
            </div>
            {touched && miss.length > 0 && (
              <p
                ref={summaryRef}
                role="alert"
                className="mt-2.5 flex flex-wrap justify-center gap-x-2 gap-y-1 text-center text-[12.5px] text-destructive"
              >
                ยังกรอกไม่ครบ
                {miss.map((m) => (
                  <span key={m} className="rounded-full bg-[var(--destructive-soft)] px-2 font-semibold">
                    {m}
                  </span>
                ))}
              </p>
            )}
            {issueErr && (
              <p
                role="alert"
                className="mt-2.5 rounded-lg bg-[var(--destructive-soft)] px-3 py-2 text-center text-[12.5px] font-semibold text-destructive"
              >
                {issueErr}
              </p>
            )}
            <p className="mt-3 text-center text-[11.5px] leading-relaxed text-muted-foreground">
              กดแล้วออกเลขที่เอกสารทันทีและนับว่าส่งให้ลูกค้าแล้ว แก้ไม่ได้อีก
              ถ้าต้องเปลี่ยนให้ออกใบใหม่แทนใบเดิม
            </p>
          </section>
        </aside>
      </div>

      {/* มือถือ: แถบยอดรวมติดล่างจอเหนือแถบเมนู เห็นยอดตลอดขณะกรอก และกดบันทึกได้โดยไม่ต้องเลื่อนลงสุด
          ปุ่มบันทึกเดิมในการ์ดสรุปยอดยังอยู่ — ตัวนี้ส่งฟอร์มเดียวกัน */}
      <div className="sticky bottom-[calc(var(--botbar)+10px)] z-10 mt-4 flex items-center gap-3 rounded-2xl border border-border bg-card p-2.5 pl-4 shadow-[0_-6px_16px_-10px_rgb(0_0_0/0.25)] sm:hidden">
        <span className="min-w-0 flex-1">
          <small className="block text-[11.5px] text-muted-foreground">รวมทั้งสิ้น</small>
          <b className="num block truncate text-[17px] font-bold">{baht(totals.grand)}</b>
        </span>
        {/* มือถือ: ปุ่มเดียว ชุดเดียวกับในการ์ดสรุปยอด */}
        <button type="submit" disabled={saving} className="btn solid btn-solid h-11 shrink-0 justify-center px-4">
          {saving ? (
            <span
              aria-label="กำลังออกใบเสนอราคา"
              className="block size-[18px] animate-spin rounded-full border-[2.5px] border-white/30 border-t-white"
            />
          ) : (
            "ออกใบเสนอราคา"
          )}
        </button>
      </div>

      {/* ตัวอย่างเอกสาร — ยิงออกไปที่ body เพราะกล่องที่มี backdrop-filter เป็นกรอบอ้างอิงของ position: fixed */}
      {preview &&
        createPortal(
          <div
            className="fixed inset-0 z-90 flex flex-col bg-black/50"
            role="dialog"
            aria-modal="true"
            aria-label="ตัวอย่างใบเสนอราคา"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) setPreview(false);
            }}
          >
            <div className="glass-solid mx-auto flex max-h-full w-full max-w-[900px] flex-col overflow-hidden sm:my-6 sm:rounded-[18px]">
              <div className="flex flex-none items-center justify-between gap-3 border-b border-border px-4 py-3.5 sm:px-5">
                <b className="text-[15px] font-bold">ตัวอย่างใบเสนอราคา</b>
                <button type="button" className="iconbtn glass-thin" aria-label="ปิด" onClick={() => setPreview(false)}>
                  <CloseIcon className="size-[15px]" strokeWidth={2.2} />
                </button>
              </div>
              <div className="scroll-stable flex min-h-0 flex-1 flex-col items-center gap-5 overflow-auto bg-[#eef0f4] p-4 sm:p-6">
                <QuotationPaper
                  doc={{
                    no: "",
                    issued: "",
                    validDays: days,
                    issuer: issuer || "MAZ",
                    seller: seller || customer?.owner,
                    body,
                    lines: multi ? lines : undefined,
                    terms: terms.trim(),
                    totals: {
                      gross: totals.gross,
                      discount: totals.disc,
                      base: totals.base,
                      vatRate: totals.vatRate,
                      vat: totals.vat,
                      whtPct: totals.whtPct,
                      whtAmount: totals.whtAmount,
                      grand: totals.grand,
                    },
                    customer: customer
                      ? {
                          name: customer.name,
                          taxId: customer.taxId,
                          address: customer.address,
                          contact: customer.contact,
                          phone: customer.phone,
                          email: customer.email,
                        }
                      : null,
                  }}
                />
              </div>
            </div>
          </div>,
          document.body,
        )}
    </form>
  );
}

function RepOption({
  checked,
  onPick,
  title,
  sub,
  bad,
}: {
  checked: boolean;
  onPick: () => void;
  title: string;
  sub: string;
  bad?: boolean;
}) {
  return (
    <label
      className={`flex cursor-pointer items-start gap-2.5 rounded-xl border-[1.4px] px-3 py-2.5 transition-colors ${
        checked ? "border-primary bg-accent" : bad ? "border-destructive" : "border-border bg-white"
      }`}
    >
      <input type="radio" name="rep" checked={checked} onChange={onPick} className="mt-1 accent-[var(--primary)]" />
      <span>
        <b className="block text-[13.5px] font-semibold">{title}</b>
        <em className="block text-[11.5px] text-muted-foreground not-italic">{sub}</em>
      </span>
    </label>
  );
}

function Row({ label, value, minus }: { label: string; value: string; minus?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-border py-2.5">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={`num ${minus ? "text-destructive" : ""}`}>{value}</dd>
    </div>
  );
}
