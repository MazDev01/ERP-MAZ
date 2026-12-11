import crypto from "node:crypto";

import { lineReady, lineReply } from "@/lib/line/send";
import { LIMITS, rateHit } from "@/lib/rate-limit";
import { adminSupabase } from "@/lib/supabase/server";

/*
 * LINE ยิงเหตุการณ์เข้ามาทางนี้ (รอบที่ 261)
 *
 * รับสามเรื่องเท่านั้น
 *   บอทถูกเชิญเข้ากลุ่ม  → เก็บเลขกลุ่มไว้ใช้ส่งแจ้งเตือน ไม่ต้องให้คนไปหาเลขเอง
 *   บอทถูกเตะออกจากกลุ่ม → เลิกส่งเข้ากลุ่มนั้น
 *   มีคนทักบอทแบบส่วนตัว → ถ้าพิมพ์รหัสยืนยันมา ผูกบัญชีให้ ไม่งั้นบอกวิธี
 *
 * คำขอทางนี้มาจากอินเทอร์เน็ต ใครก็ยิงได้ จึงต้องพิสูจน์ลายเซ็นก่อนเสมอ
 * ลายเซ็นคือ HMAC-SHA256 ของเนื้อคำขอดิบด้วย channel secret แล้วเข้ารหัส base64
 * ต้องอ่านเนื้อดิบ (ไม่ใช่ JSON ที่แปลงแล้ว) ไม่งั้นลายเซ็นไม่มีทางตรง
 */

/* ใช้ crypto ของ Node และอ่านเนื้อคำขอดิบ จึงต้องเป็น runtime แบบ nodejs */
export const runtime = "nodejs";

type LineEvent = {
  type?: string;
  replyToken?: string;
  source?: { type?: string; groupId?: string; roomId?: string; userId?: string };
  message?: { type?: string; text?: string };
};

