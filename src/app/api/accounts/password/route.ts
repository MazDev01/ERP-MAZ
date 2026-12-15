import { csrfGuard } from "@/lib/csrf";
import { callerAuthId, setOwnPassword } from "@/lib/supabase/accounts";
import { LIMITS, rateGate, tooMany } from "@/lib/rate-limit";

/* เจ้าตัวตั้งรหัสใหม่ — ครั้งแรกที่เข้าระบบ หรือเปลี่ยนเองภายหลัง */
export async function POST(request: Request) {
  /* ด่านกันคำขอข้ามเว็บไซต์ (R4-03) — มาก่อนทุกอย่าง ก่อนแตะฐานข้อมูลด้วยซ้ำ */
  const notMine = csrfGuard(request);
  if (notMine) return notMine;

  /*
   * จำกัดอัตรา (SEC-04 · SEC-05)
   *
   * ทางนี้รับ "รหัสเดิม" มาตรวจก่อนยอมให้ตั้งรหัสใหม่
   * จึงเป็นช่องเดารหัสอีกช่องหนึ่งที่ไม่ผ่านด่านของ /api/login เลย
   * ถ้าไม่จำกัด คนที่ยืมเครื่องที่เปิด session ไว้จะเดารหัสเดิมได้ไม่จำกัดครั้ง
   */
  const quota = await rateGate(request, "account-pass", LIMITS.account, await callerAuthId());
  if (!quota.ok) return tooMany(quota.retryAfter);

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return Response.json({ ok: false, reason: "bad_json" }, { status: 400 });
  }

  const result = await setOwnPassword(String(body.password ?? ""), String(body.current ?? ""));
  return Response.json(result, { status: result.ok ? 200 : 400 });
}
