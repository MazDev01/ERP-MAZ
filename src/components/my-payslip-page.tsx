"use client";

/*
 * สลิปเงินเดือนของฉัน (ตามต้นแบบ dose-erp-maz/my-payslip.html) — ปลายทางของสายงานฝ่ายบุคคล
 *
 *   ปิดรอบเวลาทำงาน → คำนวณเงินเดือน → สร้างสลิป → HR กดเผยแพร่ → หน้านี้
 *
 * หน้าเป็นรายการรอบที่เผยแพร่แล้ว กดที่แถวเพื่อเปิดสลิปของรอบนั้น
 *
 * กติกาที่ห้ามพลาด — เห็นได้เฉพาะรอบที่ "เผยแพร่แล้ว" ของกลุ่มตัวเอง และเฉพาะบรรทัดของตัวเอง
 * ตัวเลขอ่านจากยอดที่บันทึกไว้ตอนปิดรอบก่อนเสมอ (CycleSum.lines)
 * เพราะนั่นคือตัวเลขที่จ่ายจริง ถ้าคำนวณใหม่ทุกครั้ง เงินเดือนที่ปรับภายหลังจะทำให้สลิปเก่าเปลี่ยนตาม
 * รอบที่ปิดไว้ก่อนระบบจะเก็บยอด (ไม่มี snapshot) จึงค่อยคิดด้วย payOf ตัวเดียวกับที่ฝ่ายบุคคลใช้
 */

import { useRef, useState } from "react";
import { pdfName, savePdf } from "@/lib/pdf";
import { baht, thaiDate, thaiMonth } from "@/lib/format";
import {
  ceilingOf,
  cutOf,
  dailyRateIn,
  extraOf,
  paydayOf,
  hrCycle,
  hrPos,
  inPeriod,
  isDaily,
  payOf,
  workedDaysIn,
  type ComSource,
  type CycleLine,
  type Employee,
} from "@/lib/hr-data";
import { countDownload, countView, useHr } from "@/lib/hr-store";
import { ROLE_EMPLOYEE, useComSource, useHrTime, useMySlipLines } from "@/lib/hr-link";
import { downloadCsv, toCsv } from "@/lib/report-export";
import { settings } from "@/lib/system-settings";
import { useRole } from "@/lib/role";
import { useMyEmpNo, useStaffEmployeeId } from "@/lib/staff-identity";
import { Sheet } from "./lead-dialogs";
import { PayslipPaper } from "./payslip-paper";
import { PhoneCard, PhoneList } from "./acchr-phone";

/** หนึ่งแถวในรายการ = รอบที่เผยแพร่แล้วหนึ่งรอบ พร้อมบรรทัดของเราในรอบนั้น */
type Row = { month: string; line: CycleLine; day: boolean; at: string };