function signedByLine(raw: string, signature: string | null) {
  const secret = process.env.LINE_CHANNEL_SECRET ?? "";
  if (!secret || !signature) return false;
  const want = crypto.createHmac("sha256", secret).update(raw).digest("base64");
  const a = Buffer.from(want);
  const b = Buffer.from(signature);
  /* เทียบแบบเวลาคงที่ ไม่ให้เดาทีละตัวอักษรจากเวลาที่ตอบกลับ */
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const HOW_TO =
  "สวัสดีครับ นี่คือบอทแจ้งเตือนของ MAZ\n" +
  "ถ้าต้องการให้ระบบแท็กคุณตอนงานเลยกำหนด ให้เปิดหน้าโปรไฟล์ในระบบ " +
  "กด “ผูกบัญชี LINE” แล้วส่งรหัส 6 หลักที่ได้มาที่นี่";

/** ผูกบัญชีจากรหัสที่พนักงานขอมาจากหน้าโปรไฟล์ */
async function linkByCode(code: string, lineUserId: string) {
  const sb = adminSupabase();
  if (!sb) return "ระบบยังต่อฐานข้อมูลไม่ได้ ลองใหม่อีกครั้งภายหลัง";

  /* นับก่อนค้นรหัส (รอบที่ 305) — ของเดิมส่งรหัสมาเดาได้ไม่จำกัดครั้งภายในอายุของรหัส
     ชั้นรวมนับเฉพาะคำขอที่ผ่านชั้นรายบัญชี คนเดียวยิงรัวจึงกินโควตารวมได้ไม่เกินห้าครั้ง */
  const mine = await rateHit("line-link", lineUserId, LIMITS.lineLink.limit, LIMITS.lineLink.window);
  const all = mine.ok
    ? await rateHit("line-link-all", "*", LIMITS.lineLinkAll.limit, LIMITS.lineLinkAll.window)
    : mine;
  if (!all.ok) return "ลองหลายครั้งเกินไป รอสักสิบนาทีแล้วขอรหัสใหม่จากหน้าโปรไฟล์";

  const { data } = await sb
    .from("line_link_codes")
    .select("code, employee_id, expires_at, used_at")
    .eq("code", code)
    .maybeSingle();
  const row = data as { employee_id: string; expires_at: string; used_at: string | null } | null;
  if (!row) return "รหัสนี้ใช้ไม่ได้ ขอรหัสใหม่จากหน้าโปรไฟล์ในระบบ";
  if (row.used_at) return "รหัสนี้ถูกใช้ไปแล้ว ขอรหัสใหม่จากหน้าโปรไฟล์";
  if (new Date(row.expires_at).getTime() < Date.now()) return "รหัสหมดอายุแล้ว ขอรหัสใหม่จากหน้าโปรไฟล์";

  const up = await sb
    .from("line_users")
    .upsert({ employee_id: row.employee_id, line_user_id: lineUserId }, { onConflict: "employee_id" });
  if (up.error) return "ผูกบัญชีไม่สำเร็จ แจ้งฝ่ายบุคคลได้เลยครับ";

  await sb.from("line_link_codes").update({ used_at: new Date().toISOString() }).eq("code", code);
  return "ผูกบัญชีเรียบร้อยแล้ว ต่อจากนี้ถ้ามีงานเลยกำหนด ระบบจะแท็กคุณในกลุ่ม";
}

async function handle(ev: LineEvent) {
  const sb = adminSupabase();
  if (!sb) return;
  const src = ev.source ?? {};
  const chat = src.groupId ?? src.roomId ?? "";

  if (ev.type === "join" && chat) {
    await sb
      .from("line_chats")
      .upsert(
        { chat_id: chat, kind: src.groupId ? "group" : "room", active: true, left_at: null },
        { onConflict: "chat_id" },
      );
    if (ev.replyToken) {
      await lineReply(ev.replyToken, "บอทแจ้งเตือน MAZ เข้ากลุ่มแล้ว จากนี้ระบบจะส่งเรื่องสำคัญมาที่กลุ่มนี้");
    }
    return;
  }

  if ((ev.type === "leave" || ev.type === "unfollow") && chat) {
    await sb.from("line_chats").update({ active: false, left_at: new Date().toISOString() }).eq("chat_id", chat);
    return;
  }

  /* ทักแบบส่วนตัวเท่านั้น — รหัสยืนยันห้ามพิมพ์ในกลุ่ม คนอื่นจะเห็นและเอาไปใช้แทนได้ */
  if (ev.type === "message" && src.type === "user" && src.userId && ev.message?.type === "text") {
    const text = (ev.message.text ?? "").trim();
    const code = /^\d{6}$/.test(text) ? text : "";
    const say = code ? await linkByCode(code, src.userId) : HOW_TO;
    if (ev.replyToken) await lineReply(ev.replyToken, say);
  }
}

export async function POST(request: Request) {
  const raw = await request.text();
  if (!signedByLine(raw, request.headers.get("x-line-signature"))) {
    return Response.json({ ok: false, reason: "bad_signature" }, { status: 401 });
  }
  /* ยังไม่ได้ใส่กุญแจส่งข้อความ = รับไว้เฉย ๆ ตอบกลับไม่ได้ แต่ไม่ให้ LINE คิดว่าเราล่ม */
  if (!lineReady()) return Response.json({ ok: true, note: "no_token" });

  let body: { events?: LineEvent[] };
  try {
    body = JSON.parse(raw) as { events?: LineEvent[] };
  } catch {
    return Response.json({ ok: false, reason: "bad_json" }, { status: 400 });
  }

  /*
   * LINE ถือว่าส่งสำเร็จเมื่อได้ 200 และจะส่งซ้ำถ้าไม่ได้ จึงต้องตอบ 200 แม้งานข้างในพลาด
   * ไม่งั้นเหตุการณ์เดิมจะวนเข้ามาซ้ำ ๆ
   */
  for (const ev of body.events ?? []) {
    try {
      await handle(ev);
    } catch (e) {
      console.error("line webhook:", e instanceof Error ? e.message : e);
    }
  }
  return Response.json({ ok: true });
}
