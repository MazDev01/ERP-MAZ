"use client";

/*
 * สรุปเวลาทำงานรายเดือน — ด่านก่อนคำนวณเงินเดือน (ตามต้นแบบ hr-timesheet.html)
 *
 * หน้านี้มีหน้าที่เดียวคือทำให้ตัวเลขเวลาของทุกคน "นิ่ง" ก่อนเอาไปคิดเงิน
 * ปิดรอบแล้วตัวเลขถูกล็อก และปิดแล้วปิดเลย ไม่มีการเปิดกลับ (ตามต้นแบบ)
 * เพราะถ้าแก้ได้ตลอด เงินเดือนที่คำนวณไปแล้วจะไม่ตรงกับข้อมูลที่ใช้คำนวณ
 *
 * พนักงานทดลองงานจ่ายค่าจ้างรายวัน ฐานการจ่ายคนละแบบ จึงแยกเป็นอีกแท็บ ไม่ต่อท้ายตารางเดิม
 * และปิดรอบแยกกลุ่มกัน กลุ่มที่ตรวจเสร็จก่อนไม่ต้องรออีกกลุ่ม (ตามต้นแบบ hr-payroll.html)
 * ของกลุ่มนี้นับเฉพาะวันที่ผ่านมาแล้ว — นับวันในอนาคตด้วยจะกลายเป็นจ่ายค่าจ้างวันที่ยังไม่ได้มาทำงาน
 *
 * รายการที่เครื่องบันทึกเวลาให้มาไม่ครบต้องมีคำอธิบายทุกใบก่อนปิดรอบ
 * ระบบไม่เดาให้ เพราะการเดาผิดหนึ่งวันคือเงินของคนคนหนึ่ง
 */

import { Time24Input } from "./time24-input";
import { useCallback, useEffect, useState } from "react";
import { thaiDate, thaiMonth, todayIso } from "@/lib/format";
import { roleShift, targetWorkMs } from "@/lib/work-schedule";
import {
  HR_ISSUE_LABEL,
  HR_LEAVE_LABEL,
  HR_OT_LABEL,
  daysOf,
  empOf,
  hrCycle,
  hrPos,
  inPeriod,
  isDaily,
  lateMin,
  leaveDays,
  openIssues,
  otKindAt,
  otHours,
  recIn,
  rolesOfEmployee,
  workedDaysIn,
  type Employee,
  type TimeRec,
  type PayGroup,
  GROUP_LABEL,
} from "@/lib/hr-data";
import {
  closePeriod,
  fillMissingPunch,
  noteIssue,
  removeFilledTime,
  setLateMin,
  useHr,
} from "@/lib/hr-store";
import { usePunchesByEmp } from "@/lib/attendance-store";
import { useByEmpLeave } from "@/lib/leave-store";
import { leaveClashes } from "@/lib/hr-clash";
import {
  PERIOD_REASON,
  confirmLeaveClash,
  fetchLeaveClashes,
  type PeriodClash,
} from "@/lib/supabase/periods";
import { hasBackend } from "@/lib/supabase/env";
import { dayKey } from "@/lib/attendance";

/** เวลาไทยแบบ ชช:นน ของเวลาที่บันทึกไว้ */
function hhmmOf(iso: string) {
  const d = new Date(iso);
  const th = new Date(d.toLocaleString("en-US", { timeZone: "Asia/Bangkok" }));
  return `${String(th.getHours()).padStart(2, "0")}:${String(th.getMinutes()).padStart(2, "0")}`;
}
import { HrSteps, useUrlGroup, useUrlMonth } from "./hr-steps";
import { CycleSheet, GroupBack, GroupTiles, PayHead, PaySummary, useGroupBack, useGroupUrl } from "./hr-pay-mobile";
import { usePendingInMonth, useHrTime, useMissingApproved, type MissingReq } from "@/lib/hr-link";
import { MissingBox } from "./hr-payroll-page";
import { ChevronDownIcon, PencilIcon } from "./icons";
import { Sheet } from "./lead-dialogs";
import { Field, Select } from "./ui";
import { PhoneCard, PhoneList } from "./acchr-phone";

type Tab = "month" | "daily";
/*
 * ชั่วโมงทำงาน (ระบบต้นฉบับ 5 ต.ค. 2569) — วันทำงาน × ชั่วโมงต่อวันตามเวลางานที่ตั้งไว้ (หักพักแล้ว) − นาทีที่มาสาย
 * ไม่รวมโอที (แยกคอลัมน์อยู่แล้ว) · ระบบยังไม่มีเวลากดออกจริงของทุกวัน จึงคิดจากตารางเวลางาน
 */
const workHours = (days: number, r: TimeRec, e: Employee) =>
  /* คิดตามกะของคนนั้น — แม่บ้านเข้า 08:00 เลิก 17:00 ไม่เท่ากับคนอื่น */
  Math.max(0, days * (targetWorkMs(rolesOfEmployee(e)[0]) / 3_600_000) - lateMin(r) / 60);

type Sum = { lateMin: number; lateN: number; lv: number; ot: number };
type Line = { e: Employee; r: TimeRec; days: number };

function sumOf(list: Line[]): Sum {
  return list.reduce(
    (a, { r }) => ({
      lateMin: a.lateMin + lateMin(r),
      /* วันที่ฝ่ายบุคคลแก้เป็น 0 ไม่นับเป็นครั้งที่สาย (ATT-P12) */
      lateN: a.lateN + r.late.filter((x) => (x.min || 0) > 0).length,
      lv: a.lv + leaveDays(r),
      ot: a.ot + otHours(r),
    }),
    { lateMin: 0, lateN: 0, lv: 0, ot: 0 },
  );
}

