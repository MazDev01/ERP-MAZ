"use client";

import { useState } from "react";
import { canBillQuotation, quotationTotals, type Quotation } from "@/lib/crm-data";
import { CRM_REASON } from "@/lib/supabase/crm";
import { rejectQuotation, useCrm } from "@/lib/crm-store";
import { acceptQuotationFlow } from "@/lib/flow";
import { baht, todayIso } from "@/lib/format";
import { optionsOf } from "@/lib/options";
import { useAddOption } from "./add-option";
import { Field, Sheet } from "./lead-dialogs";

/*
 * กล่องยืนยันของหน้าใบเสนอราคา ตามต้นแบบ quotations.html / quotation-view.html (.sxd-*)
 * หัวเรื่อง · รายการ "หัวข้อ — ค่า" · ปุ่มปิด กับปุ่มทำงาน
 */
function KvSheet({
  title,
  rows,
  go,
  onGo,
  onClose,
  children,
  failed = "",
  ready = true,
}: {
  title: string;
  rows: [string, React.ReactNode][];
  go: string;
  onGo: () => void;
  onClose: () => void;
  children?: React.ReactNode;
  /** ข้อความที่ฐานข้อมูลไม่รับ — มีค่าแล้วปุ่มยืนยันกลับมากดได้ เพราะยังไม่มีอะไรเกิดขึ้น */
  failed?: string;
  /**
   * พร้อมกดจริงหรือยัง (ค่าเริ่มต้นคือพร้อม) — ยังไม่พร้อม (เช่นยังไม่เลือกเหตุผล) จะยังเรียก onGo
   * เพื่อแสดงคำเตือน แต่จะไม่ล็อกปุ่ม ผู้ใช้จึงกดใหม่ได้หลังแก้ข้อมูลโดยไม่ต้องปิดกล่อง (รายงานปัญหา SAL-P16)
   */
  ready?: boolean;
}) {
  /*
   * ปุ่มยืนยันกดได้ครั้งเดียว (เจ้าของแจ้ง 25 ก.ย. 2569)
   * งานในกล่องพวกนี้ย้อนไม่ได้ เช่นออกเลขที่เอกสาร กดซ้ำระหว่างกล่องกำลังปิดจะได้เลขสองเลข
   */
  const [went, setWent] = useState(false);
  /*
   * ล็อกจริงเฉพาะตอนกำลังทำและยังไม่มีข้อผิดพลาด — ถ้าฐานข้อมูลไม่รับ (failed มีค่า) ยังไม่มีอะไรเกิดขึ้น
   * จึงปลดล็อกให้กดใหม่ได้ ไม่งั้นผู้ใช้เห็นเหตุผลแล้วก็ยังทำอะไรต่อไม่ได้อยู่ดี (รอบที่ 326 · SAL-P16)
   */
  const locked = went && !failed;
  return (
    <Sheet
      title={title}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn glass-thin flex-1 justify-center sm:flex-none" onClick={onClose}>
            ปิด
          </button>
          <button
            type="button"
            className="btn solid btn-solid flex-1 justify-center sm:flex-none"
            disabled={locked}
            onClick={() => {
              if (locked) return;
              /* ล็อกปุ่มเฉพาะตอนพร้อมกดจริง — ยังไม่พร้อมก็ให้ onGo แสดงคำเตือนแล้วปล่อยให้กดใหม่ได้ */
              if (ready) setWent(true);
              onGo();
            }}
          >
            {go}
          </button>
        </>
      }
    >
      <dl className="grid gap-2.5 text-[13.5px]">
        {rows.map(([k, v]) => (
          <div key={k} className="grid grid-cols-[minmax(0,150px)_minmax(0,1fr)] gap-3">
            <dt className="text-muted-foreground">{k}</dt>
            <dd className="font-semibold break-words">{v}</dd>
          </div>
        ))}
      </dl>
      {children}
    </Sheet>
  );
}