export function MyPayslipPage() {
  const hr = useHr();
  const time = useHrTime();
  const src = useComSource();
  const role = useRole();
  const [open, setOpen] = useState<string | null>(null);

  /* บทบาทที่ยังไม่ได้ผูกกับทะเบียนพนักงานจะไม่มีสลิป (ดู ROLE_EMPLOYEE)
     บทบาทพนักงานสลับคนได้ตอนเข้าระบบ จึงต้องยึดคนที่เลือกไว้ ไม่ใช่คนตั้งต้นของบทบาท
     ไม่งั้นพนักงานจะเห็นเงินเดือนของคนอื่นเป็นของตัวเอง */
  const staffId = useStaffEmployeeId();
  /*
   * ยึดรหัสพนักงานของบัญชีที่ล็อกอินก่อนทุกบทบาท (รายงานปัญหา ME-P02)
   * ของเดิมบทบาทที่ไม่ใช่ "ทีมงาน" ใช้ ROLE_EMPLOYEE ซึ่งเป็นคนตัวอย่างของข้อมูลจำลอง
   * (ps = E01 ที่ไม่มีในทะเบียนจริง) หน้านี้จึงขึ้นว่าบัญชียังไม่ผูกทะเบียน
   * ทั้งที่หน้าการลาของบัญชีเดียวกันทำงานได้ตามปกติ — ทางนั้นใช้บัญชีจริงก่อนเหมือนกัน
   */
  const mineNo = useMyEmpNo();
  const myId = mineNo || (role === "staff" ? staffId : ROLE_EMPLOYEE[role]);
  const me = myId ? hr.emp.find((e) => e.id === myId) : undefined;
  /* บรรทัดสลิปของตัวเองจากฐานข้อมูล — ตารางนี้ปล่อยให้เห็นเฉพาะของตัวเองและเฉพาะรอบที่เผยแพร่แล้ว */
  const mineLines = useMySlipLines();

  const rows: Row[] = [];
  if (me && me.type !== "intern") {
    const day = isDaily(me);
    for (const sp of hr.slips) {
      const published = day ? sp.dayPublished : sp.published;
      if (!published || !inPeriod(me, sp.month)) continue;
      const mine = mineLines.find((x) => x.month === sp.month && (x.group === "day") === day)?.line as CycleLine | undefined;
      const line = lineOf(hr, me, sp.month, day, time, src, mine ?? null);
      if (!line) continue;
      rows.push({
        month: sp.month,
        line,
        day,
        at: day ? sp.dayPublishedAt : sp.publishedAt,
      });
    }
    rows.sort((a, b) => b.month.localeCompare(a.month));
    /* กันรอบซ้ำเดือนเดียวกัน — รายการสลิปมาจากทั้งฐานข้อมูลและชุดตั้งต้น
       ซ้ำแล้ว React ฟ้องคีย์ซ้ำ และพนักงานเห็นรอบเดียวกันสองแถว */
    const seen = new Set<string>();
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      const key = `${rows[i].month}|${rows[i].day}`;
      if (seen.has(key)) rows.splice(i, 1);
      else seen.add(key);
    }
  }

  const picked = rows.find((r) => r.month === open);

  /*
   * สรุปสามตัวเลขเหนือรายการ (ผู้ใช้สั่งเติมหน้าที่โล่ง 12 ต.ค. 2569)
   * หน้านี้เคยมีแค่ตารางแถวเดียว เปิดมาแล้วเหลือพื้นที่ว่างเกือบทั้งจอ
   * ตัวเลขทั้งหมดบวกจากสลิปที่เผยแพร่แล้วเท่านั้น ไม่ได้คิดใหม่จากฐานเงินเดือน
   */
  const thisYear = String(new Date().getFullYear());
  const ofYear = rows.filter((r) => r.month.startsWith(thisYear));
  const sum = (pick: (r: Row) => number) => ofYear.reduce((a, r) => a + pick(r), 0);
  const latest = rows[0];

  /* ฝึกงานไม่ได้รับค่าจ้าง จึงไม่มีสลิป — บอกเหตุผลตรง ๆ ดีกว่าโชว์ตารางว่าง */
  const why = !me
    ? "บัญชีนี้ยังไม่ได้ผูกกับทะเบียนพนักงาน จึงยังไม่มีสลิปเงินเดือน"
    : me.type === "intern"
      ? "ตำแหน่งฝึกงานไม่มีค่าจ้าง จึงไม่มีสลิปเงินเดือน"
      : "";

  return (
    <div className="space-y-4">
      <div className="max-md:hidden">
        <div className="bar">
          <div>
            {/* รายวันเรียก "สลิปค่าจ้าง" ทั้งในเมนูและแถบบน ต้องตรงกัน (ATT-P18 ข้อ 13) */}
            <h1>{me && isDaily(me) ? "สลิปค่าจ้างของฉัน" : "สลิปเงินเดือนของฉัน"}</h1>
          </div>
        </div>
      </div>

      {/* การ์ดสรุป — ขึ้นเฉพาะตอนมีสลิปแล้ว ไม่งั้นหน้าเปล่าจะมีการ์ดศูนย์บาทลอยอยู่ */}
      {rows.length > 0 && (
        <div className="grid grid-cols-2 gap-3.5 max-sm:gap-2.5 xl:grid-cols-3">
          <Sum
            title="ยอดสุทธิรอบล่าสุด"
            value={`${baht(latest.line.net)} บาท`}
            note={`รอบ ${thaiMonth(latest.month)} · เผยแพร่ ${thaiDate(latest.at)}`}
            tone="ok"
          />
          <Sum
            title={`รวมรับทั้งปี ${Number(thisYear) + 543}`}
            value={`${baht(sum((r) => r.line.net))} บาท`}
            note={`จากสลิปที่เผยแพร่แล้ว ${ofYear.length} รอบ`}
          />
          <Sum
            title={`ประกันสังคมสะสมปี ${Number(thisYear) + 543}`}
            value={`${baht(sum((r) => r.line.ss))} บาท`}
            note="ยอดที่ถูกหักจากสลิปในปีนี้ · บริษัทสมทบเท่ากัน"
            className="max-sm:col-span-2 xl:col-span-1"
          />
        </div>
      )}

      <section className="panel glass flex flex-col">
        <div className="scroll-stable min-h-0 flex-1 overflow-auto max-sm:hidden">
          <table className="data-table cards-sm min-w-[940px]">
            <thead>
              <tr>
                <th style={{ width: 130 }}>รอบ</th>
                <th style={{ width: 190 }}>ช่วงวันที่</th>
                {/* รายการหักแยกสามช่องตั้งแต่หน้ารายการ ไม่ต้องเปิดสลิปก่อนถึงจะรู้ว่าถูกหักอะไร
                    (ผู้ใช้กำหนด 24 ก.ย. 2569) บนมือถือตารางคลี่เป็นการ์ด ทุกช่องจึงได้บรรทัดของตัวเอง */}
                <th className="r" style={{ width: 120 }}>
                  ประกันสังคม
                  <span className="u"> (บาท)</span>
                </th>
                <th className="r" style={{ width: 110 }}>
                  หักมาสาย
                  <span className="u"> (บาท)</span>
                </th>
                <th className="r" style={{ width: 120 }}>
                  ปรับปรุงอื่น
                  <span className="u"> (บาท)</span>
                </th>
                <th className="r" style={{ width: 130 }}>
                  ยอดสุทธิ
                  <span className="u"> (บาท)</span>
                </th>
                <th style={{ width: 140 }}>เผยแพร่เมื่อ</th>
              </tr>
            </thead>
            <tbody>
              {why || rows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-muted-foreground">
                    {why || "ยังไม่มีสลิปที่เผยแพร่ · ฝ่ายบุคคลจะแจ้งเมื่อรอบเงินเดือนพร้อมให้ดู"}
                  </td>
                </tr>
              ) : (
                rows.map((r) => {
                  const c = hrCycle(r.month);
                  return (
                    <tr
                      key={r.month}
                      tabIndex={0}
                      style={{ cursor: "pointer" }}
                      onClick={() => openSlip(r.month)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          openSlip(r.month);
                        }
                      }}
                    >
                      <td data-label="รอบ">
                        <b className="text-[13.5px] font-bold">{thaiMonth(r.month)}</b>
                      </td>
                      <td data-label="ช่วงวันที่" className="num">
                        {thaiDate(c.from)} – {thaiDate(c.to)}
                      </td>
                      <Cut label="ประกันสังคม (บาท)" v={r.line.ss} />
                      <Cut label="หักมาสาย (บาท)" v={r.line.late} />
                      {/* ปรับปรุงติดลบคือหักเพิ่ม บวกคือคืนกลับ — ส่งยอดที่ถูกหักไปเข้าช่อง */}
                      <Cut label="ปรับปรุงอื่น (บาท)" v={-r.line.adj} />
                      <td data-label="ยอดสุทธิ (บาท)" className="r num font-semibold">
                        {baht(r.line.net)}
                      </td>
                      <td data-label="เผยแพร่เมื่อ" className="num muted">
                        {thaiDate(r.at)}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* มือถือ: การ์ดต่อรอบ ชื่อเดือนเป็นหัวการ์ด ยอดสุทธิเป็นแถบชมพู แตะเพื่อเปิดสลิป
            (ต้นแบบ my-payslip.html บล็อก myslip-mobile 1 ต.ค. 2569) */}
        <PhoneList
          empty={
            why || rows.length === 0
              ? why || "ยังไม่มีสลิปที่เผยแพร่ · ฝ่ายบุคคลจะแจ้งเมื่อรอบเงินเดือนพร้อมให้ดู"
              : undefined
          }
        >
          {rows.map((r) => {
            const c = hrCycle(r.month);
            return (
              <PhoneCard
                key={r.month}
                title={thaiMonth(r.month)}
                sub={`${thaiDate(c.from)} – ${thaiDate(c.to)}`}
                onOpen={() => openSlip(r.month)}
                openLabel={`เปิดสลิปรอบ ${thaiMonth(r.month)}`}
                statRows
                stats={[
                  { label: "ประกันสังคม (บาท)", value: cutText(r.line.ss), muted: !r.line.ss, tone: r.line.ss ? "text-destructive" : "" },
                  { label: "หักมาสาย (บาท)", value: cutText(r.line.late), muted: !r.line.late, tone: r.line.late ? "text-destructive" : "" },
                  { label: "ปรับปรุงอื่น (บาท)", value: cutText(-r.line.adj), muted: !r.line.adj },
                  { label: "เผยแพร่เมื่อ", value: thaiDate(r.at), muted: true },
                ]}
              >
                <div className="mt-2 flex items-center justify-between gap-3 rounded-[12px] bg-[var(--primary-soft,#FDF0F2)] px-3.5 py-3">
                  <span className="text-[12.5px] text-[#6E6164]">ยอดสุทธิ (บาท)</span>
                  <b className="num text-[18px] font-bold">{baht(r.line.net)}</b>
                </div>
              </PhoneCard>
            );
          })}
        </PhoneList>
      </section>

      {me && picked && (
        <SlipDialog emp={me} row={picked} onClose={() => setOpen(null)} />
      )}
    </div>
  );

  function openSlip(month: string) {
    setOpen(month);
    /* เปิดดูรอบไหนก็นับครั้งของรอบนั้น — ฝ่ายบุคคลใช้ยืนยันว่าพนักงานได้รับสลิปแล้ว (BR-05) */
    if (myId) countView(month, myId);
  }
}

