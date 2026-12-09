import { csrfGuard } from "@/lib/csrf";
import { resetPassword } from "@/lib/supabase/accounts";
import { LIMITS, rateGate, tooMany } from "@/lib/rate-limit";

/* ฝ่ายบุคคลรีเซ็ตรหัสผ่านให้พนักงาน — บัญชีนั้นต้องตั้งรหัสใหม่ก่อนใช้งานต่อ */
export async function POST(request: Request) {
  /* ด่านกันคำขอข้ามเว็บไซต์ (R4-03) — มาก่อนทุกอย่าง ก่อนแตะฐานข้อมูลด้วยซ้ำ */
  const notMine = csrfGuard(request);
  if (notMine) return notMine;

  /* จำกัดอัตรา (SEC-04) — รีเซ็ตรหัสเป็นงานที่ฝ่ายบุคคลทำทีละคน ไม่ใช่งานยิงรัว
     ด่านสิทธิ์จริงอยู่ใน resetPassword ซึ่งถามฐานข้อมูลด้วยสิทธิ์ของคนเรียก */
  const quota = await rateGate(request, "account-reset", LIMITS.account);
  if (!quota.ok) return tooMany(quota.retryAfter);

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return Response.json({ ok: false, reason: "bad_json" }, { status: 400 });
  }

  const result = await resetPassword({
    employeeId: String(body.employeeId ?? ""),
    tempPassword: String(body.tempPassword ?? ""),
  });

  return Response.json(result, { status: result.ok ? 200 : 400 });
}
