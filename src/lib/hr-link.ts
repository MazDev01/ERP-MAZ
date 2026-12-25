"use client";

/*
 * สะพานเชื่อมฝ่ายบุคคลกับบทบาทอื่น
 *
 * ปัญหาที่ไฟล์นี้แก้: ระบบมีคนอยู่สองชุดที่ยังไม่ใช่ชุดเดียวกัน
 *   1. คนที่ล็อกอินได้ 5 บทบาท (USERS ใน mock-data.ts) — มีใบลา ใบโอที ใบเบิกของตัวเอง
 *   2. ทะเบียนพนักงาน 17 คนของฝ่ายบุคคล (HR_EMP ใน hr-data.ts)
 *
 * ตราบใดที่ยังไม่มีตารางพนักงานจริง คนสองชุดนี้ผูกกันด้วยตารางเดียวข้างล่าง
 * ใครที่ผูกไว้แล้ว **เวลาทำงานของเขาจะอ่านจากใบลาและใบโอทีจริงในระบบ**
 * ไม่ใช่จากข้อมูลตั้งต้นของฝ่ายบุคคล เพราะใบที่พนักงานยื่นเองคือของจริงกว่า
 *
 * ทั้งห้าบทบาทผูกครบแล้ว — ฝ่ายขาย PM และบัญชีถูกเพิ่มเข้าทะเบียนเป็น E18–E20
 * ส่วนพนักงานใช้ E05 ที่มีอยู่ในทะเบียนจริงอยู่แล้ว ไม่ได้สร้างคนซ้ำ
 * TODO: ⚠️ ข้อมูลส่วนตัวและเงินเดือนของสามคนแรกเป็นค่าสมมติ ดูหมายเหตุใน hr-data.ts
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { recordsOfDay, toSessions, workDayOf, type PunchRecord } from "./attendance";
import { useAllPunches, usePunchesByEmp } from "./attendance-store";
import { hasBackend } from "./supabase/env";
import { fetchCommissions } from "./supabase/commission";
import { fetchPayrollLines, type DbPayLine } from "./supabase/payroll";
import { fetchMySlipLines } from "./supabase/payrun";
import { codeById, peopleNow } from "./supabase/people";
import { lateMinutes } from "./work-schedule";
import {
  DEMO_CHECKIN,
  DEMO_LEAVE_TODAY,
  HR_REIMB,
  ROLE_EMPLOYEE,
  accountRoles,
  commissionBase,
  hrCycle,
  linesOfGroup,
  payLines,
  rolesOfEmployee,
  sumOfGroup,
  type ComSource,
  type Cycle,
  type IssueRow,
  type LateRow,
  type LeaveKind,
  type PayGroup,
  type PayLine,
  type TimeRec,
} from "./hr-data";
import { myEmpNo, useStaffEmployeeId } from "./staff-identity";
import { useCrm } from "./crm-store";
import { claimTotal, fuelTotal } from "./expense-data";
import { useAllClaims, useByEmpClaim } from "./expense-store";
import { useAcc } from "./acc-store";
import { useHr, useReviews, useReviewsReady, useTimeEdits, voidPayApproval } from "./hr-store";
import { usePm } from "./pm-store";
import { entitlementDays, useAllLeave, useByEmpLeave } from "./leave-store";
import { useEmpRequests, type EmpRequest } from "./emp-requests";
import { otKindOf, paidHours, type OtRecord } from "./ot-data";
import { useAllOt, useByEmpOt } from "./ot-store";
import { useWfhByEmp } from "./wfh-store";
import { addDays, baht, bkkOf, pad2, parseIsoDate, thaiMonth, toIsoDate, todayIso } from "./format";
import { isWorkday } from "./holidays";
import { useRole, type Role } from "./role";
import { leavePeriodOf, leaveYearOf, type LeaveRecord } from "./leave-data";

/* บทบาทที่ล็อกอินได้ → รหัสในทะเบียนพนักงาน (ย้ายไปอยู่ hr-data เพื่อให้สโตร์ใช้ได้โดยไม่วนกัน) */
export { ROLE_EMPLOYEE };

/** รหัสพนักงานบนหน้าจอ (E05) → id จริงในฐานข้อมูล — ฟังก์ชันในฐานข้อมูลอ้างด้วย id จริง */
export function empUuid(empNo: string): string | null {
  return peopleNow().find((p) => p.empNo === empNo)?.id ?? null;
}

/** รหัสพนักงาน → บทบาท (ใช้ตอนอยากรู้ว่าคนนี้ล็อกอินเป็นอะไร) */
export const EMPLOYEE_ROLE: Record<string, Role> = Object.fromEntries(
  Object.entries(ROLE_EMPLOYEE).map(([role, id]) => [id, role as Role]),
) as Record<string, Role>;

/*
 * ประเภทการลาในใบลามี 5 แบบ แต่ฝ่ายบุคคลสรุปเหลือ 3 กลุ่มในตารางเวลาทำงาน
 * ลาคลอดกับลาไม่รับค่าจ้างจึงอยู่กลุ่ม "ลากิจ" — ต่างกันที่เรื่องเงิน ไม่ใช่ชื่อกลุ่ม
 *
 * เรื่องเงินแยกด้วยธงรายวัน unpaid กับ over (เจ้าของตัดสิน 6 ต.ค. 2569 · SRS 1.5)
 *   ลาในสิทธิ์        ได้ค่าจ้างเต็ม
 *   ลาเกินสิทธิ์       นับเป็นขาดงาน หักตามจำนวนวันที่เกิน (ธง over)
 *   ลาคลอด           บริษัทจ่าย 45 วันแรก (ตั้งที่สิทธิ์วันลา) ส่วนที่เหลือประกันสังคมจ่าย
 *   ลาไม่รับค่าจ้าง    ไม่ได้ค่าจ้างทุกวัน
 */
const LEAVE_GROUP: Record<string, LeaveKind> = {
  ลาพักร้อน: "vacation",
  ลาป่วย: "sick",
  ลากิจ: "personal",
  ลาคลอด: "personal",
  ลาไม่รับค่าจ้าง: "personal",
};

/*
 * สายมาสายจากการตอกบัตรจริง
 *
 * วันที่พนักงานตอกบัตรเองถือว่าของจริงกว่าทะเบียนเสมอ จึงเขียนทับวันนั้น
 * แต่ **ไม่ล้างวันอื่นทิ้ง** เพราะทะเบียนมีวันก่อนเริ่มใช้ระบบอยู่ด้วย
 * ถ้าใช้วิธีแทนที่ทั้งก้อนแบบใบลา ประวัติมาสายเก่าจะหายหมดทันทีที่ผูกบทบาท
 */
function mergeLate(seed: TimeRec["late"], records: PunchRecord[], role?: string) {
  const byDay = new Map<string, PunchRecord[]>();
  for (const r of records) {
    const day = workDayOf(r);
    byDay.set(day, [...(byDay.get(day) ?? []), r]);
  }

  const real = new Map<string, number>();
  for (const [day, list] of byDay) {
    const first = toSessions(recordsOfDay(list, day))[0]?.in;
    if (!first) continue;
    /* มาทำงานวันหยุดหรือเสาร์-อาทิตย์ไม่ถือว่าสาย — วันนั้นไม่มีเวลาเข้างานที่ต้องมาให้ทัน */
    if (!isWorkday(new Date(`${day}T00:00:00`), day)) continue;
    const min = lateMinutes(new Date(first.at), role);
    /* ตอกบัตรทันเวลาก็ต้องบันทึกว่าวันนั้นไม่สาย ไม่ใช่ปล่อยให้ค่าของทะเบียนค้างอยู่ */
    real.set(day, min > 0 ? min : 0);
  }

  const kept = seed.filter((x) => !real.has(x.d));
  const fromPunch = [...real.entries()]
    .filter(([, min]) => min > 0)
    .map(([d, min]) => ({ d, min }));
  return [...kept, ...fromPunch].sort((a, b) => a.d.localeCompare(b.d));
}

/** ใบลาที่ถือว่าเกิดขึ้นจริง — รออนุมัติหรือไม่อนุมัติไม่นับ */
function counted(r: LeaveRecord) {
  return r.status === "อนุมัติแล้ว";
}

/*
 * วันลาที่ต้องหักเงินของคนหนึ่ง — แยกเป็นสองกอง ให้ตรงกับสูตรในฐานข้อมูล (รอบที่ 94)
 *   unpaid = ลาประเภทที่ไม่รับค่าจ้าง หักทุกวันอยู่แล้ว
 *   over   = วันที่ลาเกินสิทธิ์ของประเภทที่รับค่าจ้าง — นับเป็นขาดงาน (SRS 1.5)
 * ไล่ใบที่อนุมัติแล้วของแต่ละประเภทตามลำดับวัน นับสะสมเทียบกับสิทธิ์ของรอบปีนั้น
 * ลาคลอดใช้กติกาเดียวกัน เพราะวันที่บริษัทจ่ายตั้งไว้ที่สิทธิ์วันลา
 */
