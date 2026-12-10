"use client";

import { signedIn, supabase } from "./client";
import { codeById, loadPeople, myId, roleById } from "./people";
import type { PunchRecord, PunchType } from "../attendance";
import type { PunchGeo } from "../work-area";
import { ROLES, type Role } from "../role";

/*
 * การตอกบัตรจากฐานข้อมูล — แปลงไปเป็นรูปเดียวกับที่หน้าจอใช้อยู่เดิม (PunchRecord)
 *
 * ทำแบบนี้เพื่อให้ทุกหน้าที่อ่านการตอกบัตร (หน้าแรก ตารางเวลา แจ้งเตือน โอที
 * และสะพานฝ่ายบุคคล) ไม่ต้องแก้อะไรเลย เปลี่ยนแค่ "ที่มาของข้อมูล" ชั้นเดียว
 *
 * กติกาสำคัญ: เวลาที่ตอกมาจากนาฬิกาของฐานข้อมูล ไม่ใช่ของเครื่องผู้ใช้
 * (clock_punch ใช้ clock_timestamp()) เครื่องที่ตั้งเวลาเพี้ยนจึงโกงไม่ได้
 */

/** แถวในตาราง punches เท่าที่หน้าจอต้องใช้ */
type Row = {
  id: string;
  type: PunchType;
  at: string;
  note: string | null;
  lat: number | null;
  lng: number | null;
  acc: number | null;
  geo_status: PunchGeo["status"] | null;
  area_name: string | null;
  dist_m: number | null;
  work_date: string | null;
  by_hr: boolean | null;
  hr_why: string | null;
};

const COLS = "id, type, at, work_date, note, lat, lng, acc, geo_status, area_name, dist_m, by_hr, hr_why";

/** แถวฐานข้อมูล → PunchRecord ที่หน้าจอใช้ */
export function toRecord(row: Row): PunchRecord {
  const geo: PunchGeo | undefined = row.geo_status
    ? {
        status: row.geo_status,
        ...(row.lat !== null ? { lat: row.lat } : {}),
        ...(row.lng !== null ? { lng: row.lng } : {}),
        ...(row.acc !== null ? { acc: row.acc } : {}),
        ...(row.area_name ? { area: row.area_name } : {}),
        ...(row.dist_m !== null ? { dist: row.dist_m } : {}),
      }
    : undefined;
  return {
    id: row.id,
    type: row.type,
    at: new Date(row.at).toISOString(),
    ...(row.work_date ? { workDate: row.work_date } : {}),
    ...(row.by_hr ? { byHr: true, hrWhy: row.hr_why ?? "" } : {}),
    note: row.note ?? "",
    ...(geo ? { geo } : {}),
  };
}

/**
 * การตอกบัตรของคนที่ล็อกอินอยู่
 *
 * ต้องกรองด้วยรหัสพนักงานของตัวเองเสมอ — ห้ามพึ่ง RLS อย่างเดียว
 * เพราะ punches_read ให้ฝ่ายบุคคล (และผู้บริหาร) อ่านของทุกคน
 * ถ้าไม่กรอง หน้าของตัวเองของฝ่ายบุคคลจะเอาการตอกบัตรของคนอื่นมาคิดเป็นของตัวเอง
 * จนปุ่มเข้า-ออกงานสลับข้างและกดไม่ได้ (รายงานปัญหา ATT-P01 · แก้รอบที่ 196)
 */
/*
 * ขนาดหนึ่งหน้าเวลาอ่าน — ฐานข้อมูลตัดให้ไม่เกิน 1000 แถวต่อครั้งเงียบ ๆ (PostgREST max-rows)
 * จึงต้องอ่านทีละหน้าแล้วต่อกันเอง ไม่ใช่สั่ง limit ก้อนใหญ่แล้วคิดว่าได้ครบ (ATT-P32)
 */
const PAGE = 1000;

/** ย้อนหลังที่หน้าจอใช้จริง — หน้าฝ่ายบุคคลเลือกรอบได้ 6 เดือน */
const DAYS_BACK = 220;