/** ยอดที่ถูกหักไปในรูปข้อความ — ติดลบคือคืนกลับเข้ายอด */
function cutText(v: number) {
  return v ? (v > 0 ? `-${baht(v)}` : `+${baht(-v)}`) : "—";
}

/**
 * ช่องรายการหักหนึ่งช่อง — ส่งยอดที่ "ถูกหักไป" เข้ามา (ปรับปรุงจึงเป็น -adj)
 * ติดลบคือคืนกลับเข้ายอด ขึ้นเครื่องหมายบวกแทน ไม่ใช่สีแดง
 */
function Cut({ label, v }: { label: string; v: number }) {
  return (
    <td
      data-label={label}
      className={`r ${v ? `num ${v > 0 ? "text-destructive" : ""}` : "text-muted-foreground"}`}
    >
      {v ? (v > 0 ? `-${baht(v)}` : `+${baht(-v)}`) : "—"}
    </td>
  );
}

/**
 * บรรทัดของเราในรอบหนึ่ง — ใช้ยอดที่บันทึกไว้ตอนปิดรอบก่อน
 * ไม่มี snapshot (รอบที่ปิดไว้ก่อนระบบเก็บยอด) จึงคิดสดด้วยสูตรเดียวกับฝ่ายบุคคล
 */