function unpaidDaysOf(records: LeaveRecord[], empId: string) {
  const out = new Set<string>();
  const over = new Set<string>();
  const byType = new Map<string, LeaveRecord[]>();
  for (const r of records.filter(counted)) byType.set(r.type, [...(byType.get(r.type) ?? []), r]);
  for (const [type, list] of byType) {
    /* ลาไม่รับค่าจ้างไม่ได้เงินทุกวันอยู่แล้ว ไม่ต้องเทียบสิทธิ์ */
    const always = type === "ลาไม่รับค่าจ้าง";
    const byPeriod = new Map<string, LeaveRecord[]>();
    for (const r of list) {
      const k = leavePeriodOf(leaveYearOf(r.date));
      byPeriod.set(k, [...(byPeriod.get(k) ?? []), r]);
    }
    for (const [period, rows] of byPeriod) {
      const quota = always ? 0 : entitlementDays(type, period, list, empId);
      let used = 0;
      for (const r of [...rows].sort((a, b) => a.date.localeCompare(b.date))) {
        for (let d = r.date; d <= r.toDate; d = addDays(d, 1)) {
          const step = r.half ? 0.5 : 1;
          used += step;
          if (used > quota + 1e-9) (always ? out : over).add(d);
          if (out.size + over.size > 400) break;
        }
      }
    }
  }
  return { unpaid: out, over };
}

/** ใบลาหนึ่งใบกินหลายวันได้ กางออกเป็นรายวันเพื่อให้ตรงกับที่ฝ่ายบุคคลนับ */
function spread(r: LeaveRecord, cut?: { unpaid: Set<string>; over: Set<string> }) {
  const out: { d: string; type: LeaveKind; lt: string; span: "full" | "half"; hours?: number; no: string; unpaid?: boolean; over?: boolean }[] = [];
  const type = LEAVE_GROUP[r.type] ?? "personal";
  const span = r.half ? ("half" as const) : ("full" as const);
  /* ลาไม่เต็มวันส่งชั่วโมงจริงไปให้ฝ่ายบุคคลด้วย (เอกสารฝ่ายบุคคล 30 ก.ย. 2569 ข้อ 3.1)
     ใบวันเดียวที่มีช่วงเวลา จึงหักค่าจ้างตามชั่วโมงที่ลาจริง ไม่ใช่เหมาเป็นครึ่งวัน */
  const hours =
    r.date === r.toDate && r.startMin != null && r.endMin != null
      ? (r.hours ?? (r.endMin - r.startMin) / 60)
      : undefined;
  for (let d = r.date; d <= r.toDate; d = addDays(d, 1)) {
    /* ติดเลขที่ใบไปกับทุกวัน — ใบเดียวกันที่มาถึงอีกทางจะได้ไม่ถูกนับซ้ำ */
    out.push({
      d, type, lt: r.type, span, hours, no: r.id,
      unpaid: cut?.unpaid.has(d) || undefined,
      over: cut?.over.has(d) || undefined,
    });
    /* กันวนไม่รู้จบถ้าเจอใบที่วันสิ้นสุดมาก่อนวันเริ่ม */
    if (out.length > 90) break;
  }
  return out;
}

/** ชั่วโมงที่ได้เงินของคำขอโอทีหนึ่งใบ — ผู้อนุมัติปรับชั่วโมงได้ ใช้ที่ปรับแล้วก่อน */
function reqHours(r: EmpRequest) {
  return r.approvedHours ?? r.hours ?? 0;
}

/**
 * คำขอที่อนุมัติแล้วในคิวรายรหัส → เวลาทำงานของคนนั้น
 *
 * ผูกด้วย "รหัสพนักงาน" ไม่ใช่บัญชีผู้ใช้ (ผู้ใช้กำหนด 23 ก.ย. 2569)
 * บัญชีเข้าระบบเป็นแค่ทางเข้า ไม่ใช่กุญแจของใบ — คนที่มีบัญชีก็มีใบในคิวนี้ได้
 * (เช่น EX-2569-0006 ของ E01 ที่ GM อนุมัติแล้ว) ถ้าข้ามคนที่มีบัญชี เงินจะหายเงียบ ๆ
 *
 * กันซ้ำที่ "ตัวใบ" ไม่ใช่ที่ "ตัวคน" — ใบเดียวกันมาถึงได้สองทาง (สโตร์ของบทบาทและคิวนี้)
 * ดูเลขที่เอกสารก่อน ไม่ตรงค่อยดูวันที่ (+ ชั่วโมงสำหรับโอที) ตามที่ผู้ใช้กำหนด
 * ลำดับจึงสำคัญ — ใบจริงของบทบาทลงก่อน แล้วคิวนี้ค่อยเติมเฉพาะที่ยังไม่มี
 */
function addEmpRequests(out: Record<string, TimeRec>, reqs: EmpRequest[]) {
  for (const r of reqs) {
    if (r.status !== "approved") continue;
    const base = out[r.emp] ?? { late: [], leave: [], ot: [], issues: [] };
    if (r.kind === "ot" && r.date) {
      const h = reqHours(r);
      /* ใบเดิม = เลขที่เดียวกัน หรือวันเดียวกันและชั่วโมงเท่ากัน (ผ่อนเศษนาทีจากการปัด) */
      const dup = base.ot.some(
        (x) => x.no === r.id || (x.d === r.date && Math.abs(x.h - h) < 0.01),
      );
      if (h <= 0 || dup) continue;
      const k = otKindOf(r.date);
      out[r.emp] = {
        ...base,
        ot: [...base.ot, { d: r.date, h, kind: k === "weekday" ? "after_work" : k, no: r.id }],
      };
    } else if (r.kind === "leave" && r.from) {
      /* ใบลาใบเดียวกันที่ลงไปแล้ว ไม่ต้องดูรายวันซ้ำ */
      if (base.leave.some((x) => x.no === r.id)) continue;
      const type = LEAVE_GROUP[r.leaveType ?? ""] ?? "personal";
      const span = r.span === "half" ? ("half" as const) : ("full" as const);
      const add: TimeRec["leave"] = [];
      for (let d = r.from; d <= (r.toDate ?? r.from); d = addDays(d, 1)) {
        /* วันหนึ่งลาได้ใบเดียว — วันที่มีอยู่แล้วคือใบเดียวกันที่มาอีกทาง */
        if (!base.leave.some((x) => x.d === d) && !add.some((x) => x.d === d))
          add.push({ d, type, span, no: r.id });
        /* กันวนไม่รู้จบถ้าเจอใบที่วันสิ้นสุดมาก่อนวันเริ่ม */
        if (add.length > 90) break;
      }
      if (add.length) out[r.emp] = { ...base, leave: [...base.leave, ...add] };
    }
  }
}

/**
 * เวลาทำงานที่ฝ่ายบุคคลใช้ — ข้อมูลตั้งต้นของฝ่ายบุคคล
 * ทับด้วยใบจริงของคนที่ผูกบทบาทไว้ แล้วเติมด้วยคำขอที่อนุมัติแล้วในคิวรายรหัส
 *
 * ของคนที่ผูกบทบาท ทับทั้งก้อน ไม่ใช่เอามารวมกัน เพราะถ้ารวมจะนับซ้ำ
 * ใบลาใบเดียวกันมีอยู่ทั้งในข้อมูลตั้งต้นและในใบจริง
 * ลำดับจึงสำคัญ — ใบจริงของบทบาททับก่อน แล้วคิวรายรหัสค่อยเติมเฉพาะใบที่ยังไม่มี
 * (สลับลำดับเมื่อ 23 ก.ย. 2569 ตอนเลิกข้ามคนที่มีบัญชี ถ้าเติมก่อนจะถูกทับหายทั้งก้อน)
 *
 * ส่วนมาสายกับรายการที่ต้องตรวจยังมาจากข้อมูลตั้งต้นเสมอ
 * เพราะสองอย่างนั้นมาจากเครื่องบันทึกเวลา ไม่ใช่ใบที่พนักงานยื่น
 */
