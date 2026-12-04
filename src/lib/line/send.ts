import "server-only";

import { adminSupabase } from "@/lib/supabase/server";

/*
 * ส่งข้อความเข้ากลุ่ม LINE ผ่านบอทของบริษัท (รอบที่ 261)
 *
 * ทีมสรุป 4 ธ.ค. 2569 ให้ส่งเข้ากลุ่มควบคู่กับกระดิ่งในแอป ไม่ใช่แทนที่
 * LINE Notify ปิดไปแล้ว จึงใช้ LINE Official Account (Messaging API)
 *
 * กุญแจอยู่ในตัวแปรสภาพแวดล้อมฝั่งเซิร์ฟเวอร์เท่านั้น ไม่มีกุญแจ = ไม่ส่ง และไม่ใช่ความผิดพลาด
 * ระบบยังเดินได้ตามปกติ กระดิ่งในแอปยังทำงานเหมือนเดิม
 */

/* ที่อยู่ของ LINE — เปลี่ยนได้เพื่อทดสอบกับตัวรับจำลองบนเครื่อง ของจริงไม่ต้องตั้ง */
const API = process.env.LINE_API_BASE || "https://api.line.me";
const PUSH_URL = `${API}/v2/bot/message/push`;
const REPLY_URL = `${API}/v2/bot/message/reply`;

export function lineToken() {
  return process.env.LINE_CHANNEL_ACCESS_TOKEN ?? "";
}

/** เปิดใช้แล้วหรือยัง — หน้าจออื่นเอาไปบอกผู้ดูแลได้ว่าทำไมยังไม่ส่ง */
export function lineReady() {
  return Boolean(lineToken());
}

export type LineResult = { ok: true; chats: number } | { ok: false; reason: string };

/** คนที่จะถูกแท็ก — ไม่มี lineUserId คือยังไม่ได้ผูกบัญชี ใส่เป็นชื่อธรรมดาแทน */
export type Mentionee = { name: string; lineUserId?: string | null };

/*
 * ข้อความแบบ textV2 ของ LINE แทนที่ {ชื่อช่อง} ด้วยการแท็กคนในกลุ่ม
 * แท็กได้เฉพาะคนที่อยู่ในกลุ่มนั้นจริง และต้องรู้ userId ของเขา
 * (ID LINE ที่พนักงานกรอกในโปรไฟล์เป็นคนละอย่าง แท็กไม่ได้)
 *
 * ผู้เรียกเป็นคนวางช่อง {p0} {p1} ... ไว้เองตามลำดับของ who
 * ของเดิมไล่แทนที่ "ชื่อ" ที่เจอในข้อความ ซึ่งไปโดนชื่อที่อยู่กลางบรรทัดรายการ
 * แท็กจึงไปโผล่ผิดที่ และบรรทัดสรุปกลายเป็นชื่อเปล่า (เจอตอนทดสอบรอบที่ 263)
 */
function withMentions(text: string, who: Mentionee[]) {
  const subs: Record<string, { type: "mention"; mentionee: { type: "user"; userId: string } }> = {};
  who.forEach((p, i) => {
    const key = `p${i}`;
    /* ไม่มี userId หรือผู้เรียกไม่ได้วางช่องนี้ไว้ = ไม่ต้องมีในตารางแทนที่ */
    if (!p.lineUserId || !text.includes(`{${key}}`)) return;
    subs[key] = { type: "mention", mentionee: { type: "user", userId: p.lineUserId } };
  });
  if (Object.keys(subs).length === 0) return { type: "text", text };
  return { type: "textV2", text, substitution: subs };
}

/** บรรทัด "ถึง:" — คนที่ผูกบัญชีแล้วเป็นช่องแท็ก คนที่ยังไม่ผูกเป็นชื่อธรรมดา */
export function mentionLine(who: Mentionee[]) {
  return who.map((p, i) => (p.lineUserId ? `{p${i}}` : p.name)).join(" ");
}

async function post(url: string, payload: unknown) {
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${lineToken()}`,
    },
    body: JSON.stringify(payload),
  });
  if (res.ok) return { ok: true as const };
  /* ข้อความของ LINE บอกเหตุชัดกว่าเลขสถานะ เก็บไว้ให้ผู้ดูแลอ่าน */
  const why = await res.text().catch(() => "");
  return { ok: false as const, reason: `line_${res.status}${why ? ` ${why.slice(0, 200)}` : ""}` };
}

/** ส่งเข้าทุกกลุ่มที่บอทยังอยู่ — ยังไม่มีกลุ่มก็ไม่ใช่ความผิดพลาด แค่ยังไม่ได้เชิญบอท */
export async function lineSay(text: string, who: Mentionee[] = []): Promise<LineResult> {
  if (!lineReady()) return { ok: false, reason: "no_token" };
  const sb = adminSupabase();
  if (!sb) return { ok: false, reason: "no_backend" };

  const { data, error } = await sb.from("line_chats").select("chat_id").eq("active", true);
  if (error) return { ok: false, reason: error.message };
  const chats = (data ?? []) as { chat_id: string }[];
  if (chats.length === 0) return { ok: false, reason: "no_chat" };

  const message = withMentions(text, who);
  let sent = 0;
  let last = "";
  for (const c of chats) {
    const r = await post(PUSH_URL, { to: c.chat_id, messages: [message] });
    if (r.ok) sent += 1;
    else last = r.reason;
  }
  return sent > 0 ? { ok: true, chats: sent } : { ok: false, reason: last || "send_failed" };
}

/** ตอบกลับคนที่ทักบอทมา — ใช้ตอน webhook รับข้อความ ไม่กินโควตาข้อความเหมือน push */
export async function lineReply(token: string, text: string) {
  if (!lineReady() || !token) return { ok: false as const, reason: "no_token" };
  return post(REPLY_URL, { replyToken: token, messages: [{ type: "text", text }] });
}

/** หา LINE ของพนักงานหลายคนทีเดียว — คนที่ยังไม่ผูกคืนค่าว่าง ไม่ใช่ข้อผิดพลาด */
export async function lineOf(employeeIds: string[]): Promise<Record<string, string>> {
  const sb = adminSupabase();
  if (!sb || employeeIds.length === 0) return {};
  const { data } = await sb
    .from("line_users")
    .select("employee_id, line_user_id")
    .in("employee_id", employeeIds);
  const out: Record<string, string> = {};
  for (const r of (data ?? []) as { employee_id: string; line_user_id: string }[]) {
    out[r.employee_id] = r.line_user_id;
  }
  return out;
}
