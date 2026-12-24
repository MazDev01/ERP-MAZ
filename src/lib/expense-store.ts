"use client";

import { useMemo } from "react";

import {
  EXPENSE_CLAIMS,
  type ExpenseClaim,
  type FuelRow,
  type OtherRow,
} from "./expense-data";
import { checkClaim, isLocked } from "./expense-data";
import { bkkNow, nextDocNo, pad2 } from "./format";
import { ROLES, type Role } from "./role";
import { empRequestIds } from "./emp-requests";
import { HR_REIMB } from "./hr-data";
import { myEmpNo } from "./staff-identity";
import { createRoleStore } from "./role-store";
import { FILE_REASON, uploadAttachment } from "./supabase/files";
import { pingDoc } from "./push-notify";
import {
  CLAIM_REASON,
  claimIdOfMonth,
  idOfClaim,
  decideClaim,
  fetchClaims,
  fileClaim,
  undoClaim,
  withdrawClaimRemote,
} from "./supabase/expense";

/* ใบเบิกของผู้ที่ล็อกอินอยู่ — แยกเก็บตามบทบาท เพราะหนึ่งบทบาทคือหนึ่งคน
   v4 — ใบตั้งต้นที่ยื่นแล้วมีเลขที่เอกสารครบทุกใบ (23 ก.ย. 2569) ของเดิมในเครื่องบางใบไม่มีเลข
   จึงขึ้นรุ่นใหม่ให้อ่านชุดตั้งต้นที่มีเลขแทน ไม่งั้นรายละเอียดเงินเดือนจะขึ้นเลขที่เป็น "—"

   ต่อฐานข้อมูลแล้วอ่านใบที่ "ยื่นแล้ว" จากตาราง expense_claims แทน */
const store = createRoleStore<ExpenseClaim[]>(
  "maz-erp.expense.v4",
  EXPENSE_CLAIMS,
  (v): v is ExpenseClaim[] => Array.isArray(v),
  /* ค่าคอมย้ายไปคิดในเงินเดือนแล้ว (ERD) — ใบที่ยังไม่ตัดสินต้องไม่มีรายการค่าคอมค้าง
     ไม่งั้นยอดเบิกจะรวมค่าคอมที่มองไม่เห็นบนหน้าจอ · ใบที่อนุมัติไปแล้วเก็บไว้เป็นประวัติ */
  (claims) =>
    claims.map((c) =>
      (c.status === "ร่าง" || c.status === "รออนุมัติ") && c.income.length ? { ...c, income: [] } : c,
    ),
  { fetch: fetchClaims, empty: [] },
);

/*
 * ใบร่างยังอยู่ในเครื่อง — ตั้งใจให้เป็นอย่างนั้น
 *
 * ใบเบิกกรอกทีละตัวอักษร (ทะเบียนรถ ระยะทาง รายละเอียด) ถ้าเขียนขึ้นฐานข้อมูล
 * ทุกครั้งที่พิมพ์ จะยิงคำขอเป็นร้อยครั้งต่อหนึ่งใบ กดยื่นทีเดียวจึงส่งทั้งใบขึ้นไป
 * (file_claim ในหลังบ้านรอบที่ 8) — คนละก้อนกับชุดตั้งต้นจำลองของ v4
 * ไม่งั้นใบจำลองจะโผล่มาปนกับใบจริงในฐานข้อมูล
 */
const DRAFT_SEED = Object.fromEntries(
  ROLES.map((r) => [r.key, [] as ExpenseClaim[]]),
) as Record<Role, ExpenseClaim[]>;

const drafts = createRoleStore<ExpenseClaim[]>(
  "maz-erp.expense.draft.v1",
  DRAFT_SEED,
  (v): v is ExpenseClaim[] => Array.isArray(v),
);

/*
 * ร่างเป็นของ "คน" ไม่ใช่ของ "บทบาท" (รายงานปัญหา ME-P04)
 *
 * createRoleStore ออกแบบไว้ตอนหนึ่งบทบาทคือหนึ่งคน ตอนนี้บทบาทเดียวมีหลายคน
 * ร่างจึงถูกแชร์กันระหว่างคนที่ใช้บทบาทเดียวกันบนเครื่องเดียวกัน — อีกคนเห็นแถวที่เราพิมพ์
 * ในแบบฟอร์มที่มีชื่อเขา และกดส่งเป็นใบของเขาได้
 * จึงประทับรหัสพนักงานเจ้าของร่างไว้ แล้วไม่อ่านร่างที่ไม่ใช่ของคนที่ล็อกอินอยู่
 * (ล้างตอนออกจากระบบด้วย — คีย์นี้อยู่ใน SESSION_KEYS ของ local-data.ts)
 */