export function useHrTime(): Record<string, TimeRec> {
  const hr = useHr();
  const leave = useAllLeave();
  const ot = useAllOt();
  const punches = useAllPunches();
  /* ชุดที่แยกตามตัวคนจริง — ใช้เป็นหลักเมื่อต่อฐานข้อมูลแล้ว (ATT-P02) */
  const leaveByEmp = useByEmpLeave();
  const otByEmp = useByEmpOt();
  const punchByEmp = usePunchesByEmp();
  /* แจ้งทำงานที่บ้านของทุกคน — วันที่แจ้งไว้ไม่ใช่วันที่ต้องตาม (ATT-P24) */
  const wfhByEmp = useWfhByEmp();
  const reqs = useEmpRequests();
  const reviews = useReviews();
  const edits = useTimeEdits();
  const emp = hr.emp;
  const today = todayIso();

  return useMemo(() => {
    const out: Record<string, TimeRec> = { ...hr.time };
    /*
     * เดิมจัดข้อมูลตามบทบาท แล้วยกทั้งก้อนไปใส่ให้คนเดียวที่ผูกไว้กับบทบาทนั้น
     * พนักงานคนอื่นในบทบาทเดียวกันจึงไม่มีข้อมูลของตัวเอง และของทุกคนไปกองที่คนเดียว
     * (รายงานปัญหา ATT-P02) · ต่อฐานข้อมูลแล้วจึงไล่ตามรายชื่อพนักงานจริงทีละคน
     *
     * โหมดไม่มีฐานข้อมูลยังใช้ ROLE_EMPLOYEE เหมือนเดิม เพราะข้อมูลตั้งต้นผูกกับบทบาท
     */
    const liveByEmp = Object.keys(punchByEmp).length > 0
      || Object.keys(leaveByEmp).length > 0
      || Object.keys(otByEmp).length > 0;

    const rolesOf = new Map<string, Role[]>();
    if (liveByEmp) {
      for (const e of emp) rolesOf.set(e.id, []);
    } else {
      for (const [role, id] of Object.entries(ROLE_EMPLOYEE))
        rolesOf.set(id, [...(rolesOf.get(id) ?? []), role as Role]);
    }

    for (const [id, roles] of rolesOf) {
      const base = out[id] ?? { late: [], leave: [], ot: [], issues: [] };
      /* วันลาซ้ำวันเดียวกันจากสองบทบาทนับครั้งเดียว — วันหนึ่งลาได้ใบเดียว */
      const days = new Set<string>();
      /* วันที่ไม่ได้ค่าจ้างคิดจากใบของคนนั้นทั้งหมด สิทธิ์เป็นของ "คน" ไม่ใช่ของบทบาท */
      const mineLeave = liveByEmp ? (leaveByEmp[id] ?? []) : roles.flatMap((r) => leave[r]);
      const cut = unpaidDaysOf(mineLeave, id);
      const lv = (mineLeave as LeaveRecord[])
        .filter(counted)
        .flatMap((x: LeaveRecord) => spread(x, cut))
        .filter((x) => !days.has(x.d) && days.add(x.d));
      /* วันที่ต้องให้ฝ่ายบุคคลตรวจ — คิดจากการตอกบัตรจริง ไม่ใช่รายการที่ฝังมากับข้อมูลตัวอย่าง */
      const minePunch = liveByEmp ? (punchByEmp[id] ?? []) : roles.flatMap((r) => punches[r]);
      /* ฝ่ายบุคคลอ่านด้วย uuid ส่วนรหัสบนหน้าจอเป็น emp_no — รายการแจ้งมาเป็น uuid */
      const mineWfh = (wfhByEmp[empUuid(id) ?? id] ?? []).concat(wfhByEmp[id] ?? []);
      const built = issuesFromPunches(
        minePunch,
        lv,
        emp.find((e) => e.id === id)?.startedAt ?? "",
        today,
        new Set(mineWfh.map((w) => w.date)),
      );
      const issues = built.length
        ? built.map((x) => {
            const hit = reviews.find((r) => r.emp === id && r.day === x.d);
            return hit ? { ...x, note: hit.note, absent: hit.absent } : x;
          })
        : base.issues;
      const mineOt = liveByEmp ? (otByEmp[id] ?? []) : roles.flatMap((r) => ot[r]);

      /*
       * วันที่มาทำงานจริง — วันทำการที่มีตอกบัตรเข้า บวกวันที่ฝ่ายบุคคลยืนยันว่ามาทำงานจริง
       * ใช้คิดค่าจ้างรายวันให้ตรงกับฐานข้อมูล (ATT-P25 · เจ้าของเลือก 2 ธ.ค. 2569)
       */
      const worked = liveByEmp
        ? [
            ...new Set([
              ...minePunch
                .filter((r) => r.type === "in")
                .map((r) => workDayOf(r))
                .filter((d) => isWorkday(new Date(`${d}T00:00:00`), d)),
              ...reviews.filter((r) => r.emp === id && !r.absent).map((r) => r.day),
            ]),
          ].sort()
        : undefined;

      out[id] = {
        ...base,
        issues,
        ...(worked ? { worked } : {}),
        ...(mineWfh.length
          ? {
              wfh: [...mineWfh]
                .sort((a, b) => a.date.localeCompare(b.date))
                .map((w) => ({ d: w.date, reason: w.reason, note: w.note })),
            }
          : {}),
        /* ฝ่ายบุคคลแก้นาทีมาสายได้ และต้องเห็นค่าเดิมคู่กัน (was) ว่าเครื่องบันทึกมาเท่าไร */
        late: withEdits(
          /* คิดสายตามกะของเจ้าของเวลา ไม่ใช่กะของคนที่เปิดดู (ATT-P15) */
          mergeLate(base.late, minePunch, rolesOfEmployee(emp.find((e) => e.id === id) ?? { pos: "" })[0] ?? ""),
          edits.filter((e) => e.emp === id && e.kind === "late"),
        ),
        leave: lv,
        ot: (mineOt as OtRecord[])
          .filter((x: OtRecord) => paidHours(x) > 0)
          .map((x: OtRecord) => ({
            d: x.date,
            h: paidHours(x),
            /* ประเภทโอทีคิดจากวันที่ตามปฏิทิน ไม่ใช่ให้พนักงานเลือกเอง */
            kind: ((k) => (k === "weekday" ? "after_work" : k))(otKindOf(x.date)),
            no: x.id,
          })),
      };
    }
    addEmpRequests(out, reqs);
    return out;
  }, [hr.time, leave, ot, punches, leaveByEmp, otByEmp, punchByEmp, wfhByEmp, reqs, reviews, edits, emp, today]);
}

/** ทาบค่าที่ฝ่ายบุคคลแก้ลงบนตัวเลขที่เครื่องคำนวณได้ */
function withEdits(rows: LateRow[], mine: { day: string; value: number; was: number | null }[]): LateRow[] {
  if (!mine.length) return rows;
  const out = rows.map((x) => {
    const hit = mine.find((e) => e.day === x.d);
    return hit ? { ...x, min: hit.value, was: hit.was ?? x.was ?? x.min } : x;
  });
  /* แก้ให้วันที่เครื่องไม่ได้นับว่าสาย (เช่น เติมเวลาเข้าย้อนหลังแล้วสายจริง) ก็ต้องโผล่ */
  for (const e of mine) {
    if (!out.some((x) => x.d === e.day)) out.push({ d: e.day, min: e.value, was: e.was ?? 0 });
  }
  return out.sort((a, b) => a.d.localeCompare(b.d));
}

/*
 * สร้างรายการที่ต้องตรวจจากการตอกบัตรจริง
 *   nopair   วันนั้นมีตอกเข้า แต่ไม่มีตอกออก (ลืมกดออก)
 *   norecord วันทำงานที่ไม่มีการตอกเลย และไม่มีใบลาของวันนั้น
 *
 * ดูย้อนหลังไม่เกิน 70 วัน ครอบรอบปัจจุบันกับรอบก่อนหน้าพอดี
 * และไม่ไล่ก่อนวันเริ่มงานของคนนั้น ไม่งั้นคนเข้าใหม่จะมีวันขาดงานย้อนหลังเป็นสิบวัน
 */
function issuesFromPunches(
  list: PunchRecord[],
  leaveRows: { d: string }[],
  startedAt: string,
  today: string,
  /** วันที่คนนี้แจ้งทำงานที่บ้านไว้ — ไม่ใช่วันที่ต้องตาม (ATT-P24) */
  wfhDays: Set<string> = new Set(),
): IssueRow[] {
  if (!list.length && !startedAt) return [];

  /*
   * lastIn = การกดครั้งสุดท้ายของวันเป็น "เข้างาน"
   * ของเดิมเก็บแค่ว่าวันนั้นมีกดเข้าและมีกดออกไหม คนที่ออกไปทำธุระแล้วกลับมากดเข้า
   * อีกรอบแล้วลืมกดออก จึงไม่ขึ้นให้ฝ่ายบุคคลตรวจเลย (ATT-P34)
   */
  const byDay = new Map<string, { in: boolean; out: boolean; lastIn: boolean }>();
  for (const p of [...list].sort((a, b) => a.at.localeCompare(b.at))) {
    const d = workDayOf(p);
    const cur = byDay.get(d) ?? { in: false, out: false, lastIn: false };
    if (p.type === "in") cur.in = true;
    else cur.out = true;
    cur.lastIn = p.type === "in";
    byDay.set(d, cur);
  }

  const from = new Date(`${today}T00:00:00`);
  from.setDate(from.getDate() - 70);
  /*
   * เริ่มไล่จากวันแรกที่คนนี้เคยตอกบัตรจริง ไม่ใช่วันเริ่มงาน
   * คนที่ยังไม่เคยใช้ระบบเลยไม่ใช่ "ขาดงาน" แต่เป็น "ยังไม่ได้เริ่มใช้" — ขึ้นให้ตรวจไปก็ไม่มีประโยชน์
   * และจะกลบวันที่ต้องตรวจจริงจนหาไม่เจอ
   */
  const firstPunch = [...byDay.keys()].sort()[0] ?? "";
  if (!firstPunch) return [];
  const bound = [toIsoDate(from), startedAt, firstPunch].filter(Boolean).sort().pop() as string;
  const first = bound;
  const onLeave = new Set(leaveRows.map((x) => x.d));

  const out: IssueRow[] = [];
  /*
   * ไล่ถึง "เมื่อวาน" เท่านั้น — วันนี้ยังไม่จบ ยังตอกออกได้อยู่
   * ของเดิมไล่ถึงวันนี้ ฝ่ายบุคคลจึงเห็นวันนี้เป็นงานต้องตรวจตั้งแต่ก่อนเวลาเข้างาน
   * และกดว่า "ขาดงาน" ได้ทั้งที่คนนั้นกำลังเดินทางมา (ATT-P21 · เจ้าของตัดสิน 2 ธ.ค. 2569)
   */
  for (const d = parseIsoDate(first); toIsoDate(d) < today; d.setDate(d.getDate() + 1)) {
    const iso = toIsoDate(d);
    const rec = byDay.get(iso);
    if (rec) {
      /* ลืมกดออก = ไม่มีใบออกเลย หรือใบสุดท้ายของวันเป็นใบเข้า (ATT-P34) */
      if (rec.in && (!rec.out || rec.lastIn)) out.push({ d: iso, kind: "nopair", note: "" });
      continue;
    }
    /* วันหยุด วันที่มีใบลา และวันที่แจ้งทำงานที่บ้านไว้ ไม่ใช่เรื่องต้องตรวจ */
    if (!isWorkday(d, iso) || onLeave.has(iso) || wfhDays.has(iso)) continue;
    out.push({ d: iso, kind: "norecord", note: "" });
  }
  return out;
}

