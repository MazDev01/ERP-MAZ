import { csrfGuard } from "@/lib/csrf";
import { dropDevice, knowsDevice, saveDevice } from "@/lib/supabase/push";
import { LIMITS, rateGate, tooMany } from "@/lib/rate-limit";

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  try {
    return (await request.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** เซิร์ฟเวอร์ยังจำเครื่องนี้ได้ไหม — หน้าจอใช้ตรวจก่อนบอกผู้ใช้ว่าเปิดอยู่ */
export async function GET(request: Request) {
  /*
   * จำกัดอัตรา (SEC-04)
   *
   * ทางนี้ตอบว่า "เซิร์ฟเวอร์รู้จักเครื่องนี้ไหม" จากค่าที่ส่งมาในคำขอ
   * เปิดให้ถามไม่จำกัดคือเปิดให้ไล่เดาว่าเครื่องไหนลงทะเบียนรับแจ้งเตือนไว้
   */
  const quota = await rateGate(request, "push-device", LIMITS.pushDevice);
  if (!quota.ok) return tooMany(quota.retryAfter);

  const endpoint = new URL(request.url).searchParams.get("endpoint") ?? "";
  return Response.json({ ok: true, known: await knowsDevice(endpoint) });
}

/** เครื่องนี้ขอรับแจ้งเตือน — บันทึกในชื่อเจ้าของ session (RLS กันแอบลงในชื่อคนอื่น) */
export async function POST(request: Request) {
  /* ด่านกันคำขอข้ามเว็บไซต์ (R4-03) — มาก่อนทุกอย่าง ก่อนแตะฐานข้อมูลด้วยซ้ำ */
  const notMine = csrfGuard(request);
  if (notMine) return notMine;

  const quota = await rateGate(request, "push-device", LIMITS.pushDevice);
  if (!quota.ok) return tooMany(quota.retryAfter);

  const body = await readBody(request);
  if (!body) return Response.json({ ok: false, reason: "bad_json" }, { status: 400 });
  const result = await saveDevice(
    (body.subscription ?? {}) as { endpoint?: string; keys?: { p256dh?: string; auth?: string } },
    String(body.label ?? body.platform ?? ""),
  );
  return Response.json(result, { status: result.ok ? 200 : 400 });
}

/** เลิกรับแจ้งเตือนบนเครื่องนี้ */
export async function DELETE(request: Request) {
  /* ด่านกันคำขอข้ามเว็บไซต์ (R4-03) — มาก่อนทุกอย่าง ก่อนแตะฐานข้อมูลด้วยซ้ำ */
  const notMine = csrfGuard(request);
  if (notMine) return notMine;

  const body = await readBody(request);
  if (!body) return Response.json({ ok: false, reason: "bad_json" }, { status: 400 });
  const result = await dropDevice(String(body.endpoint ?? ""));
  return Response.json(result, { status: result.ok ? 200 : 400 });
}
