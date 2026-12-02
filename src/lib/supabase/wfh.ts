"use client";

import { signedIn, supabase } from "./client";
import { loadPeople, myId } from "./people";

/*
 * แจ้งทำงานที่บ้านช่วงฉุกเฉิน (รอบที่ 127)
 *
 * ไม่ต้องอนุมัติตามที่ฝ่ายบุคคลยืนยัน 25 พ.ย. 2569 — กดแจ้งแล้วมีผลทันที
 * เขียนผ่านฟังก์ชันของฐานข้อมูลเท่านั้น (ตารางไม่ให้พนักงาน insert ตรง ๆ
 * เพื่อกันการแจ้งแทนคนอื่นหรือย้อนหลังข้ามสัปดาห์)
 */

export type WfhNotice = {
  /** รหัสพนักงาน (uuid ของทะเบียน) */
  empId: string;
  /** วันที่ทำงานที่บ้าน (yyyy-mm-dd) */
  date: string;
  reason: string;
  note: string;
};

type Row = { employee_id: string; on_date: string; reason: string; note: string };

/**
 * รายการแจ้งทำงานที่บ้าน "ของตัวเอง"
 *
 * กรองด้วยรหัสพนักงานเสมอ — ชั้น RLS ให้ฝ่ายบุคคล ผู้บริหาร และ GM อ่านของทุกคน
 * ถ้าไม่กรอง การ์ดในหน้าเวลาทำงานของคนกลุ่มนี้จะขึ้นรายการของคนอื่นเป็นของตัวเอง
 * กดถอนก็ไม่ได้เพราะฐานข้อมูลลบได้เฉพาะของตัวเอง (รายงานปัญหา ATT-P01 · แก้รอบที่ 196)
 */
export async function fetchWfh(): Promise<WfhNotice[]> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return [];
  await loadPeople();
  const me = myId();
  if (!me) return [];
  const got = await sb
    .from("wfh_notices")
    .select("employee_id, on_date, reason, note")
    .eq("employee_id", me)
    .order("on_date", { ascending: false });
  if (got.error) return [];
  return ((got.data ?? []) as unknown as Row[]).map((r) => ({
    empId: r.employee_id,
    date: r.on_date,
    reason: r.reason,
    note: r.note,
  }));
}

/**
 * รายการแจ้งทำงานที่บ้าน "ของทุกคนที่เรามีสิทธิ์เห็น" แยกตามรหัสพนักงาน
 * ฝ่ายบุคคลต้องเห็น เพราะวันที่แจ้งไว้ต้องไม่ขึ้นเป็นวันไม่มีบันทึกให้ตามอีก (ATT-P24)
 * RLS wfh_read เปิดให้ hr ผู้บริหาร และ GM อ่านของทุกคนอยู่แล้ว (รอบที่ 127)
 */
export async function fetchWfhByEmp(): Promise<Record<string, WfhNotice[]>> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return {};
  const got = await sb
    .from("wfh_notices")
    .select("employee_id, on_date, reason, note")
    .order("on_date", { ascending: false })
    .limit(2000);
  if (got.error) return {};
  const out: Record<string, WfhNotice[]> = {};
  for (const r of (got.data ?? []) as unknown as Row[])
    (out[r.employee_id] ??= []).push({
      empId: r.employee_id,
      date: r.on_date,
      reason: r.reason,
      note: r.note,
    });
  return out;
}

export type WfhWrite = { ok: true } | { ok: false; reason: string };

export async function sbWfhNotice(date: string, reason: string, note = ""): Promise<WfhWrite> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return { ok: false, reason: "no_backend" };
  const got = await sb.rpc("wfh_notice", { p_date: date, p_reason: reason, p_note: note });
  if (got.error) return { ok: false, reason: got.error.message };
  const out = got.data as { ok?: boolean; reason?: string } | null;
  return out?.ok ? { ok: true } : { ok: false, reason: out?.reason ?? "unknown" };
}

export async function sbWfhCancel(date: string): Promise<WfhWrite> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return { ok: false, reason: "no_backend" };
  const got = await sb.rpc("wfh_cancel", { p_date: date });
  if (got.error) return { ok: false, reason: got.error.message };
  const out = got.data as { ok?: boolean; reason?: string } | null;
  return out?.ok ? { ok: true } : { ok: false, reason: out?.reason ?? "unknown" };
}