/** ใบที่อนุมัติแล้วแต่ไม่โผล่ในรอบ — หนึ่งแถวคือหนึ่งใบที่จะไม่ได้เงินถ้าปิดรอบไปตอนนี้ */
export type MissingReq = {
  kind: "leave" | "ot" | "expense";
  emp: string;
  no: string;
  date: string;
  /** ชั่วโมง (โอที) · วัน (ลา) · บาท (ใบเบิก) — หน่วยอยู่ใน unit */
  amount: number;
  unit: string;
};

/**
 * ใบที่อนุมัติแล้วแต่ไม่โผล่ในรอบ — ด่านก่อนปิดรอบ (ผู้ใช้กำหนด 23 ก.ย. 2569)
 *
 * เคยเงียบมาแล้วสองครั้ง เพราะใบของคนที่มีบัญชีเข้าระบบไม่เคยถึงรอบเลย
 * ตัวนี้จึงเทียบ "ใบที่อนุมัติแล้วในช่วงรอบ" กับ "สิ่งที่อยู่ในผลคำนวณของรอบ" ตรง ๆ ทั้งสามชนิด
 * เจอไม่ครบเมื่อไรคือมีอะไรขาด ต้องกั้นไม่ให้ปิดรอบ ไม่ใช่แค่เตือนแล้วปล่อยผ่าน
 */
export function useMissingApproved(c: Cycle): MissingReq[] {
  const time = useHrTime();
  const reqs = useEmpRequests();
  const ot = useAllOt();
  const leave = useAllLeave();
  const claims = useAllClaims();
  const src = useComSource();
  /* ชุดที่แยกตามตัวคนจริง — ใช้เป็นหลักเมื่อต่อฐานข้อมูลแล้ว (HRM-P35) */
  const otByEmp = useByEmpOt();
  const leaveByEmp = useByEmpLeave();
  const claimByEmp = useByEmpClaim();

  return useMemo(() => {
    const inCycle = (d: string) => d >= c.from && d <= c.to;
    const out: MissingReq[] = [];

    /*
     * เดิมจัดใบตามบทบาท แล้วยกทั้งก้อนไปเป็นของคนเดียวที่ผูกไว้กับบทบาทนั้น (ROLE_EMPLOYEE)
     * พนักงานหลายคนในบทบาทเดียวกันจึงถูกตรวจเป็นคนเดียว ใบของคนอื่นหายไปจากรายการที่ต้องตรวจ
     * (รายงานปัญหา HRM-P35) · ต่อฐานข้อมูลแล้วจึงไล่ตามรายชื่อพนักงานจริงทีละคน
     * โหมดไม่มีฐานข้อมูลยังใช้ ROLE_EMPLOYEE เหมือนเดิม เพราะข้อมูลตั้งต้นผูกกับบทบาท
     */
    const liveByEmp =
      Object.keys(otByEmp).length > 0 ||
      Object.keys(leaveByEmp).length > 0 ||
      Object.keys(claimByEmp).length > 0;
    const otPairs = liveByEmp
      ? Object.entries(otByEmp)
      : Object.entries(ROLE_EMPLOYEE).map(([role, id]) => [id, ot[role as Role] ?? []] as const);
    const leavePairs = liveByEmp
      ? Object.entries(leaveByEmp)
      : Object.entries(ROLE_EMPLOYEE).map(([role, id]) => [id, leave[role as Role] ?? []] as const);
    const claimPairs = liveByEmp
      ? Object.entries(claimByEmp)
      : Object.entries(ROLE_EMPLOYEE).map(([role, id]) => [id, claims[role as Role] ?? []] as const);

    /* ── โอที: ชั่วโมงที่อนุมัติต้องอยู่ในเวลาทำงานของวันนั้นครบ ── */
    const wantOt: { emp: string; date: string; hours: number; no: string }[] = [];
    for (const r of reqs)
      if (r.kind === "ot" && r.status === "approved" && r.date && inCycle(r.date) && reqHours(r) > 0)
        wantOt.push({ emp: r.emp, date: r.date, hours: reqHours(r), no: r.id });
    for (const [emp, recs] of otPairs)
      for (const r of recs)
        if (inCycle(r.date) && paidHours(r) > 0)
          wantOt.push({ emp, date: r.date, hours: paidHours(r), no: r.id });
    for (const x of wantOt) {
      const got = (time[x.emp]?.ot ?? [])
        .filter((o) => o.d === x.date && inCycle(o.d))
        .reduce((a, o) => a + o.h, 0);
      /* ผ่อนให้เศษนาทีจากการปัด — ขาดจริงคือขาดเกินหนึ่งในร้อยของชั่วโมง */
      if (got + 0.01 < x.hours)
        out.push({ kind: "ot", emp: x.emp, no: x.no, date: x.date, amount: x.hours, unit: "ชม." });
    }

    /* ── ใบลา: ทุกวันของใบที่ตกอยู่ในรอบต้องมีอยู่ในเวลาทำงาน ── */
    const wantLv: { emp: string; days: string[]; no: string }[] = [];
    for (const r of reqs)
      if (r.kind === "leave" && r.status === "approved" && r.from) {
        const days: string[] = [];
        for (let d = r.from; d <= (r.toDate ?? r.from); d = addDays(d, 1)) {
          if (inCycle(d)) days.push(d);
          if (days.length > 90) break;
        }
        if (days.length) wantLv.push({ emp: r.emp, days, no: r.id });
      }
    for (const [emp, recs] of leavePairs)
      for (const r of recs)
        if (counted(r)) {
          const days = spread(r).map((x) => x.d).filter(inCycle);
          if (days.length) wantLv.push({ emp, days, no: r.id });
        }
    for (const x of wantLv) {
      const got = new Set((time[x.emp]?.leave ?? []).map((l) => l.d));
      const lost = x.days.filter((d) => !got.has(d));
      if (lost.length)
        out.push({ kind: "leave", emp: x.emp, no: x.no, date: lost[0], amount: lost.length, unit: "วัน" });
    }

    /* ── ใบเบิก: ใบที่อนุมัติในรอบต้องถูกจ่ายในรอบนี้ หรือถูกจ่ายไปแล้วในรอบก่อน ──
       เทียบด้วยกุญแจเดียวกับที่ใช้กันซ้ำ (เลขที่ แล้วค่อย รหัส+รอบเดือน+ยอด)
       ไม่งั้นใบเดียวกันที่เข้ามาด้วยเลขที่ของอีกทาง จะถูกนับว่าหาย ทั้งที่จ่ายแล้ว */
    const paid = new Set(
      (src.reimb ?? []).flatMap((x) => [
        ...(x.no ? [x.no] : []),
        `${x.emp}|${x.claim ?? x.date.slice(0, 7)}|${x.total.toFixed(2)}`,
      ]),
    );
    const wantEx: { emp: string; date: string; total: number; no: string; month: string }[] = [];
    for (const r of reqs)
      if (r.kind === "expense" && r.status === "approved") {
        const date = (r.decidedAt || r.at || `${r.month ?? ""}-01`).slice(0, 10);
        const total = fuelTotal(
          (r.fuel ?? []).map((x, i) => ({ ...x, id: `${r.id}-${i}`, km: String(x.km) })),
          r.vehicle ?? "car",
        );
        if (total > 0 && inCycle(date))
          wantEx.push({ emp: r.emp, date, total, no: r.id, month: r.month ?? date.slice(0, 7) });
      }
    for (const [emp, recs] of claimPairs)
      for (const cl of recs) {
        if (cl.status !== "อนุมัติแล้ว" || !cl.no) continue;
        const date = (cl.decidedAt || cl.submittedAt || `${cl.month}-01`).slice(0, 10);
        /* ยอดที่จ่ายคืนคือทั้งใบ — ค่าน้ำมัน + ค่าใช้จ่ายอื่น (claimTotal ที่เดียว) */
        const total = claimTotal(cl);
        if (total > 0 && inCycle(date))
          wantEx.push({ emp, date, total, no: cl.no, month: cl.month });
      }
    for (const x of wantEx)
      if (!paid.has(x.no) && !paid.has(`${x.emp}|${x.month}|${x.total.toFixed(2)}`))
        out.push({ kind: "expense", emp: x.emp, no: x.no, date: x.date, amount: x.total, unit: "บาท" });

    return out;
  }, [time, reqs, ot, leave, claims, src, otByEmp, leaveByEmp, claimByEmp, c.from, c.to]);
}

