import { csrfGuard } from "@/lib/csrf";
import { serverSupabase } from "@/lib/supabase/server";
import { LIMITS, rateGate, tooMany } from "@/lib/rate-limit";

/*
 * ฝ่ายบุคคลปลดล็อกบัญชีที่ติดด่านเดารหัส (R4-04)
 *
 * ด่านของรอบ 275 ล็อกบัญชีทั้งใบเมื่อถูกยิงจากหลายที่มา ซึ่งอุดช่องสลับไอพีได้จริง
 * แต่แปลว่าใครก็กดให้บัญชีคนอื่นใช้ไม่ได้ 30 นาที เส้นทางนี้คือทางออกให้เจ้าของบัญชี
 * โดยไม่ต้องลดความเข้มของด่านลง
 *
 * สิทธิ์ตัดสินในฐานข้อมูลทั้งหมด (unlock_account ถาม auth.uid() เอง)
 * ที่นี่ไม่เชื่ออะไรจากหน้าจอ และไม่ใช้กุญแจ service role เลย
 *
 * ปลดเฉพาะชั้นบัญชี ชั้นที่มาของคำขอยังนับต่อ คนที่กำลังยิงอยู่จึงยังถูกกันเหมือนเดิม
 */
export async function POST(request: Request) {
  /* ด่านกันคำขอข้ามเว็บไซต์ (R4-03) — มาก่อนทุกอย่าง */
  const notMine = csrfGuard(request);
  if (notMine) return notMine;

  /* กดรัวไม่ได้ — การปลดล็อกเป็นงานที่ทำทีละคนพร้อมยืนยันตัวตน */
  const quota = await rateGate(request, "account-unlock", LIMITS.account);
  if (!quota.ok) return tooMany(quota.retryAfter);

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return Response.json({ ok: false, reason: "bad_json" }, { status: 400 });
  }

  const username = String(body.username ?? "").trim();
  const reason = String(body.reason ?? "").trim();
  if (!username || !reason) {
    return Response.json({ ok: false, reason: "missing" }, { status: 400 });
  }

  const sb = await serverSupabase();
  if (!sb) return Response.json({ ok: false, reason: "no_backend" }, { status: 503 });

  const { data, error } = await sb.rpc("unlock_account", {
    p_username: username,
    p_reason: reason,
  });
  /* เรียกไม่ผ่านสิทธิ์ของฐานข้อมูล = ไม่ใช่ฝ่ายบุคคล ตอบเหมือนกันทุกกรณี */
  if (error) return Response.json({ ok: false, reason: "not_allowed" }, { status: 403 });

  const result = (data ?? { ok: false, reason: "no_answer" }) as { ok?: boolean; reason?: string };
  if (result.ok !== true) {
    const code = result.reason === "not_hr" || result.reason === "not_self" ? 403 : 400;
    return Response.json(result, { status: code });
  }
  return Response.json(result);
}

/** รายการบัญชีที่ติดล็อกอยู่ตอนนี้ — ฝ่ายบุคคลและผู้บริหารเท่านั้น (ตัดสินในฐานข้อมูล) */
export async function GET() {
  const sb = await serverSupabase();
  if (!sb) return Response.json({ ok: false, reason: "no_backend" }, { status: 503 });

  const { data, error } = await sb.rpc("locked_accounts");
  if (error) return Response.json({ ok: false, reason: "not_allowed" }, { status: 403 });
  return Response.json({ ok: true, rows: data ?? [] }, { headers: { "cache-control": "no-store" } });
}
