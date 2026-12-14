"use client";

import { signedIn, supabase } from "./client";
import { loadPeople, personById } from "./people";
import { bkkNow, pad2 } from "../format";
import { settings } from "../system-settings";
import { fillPeriod, type PayGroup, type Period, type Reopen } from "../hr-data";

/*
 * รอบเวลาทำงานจากฐานข้อมูล — แปลงไปเป็นรูปเดียวกับที่หน้าจอใช้อยู่เดิม (Period)
 *
 * รูปในฐานข้อมูลกับรูปบนหน้าจอไม่เหมือนกันอยู่อย่างหนึ่ง
 *   ฐานข้อมูล: หนึ่งแถวต่อ (เดือน, กลุ่มการจ่าย) และมีแถวเฉพาะรอบที่ "ปิดแล้ว"
 *   หน้าจอ:    หนึ่งแถวต่อเดือน มีธงของทั้งสองกลุ่มอยู่ในแถวเดียว และต้องมีทุกเดือนให้เลือก
 * ที่นี่จึงสร้างรายการเดือนขึ้นเอง แล้วเอาสถานะที่ปิดไว้จากฐานข้อมูลไปแปะ
 *
 * ของเดิมรายการเดือนเป็นข้อมูลจำลองตรึงไว้ที่ ก.ค.–ก.ย. 2569 เดือนปัจจุบันจึงเลือกไม่ได้
 */

/** กี่เดือนย้อนหลังที่ให้เลือกได้ — พอสำหรับดูรอบที่ปิดไปแล้ว ไม่ยาวจนดรอปดาวน์อ่านไม่ไหว */
const BACK_MONTHS = 6;

const monthOf = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;

/**
 * เดือนนี้ย้อนหลังไป BACK_MONTHS เดือน (เวลาไทย) เรียงจากเก่าไปใหม่
 *
 * รวม "รอบที่มีวันนี้อยู่" เสมอ — รอบเงินเดือนตัดวันที่ 25 วันที่ 26 ถึงสิ้นเดือน
 * จึงเป็นของรอบเดือนถัดไป ถ้าไม่ใส่เข้าไป ฝ่ายบุคคลจะเลือกรอบที่มีวันนี้ไม่ได้
 * ต้องรอถึงวันที่ 1 (รายงานปัญหา ATT-P08)
 */
export function recentMonths(): string[] {
  const now = bkkNow();
  const out: string[] = [];
  for (let i = BACK_MONTHS - 1; i >= 0; i -= 1) {
    out.push(monthOf(new Date(now.getFullYear(), now.getMonth() - i, 1)));
  }
  const cur = cycleMonthOf(now);
  if (!out.includes(cur)) out.push(cur);
  return out;
}

/** รอบ (เดือนของรอบเงินเดือน) ที่วันนี้ตกอยู่ — หลังวันตัดรอบนับเป็นรอบของเดือนถัดไป */
function cycleMonthOf(now: Date): string {
  const cut = settings().schedule.payCutDay || 25;
  return now.getDate() > cut
    ? monthOf(new Date(now.getFullYear(), now.getMonth() + 1, 1))
    : monthOf(now);
}

/** รายการเดือนตอนยังอ่านฐานข้อมูลไม่เสร็จ — ว่างจริง ไม่มีรอบไหนปิด */
export function blankPeriods(): Period[] {
  return recentMonths().map((month) =>
    fillPeriod({
      month,
      closed: false,
      closedAt: "",
      closedBy: "",
      reopened: [],
      dayClosed: false,
      dayClosedAt: "",
      dayClosedBy: "",
      dayReopened: [],
      sum: null,
      daySum: null,
    }),
  );
}

type Row = {
  month: string;
  pay_group: PayGroup;
  closed: boolean;
  closed_at: string | null;
  closed_by: string | null;
};

type ReopenRow = {
  month: string;
  pay_group: PayGroup;
  why: string;
  at: string;
  by: string | null;
};

/** uuid ของพนักงาน → รหัสในทะเบียน (E12) ที่หน้าจอใช้แสดงว่าใครปิดรอบ */
const codeOf = (id: string | null) => (id ? personById(id)?.empNo ?? "" : "");