/*
 * ─── เงินเดือนที่ฐานข้อมูลคำนวณให้ ────────────────────────────────
 *
 * สูตรอยู่ในฐานข้อมูลแล้ว (payroll_lines · หลังบ้านรอบที่ 12) หน้าจอจึงไม่คิดเอง
 * เหลือสองอย่างที่ต้องส่งขึ้นไป เพราะฐานข้อมูลยังไม่รู้
 *   ฐานค่าคอม — ยอดขายที่ปิดได้ / ยอดที่ลูกค้าจ่าย (งานขายยังไม่มีหลังบ้าน)
 *   วันขาดงาน — รายการที่ฝ่ายบุคคลตรวจแล้วว่าขาดจริง (ยังอยู่ในหน้าจอ)
 *
 * รอบที่ปิดไปแล้วไม่เรียกใหม่ — ต้องอ่านยอดที่บันทึกไว้ตอนปิด (HR-BR-03)
 */
type PayLineInput = { month: string; commission: Record<string, number>; absent: Record<string, number> };

/**
 * วันขาดงานของคนนี้ในรอบนั้น — อ่านจากผลตรวจที่ฝ่ายบุคคลตัดสินแล้ว (time_reviews) ตรง ๆ
 * ของเดิมนับจาก issues ที่ issuesFromPunches สร้างย้อนหลังแค่ 70 วันจากวันนี้ รอบที่ปิดช้า
 * หรือเปิดกลับมาปิดใหม่ วันขาดงานเก่าจึงหลุดการหักเงินเดือน (รายงานปัญหา HRM-P03)
 * ผลตรวจไม่มีกรอบ 70 วัน จึงหักครบทุกครั้งไม่ว่าคิดเมื่อไรหรือจากเครื่องไหน
 */
function absentInCycle(
  reviews: { emp: string; day: string; absent: boolean }[],
  empId: string,
  c: Cycle,
): number {
  return reviews.filter((r) => r.emp === empId && r.absent && r.day >= c.from && r.day <= c.to).length;
}

/**
 * ฐานที่ใช้คิดเงินเดือนของรอบนั้น (ค่าคอม · วันขาดงาน)
 * ส่งขึ้นไปพร้อมตอนส่งยอดให้ CEO และตอนปิดรอบ เพื่อให้ฐานข้อมูลคิดซ้ำด้วยชุดเดียวกันแล้วเทียบ
 */
export function usePayBasis(month: string | null | undefined) {
  const hr = useHr();
  const reviews = useReviews();
  const src = useComSource();

  return useMemo(() => {
    const commission: Record<string, number> = {};
    const absent: Record<string, number> = {};
    if (!month) return { commission, absent };
    const range = hrCycle(month);
    for (const e of hr.emp) {
      const uuid = empUuid(e.id);
      if (!uuid) continue;
      const base = commissionBase(e, range, src);
      if (base > 0) commission[uuid] = base;
      const n = absentInCycle(reviews, e.id, range);
      if (n > 0) absent[uuid] = n;
    }
    return { commission, absent };
  }, [month, hr.emp, reviews, src]);
}

/** หน่วงก่อนยิง payroll_lines ให้ข้อมูลตั้งต้นมาถึงครบก่อน (QA Round 5) */
const PAY_LINES_WAIT_MS = 700;