const DRAFT_OWNER_KEY = "maz-erp.expense.draft.owner.v1";

function draftOwner(): string {
  try {
    return window.localStorage.getItem(DRAFT_OWNER_KEY) ?? "";
  } catch {
    return "";
  }
}

/** ร่างที่เป็นของคนที่ล็อกอินอยู่จริง — ของคนอื่นถือว่าไม่มี */
function ownDrafts(list: ExpenseClaim[]): ExpenseClaim[] {
  const me = myEmpNo();
  /* ยังไม่รู้ว่าเป็นใคร (ยังไม่ได้ต่อฐานข้อมูล หรือยังโหลดไม่เสร็จ) ก็ใช้ของเดิมไปก่อน */
  if (!me) return list;
  const was = draftOwner();
  return !was || was === me ? list : [];
}

/** ประทับเจ้าของร่าง — เรียกก่อนเขียนร่างทุกครั้ง */
function claimDrafts() {
  const me = myEmpNo();
  if (!me) return;
  if (draftOwner() === me) return;
  /* เครื่องนี้เคยมีร่างของคนอื่นค้างอยู่ — ทิ้งก่อนเริ่มของเราเอง */
  drafts.reset();
  try {
    window.localStorage.setItem(DRAFT_OWNER_KEY, me);
  } catch {
    /* เบราว์เซอร์ไม่ให้เขียน — ร่างก็ยังใช้ได้ในแท็บนี้ */
  }
}

/** ต่อฐานข้อมูลแล้วการเขียนพลาดได้จริง หน้าจอต้องได้รู้ว่าพลาดเพราะอะไร */
export type ClaimWriteResult = { ok: true; fileWarn?: string } | { ok: false; message: string };

/** ไฟล์ที่ขึ้นระบบไม่สำเร็จ — ต้องบอกชื่อไฟล์และเหตุผล ไม่ใช่หายเงียบ (รายงานปัญหา ME-P08) */
async function uploadAll(id: string, files: File[]) {
  const bad: string[] = [];
  for (const f of files) {
    const res = await uploadAttachment("expense", id, f);
    if (!res.ok) bad.push(`${f.name} (${FILE_REASON[res.reason] ?? "ขึ้นระบบไม่สำเร็จ"})`);
  }
  return bad.length ? `ไฟล์ที่แนบไม่ขึ้นระบบ: ${bad.join(" · ")}` : "";
}

function say(reason: string, extra?: { paidIn?: string }) {
  const base = CLAIM_REASON[reason] ?? "บันทึกไม่สำเร็จ ลองใหม่อีกครั้ง";
  if (reason === "already_paid" && extra?.paidIn) return `${base} — รอบ ${extra.paidIn}`;
  return base;
}

/*
 * รวมใบที่ยื่นแล้วจากฐานข้อมูลกับใบร่างในเครื่อง
 * ใบที่ยื่นแล้ว/อนุมัติแล้วถือของฐานข้อมูลเป็นหลัก — ร่างในเครื่องที่ค้างอยู่ห้ามมาทับ
 * ส่วนเดือนที่ใบถูกตีกลับ ร่างที่กำลังแก้อยู่ในเครื่องใหม่กว่า จึงให้ร่างชนะ
 */
function merge(remote: ExpenseClaim[], local: ExpenseClaim[]): ExpenseClaim[] {
  const keepRemote = remote.filter(
    (c) => isLocked(c.status) || !local.some((d) => d.month === c.month),
  );
  const keepLocal = local.filter((d) => !keepRemote.some((c) => c.month === d.month));
  return [...keepLocal, ...keepRemote];
}

export function useExpenseClaims() {
  const sent = store.use();
  const mine = drafts.use();
  return useMemo(() => (store.live ? merge(sent, ownDrafts(mine)) : sent), [sent, mine]);
}

