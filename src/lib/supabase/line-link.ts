"use client";

import { signedIn, supabase } from "./client";

/*
 * ผูกบัญชี LINE ของตัวเองกับบอทของบริษัท (รอบที่ 262)
 *
 * ทำไมต้องมีรหัส — บอทรู้แค่ว่า "LINE คนนี้ทักมา" แต่ไม่รู้ว่าเป็นใครในระบบ
 * ถ้าให้พิมพ์ชื่อหรือรหัสพนักงานเอง ใครก็อ้างเป็นคนอื่นได้ จึงให้ระบบออกรหัส
 * ให้เจ้าตัวตอนล็อกอินอยู่ ใช้ได้ครั้งเดียวและหมดอายุใน 10 นาที
 *
 * ผูกไว้เพื่ออย่างเดียว คือให้ระบบแท็กถูกคนตอนงานเลยกำหนดในกลุ่ม LINE
 * ช่อง "ID LINE" ในหน้าข้อมูลส่วนตัวเป็นคนละอย่าง ใช้เป็นข้อมูลติดต่อเท่านั้น
 */

export type LineLinkState = { linked: boolean; at?: string };

/** ผูกไว้แล้วหรือยัง — อ่านของตัวเองเท่านั้น (RLS กันของคนอื่นไว้) */
export async function fetchLineLink(): Promise<LineLinkState> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return { linked: false };
  const { data } = await sb.from("line_users").select("linked_at").maybeSingle();
  const row = data as { linked_at: string } | null;
  return row ? { linked: true, at: row.linked_at } : { linked: false };
}

export type LineCode = { ok: true; code: string; minutes: number } | { ok: false; message: string };

const SAY: Record<string, string> = {
  no_account: "บัญชีนี้ยังไม่ผูกกับทะเบียนพนักงาน — แจ้งฝ่ายบุคคล",
  already_linked: "ผูกบัญชี LINE ไว้แล้ว",
};

/** ขอรหัส 6 หลักสำหรับส่งให้บอท */
export async function askLineCode(): Promise<LineCode> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return { ok: false, message: "ยังไม่ได้เข้าสู่ระบบ" };
  const { data, error } = await sb.rpc("line_link_code");
  if (error) return { ok: false, message: error.message };
  const r = (data ?? {}) as { ok?: boolean; reason?: string; code?: string; minutes?: number };
  if (!r.ok) return { ok: false, message: SAY[r.reason ?? ""] ?? "ขอรหัสไม่สำเร็จ" };
  return { ok: true, code: String(r.code), minutes: Number(r.minutes ?? 10) };
}