export function useDbPayLines(month: string | null | undefined, closed: boolean) {
  const hr = useHr();
  const reviews = useReviews();
  const src = useComSource();
  /* เก็บคู่กับคีย์ของคำขอ — คำตอบที่มาช้ากว่าการเปลี่ยนรอบจะได้ไม่ถูกเอามาใช้ผิดรอบ */
  const [got, setGot] = useState<{ key: string; rows: DbPayLine[] } | null>(null);

  /* คีย์ของสิ่งที่ส่งขึ้นไป — เปลี่ยนเมื่อไรค่อยถามฐานข้อมูลใหม่ ไม่ใช่ทุกครั้งที่วาด */
  /* วันขาดงานมาจากผลตรวจของฝ่ายบุคคล — ยังโหลดไม่ครบก็อย่าเพิ่งให้ฐานข้อมูลคิด
     ไม่งั้นยอดจะไม่หักขาดงาน (รายงานปัญหา HRM-P03) */
  const reviewsReady = useReviewsReady();

  const input = useMemo(() => {
    if (!month || closed || !hasBackend || !reviewsReady) return null;
    const range = hrCycle(month);
    const commission: Record<string, number> = {};
    const absent: Record<string, number> = {};
    for (const e of hr.emp) {
      const uuid = empUuid(e.id);
      if (!uuid) continue;
      const base = commissionBase(e, range, src);
      if (base > 0) commission[uuid] = base;
      const n = absentInCycle(reviews, e.id, range);
      if (n > 0) absent[uuid] = n;
    }
    return { month, commission, absent };
  }, [month, closed, reviewsReady, hr.emp, reviews, src]);

  /*
   * ค่าตอบแทนที่ฝ่ายบุคคลแก้เอง (incentive · ค่าตำแหน่ง · รายการปรับปรุง)
   * ฐานข้อมูลอ่านจากตารางของมันเอง ไม่ได้ส่งมากับคำขอ คีย์จึงไม่เปลี่ยนเวลาแก้
   * ตารางเลยค้างตัวเลขเดิมจนกว่าจะเปลี่ยนรอบแล้วกลับมา (รายงานปัญหา HRM-P10)
   * เอามาต่อท้ายคีย์เพื่อให้ยิงถามใหม่ ไม่ได้ส่งค่านี้ขึ้นไป
   */
  const key = input ? JSON.stringify([input, month ? hr.extras[month] ?? {} : {}]) : "";

  /*
   * ยิงตาม "คีย์ข้อความ" ไม่ใช่ตัวอ้างอิงของวัตถุ
   * hr.emp/time สร้างวัตถุใหม่ทุกครั้งที่วาด ถ้าผูก effect ไว้กับตัวอ้างอิง
   * จะยิงคำขอใหม่ทุกครั้งที่คำตอบกลับมา วนไม่จบ (เจอจริง 16 ครั้งต่อการเปิดหน้าเดียว)
   */
  /*
   * รอให้ข้อมูลตั้งต้นนิ่งก่อนค่อยยิง (QA Round 5)
   *
   * ตอนเปิดหน้า ทะเบียนพนักงาน เวลาทำงาน และฐานค่าคอมทยอยมาถึงคนละจังหวะ
   * คีย์จึงเปลี่ยนสองสามครั้งติดกัน ของเดิมยิง payroll_lines ทุกครั้งที่เปลี่ยน
   * (วัดจากของจริง: เปิดหน้าเดียวยิง 3 ครั้ง ครั้งละ ~0.3 วินาที)
   * หน่วงสั้น ๆ แล้วยิงเฉพาะคีย์สุดท้าย — ไม่ได้จำคำตอบไว้ใช้ซ้ำ
   * คีย์เปลี่ยนเมื่อไร (แก้ยอด แก้วันขาดงาน เปลี่ยนรอบ) ยังยิงใหม่เสมอ ตัวเลขจึงไม่มีทางเก่า
   */
  useEffect(() => {
    /* คีย์คือตัว input ที่แปลงเป็นข้อความอยู่แล้ว — อ่านกลับมาใช้ได้เลย ไม่ต้องพึ่ง ref */
    /* คีย์เก็บเป็นคู่ [คำขอ, ค่าตอบแทนที่แก้เอง] — ใช้เฉพาะตัวแรกยิงคำขอ */
    const now = key ? (JSON.parse(key)[0] as PayLineInput) : null;
    if (!now) return;
    let alive = true;
    const timer = setTimeout(() => {
      void fetchPayrollLines(now.month, now.commission, now.absent).then((list) => {
        /* ตั้งค่าในคำตอบของคำขอ ไม่ใช่ในตัว effect — ตั้งตรง ๆ จะวาดซ้อนกันเป็นลูกโซ่ */
        if (alive) setGot({ key, rows: list });
      });
    }, PAY_LINES_WAIT_MS);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [key]);

  const rows = got && got.key === key ? got.rows : null;

  /* แปลงเป็นรูปที่หน้าจอใช้อยู่เดิม — คนที่ฐานข้อมูลไม่รู้จักข้ามไป */
  return useMemo(() => {
    if (!rows?.length) return null;
    const byNo = new Map(hr.emp.map((e) => [e.id, e]));
    const out: PayLine[] = [];
    for (const r of rows) {
      const e = r.emp_no ? byNo.get(r.emp_no) : undefined;
      if (!e) continue;
      out.push({
        e,
        c: {
          base: r.base,
          ot: r.ot,
          com: r.com,
          inc: r.inc,
          allow: r.allow,
          adj: r.adj,
          ss: r.ss,
          lateMin: r.late_min,
          lateChargedMin: r.late_min,
          late: r.late,
          absentDays: r.absent_days,
          absent: r.absent,
          unpaidDays: r.unpaid_days,
          unpaid: r.unpaid,
          gross: r.gross,
          reimb: r.reimb,
          net: r.net,
        },
        days: r.days,
        rate: r.rate,
        snapped: false,
      });
    }
    return out.length ? out : null;
  }, [rows, hr.emp]);
}


/*
 * เงินเดือนที่ฐานข้อมูลคำนวณให้ "หลายรอบพร้อมกัน"
 *
 * หน้าที่ CEO ใช้ดูยอดรออนุมัติมีได้หลายรอบในจอเดียว และต้องเห็นตัวเลขชุดเดียวกับ
 * หน้าคำนวณเงินเดือนของฝ่ายบุคคล (ผู้ใช้กำหนด 23 ก.ย. 2569 — ต้องอนุมัติตัวเลขที่จ่ายจริง)
 * ของเดิม CEO คิดเองในเครื่องด้วยสูตรฝั่งหน้าจอ ส่วนฝ่ายบุคคลอ่านจากฐานข้อมูล
 * สองหน้าจึงมีโอกาสไม่ตรงกันโดยไม่มีใครรู้
 */
export function useDbPayLinesMap(months: string[]) {
  const hr = useHr();
  const reviews = useReviews();
  const src = useComSource();
  /* เหมือน useDbPayLines — รอผลตรวจของฝ่ายบุคคลให้มาถึงก่อน (HRM-P03) */
  const reviewsReady = useReviewsReady();
  const [got, setGot] = useState<Record<string, { key: string; rows: DbPayLine[] }>>({});

  const wanted = useMemo(() => [...new Set(months.filter(Boolean))].sort(), [months]);

  const inputs = useMemo(() => {
    if (!hasBackend || !reviewsReady) return [] as PayLineInput[];
    return wanted.map((month) => {
      const range = hrCycle(month);
      const commission: Record<string, number> = {};
      const absent: Record<string, number> = {};
      for (const e of hr.emp) {
        const uuid = empUuid(e.id);
        if (!uuid) continue;
        const base = commissionBase(e, range, src);
        if (base > 0) commission[uuid] = base;
        const n = absentInCycle(reviews, e.id, range);
        if (n > 0) absent[uuid] = n;
      }
      return { month, commission, absent };
    });
  }, [wanted, reviewsReady, hr.emp, reviews, src]);

  /* เหตุผลเดียวกับ useDbPayLines — ผูกกับคีย์ข้อความ ไม่งั้นยิงวนไม่จบ */
  const keys = useMemo(() => inputs.map((i) => JSON.stringify(i)).join(" "), [inputs]);
  /* รอบไหนยิงด้วยคีย์นี้ไปแล้วไม่ต้องยิงซ้ำ แม้ React จะเรียก effect ใหม่ */
  const asked = useRef<Record<string, string>>({});

  useEffect(() => {
    const list = (keys ? keys.split(" ") : []).map((k) => JSON.parse(k) as PayLineInput);
    if (!list.length) return;
    for (const input of list) {
      const key = JSON.stringify(input);
      if (asked.current[input.month] === key) continue;
      asked.current[input.month] = key;
      /*
       * เก็บคำตอบไว้เสมอ ไม่ทิ้งเมื่อ effect รอบนี้ถูกยกเลิก
       * ของเดิมถ้าฐานที่ใช้คิดขยับระหว่างรอคำตอบ คำตอบจะถูกทิ้ง แต่ asked ยังจำว่า "ยิงแล้ว"
       * รอบนั้นจึงไม่มีตัวเลขตลอดไป — หน้าอนุมัติของ CEO ค้างเป็น "กำลังอ่านยอด" (17 พ.ย. 2569)
       */
      void fetchPayrollLines(input.month, input.commission, input.absent)
        .then((rows) => {
          if (rows.length) setGot((prev) => ({ ...prev, [input.month]: { key, rows } }));
          else delete asked.current[input.month];
        })
        .catch(() => {
          /* ยิงไม่ผ่าน — ให้ลองใหม่ได้รอบหน้า */
          delete asked.current[input.month];
        });
    }
  }, [keys]);

  return useMemo(() => {
    const byNo = new Map(hr.emp.map((e) => [e.id, e]));
    const out: Record<string, PayLine[]> = {};
    for (const input of inputs) {
      /*
       * ใช้คำตอบล่าสุดของเดือนนั้นแม้ฐานที่ใช้คิดเพิ่งขยับ (เช่น ผลการตรวจเวลาเพิ่งโหลดเสร็จ)
       * ของเดิมบังคับให้คีย์ตรงเป๊ะ พอฐานขยับหลังคำตอบกลับมา หน้าจอจะไม่มีตัวเลขเลยค้างอยู่อย่างนั้น
       * (เจอตอนไล่ทั้งสาย 17 พ.ย. 2569 — หน้าของ CEO ขึ้น "กำลังอ่านยอด" ไม่จบ)
       * คำขอรอบใหม่ยังยิงอยู่ ตัวเลขจึงตามมาทีหลังเอง
       */
      const hit = got[input.month];
      if (!hit) continue;
      const lines: PayLine[] = [];
      for (const r of hit.rows) {
        const e = r.emp_no ? byNo.get(r.emp_no) : undefined;
        if (!e) continue;
        lines.push({
          e,
          c: {
            base: r.base, ot: r.ot, com: r.com, inc: r.inc, allow: r.allow, adj: r.adj, ss: r.ss,
            lateMin: r.late_min, lateChargedMin: r.late_min, late: r.late,
            absentDays: r.absent_days, absent: r.absent, unpaidDays: r.unpaid_days, unpaid: r.unpaid,
            gross: r.gross, reimb: r.reimb, net: r.net,
          },
          days: r.days,
          rate: r.rate,
          snapped: false,
        });
      }
      if (lines.length) out[input.month] = lines;
    }
    return out;
  }, [got, inputs, hr.emp]);
}

/*
 * ─── ผลการคำนวณของรอบ — หน้าที่เกี่ยวข้องอ่านจากที่นี่ที่เดียว ──────
 *
 * CEO ต้องอนุมัติ "ตัวเลขเดียวกับที่จ่าย" (ผู้ใช้กำหนด 23 ก.ย. 2569)
 * หน้า /ceo/approvals จึงห้ามคิดยอดเอง และห้ามเก็บยอดของตัวเอง — เรียกตัวนี้เหมือนหน้าคำนวณเงินเดือน
 */
export function usePayrollSumFn() {
  const hr = useHr();
  const time = useHrTime();
  const src = useComSource();
  const today = todayIso();

  /* รอบที่ต้องใช้คือรอบที่ส่งให้ CEO ไว้ — ถามฐานข้อมูลเฉพาะรอบที่ยังไม่ปิด */
  const months = useMemo(
    () =>
      Object.entries(hr.payApprove)
        .filter(([, a]) => a.status === "waiting" || a.status === "approved")
        .map(([k]) => k.split("|")[0])
        .filter((m) => !hr.payruns.find((p) => p.month === m)?.closed),
    [hr.payApprove, hr.payruns],
  );
  const dbMap = useDbPayLinesMap(months);

  const sumOf = useCallback(
    (month: string, group: PayGroup) => {
      const range = hrCycle(month);
      const payrun = hr.payruns.find((p) => p.month === month);
      /* ตัวเลขชุดเดียวกับหน้าคำนวณเงินเดือน — ฐานข้อมูลเป็นคนคิด หน้าจอคิดเองเฉพาะตอนยังไม่มีคำตอบ */
      const lines = dbMap[month] ?? payLines(hr.emp, range, time, hr.extras, today, src, payrun, month);
      return sumOfGroup(linesOfGroup(lines, group), group, range, hr.extras);
    },
    [dbMap, hr.emp, hr.payruns, hr.extras, time, src, today],
  );

  /*
   * ยอดของรอบนี้มาจากฐานข้อมูลแล้วหรือยัง
   * ยังไม่มา = ตัวเลขบนจอเป็นของสูตรฝั่งหน้าจอ ซึ่งอาจไม่ตรงกับที่จ่ายจริง
   * หน้าที่ให้ CEO เซ็นต้องรอให้มาก่อน ไม่ใช่ให้เซ็นเลขชั่วคราว (เจอตอนไล่ทั้งสาย 17 พ.ย. 2569)
   */
  const ready = useCallback(
    (month: string) => !hasBackend || Boolean(dbMap[month]) || Boolean(hr.payruns.find((p) => p.month === month)?.closed),
    [dbMap, hr.payruns],
  );

  return Object.assign(sumOf, { ready });
}

/**
 * ยอดที่ส่งให้ CEO ไม่ตรงกับยอดที่คิดได้ตอนนี้ — การอนุมัติเดิมใช้ไม่ได้แล้ว
 * เทียบกับ "ยอดที่บันทึกไว้ตอนส่ง/ตอนอนุมัติ" ไม่ใช่ตอนไหนก็ได้ รอบเก่าที่ไม่ได้บันทึกยอดไว้จึงเทียบไม่ได้
 */
export function usePayrollDrift() {
  const hr = useHr();
  const sumOf = usePayrollSumFn();

  return useMemo(
    () =>
      Object.entries(hr.payApprove).flatMap(([key, a]) => {
        if ((a.status !== "waiting" && a.status !== "approved") || a.net === undefined) return [];
        const [month, group] = key.split("|") as [string, PayGroup];
        const now = sumOf(month, group).net;
        return Math.abs(now - a.net) > 0.005 ? [{ month, group, was: a.net, now }] : [];
      }),
    [hr.payApprove, sumOf],
  );
}

/**
 * ตัวเลขขยับหลังส่ง = การอนุมัติเดิมเป็นโมฆะทันที (ผู้ใช้กำหนด 23 ก.ย. 2569)
 * ล้างให้เองทั้งสองหน้า ฝ่ายบุคคลจะได้เห็นว่าทำไมกลับไปเป็น "ส่งให้ CEO อนุมัติ"
 * และ CEO จะไม่เห็นยอดเก่าค้างอยู่ให้กดอนุมัติ
 */
export function usePayrollVoidWatch() {
  const drift = usePayrollDrift();
  useEffect(() => {
    for (const d of drift)
      voidPayApproval(
        d.month,
        d.group,
        `ยอดเปลี่ยนหลังส่งให้ CEO · จาก ${baht(d.was)} เป็น ${baht(d.now)} บาท ต้องส่งอนุมัติใหม่`,
      );
  }, [drift]);
}

/**
 * ใบที่ยังไม่ตัดสินและตกอยู่ในรอบนี้
 *
 * ฝ่ายบุคคลปิดรอบไปโดยไม่รู้ว่ามีใบค้างอยู่ = ตัวเลขที่ปิดไปแล้วจะเปลี่ยนทีหลัง
 * จึงต้องเห็นก่อนกดปิด ไม่ใช่ไปรู้ตอนมีคนทัก
 */
/**
 * บทบาทที่บัญชีของคนที่ล็อกอินอยู่เข้าใช้ได้ — คนควบสองตำแหน่งได้สองบทบาท
 * ไม่มีบัญชีที่ผูกบทบาทนี้ไว้ = ใช้บทบาทที่เลือกไว้อย่างเดียวเหมือนเดิม
 */
export function useMyRoles(): Role[] {
  const role = useRole();
  const hr = useHr();
  /* บทบาทพนักงานสลับคนได้ตอนเข้าระบบ — บัญชีที่ใช้คือของคนที่เลือกไว้ ไม่ใช่คนตั้งต้นของบทบาท */
  const staffId = useStaffEmployeeId();
  /* ล็อกอินจริงแล้วยึดรหัสจากบัญชี — ข้อมูลจำลองรายบทบาทใช้เฉพาะตอนไม่มีฐานข้อมูล */
  const myId = myEmpNo() || (role === "staff" ? staffId : ROLE_EMPLOYEE[role]);
  return useMemo(() => {
    /* ผู้ดูแลระบบเป็นบัญชีแยก (เจ้าของสั่ง 25 ก.ย. 2569) — ผู้บริหารไม่ได้ถือสิทธิ์นี้แล้ว
       เมนูตั้งค่าจึงไม่ติดไปอยู่ในเมนูของผู้บริหารอีก
       เข้าระบบด้วยบทบาทผู้ดูแลระบบแล้วก็ไม่ได้เมนูของบทบาทอื่นมาด้วยเช่นกัน
       บทบาทนี้ไม่มีกลุ่ม "ของฉัน" (NO_MINE) ถ้าดึงบทบาทฝ่ายบุคคลมาต่อ ใบลา/โอที/ใบเบิกของอรอนงค์
       จะมีสองชุดแยกตามการ์ดที่ใช้เข้าระบบ เพราะสโตร์ส่วนตัวแยกตามบทบาท (ดู role-store.ts) */
    /* บทบาทเดียวกันอาจมีหลายคนถือ (เช่น ฝ่ายบุคคลสองคน) — ยึดบัญชีของคนที่ล็อกอินอยู่ก่อน */
    const me = hr.emp.find((e) => e.id === myId);
    const acc = accountRoles(me?.account).includes(role)
      ? me?.account
      : hr.emp.find((e) => accountRoles(e.account).includes(role))?.account;
    const roles = accountRoles(acc);
    return roles.length > 1 ? [role, ...roles.filter((r) => r !== role)] : [role];
  }, [hr.emp, role, myId]);
}

export function usePendingRequests(c: Cycle) {
  const leave = useAllLeave();
  const ot = useAllOt();
  const reqs = useEmpRequests();

  return useMemo(() => {
    const out: Record<string, { leave: number; ot: number; leaveDays: number }> = {};
    const inCycle = (d: string) => d >= c.from && d <= c.to;
    const add = (id: string, p: { leave?: number; ot?: number; leaveDays?: number }) => {
      const base = out[id] ?? { leave: 0, ot: 0, leaveDays: 0 };
      out[id] = {
        leave: base.leave + (p.leave ?? 0),
        ot: base.ot + (p.ot ?? 0),
        leaveDays: base.leaveDays + (p.leaveDays ?? 0),
      };
    };
    for (const [role, id] of Object.entries(ROLE_EMPLOYEE)) {
      const waiting = leave[role as Role].filter(
        (r) => r.status === "รอการอนุมัติ" && inCycle(r.date),
      );
      const o = ot[role as Role].filter(
        (r) => r.status === "รออนุมัติ" && inCycle(r.date),
      ).length;
      /* วันลาที่ยังไม่ตัดสิน — ยังไม่เข้าช่อง "ลา" ของรอบ แต่ฝ่ายบุคคลต้องเห็นว่าค้างอยู่เท่าไร
         (สิทธิ์ถูกหักตอนอนุมัติเท่านั้น · ผู้ใช้ตัดสิน 24 ก.ย. 2569) */
      if (waiting.length || o)
        add(id, {
          leave: waiting.length,
          ot: o,
          leaveDays: waiting.reduce((n, r) => n + r.days, 0),
        });
    }
    /* คำขอของคนที่ยังไม่มีบัญชีเข้าระบบก็ค้างได้เหมือนกัน (emp-requests) */
    for (const r of reqs) {
      if (r.status !== "pending") continue;
      if (r.kind === "leave" && r.from && inCycle(r.from))
        add(r.emp, { leave: 1, leaveDays: r.days ?? 0 });
      if (r.kind === "ot" && r.date && inCycle(r.date)) add(r.emp, { ot: 1 });
    }
    return out;
  }, [leave, ot, reqs, c.from, c.to]);
}

/** ทางลัดสำหรับหน้าที่คิดเป็นรอบเดือน */
export function usePendingInMonth(month: string) {
  return usePendingRequests(hrCycle(month));
}

/*
 * งานฝั่งโปรเจคของพนักงานคนหนึ่ง
 *
 * ใช้ได้เพราะรหัส E01–E10 ในทะเบียนพนักงานคือคนเดียวกับพนักงานฝั่ง PM
 * (ดูหมายเหตุหัวไฟล์ hr-data.ts) ระบบจึงอ้างถึงคนคนเดียวกันด้วยรหัสเดียวได้
 *
 * TODO: ⚠️ E11 เป็นคนละคนกันในสองชุด และ E12–E17 ไม่มีฝั่ง PM
 * ถ้าจะยุบทะเบียนสองชุดเป็นชุดเดียว ต้องสะสางตรงนั้นก่อน
 */
export function useEmployeeWork(id: string) {
  const pm = usePm();

  return useMemo(() => {
    const rows = pm.projects.flatMap((p) =>
      p.tasks.filter((t) => t.whos.includes(id)).map((t) => ({ p, t })),
    );
    return {
      open: rows.filter((x) => x.t.status !== "done"),
      done: rows.filter((x) => x.t.status === "done").length,
      /* โปรเจคที่คนนี้มีงานค้างอยู่ ไม่ซ้ำใบ */
      projects: [...new Map(rows.map((x) => [x.p.deal, x.p])).values()],
    };
  }, [pm.projects, id]);
}

/**
 * ฐานคิดค่าคอมมิชชั่นจากงานจริง (BR-09) — ส่งเข้า payIn / payOf
 *
 * ผู้ขาย: ดีลที่ปิดการขาย (ดีลที่ยกเลิกทีหลังไม่นับ) — ของผู้ขายที่ปิดดีลนั้น (Deal.seller หรือผู้ดูแลลูกค้า)
 * PM: ใบเสร็จที่ออกให้ดีลของโปรเจคที่ดูแล จับคู่ PM ด้วยชื่อในโปรเจค เพราะโปรเจคเก็บชื่อ ไม่ได้เก็บรหัส
 */
/**
 * ค่าคอมที่ผู้จัดการทั่วไปอนุมัติแล้ว คีย์ "รหัสพนักงาน|งวดที่จ่าย" (รอบที่ 238)
 * ฐานข้อมูลคิดยอดไว้แล้ว ฝั่งนี้แค่แปลง uuid กลับเป็นรหัสที่หน้าจอใช้เป็นกุญแจ
 */
function useApprovedCommission(): Record<string, number> {
  const [got, setGot] = useState<Record<string, number>>({});

  useEffect(() => {
    if (!hasBackend) return;
    let alive = true;
    void fetchCommissions().then((rows) => {
      if (!alive) return;
      const out: Record<string, number> = {};
      for (const r of rows) {
        if (r.status !== "approved") continue;
        const key = `${codeById(r.employeeId)}|${r.payMonth}`;
        out[key] = (out[key] ?? 0) + r.amount;
      }
      setGot(out);
    });
    return () => {
      alive = false;
    };
  }, []);

  return got;
}

export function useComSource(): ComSource {
  const hr = useHr();
  const crm = useCrm();
  const acc = useAcc();
  const pm = usePm();
  const claims = useAllClaims();
  const reqs = useEmpRequests();
  const approvedCom = useApprovedCommission();

  return useMemo(() => {
    /* "ชนิกานต์ (PM)" หรือ "ชนิกานต์ วัฒนกุล" → รหัสพนักงาน */
    const empOfPm = (raw: string) => {
      const n = raw.replace(/\s*\(.*\)\s*$/, "").trim();
      return n ? hr.emp.find((e) => e.name === n || e.name.split(" ")[0] === n)?.id : undefined;
    };

    /* ผู้ขายของดีล = ชื่อที่บันทึกตอนปิดการขาย · ดีลเก่าใช้ผู้ดูแลลูกค้า
       หาในทะเบียนไม่เจอ (เช่นคนที่ไม่ได้อยู่ในระบบ) ไม่นับให้ใคร — ไม่เดาว่าเป็นของผู้ขายที่ล็อกอิน */
    const ownerOf = new Map(crm.customers.map((c) => [c.code, c.owner]));
    const sales = crm.deals.flatMap((d) => {
      if (d.status !== "ปิดการขาย" || !d.closedAt) return [];
      const emp = empOfPm(d.seller ?? ownerOf.get(d.customerCode) ?? "");
      return emp ? [{ emp, date: d.closedAt, total: d.total }] : [];
    });
    /* ใบเสร็จอ้างรายการวางบิล (เลขดีลฝั่งบัญชี) — โปรเจคผูกกับใบแจ้งหนี้งวดแรก หารายการวางบิลผ่านใบนั้น */
    const pmOfDeal = new Map<string, string>();
    for (const p of pm.projects) {
      const id = empOfPm(p.pm);
      const billDeal = acc.invoices.find((v) => v.no === p.bill)?.deal ?? p.deal;
      if (id && billDeal) pmOfDeal.set(billDeal, id);
    }
    const paid = acc.receipts.flatMap((r) => {
      const emp = pmOfDeal.get(r.deal);
      return emp ? [{ emp, date: r.date, total: r.total }] : [];
    });
    /* ใบเบิกที่อนุมัติแล้ว → ค่าใช้จ่ายคืนในเงินเดือน (เฉพาะค่าน้ำมัน/ค่าใช้จ่าย ค่าคอมคิดในเงินเดือนอยู่แล้ว)
       ใบเก่าที่ไม่มีวันอนุมัติ ใช้วันที่ยื่นแทน */
    /* ใบเก่าที่ยังไม่มีบันทึกว่าจ่ายรอบไหน แต่อนุมัติอยู่ในรอบที่ปิดไปแล้ว ถือว่าจ่ายในรอบนั้น
       (ไม่งั้นจะโผล่ซ้ำในรอบที่ยังเปิดอยู่) */
    const closedMonths = hr.payruns.filter((p) => p.closed).map((p) => p.month);
    const closedAt = (date: string) =>
      closedMonths.find((m) => date >= hrCycle(m).from && date <= hrCycle(m).to) ??
      (closedMonths.length && date < hrCycle([...closedMonths].sort()[0]).from ? "before" : undefined);
    const reimb: NonNullable<ComSource["reimb"]> = Object.entries(ROLE_EMPLOYEE).flatMap(([role, emp]) =>
      (claims[role as Role] ?? [])
        .filter((c) => c.status === "อนุมัติแล้ว")
        .map((c) => {
          const date = (c.decidedAt || c.submittedAt || `${c.month}-01`).slice(0, 10);
          return {
            emp: emp as string,
            date,
            total: claimTotal(c),
            paidIn: c.paidIn ?? closedAt(date),
            role: role as Role,
            claim: c.month,
            no: c.no,
            label: `${c.other?.length ? "ค่าใช้จ่าย" : "ค่าน้ำมัน"} ${thaiMonth(c.month)}`,
          };
        })
        .filter((x) => x.total > 0),
    );
    /* ใบเบิกของพนักงานที่ยังไม่มีบัญชีเข้าระบบ (ต้นแบบ HR_REIMB)
       พอคนนั้นมีบัญชีแล้ว ใบจริงจะมาจากคิวใบเบิกแทน — ถ้ายังนับใบต้นแบบอยู่
       ตัวเลข "ค่าใช้จ่ายคืน" ในกล่องที่มาของตัวเลข จะไม่ตรงกับยอดจ่ายจริง (รายงานปัญหา HRM-P13) */
    for (const x of HR_REIMB)
      if (!hr.emp.find((e) => e.id === x.emp)?.account)
        reimb.push({ emp: x.emp, date: x.decidedAt, total: x.amount, paidIn: closedAt(x.decidedAt), no: x.no, label: x.label });
    /* ใบเบิกที่อนุมัติแล้วในคิวรายรหัส — ผูกด้วยรหัสพนักงาน ไม่ใช่บัญชีผู้ใช้ (ผู้ใช้กำหนด 23 ก.ย. 2569)
       ไม่งั้นใบที่ผู้อนุมัติกดอนุมัติไปแล้วของคนที่มีบัญชีจะไม่มีวันถึงเงินเดือนของเขาเลย
       กันซ้ำที่ตัวใบแทน — เลขที่เอกสารก่อน ไม่ตรงค่อยดูรหัสพนักงาน + รอบเดือน + ยอด */
    const seenNo = new Set(reimb.flatMap((x) => (x.no ? [x.no] : [])));
    const sameBill = (emp: string, month: string, total: number) =>
      `${emp}|${month}|${total.toFixed(2)}`;
    const seenBill = new Set(
      reimb.map((x) => sameBill(x.emp, x.claim ?? x.date.slice(0, 7), x.total)),
    );
    for (const r of reqs) {
      if (r.kind !== "expense" || r.status !== "approved") continue;
      const date = (r.decidedAt || r.at || `${r.month ?? ""}-01`).slice(0, 10);
      /* อัตราต่อกิโลเมตรมาจากที่เดียวกับใบเบิกของบทบาท (fuelTotal) ห้ามคิดเอง */
      const total = fuelTotal(
        (r.fuel ?? []).map((x, i) => ({ ...x, id: `${r.id}-${i}`, km: String(x.km) })),
        r.vehicle ?? "car",
      );
      const month = r.month ?? date.slice(0, 7);
      if (total <= 0 || seenNo.has(r.id) || seenBill.has(sameBill(r.emp, month, total))) continue;
      seenNo.add(r.id);
      seenBill.add(sameBill(r.emp, month, total));
      reimb.push({
        emp: r.emp,
        date,
        total,
        paidIn: closedAt(date),
        claim: month,
        no: r.id,
        label: `ค่าน้ำมัน ${thaiMonth(month)}`,
      });
    }
    return { sales, paid, reimb, approvedCom };
  }, [hr.emp, hr.payruns, crm.deals, crm.customers, acc.receipts, acc.invoices, pm.projects, claims, reqs, approvedCom]);
}

export type AttState = "ontime" | "late" | "leave" | "none";

/**
 * พนักงานวันนี้ — ใช้ในแดชบอร์ด CEO (ต้นแบบ ceo-dashboard.html "พนักงานวันนี้")
 * ลา = มีวันลาที่อนุมัติแล้วในวันนี้ · เข้างาน = ตอกบัตรจริงของบทบาทที่ผูกกับคนนั้น
 * ⚠️ คนที่ยังไม่มีบัญชีเข้าระบบตอกบัตรไม่ได้ จึงเป็น "ยังไม่เข้างาน" เสมอ จนกว่าจะเปิดบัญชีให้
 */
export function useTodayAttendance() {
  const hr = useHr();
  const time = useHrTime();
  const punches = useAllPunches();
  /* ของจริงแยกตามตัวคน — ผู้บริหารกับ GM อ่านได้แล้วตั้งแต่รอบที่ 198 (ATT-P03) */
  const byEmp = usePunchesByEmp();
  return useMemo(() => {
    const today = todayIso();
    const roleOf = new Map(Object.entries(ROLE_EMPLOYEE).map(([r, id]) => [id, r as Role]));
    return hr.emp
      .filter((e) => e.status === "active")
      .map((e) => {
        const lv = time[e.id]?.leave.find((l) => l.d === today);
        if (lv) return { e, state: "leave" as AttState, leave: lv.type, time: "" };
        const role = roleOf.get(e.id);
        const mine = byEmp[e.id] ?? (role ? (punches[role] ?? []) : []);
        const first = toSessions(recordsOfDay(mine, today))[0]?.in;
        if (!first) {
          /*
           * ต่อฐานข้อมูลแล้ว = ไม่มีการตอกบัตรจริงก็คือยังไม่เข้างาน ห้ามเอาข้อมูลตัวอย่างมาโชว์
           * (เดิมการ์ดนี้ขึ้นเวลาเข้างานตายตัวทุกวัน แม้วันเสาร์-อาทิตย์ · ATT-P03)
           */
          if (hasBackend) return { e, state: "none" as AttState, time: "" };
          if (DEMO_LEAVE_TODAY[e.id]) return { e, state: "leave" as AttState, leave: DEMO_LEAVE_TODAY[e.id], time: "" };
          const demo = DEMO_CHECKIN[e.id];
          if (demo) return { e, state: (demo > "09:00" ? "late" : "ontime") as AttState, time: demo };
          return { e, state: "none" as AttState, time: "" };
        }
        const at = new Date(first.at);
        const wall = bkkOf(at);
        return {
          e,
          state: (lateMinutes(at, rolesOfEmployee(e)[0] ?? "") > 0 ? "late" : "ontime") as AttState,
          time: `${pad2(wall.getHours())}:${pad2(wall.getMinutes())}`,
        };
      });
  }, [hr.emp, time, punches, byEmp]);
}

/**
 * บรรทัดสลิปของตัวเองจากฐานข้อมูล — โหลดครั้งเดียวต่อการเปิดหน้า
 * ใช้แทนการอ่านยอดรวมของรอบ ซึ่งมีบรรทัดของทุกคนอยู่ข้างใน
 */
export function useMySlipLines() {
  const [rows, setRows] = useState<{ month: string; group: PayGroup; line: unknown }[]>([]);

  useEffect(() => {
    if (!hasBackend) return;
    let alive = true;
    void fetchMySlipLines().then((list) => {
      if (alive) setRows(list);
    });
    return () => {
      alive = false;
    };
  }, []);

  return rows;
}