/** วันที่แบบ "yyyy-mm-dd" ของเวลาไทย — หน้าจอโชว์แค่วัน ไม่ถึงนาที */
function dayOf(v: string | null): string {
  if (!v) return "";
  const th = new Date(new Date(v).toLocaleString("en-US", { timeZone: "Asia/Bangkok" }));
  return `${th.getFullYear()}-${pad2(th.getMonth() + 1)}-${pad2(th.getDate())}`;
}

/**
 * รอบเวลาทำงานทั้งหมดที่ให้เลือกได้ พร้อมสถานะปิดจากฐานข้อมูล
 * (ตาราง pay_periods อ่านได้เฉพาะฝ่ายบุคคล — คนอื่นได้รายการเดือนเปล่า ๆ ซึ่งถูกแล้ว)
 */
export async function fetchPeriods(): Promise<Period[]> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return blankPeriods();
  await loadPeople();

  const [rows, reopens] = await Promise.all([
    sb.from("pay_periods").select("month, pay_group, closed, closed_at, closed_by"),
    sb.from("pay_reopens").select("month, pay_group, why, at, by").eq("kind", "period"),
  ]);

  const closedRows = ((rows.data ?? []) as Row[]).filter((r) => r.closed);
  const reopenRows = (reopens.data ?? []) as ReopenRow[];

  /* เดือนที่ให้เลือก = เดือนล่าสุดย้อนหลัง + เดือนที่มีร่องรอยอยู่ในฐานข้อมูลแล้ว
     รอบเก่ากว่านั้นที่ปิดไว้ต้องไม่หายจากรายการ ไม่งั้นดูประวัติไม่ได้ */
  const months = [
    ...new Set([
      ...recentMonths(),
      ...closedRows.map((r) => r.month),
      ...reopenRows.map((r) => r.month),
    ]),
  ].sort();

  const history = (month: string, group: PayGroup): Reopen[] =>
    reopenRows
      .filter((r) => r.month === month && r.pay_group === group)
      .sort((a, b) => a.at.localeCompare(b.at))
      .map((r) => ({ at: dayOf(r.at), by: codeOf(r.by), why: r.why }));

  return months.map((month) => {
    const m = closedRows.find((r) => r.month === month && r.pay_group === "month");
    const d = closedRows.find((r) => r.month === month && r.pay_group === "day");
    return fillPeriod({
      month,
      closed: Boolean(m),
      closedAt: dayOf(m?.closed_at ?? null),
      closedBy: codeOf(m?.closed_by ?? null),
      reopened: history(month, "month"),
      dayClosed: Boolean(d),
      dayClosedAt: dayOf(d?.closed_at ?? null),
      dayClosedBy: codeOf(d?.closed_by ?? null),
      dayReopened: history(month, "day"),
      /* ยอดที่ปิดไว้เป็นของรอบเงินเดือน (payruns) ไม่ใช่ของรอบเวลาทำงาน */
      sum: null,
      daySum: null,
    });
  });
}

/* ─── เขียน ────────────────────────────────────────────────────────── */

export type PeriodDone = { ok: true } | { ok: false; reason: string };

