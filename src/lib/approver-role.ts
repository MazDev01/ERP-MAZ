/*
 * แผนที่ "คีย์ผู้อนุมัติ → บทบาทที่ล็อกอินเข้ามาอนุมัติ"
 *
 * อยู่แยกไฟล์เพราะทั้ง role.ts (หน้าจอ) และ system-settings.ts (ตอนบันทึกลงฐานข้อมูล)
 * ต้องใช้ตัวเดียวกัน ถ้าปล่อยให้ที่ใดที่หนึ่งถือสำเนาของตัวเอง สายอนุมัติบนหน้าจอ
 * กับสายที่ฐานข้อมูลใช้ตัดสินจะหลุดจากกันเงียบ ๆ (เจอจริง 30 พ.ย. 2569 — ชั้นทับ
 * รายตำแหน่งถูกบันทึกลงค่าตั้งค่า แต่ตาราง approval_routes_pos ยังว่าง ใบที่ยื่น
 * จึงถูกประทับผู้อนุมัติคนละคนกับที่หน้าจอเชื่อ และไม่มีใครตัดสินใบนั้นได้)
 */

import type { Role } from "./role";

/** ผู้อนุมัติที่เลือกได้ในหน้าตั้งค่าของผู้ดูแลระบบ */
export type ApproverKey = "pm" | "acc" | "hr" | "gm" | "exec";

/** บทบาทที่ล็อกอินเข้ามาอนุมัติของแต่ละสาย — null = ยังไม่มีบทบาทให้ล็อกอิน */
export const APPROVER_ROLE: Record<ApproverKey, Role | null> = {
  pm: "pm",
  acc: "acc",
  hr: "hr",
  gm: "gm",
  exec: "ceo",
};

/**
 * บทบาทผู้อนุมัติ → คีย์ที่หน้าจอใช้ (ตรงข้ามกับ APPROVER_ROLE)
 * ใช้ตอนโหลดสายอนุมัติกลับจากฐานข้อมูล ซึ่งเก็บเป็นบทบาท ไม่ใช่คีย์ (ADM-P03)
 */
export const APPROVER_KEY_OF: Record<string, ApproverKey> = Object.fromEntries(
  (Object.entries(APPROVER_ROLE) as [ApproverKey, Role | null][])
    .filter(([, role]) => role !== null)
    .map(([key, role]) => [role as string, key]),
) as Record<string, ApproverKey>;

/** ชั้นทับรายตำแหน่งที่ตั้งไว้ → แถวที่ฐานข้อมูลเก็บ (approval_routes_pos) */
export function posRouteRowsOf(
  posRoute: Record<string, { leave?: string; ot?: string; expense?: string }>,
): { kind: "leave" | "ot" | "expense"; posKey: string; approver: string }[] {
  const rows: { kind: "leave" | "ot" | "expense"; posKey: string; approver: string }[] = [];
  for (const [posKey, byKind] of Object.entries(posRoute)) {
    for (const kind of ["leave", "ot", "expense"] as const) {
      const key = byKind?.[kind];
      const approver = key && key in APPROVER_ROLE ? APPROVER_ROLE[key as ApproverKey] : "";
      if (approver) rows.push({ kind, posKey, approver });
    }
  }
  return rows;
}