/** ใบของฉันทั้งหมดนอก React (ร่างในเครื่อง + ใบที่ยื่นแล้ว) */
function myClaims(): ExpenseClaim[] {
  return store.live ? merge(store.current(), ownDrafts(drafts.current())) : store.current();
}

export function monthKey(d: Date) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
}

/** ใบเบิกของเดือนนั้น ถ้ายังไม่มีให้ถือเป็นใบร่างเปล่า จะได้กรอกได้เลย */
export function claimOf(claims: ExpenseClaim[], month: string): ExpenseClaim {
  return (
    claims.find((c) => c.month === month) ?? {
      month,
      status: "ร่าง",
      plate: "",
      nickname: "",
      fuel: [],
      income: [],
      comment: "",
      submittedAt: "",
    }
  );
}

function stampNow() {
  const d = bkkNow();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function newId(prefix: string) {
  return prefix + "-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
}

/** แก้ใบของเดือนนั้น ถ้ายังไม่มีในสโตร์ก็สร้างให้ */
/*
 * แก้ใบเบิกของเดือนนั้น
 *
 * ใบที่ยื่นไปแล้ว (รออนุมัติ / อนุมัติแล้ว) แก้ไม่ได้ กันไว้ที่นี่ ไม่ใช่เชื่อหน้าจออย่างเดียว
 * (กติกาเดียวกับ submitClaim — "กันที่ชั้นสโตร์" เจ้าของสั่ง 24 ก.ย. 2569)
 * ถ้าแก้ได้หลังยื่น ตัวเลขที่ผู้อนุมัติเห็นกับตัวเลขที่เจ้าตัวแก้จะคนละชุดกัน
 * allowLocked มีไว้ให้การเปลี่ยนสถานะที่ตั้งใจ เช่นดึงใบกลับมาแก้ (withdrawClaim)
 *
 * ต่อฐานข้อมูลแล้วเขียนลงใบร่างในเครื่อง — ใบที่ถูกตีกลับจึงต้องลอกของจากฐานข้อมูล
 * มาเป็นร่างตั้งต้นก่อน ไม่งั้นแก้ใบที่ถูกตีกลับจะได้ใบเปล่า
 */
function edit(
  month: string,
  patch: (c: ExpenseClaim) => ExpenseClaim,
  allowLocked = false,
) {
  if (store.live) {
    const now = myClaims().find((c) => c.month === month);
    if (now && !allowLocked && isLocked(now.status)) return;
    claimDrafts();
    drafts.update((ds) => {
      const base = ds.find((c) => c.month === month) ?? now ?? claimOf([], month);
      const draft = patch({ ...base, status: "ร่าง", submittedAt: "" });
      return ds.some((c) => c.month === month)
        ? ds.map((c) => (c.month === month ? draft : c))
        : [draft, ...ds];
    });
    return;
  }
  store.update((claims) => {
    const found = claims.some((c) => c.month === month);
    if (!found) return [patch(claimOf(claims, month)), ...claims];
    return claims.map((c) =>
      c.month === month && (allowLocked || !isLocked(c.status)) ? patch(c) : c,
    );
  });
}

/*
 * ไฟล์หลักฐานที่ผู้ใช้เลือกไว้ระหว่างกรอกใบร่าง
 *
 * ใบร่างอยู่ในเครื่องและเก็บได้แค่ "ชื่อไฟล์" (ตัวไฟล์ใส่ localStorage ไม่ได้)
 * จึงพักตัวไฟล์ไว้ในหน่วยความจำของแท็บนี้ แล้วส่งขึ้นถังตอนกดยื่น
 * ปิดแท็บก่อนยื่น = ไฟล์หาย ซึ่งตรงกับที่หน้าจอบอกว่ายังไม่ได้ยื่น
 */
const pending = new Map<string, File>();

const fileKey = (month: string, rowId: string) => `${month}|${rowId}`;

/** จำไฟล์ของแถวนี้ไว้ก่อน — ส่งขึ้นถังตอนกดยื่น */
export function holdClaimFile(month: string, rowId: string, file: File | null) {
  if (file) pending.set(fileKey(month, rowId), file);
  else pending.delete(fileKey(month, rowId));
}

/** ไฟล์ที่พักไว้ของเดือนนั้นทั้งหมด */
function filesOf(month: string): File[] {
  const out: File[] = [];
  for (const [key, file] of pending) if (key.startsWith(`${month}|`)) out.push(file);
  return out;
}

function clearFiles(month: string) {
  for (const key of [...pending.keys()]) if (key.startsWith(`${month}|`)) pending.delete(key);
}

/** ลบใบร่างของเดือนนั้นทิ้ง — เรียกหลังยื่นสำเร็จ ของจริงอยู่ในฐานข้อมูลแล้ว */
function dropDraft(month: string) {
  drafts.update((ds) => ds.filter((c) => c.month !== month));
}

export function setClaimField(
  month: string,
  field: "plate" | "nickname" | "vehicle",
  value: string,
) {
  edit(month, (c) => ({ ...c, [field]: value }));
}

/** init = ค่าตั้งต้นของแถว (ใช้ตอนเริ่มกรอกแถวว่างที่หน้าจอเติมให้ในเดือนที่ยังไม่มีรายการ) */
export function addFuelRow(month: string, init: Partial<FuelRow> = {}) {
  edit(month, (c) => ({
    ...c,
    fuel: [...c.fuel, { id: newId("F"), date: "", place: "", km: "", work: "", note: "", ...init }],
  }));
}

export function updateFuelRow(
  month: string,
  id: string,
  patch: Partial<Omit<FuelRow, "id">>,
) {
  edit(month, (c) => ({
    ...c,
    fuel: c.fuel.map((r) => (r.id === id ? { ...r, ...patch } : r)),
  }));
}

export function removeFuelRow(month: string, id: string) {
  edit(month, (c) => ({ ...c, fuel: c.fuel.filter((r) => r.id !== id) }));
}

/* ค่าใช้จ่ายอื่นนอกจากค่าน้ำมัน — ประเภท วันที่ จำนวนเงิน รายละเอียด และหลักฐาน */
export function addOtherRow(month: string, init: Partial<OtherRow> = {}) {
  edit(month, (c) => ({
    ...c,
    other: [...(c.other ?? []), { id: newId("O"), kind: "", date: "", amount: "", note: "", ...init }],
  }));
}

export function updateOtherRow(month: string, id: string, patch: Partial<Omit<OtherRow, "id">>) {
  edit(month, (c) => ({
    ...c,
    other: (c.other ?? []).map((r) => (r.id === id ? { ...r, ...patch } : r)),
  }));
}

export function removeOtherRow(month: string, id: string) {
  edit(month, (c) => ({ ...c, other: (c.other ?? []).filter((r) => r.id !== id) }));
}

/** ส่งขออนุมัติ — ล็อกใบไว้ไม่ให้แก้ต่อ และบันทึกเวลาที่ยื่น */
/**
 * ยื่นใบเบิก — บอกเหตุถ้ายื่นไม่ได้ โดยไม่เปลี่ยนสถานะใบ
 *
 * ตรวจซ้ำที่นี่ ไม่ใช่เชื่อหน้าจออย่างเดียว (เจ้าของสั่ง 24 ก.ย. 2569)
 * "กันที่การส่ง ไม่ใช่ที่การอนุมัติ" — ถ้าหน้าจอไหนลืมตรวจ ใบที่กรอกไม่ครบก็ยังหลุดไปถึง GM ได้
 */
export async function submitClaim(month: string): Promise<ClaimWriteResult> {
  const draft = myClaims().find((c) => c.month === month);
  if (!draft) return { ok: false, message: "ยังไม่มีใบเบิกของเดือนนี้" };
  const problem = checkClaim(draft);
  if (!problem.ok) {
    return { ok: false, message: problem.reasons[0] ?? "กรอกข้อมูลยังไม่ครบ" };
  }

  /* เลขที่ใบและเวลาที่ยื่นออกจากฐานข้อมูล — ต้องไม่ซ้ำทั้งบริษัท
     ใบที่ถูกตีกลับแล้วยื่นใหม่ใช้เลขเดิม (file_claim เขียนทับใบของเดือนนั้น) */
  if (store.live) {
    const res = await fileClaim(draft);
    if (!res.ok) return { ok: false, message: say(res.reason) };
    /* ไฟล์หลักฐานต้องขึ้นถังจริง ผู้อนุมัติจะได้กดเปิดดูได้
       ใบยื่นไปแล้ว ถ้าไฟล์พลาดจึงไม่ถอนใบ — แนบเพิ่มทีหลังได้ */
    const waiting = filesOf(month);
    const id = await claimIdOfMonth(month);
    const fileWarn = id && waiting.length ? await uploadAll(id, waiting) : "";
    pingDoc("expense", id);
    clearFiles(month);
    dropDraft(month);
    store.refresh();
    return { ok: true, fileWarn: fileWarn || undefined };
  }

  const stamp = bkkNow();
  /* เลขที่ใบเบิกเดินต่อกันทั้งบริษัท — รวมใบของทีมงานที่ยังไม่มีบัญชี (emp-requests) และใบที่จ่ายคืนไปแล้ว (HR_REIMB) */
  const no = nextDocNo("EX", [
    ...store.all().flat().flatMap((c) => (c.no ? [c.no] : [])),
    ...empRequestIds("expense"),
    ...HR_REIMB.map((r) => r.no),
  ]);
  edit(month, (c) =>
    c.status === "ร่าง" || c.status === "ไม่อนุมัติ"
      ? {
          ...c,
          status: "รออนุมัติ",
          /* ยื่นใหม่หลังถูกตีกลับใช้เลขเดิม */
          no: c.no ?? no,
          comment: "",
          submittedAt: `${stamp.getFullYear()}-${pad2(stamp.getMonth() + 1)}-${pad2(stamp.getDate())} ${pad2(stamp.getHours())}:${pad2(stamp.getMinutes())}`,
        }
      : c,
  );
  return { ok: true };
}

/** ใบเบิกของทุกบทบาท — หน้าอนุมัติเท่านั้น */
export function useAllClaims() {
  return store.useAll();
}

/** แยกตามตัวคน — หน้าตรวจของฝ่ายบุคคลใช้ชุดนี้ ไม่ใช่รวมทั้งบทบาท (HRM-P35) */
export function useByEmpClaim() {
  return store.useByEmp();
}

/**
 * หัวหน้าอนุมัติใบเบิกของเดือนนั้น
 * claimId = รหัสใบจริง หน้าอนุมัติส่งมาด้วยเสมอเมื่อต่อฐานข้อมูล
 * เดือนเดียวกันมีใบของบทบาทเดียวกันได้หลายใบ เพราะตำแหน่งหนึ่งมีพนักงานหลายคน
 */
export async function approveClaim(
  role: Role,
  month: string,
  comment: string,
  claimId?: string,
): Promise<ClaimWriteResult> {
  if (store.live) {
    const res = await decideClaim(role, month, true, comment, claimId);
    if (res.ok) pingDoc("expense", claimId || (await idOfClaim(role, month)));
    store.refresh();
    return res.ok ? { ok: true } : { ok: false, message: say(res.reason, res) };
  }
  /* ใบที่ตัดสินไปแล้วไม่ส่งแจ้งเตือนซ้ำ — เช็คก่อนส่ง เหมือนใบลาและโอที */
  if (!store.ofRole(role).some((c) => c.month === month && c.status === "รออนุมัติ")) {
    return { ok: false, message: CLAIM_REASON.not_pending };
  }
  store.updateRole(role, (claims) =>
    claims.map((c) =>
      c.month === month && c.status === "รออนุมัติ"
        ? { ...c, status: "อนุมัติแล้ว" as const, comment, decidedAt: stampNow() }
        : c,
    ),
  );
  return { ok: true };
}

export async function rejectClaim(
  role: Role,
  month: string,
  comment: string,
  claimId?: string,
): Promise<ClaimWriteResult> {
  if (store.live) {
    const res = await decideClaim(role, month, false, comment, claimId);
    if (res.ok) pingDoc("expense", claimId || (await idOfClaim(role, month)));
    store.refresh();
    return res.ok ? { ok: true } : { ok: false, message: say(res.reason, res) };
  }
  if (!store.ofRole(role).some((c) => c.month === month && c.status === "รออนุมัติ")) {
    return { ok: false, message: CLAIM_REASON.not_pending };
  }
  store.updateRole(role, (claims) =>
    claims.map((c) =>
      c.month === month && c.status === "รออนุมัติ"
        ? { ...c, status: "ไม่อนุมัติ" as const, comment, decidedAt: stampNow() }
        : c,
    ),
  );
  return { ok: true };
}

/**
 * ปิดรอบเงินเดือนแล้ว → ใบเบิกที่รวมอยู่ในรอบนั้นถือว่าจ่ายคืนแล้ว (เรียกผ่าน closePayrunFlow เท่านั้น)
 * ใบที่จ่ายแล้วไม่ถูกนับซ้ำในรอบถัดไป · ใบที่ยังไม่จ่ายเข้ารอบถัดไปเสมอ ไม่หล่นหาย
 *
 * ต่อฐานข้อมูลแล้วช่องนี้ (paid_in) ถูกตั้งโดย close_payrun() ตอนปิดรอบเงินเดือน
 * ที่นี่จึงไม่เขียนทับ — รอหน้าเงินเดือนย้ายมาใช้ฐานข้อมูลในขั้นถัดไป
 */
export function markReimbursed(items: { role: Role; month: string }[], payMonth: string) {
  if (store.live) return;
  for (const it of items) {
    store.updateRole(it.role, (claims) =>
      claims.map((c) =>
        c.month === it.month && c.status === "อนุมัติแล้ว" && !c.paidIn ? { ...c, paidIn: payMonth } : c,
      ),
    );
  }
}

/*
 * ยกเลิกการอนุมัติใบเบิก — ใบที่จ่ายคืนไปแล้ว (มี paidIn) ย้อนไม่ได้
 * เพราะเงินออกไปกับสลิปของรอบนั้นแล้ว ต้องไปเปิดรอบเงินเดือนก่อน
 */
export async function undoClaimDecision(
  role: Role,
  month: string,
  why: string,
  claimId?: string,
): Promise<ClaimWriteResult> {
  const reason = why.trim();
  if (!reason) return { ok: false, message: "กรอกเหตุผลก่อนยืนยัน" };

  /* เหตุที่ฐานข้อมูลไม่รับการย้อนต้องบอกผู้อนุมัติ (รายงานปัญหา APV-P12) */
  if (store.live) {
    const res = await undoClaim(role, month, reason, claimId);
    store.refresh();
    return res.ok ? { ok: true } : { ok: false, message: say(res.reason, res) };
  }

  const claim = store.ofRole(role).find((c) => c.month === month);
  if (!claim) return { ok: false, message: CLAIM_REASON.not_found };
  if (claim.paidIn) return { ok: false, message: say("already_paid", { paidIn: claim.paidIn }) };
  if (claim.status !== "อนุมัติแล้ว" && claim.status !== "ไม่อนุมัติ")
    return { ok: false, message: CLAIM_REASON.not_decided };
  store.updateRole(role, (claims) =>
    claims.map((c) =>
      c.month === month
        ? {
            ...c,
            status: "รออนุมัติ" as const,
            comment: `ยกเลิกการอนุมัติ: ${reason}`,
            decidedAt: undefined,
            undoneAt: stampNow(),
            undoneWhy: reason,
          }
        : c,
    ),
  );
  return { ok: true };
}

export function resetExpenseClaims() {
  store.reset();
  drafts.reset();
}

/**
 * ดึงใบที่ยื่นไปแล้วกลับมาแก้ ทำได้ตราบใดที่หัวหน้ายังไม่อนุมัติ
 *
 * ต่อฐานข้อมูลแล้วฐานข้อมูลพลิกใบเป็นร่าง (เก็บเลขที่ใบไว้ใช้ตอนยื่นใหม่)
 * แล้วลอกของในใบมาเป็นร่างในเครื่องให้แก้ต่อ เพราะร่างไม่ได้อ่านจากฐานข้อมูล
 */
export async function withdrawClaim(month: string): Promise<ClaimWriteResult> {
  if (store.live) {
    const sent = store.current().find((c) => c.month === month);
    const res = await withdrawClaimRemote(month);
    if (!res.ok) return { ok: false, message: say(res.reason, res) };
    if (sent) {
      drafts.update((ds) => [
        { ...sent, status: "ร่าง" as const, submittedAt: "" },
        ...ds.filter((c) => c.month !== month),
      ]);
    }
    store.refresh();
    return { ok: true };
  }
  edit(
    month,
    (c) => (c.status === "รออนุมัติ" ? { ...c, status: "ร่าง", submittedAt: "" } : c),
    true,
  );
  return { ok: true };
}