/**
 * ยืนยันออกเลขที่เอกสาร — ขั้นที่ย้อนไม่ได้ จึงต้องเตือนก่อนเสมอ
 * ออกแล้วเลขนั้นเป็นของใบนี้ตลอด แก้ไขและลบไม่ได้อีก ต้องออกใบใหม่เลขใหม่แทน
 * ใช้จากหน้าสร้างใบเสนอราคา — ไม่มีร่าง (ผู้ใช้สั่ง 5 ต.ค. 2569: ไม่มีร่าง ออกแล้วแก้ไม่ได้ ต้องออกใบใหม่)
 */
export function IssueNumberDialog({
  customerName,
  issuer,
  total,
  onGo,
  onClose,
}: {
  customerName: string;
  issuer: string;
  /** ยอดรวมทั้งสิ้น (บาท) */
  total: number;
  onGo: () => void;
  onClose: () => void;
}) {
  return (
    <KvSheet
      title="ออกเลขที่เอกสาร"
      rows={[
        ["ผู้สนใจ", customerName],
        ["ออกในนาม", issuer],
        ["ยอดรวม", `${baht(total)} บาท`],
      ]}
      go="ออกเลขที่เอกสาร"
      onGo={onGo}
      onClose={onClose}
    >
      <p className="mt-4 rounded-[11px] bg-[var(--destructive-soft)] px-3.5 py-3 text-[12.5px] leading-relaxed font-semibold text-destructive">
        ออกเลขที่แล้วย้อนกลับไม่ได้ ใบนี้จะแก้ไขหรือลบไม่ได้อีก ถ้าต้องแก้ต้องออกใบใหม่เป็นเลขใหม่
        <span className="mt-1 block font-normal">
          ยังไม่พร้อมก็กดปิดเพื่อกลับไปแก้ในฟอร์มต่อ ใบนี้ยังไม่ถูกบันทึก
        </span>
      </p>
    </KvSheet>
  );
}

/**
 * ลูกค้าปฏิเสธ — กดบันทึกได้อย่างเดียว ที่เหลือระบบอนุมานเอง
 * เหตุผลเลือกจากรายการ "เหตุผลที่ลูกค้าปฏิเสธใบเสนอราคา" ในหน้าตั้งค่าระบบ (quoteReject)
 * เพื่อให้รายงาน "เหตุผลที่ไม่ตกลง" นับหมวดเดียวกันรวมกัน ไม่แยกตามข้อความที่พิมพ์ต่างกัน (SAL-P28)
 * ถ้ามีหมายเหตุ ต่อท้ายหมวดด้วย " — " ตามแบบเดียวกับกล่องปฏิเสธผู้สนใจ
 */
export function RejectQuotationDialog({
  quotation,
  customerName,
  onClose,
}: {
  quotation: Quotation;
  customerName: string;
  onClose: () => void;
}) {
  const [reason, setReason] = useState("");
  const addReason = useAddOption({ list: "quoteReject" }, setReason);
  const [note, setNote] = useState("");
  /* ฐานข้อมูลไม่รับการบันทึก ต้องค้างกล่องไว้แล้วบอกเหตุ (รายงานปัญหา SAL-P17) */
  const [failed, setFailed] = useState("");
  return (
    <KvSheet
      title="บันทึกว่าลูกค้าปฏิเสธ"
      rows={[
        ["ใบเสนอราคา", quotation.no],
        ["ผู้สนใจ", customerName],
      ]}
      go="บันทึก"
      failed={failed}
      ready={!!reason}
      onGo={async () => {
        if (!reason) return setFailed("ใส่เหตุผลก่อนบันทึก");
        setFailed("");
        /* หมวดจากรายการตั้งค่า + หมายเหตุ (ถ้ามี) — รายงานนับตามหมวดส่วนหน้า */
        const why = note.trim() ? `${reason} — ${note.trim()}` : reason;
        const w = await rejectQuotation(quotation.id, why);
        if (w) return setFailed(w);
        onClose();
      }}
      onClose={onClose}
    >
      <Field label="เหตุผลที่ลูกค้าไม่เอา" required>
        <select
          value={reason}
          onChange={(e) => {
            if (!addReason.pick(e.target.value)) setReason(e.target.value);
            if (failed) setFailed("");
          }}
          className="field-control cursor-pointer"
        >
          <option value="">— เลือกเหตุผล —</option>
          {optionsOf("quoteReject").map((r) => (
            <option key={r}>{r}</option>
          ))}
          {addReason.option}
        </select>
      </Field>
      {addReason.dialog}

      <Field label="รายละเอียดเพิ่มเติม" labelNote="ถ้ามี">
        <textarea
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="เช่น ราคาสูงกว่าคู่แข่ง หรือเลื่อนโครงการออกไป"
          className="field-control h-[72px] resize-y py-2.5 leading-relaxed"
        />
      </Field>
      {failed.trim() && <p className="mt-1.5 text-[12.5px] text-destructive">{failed}</p>}
    </KvSheet>
  );
}

