"use client";

import { currentProfile } from "./profile-data";
import {
  currentPeriod,
  leaveYearOf,
  periodRange,
  entitlements,
  fixLeaveStatuses,
  leavePeriodOf,
  LEAVE_RECORDS,
  type LeaveRecord,
  type LeaveStatus,
  type LeaveType,
} from "./leave-data";
import { currentRole, type Role } from "./role";
import { settings } from "./system-settings";
import { createRoleStore } from "./role-store";
import { bkkStamp, daysBetween, nextDocNo, toIsoDate } from "./format";
import { HR_INTERN_LEAVE, ROLE_EMPLOYEE, probEnd } from "./hr-data";
import { hrSnapshot } from "./hr-store";
import { isWorkday } from "./holidays";
import { myEmpNo, staffEmployeeId } from "./staff-identity";
import { empRequestIds } from "./emp-requests";
import { FILE_REASON, uploadAttachment } from "./supabase/files";
import { pingDoc } from "./push-notify";
import {
  LEAVE_REASON,
  leaveIdOf,
  cancelLeave as sbCancel,
  decideLeave as sbDecide,
  fetchLeave,
  fileLeave,
  undoLeave as sbUndo,
} from "./supabase/leave";

/*
 * ใบลาของผู้ที่ล็อกอินอยู่ — แยกเก็บตามบทบาท เพราะหนึ่งบทบาทคือหนึ่งคน
 * ยื่นใบลา → เพิ่มที่นี่ → หน้าการลาของฉัน / สิทธิ์ / แจ้งเตือน เห็นพร้อมกัน
 */
const store = createRoleStore<LeaveRecord[]>(
  "maz-hrm.leave.v3",
  LEAVE_RECORDS,
  (v): v is LeaveRecord[] => Array.isArray(v),
  fixLeaveStatuses,
  { fetch: fetchLeave, empty: [] },
);

/*
 * ผลของการเขียน — ต่อฐานข้อมูลแล้วการเขียนพลาดได้จริง (สิทธิ์ไม่ถึง รอบปิด ลาเกินสิทธิ์)
 * หน้าจอต้องได้รู้ว่าพลาดเพราะอะไร ไม่ใช่กดแล้วเงียบเหมือนตอนเขียนลงเครื่อง
 */
export type LeaveWriteResult = { ok: true } | { ok: false; message: string };

/** แปลงเหตุจากฐานข้อมูลเป็นข้อความที่คนอ่านรู้เรื่อง */
/** ผลการยื่น — ปฏิเสธเมื่อไรต้องบอกเหตุผลเสมอ (รายงานปัญหา ME-P05) */
export type LeaveFiled =
  | { ok: true; record: LeaveRecord; fileWarn?: string }
  | { ok: false; message: string };

/** ไฟล์ที่ขึ้นระบบไม่สำเร็จ — ต้องบอกชื่อไฟล์และเหตุผล ไม่ใช่หายเงียบ (รายงานปัญหา ME-P08) */
async function uploadAll(kind: "leave" | "ot" | "expense", id: string, files: File[]) {
  const bad: string[] = [];
  for (const f of files) {
    const res = await uploadAttachment(kind, id, f);
    if (!res.ok) bad.push(`${f.name} (${FILE_REASON[res.reason] ?? "ขึ้นระบบไม่สำเร็จ"})`);
  }
  return bad.length ? `ไฟล์ที่แนบไม่ขึ้นระบบ: ${bad.join(" · ")} — เปิดใบนี้แล้วแนบใหม่ได้` : "";
}

function say(reason: string, extra?: { asked?: number; left?: number; detail?: string }) {
  /* ไม่มีคำแปลของรหัสนี้ ก็ใช้คำอธิบายไทยที่ฐานข้อมูลส่งมาใน hint ก่อนข้อความกลาง */
  const base = LEAVE_REASON[reason] ?? extra?.detail ?? "บันทึกไม่สำเร็จ ลองใหม่อีกครั้ง";
  if (reason === "over_quota" && extra?.left !== undefined) {
    return `${base} — ขอ ${extra.asked} วัน เหลือ ${extra.left} วัน`;
  }
  return base;
}

export function useLeaveRecords() {
  return store.use();
}

