"use client";

import Link from "next/link";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  CLAIM_STATUS,
  VEHICLE_LABEL,
  checkClaim,
  fuelRate,
  fuelAmount,
  fuelRowMiss,
  fuelKmOver,
  kmOverWhy,
  amountOverWhy,
  otherAmountOver,
  overLimitRows,
  claimParts,
  fuelTotal,
  otherRowProblem,
  otherTotal,
  claimNeedsCeo,
  isLocked,
  type FuelMiss,
  type FuelRow,
  type Vehicle,
  type OtherRow,
} from "@/lib/expense-data";
import { optionsOf } from "@/lib/options";
import { useAddOption } from "./add-option";
import {
  holdClaimFile,
  addFuelRow,
  addOtherRow,
  removeOtherRow,
  updateOtherRow,
  claimOf,
  monthKey,
  removeFuelRow,
  setClaimField,
  submitClaim,
  updateFuelRow,
  useExpenseClaims,
  withdrawClaim,
} from "@/lib/expense-store";
import { TH_MONTHS_FULL, baht, bkkNow, pad2, thaiDate, thaiMonth as thaiMonthName, thaiStamp } from "@/lib/format";
import { useProfile } from "@/lib/profile-data";
import { hasNoApprover, useApprovalRoute, useRole } from "@/lib/role";
import {
  CheckIcon,
  ChevronLeftIcon,
  ClockIcon,
  ChevronRightIcon,
  PlusIcon,
  PrintIcon,
  RotateIcon,
  TrashIcon,
} from "./icons";
import { ApproverNote } from "./approver-note";
import { fetchMyPayLock } from "@/lib/supabase/payroll";
import { DocFiles } from "./doc-files";
import { fetchApprover } from "@/lib/supabase/approver";
import { ACCEPT_ATTR, ALLOWED_MIME, FILE_REASON, MAX_FILE_BYTES } from "@/lib/supabase/files";
import { ExpenseMobile } from "./expense-mobile";

import { DateField } from "./thai-date-picker";
/*
 * ใบเบิกมีแค่ค่าน้ำมันรถ (ERD expense_claim: fuel / other)
 * ค่าคอมมิชชั่นคิดในเงินเดือนที่ฝ่ายบุคคลคำนวณจากดีลจริงแล้ว (payroll_line) ไม่ได้เบิกผ่านใบนี้ — กันได้ซ้ำสองทาง
 */

