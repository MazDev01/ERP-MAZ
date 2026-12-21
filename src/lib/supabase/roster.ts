"use client";

import { signedIn, supabase } from "./client";

/*
 * รายชื่อเพื่อนร่วมงานจากทะเบียนจริง — ใช้ทั้ง "ชวนใครไปด้วย" ของทีมก่อนการขาย (PRS-P02)
 * และรายชื่อมอบงาน/โอนโปรเจค/ตั้งผู้ตรวจ/แปลงรหัสเป็นชื่อฝั่ง PM (PRJ-P01/P02/P36)
 *
 * บัญชี PM/พนักงาน/SA/BD อ่านตาราง employees ได้แค่แถวตัวเอง จึงอ่านผ่านฟังก์ชัน
 * invitable_staff() ที่คืนเฉพาะ รหัสพนักงาน ชื่อ ชื่อเล่น และตำแหน่งงานของพนักงานที่ยังทำงานอยู่
 * (รอบ 352 คืน id/ชื่อ/ตำแหน่ง · รอบ 417 เพิ่ม emp_no และ nick)
 */
export type RosterRow = { id: string; empNo: string; name: string; nick: string; posKey: string };

export async function sbInvitableStaff(): Promise<RosterRow[]> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return [];
  const got = await sb.rpc("invitable_staff");
  if (got.error || !got.data) return [];
  return (
    got.data as {
      id: string;
      emp_no: string | null;
      name: string;
      nick: string | null;
      pos_key: string | null;
    }[]
  ).map((r) => ({
    id: r.id,
    empNo: r.emp_no ?? r.id,
    name: r.name,
    nick: r.nick ?? "",
    posKey: r.pos_key ?? "",
  }));
}