export function HrTimesheetPage() {
  const hr = useHr();
  const today = todayIso();
  /* มาจากขั้นอื่นพร้อม ?m= ก็เปิดรอบนั้นเลย ไม่ต้องเลือกใหม่ (ต้นแบบ urlMonth) */
  const urlMonth = useUrlMonth(hr.periods.map((p) => p.month));
  const [month, setMonth] = useState(urlMonth || hr.periods[hr.periods.length - 1].month);
  const urlGroup = useUrlGroup();
  /* กลุ่มมาจากเมนูย่อย "พนักงาน / ทดลองงาน" ทาง ?g= อย่างเดียว (ระบบต้นฉบับ 5 ต.ค. 2569)
     เก็บเป็นค่าที่คำนวณจาก URL ไม่ใช่ state ไม่งั้นกดเมนูย่อยแล้วตารางไม่เปลี่ยนตาม */
  const tab: Tab = urlGroup === "day" ? "daily" : "month";
  /* เวลาทำงานอ่านผ่านสะพาน — ใบลาใบโอทีของคนที่ผูกบทบาทไว้มาจากใบจริงในระบบ */
  const time = useHrTime();
  /* ใบที่ยังไม่ตัดสินและตกอยู่ในรอบนี้ ปิดรอบไปทั้งที่มีใบค้าง = ตัวเลขจะเปลี่ยนทีหลัง */
  const pending = usePendingInMonth(month);
  /* edit = เปิดจากปุ่มแก้ไข — กล่องจะเปิดช่องแก้รายการแรกให้เลย ไม่ต้องหาเอง */
  const [viewing, setViewing] = useState<{ id: string; edit: boolean } | null>(null);
  const [closing, setClosing] = useState(false);
  /* มือถือ: เลือกกลุ่มก่อน แล้วค่อยเห็นขั้นตอนกับรายการ · เลือกรอบจากปฏิทินแทนดรอปดาวน์ */
  const [mgroup, setMgroup] = useState<Tab | null>(urlGroup ? (urlGroup === "day" ? "daily" : "month") : null);
  const [cal, setCal] = useState(false);
  /* ปุ่มย้อนกลับบนแถบหัว: อยู่ในกลุ่ม = กลับไปหน้าเลือกกลุ่ม */
  const syncGroupUrl = useGroupUrl();
  /* สี่ขั้นนี้คือหน้าเดียวกัน — ปุ่มย้อนกลับพากลับไปหน้าเลือกกลุ่มเสมอ
     ไม่ไล่ย้อนทีละขั้นที่เพิ่งข้ามมา (เจ้าของสั่ง 2 ต.ค. 2569) */
  useGroupBack(mgroup !== null, () => {
    setMgroup(null);
    syncGroupUrl(null);
  });

  const period = hr.periods.find((p) => p.month === month)!;
  const group: PayGroup = tab === "month" ? "month" : "day";
  /*
   * ล็อกแยกตามกลุ่ม — ปิดรอบกลุ่มไหนล็อกแค่กลุ่มนั้น (รอบที่ 257 · ผลทดสอบ ATT-HR-19/20)
   * ของเดิมถือว่าปิดกลุ่มไหนก็ล็อกทั้งเดือนทุกกลุ่ม ตามที่ฐานข้อมูลทำไว้ในรอบที่ 199
   * ผลคือปิดกลุ่มทดลองงานแล้ว กลุ่มพนักงานตรวจรายการค้างไม่ได้ จึงปิดรอบไม่ได้อีกเลย
   * ตอนนี้ฐานข้อมูลล็อกแยกกลุ่มแล้ว หน้าจอจึงดูแค่กลุ่มของแท็บที่เปิดอยู่
   */
  const groupClosed = group === "month" ? period.closed : period.dayClosed;
  /* ล็อกของหน้านี้คือกลุ่มของแท็บที่เปิดอยู่ ตรงกับด่านของฐานข้อมูล */
  const locked = groupClosed;
  const cycle = hrCycle(month);

  /* คนที่มีรายการต้องตรวจขึ้นก่อน เพราะนั่นคือสิ่งเดียวที่กั้นไม่ให้ปิดรอบ */
  const people = hr.emp
    .filter((e) => inPeriod(e, month))
    .map((e) => {
      const r = recIn(time, e.id, month);
      const days = isDaily(e)
        ? workedDaysIn(e, cycle, time, today)
        : daysOf(e, month).length - leaveDays(r);
      return { e, r, days };
    })
    .sort((a, b) => openIssues(b.r).length - openIssues(a.r).length);

  const monthly = people.filter((x) => !isDaily(x.e));
  const daily = people.filter((x) => isDaily(x.e));

  const dailyDays = daily.reduce((n, x) => n + x.days, 0);
  const dailyOt = daily.reduce((n, x) => n + otHours(x.r), 0);

  const current = viewing ? hr.emp.find((e) => e.id === viewing.id) : undefined;
  const list = tab === "month" ? monthly : daily;
  /* รายการค้างตรวจและใบรออนุมัติ นับเฉพาะคนในกลุ่มที่กำลังดูอยู่ */
  const groupOpen = issuesOf(list);
  const groupPending = list.reduce(
    (n, x) => n + (pending[x.e.id] ? pending[x.e.id].leave + pending[x.e.id].ot : 0),
    0,
  );
  /*
   * ใบลาและใบโอทีที่อนุมัติแล้วแต่ไม่โผล่ในรอบ — เฉพาะคนในกลุ่มที่กำลังดูอยู่
   * รอบเวลาทำงานคือจุดตัดของสองชนิดนี้ ปิดไปทั้งที่ยังไม่เข้า = ชั่วโมงและวันลาหายถาวร
   * จึงกั้นไม่ให้ปิด ไม่ใช่แค่เตือน (ผู้ใช้กำหนด 23 ก.ย. 2569) ส่วนใบเบิกไปกั้นที่รอบเงินเดือน
   */
  const inList = new Set(list.map((x) => x.e.id));
  const missing = useMissingApproved(cycle).filter(
    (x) => x.kind !== "expense" && inList.has(x.emp),
  );
  /*
   * ปิดรอบได้เมื่อถึงวันตัดรอบแล้วเท่านั้น (ผู้ใช้กำหนด 23 ก.ย. 2569) ทั้งกลุ่มรายเดือนและรายวัน
   * วันตัดรอบคือวันสุดท้ายของช่วง อ่านจากค่าที่ผู้ดูแลระบบตั้งไว้ ไม่ใช่เลข 25 ที่เขียนตาย
   * ปิดก่อนถึงวันนั้น = ปิดรอบที่ยังมีวันทำงานเหลืออยู่ ตัวเลขจะเพิ่มหลังปิดแน่นอน
   */
  /*
   * ปิดได้ตั้งแต่วันถัดจากวันตัดรอบ — วันตัดรอบเองยังตอกบัตรได้จนเย็น
   * ของเดิมปิดได้ตั้งแต่เช้าวันที่ 25 แต่รายการของวันนั้นยังเกิดเพิ่ม ปุ่มจึงถูกกั้นทั้งวัน
   * (ATT-P21 · เจ้าของเลือก "รอให้วันจบ" 2 ธ.ค. 2569)
   */
  const cutReady = today > cycle.to;
  const closeWhy = !cutReady
    ? `ปิดรอบได้ตั้งแต่วันถัดจากวันตัดรอบ (${thaiDate(cycle.to)})`
    : groupOpen > 0
      ? `ยังมีรายการที่ต้องตรวจ ${groupOpen} รายการ`
      : missing.length > 0
        ? `มีใบที่อนุมัติแล้วยังไม่เข้ารอบนี้ ${missing.length} ใบ — ปิดรอบตอนนี้เวลาก้อนนี้จะหาย`
        : undefined;
  const closedAt = group === "month" ? period.closedAt : period.dayClosedAt;
  const closedById = group === "month" ? period.closedBy : period.dayClosedBy;
  const reopenedTimes = (group === "month" ? period.reopened : period.dayReopened).length;
  const closedBy = closedById ? (empOf(hr.emp, closedById)?.name ?? closedById) : "";

  return (
    <div className="space-y-4">
      {/* มือถือ: ชื่อรอบ + ปุ่มปฏิทิน แทนแถบหัวเรื่องกับดรอปดาวน์เดือนของจอคอม */}
      <PayHead title={thaiMonth(month)} onCal={() => setCal(true)} />

      {cal && (
        <CycleSheet
          months={hr.periods.map((p) => p.month)}
          selected={month}
          onPick={(m) => {
            setMonth(m);
            setViewing(null);
            setCal(false);
          }}
          onClose={() => setCal(false)}
        />
      )}

      {mgroup === null && (
        <PaySummary
          items={[
            { k: "คนในรอบ", v: String(people.length), u: "คน" },
            { k: "ต้องตรวจ", v: String(issuesOf(people)), u: "รายการ" },
            { k: "วันลาในรอบ", v: String(people.reduce((n, x) => n + leaveDays(x.r), 0)), u: "วัน" },
            { k: "โอทีในรอบ", v: String(Math.round(people.reduce((n, x) => n + otHours(x.r), 0) * 10) / 10), u: "ชม." },
          ]}
        />
      )}

      {mgroup === null && (
        <GroupTiles
          onPick={(g) => { setMgroup(g); syncGroupUrl(g === "daily" ? "day" : "month"); }}
          month={{
            n: monthly.length,
            note: period.closed ? "ปิดรอบแล้ว" : issuesOf(monthly) ? `ต้องตรวจ ${issuesOf(monthly)} รายการ` : "ตรวจครบแล้ว",
          }}
          daily={{
            n: daily.length,
            note: period.dayClosed ? "ปิดรอบแล้ว" : issuesOf(daily) ? `ต้องตรวจ ${issuesOf(daily)} รายการ` : "ตรวจครบแล้ว",
          }}
        />
      )}

      <div className="bar max-md:hidden!">
        {/* มุมซ้ายบอกว่ากำลังอยู่ขั้นไหนของสายรอบเงินเดือน และรอบนี้กินวันไหนถึงวันไหน
            ดรอปดาวน์ขวาบอกแค่ชื่อเดือน ไม่ได้บอกช่วงวันของรอบ (เจ้าของสั่ง 6 ต.ค. 2569) */}
        <div>
          <h1 className="text-[19px] leading-tight font-bold">ตรวจเวลาทำงาน</h1>
          <p className="num mt-1 text-[13px] text-muted-foreground">
            ช่วงรอบ {thaiDate(cycle.from)} – {thaiDate(cycle.to)}
          </p>
        </div>
        <div className="tools w-full flex-wrap items-end sm:w-auto">
          <Field label="รอบเดือน">
            <Select
              value={month}
              onChange={(e) => {
                setMonth(e.target.value);
                setViewing(null);
              }}
              aria-label="เลือกรอบเดือน"
              className="w-auto min-w-[170px] font-semibold"
            >
              {[...hr.periods].reverse().map((p) => (
                <option key={p.month} value={p.month}>
                  {thaiMonth(p.month)}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      </div>

      <div className={mgroup === null ? "max-md:hidden" : ""}>
        <HrSteps month={month} group={tab === "daily" ? "day" : "month"} />
      </div>

      <ClashWarning month={month} />

      {mgroup !== null && (
        <GroupBack
          label={mgroup === "month" ? "พนักงาน" : "ทดลองงาน"}
          count={mgroup === "month" ? monthly.length : daily.length}
        />
      )}

      <section className={`panel glass flex flex-col ${mgroup === null ? "max-md:hidden!" : ""}`}>
        <div className="strip">
          {/* แท็บสลับกลุ่มเอาออก — เลือกกลุ่มจากเมนูย่อย "พนักงาน / ทดลองงาน" แทน (ระบบต้นฉบับ 5 ต.ค. 2569) */}
          {groupClosed ? (
            /* ปิดแล้วปิดเลย ป้ายแทนที่ปุ่ม ไม่มีทางเปิดกลับ */
            <span className="tag t-ok my-2 ml-auto">
              <i />
              ปิดรอบแล้ว {thaiDate(closedAt)}
            </span>
          ) : (
            /* มือถือ: ปุ่มปิดรอบย้ายไปท้ายรายการ ให้ไล่ดูข้อมูลก่อน (ต้นแบบ pay-bottom) */
            <button
              type="button"
              className="btn solid btn-solid my-2 ml-auto disabled:opacity-45 max-md:hidden!"
              style={{ height: 38 }}
              /* ปิดรอบไม่ได้ถ้ายังไม่ถึงวันตัดรอบ หรือยังมีรายการค้างตรวจ
                 กันตรงนี้ ไม่ใช่ไปเตือนตอนกดยืนยัน */
              disabled={Boolean(closeWhy)}
              title={closeWhy}
              onClick={() => setClosing(true)}
            >
              ปิดรอบ
            </button>
          )}
        </div>

        {/* บนมือถือไม่มีการชี้ค้าง เหตุผลที่ปิดรอบไม่ได้จึงต้องอยู่บนหน้าจอ ไม่ใช่ซ่อนใน title */}

        {!groupClosed && closeWhy && (
          <p className="border-b border-border px-4 py-2.5 text-[12.5px] text-muted-foreground sm:hidden">
            ยังปิดรอบไม่ได้ — {closeWhy}
          </p>
        )}

        {/* ใบที่อนุมัติแล้วแต่ไม่ปรากฏในรอบ — เคยเงียบมาแล้ว ต้องเห็นบนหน้าจอ ไม่ใช่รอให้พนักงานทัก */}
        {missing.length > 0 && <MissingBox rows={missing} emp={hr.emp} />}

        <div className="scroll-stable min-h-0 flex-1 overflow-auto max-sm:hidden">
          {/* จอ 1280 เหลือพื้นที่ราว 980 — กว้างขั้นต่ำ 1100 ทำให้คอลัมน์ "จัดการ" ถูกตัด (ATT-P19 ข้อ 10) */}
          <table className="data-table cards-sm min-w-[900px]">
            <thead>
              <tr>
                <th>พนักงาน</th>
                {tab === "month" ? (
                  <Th w={110} unit="วัน">วันทำงาน</Th>
                ) : (
                  <Th w={118} unit="วัน">วันที่มาทำงาน</Th>
                )}
                <Th w={116} unit="ชม.">ชั่วโมงทำงาน</Th>
                <Th w={104} unit="นาที">มาสาย</Th>
                <Th w={96} unit="วัน">ลา</Th>
                <Th w={110} unit="ชม.">โอทีวันธรรมดา</Th>
                <Th w={104} unit="ชม.">โอทีวันหยุด</Th>
                <th style={{ width: 128 }}>ต้องตรวจ</th>
                <th className="c" style={{ width: 110 }}>จัดการ</th>
              </tr>
            </thead>
            <tbody>
              {list.length === 0 ? (
                <tr>
                  {/* หัวตารางมี 9 ช่อง แถวว่างต้องกว้างเท่ากัน (ATT-P19 ข้อ 3) */}
                  <td colSpan={9} className="py-12 text-center text-muted-foreground">
                    {tab === "month" ? "ไม่มีพนักงานในรอบนี้" : "ไม่มีพนักงานทดลองงานในรอบนี้"}
                  </td>
                </tr>
              ) : (
                list.map((x) => (
                  <TimeRow
                    key={x.e.id}
                    line={x}
                    waitDocs={(pending[x.e.id]?.leave ?? 0) + (pending[x.e.id]?.ot ?? 0)}
                    waitDays={pending[x.e.id]?.leaveDays ?? 0}
                    locked={locked}
                    dayLabel={tab === "month" ? "วันทำงาน (วัน)" : "วันที่มาทำงาน (วัน)"}
                    onOpen={() => setViewing({ id: x.e.id, edit: false })}
                    onEdit={() => setViewing({ id: x.e.id, edit: true })}
                  />
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* มือถือ: การ์ดย่อคนละใบ ชื่อ + สถานะตรวจอยู่บนสุด ตัวเลขเวลาเป็นกริด แตะการ์ดเพื่อดูรายวัน */}
        <PhoneList
          empty={
            list.length === 0
              ? tab === "month"
                ? "ไม่มีพนักงานในรอบนี้"
                : "ไม่มีพนักงานทดลองงานในรอบนี้"
              : undefined
          }
        >
          {list.map((x) => (
            <TimeCard
              key={x.e.id}
              line={x}
              waitDocs={(pending[x.e.id]?.leave ?? 0) + (pending[x.e.id]?.ot ?? 0)}
              waitDays={pending[x.e.id]?.leaveDays ?? 0}
              locked={locked}
              dayLabel={tab === "month" ? "วันทำงาน" : "วันที่มาทำงาน"}
              onOpen={() => setViewing({ id: x.e.id, edit: false })}
              onEdit={() => setViewing({ id: x.e.id, edit: true })}
            />
          ))}
        </PhoneList>

        {/* มือถือ: ปุ่มปิดรอบอยู่ท้ายรายการ เต็มความกว้าง (ต้นแบบ pay-bottom ชุด 1 ต.ค. 2569) */}
        {!groupClosed && (
          <div className="px-4 pt-3.5 md:hidden">
            <button
              type="button"
              className="btn solid btn-solid h-[50px]! w-full justify-center rounded-[14px]! text-[15px] disabled:opacity-45"
              disabled={Boolean(closeWhy)}
              onClick={() => setClosing(true)}
            >
              ปิดรอบ
            </button>
          </div>
        )}

        {/* แถบท้ายมีเฉพาะแท็บรายวัน ตามต้นแบบ */}
        {tab === "month" ? null : (
          <div className="foot flex-col items-stretch gap-3 text-center sm:flex-row sm:items-center sm:text-left">
            <span className="flex flex-wrap items-center gap-2">
              {/* รอบที่จบไปแล้วต้องไม่เขียนว่านับถึงวันนี้ (ATT-P19 ข้อ 2) */}
              คิดค่าจ้างตามวันที่มาทำงานจริง นับถึง {thaiDate(today < cycle.to ? today : cycle.to)}
              <CycleTag
                locked={locked}
                ended={today > cycle.to}
                open={groupOpen}
                at={closedAt}
                by={closedBy}
                reopened={reopenedTimes}
              />
            </span>
            {daily.length > 0 && (
              /* สองบรรทัดตาม mockup (dayFoot) */
              <span className="sum flex flex-col sm:ml-auto">
                <span>
                  วันที่มาทำงานรวม<b>{dailyDays}</b> วัน
                </span>
                <span>
                  โอที<b>{dailyOt.toFixed(2)}</b> ชม.
                </span>
              </span>
            )}
          </div>
        )}
      </section>

      {current && viewing && (
        <DayDetail
          key={current.id}
          emp={current}
          month={month}
          locked={locked}
          rec={recIn(time, current.id, month)}
          onClose={() => setViewing(null)}
        />
      )}

      {closing && !groupClosed && (
        <CloseDialog
          month={month}
          group={group}
          blocked={Boolean(closeWhy)}
          why={closeWhy}
          people={list.length}
          sum={sumOf(list)}
          pending={groupPending}
          missing={missing}
          emp={hr.emp}
          today={today}
          onClose={() => setClosing(false)}
        />
      )}
    </div>
  );
}

/** หัวคอลัมน์ตัวเลข — หน่วยอยู่บรรทัดล่าง จะได้ไม่ดันคอลัมน์ให้กว้าง */
function Th({ w, unit, children }: { w: number; unit: string; children: React.ReactNode }) {
  return (
    <th className="c" style={{ width: w }}>
      {children}
      <span className="mt-0.5 block text-[10.5px] font-medium text-muted-foreground">({unit})</span>
    </th>
  );
}

function TimeRow({
  line: { e, r, days },
  waitDocs,
  waitDays,
  locked,
  dayLabel,
  onOpen,
  onEdit,
}: {
  line: Line;
  /** จำนวนใบลา/โอทีของคนนี้ที่ผู้อนุมัติยังไม่ตัดสิน — ตัวเลขของรอบยังขยับได้ */
  waitDocs: number;
  /** วันลาที่ยื่นไว้แต่ยังไม่อนุมัติ — ยังไม่เข้าช่อง "ลา" ของรอบ */
  waitDays: number;
  locked: boolean;
  dayLabel: string;
  onOpen: () => void;
  onEdit: () => void;
}) {
  const open = openIssues(r).length;
  const fixed = r.issues.length - open;
  return (
    /* กดที่ไหนก็ได้ในแถวเพื่อดูรายละเอียดรายวัน ไม่ต้องเล็งปุ่มเล็ก ๆ */
    <tr
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(ev) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          onOpen();
        }
      }}
      aria-label={`ดูรายละเอียดรายวันของ ${e.name}`}
      className={`cursor-pointer ${open ? "bg-[#FFF7F7]" : ""}`}
    >
      <td data-label="พนักงาน">
        <b className="block truncate text-[13.5px] font-semibold">{e.name}</b>
        <em className="block truncate text-[11.5px] not-italic text-muted-foreground">
          {hrPos(e.pos).label}
        </em>
      </td>
      <td data-label={dayLabel} className="c num">
        {days}
      </td>
      <Num label="ชั่วโมงทำงาน (ชม.)" v={workHours(days, r, e)} fixed2 />
      <Num label="มาสาย (นาที)" v={lateMin(r)} />
      {/* ลา = ที่อนุมัติแล้วเท่านั้น · ใบที่ยังรออนุมัติบอกไว้ข้างล่าง ยังไม่นับเป็นวันลา */}
      <td data-label="ลา (วัน)" className={`c num ${leaveDays(r) ? "" : "text-muted-foreground"}`}>
        {leaveDays(r)}
        {waitDays > 0 && (
          <span className="mt-0.5 block text-[10.5px] font-medium text-[var(--warning)]">
            รออนุมัติ {waitDays}
          </span>
        )}
      </td>
      <Num label="โอทีวันธรรมดา (ชม.)" v={otHours(r, "after_work")} fixed2 />
      {/* วันหยุดราชการรวมอยู่ในช่องวันหยุด — ต้นแบบแยกแค่วันธรรมดากับวันหยุด (เรตยังคิดแยกในเงินเดือน) */}
      <Num label="โอทีวันหยุด (ชม.)" v={otHours(r, "holiday") + otHours(r, "public")} fixed2 />
      <td data-label="ต้องตรวจ">
        {open > 0 ? (
          /* ป้ายนี้เป็นปุ่มจริง ๆ — เดิมเป็นข้อความเฉย ๆ ต้องเดาว่าคลิกทั้งแถวได้
             (ทดสอบฝ่ายบุคคล 30 ก.ย. 2569) */
          <button
            type="button"
            onClick={(ev) => {
              ev.stopPropagation();
              onOpen();
            }}
            className="tag t-late cursor-pointer underline-offset-2 hover:underline"
            aria-label={`ตรวจรายการของ ${e.name} ${open} รายการ`}
          >
            <i />
            ต้องตรวจ {open} ›
          </button>
        ) : fixed > 0 ? (
          <span className="tag t-early">
            <i />
            บันทึกเหตุผลแล้ว
          </span>
        ) : waitDocs > 0 ? (
          /* ใบลา/โอทีที่ยังไม่ตัดสินทำให้ตัวเลขยังขยับได้ — บอกตั้งแต่ในตาราง
             ไม่ใช่ไปรู้ตอนกดปิดรอบ (ทดสอบฝ่ายบุคคล 30 ก.ย. 2569) */
          <span className="tag t-early">
            <i />
            รออนุมัติ {waitDocs} ใบ
          </span>
        ) : (
          <span className="tag t-ok">
            <i />
            ครบถ้วน
          </span>
        )}
      </td>
      <td data-label="จัดการ" className="c">
        {/* แถวที่ครบถ้วนไม่มีอะไรต้องแก้ ปุ่มแก้ไขจึงขึ้นเฉพาะแถวที่มีรายการต้องตรวจ */}
        {locked || r.issues.length === 0 ? (
          <span className="text-muted-foreground">—</span>
        ) : (
          <button
            type="button"
            onClick={(ev) => {
              ev.stopPropagation();
              onEdit();
            }}
            aria-label={`แก้ไขเวลาของ ${e.name}`}
            title="แก้ไข"
            className="iconbtn glass-thin mx-auto"
            style={{ width: 32, height: 32 }}
          >
            <PencilIcon className="size-4" strokeWidth={1.9} />
          </button>
        )}
      </td>
    </tr>
  );
}

/** การ์ดของหนึ่งคนบนมือถือ — ข้อมูลชุดเดียวกับแถวในตาราง */
function TimeCard({
  line: { e, r, days },
  waitDocs,
  waitDays,
  locked,
  dayLabel,
  onOpen,
  onEdit,
}: {
  line: Line;
  /** ใบลา/โอทีที่ยังไม่ตัดสินของคนนี้ */
  waitDocs: number;
  waitDays: number;
  locked: boolean;
  dayLabel: string;
  onOpen: () => void;
  onEdit: () => void;
}) {
  /*
   * ต้นแบบชุด 1 ต.ค. 2569 (บล็อก ts-collapse) พับการ์ดไว้ก่อน
   * เห็นแค่ชื่อ ตำแหน่ง และสถานะต้องตรวจ แตะแล้วค่อยกางตัวเลขของรอบ
   * รอบหนึ่งมีสิบกว่าคน ถ้ากางหมดตั้งแต่แรกต้องปัดยาวกว่าจะเจอคนที่ติดปัญหา
   */
  const [open, setOpen] = useState(false);
  const issues = openIssues(r).length;
  const fixed = r.issues.length - issues;
  const late = lateMin(r);
  const lv = leaveDays(r);
  const otW = otHours(r, "after_work");
  const otH = otHours(r, "holiday") + otHours(r, "public");
  const badge =
    issues > 0 ? (
      <span className="tag t-late">
        <i />
        ต้องตรวจ {issues}
      </span>
    ) : fixed > 0 ? (
      <span className="tag t-early">
        <i />
        บันทึกเหตุผลแล้ว
      </span>
    ) : waitDocs > 0 ? (
      <span className="tag t-early">
        <i />
        รออนุมัติ {waitDocs} ใบ
      </span>
    ) : (
      <span className="tag t-ok">
        <i />
        ครบถ้วน
      </span>
    );
  return (
    <PhoneCard
      title={e.name}
      sub={hrPos(e.pos).label}
      alert={issues > 0}
      /* สถานะอยู่ขวาชื่อ เห็นได้ทั้งตอนพับและตอนกาง */
      amount={badge}
      onOpen={() => setOpen(!open)}
      openLabel={`${open ? "ซ่อน" : "ดู"}รายละเอียดของ ${e.name}`}
      statRows
      stats={
        open
          ? [
              { label: dayLabel, value: `${days} วัน` },
              { label: "มาสาย (นาที)", value: late, muted: !late },
              /* ลาที่อนุมัติแล้ว · ใบที่ยังรออนุมัติต่อท้ายให้เห็น ยังไม่นับเป็นวันลา */
              { label: "ลา (วัน)", value: waitDays > 0 ? `${lv} (รอ ${waitDays})` : lv, muted: !lv && !waitDays },
              { label: "โอทีวันธรรมดา", value: `${otW.toFixed(2)} ชม.`, muted: !otW },
              { label: "โอทีวันหยุด", value: `${otH.toFixed(2)} ชม.`, muted: !otH },
            ]
          : undefined
      }
      actions={
        open ? (
          <>
            <button
              type="button"
              className="btn border-0! bg-[#FAF6F7]! font-bold text-primary!"
              onClick={onOpen}
            >
              ดูรายละเอียดรายวัน
            </button>
            {!locked && r.issues.length > 0 && (
              <button type="button" className="btn glass-thin" onClick={onEdit}>
                <PencilIcon className="size-4" strokeWidth={1.9} />
                แก้ไขรายการที่ต้องตรวจ
              </button>
            )}
          </>
        ) : undefined
      }
    >
      {/* บอกว่าแตะได้ ไม่งั้นการ์ดที่พับอยู่ดูเหมือนไม่มีอะไรข้างใน */}
      <p className="mt-1.5 flex items-center gap-1 text-[12px] whitespace-nowrap text-[#9A8E91]">
        {open ? "ซ่อนรายละเอียด" : "แตะเพื่อดูรายละเอียด"}
        <ChevronDownIcon className={`size-3.5 ${open ? "rotate-180" : ""}`} strokeWidth={2.4} />
      </p>
    </PhoneCard>
  );
}

/** ศูนย์ให้จางลง เพื่อให้ตาจับเฉพาะช่องที่มีตัวเลขจริง */
function Num({ label, v, fixed2 }: { label: string; v: number; fixed2?: boolean }) {
  return (
    <td data-label={label} className={`c num ${v ? "" : "text-muted-foreground"}`}>
      {fixed2 ? v.toFixed(2) : v}
    </td>
  );
}

// ─── รายละเอียดรายวันของคนเดียว ───────────────────────────────────

export function DayDetail({
  emp,
  month,
  locked,
  rec,
  canJudge = true,
  onClose,
}: {
  emp: Employee;
  month: string;
  locked: boolean;
  rec: TimeRec;
  /** สรุปว่ามาทำงานจริงหรือขาดงาน เป็นสิทธิ์ของฝ่ายบุคคลคนเดียว (ผู้บริหารที่ทำแทนไม่มีปุ่มนี้) */
  canJudge?: boolean;
  onClose: () => void;
}) {
  const [notes, setNotes] = useState<Record<string, string>>({});
  /* บันทึกไม่ผ่านต้องขึ้นให้เห็น — ผลการตรวจมีผลกับเงินเดือน ปล่อยเงียบไม่ได้ */
  const [busy, setBusy] = useState("");
  const [failed, setFailed] = useState("");
  /* กล่องเติมเวลาที่ขาด และกล่องแก้นาทีมาสาย — ทีละวัน */
  const [fill, setFill] = useState<{ day: string; type: "in" | "out"; time: string; why: string } | null>(null);
  /*
   * เวลาตั้งต้นของกล่องเติมเวลา — อ่านจากตั้งค่าระบบ และตามกะของคนที่กำลังดูอยู่
   * (แม่บ้านเข้า 08:00 ออก 17:00 ไม่เหมือนคนอื่น) ห้ามใส่เป็นเวลาตายตัวในหน้านี้
   */
  const shift = roleShift(rolesOfEmployee(emp)[0] ?? "");
  const defaultTime = (type: "in" | "out") => (type === "out" ? shift.end : shift.start);
  const [fixLate, setFixLate] = useState<{ day: string; min: string; was: number; why: string } | null>(null);
  /* กล่องลบเวลาที่ฝ่ายบุคคลเติมผิด — ต้องบอกเหตุผลเหมือนตอนเติม (ATT-P27) */
  const [dropping, setDropping] = useState<{ id: string; label: string; why: string } | null>(null);
  /* เวลาที่ฝ่ายบุคคลเติมให้คนนี้ แยกตามวัน — ใช้โชว์ปุ่มลบใต้รายการที่ต้องตรวจ */
  const punchesOfEmp = usePunchesByEmp()[emp.id] ?? [];
  const filledOn = (day: string) =>
    punchesOfEmp.filter((r) => r.byHr && dayKey(new Date(r.at)) === day);

  async function doRemove() {
    if (!dropping || !dropping.why.trim()) return;
    setBusy(dropping.id);
    const res = await removeFilledTime(dropping.id, dropping.why.trim());
    setBusy("");
    if (!res.ok) return setFailed(res.message);
    setFailed("");
    setDropping(null);
  }

  async function doFill() {
    if (!fill || !fill.why.trim() || !/^\d{2}:\d{2}$/.test(fill.time)) return;
    setBusy(fill.day);
    const res = await fillMissingPunch(emp.id, fill.type, fill.day, fill.time, fill.why.trim());
    setBusy("");
    if (res.ok) setFill(null);
    setFailed(res.ok ? "" : res.message);
  }

  async function doFixLate() {
    if (!fixLate || !fixLate.why.trim()) return;
    const min = Number(fixLate.min);
    /* ใส่ตัวอักษรหรือเลขติดลบ ต้องบอกเหตุ ไม่ใช่กดแล้วเงียบ (ATT-P19 ข้อ 1) */
    if (!Number.isFinite(min) || min < 0) {
      setFailed("นาทีมาสายต้องเป็นตัวเลขตั้งแต่ 0 ขึ้นไป");
      return;
    }
    setBusy(fixLate.day);
    const res = await setLateMin(emp.id, fixLate.day, Math.round(min), fixLate.why.trim(), fixLate.was);
    setBusy("");
    if (res.ok) setFixLate(null);
    setFailed(res.ok ? "" : res.message);
  }

  async function decide(empId: string, day: string, absent: boolean) {
    const note = (notes[day] ?? "").trim();
    if (!note) return;
    setBusy(day);
    const res = await noteIssue(empId, day, note, absent);
    setBusy("");
    setFailed(res.ok ? "" : res.message);
  }

  /* รวมทุกอย่างเข้าเป็น "วันที่" เดียวกัน เพราะวันหนึ่งอาจมาสายและมีโอทีพร้อมกัน */
  const byDay = new Map<string, React.ReactNode[]>();
  const push = (d: string, node: React.ReactNode) => {
    byDay.set(d, [...(byDay.get(d) ?? []), node]);
  };

  /* วันที่แจ้งทำงานที่บ้านไว้ — ไม่ใช่งานที่ต้องตาม แต่ต้องเห็นว่าวันนั้นเกิดอะไร (ATT-P24) */
  for (const x of rec.wfh ?? []) {
    push(
      x.d,
      <span key={`wfh-${x.d}`} className="tag t-info">
        <i />
        ทำงานที่บ้าน{x.reason ? ` · ${x.reason}` : ""}
        {x.note ? ` · ${x.note}` : ""}
      </span>,
    );
  }

  for (const x of rec.late) {
    push(
      x.d,
      <span key={`late-${x.d}`} className="flex flex-wrap items-center gap-2">
        <span className="tag t-late">
          <i />
          มาสาย {x.min} นาที
        </span>
        {x.was != null && (
          <em className="num basis-full text-[11.5px] not-italic text-muted-foreground">
            แก้จาก {x.was} นาที
          </em>
        )}
        {/* มาตรงเวลาแต่กดช้าเพราะแบตหมด/เน็ตล่ม ต้องแก้ได้ แต่ต้องมีเหตุผลและเห็นค่าเดิมเสมอ */}
        {!locked && (
          <button
            type="button"
            className="btn glass-thin btn-mini"
            onClick={() => setFixLate({ day: x.d, min: String(x.min), was: x.was ?? x.min, why: "" })}
          >
            แก้นาที
          </button>
        )}
      </span>,
    );
  }

  for (const x of rec.leave) {
    push(
      x.d,
      <span key={`lv-${x.d}`} className="tag t-info">
        <i />
        {HR_LEAVE_LABEL[x.type]}
        {x.span === "half" ? " ครึ่งวัน" : ""}
      </span>,
    );
  }

  for (const x of rec.ot) {
    push(
      x.d,
      <span key={`ot-${x.d}`} className="flex flex-wrap items-center gap-2">
        <span className="tag t-early">
          <i />
          โอที {x.h.toFixed(2)} ชม. {HR_OT_LABEL[otKindAt(x)]}
        </span>
        {x.was != null && (
          <em className="num basis-full text-[11.5px] not-italic text-muted-foreground">
            แก้จาก {x.was.toFixed(2)} ชม.
          </em>
        )}
      </span>,
    );
  }

  const days = [...byDay.keys()].sort();

  return (
    <Sheet
      title={`${emp.name} ${thaiMonth(month)}`}
      wide
      onClose={onClose}
      footer={
        <button type="button" className="btn glass-thin" onClick={onClose}>
          ปิด
        </button>
      }
    >
      {/* มือถือ: รายการที่ต้องตรวจขึ้นก่อน เพราะเป็นงานที่ต้องทำ ส่วนวันที่มีรายการเป็นข้อมูลอ่านอย่างเดียว
          (ต้นแบบ ts-detail ชุด 1 ต.ค. 2569) */}
      <div className="max-sm:flex max-sm:flex-col max-sm:gap-3.5">
      {/* ผู้ใช้สั่ง 1 ต.ค. 2569 — กล่องนี้แสดงตัวเลขกับข้อมูลพอ หัวข้อไหนไม่มีของก็ไม่ต้องขึ้น */}
      {days.length > 0 && (
      <section>
        <h3 className="mb-2.5 text-[12.5px] font-bold text-primary max-sm:text-[14px] max-sm:text-foreground">วันที่มีรายการ</h3>
        {(
          days.map((d) => (
            <div key={d} className={`border-t border-border py-3 first:border-t-0 first:pt-1 max-sm:mb-2 ${PANEL_DAY}`}>
              <p className={`num text-[12px] font-semibold text-muted-foreground ${PANEL_DT}`}>{thaiDate(d)}</p>
              <div className="mt-2 flex flex-wrap items-center gap-2.5">{byDay.get(d)}</div>
            </div>
          ))
        )}
      </section>
      )}

      {rec.issues.length > 0 && (
      <section className="mt-5 border-t border-border pt-4 max-sm:order-first max-sm:mt-0 max-sm:border-0 max-sm:pt-0">
        <h3 className="mb-2.5 text-[12.5px] font-bold text-primary max-sm:text-[14px]">รายการที่ต้องตรวจ</h3>
        {failed && (
          <p role="status" className="mb-2.5 rounded-[11px] bg-[var(--destructive-soft)] px-3.5 py-2.5 text-[12.5px] font-semibold text-destructive">
            บันทึกไม่สำเร็จ: {failed}
          </p>
        )}
        {fill && (
          <div className="mb-3 rounded-[12px] border border-primary/30 bg-card p-3">
            <p className="text-[12.5px] font-semibold">
              เติมเวลา{fill.type === "in" ? "เข้างาน" : "ออกงาน"} วันที่ {thaiDate(fill.day)}
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <select
                value={fill.type}
                aria-label="ชนิดเวลาที่เติม"
                onChange={(e) => {
                  /* สลับชนิดแล้วเวลาต้องตามไปด้วย ไม่งั้นค้างเป็น "เข้างาน 18:00" ซึ่งเป็นไปไม่ได้ */
                  const type = e.target.value as "in" | "out";
                  setFill({ ...fill, type, time: defaultTime(type) });
                }}
                className="field-control h-9 rounded-[10px] px-2 text-[13px]"
              >
                <option value="in">เวลาเข้างาน</option>
                <option value="out">เวลาออกงาน</option>
              </select>
              <Time24Input
                value={fill.time}
                aria-label="เวลาที่เติม"
                onChange={(e) => setFill({ ...fill, time: e.target.value })}
                className="field-control num h-9 w-[120px] rounded-[10px] px-2 text-[13px]"
              />
              <input
                value={fill.why}
                aria-label="เหตุผลที่เติมเวลา"
                placeholder="เหตุผล เช่น มือถือแบตหมด ยืนยันกับหัวหน้าแล้ว"
                onChange={(e) => setFill({ ...fill, why: e.target.value })}
                className="field-control min-w-0 flex-1 rounded-[10px] px-3 text-[13px]"
                style={{ height: 36 }}
              />
              <button type="button" className="btn glass-thin btn-mini" onClick={() => setFill(null)}>
                ยกเลิก
              </button>
              <button
                type="button"
                className="btn solid btn-solid btn-mini disabled:opacity-45"
                disabled={!fill.why.trim() || busy === fill.day}
                onClick={() => void doFill()}
              >
                บันทึกเวลา
              </button>
            </div>
            <p className="mt-1.5 text-[11.5px] text-muted-foreground">
              เวลาที่เติมจะถูกบันทึกว่าฝ่ายบุคคลเป็นคนใส่ พร้อมเหตุผล และแก้ไม่ได้หลังปิดรอบ
            </p>
          </div>
        )}
        {fixLate && (
          <div className="mb-3 rounded-[12px] border border-primary/30 bg-card p-3">
            <p className="text-[12.5px] font-semibold">
              แก้นาทีมาสาย วันที่ {thaiDate(fixLate.day)} · เครื่องบันทึกไว้ {fixLate.was} นาที
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <input
                value={fixLate.min}
                inputMode="numeric"
                aria-label="นาทีที่มาสาย"
                onChange={(e) => setFixLate({ ...fixLate, min: e.target.value })}
                className="field-control num h-9 w-[90px] rounded-[10px] px-2 text-[13px]"
              />
              <input
                value={fixLate.why}
                aria-label="เหตุผลที่แก้นาทีมาสาย"
                placeholder="เหตุผล เช่น มาตรงเวลาแต่เน็ตล่ม"
                onChange={(e) => setFixLate({ ...fixLate, why: e.target.value })}
                className="field-control min-w-0 flex-1 rounded-[10px] px-3 text-[13px]"
                style={{ height: 36 }}
              />
              <button type="button" className="btn glass-thin btn-mini" onClick={() => setFixLate(null)}>
                ยกเลิก
              </button>
              <button
                type="button"
                className="btn solid btn-solid btn-mini disabled:opacity-45"
                disabled={!fixLate.why.trim() || busy === fixLate.day}
                onClick={() => void doFixLate()}
              >
                บันทึก
              </button>
            </div>
          </div>
        )}
        {(
          rec.issues.map((x) => (
            /* รายการที่ยังไม่ได้บันทึกเหตุผล ขึ้นกรอบชมพูให้สะดุดตา */
            <div
              key={x.d}
              className={`border-t border-border py-3 first:border-t-0 first:pt-1 max-sm:mb-2 ${PANEL_DAY} ${
                x.note || locked ? "" : "max-sm:border-[1.5px]! max-sm:border-[#F4D3D9]! max-sm:bg-card!"
              }`}
            >
              <p className={`num text-[12px] font-semibold text-muted-foreground ${PANEL_DT}`}>{thaiDate(x.d)}</p>
              <span className={`tag mt-2 ${x.note ? "t-early" : "t-late"}`}>
                <i />
                {HR_ISSUE_LABEL[x.kind]}
              </span>
              {x.note ? (
                <p className="mt-2 text-[12.5px] text-muted-foreground">
                  {x.absent ? "สรุปว่าขาดงาน · หักเต็มวัน · " : "ตรวจแล้ว มาทำงานจริง · "}
                  {x.note}
                </p>
              ) : locked ? (
                <p className="mt-2 text-[12.5px] text-muted-foreground">รอบนี้ปิดแล้ว</p>
              ) : (
                <div className="mt-2.5 flex items-center gap-2 max-sm:w-full max-sm:flex-col max-sm:items-stretch">
                  {canJudge && (
                    <>
                    <input
                      value={notes[x.d] ?? ""}
                      onChange={(e) => setNotes((v) => ({ ...v, [x.d]: e.target.value }))}
                      placeholder="ระบุเหตุผลหรือผลการตรวจสอบ"
                      aria-label={`เหตุผลของวันที่ ${thaiDate(x.d)}`}
                      style={{ height: 36 }}
                      className="field-control min-w-0 flex-1 rounded-[10px] px-3 text-[13px] max-sm:h-[46px]! max-sm:w-full max-sm:rounded-[12px] max-sm:text-[14.5px]"
                    />
                    {/* สองทางเท่านั้น — มาทำงานจริง (ไม่หัก) หรือขาดงานจริง (หักเต็มวัน)
                        ต้องให้ฝ่ายบุคคลสรุป ไม่ใช่ให้ระบบเดาจากการไม่มีบันทึกเวลา (เจ้าของตัดสิน 6 ต.ค. 2569) */}
                    <button
                      type="button"
                      className="btn glass-thin flex-none disabled:opacity-45 max-sm:h-[46px]! max-sm:w-full max-sm:justify-center max-sm:rounded-[12px]!"
                      disabled={!(notes[x.d] ?? "").trim() || busy === x.d}
                      onClick={() => void decide(emp.id, x.d, false)}
                    >
                      มาทำงานจริง
                    </button>
                    <button
                      type="button"
                      className="btn solid btn-solid flex-none disabled:opacity-45 max-sm:h-[46px]! max-sm:w-full max-sm:justify-center max-sm:rounded-[12px]!"
                      disabled={!(notes[x.d] ?? "").trim() || busy === x.d}
                      title="หักเงินเต็มวันหนึ่งวัน — พนักงานรายเดือนหักเงินเดือน ÷ 30 ส่วนคนจ่ายรายวันไม่ได้ค่าจ้างของวันนั้นอยู่แล้ว"
                      onClick={() => void decide(emp.id, x.d, true)}
                    >
                      ขาดงาน
                    </button>
                    </>
                  )}
                  {/* มาทำงานจริงแต่ลืมกด — เติมเวลาให้ได้ ไม่ใช่ได้แค่เขียนหมายเหตุ */}
                  <button
                    type="button"
                    className="btn glass-thin flex-none max-sm:h-[46px]! max-sm:w-full max-sm:justify-center max-sm:rounded-[12px]!"
                    onClick={() =>
                      setFill({
                        day: x.d,
                        type: x.kind === "nopair" ? "out" : "in",
                        time: defaultTime(x.kind === "nopair" ? "out" : "in"),
                        why: "",
                      })
                    }
                  >
                    เติมเวลา
                  </button>
                </div>
              )}

              {/* เวลาที่ฝ่ายบุคคลเติมให้วันนี้ — เติมผิดต้องลบได้ ไม่ใช่ติดอยู่ถาวร (ATT-P27) */}
              {!locked && filledOn(x.d).length > 0 && (
                <ul className="mt-2 grid gap-1.5">
                  {filledOn(x.d).map((r) => (
                    <li key={r.id} className="flex flex-wrap items-center gap-2 text-[12.5px] text-muted-foreground">
                      <span>
                        ฝ่ายบุคคลเติม{r.type === "in" ? "เวลาเข้างาน" : "เวลาออกงาน"}{" "}
                        <b className="num font-semibold text-foreground">{hhmmOf(r.at)}</b>
                        {r.hrWhy ? ` · ${r.hrWhy}` : ""}
                      </span>
                      <button
                        type="button"
                        className="btn glass-thin btn-mini"
                        onClick={() =>
                          setDropping({
                            id: r.id,
                            label: `${thaiDate(x.d)} ${r.type === "in" ? "เวลาเข้างาน" : "เวลาออกงาน"} ${hhmmOf(r.at)}`,
                            why: "",
                          })
                        }
                      >
                        ลบเวลานี้
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))
        )}
      </section>
      )}

      {/* กล่องยืนยันลบเวลาที่เติมผิด — ต้องบอกเหตุผล ฐานข้อมูลเก็บประวัติไว้ */}
      {dropping && (
        <div className="mb-3 rounded-[12px] border border-destructive/30 bg-card p-3">
          <p className="text-[12.5px] font-semibold">ลบเวลาที่เติมไว้ · {dropping.label}</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <input
              value={dropping.why}
              aria-label="เหตุผลที่ลบเวลาที่เติม"
              placeholder="เหตุผล เช่น เติมผิดวัน หรือเติมซ้ำ"
              onChange={(e) => setDropping({ ...dropping, why: e.target.value })}
              className="field-control min-w-0 flex-1 rounded-[10px] px-3 text-[13px]"
              style={{ height: 36 }}
            />
            <button type="button" className="btn glass-thin btn-mini" onClick={() => setDropping(null)}>
              ยกเลิก
            </button>
            <button
              type="button"
              className="btn solid btn-solid btn-mini disabled:opacity-45"
              disabled={!dropping.why.trim() || busy === dropping.id}
              onClick={() => void doRemove()}
            >
              ลบเวลา
            </button>
          </div>
          <p className="mt-1.5 text-[11.5px] text-muted-foreground">
            ลบได้เฉพาะเวลาที่ฝ่ายบุคคลเติมเอง ระบบเก็บไว้ในประวัติว่าใครลบและเพราะอะไร
          </p>
        </div>
      )}

      {/* ไม่มีอะไรผิดปกติเลย ต้องบอกสั้น ๆ ไม่ใช่ปล่อยกล่องว่าง */}
      {days.length === 0 && rec.issues.length === 0 && (
        <p className="text-[12.5px] text-muted-foreground">ไม่มีวันที่ผิดจากปกติในรอบนี้</p>
      )}
      </div>
    </Sheet>
  );
}

/* มือถือ: แต่ละวันในกล่องรายละเอียดเป็นการ์ด ไม่ใช่แถวคั่นเส้น (ต้นแบบ ts-detail) */
const PANEL_DAY =
  "max-sm:flex max-sm:flex-col max-sm:items-start max-sm:gap-2 max-sm:rounded-[14px] max-sm:border-0! max-sm:bg-[#FAF6F7] max-sm:px-3.5 max-sm:py-3 max-sm:first:pt-3";
const PANEL_DT = "max-sm:text-[14px] max-sm:font-bold max-sm:text-foreground";

/* ปิดรอบต้องเคลียร์ทั้งสองแท็บ บอกบนแท็บเลยว่าค้างอยู่ฝั่งไหน ไม่งั้นต้องสลับไปหาเอง */
function issuesOf(list: { r: Parameters<typeof openIssues>[0] }[]) {
  return list.reduce((n, x) => n + openIssues(x.r).length, 0);
}

// ─── ปิดรอบ ──────────────────────────────────────────────────────

function CloseDialog({
  month,
  group,
  blocked,
  why,
  people,
  sum,
  pending,
  missing,
  emp,
  today,
  onClose,
}: {
  month: string;
  group: PayGroup;
  blocked: boolean;
  why?: string;
  people: number;
  sum: Sum;
  pending: number;
  missing: MissingReq[];
  emp: Employee[];
  today: string;
  onClose: () => void;
}) {
  const c = hrCycle(month);
  /* เหตุที่ปิดไม่สำเร็จ — ค้างกล่องไว้พร้อมเหตุผล ไม่ปิดทิ้งให้เข้าใจผิดว่าปิดรอบแล้ว */
  const [failed, setFailed] = useState("");

  function confirm() {
    /* กันไว้อีกชั้น เผื่อสถานะเปลี่ยนระหว่างเปิดกล่อง */
    if (blocked) return;
    setFailed("");
    void closePeriod(month, today, group).then((res) => {
      if (!res.ok) return setFailed(res.message);
      onClose();
    });
  }

  return (
    <Sheet
      title="ปิดรอบเวลาทำงาน"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn glass-thin" onClick={onClose}>
            ยกเลิก
          </button>
          <button
            type="button"
            className="btn solid btn-solid disabled:opacity-45"
            disabled={blocked}
            title={why}
            onClick={confirm}
          >
            ยืนยัน
          </button>
        </>
      }
    >
      {/* มือถือ: สรุปว่ากำลังปิดรอบไหน กลุ่มไหน เป็นกล่องสีชมพูอ่านง่าย (ต้นแบบ pay-dlg) */}
      <p className="text-[12.5px] text-muted-foreground max-sm:flex max-sm:flex-col max-sm:gap-0.5 max-sm:rounded-[14px] max-sm:bg-[#FDF0F2] max-sm:px-3.5 max-sm:py-3 max-sm:text-[13px]">
        <span className="max-sm:text-[16px] max-sm:font-bold max-sm:text-foreground">รอบ {thaiMonth(month)}</span>
        <span className="max-sm:text-[#8A5560]">
          <span className="max-sm:hidden"> · </span>
          {thaiDate(c.from)} – {thaiDate(c.to)}
        </span>
        <span className="max-sm:font-bold max-sm:text-primary">
          <span className="max-sm:hidden"> · </span>กลุ่ม {GROUP_LABEL[group]}
        </span>
      </p>
      {why && (
        <p className="mt-3 rounded-[11px] border border-[rgba(192,18,31,.2)] bg-[var(--destructive-soft)] px-3.5 py-2.5 text-[12.5px] leading-relaxed text-destructive">
          ยังปิดรอบไม่ได้ · {why}
        </p>
      )}
      {failed && (
        <p
          role="alert"
          className="mt-3 rounded-[11px] border border-[rgba(192,18,31,.2)] bg-[var(--destructive-soft)] px-3.5 py-2.5 text-[12.5px] leading-relaxed text-destructive"
        >
          ปิดรอบไม่สำเร็จ · {failed}
        </p>
      )}
      {/* ขาดใบไหนต้องเห็นตรงนี้ด้วย ไม่ใช่เห็นแค่จำนวนแล้วเดาเอาเอง */}
      {missing.length > 0 && (
        <div className="-mx-3">
          <MissingBox rows={missing} emp={emp} />
        </div>
      )}

        <>
          <dl className="mt-3 grid gap-2 text-[13.5px] max-sm:grid-cols-[auto_minmax(0,1fr)] max-sm:gap-0 max-sm:rounded-[14px] max-sm:bg-[#FAF6F7] max-sm:px-3.5 max-sm:[&>dd]:border-b max-sm:[&>dd]:border-[#F0E6E8] max-sm:[&>dd]:py-2.5 max-sm:[&>dd]:text-right max-sm:[&>dd]:last-of-type:border-0 max-sm:[&>dt]:border-b max-sm:[&>dt]:border-[#F0E6E8] max-sm:[&>dt]:py-2.5 max-sm:[&>dt]:pr-3 max-sm:[&>dt]:font-normal! max-sm:[&>dt]:whitespace-nowrap max-sm:[&>dt]:last-of-type:border-0 sm:grid-cols-[150px_minmax(0,1fr)] sm:gap-x-4">
            <dt className="text-[12.5px] font-semibold text-muted-foreground">พนักงานในรอบ</dt>
            <dd className="num font-semibold">{people} คน</dd>
            <dt className="text-[12.5px] font-semibold text-muted-foreground">มาสาย</dt>
            <dd className="num font-semibold">
              {sum.lateMin} นาที ({sum.lateN} ครั้ง)
            </dd>
            <dt className="text-[12.5px] font-semibold text-muted-foreground">ลา</dt>
            <dd className="num font-semibold">{sum.lv} วัน</dd>
            <dt className="text-[12.5px] font-semibold text-muted-foreground">ชั่วโมงล่วงเวลา</dt>
            <dd className="num font-semibold">{sum.ot.toFixed(2)} ชม.</dd>
          </dl>
          {pending > 0 && (
            /* ไม่ห้ามปิด เพราะใบที่ค้างอาจเป็นของรอบถัดไปที่ยื่นล่วงหน้า
               แต่ต้องเห็นก่อนกด ไม่ใช่ไปรู้ตอนมีคนทักว่าตัวเลขไม่ตรง */
            <p className="mt-3 rounded-[11px] border border-[rgba(180,99,11,.25)] bg-[var(--warning-soft)] px-3.5 py-3 text-[12.5px] leading-relaxed text-[var(--warning)]">
              รอบนี้ยังมีใบลาหรือใบโอทีที่ผู้อนุมัติยังไม่ตัดสิน {pending} ใบ
              ปิดรอบแล้วใบที่ตกอยู่ในเดือนนี้จะตัดสินไม่ได้อีก ทั้งใบลา ใบโอที และใบเบิกค่าใช้จ่าย
              ให้ผู้อนุมัติเคลียร์ให้จบก่อนปิด
            </p>
          )}
          {/* ล็อกแยกรายกลุ่ม — ปิดกลุ่มไหนล็อกแค่กลุ่มนั้น (รอบที่ 257) ข้อความเดิมยังเขียน
              "ทั้งบริษัท · ทุกกลุ่ม" ซึ่งขัดกับของจริง ทำให้ฝ่ายบุคคลเข้าใจผิดว่าปิดกลุ่มเดียวแล้วอีกกลุ่มถูกล็อกด้วย (รายงานปัญหา ATT-P07) */}
          <p className="mt-3 text-[12.5px] leading-relaxed text-muted-foreground max-sm:rounded-[14px] max-sm:bg-[#FFF6E5] max-sm:px-3.5 max-sm:py-3 max-sm:text-[13px] max-sm:text-[#7A4A07]">
            ปิดรอบแล้วกลุ่ม {GROUP_LABEL[group]} ของเดือนนี้ถูกล็อก — แก้เวลาย้อนหลังไม่ได้ และใบลา ใบโอที
            กับใบเบิกค่าใช้จ่ายของคนในกลุ่มนี้ที่ตกอยู่ในเดือนนี้จะตัดสินไม่ได้อีก (กลุ่มอื่นยังไม่ถูกล็อก) · ข้อมูลจะถูกส่งไปยังการคำนวณเงินเดือน ตรวจให้ครบก่อนกดปิด
          </p>
        </>
    </Sheet>
  );
}

/** ป้ายบอกสถานะรอบของกลุ่มที่กำลังดู — ปิดแล้ว ค้างตรวจ หรือยังไม่ปิด */
function CycleTag({
  locked,
  open,
  at,
  by,
  reopened,
  ended = false,
}: {
  locked: boolean;
  open: number;
  at: string;
  by: string;
  reopened: number;
  /** รอบนี้จบไปแล้ว (เลยวันตัดรอบ) แต่ยังไม่ปิด */
  ended?: boolean;
}) {
  if (locked) {
    return (
      <span className="tag t-ok">
        <i />
        ปิดรอบแล้ว {thaiDate(at)}
        {by && ` โดย ${by}`}
        {reopened > 0 && ` · เคยเปิดรอบใหม่ ${reopened} ครั้ง`}
      </span>
    );
  }
  return open > 0 ? (
    <span className="tag t-late">
      <i />
      ยังมีรายการต้องตรวจ {open}
    </span>
  ) : (
    /* ยังไม่ปิดและไม่มีรายการค้างตรวจ — ข้อความตาม mockup (rangetag free)
       รอบที่เลยวันตัดรอบแล้วต้องไม่บอกว่ายังไม่จบ (ATT-P19 ข้อ 2) */
    <span className="tag t-miss">
      <i />
      {ended ? "รอบจบแล้ว รอปิดรอบ" : "รอบยังไม่จบ ตัวเลขจะเพิ่มทุกวันทำงาน"}
    </span>
  );
}


/*
 * คำเตือน "ลาแล้วแต่มีตอกบัตร" (รอบที่ 296)
 *
 * วันที่ลาเต็มวันแล้วมีตอกบัตรเข้า หมายถึงมีอย่างน้อยหนึ่งอย่างผิด — มาทำงานจริง
 * แต่เสียวันลาไปฟรี หรือไม่ได้มาแต่มีคนตอกบัตรให้ · ฝ่ายบุคคลต้องเห็นก่อนปิดรอบ
 * เพราะปิดรอบแล้วแก้ไม่ได้
 *
 * เมื่อต่อฐานข้อมูล เรื่องนี้เป็นด่าน (รอบที่ 302) — ปิดรอบไม่ได้จนกว่าจะแก้หรือยืนยันครบทุกวัน
 * โหมดสาธิตยังเป็นคำเตือนอย่างเดียว
 */
function ClashWarning({ month }: { month: string }) {
  return hasBackend ? <ClashGate key={month} month={month} /> : <ClashPreview month={month} />;
}

/** รายการที่ฐานข้อมูลใช้กันการปิดรอบ พร้อมปุ่มยืนยันรายวัน */
function ClashGate({ month }: { month: string }) {
  const [rows, setRows] = useState<PeriodClash[]>([]);
  const [why, setWhy] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");
  const [failed, setFailed] = useState("");
  const { from, to } = hrCycle(month);

  const reload = useCallback(() => {
    void fetchLeaveClashes(from, to).then(setRows);
  }, [from, to]);
  useEffect(reload, [reload]);

  if (rows.length === 0) return null;

  async function confirm(c: PeriodClash, key: string) {
    setBusy(key);
    setFailed("");
    const res = await confirmLeaveClash(c.empNo, c.date, why[key] ?? "");
    setBusy("");
    if (res.ok) reload();
    else setFailed(PERIOD_REASON[res.reason] ?? "ยืนยันไม่สำเร็จ ลองใหม่อีกครั้ง");
  }

  return (
    <div className="rounded-[12px] border border-[var(--warning)] bg-[var(--warning-soft)] px-3.5 py-3">
      <p className="text-[13px] font-bold text-[var(--warning)]">
        ลาเต็มวันแต่มีตอกบัตร {rows.length} วัน — ต้องตรวจให้ครบก่อนปิดรอบ
      </p>
      <ul className="mt-1.5 flex max-h-64 flex-col gap-2 overflow-auto text-[12.5px]">
        {rows.map((c) => {
          const key = `${c.empNo}-${c.date}`;
          return (
            <li key={key} className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <b className="font-semibold">{c.name}</b>
              <span className="num">{thaiDate(c.date)}</span>
              <span className="text-muted-foreground">
                {c.leaveType} {c.leaveNo}
              </span>
              <input
                className="h-8 min-w-[180px] flex-1 rounded-[10px] border border-border bg-white px-3 text-[12.5px] outline-none"
                value={why[key] ?? ""}
                onChange={(e) => setWhy((w) => ({ ...w, [key]: e.target.value }))}
                placeholder="เหตุผลที่ยืนยันว่าถูกต้อง"
                aria-label={`เหตุผลของ ${c.name} วันที่ ${thaiDate(c.date)}`}
              />
              <button
                type="button"
                className="btn glass-thin btn-mini disabled:opacity-45"
                disabled={!why[key]?.trim() || busy === key}
                onClick={() => void confirm(c, key)}
              >
                ยืนยัน
              </button>
            </li>
          );
        })}
      </ul>
      {failed && (
        <p role="alert" className="mt-1.5 text-[12px] text-[var(--warning)]">
          {failed}
        </p>
      )}
      <p className="mt-1.5 text-[11.5px] text-muted-foreground">
        ถ้ามาทำงานจริง ให้ยกเลิกใบลาคืนสิทธิ์ให้พนักงาน · ถ้าไม่ได้มา ให้ลบการตอกบัตรวันนั้นพร้อมเหตุผล ·
        ถ้าถูกต้องทั้งสองอย่าง ให้กรอกเหตุผลแล้วกดยืนยัน
      </p>
    </div>
  );
}

function ClashPreview({ month }: { month: string }) {
  const hr = useHr();
  const leaveByEmp = useByEmpLeave();
  const punchByEmp = usePunchesByEmp();
  const hits = leaveClashes(leaveByEmp, punchByEmp, month);
  if (hits.length === 0) return null;

  const nameOf = (id: string) => {
    const e = hr.emp.find((x) => x.id === id);
    return e ? e.name : id;
  };
  return (
    <div className="rounded-[12px] border border-[var(--warning)] bg-[var(--warning-soft)] px-3.5 py-3">
      <p className="text-[13px] font-bold text-[var(--warning)]">
        ลาเต็มวันแต่มีตอกบัตร {hits.length} วัน — ตรวจก่อนปิดรอบ
      </p>
      <ul className="mt-1.5 flex flex-col gap-1 text-[12.5px]">
        {hits.slice(0, 8).map((c) => (
          <li key={`${c.who}-${c.date}`} className="flex flex-wrap items-baseline gap-x-2">
            <b className="font-semibold">{nameOf(c.who)}</b>
            <span className="num">{thaiDate(c.date)}</span>
            <span className="text-muted-foreground">
              {c.leaveType || "ใบลา"}
              {c.leaveNo ? ` ${c.leaveNo}` : ""} · ตอกบัตรเข้า {c.punches} ครั้ง
            </span>
          </li>
        ))}
      </ul>
      {hits.length > 8 && (
        <p className="mt-1 text-[11.5px] text-muted-foreground">และอีก {hits.length - 8} วัน</p>
      )}
      <p className="mt-1.5 text-[11.5px] text-muted-foreground">
        ถ้ามาทำงานจริง ให้ยกเลิกใบลาคืนสิทธิ์ให้พนักงาน · ถ้าไม่ได้มา ให้ลบการตอกบัตรวันนั้นพร้อมเหตุผล
      </p>
    </div>
  );
}
