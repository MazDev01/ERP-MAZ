import { csrfGuard } from "@/lib/csrf";
import type { PushPayload } from "@/lib/push-scenarios";
import { pushToMe } from "@/lib/supabase/push";

/*
 * ส่งแจ้งเตือนเข้าเครื่องของตัวเอง
 *
 * ตอนนี้รับเฉพาะ "ส่งถึงตัวเอง" เพราะยังไม่มีกติกาว่าใครมีสิทธิ์ยิงเข้าเครื่องคนอื่น
 * เรื่องที่ระบบส่งให้คนอื่น (มีใบรออนุมัติ · ใบถูกอนุมัติ) จะเรียก pushToEmployees
 * จากฝั่งเซิร์ฟเวอร์ตรง ๆ ไม่ผ่านทางนี้
 */
import { serverSupabase } from "@/lib/supabase/server";
import { LIMITS, clientIp, rateGate, rateHit, tooMany } from "@/lib/rate-limit";

/*
 * ทางนี้ต้องมี session เสมอ — ยังไม่ล็อกอินก็ไม่มีเครื่องของตัวเองให้ส่งถึง
 * ถ้าไม่กั้นตั้งแต่ต้น คนนอกยิงเข้ามารัว ๆ ได้ แล้วเซิร์ฟเวอร์เสียเวลาไปค้นฐานข้อมูลทุกครั้ง
 */
async function signedIn() {
  const sb = await serverSupabase();
  if (!sb) return null;
  const { data } = await sb.auth.getUser();
  return data.user?.id ?? null;
}

export async function POST(request: Request) {
  /* ด่านกันคำขอข้ามเว็บไซต์ (R4-03) — ต้องมาก่อนทุกอย่าง ก่อนแตะฐานข้อมูลด้วยซ้ำ */
  const notMine = csrfGuard(request);
  if (notMine) return notMine;

  /*
   * ด่านชั้นที่มาของคำขอ มาก่อนด่านล็อกอิน (R3-04)
   * คำอธิบายข้างบนบอกว่ากั้นตั้งแต่ต้น แต่เดิมกั้นด้วย session
   * ซึ่งเองก็ต้องถามฐานข้อมูลหนึ่งรอบ จึงยังเป็นช่องให้ยิงรัวได้ฟรี
   */
  const byIp = await rateHit("push-send-ip", clientIp(request), LIMITS.pushSend.limit, LIMITS.pushSend.window);
  if (!byIp.ok) return tooMany(byIp.retryAfter);

  const who = await signedIn();
  if (!who) {
    return Response.json({ ok: false, reason: "no_session" }, { status: 401 });
  }

  /* ชั้นบัญชี (SEC-04) — ทุกครั้งที่เรียกคือยิงข้อความเข้ามือถือคนอื่น
     ไม่จำกัดคือเปิดช่องให้คนในสร้างเสียงรบกวนทั้งบริษัทได้ */
  const quota = await rateGate(request, "push-send", LIMITS.pushSend, who);
  if (!quota.ok) return tooMany(quota.retryAfter);

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return Response.json({ ok: false, reason: "bad_json" }, { status: 400 });
  }

  const p = (body.payload ?? {}) as Partial<PushPayload>;
  if (!p.title) return Response.json({ ok: false, reason: "no_title" }, { status: 400 });

  const result = await pushToMe({
    id: p.id ?? crypto.randomUUID(),
    title: p.title,
    body: p.body ?? "",
    url: p.url ?? "/",
    tag: p.tag ?? "maz-test",
    level: p.level ?? "info",
    event: p.event,
    vibrate: p.vibrate,
    requireInteraction: p.requireInteraction,
    renotify: p.renotify,
    silent: p.silent,
    badgeCount: p.badgeCount,
  });
  return Response.json(result, { status: result.ok ? 200 : 400 });
}