function lineOf(
  hr: ReturnType<typeof useHr>,
  me: Employee,
  month: string,
  day: boolean,
  time: ReturnType<typeof useHrTime>,
  src: ComSource,
  /* บรรทัดสลิปของตัวเองจากฐานข้อมูล — มาก่อนยอดรวมของรอบเสมอ
     ยอดรวมของรอบมีบรรทัดของทุกคน พนักงานทั่วไปจึงไม่ควรอ่านได้ (ไล่ตรวจสิทธิ์ 17 พ.ย. 2569) */
  mine?: CycleLine | null,
): CycleLine | null {
  if (mine) return mine;
  const run = hr.payruns.find((p) => p.month === month);
  const sum = day ? run?.daySum : run?.sum;
  const saved = sum?.lines.find((x) => x.id === me.id);
  /* snapshot รุ่นเก่าไม่ได้เก็บค่าคอม/ค่าตอบแทนพิเศษ/เบี้ยเลี้ยง ทำให้รวมรายได้ไม่ครบแต่ยอดสุทธิรวมไว้แล้ว
     เติมเฉพาะช่องที่ขาดจากสูตรเดียวกับฝ่ายบุคคล ตัวเลขที่บันทึกไว้แล้วไม่แตะ */
  if (saved && saved.gross !== undefined) return saved;
  if (saved) {
    const c = payOf(me, month, time, hr.extras, src);
    return {
      ...saved,
      com: saved.com ?? c.com,
      inc: saved.inc ?? c.inc,
      allow: saved.allow ?? c.allow,
      adjust: saved.adjust ?? extraOf(hr.extras, me.id, month).adjust,
    };
  }

  if (!run || !(day ? run.dayClosed : run.closed)) return null;
  const c = payOf(me, month, time, hr.extras, src);
  return {
    id: me.id,
    name: me.name,
    pos: me.pos,
    base: c.base,
    ot: c.ot,
    com: c.com,
    inc: c.inc,
    allow: c.allow,
    gross: c.gross,
    adjust: extraOf(hr.extras, me.id, month).adjust,
    adj: c.adj,
    ss: c.ss,
    late: c.late,
    absentDays: c.absentDays,
    absent: c.absent,
    unpaidDays: c.unpaidDays,
    unpaid: c.unpaid,
    reimb: c.reimb,
    net: c.net,
    /* จ่ายรายวันต้องมีวันและอัตรา สลิปจึงขึ้น "ค่าจ้าง N วัน (อัตรา บาทต่อวัน)" ได้ (ต้นแบบ hr-payslip) */
    days: day ? workedDaysIn(me, hrCycle(month), time) : 0,
    rate: day ? dailyRateIn(me, hrCycle(month)) : 0,
  };
}