export async function addLeaveRequest(input: {
  type: LeaveType;
  from: string;
  to: string;
  days: number;
  half?: "morning" | "afternoon";
  startMin?: number;
  endMin?: number;
  /** ลาด่วนรายชั่วโมง — days ที่ส่งมาต้องแปลงจากชั่วโมงมาแล้ว */
  hours?: number;
  reason: string;
  employee: string;
  files?: string[];
  /** ไฟล์จริงที่จะแนบขึ้นถัง — files เก็บแค่ชื่อไว้โชว์ตอนยังไม่ได้ต่อฐานข้อมูล */
  upload?: File[];
}): Promise<LeaveFiled> {
  /* ต่อฐานข้อมูลแล้ว — เลขที่ใบและเวลาที่ยื่นออกจากฐานข้อมูล ไม่ใช่จากเบราว์เซอร์
     เลขที่ใบต้องไม่ซ้ำทั้งบริษัท สองคนกดยื่นพร้อมกันจากสองเครื่องจึงนับที่เดียวได้เท่านั้น */
  if (store.live) {
    const res = await fileLeave({
      type: input.type,
      from: input.from,
      to: input.to,
      days: input.days,
      half: input.half,
      startMin: input.startMin,
      endMin: input.endMin,
      hours: input.hours,
      reason: input.reason,
    });
    /* ไฟล์ต้องขึ้นถังจริง ไม่ใช่เก็บแค่ชื่อไว้โชว์ — ผู้อนุมัติต้องกดเปิดดูได้
       ใบยื่นไปแล้ว ถ้าไฟล์พลาดจึงไม่ถอนใบ ผู้ยื่นแนบเพิ่มทีหลังได้ */
    let fileWarn = "";
    if (res.ok) {
      const id = await leaveIdOf(res.record.id);
      if (id && input.upload?.length) fileWarn = await uploadAll("leave", id, input.upload);
      /* ผู้อนุมัติต้องรู้ทันทีว่ามีใบใหม่ ไม่ต้องรอเปิดแอปเอง */
      pingDoc("leave", id);
    }
    store.refresh();
    return res.ok
      ? { ok: true, record: res.record, fileWarn: fileWarn || undefined }
      : { ok: false, message: say(res.reason, { detail: res.detail }) };
  }

  const record: LeaveRecord = {
    /* เลขที่ใบลาตาม ERD: LV-ปี พ.ศ.-ลำดับ เดินต่อกันทั้งบริษัท รวมใบลาของนักศึกษาฝึกงาน */
    /* รวมเลขที่ของใบลาที่ยื่นผ่านคำขอของทีมงาน (emp-requests) ด้วย ไม่งั้นเลขซ้ำกับคิวของ GM */
    id: nextDocNo("LV", [
      ...store.all().flat().map((r) => r.id),
      ...HR_INTERN_LEAVE.map((r) => r.id),
      ...empRequestIds("leave"),
    ]),
    date: input.from,
    toDate: input.to,
    employee: input.employee,
    type: input.type,
    days: input.days,
    half: input.half,
    startMin: input.startMin,
    endMin: input.endMin,
    hours: input.hours,
    status: "รอการอนุมัติ",
    comment: input.reason,
    files: input.files?.length ? input.files : undefined,
    /* เวลาที่ยื่นจริง — หน้าอนุมัติใช้เป็น "ส่งเมื่อ" และนับวันที่รอ */
    submittedAt: bkkStamp(),
  };
  store.update((records) => [record, ...records]);
  return { ok: true, record };
}

/**
 * ถอนใบลาที่ยังรออนุมัติ — เปลี่ยนสถานะเป็น "ยกเลิก" พร้อมเหตุผลและผู้ยกเลิก ห้ามลบทิ้ง
 * (ผู้ใช้ตัดสิน 23 ก.ย. 2569 — เหมือนกติกาเอกสารการเงิน ใบยังอยู่ เลขที่จึงไม่ถูกใช้ซ้ำ)
 * วันที่ยกเลิกไม่ถูกนับเป็นวันลา เพราะสิทธิ์ถูกตัดตอนอนุมัติเท่านั้น (leaveUsage)
 * ใบที่ตัดสินแล้วถอนไม่ได้
 */
