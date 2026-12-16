import { createHash, timingSafeEqual } from "node:crypto";

import { notifyDoc } from "@/lib/supabase/push";
import { notifyPunchDue } from "@/lib/supabase/push-punch";
import { notifyTaskDue } from "@/lib/supabase/line-tasks";
import { notifyHolidayYear } from "@/lib/supabase/push-holiday";
import { notifyOtSelfieDue } from "@/lib/supabase/push-ot-selfie";

/*
 * ฐานข้อมูลเรียกเข้ามาเองเมื่อสถานะใบเปลี่ยน (ทริกเกอร์ notify_push_hook)
 *
 * คำขอทางนี้ไม่มี session ของใคร จึงต้องพิสูจน์ตัวด้วยกุญแจลับที่ตั้งไว้สองฝั่ง
 * กุญแจไม่ตรง = ตอบ 401 เฉย ๆ ไม่บอกว่าผิดตรงไหน
 */
/*
 * เทียบแบบเวลาคงที่ (รอบที่ 305) — !== หยุดที่ตัวแรกที่ต่าง เวลาตอบจึงบอกได้ว่าเดาถูกกี่ตัว
 * ย่อเป็นลายนิ้วมือก่อน ความยาวจะได้เท่ากันเสมอและไม่บอกความยาวของกุญแจ
 */
function sameSecret(got: string, want: string) {
  const digest = (v: string) => createHash("sha256").update(v).digest();
  return timingSafeEqual(digest(got), digest(want));
}

export async function POST(request: Request) {
  const secret = process.env.PUSH_HOOK_SECRET ?? "";
  if (!secret || !sameSecret(request.headers.get("x-maz-hook") ?? "", secret)) {
    return Response.json({ ok: false, reason: "no_right" }, { status: 401 });
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return Response.json({ ok: false, reason: "bad_json" }, { status: 400 });
  }

  const kind = String(body.kind ?? "");
  /* นาฬิกาเตือนลงเวลา — ฐานข้อมูลยิงมาเมื่อมีคนถึงคิว ไม่มีเลขใบ (รอบที่ 211) */
  if (kind === "punch_tick") {
    const tick = await notifyPunchDue();
    return Response.json(tick, { status: tick.ok ? 200 : 400 });
  }
  /* งานเลยกำหนด — ฐานข้อมูลปลุกวันละครั้งตอนเช้า เตือนเข้ากลุ่ม LINE (รอบที่ 263) */
  if (kind === "task_due") {
    const due = await notifyTaskDue();
    return Response.json(due, { status: due.ok ? 200 : 400 });
  }
  /* สุ่มเตือนถ่ายเซลฟี่โอที — ฐานข้อมูลยิงมาเมื่อมีคนถึงคิวสุ่ม (รอบที่ 353) */
  if (kind === "ot_selfie_tick") {
    const sel = await notifyOtSelfieDue();
    return Response.json(sel, { status: sel.ok ? 200 : 400 });
  }
  /* วันหยุดปีหน้ายังไม่ได้ลง — ฐานข้อมูลปลุกวันละครั้งตั้งแต่ 1 ธ.ค. (รอบที่ 300) */
  if (kind === "holiday_year") {
    const hol = await notifyHolidayYear();
    return Response.json(hol, { status: hol.ok ? 200 : 400 });
  }
  if (kind !== "leave" && kind !== "ot" && kind !== "expense") {
    return Response.json({ ok: false, reason: "bad_kind" }, { status: 400 });
  }

  const result = await notifyDoc(kind, String(body.id ?? ""), true);
  return Response.json(result, { status: result.ok ? 200 : 400 });
}
