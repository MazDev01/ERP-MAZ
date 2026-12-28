"use client";

import { signedIn, supabase } from "./client";
import { loadPeople, nameById } from "./people";

/*
 * ค่าคอมมิชชัน (เจ้าของตัดสิน 3 ธ.ค. 2569)
 *   คิดจากเงินที่ลูกค้าชำระจริง แยกตามโปรเจค · ฝ่ายขายและ PM คนละอัตรา
 *   ผู้จัดการทั่วไป (GM) อนุมัติก่อน แล้วจ่ายในเงินเดือนงวดวันที่ 5 ของเดือนถัดไป
 *
 * ยอดทั้งหมดคิดที่ฐานข้อมูล (commission_base · commission_build) หน้าจอไม่คิดเอง
 * เพราะเป็นเรื่องเงิน และต้องตรงกับที่ฝ่ายบุคคลเอาไปจ่าย
 */

export type CommissionRow = {
  id: string;
  month: string;
  payMonth: string;
  /** ชื่อคนที่ได้ค่าคอม */
  who: string;
  employeeId: string;
  role: "sales" | "pm";
  /** ชื่อโปรเจค (ไม่มีโปรเจคคือดีลที่ยังไม่เปิดโปรเจค) */
  project: string;
  dealNo: string;
  base: number;
  rate: number;
  amount: number;
  status: "pending" | "approved" | "rejected";
  decidedBy: string;
  decidedAt: string;
  note: string;
};

type Row = {
  id: string;
  month: string;
  pay_month: string;
  employee_id: string;
  role: "sales" | "pm";
  base: number | string;
  rate: number | string;
  amount: number | string;
  status: CommissionRow["status"];
  decided_by: string | null;
  decided_at: string | null;
  note: string;
  projects: { name: string } | null;
  deals: { no: string } | null;
};

const COLS =
  "id, month, pay_month, employee_id, role, base, rate, amount, status," +
  " decided_by, decided_at, note, projects(name), deals(no)";

/** ค่าคอมของเดือนที่ลูกค้าชำระ — RLS คัดให้: เจ้าตัวเห็นของตัวเอง GM/HR/CEO เห็นทั้งหมด */
export async function fetchCommissions(month = ""): Promise<CommissionRow[]> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return [];
  await loadPeople();

  let q = sb.from("commissions").select(COLS).order("month", { ascending: false });
  if (month) q = q.eq("month", month);
  const { data, error } = await q;
  if (error || !data) return [];

  return (data as unknown as Row[]).map((r) => ({
    id: r.id,
    month: r.month,
    payMonth: r.pay_month,
    who: nameById(r.employee_id),
    employeeId: r.employee_id,
    role: r.role,
    project: r.projects?.name ?? "",
    dealNo: r.deals?.no ?? "",
    base: Number(r.base),
    rate: Number(r.rate),
    amount: Number(r.amount),
    status: r.status,
    decidedBy: r.decided_by ? nameById(r.decided_by) : "",
    decidedAt: r.decided_at ?? "",
    note: r.note,
  }));
}

export type CommissionResult = { ok: true; rows?: number } | { ok: false; reason: string };

/** ข้อความอธิบายเหตุที่ทำไม่ได้ */
export const COMMISSION_REASON: Record<string, string> = {
  no_backend: "ยังไม่ได้ต่อฐานข้อมูล",
  not_allowed: "ต้องเป็นผู้จัดการทั่วไป ฝ่ายบุคคล หรือผู้บริหาร",
  not_gm: "อนุมัติได้เฉพาะผู้จัดการทั่วไป (ผู้บริหารอนุมัติค่าคอมของผู้จัดการทั่วไป)",
  own_commission: "อนุมัติค่าคอมของตัวเองไม่ได้ ต้องให้ผู้บริหารอนุมัติ",
  base_changed: "ฐานค่าคอมเปลี่ยนไปแล้ว (ดีลหรือใบแจ้งหนี้ถูกยกเลิก หรือคนรับเปลี่ยน) กดคิดยอดใหม่ก่อน",
  not_on_payroll: "คนนี้ไม่อยู่ในรอบเงินเดือนที่จะจ่าย อนุมัติแล้วเงินจะไม่เข้าสลิป",
  bad_month: "เดือนไม่ถูกต้อง",
  need_reason: "ต้องกรอกเหตุผลเมื่อไม่อนุมัติ",
  not_pending: "รายการนี้ถูกตัดสินไปแล้ว",
  not_decided: "รายการนี้ยังไม่ถูกตัดสิน จึงย้อนไม่ได้",
  payrun_closed: "รอบเงินเดือนของเดือนที่จะจ่ายปิดแล้ว ย้อนรายการไม่ได้",
};

/** สร้าง/อัปเดตรายการค่าคอมของเดือนนั้นจากใบเสร็จล่าสุด — เรียกซ้ำได้ */
export async function buildCommissions(month: string): Promise<CommissionResult> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return { ok: false, reason: "no_backend" };
  const { data, error } = await sb.rpc("commission_build", { p_month: month });
  if (error) return { ok: false, reason: error.message };
  const out = (data ?? {}) as { ok?: boolean; reason?: string; rows?: number };
  return out.ok ? { ok: true, rows: out.rows } : { ok: false, reason: out.reason ?? "unknown" };
}

/** รายการรออนุมัติที่คนที่ล็อกอินอยู่เซ็นได้ — GM เซ็นของคนอื่น ผู้บริหารเซ็นของ GM (รอบที่ 301) */
export async function fetchSignableCommissions(): Promise<string[]> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return [];
  const { data, error } = await sb.rpc("commission_signable");
  return error || !Array.isArray(data) ? [] : (data as string[]);
}

/** รายการที่ตัดสินแล้วซึ่งคนที่ล็อกอินอยู่ย้อนได้จริง — สิทธิ์เดียวกับการอนุมัติ (รายงานปัญหา SAL-P39) */
export async function fetchRevertableCommissions(): Promise<string[]> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return [];
  const { data, error } = await sb.rpc("commission_revertable");
  return error || !Array.isArray(data) ? [] : (data as string[]);
}

/** อนุมัติหรือไม่อนุมัติรายการเดียว */
export async function decideCommission(
  id: string,
  ok: boolean,
  note = "",
): Promise<CommissionResult> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return { ok: false, reason: "no_backend" };
  const { data, error } = await sb.rpc("commission_decide", { p_id: id, p_ok: ok, p_note: note });
  if (error) return { ok: false, reason: error.message };
  const out = (data ?? {}) as { ok?: boolean; reason?: string };
  return out.ok ? { ok: true } : { ok: false, reason: out.reason ?? "unknown" };
}

/** ย้อนการตัดสิน (อนุมัติ/ไม่อนุมัติ) กลับเป็นรออนุมัติ — ได้จนกว่ารอบเงินเดือนของเดือนจ่ายจะปิด (SAL-P23) */
export async function revertCommission(id: string): Promise<CommissionResult> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return { ok: false, reason: "no_backend" };
  const { data, error } = await sb.rpc("commission_revert", { p_id: id });
  if (error) return { ok: false, reason: error.message };
  const out = (data ?? {}) as { ok?: boolean; reason?: string };
  return out.ok ? { ok: true } : { ok: false, reason: out.reason ?? "unknown" };
}