export async function cancelLeaveRequest(id: string, reason: string): Promise<LeaveWriteResult> {
  if (store.live) {
    const res = await sbCancel(id, reason);
    store.refresh();
    return res.ok ? { ok: true } : { ok: false, message: say(res.reason) };
  }

  /* ชื่อผู้อนุมัติต้องเป็นคนที่ล็อกอิน เพราะขึ้นในใบลาเป็นหลักฐาน (แก้รอบที่ 163) */
  const by = currentProfile().name;
  store.update((records) =>
    records.map((r) =>
      r.id === id && r.status === "รอการอนุมัติ"
        ? {
            ...r,
            status: "ยกเลิก" as const,
            cancelReason: reason.trim(),
            cancelledBy: by,
            cancelledAt: bkkStamp(),
          }
        : r,
    ),
  );
  return { ok: true };
}

/** ใบลาของทุกบทบาท — หน้าอนุมัติเท่านั้น */
export function useAllLeave() {
  return store.useAll();
}

/** แยกตามตัวคน — หน้าตรวจเวลาของฝ่ายบุคคลใช้ชุดนี้ (ATT-P02) */
export function useByEmpLeave() {
  return store.useByEmp();
}

/**
 * หัวหน้าอนุมัติใบลา
 * ต่อฐานข้อมูลแล้วฐานข้อมูลตรวจเองว่าคนกดเป็นผู้อนุมัติของใบนี้จริง ไม่ได้อนุมัติใบตัวเอง
 * และวันลาไม่เกินสิทธิ์ที่เหลือ — หน้าจอซ่อนปุ่มให้แล้วก็จริง แต่เชื่อหน้าจอไม่ได้
 */
export async function approveLeave(role: Role, id: string): Promise<LeaveWriteResult> {
  if (store.live) {
    const res = await sbDecide(id, true, "");
    if (res.ok) pingDoc("leave", await leaveIdOf(id));
    store.refresh();
    return res.ok ? { ok: true } : { ok: false, message: say(res.reason, res) };
  }
  store.updateRole(role, (records) =>
    records.map((r) =>
      r.id === id && r.status === "รอการอนุมัติ"
        ? { ...r, status: "อนุมัติแล้ว", decidedAt: bkkStamp() }
        : r,
    ),
  );
  return { ok: true };
}

export async function rejectLeave(
  role: Role,
  id: string,
  reason: string,
): Promise<LeaveWriteResult> {
  if (store.live) {
    const res = await sbDecide(id, false, reason);
    if (res.ok) pingDoc("leave", await leaveIdOf(id));
    store.refresh();
    return res.ok ? { ok: true } : { ok: false, message: say(res.reason, res) };
  }
  store.updateRole(role, (records) =>
    records.map((r) =>
      r.id === id && r.status === "รอการอนุมัติ"
        /* เหตุผลของผู้อนุมัติลงช่องของตัวเอง ไม่ทับเหตุผลของผู้ยื่น (รายงานปัญหา APV-P14) */
        ? { ...r, status: "ไม่อนุมัติ", decisionNote: reason, decidedAt: bkkStamp() }
        : r,
    ),
  );
  return { ok: true };
}

/*
 * ยกเลิกการอนุมัติ — ดึงใบที่ตัดสินไปแล้วกลับมารออนุมัติใหม่ (ผู้ใช้สั่ง 12 ต.ค. 2569)
 * เดิมกดอนุมัติผิดคนแล้วแก้ไม่ได้เลย ต้องไปรื้อข้อมูลในเครื่อง
 * หน้าจอเป็นคนกันว่ารอบเวลาปิดแล้วหรือยัง (lockedUntil) ที่นี่กันซ้ำอีกชั้นว่า
 * ต้องเป็นใบที่ตัดสินแล้วจริง ๆ และต้องมีเหตุผลเสมอ เพราะวันลาที่อนุมัติไปแล้ว
 * ไปโผล่ในรอบเวลาและการหักเงิน ย้อนเงียบ ๆ ไม่ได้
 */
