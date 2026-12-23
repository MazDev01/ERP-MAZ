"use client";

/*
 * ดีล (ต้นแบบ dose-erp-maz/ceo-deals.html) — ใช้ทั้งฝ่ายขาย (/deals) และ CEO ดูอย่างเดียว (/ceo/deals)
 *
 * ใบงานย้ายไปเป็นโปรเจคในระบบ PM แล้ว หน้านี้จึงเหลือเฉพาะเหตุผลตอนยกเลิกดีล และสัญญาที่แนบไว้
 * กดแถวที่ยกเลิกหรือมีสัญญา = กางรายละเอียดใต้แถว · กดเลขใบเสนอราคา = เปิดเอกสาร
 * ปุ่มท้ายแถว: แนบสัญญา (ฝ่ายขายแนบ แนบเพิ่มได้ตลอด ลบไม่ได้) · ยกเลิกดีล (เฉพาะก่อนลูกค้าจ่ายเงิน)
 * มุมมอง CEO ซ่อนเฉพาะปุ่มยกเลิกดีลด้วย data-ceo-hide — ปุ่มแนบสัญญายังอยู่ตามต้นแบบ ceo-deals.html
 * (ซ่อนแค่ data-cxl) และเลขใบเสนอราคาพาไปหน้าเอกสารของ CEO เอง
 */

import { useProfile } from "@/lib/profile-data";
import Link from "next/link";
import { Fragment, useMemo, useState } from "react";
import { useFindParam } from "@/lib/deep-link";
import { DEAL_STATUS, type Deal, type DealContract, type DealStatus } from "@/lib/crm-data";
import { attachContract, useCrm } from "@/lib/crm-store";
import { fileReject, openFileInTab } from "@/lib/supabase/files";
import { dealPaid, useAcc } from "@/lib/acc-store";
import { billingOf, dealTrack } from "@/lib/flow";
import { usePm } from "@/lib/pm-store";
import { baht, initials, thaiDate, todayIso } from "@/lib/format";
import { useRole } from "@/lib/role";
import { contractsOf, useContracts } from "@/lib/contract-store";
import { BanIcon, CalendarIcon, FileIcon, PaperclipIcon } from "./icons";
import { CancelDealDialog } from "./cancel-deal-dialog";
import { Sheet } from "./lead-dialogs";
import { Pager, SearchBox, TabStrip, Who, usePaged } from "./sales-ui";
import { ThaiDatePicker } from "./thai-date-picker";
import "@/styles/mobile/deals.css";

/* ที่อยู่หน้าต่าง ๆ ของดีล แยกตามฝั่งที่เปิด — CEO อยู่ใต้ /ceo (ผู้ใช้สั่ง 14-15 ต.ค. 2569) */
export const dealsHref = (ceo: boolean) => (ceo ? "/ceo/deals" : "/deals");
export const dealHref = (no: string, ceo: boolean) =>
  ceo ? `/ceo/sales/deals/${encodeURIComponent(no)}` : `/deals/${encodeURIComponent(no)}`;
export const contractHref = (no: string, ceo: boolean) =>
  ceo ? `/ceo/sales/contracts/${encodeURIComponent(no)}` : `/deals/${encodeURIComponent(no)}/contract`;

/**
 * ปุ่มใบสัญญาบนหัวหน้ารายละเอียดดีล
 * มีสัญญาแล้ว → ดูใบสัญญา (ทุกคนที่เปิดหน้านี้ได้) · ยังไม่มี → ออกใบสัญญา เฉพาะฝ่ายขาย
 * ลูกค้ายังไม่ชำระงวดแรก → ปุ่มกดไม่ได้ พร้อมบอกเหตุผล
 */
export function ContractAction({ deal: d, ceo }: { deal: Deal; ceo: boolean }) {
  const all = useContracts();
  const acc = useAcc();
  const role = useRole();
  const has = contractsOf(all, d.no).length > 0;
  const cls = "btn glass-thin btn-mini whitespace-nowrap";
  if (has) {
    return (
      <Link href={contractHref(d.no, ceo)} className={cls}>
        <FileIcon className="size-3.5" strokeWidth={2} />
        ดูใบสัญญา
      </Link>
    );
  }
  if (ceo || role !== "sales" || d.status !== "ปิดการขาย") return null;
  if (!dealPaid(acc, d.no)) {
    return (
      <button
        type="button"
        className={cls}
        disabled
        title="ยังไม่ได้รับเงินงวดแรก"
        aria-label="ออกใบสัญญา — ยังไม่ได้รับเงินงวดแรก"
      >
        <FileIcon className="size-3.5" strokeWidth={2} />
        ออกใบสัญญา
      </button>
    );
  }
  return (
    <Link href={contractHref(d.no, ceo)} className={cls}>
      <FileIcon className="size-3.5" strokeWidth={2} />
      ออกใบสัญญา
    </Link>
  );
}