export function ExpensePage() {
  const claims = useExpenseClaims();
  const me = useProfile();
  const today = bkkNow();
  const [view, setView] = useState(() => new Date(today.getFullYear(), today.getMonth(), 1));
  /** โชว์ที่กรอกไม่ครบหลังกดยื่นครั้งแรก ไม่ขึ้นเตือนตั้งแต่ยังไม่ได้กรอก */
  const [tried, setTried] = useState(false);
  /* เหตุที่ฐานข้อมูลไม่รับ — ขึ้นในกล่องเดียวกับที่กรอกไม่ครบ ผู้ใช้มองที่เดียว */
  const [failed, setFailed] = useState("");
  /*
   * วันปิดรอบเงินเดือนของตัวเอง — เดือนที่ปิดจ่ายไปแล้วยื่นใบเบิกไม่ได้ (รายงานปัญหา ME-P01)
   * ของเดิมย้อนเดือนไปได้ไม่จำกัดแล้วยื่นได้ แต่ผู้อนุมัติกดอนุมัติไม่ได้ ใบค้างในคิว
   */
  const [payLock, setPayLock] = useState("");
  useEffect(() => {
    let alive = true;
    void fetchMyPayLock().then((d) => {
      if (alive) setPayLock(d);
    });
    return () => {
      alive = false;
    };
  }, []);

  const month = monthKey(view);
  const claim = useMemo(() => claimOf(claims, month), [claims, month]);
  const locked = isLocked(claim.status);
  const monthLabel = `${TH_MONTHS_FULL[view.getMonth()]} ${view.getFullYear() + 543}`;

  /** เดือนหน้ายังมาไม่ถึง ไม่ให้เบิกล่วงหน้า */
  const atLatest =
    view.getFullYear() > today.getFullYear() ||
    (view.getFullYear() === today.getFullYear() && view.getMonth() >= today.getMonth());

  /* ใบนี้มีคนอนุมัติไหม — ผู้อนุมัติที่ตั้งไว้เป็นคนเดียวกับผู้ยื่นก็เท่ากับไม่มี */
  const noApprover = hasNoApprover(useRole(), "expense", useApprovalRoute());
  const check = checkClaim(claim);
  /* เดือนนี้อยู่ในรอบที่ปิดจ่ายไปแล้ว — ยื่นไปฐานข้อมูลก็ไม่รับ (รายงานปัญหา ME-P01) */
  const monthClosed = !!payLock && `${month}-01` <= payLock;
  const reasons = [
    ...check.reasons,
    ...(noApprover ? ["ใบนี้ยังไม่มีผู้อนุมัติ — ให้ผู้ดูแลระบบแก้สายอนุมัติก่อน"] : []),
    ...(monthClosed && !locked
      ? [`เดือนนี้อยู่ในรอบเงินเดือนที่ปิดจ่ายไปแล้ว (ถึง ${thaiDate(payLock)}) ยื่นย้อนหลังไม่ได้`]
      : []),
  ];
  const shown = failed ? [...reasons, failed] : reasons;
  /* ใบที่มีค่าใช้จ่ายอื่นปน ต้องขึ้นผู้บริหารทั้งใบ (รอบที่ 149) — บอกไว้ก่อนกดยื่น */
  const toCeo = claimNeedsCeo(claim.other ?? []);
  const vehicle = claim.vehicle ?? "car";
  const fuelSum = fuelTotal(claim.fuel, vehicle);
  const otherSum = otherTotal(claim.other);
  /* ค่าเดินทางเป็นคนละก้อนกับค่าน้ำมัน — ท้ายใบต้องบอกทีละก้อน (เจ้าของระบบสั่ง 8 ต.ค. 2569) */
  const part = claimParts(claim);
  /* กล่องบอกเหตุผล — กดยื่นแล้วต้องเห็นทันที ถึงจะกำลังมองตารางอยู่ก็ตาม
     (เคยขึ้นข้อความไว้เหนือตารางเฉย ๆ คนกดเลยคิดว่ากดแล้วไม่มีอะไรเกิดขึ้น) */
  const alertRef = useRef<HTMLDivElement>(null);

  /* เกินเพดานคือค่าที่ยื่นไปก็ถูกปฏิเสธแน่ ๆ — เตือนทันทีและไม่ให้กดยื่น (FE-01) */
  const overRows = overLimitRows(claim);

  function trySubmit() {
    setTried(true);
    if (reasons.length) {
      /* พาสายตาไปที่เหตุผล แล้วโฟกัสช่องแรกที่ยังไม่ครบให้เลย */
      requestAnimationFrame(() => {
        alertRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
        const box = document.querySelector<HTMLElement>("[data-miss='1']");
        const el = box?.matches("input, button")
          ? box
          : box?.querySelector<HTMLElement>("input, button");
        el?.focus({ preventScroll: true });
      });
      return;
    }
    /* ต่อฐานข้อมูลแล้วต้องรอคำตอบก่อน — ยื่นไม่ผ่านแล้วล้างคำเตือนทิ้งจะดูเหมือนยื่นสำเร็จ */
    setFailed("");
    void submitClaim(month).then((res) => {
      if (!res.ok) return setFailed(res.message);
      setTried(false);
      /* ไฟล์แนบขึ้นไม่สำเร็จต้องบอก ไม่ใช่หายเงียบ (รายงานปัญหา ME-P08) */
      if (res.fileWarn) setFailed(res.fileWarn);
    });
  }

  /* ดึงใบกลับมาแก้ — ฐานข้อมูลอาจไม่ให้ (หัวหน้าตัดสินไปแล้ว) ต้องบอกเหตุ */
  function tryWithdraw() {
    void withdrawClaim(month).then((res) => {
      if (res.ok) return setFailed("");
      setFailed(res.message);
      setTried(true);
    });
  }

  function switchMonth(step: number) {
    setView((v) => new Date(v.getFullYear(), v.getMonth() + step, 1));
    setTried(false);
  }

  return (
    <div className="space-y-4">
      {/* มือถือใช้จอของตัวเอง (ต้นแบบ expense.html · 1 ต.ค. 2569) — รายการใบเบิก → เลือกประเภท → กรอกแล้วส่ง
         ของเดิมเป็นแบบฟอร์มเต็มใบเหมือนกระดาษ ซึ่งกรอกบนมือถือยากมาก */}
      <ExpenseMobile />

      <div className="bar no-print max-md:hidden!">
        <div>
          <ApproverNote
            kind="expense"
            month={month}
            ceo={toCeo}
            kinds={(claim.other ?? []).map((r) => r.kind)}
          />
        </div>
        <div className="tools w-full flex-wrap sm:w-auto">
          <div className="mo glass-thin w-full justify-center sm:w-auto">
            <button type="button" onClick={() => switchMonth(-1)} aria-label="เดือนก่อนหน้า">
              <ChevronLeftIcon className="size-[15px]" strokeWidth={2.4} />
            </button>
            <span className="min-w-[150px]">{monthLabel}</span>
            <button
              type="button"
              disabled={atLatest}
              onClick={() => switchMonth(1)}
              aria-label="เดือนถัดไป"
            >
              <ChevronRightIcon className="size-[15px]" strokeWidth={2.4} />
            </button>
          </div>

          {/* วันที่ในใบเบิกเป็นวันที่ออกไปทำงานจริง เทียบกับบันทึกเวลาเดือนเดียวกันได้ */}
          <Link href={`/records?month=${month}`} className="btn glass-thin">
            <ClockIcon className="size-[15px]" strokeWidth={1.9} />
            เวลาทำงานเดือนนี้
          </Link>

          <button type="button" className="btn glass-thin" onClick={() => window.print()}>
            <PrintIcon className="size-[15px]" strokeWidth={1.9} />
            พิมพ์ใบเบิก
          </button>

          {claim.status === "รออนุมัติ" && (
            <button
              type="button"
              className="btn glass-thin"
              onClick={tryWithdraw}
            >
              <RotateIcon className="size-[15px]" strokeWidth={2.2} />
              ขอแก้ไข
            </button>
          )}

          {!locked && (
            <button
              type="button"
              className="btn solid btn-solid btn-block-mobile shrink-0 disabled:opacity-45"
              onClick={trySubmit}
              disabled={overRows > 0}
              title={overRows > 0 ? "มีรายการที่กรอกเกินเพดาน แก้ก่อนจึงจะยื่นได้" : undefined}
            >
              <CheckIcon className="size-[15px]" strokeWidth={2.2} />
              ส่งขออนุมัติ
            </button>
          )}
        </div>
      </div>

      {claim.status === "ไม่อนุมัติ" && claim.comment && (
        <p className="no-print max-md:hidden max-md:hidden rounded-xl border border-destructive/20 bg-[var(--destructive-soft)] px-4 py-3 text-sm text-destructive">
          ผู้อนุมัติตีกลับ: {claim.comment} — แก้ไขแล้วยื่นใหม่ได้
          {claim.decidedBy ? ` · โดย ${claim.decidedBy}` : ""}
        </p>
      )}

      {/* อนุมัติแล้วต้องเห็นว่าใครเป็นคนอนุมัติ (ผู้ใช้สั่ง 2 ธ.ค. 2569) */}
      {claim.status === "อนุมัติแล้ว" && claim.decidedBy && (
        <p className="no-print rounded-xl px-4 py-3 text-sm" style={{ background: "var(--success-soft)", color: "var(--success)" }}>
          อนุมัติโดย {claim.decidedBy}
          {claim.decidedAt ? ` · ${thaiStamp(claim.decidedAt)}` : ""}
        </p>
      )}

      {claim.status === "รออนุมัติ" && (
        /* มือถือมีแถบของตัวเองพร้อมปุ่ม "ขอแก้ไข" แล้ว — ข้อความนี้ชี้ไปที่ปุ่มของจอคอม (รายงานปัญหา ME-P03) */
        <p className="no-print max-md:hidden rounded-xl border border-[var(--warning)]/20 bg-[var(--warning-soft)] px-4 py-3 text-sm text-[var(--warning)]">
          ยื่นแล้วเมื่อ {thaiStamp(claim.submittedAt)} · แก้ไม่ได้จนกว่าจะกด “ขอแก้ไข”
          เพื่อดึงกลับมาเป็นร่าง
        </p>
      )}

      {/* ยื่นแล้วต้องเห็นไฟล์ที่แนบขึ้นระบบจริง ไม่ใช่เห็นแค่ชื่อไฟล์ตอนกรอก (รายงานปัญหา ME-P08) */}
      {claim.id && (
        <DocFiles
          kind="expense"
          claimId={claim.id}
          className="no-print flex flex-wrap items-center gap-1.5 px-1 text-[12px] max-md:hidden"
        />
      )}

      {/* ใบที่มีค่าใช้จ่ายอื่นปน ต้องขึ้นผู้บริหารทั้งใบ (รอบที่ 149 · BusinessRules ฉบับ 2) */}
      {!locked && toCeo && (
        <p className="no-print rounded-xl border border-[var(--info)]/20 bg-[var(--info-soft)] px-4 py-3 text-sm text-[var(--info)]">
          ใบนี้มีค่าใช้จ่ายอื่นนอกเหนือค่าน้ำมัน ค่าเดินทาง และค่าคอมมิชชั่น — ทั้งใบจะส่งถึงผู้บริหารเป็นผู้อนุมัติ
        </p>
      )}

      {tried && shown.length > 0 && (
        <div
          ref={alertRef}
          className="no-print max-md:hidden rounded-xl border border-destructive/20 bg-[var(--destructive-soft)] px-4 py-3 text-sm text-destructive"
          role="alert"
        >
          <b className="font-semibold">ยังยื่นไม่ได้ — ต้องแก้ {shown.length} จุด</b>
          <ul className="mt-1.5 list-disc space-y-0.5 pl-5 text-[13px]">
            {shown.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </div>
      )}

      {/* print-flex: กระดาษ A4 แนวตั้งแคบกว่าเบรกพอยต์ md แบบฟอร์มทั้งใบ (รวมช่องเซ็น)
          จึงหายตอนพิมพ์ เหลือแต่การ์ดแบบมือถือ (รายงานปัญหา ME-P16) */}
      <section className="panel glass print-flex flex flex-col max-md:hidden!">
        <div className="strip no-print">
          <div className="tabs">
            <button type="button" className="on">
              ค่าน้ำมันรถ <b>{claim.fuel.length}</b>
            </button>
          </div>
          <span className="flex items-center gap-2.5 py-2">
            <span className={`tag ${CLAIM_STATUS[claim.status]}`}>
              <i />
              {claim.status}
            </span>
            {/* ใบที่อนุมัติแล้วจ่ายคืนพร้อมเงินเดือน (ERD HR-BR-18) — บอกว่าจ่ายแล้วรอบไหน หรือยังรอรอบถัดไป */}
            {claim.status === "อนุมัติแล้ว" && (
              <span className="text-[12px] text-muted-foreground">
                {claim.paidIn
                  ? `จ่ายคืนพร้อมเงินเดือนรอบ ${thaiMonthName(claim.paidIn)} แล้ว`
                  : "รอจ่ายคืนพร้อมเงินเดือนงวดถัดไป"}
              </span>
            )}
          </span>
        </div>

          <div className="claim">
            <p className="ftitle">แบบฟอร์มขออนุมัติเบิกค่าน้ำมันรถ</p>
            <p className="fsub">
              {/* สถานะอยู่ที่ป้ายบนแถบแล้ว (ต้นแบบ) เหลือเดือนกับเลขที่ใบเบิก */}
              ประจำเดือน {monthLabel}
              {claim.no && ` · เลขที่ ${claim.no}`}
            </p>

            <div className="meta">
              <div className="mrow">
                <span>เรื่อง</span>
                {/* เรื่องของใบต้องตรงกับประเภทรถที่เลือก — ของเดิมลอกจากแบบกระดาษของมอเตอร์ไซค์
                    แล้วเขียนตายตัวทุกใบ แม้ใบนั้นเป็นรถยนต์ (รายงานปัญหา ME-P12) */}
                <b>ขออนุมัติเบิกค่าน้ำมัน{VEHICLE_LABEL[vehicle]}</b>
              </div>
              <div className="mrow">
                <span>ชื่อ – นามสกุล</span>
                <b>{me.name}</b>
              </div>
              <div className="mrow">
                <span>ตำแหน่ง</span>
                <b>{me.position}</b>
              </div>
              <div className="mrow">
                <span>แผนก</span>
                <b>{me.department}</b>
              </div>
              <div className="mrow">
                {/*
                 * ประเภทรถกำหนดอัตราต่อกิโลเมตรของทั้งใบ (เจ้าของกำหนด 11 ธ.ค. 2569)
                 *   รถยนต์ 5 บาท/กม. · มอเตอร์ไซค์ 2.5 บาท/กม.
                 * อัตราจริงอ่านจากค่าตั้งค่า ไม่ได้เขียนไว้ในหน้าจอ
                 */}
                {locked ? (
                  <>
                    <span>ประเภทรถ</span>
                    <b>{VEHICLE_LABEL[vehicle]}</b>
                  </>
                ) : (
                  <>
                    <label htmlFor="vehicle">ประเภทรถ</label>
                    <select
                      id="vehicle"
                      className="field-control"
                      value={vehicle}
                      onChange={(e) => setClaimField(month, "vehicle", e.target.value)}
                    >
                      <option value="car">{VEHICLE_LABEL.car} · {fuelRate("car")} บาท/กม.</option>
                      <option value="bike">{VEHICLE_LABEL.bike} · {fuelRate("bike")} บาท/กม.</option>
                    </select>
                  </>
                )}
              </div>
              <div className="mrow">
                {/* ใบที่ยื่นแล้วเป็นเอกสาร ป้ายทะเบียนจึงเป็นข้อความ ไม่ใช่ช่องกรอกที่พิมพ์ออกมาเป็นกรอบ */}
                {locked ? (
                  <>
                    <span>ป้ายทะเบียนรถ</span>
                    <b>{claim.plate || "—"}</b>
                  </>
                ) : (
                  <>
                    <label htmlFor="plate">ป้ายทะเบียนรถ</label>
                    <input
                      id="plate"
                      className={`field-control ${tried && claim.fuel.length && !claim.plate.trim() ? "border-destructive" : ""}`}
                      value={claim.plate}
                      placeholder="เช่น 1กก 1234 เชียงใหม่"
                      onChange={(e) => setClaimField(month, "plate", e.target.value)}
                    />
                  </>
                )}
              </div>
            </div>
            <p className="lead">ซึ่งข้าพเจ้าได้สำรองจ่ายไปก่อนในเดือนนี้ ตามรายละเอียดดังนี้</p>

            <FuelTable
              rows={claim.fuel}
              month={month}
              locked={locked}
              tried={tried}
              total={fuelSum}
              vehicle={vehicle}
            />

            {!locked && (
              <button
                type="button"
                className="btn glass-thin no-print mt-3"
                onClick={() => {
                  /* ยังไม่มีรายการ = มีแถวว่างที่เติมให้อยู่แล้ว เก็บแถวนั้นไว้ก่อนแล้วค่อยเพิ่มแถวใหม่ (ตาม mockup) */
                  if (!claim.fuel.length) addFuelRow(month, { id: `F-blank-${month}` });
                  addFuelRow(month);
                }}
              >
                <PlusIcon className="size-[15px]" strokeWidth={2.2} />
                เพิ่มรายการ
              </button>
            )}
            <p className="mt-2.5 text-[11.5px] leading-relaxed text-muted-foreground">
              {/* อัตราตามประเภทรถของใบนี้ ไม่ใช่ค่าตั้งต้น (รถยนต์) เสมอ (ME-P12) */}
              จำนวนเงินคำนวณจากระยะทาง × {fuelRate(vehicle)} บาทต่อกิโลเมตร
            </p>
            <SignBlock month={month} ceo={toCeo} kinds={(claim.other ?? []).map((r) => r.kind)} />
          </div>

        <div className="foot no-print flex-col items-stretch gap-3 text-center sm:flex-row sm:items-center sm:text-left">
          <span>
            ค่าน้ำมัน {baht(part.fuel)} บาท
            {part.travel ? ` · ค่าเดินทาง ${baht(part.travel)} บาท` : ""}
            {part.other ? ` · ค่าใช้จ่ายอื่น ${baht(part.other)} บาท` : ""}
          </span>
          {/* ยอดนี้เป็นค่าน้ำมันอย่างเดียว — ค่าคอมมิชชั่นย้ายไปคิดในเงินเดือนแล้ว
              กระดิ่งแจ้งเตือนอ่านยอดเดียวกันนี้ผ่าน claimTotal() ตัวเลขสองที่จึงตรงกัน */}
          <span className="sum sm:ml-auto">
            รวมที่ขอเบิกทั้งใบ<b>{baht(fuelSum + otherSum)}</b> บาท
          </span>
        </div>
      </section>

      {/* ค่าใช้จ่ายอื่นนอกจากค่าน้ำมัน (Full Proposal · M6) — ประเภทมาจากข้อมูลหลัก */}
      <div className="print-block max-md:hidden">
        <OtherCard rows={claim.other ?? []} month={month} locked={locked} tried={tried} total={otherSum} />
      </div>

    </div>
  );
}

function OtherCard({
  rows,
  month,
  locked,
  tried,
  total,
}: {
  rows: OtherRow[];
  month: string;
  locked: boolean;
  tried: boolean;
  total: number;
}) {
  const kinds = optionsOf("expenseKind");
  /* เพิ่มประเภทค่าใช้จ่ายใหม่ได้จากใบเบิกเลย — เพิ่มแล้วเลือกให้แถวที่กำลังกรอก */
  const [adding, setAdding] = useState("");
  /* ไฟล์หลักฐานที่แนบไม่ได้ — บอกตั้งแต่ตอนเลือก (ME-P08) */
  const [fileWarn, setFileWarn] = useState("");
  const addKind = useAddOption({ list: "expenseKind" }, (v) => adding && updateOtherRow(month, adding, { kind: v }));
  const { min, max } = monthRange(month);

  if (locked && !rows.length) return null;

  return (
    <section className="panel glass mt-4 px-4 py-4 sm:px-6 sm:py-5">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-[15px] font-bold">ค่าเดินทางและค่าใช้จ่ายอื่น</h2>
        <p className="text-[12.5px] text-muted-foreground">
          คนละส่วนกับค่าน้ำมันรถ — ค่าโดยสารที่จ่ายจริง เช่น แท็กซี่ รถทัวร์ ตั๋วเครื่องบิน ให้ลงที่นี่ พร้อมแนบหลักฐาน
        </p>
      </div>

      {rows.length === 0 ? (
        <p className="mt-3 text-[12.5px] text-muted-foreground">ยังไม่มีรายการ</p>
      ) : (
        <ul className="mt-3 grid gap-2">
          {rows.map((r, i) => {
            const why = otherRowProblem(r, month);
            /* เกินเพดานเตือนทันทีเหมือนฝั่งค่าน้ำมัน (FE-01) */
            const over = otherAmountOver(r);
            return (
              <li
                key={r.id}
                className={`grid gap-2 rounded-[12px] border bg-card p-2.5 sm:grid-cols-[minmax(0,1fr)_150px_120px_36px] ${
                  (tried || over) && why ? "border-destructive" : "border-border"
                }`}
              >
                <label className="grid gap-1 text-[12px] text-muted-foreground">
                  ประเภท
                  <select
                    value={r.kind}
                    disabled={locked}
                    aria-label={`ประเภทค่าใช้จ่ายลำดับ ${i + 1}`}
                    onChange={(e) => {
                      setAdding(r.id);
                      if (!addKind.pick(e.target.value)) updateOtherRow(month, r.id, { kind: e.target.value });
                    }}
                    className="field-control"
                  >
                    <option value="">ยังไม่ระบุ</option>
                    {kinds.map((k) => (
                      <option key={k} value={k}>
                        {k}
                      </option>
                    ))}
                    {addKind.option}
                  </select>
                </label>
                <label className="grid gap-1 text-[12px] text-muted-foreground">
                  วันที่
                  <DateField
                    value={r.date}
                    min={min}
                    max={max}
                    disabled={locked}
                    onChange={(iso) => updateOtherRow(month, r.id, { date: iso })}
                    label={`วันที่ของค่าใช้จ่ายลำดับ ${i + 1}`}
                    placeholder="เลือกวันที่"
                    className="h-[38px] rounded-[10px] text-[13.5px]"
                  />
                </label>
                <label className="grid gap-1 text-[12px] text-muted-foreground">
                  จำนวนเงิน
                  <input
                    value={r.amount}
                    disabled={locked}
                    inputMode="decimal"
                    aria-label={`จำนวนเงินของค่าใช้จ่ายลำดับ ${i + 1}`}
                    onChange={(e) => updateOtherRow(month, r.id, { amount: e.target.value })}
                    className="field-control num text-right"
                  />
                </label>
                {!locked && (
                  <button
                    type="button"
                    aria-label={`ลบค่าใช้จ่ายลำดับ ${i + 1}`}
                    className="btn glass-thin btn-mini self-end"
                    onClick={() => removeOtherRow(month, r.id)}
                  >
                    <TrashIcon className="size-4" strokeWidth={2.2} />
                  </button>
                )}
                <label className="grid gap-1 text-[12px] text-muted-foreground sm:col-span-2">
                  รายละเอียด
                  <input
                    value={r.note}
                    disabled={locked}
                    aria-label={`รายละเอียดของค่าใช้จ่ายลำดับ ${i + 1}`}
                    onChange={(e) => updateOtherRow(month, r.id, { note: e.target.value })}
                    className="field-control"
                  />
                </label>
                <label className="grid gap-1 text-[12px] text-muted-foreground sm:col-span-2">
                  หลักฐาน
                  {locked ? (
                    <span className="field-control flex items-center text-[13px]">{r.file || "ไม่ได้แนบ"}</span>
                  ) : (
                    <>
                    {/* ใบที่ดึงกลับมาแก้: บอกว่าแนบหลักฐานไว้แล้ว ไม่ต้องแนบซ้ำ เว้นแต่อยากเปลี่ยน (APV-P26) */}
                    {r.kept && !r.file && (
                      <span className="text-[11.5px] text-muted-foreground">แนบหลักฐานไว้แล้ว — เลือกไฟล์ใหม่เฉพาะเมื่อต้องการเปลี่ยน</span>
                    )}
                    <input
                      type="file"
                      accept={ACCEPT_ATTR}
                      aria-label={`ไฟล์หลักฐานของค่าใช้จ่ายลำดับ ${i + 1}`}
                      /* ชื่อไฟล์เก็บไว้โชว์บนใบ ส่วนตัวไฟล์พักไว้แล้วส่งขึ้นถังตอนกดยื่น */
                      onChange={(e) => {
                        const f = e.target.files?.[0] ?? null;
                        /*
                         * ตรวจชนิดและขนาดตั้งแต่ตอนเลือก แบบเดียวกับกล่องยื่นใบลาและกล่องโอที
                         * ของเดิมรับทุกไฟล์ แล้วตอนยื่นถังปฏิเสธเงียบ ๆ (รายงานปัญหา ME-P08)
                         */
                        const why =
                          !f
                            ? ""
                            : f.size > MAX_FILE_BYTES
                              ? FILE_REASON.too_big
                              : f.type && !ALLOWED_MIME.includes(f.type)
                                ? FILE_REASON.bad_type
                                : "";
                        setFileWarn(why ? `${f?.name} แนบไม่ได้ — ${why}` : "");
                        if (why) {
                          e.target.value = "";
                          holdClaimFile(month, r.id, null);
                          updateOtherRow(month, r.id, { file: "" });
                          return;
                        }
                        holdClaimFile(month, r.id, f);
                        updateOtherRow(month, r.id, { file: f?.name ?? "" });
                      }}
                      className="field-control py-1.5 text-[12.5px]"
                    />
                    </>
                  )}
                </label>
                {((tried && why) || over) && (
                  <p className="text-[12px] text-destructive sm:col-span-4">{over ? amountOverWhy() : why}</p>
                )}
                {fileWarn && (
                  <p role="alert" className="text-[12px] font-semibold text-destructive sm:col-span-4">
                    {fileWarn}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {addKind.dialog}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {!locked && (
          /* ปุ่มเพิ่มรายการไม่ต้องติดไปกับใบที่พิมพ์ (ตรวจการพิมพ์ 7 ต.ค. 2569) */
          <button type="button" className="btn glass-thin no-print" onClick={() => addOtherRow(month)}>
            <PlusIcon className="size-[15px]" strokeWidth={2.2} />
            เพิ่มค่าใช้จ่าย
          </button>
        )}
        <span className="sum ml-auto text-[13px]">
          รวมค่าเดินทางและค่าใช้จ่ายอื่น<b>{baht(total)}</b> บาท
        </span>
      </div>
    </section>
  );
}

/** ช่องเซ็นชื่อ — ขึ้นเฉพาะตอนพิมพ์ เพราะใบเบิกต้องมีลายเซ็นถึงจะเบิกได้ */
/*
 * ช่องเซ็นท้ายใบที่พิมพ์ออกกระดาษ
 *
 * ผู้อนุมัติต้องเป็นผู้อนุมัติจริงของใบ คนเดียวกับบรรทัด "ยื่นถึง …" (รายงานปัญหา ME-P12)
 * ของเดิมใช้ "หัวหน้างาน" จากโปรไฟล์ ซึ่งคนละแหล่งกับสายอนุมัติ และเมื่อบัญชีนั้น
 * ไม่มีสิทธิ์อ่านข้อมูลของหัวหน้า (กติกาแถว employees_read) ก็ถอยไปใช้ชื่อตัวอย่างในโปรแกรม
 * ใบที่พิมพ์ออกไปจึงมีชื่อคนที่ไม่เกี่ยวกับใบเลย — ที่นี่จึงเว้นว่างไว้ให้เซ็นแทนที่จะเดา
 */
function SignBlock({ month, ceo, kinds }: { month: string; ceo: boolean; kinds: string[] }) {
  const me = useProfile();
  const [who, setWho] = useState("");
  const sent = kinds.filter(Boolean);
  const ask = `${month}|${ceo ? "ceo" : ""}|${sent.join(",")}`;
  useEffect(() => {
    let alive = true;
    void fetchApprover("expense", month, sent)
      .then((r) => {
        if (alive) setWho(r?.name ?? "");
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
    /* sent สร้างใหม่ทุกครั้งที่วาด จึงดูที่ ask แทน */
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ask, month]);
  return (
    <div className="sign-block mt-10 hidden grid-cols-2 gap-10 print:grid">
      <div className="text-center">
        <span className="mb-[46px] block text-xs font-semibold">ผู้ขอเบิก</span>
        <span className="block h-px bg-[#8a9099]" />
        <span className="mt-1.5 block text-[11px] text-[#5a6069]">
          ({me.name})
        </span>
      </div>
      <div className="text-center">
        <span className="mb-[46px] block text-xs font-semibold">ผู้อนุมัติ</span>
        <span className="block h-px bg-[#8a9099]" />
        <span className="mt-1.5 block text-[11px] text-[#5a6069]">
          {who ? `(${who})` : ""}
        </span>
      </div>
    </div>
  );
}

/** ช่วงวันที่ที่กรอกได้ — ต้องอยู่ในเดือนที่เบิกเท่านั้น */
function monthRange(month: string) {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(y, m, 0).getDate();
  return { min: `${month}-01`, max: `${month}-${pad2(last)}` };
}

const onlyNumber = (v: string) => {
  const cleaned = v.replace(/[^\d.]/g, "");
  // กันพิมพ์จุดหลายตัวแบบ 1.2.3 ที่กลายเป็น NaN ตอนคิดเงิน
  const [head, ...rest] = cleaned.split(".");
  return rest.length ? `${head}.${rest.join("")}` : head;
};

function FuelTable({
  rows,
  month,
  locked,
  tried,
  total,
  vehicle,
}: {
  rows: FuelRow[];
  month: string;
  locked: boolean;
  tried: boolean;
  total: number;
  vehicle: Vehicle;
}) {
  /*
   * ตาม mockup: ใบร่างที่ยังไม่มีรายการ เติมแถวว่างให้หนึ่งแถวพร้อมกรอก
   * แถวนี้ยังไม่ลงสโตร์จนกว่าจะเริ่มกรอก (ใช้รหัสเดิมตอนลง ช่องที่กำลังพิมพ์จึงไม่หลุดโฟกัส)
   */
  const blankId = `F-blank-${month}`;
  const shown: FuelRow[] =
    rows.length || locked
      ? rows
      : [{ id: blankId, date: "", place: "", km: "", work: "", note: "" }];
  const set = (id: string, patch: Partial<Omit<FuelRow, "id">>) =>
    rows.some((r) => r.id === id)
      ? updateFuelRow(month, id, patch)
      : addFuelRow(month, { ...patch, id });
  const { min, max } = monthRange(month);

  if (!shown.length) {
    return (
      <p className="py-10 text-center text-[13px] text-muted-foreground">
        ไม่มีรายการในเดือนนี้
      </p>
    );
  }

  return (
    <>
      <div className="print-block hidden overflow-x-auto md:block">
        <table className="sheet min-w-[1020px]">
          <thead>
            <tr>
              <th className="c" style={{ width: 62 }}>ครั้งที่</th>
              <th style={{ width: 150 }}>วัน / เดือน / ปี</th>
              <th>สถานที่ปฏิบัติงาน (เริ่มต้น–สิ้นสุด)</th>
              <th style={{ width: 200 }}>งานที่ไปปฏิบัติ</th>
              <th className="c" style={{ width: 112 }}>ระยะทาง (กม.)</th>
              <th className="r" style={{ width: 120 }}>จำนวนเงิน (บาท)</th>
              <th style={{ width: 150 }}>หมายเหตุ</th>
              <th className="c no-print" style={{ width: 46 }} />
            </tr>
          </thead>
          <tbody>
            {shown.map((r, i) => {
              /*
               * แถวว่างที่หน้าเว็บเติมให้เองไม่ใช่สิ่งที่ผู้ใช้กรอกค้างไว้ (รายงานปัญหา ME-P21)
               * กรอบแดงสรุปด้านบน (checkClaim) นับเฉพาะแถวที่อยู่ในสโตร์ แถวนี้จึงไม่เคยเป็นเหตุให้ยื่นไม่ได้
               * แต่ตารางกลับทำเครื่องหมายว่า "ยังไม่ได้เลือกวันที่" ทำให้สองที่พูดไม่ตรงกัน
               */
              const miss: FuelMiss = r.id === blankId ? { field: "", why: "" } : fuelRowMiss(r, month);
              const why = miss.why;
              /* เกินเพดานเตือนทันที ส่วนช่องที่ยังไม่ได้กรอกรอจนกดยื่นเหมือนเดิม (FE-01) */
              const over = fuelKmOver(r);
              const bad = (f: FuelMiss["field"]) => (tried || (over && f === "km")) && miss.field === f;
              return (
                <tr key={r.id} className={(tried || over) && why ? "bad" : ""}>
                  <td className="c num">{i + 1}</td>
                  <td>
                    {locked ? (
                      <span className="cellwrap num">{r.date ? thaiDate(r.date) : "—"}</span>
                    ) : (
                    <span data-miss={bad("date") ? "1" : undefined}>
                      <DateField
                        value={r.date}
                        min={min}
                        max={max}
                        disabled={locked}
                        invalid={bad("date")}
                        label={`วันที่ ครั้งที่ ${i + 1}`}
                        placeholder="เลือกวันที่"
                        className="h-9 px-2 text-[12.5px]"
                        onChange={(iso) => set(r.id, { date: iso })}
                      />
                    </span>
                    )}
                    {bad("date") && <span className="over">{why}</span>}
                  </td>
                  {/* ใบที่ยื่นไปแล้วเป็นเอกสาร ไม่ใช่ฟอร์ม — แสดงเป็นข้อความที่ตัดบรรทัดได้
                      ไม่งั้นเวลาพิมพ์ออกกระดาษ ข้อความยาวจะถูกตัดหายไปเพราะช่องกรอกเลื่อนดูไม่ได้
                      (พบตอนตรวจงานพิมพ์ 12 ต.ค. 2569) */}
                  <td>
                    {locked ? (
                      <span className="cellwrap">{r.place || "—"}</span>
                    ) : (
                      <input data-miss={bad("place") ? "1" : undefined} value={r.place} placeholder="เริ่มต้น – สิ้นสุด" aria-label={`สถานที่ ครั้งที่ ${i + 1}`} onChange={(e) => set(r.id, { place: e.target.value })} />
                    )}
                    {bad("place") && <span className="over">{why}</span>}
                  </td>
                  <td>
                    {locked ? (
                      <span className="cellwrap">{r.work || "—"}</span>
                    ) : (
                      <input data-miss={bad("work") ? "1" : undefined} value={r.work} placeholder="งานที่ไปปฏิบัติ" aria-label={`งาน ครั้งที่ ${i + 1}`} onChange={(e) => set(r.id, { work: e.target.value })} />
                    )}
                    {bad("work") && <span className="over">{why}</span>}
                  </td>
                  <td>
                    {locked ? (
                      <span className="cellwrap num block text-center">{r.km || "0"}</span>
                    ) : (
                      <input className="c num" data-miss={bad("km") ? "1" : undefined} inputMode="decimal" value={r.km} placeholder="0" aria-label={`ระยะทาง ครั้งที่ ${i + 1}`} onChange={(e) => set(r.id, { km: onlyNumber(e.target.value) })} />
                    )}
                    {/* เกินเพดานเตือนทันที ถึงแถวนั้นจะยังกรอกช่องอื่นไม่ครบก็ตาม (FE-01) */}
                    {(bad("km") || over) && <span className="over">{over ? kmOverWhy() : why}</span>}
                  </td>
                  <td className="r num">{baht(fuelAmount(r, vehicle))}</td>
                  <td>
                    {locked ? (
                      <span className="cellwrap">{r.note || "—"}</span>
                    ) : (
                      <input value={r.note} placeholder="—" aria-label={`หมายเหตุ ครั้งที่ ${i + 1}`} onChange={(e) => set(r.id, { note: e.target.value })} />
                    )}
                  </td>
                  <td className="c no-print">
                    {!locked && (
                      <button type="button" className="del" aria-label={`ลบครั้งที่ ${i + 1}`} onClick={() => removeFuelRow(month, r.id)}>
                        <TrashIcon className="size-3.5" strokeWidth={2} />
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={5} className="r tsum">รวมทั้งสิ้น</td>
              <td className="r tsum num">{baht(total)}</td>
              <td />
              <td className="no-print" />
            </tr>
          </tfoot>
        </table>
      </div>

      <ul className="no-print mt-3 space-y-3 md:hidden">
        {shown.map((r, i) => {
          const miss = fuelRowMiss(r, month);
          const why = miss.why;
          const bad = (f: FuelMiss["field"]) => tried && miss.field === f;
          return (
            <li
              key={r.id}
              className={`glass-thin rounded-xl px-3.5 py-3 ${tried && why ? "border-destructive" : ""}`}
            >
              <div className="flex items-center justify-between gap-3">
                <b className="text-[12.5px] font-semibold text-muted-foreground">
                  ครั้งที่ {i + 1}
                </b>
                {!locked && (
                  <button type="button" className="del" aria-label={`ลบครั้งที่ ${i + 1}`} onClick={() => removeFuelRow(month, r.id)}>
                    <TrashIcon className="size-3.5" strokeWidth={2} />
                  </button>
                )}
              </div>
              <div className="mt-2 space-y-2.5">
                <MiniField label="วันที่">
                  <DateField
                    value={r.date}
                    min={min}
                    max={max}
                    disabled={locked}
                    label={`วันที่ ครั้งที่ ${i + 1}`}
                    invalid={bad("date")}
                    className="h-9 text-[13px]"
                    onChange={(iso) => set(r.id, { date: iso })}
                  />
                </MiniField>
                <MiniField label="สถานที่ปฏิบัติงาน">
                  <input className={`field-control h-9 text-[13px] ${bad("place") ? "border-destructive" : ""}`} data-miss={bad("place") ? "1" : undefined} value={r.place} disabled={locked} placeholder="เริ่มต้น – สิ้นสุด" onChange={(e) => set(r.id, { place: e.target.value })} />
                </MiniField>
                <div className="grid grid-cols-2 gap-2.5">
                  <MiniField label="ระยะทาง (กม.)">
                    <input className={`field-control num h-9 text-[13px] ${bad("km") ? "border-destructive" : ""}`} data-miss={bad("km") ? "1" : undefined} inputMode="decimal" value={r.km} disabled={locked} placeholder="0" onChange={(e) => set(r.id, { km: onlyNumber(e.target.value) })} />
                  </MiniField>
                  <MiniField label="จำนวนเงิน">
                    {/* ค่าที่ระบบคิดให้ ไม่ใช่ช่องกรอก — วางในกรอบจาง ๆ ให้เห็นว่าอยู่คู่กับช่องระยะทาง
                        เดิมชิดขวาสุดจนดูเหมือนไม่เกี่ยวกับป้ายของตัวเอง */}
                    <p className="num flex h-9 items-center rounded-[10px] bg-muted px-3 text-[13px] font-semibold">
                      {baht(fuelAmount(r, vehicle))}
                    </p>
                  </MiniField>
                </div>
                <MiniField label="งานที่ไปปฏิบัติ">
                  <input className={`field-control h-9 text-[13px] ${bad("work") ? "border-destructive" : ""}`} data-miss={bad("work") ? "1" : undefined} value={r.work} disabled={locked} onChange={(e) => set(r.id, { work: e.target.value })} />
                </MiniField>
                <MiniField label="หมายเหตุ">
                  <input className="field-control h-9 text-[13px]" value={r.note} disabled={locked} placeholder="—" onChange={(e) => set(r.id, { note: e.target.value })} />
                </MiniField>
              </div>
              {tried && why && (
                <p className="mt-2 text-[12px] font-medium text-destructive">{why}</p>
              )}
            </li>
          );
        })}
        <li className="flex items-center justify-between rounded-xl bg-muted px-3.5 py-3 text-sm font-semibold">
          <span>รวมทั้งสิ้น</span>
          <b className="num">{baht(total)}</b>
        </li>
      </ul>
    </>
  );
}

function MiniField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[11.5px] text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}