/** สลิปของรอบหนึ่ง — สี่ส่วนตามต้นแบบ ข้อมูลพนักงาน รายได้ รายการหัก ยอดสุทธิ */
function SlipDialog({
  emp,
  row,
  onClose,
}: {
  emp: Employee;
  row: Row;
  onClose: () => void;
}) {
  const c = hrCycle(row.month);
  const x = row.line;
  /* ทุกบรรทัดต้องตรงกับใบที่ฝ่ายบุคคลเปิดดู ไม่งั้นสองฝั่งคุยกันคนละใบ (รายงานปัญหา HRM-P27)
     คนจ่ายรายวันขึ้น "ค่าจ้าง N วัน (อัตรา)" เสมอ แม้รอบนั้นไม่มีวันมาทำงาน */
  const cap = ceilingOf(row.month);
  const earn: [string, number][] = [
    [
      row.day ? `ค่าจ้าง ${x.days} วัน (${baht(x.rate)} บาทต่อวัน)` : "เงินเดือน",
      x.base,
    ],
    ["ค่าล่วงเวลา", x.ot],
    /* ชื่อบรรทัดเดียวกับสลิปฝั่งฝ่ายบุคคล (hr-payslip) */
    ["ค่าคอมมิชชั่น", x.com ?? 0],
    ["Incentive", x.inc ?? 0],
    ["ค่าตำแหน่ง", x.allow ?? 0],
  ];
  /* รวมรายได้ = ผลรวมของบรรทัดที่แสดงจริง ตัวเลขบนสลิปจะบวกกันได้เสมอ
     รายการปรับปรุงไม่อยู่ในนี้แล้ว ย้ายไปอยู่รายการหักเหมือนสลิปฝั่งฝ่ายบุคคล */
  const gross = earn.reduce((a, [, v]) => a + v, 0);
  /*
   * รายการหักสามกลุ่ม ขึ้นครบทุกบรรทัดแม้เป็นศูนย์ (ผู้ใช้กำหนด 24 ก.ย. 2569)
   * สลิปคือเอกสารที่พนักงานใช้ตรวจว่าถูกหักอะไรไปบ้าง ยอดรวมช่องเดียวต้องไปถามฝ่ายบุคคลทุกครั้ง
   * รายการปรับปรุงลงเป็นยอดที่ถูกหักไป (-amt) ติดลบคือรายการที่คืนกลับเข้ายอด
   */
  const cuts: [string, number][] = [
    /* บอกฐานประกันสังคมเหมือนใบของฝ่ายบุคคล พนักงานจะได้ตรวจตัวเลขเองได้ (HRM-P27) */
    [
      `ประกันสังคม ${settings().rates.socialSecurity}% (ฐาน ${baht(cap.floor)} – ${baht(cap.ceiling)})`,
      x.ss,
    ],
    ["หักมาสาย", x.late],
    /* ขาดงานและลาไม่รับค่าจ้างขึ้นเฉพาะรอบที่มีจริง เหมือนใบของฝ่ายบุคคล (HRM-P27) */
    ...(x.absent ? ([[`หักขาดงาน ${x.absentDays} วัน`, x.absent]] as [string, number][]) : []),
    ...(x.unpaid
      ? ([[`หักลาไม่รับค่าจ้าง ${x.unpaidDays} วัน`, x.unpaid]] as [string, number][])
      : []),
    ...(x.adjust && x.adjust.length
      ? x.adjust.map((a): [string, number] => [`รายการปรับปรุงอื่น · ${a.why}`, -a.amt || 0])
      /* -0 ไม่ใช่ตัวเลขที่คนอ่านออก บังคับให้เป็น 0 ก่อนพิมพ์ */
      : [["รายการปรับปรุงอื่น", -x.adj || 0] as [string, number]]),
  ];
  const cut = cutOf(x);

  /* กล่องเนื้อหาสลิปสำหรับทำไฟล์ PDF */
  const slip = useRef<HTMLDivElement>(null);
  const [saving, setSaving] = useState(false);
  const [pdfError, setPdfError] = useState("");

  /* ชื่อเอกสารตามกลุ่มจ่าย — รายวันเรียก "สลิปค่าจ้าง" (HRM-P27) */
  const slipName = row.day ? "สลิปค่าจ้าง" : "สลิปเงินเดือน";

  function download() {
    countDownload(row.month, emp.id);
    downloadCsv(
      `${slipName}-${row.month}-${emp.id}.csv`,
      toCsv([
        [slipName, thaiMonth(row.month)],
        ["ชื่อ", emp.name],
        ["รหัสพนักงาน", emp.id],
        ["ตำแหน่ง", hrPos(emp.pos).label],
        ["ช่วงรอบ", `${thaiDate(c.from)} – ${thaiDate(c.to)}`],
        ["วันจ่ายเงินเดือน", thaiDate(paydayOf(row.month))],
        [],
        ["รายได้", "บาท"],
        ...earn.filter(([, v]) => v !== 0),
        ["รวมรายได้", gross],
        [],
        ["รายการหัก", "บาท"],
        ...cuts,
        ["รวมรายการหัก", cut],
        [],
        ...((x.reimb ?? 0) > 0 ? [["ค่าใช้จ่ายคืน", x.reimb ?? 0], []] : []),
        ["รับสุทธิ", x.net],
      ]),
    );
  }

  return (
    <Sheet
      /* รายวันเรียก "สลิปค่าจ้าง" ทั้งเมนู แถบบน และหัวกล่อง ต้องตรงกัน (HRM-P27 · ME-SLP-03) */
      title={`${row.day ? "สลิปค่าจ้าง" : "สลิปเงินเดือน"} ${thaiMonth(row.month)}`}
      wide
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn glass-thin" onClick={onClose}>
            ปิด
          </button>
          <button type="button" className="btn glass-thin" onClick={download}>
            ดาวน์โหลด CSV
          </button>
          {/* สลิปเป็นเอกสารที่พนักงานต้องเก็บไว้ยื่นที่อื่น ต้องได้ไฟล์ PDF จริง (ข้อเสนอโครงการ · Export PDF) */}
          <button
            type="button"
            className="btn solid btn-solid disabled:opacity-60"
            disabled={saving}
            onClick={async () => {
              if (!slip.current || saving) return;
              setSaving(true);
              setPdfError("");
              countDownload(row.month, emp.id);
              const res = await savePdf(slip.current, pdfName([slipName, thaiMonth(row.month), emp.name]));
              setSaving(false);
              if (!res.ok) setPdfError(`ดาวน์โหลดไม่สำเร็จ: ${res.error}`);
            }}
          >
            {saving ? "กำลังสร้างไฟล์…" : "ดาวน์โหลด PDF"}
          </button>
        </>
      }
    >
      {pdfError && (
        <p role="alert" className="mb-3 rounded-xl bg-[var(--destructive-soft)] px-3 py-2 text-[12.5px] font-medium text-destructive">
          {pdfError}
        </p>
      )}
      {/* กระดาษสลิป A4 ชุดเดียวกับฝั่งฝ่ายบุคคล (รอบที่ 135) — ตัวเลขมาจากยอดที่ปิดรอบไว้ */}
      <div ref={slip} className="bg-card">
      <PayslipPaper
        emp={emp}
        month={row.month}
        cycle={c}
        income={earn.filter(([, v]) => v !== 0)}
        deductions={cuts}
        earn={gross}
        cut={cut}
        reimb={x.reimb ?? 0}
        net={x.net}
        ss={x.ss}
      />

      <p className="mt-4 text-[12px] leading-relaxed text-muted-foreground">
        ตัวเลขชุดเดียวกับที่ฝ่ายบุคคลปิดรอบไว้ ถ้าเห็นว่าไม่ตรงให้แจ้งฝ่ายบุคคลก่อนสิ้นรอบถัดไป
      </p>
      </div>
    </Sheet>
  );
}

/** การ์ดตัวเลขสรุปบนหัวหน้าสลิป — หน้าตาเดียวกับการ์ดสรุปหน้าอื่นของระบบ */
function Sum({
  title,
  value,
  note,
  tone,
  className = "",
}: {
  title: string;
  value: string;
  note: string;
  tone?: "ok";
  className?: string;
}) {
  return (
    <div
      className={`min-w-0 rounded-[13px] border px-4 py-3.5 max-sm:px-3 max-sm:py-3 ${
        tone === "ok" ? "border-transparent bg-[var(--success-soft)]" : "border-border bg-muted/60"
      } ${className}`}
    >
      <span className="block text-[12.5px] font-semibold text-muted-foreground max-sm:text-[11.5px]">{title}</span>
      <b className={`num mt-1 block text-[19px] font-bold max-sm:text-[16px] ${tone === "ok" ? "text-[var(--success)]" : ""}`}>
        {value}
      </b>
      <span className="mt-1 block text-[11.5px] leading-[1.5] text-muted-foreground">{note}</span>
    </div>
  );
}
