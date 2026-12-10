import "server-only";

import { serverSupabase } from "@/lib/supabase/server";

/*
 * ใครใช้กุญแจ Google Drive ของบริษัทได้ (รอบที่ 305 · #48)
 *
 * ของเดิมสองเส้นทางเช็คแค่ว่า "ล็อกอินอยู่" บัญชีใดก็ได้ (รวมคนที่สมัครเอง)
 * จึงสั่งเปิดไฟล์ของบริษัทให้ใครมีลิงก์ก็อ่านได้
 *
 * ไฟล์บน Drive คือเอกสารของโปรเจค จึงใช้สิทธิ์เดียวกับการเขียน project_docs (can_edit_pm)
 * ถามฐานข้อมูลด้วยสิทธิ์ของคนเรียกเอง บัญชีที่ถูกระงับหรือพ้นสภาพตกด่านนี้ด้วย
 */
export async function driveCaller(): Promise<{ ok: true; userId: string } | { ok: false; res: Response }> {
  const deny = (reason: string, status: number) => ({
    ok: false as const,
    res: Response.json({ ok: false, reason }, { status }),
  });
  const sb = await serverSupabase();
  const me = sb ? (await sb.auth.getUser()).data.user : null;
  if (!sb || !me) return deny("no_account", 401);
  const { data } = await sb.rpc("can_edit_pm");
  if (data !== true) return deny("denied", 403);
  return { ok: true, userId: me.id };
}