/** บอกฝ่ายขายว่าทำไมยังออกใบสัญญาไม่ได้ — ลูกค้ายังไม่ชำระงวดแรก (ผู้ใช้สั่ง 14 ต.ค. 2569) */
export function ContractHint({ deal: d, ceo }: { deal: Deal; ceo: boolean }) {
  const all = useContracts();
  const acc = useAcc();
  const role = useRole();
  if (ceo || role !== "sales" || d.status !== "ปิดการขาย" || dealPaid(acc, d.no)) return null;
  if (contractsOf(all, d.no).length) return null;
  return (
    <p className="text-[12.5px] text-[var(--warning)]">
      ยังไม่ได้รับเงินงวดแรก — ออกใบสัญญาได้หลังลูกค้าชำระงวดแรก
    </p>
  );
}

const PER_PAGE = 7;

type TabKey = "all" | DealStatus;

const TABS: { key: TabKey; label: string }[] = [
  { key: "all", label: "ทั้งหมด" },
  { key: "ปิดการขาย", label: "ปิดการขาย" },
  { key: "ยกเลิก", label: "ยกเลิก" },
];

export function DealsPage({ ceo = false }: { ceo?: boolean }) {
  const crm = useCrm();
  const acc = useAcc();
  const [tab, setTab] = useState<TabKey>("all");
  /* ลิงก์จากหน้าอื่นเจาะมาที่ดีลเดียวได้ด้วย ?find=<เลขที่> */
  const find = useFindParam();
  const [query, setQuery] = useState(find);
  const [open, setOpen] = useState<Record<string, boolean>>(() => (find ? { [find]: true } : {}));
  const [cancelling, setCancelling] = useState<string | null>(null);
  const [attaching, setAttaching] = useState<string | null>(null);

  const nameOf = useMemo(() => new Map(crm.customers.map((c) => [c.code, c.name])), [crm.customers]);

  const scoped = useMemo(() => {
    const q = query.trim().toLowerCase();
    return crm.deals.filter((d) => {
      if (!q) return true;
      const name = nameOf.get(d.customerCode) ?? "";
      return `${d.no} ${name} ${d.customerCode} ${d.quotationNo}`.toLowerCase().includes(q);
    });
  }, [crm.deals, query, nameOf]);

  const rows = tab === "all" ? scoped : scoped.filter((d) => d.status === tab);
  const paged = usePaged(rows, PER_PAGE);

  const counts: Record<string, number> = { all: scoped.length };
  for (const t of TABS.slice(1)) counts[t.key] = scoped.filter((d) => d.status === t.key).length;

  /* ยอดท้ายตารางสรุปตามสิ่งที่กรองอยู่ตรงหน้า จะได้ตรงกับตัวเลขที่เห็นในตาราง */
  const filteredTotal = rows.reduce((sum, d) => sum + d.total, 0);

  /* ยกเลิกได้ที่หน้านี้เฉพาะดีลที่ยังไม่รับเงิน — รับเงินแล้วต้องให้ฝ่ายบัญชียกเลิกที่หน้าวางบิล */
  const canCancel = (d: Deal) => d.status === "ปิดการขาย" && !dealPaid(acc, d.no);
  /* ใบสัญญาที่ระบบออก — เปิดได้เฉพาะดีลที่ยังเดินอยู่และลูกค้าชำระงวดแรกแล้ว (ด่านเดียวกับหน้าใบสัญญา) */
  const canContract = (d: Deal) => !ceo && d.status === "ปิดการขาย" && dealPaid(acc, d.no);
  /* กางได้เฉพาะแถวที่มีอะไรให้ดู — ยกเลิก/ไม่ตกลง (เหตุผล) หรือมีสัญญา */
  const canOpen = (d: Deal) => d.status !== "ปิดการขาย" || (d.contracts?.length ?? 0) > 0;
  const quoHref = (no: string) =>
    ceo ? `/ceo/sales/quotations/${encodeURIComponent(no)}` : `/quotations/${encodeURIComponent(no)}`;

  const cancelRow = cancelling ? crm.deals.find((d) => d.no === cancelling) : undefined;
  const attachRow = attaching ? crm.deals.find((d) => d.no === attaching) : undefined;

  return (
    <div className="deals-m space-y-4">
      <div className="bar">
        <div>
          <h1>ดีล</h1>
          <p>พบ {rows.length} ดีล</p>
        </div>
        <div className="tools w-full sm:w-auto">
          <SearchBox
            value={query}
            onChange={(v) => {
              setQuery(v);
              paged.setPage(1);
            }}
            placeholder="ค้นหาเลขที่ดีล ใบเสนอราคา หรือลูกค้า"
          />
        </div>
      </div>

      <section className="panel glass flex flex-col">
        <div className="strip">
          <TabStrip
            tabs={TABS}
            value={tab}
            counts={counts}
            onChange={(k) => {
              setTab(k);
              paged.setPage(1);
            }}
          />
        </div>

        {/* มือถือ: การ์ดดีลแบบย่อ ปุ่มมีข้อความกำกับให้กดง่าย แทนตารางที่แปลงเป็นการ์ด */}
        <DealCards
          list={paged.list}
          empty={crm.deals.length === 0}
          nameOf={nameOf}
          open={open}
          canOpen={canOpen}
          canCancel={canCancel}
          ceo={ceo}
          quoHref={quoHref}
          onToggle={(no) => setOpen((o) => ({ ...o, [no]: !o[no] }))}
          onAttach={setAttaching}
          onCancel={setCancelling}
        />

        <div className="scroll-stable min-h-0 flex-1 overflow-auto max-md:hidden">
          <table className="data-table cards-sm min-w-[900px]">
            <thead>
              <tr>
                <th style={{ width: 140 }}>เลขที่ดีล</th>
                <th style={{ width: "27%" }}>ลูกค้า</th>
                <th style={{ width: 138 }}>อ้างอิงใบเสนอราคา</th>
                <th style={{ width: "17%" }}>ส่งมอบ</th>
                {/* หน่วยอยู่ที่หัวคอลัมน์ ช่องตัวเลขจะได้ไม่ยาวจนตกบรรทัด */}
                <th className="r" style={{ width: "15%" }}>
                  มูลค่าดีล (บาท)
                </th>
                <th style={{ width: 112 }}>สถานะ</th>
                <th style={{ width: 56 }} />
              </tr>
            </thead>
            <tbody>
              {paged.list.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-[50px] text-center text-muted-foreground">
                    {crm.deals.length === 0
                      ? "ยังไม่มีดีลในระบบ — ดีลจะขึ้นที่นี่เมื่อลูกค้าตอบรับใบเสนอราคา"
                      : "ไม่พบดีลที่ตรงกับเงื่อนไข"}
                  </td>
                </tr>
              ) : (
                paged.list.map((d) => {
                  const cons = d.contracts ?? [];
                  const isOpen = Boolean(open[d.no]) && canOpen(d);
                  return (
                    <Fragment key={d.id}>
                      <tr
                        className={isOpen ? "open" : ""}
                        style={{ cursor: canOpen(d) ? "pointer" : undefined }}
                        onClick={() => canOpen(d) && setOpen((o) => ({ ...o, [d.no]: !o[d.no] }))}
                      >
                        <td data-label="เลขที่ดีล" className="num muted whitespace-nowrap">
                          {/* กดเลขที่ดีล = เปิดหน้ารายละเอียดดีล (แฟ้มเอกสารทั้งหมดของดีลอยู่ที่นั่น)
                              ผู้บริหารมีหน้าของตัวเองใต้ /ceo/sales แล้ว (รอบที่ 147) ไม่ใช่การข้ามไปหน้าของฝ่ายขาย */}
                          <Link
                            href={dealHref(d.no, ceo)}
                            onClick={(e) => e.stopPropagation()}
                            className="hover:text-primary hover:underline"
                          >
                            {d.no}
                          </Link>
                          {cons.length > 0 && (
                            <span className="mt-[3px] block text-[11.5px] text-muted-foreground">
                              มีสัญญา {cons.length} ฉบับ
                            </span>
                          )}
                        </td>
                        <td data-label="ลูกค้า">
                          <Who name={nameOf.get(d.customerCode) ?? d.customerCode} sub={d.customerCode} />
                        </td>
                        <td data-label="อ้างอิงใบเสนอราคา" className="num muted whitespace-nowrap">
                          {d.quotationNo ? (
                            <Link
                              href={quoHref(d.quotationNo)}
                              onClick={(e) => e.stopPropagation()}
                              className="hover:text-primary hover:underline"
                            >
                              {d.quotationNo}
                            </Link>
                          ) : (
                            "—"
                          )}
                        </td>
                        <td data-label="ส่งมอบ" className="num muted">
                          {d.delivery ? thaiDate(d.delivery) : "—"}
                        </td>
                        <td data-label="มูลค่าดีล (บาท)" className="r money">
                          {baht(d.total)}
                        </td>
                        <td data-label="สถานะ">
                          <span className={`tag ${DEAL_STATUS[d.status]}`}>
                            <i />
                            {d.status}
                          </span>
                          <WorkProgress deal={d} />
                        </td>
                        <td onClick={(e) => e.stopPropagation()}>
                          <span className="flex justify-end gap-1.5">
                            {/* ตามต้นแบบ deals.html — แนบสัญญาได้ทุกแถว รวมดีลที่ยกเลิกแล้ว (เก็บเป็นหลักฐาน) */}
                            {canContract(d) && (
                              <Link
                                href={`/deals/${encodeURIComponent(d.no)}/contract`}
                                className="iconbtn glass-thin"
                                aria-label={`ใบสัญญา ${d.no}`}
                                title="ใบสัญญา"
                              >
                                <FileIcon className="size-3.5" strokeWidth={2} />
                              </Link>
                            )}
                            <button
                              type="button"
                              className="iconbtn glass-thin"
                              onClick={() => setAttaching(d.no)}
                              aria-label={`แนบสัญญา ${d.no}`}
                              title="แนบสัญญา"
                            >
                              <PaperclipIcon className="size-3.5" strokeWidth={2} />
                            </button>
                            {canCancel(d) && (
                              <button
                                type="button"
                                className="iconbtn glass-thin hover:!border-destructive hover:!text-destructive"
                                data-ceo-hide
                                onClick={() => setCancelling(d.no)}
                                aria-label={`ยกเลิกดีล ${d.no}`}
                                title="ยกเลิกดีล"
                              >
                                <BanIcon className="size-3.5" strokeWidth={2.2} />
                              </button>
                            )}
                          </span>
                        </td>
                      </tr>
                      {isOpen && (
                        <tr className="sub">
                          <td colSpan={7}>
                            <SubRow deal={d} />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        <div className="foot flex-col items-stretch gap-3 text-center sm:flex-row sm:items-center sm:text-left">
          <span>{paged.range("ดีล")}</span>
          <span className="sum">
            มูลค่ารวมที่กรอง<b>{baht(filteredTotal)}</b> บาท
          </span>
          {/* ไม่มีผลลัพธ์ก็ไม่ต้องแสดงปุ่มแบ่งหน้า ตาม mockup */}
          {paged.list.length > 0 && (
            <Pager page={paged.page} maxPage={paged.maxPage} onChange={paged.setPage} />
          )}
        </div>
      </section>

      {cancelRow && (
        <CancelDealDialog
          dealNo={cancelRow.no}
          cus={nameOf.get(cancelRow.customerCode) ?? cancelRow.customerCode}
          total={cancelRow.total}
          by="ฝ่ายขาย"
          onClose={() => {
            setOpen((o) => ({ ...o, [cancelRow.no]: true }));
            setCancelling(null);
          }}
        />
      )}
      {attachRow && (
        <ContractDialog
          deal={attachRow}
          cus={nameOf.get(attachRow.customerCode) ?? attachRow.customerCode}
          onClose={() => setAttaching(null)}
          onDone={() => {
            setOpen((o) => ({ ...o, [attachRow.no]: true }));
            setAttaching(null);
          }}
        />
      )}
    </div>
  );
}

/*
 * ความคืบหน้าของงานใต้สถานะ (ผู้ใช้กำหนด 23 ก.ย. 2569)
 *
 * "ปิดการขาย" คือสถานะของดีล ไม่ใช่สถานะของงาน ฝ่ายขายเป็นคนที่ลูกค้าโทรหา
 * จึงต้องเห็นว่าเก็บเงินไปกี่งวดจากกี่งวด และงานอยู่ขั้นไหน โดยไม่ต้องไปถาม PM หรือบัญชี
 * คิดสดจากสโตร์ของบัญชีกับ PM ผ่าน lib/flow.ts ไม่เก็บสถานะซ้ำ
 * เป็นข้อความอย่างเดียว ไม่ทำเป็นลิงก์ เพราะหน้าปลายทางเป็นหน้าของฝ่ายอื่น
 */
export function WorkProgress({ deal, className = "" }: { deal: Deal; className?: string }) {
  const acc = useAcc();
  const pm = usePm();
  /* ดีลที่ยังไม่ปิดการขายยังไม่มีงานให้ติดตาม — เหตุผลอยู่ในรายละเอียดที่กางอยู่แล้ว */
  if (deal.status !== "ปิดการขาย") return null;
  const track = dealTrack(deal.no, acc, pm);
  if (!track) return null;
  const bill = billingOf(deal.no, acc);
  const money = bill && bill.seqs > 0 ? `เก็บเงินแล้ว ${bill.paidSeqs} จาก ${bill.seqs} งวด` : "";
  return (
    <span className={`mt-1 block text-[11.5px] leading-snug text-muted-foreground ${className}`}>
      {[money, track.label].filter(Boolean).join(" · ")}
    </span>
  );
}

/**
 * รายการดีลบนมือถือ (ต้นแบบ deals.html จอ ≤760px) — การ์ดมนแยกใบ: วงกลมตัวย่อ · ชื่อลูกค้ากับมูลค่า
 * · เลขที่ดีลกับสถานะ · ปุ่มใบเสนอราคา · เส้นประ · วันส่งมอบกับปุ่มไอคอน
 * กดการ์ดที่ยกเลิกหรือมีสัญญา = กางรายละเอียดใต้การ์ด (เหมือนกดแถวในตาราง)
 * หน้าตาอยู่ใน styles/mobile/deals.css
 */
function DealCards({
  list,
  empty,
  nameOf,
  open,
  canOpen,
  canCancel,
  ceo,
  quoHref,
  onToggle,
  onAttach,
  onCancel,
}: {
  list: Deal[];
  /** ทั้งระบบยังไม่มีดีลเลย (ไม่ใช่แค่ตัวกรองไม่ตรง) */
  empty?: boolean;
  nameOf: Map<string, string>;
  open: Record<string, boolean>;
  canOpen: (d: Deal) => boolean;
  canCancel: (d: Deal) => boolean;
  ceo: boolean;
  quoHref: (no: string) => string;
  onToggle: (no: string) => void;
  onAttach: (no: string) => void;
  onCancel: (no: string) => void;
}) {
  if (!list.length) {
    return (
      <p className="px-5 py-12 text-center text-muted-foreground md:hidden">
        {empty ? "ยังไม่มีดีลในระบบ — ดีลจะขึ้นที่นี่เมื่อลูกค้าตอบรับใบเสนอราคา" : "ไม่พบดีลที่ตรงกับเงื่อนไข"}
      </p>
    );
  }
  return (
    <ul className="dl-rows md:hidden">
      {list.map((d) => {
        const cons = d.contracts ?? [];
        const can = canOpen(d);
        const isOpen = Boolean(open[d.no]) && can;
        const name = nameOf.get(d.customerCode) ?? d.customerCode;
        return (
          /* การ์ดที่กางได้ต้องเป็นปุ่มในสายตาโปรแกรมอ่านหน้าจอ li เปล่า ๆ รับ aria-expanded ไม่ได้ */
          <li
            key={d.id}
            className="dl-card"
            style={{ cursor: can ? "pointer" : undefined }}
            role={can ? "button" : undefined}
            tabIndex={can ? 0 : undefined}
            aria-expanded={can ? isOpen : undefined}
            onKeyDown={(e) => {
              if (!can || (e.key !== "Enter" && e.key !== " ")) return;
              e.preventDefault();
              onToggle(d.no);
            }}
            onClick={() => can && onToggle(d.no)}
          >
            <span className="dl-av" aria-hidden>
              {initials(name)}
            </span>
            <b className="dl-cus">{name}</b>
            <span className="dl-amt num">{baht(d.total)} ฿</span>
            <span className="dl-no num">
              {/* ผู้บริหารบนมือถือก็ต้องเข้าหน้ารายละเอียดดีลของตัวเองได้ เหมือนบนคอม (รายงานปัญหา EXE-P06) */}
              <Link href={dealHref(d.no, ceo)} onClick={(e) => e.stopPropagation()}>
                {d.no}
              </Link>
              {cons.length > 0 && <span className="dl-has">มีสัญญา {cons.length} ฉบับ</span>}
            </span>
            <span className={`dl-st tag ${DEAL_STATUS[d.status]}`}>
              <i />
              {d.status}
            </span>
            <span className="dl-pg">
              <WorkProgress deal={d} />
            </span>
            <span className="dl-quo">
              {d.quotationNo ? (
                <Link href={quoHref(d.quotationNo)} className="num" onClick={(e) => e.stopPropagation()}>
                  {d.quotationNo}
                </Link>
              ) : (
                <span>ไม่มีใบเสนอราคา</span>
              )}
            </span>
            <span className="dl-deli num">
              <CalendarIcon strokeWidth={2} />
              ส่งมอบ {d.delivery ? thaiDate(d.delivery) : "—"}
            </span>
            <span className="dl-act" onClick={(e) => e.stopPropagation()}>
              {/* แนบสัญญาได้ทุกดีล รวมดีลที่ยกเลิกแล้ว (เก็บเป็นหลักฐาน) */}
              <button
                type="button"
                className="iconbtn glass-thin"
                onClick={() => onAttach(d.no)}
                aria-label={`แนบสัญญา ${d.no}`}
                title="แนบสัญญา"
              >
                <PaperclipIcon className="size-4" strokeWidth={2} />
              </button>
              {canCancel(d) && (
                <button
                  type="button"
                  className="iconbtn glass-thin hover:!border-destructive hover:!text-destructive"
                  data-ceo-hide
                  onClick={() => onCancel(d.no)}
                  aria-label={`ยกเลิกดีล ${d.no}`}
                  title="ยกเลิกดีล"
                >
                  <BanIcon className="size-4" strokeWidth={2.2} />
                </button>
              )}
            </span>
            {isOpen && (
              <div className="dl-sub" onClick={(e) => e.stopPropagation()}>
                <SubCard deal={d} />
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** รายละเอียดที่กางในการ์ดมือถือ — ข้อมูลเดียวกับ SubRow แต่เรียงลงเป็นแถว ไม่ต้องเลื่อนตารางด้านข้าง */
function SubCard({ deal: d }: { deal: Deal }) {
  const cons = d.contracts ?? [];
  return (
    <div className="mt-2 space-y-3 rounded-[10px] border border-border px-3.5 py-3">
      {d.status !== "ปิดการขาย" && (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5">
          {d.status === "ยกเลิก" && (
            <>
              <Cx k="ยกเลิกเมื่อ" v={d.cancelled ? thaiDate(d.cancelled.at.slice(0, 10)) : "—"} />
              <Cx k="ยกเลิกโดย" v={d.cancelled?.by || "—"} />
            </>
          )}
          <div className="col-span-2">
            <Cx k="เหตุผล" v={d.cancelled?.why || d.lostReason || "—"} />
          </div>
          {d.cancelled?.note ? (
            <div className="col-span-2">
              <Cx k="บันทึกเพิ่มเติม" v={d.cancelled.note} />
            </div>
          ) : null}
        </dl>
      )}
      {cons.length > 0 && (
        <div>
          <p className="text-[11.5px] font-semibold text-muted-foreground">สัญญา</p>
          <ul className="mt-1.5 divide-y divide-border">
            {cons.map((c, i) => (
              <li key={i} className="py-2 text-[12.5px]">
                <div className="flex items-start justify-between gap-2">
                  <ContractName c={c} className="min-w-0 font-semibold break-all" />
                  <span className="inline-flex h-[22px] shrink-0 items-center rounded-full bg-[#f1f2f5] px-[9px] text-[11.5px] font-semibold text-[#6b7280]">
                    {contractTag(c)}
                  </span>
                </div>
                <p className="mt-0.5 text-muted-foreground">
                  {c.no || "ไม่ได้ระบุเลขที่"} · เซ็น {c.signed ? thaiDate(c.signed) : "—"}
                </p>
                <p className="text-muted-foreground">
                  แนบโดย {c.by} {thaiDate(c.at)}
                </p>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** รายละเอียดใต้แถว — เหตุผลที่ยกเลิก/ไม่ตกลง แล้วตามด้วยสัญญาที่แนบไว้ */
function SubRow({ deal: d }: { deal: Deal }) {
  const cons = d.contracts ?? [];
  return (
    <div className="subwrap">
      {d.status !== "ปิดการขาย" && (
        <dl className="mt-1.5 mb-1 flex flex-wrap gap-x-7 gap-y-2.5">
          {d.status === "ยกเลิก" && (
            <>
              <Cx k="ยกเลิกเมื่อ" v={d.cancelled ? thaiDate(d.cancelled.at.slice(0, 10)) : "—"} />
              <Cx k="ยกเลิกโดย" v={d.cancelled?.by || "—"} />
            </>
          )}
          <Cx k="เหตุผล" v={d.cancelled?.why || d.lostReason || "—"} />
          {d.cancelled?.note ? <Cx k="บันทึกเพิ่มเติม" v={d.cancelled.note} /> : null}
        </dl>
      )}
      {cons.length > 0 && (
        <>
          <p className="subttl">สัญญา</p>
          <table className="inner">
            <tbody>
              {cons.map((c, i) => (
                <tr key={i}>
                  <td>
                    <ContractName c={c} className="block font-semibold" />
                    <span className="block text-[11.5px] text-muted-foreground">
                      {c.no || "ไม่ได้ระบุเลขที่"}
                    </span>
                  </td>
                  <td className="whitespace-nowrap">เซ็น {c.signed ? thaiDate(c.signed) : "—"}</td>
                  <td className="whitespace-nowrap">
                    แนบโดย {c.by} {thaiDate(c.at)}
                  </td>
                  <td className="c">
                    <span className="inline-flex h-[22px] items-center rounded-full bg-[#f1f2f5] px-[9px] text-[11.5px] font-semibold text-[#6b7280]">
                      {contractTag(c)}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}

function Cx({ k, v }: { k: string; v: string }) {
  return (
    <div>
      <dt className="text-[11.5px] font-semibold text-muted-foreground">{k}</dt>
      <dd className="mt-0.5 text-[13.5px]">{v}</dd>
    </div>
  );
}

/** ป้ายของสัญญาที่แนบ — ไฟล์จริง/ลิงก์/แค่ชื่อ ไม่ยัด "ไฟล์ PDF" ให้รายการที่ไม่มีไฟล์ (SAL-P21) */
function contractTag(c: DealContract) {
  if (c.path) return "ไฟล์แนบ";
  if (c.url) return "ลิงก์";
  return "ชื่อไฟล์";
}

/**
 * ชื่อสัญญาที่กดเปิดได้ — มีไฟล์จริงเปิดจากถัง (ลิงก์ชั่วคราว) · มีลิงก์เปิดลิงก์ ·
 * มีแค่ชื่อแสดงเป็นข้อความเฉย ๆ (ไม่มีอะไรให้เปิด)
 */
function ContractName({ c, className }: { c: DealContract; className: string }) {
  if (c.path) {
    const p = c.path;
    return (
      <button
        type="button"
        onClick={() => void openFileInTab(p)}
        className={`${className} text-left text-primary hover:underline`}
      >
        {c.name}
      </button>
    );
  }
  if (c.url) {
    return (
      <a href={c.url} target="_blank" rel="noopener noreferrer" className={`${className} text-primary hover:underline`}>
        {c.name}
      </a>
    );
  }
  return <b className={className}>{c.name}</b>;
}

/** แนบสัญญา — ต้องมีชื่อไฟล์หรือลิงก์อย่างใดอย่างหนึ่ง เลขที่และวันที่เซ็นไม่บังคับ */
function ContractDialog({
  deal,
  cus,
  onClose,
  onDone,
}: {
  deal: Deal;
  cus: string;
  onClose: () => void;
  onDone: () => void;
}) {
  /* ชื่อคนที่ล็อกอินอยู่จริง (รอบที่ 163) */
  const me = useProfile();
  const [no, setNo] = useState("");
  const [signed, setSigned] = useState("");
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [pick, setPick] = useState(false);
  const [warn, setWarn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  const today = todayIso();

  function chooseFile(f: File | null) {
    setWarn(false);
    setFailed("");
    if (!f) return setFile(null);
    /* เตือนชนิด/ขนาดตั้งแต่ตอนเลือก ไม่ปล่อยให้ไปหายตอนอัปโหลด */
    const bad = fileReject(f);
    if (bad) {
      setFile(null);
      setFailed(bad);
      return;
    }
    setFile(f);
  }

  async function save() {
    const n = name.trim();
    const u = url.trim();
    /* รับไฟล์จริง หรือลิงก์ หรืออย่างน้อยชื่อไฟล์ — อย่างใดอย่างหนึ่ง */
    if (!file && !n && !u) return setWarn(true);
    setBusy(true);
    setFailed("");
    /* ไฟล์จริงมาก่อน แล้วลิงก์ สุดท้ายชื่อไฟล์เปล่า ๆ (เก็บไว้เป็นบันทึก) */
    const why =
      (await attachContract(
        deal.no,
        {
          no: no.trim(),
          signed,
          kind: file || !u ? "pdf" : "link",
          name: file ? file.name : u || n,
          url: file ? "" : u,
          /* คนที่ล็อกอินอยู่จริง ไม่ใช่ชื่อตายตัวของบทบาท (แก้รอบที่ 163) */
          by: me.name,
          at: today,
        },
        file ?? undefined,
      )) || "";
    setBusy(false);
    if (why) {
      setFailed(why);
      return;
    }
    onDone();
  }

  const input = "field-control h-[38px] w-full rounded-[10px] px-3 text-[13.5px]";
  const lb = "mt-3.5 mb-1.5 block text-[12.5px] font-semibold text-muted-foreground";

  return (
    <Sheet
      title="แนบสัญญา"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn glass-thin" onClick={onClose}>
            ปิด
          </button>
          <button type="button" className="btn solid btn-solid disabled:opacity-60" disabled={busy} onClick={save}>
            {busy ? "กำลังแนบ…" : "แนบสัญญา"}
          </button>
        </>
      }
    >
      <dl className="grid gap-2 text-[13.5px] sm:grid-cols-[120px_minmax(0,1fr)] sm:gap-x-4">
        <dt className="text-[12.5px] font-semibold text-muted-foreground">ลูกค้า</dt>
        <dd className="font-semibold">{cus}</dd>
        <dt className="text-[12.5px] font-semibold text-muted-foreground">ใบเสนอราคา</dt>
        <dd className="num font-semibold">{deal.quotationNo || "—"}</dd>
      </dl>
      <label className={lb} htmlFor="con-no">
        เลขที่สัญญาของคู่สัญญา
      </label>
      <input
        id="con-no"
        className={input}
        value={no}
        onChange={(e) => setNo(e.target.value)}
        placeholder="เช่น CT-2569-0014"
      />
      <span className={lb}>วันที่เซ็น</span>
      <ThaiDatePicker
        value={signed}
        max={today}
        open={pick}
        label="วันที่เซ็น"
        clearable
        onToggle={() => setPick((v) => !v)}
        onPick={(iso) => {
          setSigned(iso);
          setPick(false);
        }}
      />
      <label className={lb} htmlFor="con-file">
        ไฟล์สัญญา (อัปโหลด)
      </label>
      <input
        id="con-file"
        type="file"
        accept=".pdf,image/jpeg,image/png,image/webp"
        className="block w-full text-[13px] file:mr-3 file:rounded-[9px] file:border-0 file:bg-[var(--muted)] file:px-3 file:py-1.5 file:text-[12.5px] file:font-semibold"
        onChange={(e) => chooseFile(e.target.files?.[0] ?? null)}
      />
      {file && (
        <p className="mt-1 text-[12px] text-muted-foreground">
          เลือกไฟล์ <b className="font-semibold text-foreground">{file.name}</b> แล้ว
        </p>
      )}
      <label className={lb} htmlFor="con-url">
        หรือลิงก์สัญญา
      </label>
      <input
        id="con-url"
        type="url"
        className={input}
        value={url}
        onChange={(e) => {
          setUrl(e.target.value);
          setWarn(false);
          setFailed("");
        }}
        placeholder="https://"
      />
      <label className={lb} htmlFor="con-name">
        หรือระบุแค่ชื่อไฟล์ (ไม่มีไฟล์แนบให้เปิด)
      </label>
      <input
        id="con-name"
        className={input}
        value={name}
        onChange={(e) => {
          setName(e.target.value);
          setWarn(false);
        }}
        placeholder="เช่น contract-siamplastic.pdf"
      />
      {warn && <p className="mt-1.5 text-[12.5px] text-destructive">อัปโหลดไฟล์ ใส่ลิงก์ หรือระบุชื่อไฟล์อย่างใดอย่างหนึ่ง</p>}
      {failed && (
        <p role="alert" className="mt-2 rounded-lg bg-[var(--destructive-soft)] px-3 py-2 text-[12.5px] leading-relaxed text-destructive">
          {failed}
        </p>
      )}
    </Sheet>
  );
}
