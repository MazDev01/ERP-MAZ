"use client";

import { signedIn, supabase } from "./client";

/*
 * สิทธิ์ยื่นใบของแต่ละบทบาท — อ่านจากตาราง request_rights (รอบที่ 270)
 *
 * ตารางนี้เป็นต้นฉบับชุดเดียวกับที่กติกาแถวของฐานข้อมูลใช้กันการยื่นใบ
 * หน้าจอจึงซ่อนเมนูด้วยข้อมูลชุดเดียวกัน ไม่ใช่รายการที่เขียนค้างไว้ในโค้ดคนละที่
 * ยังไม่ได้ต่อฐานข้อมูล หรือยังไม่ได้คำตอบ ใช้ค่าเริ่มต้นใน request-rights.json ไปก่อน
 */

export type RequestRights = Record<string, Record<string, boolean>>;

export async function fetchRequestRights(): Promise<RequestRights | null> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return null;

  const { data, error } = await sb.from("request_rights").select("kind, role, allowed");
  if (error || !data) return null;

  const out: RequestRights = {};
  for (const r of data as { kind: string; role: string; allowed: boolean }[]) {
    (out[r.kind] ??= {})[r.role] = r.allowed;
  }
  return out;
}