export async function undoLeaveDecision(
  role: Role,
  id: string,
  why: string,
): Promise<LeaveWriteResult> {
  const reason = why.trim();
  if (!reason) return { ok: false, message: "กรอกเหตุผลก่อนยืนยัน" };

  /* ฐานข้อมูลกันไว้อีกชั้นว่ารอบเงินเดือนที่ครอบคลุมวันลานี้ปิดแล้วห้ามย้อน
     เพราะวันลาที่อนุมัติไปแล้วไปโผล่ในรอบเวลาและการหักเงินเรียบร้อยแล้ว
     เหตุที่ฐานข้อมูลไม่รับต้องส่งต่อให้หน้าจอ ไม่ใช่ตอบแค่ไม่สำเร็จ (รายงานปัญหา APV-P12) */
  if (store.live) {
    const res = await sbUndo(id, reason);
    store.refresh();
    return res.ok ? { ok: true } : { ok: false, message: say(res.reason, res) };
  }

  let done = false;
  store.updateRole(role, (records) =>
    records.map((r) => {
      if (r.id !== id) return r;
      if (r.status !== "อนุมัติแล้ว" && r.status !== "ไม่อนุมัติ") return r;
      done = true;
      return {
        ...r,
        status: "รอการอนุมัติ" as const,
        decidedAt: undefined,
        comment: `ยกเลิกการอนุมัติ: ${reason}`,
        undoneAt: bkkStamp(),
        undoneWhy: reason,
      };
    }),
  );
  return done ? { ok: true } : { ok: false, message: LEAVE_REASON.not_decided };
}

export function resetLeaveRecords() {
  store.reset();
}

// ─── ตัวคำนวณที่อ่านจากใบลาชุดปัจจุบัน ─────────────────────────────
/*
 * วันลาของใบหนึ่งที่ตกอยู่ในช่วงวันที่กำหนด — สูตรเดียวกับ public.leave_days_in (รอบที่ 300)
 * ใบที่คร่อมรอบปี (30 ธ.ค. – 2 ม.ค.) ต้องหักสิทธิ์แยกตามปีของแต่ละวันลา
 * ลาไม่เต็มวันยึดวันเริ่มลาเป็นวันเดียว · ลาเต็มวันนับวันทำการที่ทับกับช่วงนั้น
 */
export function leaveDaysIn(
  r: { date: string; toDate?: string; days: number },
  from: string,
  to: string,
) {
  if (!(r.days > 0)) return 0;
  if (r.days < 1) return r.date >= from && r.date <= to ? r.days : 0;
  const last = r.toDate && r.toDate > r.date ? r.toDate : r.date;
  if (r.date >= from && last <= to) return r.days;
  const a = r.date > from ? r.date : from;
  const b = last < to ? last : to;
  if (a > b) return 0;
  let n = 0;
  for (const d = new Date(`${a}T00:00:00`); ; d.setDate(d.getDate() + 1)) {
    const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    if (iso > b) break;
    if (isWorkday(d, iso)) n += 1;
  }
  return n;
}

export function daysByStatus(
  records: LeaveRecord[],
  type: LeaveType,
  period: string,
  status: LeaveStatus,
) {
  const [from, to] = periodRange(period);
  return records
    .filter((r) => r.type === type && r.status === status && r.date <= to && (r.toDate ?? r.date) >= from)
    .reduce((sum, r) => sum + leaveDaysIn(r, from, to), 0);
}

/*
 * สิทธิ์ของประเภทนั้นในรอบปีนั้น — ค่ากลางจากตั้งค่าระบบ
 * ถ้าฝ่ายบุคคลตั้งไว้เฉพาะคน (Employee.leaveDays) ใช้ของคนนั้นแทน (ผู้ใช้สั่ง 8 ต.ค. 2569)
 * ไม่ส่ง empId มา = คนที่ล็อกอินอยู่
 */
function baseDays(type: LeaveType, period: string, empId = myEmployeeId()) {
  const own = empId ? hrSnapshot().emp.find((e) => e.id === empId)?.leaveDays?.[type] : undefined;
  if (typeof own === "number") return own;
  const set = settings().leave.find((q) => q.type === type);
  const flat = entitlements().filter((e) => e.type === type && e.period === period).reduce(
    (sum, e) => sum + e.days,
    0,
  );
  if (!set || (!set.perYear && !set.fromProbat)) return flat;

  /*
   * สิทธิ์ตามอายุงาน (รอบที่ 126) — พักร้อนเริ่มหลังผ่านทดลองงาน แล้วเพิ่มปีละ 1 วัน สูงสุด 10
   * สูตรเดียวกับฝั่งฐานข้อมูล (leave_quota) ตัวเลขบนจอกับที่หักเงินเดือนจึงตรงกัน
   */
  const emp = empId ? hrSnapshot().emp.find((e) => e.id === empId) : undefined;
  if (!emp?.startedAt) return flat;
  const end = periodRange(period)[1];
  /* วันพ้นทดลองงาน — ตัวช่วยเดียวกับหน้าฝ่ายบุคคล (probEnd ถอยหนึ่งวัน จึงบวกกลับหนึ่งวัน) */
  const probLast = probEnd(emp.startedAt);
  probLast.setDate(probLast.getDate() + 1);
  /* แปลงด้วยเวลาท้องถิ่น — toISOString() แปลงเป็น UTC ก่อน วันที่จึงถอยหนึ่งวันในเขตเวลา +7
     หน้าจอเคยบอกวันพ้นทดลองงานเร็วไปหนึ่งวันจากฐานข้อมูล (รายงานปัญหา ME-P10) */
  const okAt = toIsoDate(probLast);
  if (set.fromProbat && okAt > end) return 0;
  if (!set.perYear) return flat;
  const years = Math.max(0, Math.floor(daysBetween(okAt, end) / 365.25));
  const days = flat + years * set.perYear;
  return set.maxDays ? Math.min(days, set.maxDays) : days;
}

