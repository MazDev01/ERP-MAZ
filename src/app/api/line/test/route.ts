import { csrfGuard } from "@/lib/csrf";
import { lineReady, lineSay } from "@/lib/line/send";
import { serverSupabase } from "@/lib/supabase/server";

/*
 * ส่งข้อความทดสอบเข้ากลุ่ม LINE (รอบที่ 262)
 *
 * มีไว้เพื่อให้ผู้ดูแลพิสูจน์ได้ว่ากุญแจถูก บอทอยู่ในกลุ่มจริง และข้อความเข้าถึงกลุ่ม
 * โดยไม่ต้องรอให้มีใบจริงหรืองานเลยกำหนด — แบบเดียวกับปุ่มส่งแจ้งเตือนทดสอบของ push
 *
 * เฉพาะฝ่ายบุคคลกับผู้บริหาร เพราะข้อความนี้ไปโผล่ในกลุ่มที่ทุกคนเห็น
 */
export const runtime = "nodejs";

export async function POST(request: Request) {
  /* ด่านกันคำขอข้ามเว็บไซต์ (R4-03) — ต้องมาก่อนทุกอย่าง ก่อนแตะฐานข้อมูลด้วยซ้ำ */
  const notMine = csrfGuard(request);
  if (notMine) return notMine;

  const sb = await serverSupabase();
  if (!sb) return Response.json({ ok: false, reason: "no_backend" }, { status: 500 });
  const { data: user } = await sb.auth.getUser();
  if (!user.user) return Response.json({ ok: false, reason: "no_session" }, { status: 401 });

  const [hr, ceo] = await Promise.all([sb.rpc("has_role", { r: "hr" }), sb.rpc("has_role", { r: "ceo" })]);
  if (!(hr.data || ceo.data)) {
    return Response.json({ ok: false, reason: "not_allowed" }, { status: 403 });
  }
  if (!lineReady()) return Response.json({ ok: false, reason: "no_token" }, { status: 400 });

  const now = new Date().toLocaleString("th-TH", { timeZone: "Asia/Bangkok" });
  const res = await lineSay(`ทดสอบการแจ้งเตือนของ ERP MAZ\nส่งเมื่อ ${now}`);
  return Response.json(res, { status: res.ok ? 200 : 400 });
}
