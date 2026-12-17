"use client";
import { bkkStamp, nextDocNo } from "./format";

import { OT_RECORDS, type OtRecord } from "./ot-data";
import type { Role } from "./role";
import { createRoleStore } from "./role-store";
import { FILE_REASON, uploadAttachment } from "./supabase/files";
import { pingDoc } from "./push-notify";
import {
  OT_REASON,
  otIdOf,
  cancelOt as sbCancel,
  decideOt as sbDecide,
  fetchOt,
  fileOt,
  undoOt as sbUndo,
} from "./supabase/ot";

/* คำขอโอทีของผู้ที่ล็อกอินอยู่ — แยกเก็บตามบทบาท เพราะหนึ่งบทบาทคือหนึ่งคน
   ต่อฐานข้อมูลแล้วอ่านจากตาราง ot_requests แทน (วิธีเดียวกับใบลา) */
const store = createRoleStore<OtRecord[]>(
  "maz-erp.ot.v2",
  OT_RECORDS,
  (v): v is OtRecord[] => Array.isArray(v),
  undefined,
  { fetch: fetchOt, empty: [] },
);

/* ต่อฐานข้อมูลแล้วการเขียนพลาดได้จริง หน้าจอต้องได้รู้ว่าพลาดเพราะอะไร */
export type OtWriteResult = { ok: true } | { ok: false; message: string };

/** ผลการยื่น — ปฏิเสธเมื่อไรต้องบอกเหตุผลเสมอ (รายงานปัญหา ME-P05) */
export type OtFiled = { ok: true; record: OtRecord; fileWarn?: string } | { ok: false; message: string };

/** ไฟล์ที่ขึ้นระบบไม่สำเร็จ — ต้องบอกชื่อไฟล์และเหตุผล ไม่ใช่หายเงียบ (รายงานปัญหา ME-P08) */
async function uploadAll(kind: "leave" | "ot" | "expense", id: string, files: File[]) {
  const bad: string[] = [];
  for (const f of files) {
    const res = await uploadAttachment(kind, id, f);
    if (!res.ok) bad.push(`${f.name} (${FILE_REASON[res.reason] ?? "ขึ้นระบบไม่สำเร็จ"})`);
  }
  return bad.length ? `ไฟล์ที่แนบไม่ขึ้นระบบ: ${bad.join(" · ")} — เปิดใบนี้แล้วแนบใหม่ได้` : "";
}

function say(reason: string, extra?: { asked?: number; detail?: string }) {
  /* ไม่มีคำแปลของรหัสนี้ ก็ใช้คำอธิบายไทยที่ฐานข้อมูลส่งมาใน hint ก่อนข้อความกลาง */
  const base = OT_REASON[reason] ?? extra?.detail ?? "บันทึกไม่สำเร็จ ลองใหม่อีกครั้ง";
  if (reason === "bad_hours" && extra?.asked !== undefined) {
    return `${base} — ขอไว้ ${extra.asked} ชม.`;
  }
  return base;
}

export function useOtRecords() {
  return store.use();
}

/** ดึงใบโอทีใหม่จากฐานข้อมูล — ใช้หลังกดจบก่อน/ต่อเวลา ให้การ์ดอัปเดตเวลาจบ */
export function refreshOt() {
  store.refresh();
}

export async function addOtRequest(input: {
  date: string;
  startMin: number;
  endMin: number;
  hours: number;
  reason: string;
  /** สถานที่ทำโอที — office/home/site (ใช้คู่กับการสุ่มถ่ายเซลฟี่) */
  place?: "office" | "home" | "site";
  /** ไฟล์ประกอบ เช่นภาพงานที่ทำนอกเวลา — แนบเข้ากับใบหลังยื่นสำเร็จ */
  upload?: File[];
}): Promise<OtFiled> {
  /* เลขที่ใบและเวลาที่ยื่นออกจากฐานข้อมูล ไม่ใช่จากเบราว์เซอร์
     เลขที่ต้องไม่ซ้ำทั้งบริษัท สองคนยื่นพร้อมกันจึงนับที่เดียวได้เท่านั้น */
  if (store.live) {
    const res = await fileOt({
      date: input.date,
      startMin: input.startMin,
      endMin: input.endMin,
      hours: input.hours,
      reason: input.reason,
      place: input.place,
    });
    /* ไฟล์ต้องขึ้นถังจริง ไม่ใช่เก็บแค่ชื่อ — ใบยื่นไปแล้ว ไฟล์พลาดไม่ถอนใบ */
    let fileWarn = "";
    if (res.ok) {
      const id = await otIdOf(res.record.id);
      if (id && input.upload?.length) fileWarn = await uploadAll("ot", id, input.upload);
      pingDoc("ot", id);
    }
    store.refresh();
    return res.ok
      ? { ok: true, record: res.record, fileWarn: fileWarn || undefined }
      : { ok: false, message: say(res.reason, { detail: res.detail }) };
  }

  const record: OtRecord = {
    /* เลขที่ใบขอตาม ERD: OT-ปี พ.ศ.-ลำดับ เดินต่อกันทั้งบริษัท */
    id: nextDocNo("OT", store.all().flat().map((r) => r.id)),
    date: input.date,
    startMin: input.startMin,
    endMin: input.endMin,
    hours: input.hours,
    approvedHours: null,
    reason: input.reason,
    status: "รออนุมัติ",
    comment: "",
    submittedAt: bkkStamp(),
    ...(input.place ? { place: input.place } : {}),
  };
  store.update((rs) => [record, ...rs]);
  return { ok: true, record };
}