/**
 * วันแรกที่ใช้สิทธิ์ประเภทนี้ได้ — null คือใช้ได้ตั้งแต่วันเริ่มงาน
 *
 * ประเภทที่ตั้ง fromProbat ไว้ (พักร้อน) ใช้ได้หลังพ้นทดลองงานเท่านั้น
 * เจ้าของยืนยัน 11 ธ.ค. 2569 (#53 ข้อ 6) ว่าเอาตามที่ตกลงใน issue #1
 * เดิมกันแค่ตอนนับสิทธิ์ของปี จึงลาล่วงหน้าตอนยังทดลองงานได้ทั้งที่ยังไม่มีสิทธิ์
 * กติกาเดียวกับ guard_leave_request ในฐานข้อมูล (รอบที่ 308) สองฝั่งจึงตอบเหมือนกัน
 */
export function rightsStartOf(type: LeaveType, empId = myEmployeeId()) {
  const set = settings().leave.find((q) => q.type === type);
  if (!set?.fromProbat) return null;
  const emp = empId ? hrSnapshot().emp.find((e) => e.id === empId) : undefined;
  if (!emp?.startedAt) return null;
  /* probEnd ถอยหนึ่งวัน จึงบวกกลับหนึ่งวันให้เป็น "วันแรกที่มีสิทธิ์" */
  const d = probEnd(emp.startedAt);
  d.setDate(d.getDate() + 1);
  /* เวลาท้องถิ่น ไม่ใช่ UTC — ไม่งั้นได้ 1 ก.พ. ขณะที่ฐานข้อมูลนับ 2 ก.พ. (ME-P10) */
  return toIsoDate(d);
}

/** ประเภทที่ใช้สิทธิ์ก้อนเดียวกับประเภทนี้ (รวมตัวมันเอง) — ลากิจ + พักร้อน เป็นก้อนเดียว */
export function leavePoolTypes(type: LeaveType): LeaveType[] {
  const all = settings().leave;
  const pool = all.find((q) => q.type === type)?.pool;
  if (!pool) return [type];
  const list = all.filter((q) => q.pool === pool).map((q) => q.type);
  return list.includes(type) ? list : [type, ...list];
}

/**
 * รหัสพนักงานของคนที่ล็อกอินอยู่
 * ต่อฐานข้อมูลแล้วอ่านจากบัญชีจริง — ไม่งั้นวันลาคงเหลือเป็นของคนที่ผูกไว้กับบทบาทในข้อมูลจำลอง
 */
function myEmployeeId() {
  const mine = myEmpNo();
  if (mine) return mine;
  const role = currentRole();
  return role === "staff" ? staffEmployeeId() : (ROLE_EMPLOYEE[role] ?? "");
}

/**
 * ลาพักร้อนที่ยกมาจากปีก่อน — ส่วนที่ปีก่อนยังไม่ได้ใช้ ไม่เกินเพดานที่ผู้ดูแลระบบตั้ง (vacationCarryMax)
 * คิดจากสิทธิ์ปกติของปีก่อนเท่านั้น วันที่ยกมาแล้วไม่ยกต่ออีกทอด · เพดาน 0 = ไม่ยกยอด
 */
