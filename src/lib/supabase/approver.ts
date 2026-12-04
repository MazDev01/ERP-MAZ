"use client";

import { roleLabel, type RequestKind, type Role } from "../role";
import { signedIn, supabase } from "./client";
import { loadPeople, myId, peopleNow } from "./people";

/*
 * ใบที่ยื่นจากหน้านี้ไปถึงใครจริง ๆ (รอบที่ 265)
 *
 * ของเดิมหน้าจอเดาเอง: เอา "บทบาทของบัญชี" ไปเปิดตารางสายอนุมัติในเครื่อง
 * แล้วหยิบ "ชื่อผู้อนุมัติ" ที่พิมพ์ไว้ในตั้งค่าระบบมาแสดง
 * ซึ่งต่างจากที่ฐานข้อมูลใช้จริงสองชั้น
 *   ชั้นแรก  ฐานข้อมูลเลือกสายจาก "ตำแหน่ง" (employees.position / pos_key) ไม่ใช่บทบาทของบัญชี
 *            ริกาเป็นบัญชีบทบาทฝึกงานแต่ตำแหน่งเป็น staff ใบจึงไปถึง GM ไม่ใช่ฝ่ายบุคคล
 *   ชั้นสอง  ชื่อในตั้งค่าระบบเป็นชื่อที่พิมพ์ไว้ตั้งแต่แรก ไม่ได้ตามทะเบียนพนักงาน
 *            ช่องฝ่ายบุคคลยังเป็นชื่อเดิมทั้งที่ฝ่ายบุคคลคนปัจจุบันเป็นอีกคน
 * ผลคือหน้าจอบอกชื่อผู้อนุมัติผิดคน ทั้งที่ใบไปถึงคนที่ถูกต้อง
 *
 * ทางนี้ถามฐานข้อมูลด้วยฟังก์ชันตัวเดียวกับที่ใช้ประทับลงใบ (route_of)
 * แล้วหาชื่อจากทะเบียนพนักงานจริง จึงตรงกันเสมอ
 */

export type RealApprover = { role: Role; name: string; title: string };

export async function fetchApprover(kind: RequestKind): Promise<RealApprover | null> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return null;
  await loadPeople();
  const me = myId();
  if (!me) return null;

  const { data, error } = await sb.rpc("route_of", { p_kind: kind, p_employee: me });
  if (error || typeof data !== "string" || !data) return null;
  const role = data as Role;

  /* ทะเบียนพนักงานเก็บตำแหน่งไว้ในช่อง role อยู่แล้ว (people.ts) จึงเทียบตรง ๆ ได้ */
  const person = peopleNow().find((p) => p.role === role);
  return { role, name: person?.name ?? "", title: roleLabel(role) };
}
