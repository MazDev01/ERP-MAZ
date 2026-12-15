"use client";

import { signedIn, supabase } from "./client";

/*
 * รายชื่อเพื่อนร่วมงานสำหรับ "ชวนใครไปด้วย" ในหน้าตั้งนัดของทีมก่อนการขาย (PRS-P02)
 *
 * บัญชี SA/BD อ่านตาราง employees ได้แค่แถวตัวเอง จึงอ่านผ่านฟังก์ชัน invitable_staff()
 * ที่คืนเฉพาะ id ชื่อ และตำแหน่งงานของพนักงานที่ยังทำงานอยู่ (รอบที่ 352)
 */
export type RosterRow = { id: string; name: string; posKey: string };

export async function sbInvitableStaff(): Promise<RosterRow[]> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return [];
  const got = await sb.rpc("invitable_staff");
  if (got.error || !got.data) return [];
  return (got.data as { id: string; name: string; pos_key: string | null }[]).map((r) => ({
    id: r.id,
    name: r.name,
    posKey: r.pos_key ?? "",
  }));
}