export function carriedDays(records: LeaveRecord[], type: LeaveType, period: string, empId?: string) {
  const max = settings().rates.vacationCarryMax;
  if (type !== "ลาพักร้อน" || !(max > 0)) return 0;
  const prev = leavePeriodOf(leaveYearOf(periodRange(period)[0]) - 1);
  const base = baseDays(type, prev, empId);
  if (!base) return 0;
  /* ยกมาเฉพาะส่วนที่ปีก่อน "ไม่ได้ใช้จริง" — ใบที่ยังรออนุมัติข้ามปียังไม่ได้ตัดสิทธิ์ */
  const used = daysByStatus(records, type, prev, "อนุมัติแล้ว");
  return Math.min(max, Math.max(0, base - used));
}

/** สิทธิ์ของรอบปีนั้น — ส่งใบลาของคนนั้นมาด้วยเพื่อรวมลาพักร้อนที่ยกมาจากปีก่อน */
/** สั่งอ่านใบลาจากฐานข้อมูลใหม่ — ใช้หลังฝ่ายบุคคลบันทึกใบย้อนหลัง */
export function refreshLeave() {
  store.refresh();
}

export function entitlementDays(type: LeaveType, period: string, records?: LeaveRecord[], empId?: string) {
  return baseDays(type, period, empId) + (records ? carriedDays(records, type, period, empId) : 0);
}

/**
 * สิทธิ์วันลาของประเภทหนึ่งในรอบปีหนึ่ง — ตัวคำนวณชุดเดียวของทั้งระบบ
 *
 * กติกา (ผู้ใช้ตัดสิน 24 ก.ย. 2569): **สิทธิ์ถูกตัดตอนอนุมัติเท่านั้น**
 * ยื่นใบลาไม่เท่ากับได้ลา ใบที่ยังรออนุมัติจึงไม่หักสิทธิ์ แต่แสดงแยกไว้ (pending)
 * ให้ผู้อนุมัติกับ PM เห็นว่ายังมีอะไรค้างอยู่ ก่อนหน้านี้นับรวมทันทีตั้งแต่ยื่น
 * คนที่ถูกตีกลับจึงเสียสิทธิ์ทั้งที่มาทำงาน และตัวเลขแต่ละหน้าไม่ตรงกัน
 *
 * ลาเกินสิทธิ์: สิทธิ์คงเหลือไม่ติดลบ ส่วนที่เกิน (over) นับเป็นขาดงาน
 * หักจากเงินเดือน (SRS 1.5 — ฐานข้อมูลหักให้ในรอบที่ 94) — ทุกหน้าพูดตรงกันแบบนี้ ไม่ใช่หน้าหนึ่งบอก 0 อีกหน้าบอก −1
 */
export type LeaveUsage = {
  /** สิทธิ์ทั้งรอบ รวมวันที่ยกมาจากปีก่อน */
  entitled: number;
  /** อนุมัติแล้ว = ที่หักสิทธิ์ไปจริง */
  approved: number;
  /** ยื่นแล้วแต่ยังไม่ตัดสิน — ยังไม่หักสิทธิ์ */
  pending: number;
  /** คงเหลือ = สิทธิ์ − อนุมัติแล้ว (ไม่ติดลบ) */
  remaining: number;
  /** คงเหลือถ้าใบที่รออนุมัติได้รับอนุมัติครบ (ไม่ติดลบ) */
  afterPending: number;
  /** ส่วนที่อนุมัติไปเกินสิทธิ์ — ลาไม่รับค่าจ้าง หักเงินเดือน */
  over: number;
};

export function leaveUsage(
  records: LeaveRecord[],
  type: LeaveType,
  period: string = currentPeriod(),
  /** ดูสิทธิ์ของคนอื่น (ฝ่ายบุคคล) — ไม่ส่งมาคือของคนที่ล็อกอินอยู่ */
  empId?: string,
): LeaveUsage {
  /* ประเภทที่อยู่ก้อนเดียวกันรวมสิทธิ์และรวมวันที่ใช้ไปเป็นก้อนเดียว (รอบที่ 126) */
  const pool = leavePoolTypes(type);
  const entitled = pool.reduce((sum, t) => sum + entitlementDays(t, period, records, empId), 0);
  const approved = pool.reduce((sum, t) => sum + daysByStatus(records, t, period, "อนุมัติแล้ว"), 0);
  const pending = pool.reduce((sum, t) => sum + daysByStatus(records, t, period, "รอการอนุมัติ"), 0);
  return {
    entitled,
    approved,
    pending,
    remaining: Math.max(0, entitled - approved),
    afterPending: Math.max(0, entitled - approved - pending),
    over: Math.max(0, approved - entitled),
  };
}

