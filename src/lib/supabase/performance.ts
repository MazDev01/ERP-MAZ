"use client";

import { signedIn, supabase } from "./client";

/*
 * ตัวเลขประสิทธิภาพพนักงาน (รอบที่ 136)
 *
 * อ่านเป็น "ยอดรวมรายคน" ผ่านฟังก์ชันของฐานข้อมูลเท่านั้น
 * เพราะผู้จัดการทั่วไปไม่มีสิทธิ์อ่านตารางตอกบัตรหรือใบงานรายใบของคนอื่น
 * ฟังก์ชันทั้งสองกันสิทธิ์ด้วย can_see_perf() — บทบาทอื่นเรียกได้แต่ได้ศูนย์แถว
 */

/** การเข้างานรายคนในช่วง — days = วันที่มาทำงานจริง */
export type PerfAtt = { empNo: string; days: number; onTime: number; late: number; avgIn: number | null };

/** งานรายคนในช่วง — นับจากใบงานที่ครบกำหนดในช่วงนั้น */
export type PerfTask = { empNo: string; total: number; doneOn: number; doneLate: number; waiting: number; overdue: number };

type AttRow = { emp_no: string; days: number; on_time: number; late: number; avg_in: string | number | null };
type TaskRow = { emp_no: string; total: number; done_on: number; done_late: number; waiting: number; overdue: number };

/*
 * จำคำตอบของช่วงเดิมไว้สั้น ๆ (รอบที่ 243)
 *
 * ของเดิมหน้าประสิทธิภาพยิง perf_attendance ซ้ำสองถึงสามครั้งด้วยช่วงวันเดียวกัน
 * (หน้าวาดใหม่ตอนค่าตั้งค่าโหลดเสร็จ) ครั้งละ ~2 วินาทีที่ฐานข้อมูล
 * จอจึงว่างอยู่นานทั้งที่คำตอบแรกมาถึงแล้ว · จำคำขอที่ยังค้างไว้ด้วย
 * คำขอที่ซ้อนกันจึงใช้คำตอบเดียวกัน ไม่ไปกวนฐานข้อมูลซ้ำ
 */
const TTL_MS = 60_000;
const cache = new Map<string, { at: number; value: Promise<unknown> }>();

function cached<T>(key: string, run: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value as Promise<T>;
  const value = run().catch((e) => {
    /* อ่านไม่สำเร็จไม่ต้องจำ ครั้งหน้าจะได้ลองใหม่ */
    cache.delete(key);
    throw e;
  });
  cache.set(key, { at: Date.now(), value: value as Promise<unknown> });
  return value;
}

/** ล้างของที่จำไว้ — ใช้เมื่อข้อมูลต้นทางเปลี่ยน (แก้เวลาทำงาน ปิดงาน) */
export function forgetPerf() {
  cache.clear();
}

export function fetchPerfAttendance(from: string, to: string): Promise<PerfAtt[]> {
  return cached(`att|${from}|${to}`, () => readPerfAttendance(from, to));
}

async function readPerfAttendance(from: string, to: string): Promise<PerfAtt[]> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return [];
  const got = await sb.rpc("perf_attendance", { p_from: from, p_to: to });
  if (got.error) return [];
  return ((got.data ?? []) as unknown as AttRow[]).map((r) => ({
    empNo: r.emp_no,
    days: Number(r.days),
    onTime: Number(r.on_time),
    late: Number(r.late),
    avgIn: r.avg_in == null ? null : Number(r.avg_in),
  }));
}

export function fetchPerfTasks(from: string, to: string): Promise<PerfTask[]> {
  return cached(`task|${from}|${to}`, () => readPerfTasks(from, to));
}

async function readPerfTasks(from: string, to: string): Promise<PerfTask[]> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return [];
  const got = await sb.rpc("perf_tasks", { p_from: from, p_to: to });
  if (got.error) return [];
  return ((got.data ?? []) as unknown as TaskRow[]).map((r) => ({
    empNo: r.emp_no,
    total: Number(r.total),
    doneOn: Number(r.done_on),
    doneLate: Number(r.done_late),
    waiting: Number(r.waiting),
    overdue: Number(r.overdue),
  }));
}
