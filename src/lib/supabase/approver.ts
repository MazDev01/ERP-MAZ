"use client";

import { roleLabel, type RequestKind, type Role } from "../role";
import { signedIn, supabase } from "./client";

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

/** คำอธิบาย own_filing — ใบลา โอที และเบิกใช้ข้อความเดียวกัน (#36) */
export const OWN_FILING_REASON = "คุณเป็นคนยื่นใบนี้แทน จึงตัดสินเองไม่ได้ — ต้องให้ผู้อนุมัติคนอื่น";

export type RealApprover = { role: Role; name: string; title: string };

export async function fetchApprover(
  kind: RequestKind,
  month?: string,
  kinds?: string[],
): Promise<RealApprover | null> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return null;

  /*
   * ถามชื่อจากฐานข้อมูล ไม่ใช่จากทะเบียนในเครื่อง
   * พนักงานทั่วไปอ่านทะเบียนได้เฉพาะแถวของตัวเอง หาชื่อผู้อนุมัติเองไม่ได้
   * (เจอตอนทดลองใช้งาน 4 ธ.ค. 2569 — หน้าของริกายังขึ้นชื่อเดิมที่ผิด)
   */
  /*
   * ใบเบิกส่งเดือนไปด้วย — ประเภทค่าใช้จ่ายในใบเปลี่ยนผู้อนุมัติได้
   * ค่าใช้จ่ายอื่นปนแถวเดียว ทั้งใบขึ้นผู้บริหาร ไม่ใช่ผู้จัดการทั่วไป (รอบที่ 268)
   *
   * ใบที่ยังเป็นร่างเก็บอยู่ในเครื่อง ยังไม่ลงฐานข้อมูล จึงต้องส่งประเภทที่กำลังกรอกไปด้วย
   * ไม่อย่างนั้นฐานข้อมูลเห็นใบเปล่าและตอบผิดคน (รอบที่ 269)
   */
  const args: Record<string, unknown> = { p_kind: kind };
  if (month) args.p_month = month;
  if (kinds) args.p_kinds = kinds;
  const { data, error } = await sb.rpc("my_approver", args);
  if (error) return null;
  const r = (data ?? {}) as { ok?: boolean; role?: string; name?: string };
  if (!r.ok || !r.role) return null;
  const role = r.role as Role;
  return { role, name: r.name ?? "", title: roleLabel(role) };
}