/**
 * ส่วนที่เกินสิทธิ์ถ้าใบขนาด days วันนี้ได้รับอนุมัติ — **สูตรเดียวของทั้งระบบ**
 *
 * จอยื่นใบลา จอผู้อนุมัติของ GM และจอของ CEO ต้องได้เลขเดียวกันเสมอ
 * (24 ก.ย. 2569 — เคยต่างกัน 2 วัน เพราะจอยื่นหักใบที่ยังรออนุมัติออกไปด้วย
 * แต่กติกาคือสิทธิ์ตัดตอนอนุมัติเท่านั้น ใบที่รออนุมัติจึงห้ามเอามาหักสิทธิ์
 * ความต่างนั้นแปลว่าหักเงินเดือนไม่เท่ากันคนละจอ จึงถือเป็นข้อผิดพลาด ไม่ใช่มุมมองที่ต่างกัน)
 *
 * ใบที่รออนุมัติยังต้องบอกผู้ยื่นอยู่ แต่บอกแยกบรรทัดว่า "รออนุมัติ x วัน" (LeaveUsage.pending)
 */
export function excessDays(
  records: LeaveRecord[],
  type: LeaveType,
  days: number,
  period: string = currentPeriod(),
) {
  return Math.max(0, days - leaveUsage(records, type, period).remaining);
}

/** วันลาคงเหลือ = สิทธิ์ − ที่อนุมัติแล้ว (ใบที่ยังรออนุมัติไม่หักสิทธิ์) */
export function remainingDays(
  records: LeaveRecord[],
  type: LeaveType,
  period: string = currentPeriod(),
) {
  return leaveUsage(records, type, period).remaining;
}

/** ใบลาที่ครอบคลุมวันที่ระบุ (yyyy-mm-dd) และไม่ได้ถูกตีกลับ */
export function leavesOnDate(records: LeaveRecord[], day: string) {
  return records.filter(
    (r) =>
      r.date <= day &&
      day <= r.toDate &&
      r.status !== "ไม่อนุมัติ" &&
      r.status !== "ยกเลิก",
  );
}

/**
 * สิทธิ์คงเหลือถ้าอนุมัติใบนี้ = คงเหลือตอนนี้ − จำนวนวันของใบนี้
 *
 * ทุกหน้าที่แสดงตัวเลขนี้ต้องเรียกตัวนี้ (หน้าอนุมัติของ GM และของ CEO)
 * คิดจากใบลาของคนนั้นทั้งรอบเสมอ ไม่เชื่อยอด usedBefore ที่ติดมากับใบตั้งต้นอีกแล้ว
 * (24 ก.ย. 2569 — ยอดนั้นนับใบที่ยังรออนุมัติไว้ด้วย CEO จึงเห็นเลขไม่ตรงกับหน้าการลาของผู้ยื่น)
 * ติดลบ = ใบนี้ทำให้ลาเกินสิทธิ์ หน้าอนุมัติแสดงเป็น "เกินสิทธิ์ x วัน"
 */
export function quotaAfterLeave(records: LeaveRecord[], v: LeaveRecord) {
  /*
   * ต้องคิดจากสิทธิ์และใบลาของ "เจ้าของใบ" เท่านั้น (รายงานปัญหา APV-P04)
   *
   * ของเดิมหน้าอนุมัติส่งใบลาของทั้งบทบาทมา และไม่ส่งรหัสพนักงานของผู้ยื่น
   * สิทธิ์จึงเป็นของคนที่ล็อกอินอยู่ (ผู้อนุมัติ) ลบด้วยวันลาของทุกคนในบทบาทนั้น
   * ตัวเลขไม่ตรงกับหน้าการลาของผู้ยื่น และใบที่ลาเกินสิทธิ์ไม่ขึ้นเตือน
   *
   * ปีสิทธิ์ใช้ปีของวันเริ่มลา ไม่ใช่ปีปัจจุบัน — ใบของปีหน้าตัดสินล่วงหน้าได้
   */
  const mine = records.filter((r) => sameFiler(r.employee, v.employee));
  const remaining = leaveUsage(
    mine,
    v.type,
    leavePeriodOf(leaveYearOf(v.date)),
    empIdOfName(v.employee),
  ).remaining;
  /*
   * ใบที่อนุมัติแล้วถูกนับรวมใน remaining (สิทธิ์ − วันที่อนุมัติแล้ว) ไปแล้วหนึ่งครั้ง
   * ถ้าลบ v.days ซ้ำ ตัวเลขจะน้อยกว่าจริงเท่ากับจำนวนวันของใบ (รายงานปัญหา APV-P25)
   * จึงคืน remaining ตรง ๆ ให้เท่ากับการ์ดบนหน้าการลาของผู้ยื่น
   *
   * ใบที่ยังรออนุมัติ/ไม่อนุมัติ/ยกเลิก ไม่อยู่ในยอดที่อนุมัติแล้ว จึงลบ v.days เพื่อพรีวิว
   * (ติดลบเท่ากับ excessDays() ของใบเดียวกัน — สองจอจึงพูดเลขเดียวกัน)
   */
  return v.status === "อนุมัติแล้ว" ? remaining : remaining - v.days;
}