function sinceIso(days: number) {
  const d = new Date(Date.now() - days * 86400000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export async function fetchMyPunches(): Promise<PunchRecord[]> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return [];
  await loadPeople();
  const me = myId();
  /* ยังไม่รู้ว่าเราเป็นใคร = ไม่คืนอะไรเลย ดีกว่าคืนของคนอื่น */
  if (!me) return [];

  const out: Row[] = [];
  for (let page = 0; ; page += 1) {
    const { data, error } = await sb
      .from("punches")
      .select(COLS)
      .eq("employee_id", me)
      .gte("work_date", sinceIso(DAYS_BACK))
      /* เรียงจากใหม่สุด — ถ้าถูกตัดเพราะข้อมูลเยอะ ของที่หายต้องเป็นของเก่า ไม่ใช่ของล่าสุด */
      .order("at", { ascending: false })
      .range(page * PAGE, page * PAGE + PAGE - 1);
    if (error || !data) break;
    out.push(...(data as unknown as Row[]));
    if (data.length < PAGE) break;
  }
  /* หน้าจอเดิมอ่านจากเก่าไปใหม่ จึงกลับลำดับคืนก่อนส่งออก */
  return out.reverse().map(toRecord);
}

/**
 * การตอกบัตรของทุกคนที่มีสิทธิ์เห็น — ฝ่ายบุคคลเห็นทุกคน คนอื่นเห็นแต่ของตัวเอง
 * (RLS punches_read คัดให้) แล้วหั่นเข้ารูป Record<Role, …> ที่สะพานฝ่ายบุคคลใช้อยู่
 *
 * ใครยังไม่ผูกบทบาท (พนักงานที่ไม่มีบัญชีเข้าระบบ) ก็ตกไป — เวลาทำงานของคนกลุ่มนั้น
 * ยังมาจากทะเบียนของฝ่ายบุคคลเหมือนเดิม
 */
export async function fetchAllPunches(): Promise<{
  byRole: Record<Role, PunchRecord[]>;
  /** แยกตามตัวคน — ฝ่ายบุคคลต้องเห็นของแต่ละคนจริง ไม่ใช่รวมทั้งบทบาท (ATT-P02) */
  byEmp: Record<string, PunchRecord[]>;
}> {
  const byRole = Object.fromEntries(
    ROLES.map((r) => [r.key, [] as PunchRecord[]]),
  ) as Record<Role, PunchRecord[]>;
  const byEmp: Record<string, PunchRecord[]> = {};

  const sb = supabase();
  if (!sb || !(await signedIn())) return { byRole, byEmp };
  await loadPeople();

  const rows: (Row & { employee_id: string })[] = [];
  for (let page = 0; ; page += 1) {
    const { data, error } = await sb
      .from("punches")
      .select(COLS + ", employee_id")
      .gte("work_date", sinceIso(DAYS_BACK))
      .order("at", { ascending: false })
      .range(page * PAGE, page * PAGE + PAGE - 1);
    if (error || !data) break;
    rows.push(...(data as unknown as (Row & { employee_id: string })[]));
    if (data.length < PAGE) break;
  }

  for (const row of rows.reverse()) {
    const rec = toRecord(row);
    const role = roleById(row.employee_id);
    if (role && byRole[role]) byRole[role].push(rec);
    (byEmp[codeById(row.employee_id)] ??= []).push(rec);
  }
  return { byRole, byEmp };
}

export type PunchResult =
  | { ok: true; record: PunchRecord }
  | { ok: false; reason: string; dist?: number; area?: string; radius?: number; wait?: number };

/** ข้อความอธิบายเหตุที่ฐานข้อมูลไม่รับ — ใช้คำเดียวกับที่หน้าจอใช้อยู่ */
export const PUNCH_REASON: Record<string, string> = {
  no_backend: "ยังไม่ได้ต่อฐานข้อมูล",
  no_account: "บัญชีนี้ยังไม่ผูกกับพนักงาน — แจ้งฝ่ายบุคคล",
  bad_type: "คำสั่งไม่ถูกต้อง",
  already_in: "เข้างานไว้แล้ววันนี้",
  /* อีกแท็บออกงานไปแล้วก็มาทางนี้ — ต้องบอกให้รีเฟรช ไม่ใช่ยืนยันว่ายังไม่เคยเข้างาน (ATT-P18 ข้อ 4) */
  not_in: "ยังไม่ได้เข้างาน หรือออกงานไปแล้วจากอีกแท็บ — รีเฟรชหน้านี้แล้วดูอีกครั้ง",
  already_out: "ออกงานไปแล้ว — รีเฟรชหน้านี้แล้วดูอีกครั้ง",
  /* งานข้ามคืนที่เลย 12 ชม. นับจากเวลาเข้า ฐานข้อมูลไม่รับ ต้องบอกทางออก (ATT-P18 ข้อ 3) */
  too_late: "เลย 12 ชั่วโมงนับจากเวลาเข้างาน ระบบไม่รับการออกงานย้อนหลัง — แจ้งฝ่ายบุคคลเติมเวลาให้",
  no_open_punch_in: "ไม่พบเวลาเข้างานภายใน 16 ชั่วโมงก่อนหน้า — แจ้งฝ่ายบุคคลเติมเวลาให้",
  nogps: "ไม่ได้พิกัด — เปิด GPS แล้วลองใหม่",
  no_area: "ยังไม่ได้ตั้งพื้นที่ทำงาน — แจ้งฝ่ายบุคคล",
  outside: "อยู่นอกพื้นที่ทำงาน",
  weak: "สัญญาณ GPS ไม่แม่น ลองใหม่อีกครั้ง",
  fake_acc: "ค่าความแม่นของพิกัดผิดปกติ — ปิดแอปจำลองตำแหน่งแล้วลองใหม่",
  /* กดเข้า-ออกถี่เกินไป (รอบที่ 248) — ข้อความจริงเติมนาทีที่ต้องรอให้ตอนเรียก */
  too_soon: "เพิ่งตอกบัตรไป รออีกสักครู่แล้วค่อยกดใหม่",
  closed: "รอบเวลานี้ปิดแล้ว",
  /* เวลาเข้างานต้องมาจากนาฬิกาของเซิร์ฟเวอร์ จะเก็บไว้ในเครื่องแล้วส่งทีหลังไม่ได้
     ไม่งั้นเวลาที่บันทึกจะเป็นเวลาที่ผู้ใช้เลือกเอง ซึ่งเป็นเรื่องเงิน */
  offline: "ไม่มีสัญญาณอินเทอร์เน็ต — เวลาตอกบัตรบันทึกที่เซิร์ฟเวอร์เท่านั้น ลองใหม่เมื่อมีเน็ต",
};

/**
 * ตอกบัตรจริงที่ฐานข้อมูล — ฐานข้อมูลตรวจพื้นที่และลำดับเข้า/ออกซ้ำอีกชั้น
 * หน้าจอตรวจมาแล้วก็จริง แต่ของที่ส่งมาจากเบราว์เซอร์เชื่อไม่ได้ ชั้นนี้จึงต้องมี
 */
export async function sendPunch(
  type: PunchType,
  geo: PunchGeo | undefined,
  note: string,
): Promise<PunchResult> {
  const sb = supabase();
  if (!sb) return { ok: false, reason: "no_backend" };

  /* ไม่มีเน็ตก็ไม่ต้องยิงให้เสียเวลา บอกเหตุตรง ๆ ตั้งแต่ต้น */
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return { ok: false, reason: "offline" };
  }

  let data: unknown;
  let error: { message: string } | null = null;
  try {
    const res = await sb.rpc("clock_punch", {
      p_type: type,
      p_lat: geo?.lat ?? null,
      p_lng: geo?.lng ?? null,
      p_acc: geo?.acc ?? null,
      p_note: note ?? "",
    });
    data = res.data;
    error = res.error;
  } catch {
    /* ยิงไม่ถึงเซิร์ฟเวอร์เลย (เน็ตหลุดกลางทาง) — เป็นคนละเรื่องกับฐานข้อมูลปฏิเสธ */
    return { ok: false, reason: "offline" };
  }
  /* ชั้น supabase-js คืน error แบบไม่มีสถานะเมื่อยิงไม่ถึงปลายทาง */
  if (error) {
    const net = /fetch|network|failed to fetch/i.test(error.message);
    return { ok: false, reason: net ? "offline" : error.message };
  }

  const res = (data ?? {}) as {
    ok?: boolean;
    reason?: string;
    punch?: Row;
    dist?: number;
    area?: string;
    radius?: number;
    wait?: number;
  };
  if (!res.ok || !res.punch) {
    return {
      ok: false,
      reason: res.reason ?? "unknown",
      ...(res.dist !== undefined ? { dist: res.dist } : {}),
      ...(res.area !== undefined ? { area: res.area } : {}),
      ...(res.radius !== undefined ? { radius: res.radius } : {}),
      ...(res.wait !== undefined ? { wait: res.wait } : {}),
    };
  }
  return { ok: true, record: toRecord(res.punch) };
}