/** ข้อความอธิบายเหตุที่ฐานข้อมูลไม่รับ */
export const PERIOD_REASON: Record<string, string> = {
  no_backend: "ยังไม่ได้ต่อฐานข้อมูล",
  not_hr: "ปิดหรือเปิดรอบได้เฉพาะฝ่ายบุคคล",
  already_closed: "รอบนี้ปิดไปแล้ว",
  not_closed: "รอบนี้ยังไม่ได้ปิด",
  need_reason: "ต้องกรอกเหตุผลเมื่อเปิดรอบใหม่",
  payrun_closed: "รอบเงินเดือนของเดือนนี้ปิดแล้ว ต้องเปิดรอบเงินเดือนก่อน",
  leave_clash: "ยังมีวันลาเต็มวันที่มีตอกบัตรและยังไม่ได้ยืนยัน ตรวจรายการด้านบนก่อนปิดรอบ",
  not_allowed: "ยืนยันได้เฉพาะฝ่ายบุคคล",
  need_why: "ต้องกรอกเหตุผลที่ยืนยัน",
  not_found: "ไม่พบพนักงาน",
  /*
   * not_due เกิดเมื่อกดปิดรอบก่อนพ้นวันตัดรอบ ปุ่มบนหน้าจอกันไว้แล้วก็จริง
   * แต่ถ้าเปิดหน้าค้างข้ามวันหรือนาฬิกาเครื่องเพี้ยน จะกดได้แล้วเจอข้อความ
   * "ทำรายการไม่สำเร็จ ลองใหม่อีกครั้ง" ซึ่งบอกให้ลองใหม่ ทั้งที่ลองกี่ครั้งก็ไม่ผ่าน
   * จนกว่าจะพ้นวันตัดรอบ (รอบที่ 326)
   */
  not_due: "ยังไม่พ้นวันตัดรอบ ปิดรอบได้ตั้งแต่วันถัดจากวันตัดรอบ",
  bad_month: "เดือนที่ส่งมาไม่ถูกรูปแบบ (ต้องเป็น ปปปป-ดด)",
  bad_group: "กลุ่มที่ส่งมาไม่ถูกต้อง ต้องเป็นกลุ่มรายเดือนหรือรายวัน",
};

/** วันที่ลาเต็มวันแต่มีตอกบัตร และยังไม่มีใครยืนยัน — ด่านปิดรอบนับชุดเดียวกันนี้ (รอบที่ 302) */
export type PeriodClash = {
  empNo: string;
  name: string;
  date: string;
  leaveNo: string;
  leaveType: string;
};

export async function fetchLeaveClashes(from: string, to: string): Promise<PeriodClash[]> {
  const sb = supabase();
  if (!sb) return [];
  const { data, error } = await sb.rpc("leave_clashes", { p_from: from, p_to: to });
  if (error) return [];
  type Row = { emp_no: string; emp_name: string; on_date: string; leave_no: string; leave_type: string };
  return ((data ?? []) as Row[]).map((r) => ({
    empNo: r.emp_no,
    name: r.emp_name,
    date: r.on_date,
    leaveNo: r.leave_no,
    leaveType: r.leave_type,
  }));
}

export async function confirmLeaveClash(empNo: string, date: string, why: string): Promise<PeriodDone> {
  const sb = supabase();
  if (!sb) return { ok: false, reason: "no_backend" };
  const { data, error } = await sb.rpc("leave_clash_confirm", {
    p_emp: empNo,
    p_date: date,
    p_why: why,
  });
  if (error) return { ok: false, reason: error.message };
  const res = (data ?? {}) as { ok?: boolean; reason?: string };
  return res.ok ? { ok: true } : { ok: false, reason: res.reason ?? "unknown" };
}

export async function closePeriodRemote(month: string, group: PayGroup): Promise<PeriodDone> {
  const sb = supabase();
  if (!sb) return { ok: false, reason: "no_backend" };
  const { data, error } = await sb.rpc("close_period", {
    p_month: month,
    p_group: group,
    p_sum: null,
  });
  /* ด่านลาชนตอกบัตรยกเป็น check_violation (รอบที่ 302) */
  if (error) return { ok: false, reason: error.code === "23514" ? "leave_clash" : error.message };
  const res = (data ?? {}) as { ok?: boolean; reason?: string };
  return res.ok ? { ok: true } : { ok: false, reason: res.reason ?? "unknown" };
}

export async function reopenPeriodRemote(
  month: string,
  group: PayGroup,
  why: string,
): Promise<PeriodDone> {
  const sb = supabase();
  if (!sb) return { ok: false, reason: "no_backend" };
  const { data, error } = await sb.rpc("reopen_period", {
    p_month: month,
    p_group: group,
    p_why: why,
  });
  if (error) return { ok: false, reason: error.message };
  const res = (data ?? {}) as { ok?: boolean; reason?: string };
  return res.ok ? { ok: true } : { ok: false, reason: res.reason ?? "unknown" };
}