/** ใบใบนี้เป็นของคนเดียวกับใบที่กำลังตัดสินไหม — ไม่รู้ชื่อเจ้าของใบก็นับว่าใช่ (ของเดิม) */
function sameFiler(a: string | undefined, b: string | undefined) {
  const x = (a ?? "").trim();
  const y = (b ?? "").trim();
  return !x || !y ? true : x === y;
}

/** รหัสพนักงานของชื่อนี้ในทะเบียน — ไม่เจอคืนว่าง (ใช้สิทธิ์กลางของบริษัท) */
function empIdOfName(name?: string) {
  const want = (name ?? "").trim();
  if (!want) return undefined;
  return hrSnapshot().emp.find((e) => e.name.trim() === want)?.id;
}

/**
 * สิทธิ์คงเหลือถ้าอนุมัติใบนี้ สำหรับคำขอของพนักงานที่ยังไม่มีบัญชีเข้าระบบ (emp-requests)
 * คนกลุ่มนี้ยังไม่มีใบลาในสโตร์ ยอดที่ใช้ไปแล้วจึงติดมากับตัวคำขอ (used)
 */
export function quotaAfterUsed(type: LeaveType, used: number, days: number) {
  return Math.max(0, entitlementDays(type, currentPeriod()) - used) - days;
}

/**
 * ช่วงที่คนหนึ่งไม่อยู่ — รูปกลางของ "ใครไม่อยู่วันไหน"
 * ใบลาของบทบาทที่ล็อกอินได้ กับคำขอลาของทีมงาน (emp-requests) คนละรูปกัน แต่ความหมายเดียวกัน
 */
export type AwaySpan = {
  id: string;
  who: string;
  type: string;
  date: string;
  toDate: string;
  /** ยังไม่ตัดสิน — ผู้อนุมัติต้องแยกออกจากใบที่อนุมัติไปแล้ว */
  pending: boolean;
};

/** ช่วงที่ไม่อยู่จากใบลาของทุกบทบาท — ใบที่ไม่อนุมัติหรือยกเลิกแล้วไม่นับ */
export function awaySpans(all: Record<Role, LeaveRecord[]>): AwaySpan[] {
  const out: AwaySpan[] = [];
  const seen = new Set<string>();
  for (const list of Object.values(all))
    for (const r of list) {
      if (seen.has(r.id)) continue;
      if (r.status === "ไม่อนุมัติ" || r.status === "ยกเลิก") continue;
      seen.add(r.id);
      out.push({
        id: r.id,
        who: r.employee,
        type: r.type,
        date: r.date,
        toDate: r.toDate,
        pending: r.status === "รอการอนุมัติ",
      });
    }
  return out;
}

/**
 * คนอื่นที่ไม่อยู่ช่วงวันเดียวกับใบที่กำลังตัดสิน
 *
 * การอนุมัติลาตัดสินจากตรงนี้เป็นหลัก: อนุมัติแล้วเหลือคนทำงานไหม
 * ผู้อนุมัติที่ไม่เห็นข้อนี้ต้องไปไล่ถามกันเองนอกระบบ
 */
export function othersAway(spans: AwaySpan[], me: { id: string; who: string; date: string; toDate: string }) {
  return spans
    .filter((s) => s.id !== me.id && s.who !== me.who && s.date <= me.toDate && me.date <= s.toDate)
    .sort((a, b) => a.date.localeCompare(b.date));
}