/*
 * ยกเลิกคำขอโอทีของตัวเอง — ได้เฉพาะใบที่ยังไม่ถูกตัดสิน
 * กันที่นี่เหมือนใบลา (cancelLeaveRequest) ไม่ใช่เชื่อว่าหน้าจอซ่อนปุ่มให้แล้ว
 * ใบที่อนุมัติไปแล้วถูกพลิกเป็น "ยกเลิก" = ชั่วโมงที่คิดเงินไปแล้วหายจากรอบ
 */
export async function cancelOtRequest(id: string): Promise<OtWriteResult> {
  if (store.live) {
    const res = await sbCancel(id);
    store.refresh();
    return res.ok ? { ok: true } : { ok: false, message: say(res.reason) };
  }
  store.update((rs) =>
    rs.map((r) =>
      r.id === id && r.status === "รออนุมัติ" ? { ...r, status: "ยกเลิก" as const } : r,
    ),
  );
  return { ok: true };
}

/** คำขอโอทีของทุกบทบาท — หน้าอนุมัติเท่านั้น */
export function useAllOt() {
  return store.useAll();
}

/** แยกตามตัวคน — หน้าตรวจเวลาของฝ่ายบุคคลใช้ชุดนี้ (ATT-P02) */
export function useByEmpOt() {
  return store.useByEmp();
}

/**
 * หัวหน้าอนุมัติโอที — ปรับชั่วโมงที่อนุมัติได้ เช่นตัดตามเวลาตอกบัตรจริง
 * ต่อฐานข้อมูลแล้วฐานข้อมูลตรวจเองว่าชั่วโมงที่อนุมัติไม่เกินที่ขอ เพราะชั่วโมงคือเงิน
 */
export async function approveOt(
  role: Role,
  id: string,
  approvedHours: number,
  comment: string,
): Promise<OtWriteResult> {
  if (store.live) {
    const res = await sbDecide(id, true, comment, approvedHours);
    if (res.ok) pingDoc("ot", await otIdOf(id));
    store.refresh();
    return res.ok ? { ok: true } : { ok: false, message: say(res.reason, res) };
  }
  store.updateRole(role, (rs) =>
    rs.map((r) =>
      r.id === id && r.status === "รออนุมัติ"
        ? { ...r, status: "อนุมัติแล้ว" as const, approvedHours, comment, decidedAt: bkkStamp() }
        : r,
    ),
  );
  return { ok: true };
}

export async function rejectOt(role: Role, id: string, comment: string): Promise<OtWriteResult> {
  if (store.live) {
    const res = await sbDecide(id, false, comment);
    if (res.ok) pingDoc("ot", await otIdOf(id));
    store.refresh();
    return res.ok ? { ok: true } : { ok: false, message: say(res.reason, res) };
  }
  store.updateRole(role, (rs) =>
    rs.map((r) =>
      r.id === id && r.status === "รออนุมัติ"
        ? { ...r, status: "ไม่อนุมัติ" as const, approvedHours: null, comment, decidedAt: bkkStamp() }
        : r,
    ),
  );
  return { ok: true };
}

/*
 * ยกเลิกการอนุมัติโอที — กลับมารออนุมัติใหม่ และล้างชั่วโมงที่อนุมัติไว้
 * ชั่วโมงที่อนุมัติคือเงิน (paidHours) ย้อนได้เฉพาะรอบที่ยังไม่ปิด — หน้าจอกันให้
 */
export async function undoOtDecision(
  role: Role,
  id: string,
  why: string,
): Promise<OtWriteResult> {
  const reason = why.trim();
  if (!reason) return { ok: false, message: "กรอกเหตุผลก่อนยืนยัน" };

  /* ชั่วโมงที่อนุมัติคือเงิน (paidHours) ฐานข้อมูลจึงกันไว้อีกชั้นว่ารอบที่ปิดแล้วห้ามย้อน
     เหตุที่ไม่รับต้องบอกผู้อนุมัติ ไม่ใช่ตอบแค่ไม่สำเร็จ (รายงานปัญหา APV-P12) */
  if (store.live) {
    const res = await sbUndo(id, reason);
    store.refresh();
    return res.ok ? { ok: true } : { ok: false, message: say(res.reason, res) };
  }

  let done = false;
  store.updateRole(role, (rs) =>
    rs.map((r) => {
      if (r.id !== id) return r;
      if (r.status !== "อนุมัติแล้ว" && r.status !== "ไม่อนุมัติ") return r;
      done = true;
      return {
        ...r,
        status: "รออนุมัติ" as const,
        approvedHours: null,
        decidedAt: undefined,
        comment: `ยกเลิกการอนุมัติ: ${reason}`,
        undoneAt: bkkStamp(),
        undoneWhy: reason,
      };
    }),
  );
  return done ? { ok: true } : { ok: false, message: OT_REASON.not_decided };
}

export function resetOtRecords() {
  store.reset();
}