/**
 * ส่งใบเสนอราคาไปวางบิล = หลักฐานว่าลูกค้าตกลง ระบบสร้างดีลให้ตอนนั้น (acceptQuotationFlow)
 * list = จากหน้ารายการ (เตือนใบอื่นของลูกค้ารายเดียวกันที่ยังไม่ได้ส่ง) · view = จากหน้าเอกสาร
 */
export function BillQuotationDialog({
  quotation,
  customerName,
  variant = "list",
  onClose,
  onDone,
}: {
  quotation: Quotation;
  customerName: string;
  variant?: "list" | "view";
  onClose: () => void;
  onDone?: (dealNo: string) => void;
}) {
  const crm = useCrm();
  const today = todayIso();
  const total = `${baht(quotationTotals(quotation).grand)} บาท`;
  /* ลูกค้ารายเดียวกันอาจมีใบที่ยังไม่ได้ส่งหลายใบ เตือนให้เช็กก่อนว่าส่งถูกใบ */
  const others = crm.quotations.filter(
    (x) =>
      x.customerCode === quotation.customerCode &&
      x.id !== quotation.id &&
      canBillQuotation(x, crm.deals.some((d) => d.quotationNo === x.no), today),
  );
  const rows: [string, React.ReactNode][] =
    variant === "view"
      ? [
          ["ใบเสนอราคา", quotation.no],
          ["ลูกค้า", customerName],
          ["มูลค่า", total],
        ]
      : [
          ["ใบเสนอราคา", quotation.no],
          ["ผู้สนใจ", customerName],
          ["ยอดรวม", total],
        ];
  if (variant === "list" && others.length)
    rows.push([
      "ใบอื่นของลูกค้ารายนี้ที่ยังไม่ได้ส่ง",
      <>
        {others.map((x) => (
          <span key={x.id} className="block">
            {x.no} ยอด {baht(quotationTotals(x).grand)} บาท
          </span>
        ))}
      </>,
    ]);
  const [failed, setFailed] = useState("");

  return (
    <KvSheet
      title={variant === "view" ? "ส่งใบเสนอราคานี้ไปวางบิล" : "ส่งใบเสนอราคาไปวางบิล"}
      failed={failed}
      rows={rows}
      go="ส่งไปวางบิล"
      onGo={() => {
        void acceptQuotationFlow(quotation.id).then((got) => {
          /*
           * ของเดิมปิดกล่องทิ้งทุกกรณี ฐานข้อมูลไม่รับก็เงียบ ไม่มีอะไรขึ้นเลย
           * ตอนนี้ถ้าไม่รับ กล่องค้างไว้แล้วบอกเหตุผล ผู้ใช้จะได้รู้ว่าต้องทำอะไรต่อ (รอบที่ 326)
           */
          if (typeof got !== "string") {
            setFailed(CRM_REASON[got.reason] ?? "ส่งไปวางบิลไม่สำเร็จ โหลดหน้าใหม่แล้วลองอีกครั้ง");
            return;
          }
          onClose();
          if (got) onDone?.(got);
        });
      }}
      onClose={onClose}
    >
      {failed && (
        <p role="status" className="mt-3 rounded-[11px] bg-[var(--destructive-soft)] px-3.5 py-2.5 text-[12.5px] font-semibold text-destructive">
          ส่งไปวางบิลไม่สำเร็จ: {failed}
        </p>
      )}
    </KvSheet>
  );
}
