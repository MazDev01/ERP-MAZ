import { csrfGuard } from "@/lib/csrf";
import "server-only";

/*
 * ขอลิงก์เปิดไฟล์บน Google Drive หลังอัปโหลดเสร็จ (รอบที่ 131)
 *
 * ไฟล์ที่เพิ่งอัปขึ้นเปิดได้เฉพาะเจ้าของกุญแจ ต้องเปิดสิทธิ์ให้ "ใครมีลิงก์ก็อ่านได้"
 * ก่อน แล้วค่อยเก็บลิงก์ไว้ในคลังไฟล์ของโปรเจค
 *
 * ยังไม่ได้กุญแจ = ตอบ no_keys เหมือนเส้นทางเริ่มรอบอัปโหลด
 *
 * รอบที่ 305 — เปิดได้เฉพาะคนที่แนบเอกสารโปรเจคได้ เฉพาะไฟล์ที่อยู่ในโฟลเดอร์ของระบบ
 * (GOOGLE_DRIVE_FOLDER_ID) และลง audit_log ก่อนเปิดเสมอ
 */

import { driveCaller } from "@/lib/drive-guard";
import { adminSupabase } from "@/lib/supabase/server";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const FILES_URL = "https://www.googleapis.com/drive/v3/files";

function keys() {
  const id = process.env.GOOGLE_DRIVE_CLIENT_ID ?? "";
  const secret = process.env.GOOGLE_DRIVE_CLIENT_SECRET ?? "";
  const refresh = process.env.GOOGLE_DRIVE_REFRESH_TOKEN ?? "";
  const folder = process.env.GOOGLE_DRIVE_FOLDER_ID ?? "";
  /* ไม่ได้ตั้งโฟลเดอร์ = ไม่รู้ว่าไฟล์ไหนเป็นของระบบ จึงไม่เปิดให้ใคร */
  if (!id || !secret || !refresh || !folder) return null;
  return { id, secret, refresh, folder };
}

async function accessToken(k: { id: string; secret: string; refresh: string }) {
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: k.id,
      client_secret: k.secret,
      refresh_token: k.refresh,
      grant_type: "refresh_token",
    }),
  });
  if (!res.ok) return null;
  const out = (await res.json()) as { access_token?: string };
  return out.access_token ?? null;
}

export async function POST(request: Request) {
  /* ด่านกันคำขอข้ามเว็บไซต์ (R4-03) — ต้องมาก่อนทุกอย่าง ก่อนแตะฐานข้อมูลด้วยซ้ำ */
  const notMine = csrfGuard(request);
  if (notMine) return notMine;

  const caller = await driveCaller();
  if (!caller.ok) return caller.res;

  let body: { fileId?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return Response.json({ ok: false, reason: "bad_json" }, { status: 400 });
  }
  const fileId = String(body.fileId ?? "").trim();
  if (!fileId) return Response.json({ ok: false, reason: "need_file" }, { status: 400 });

  const k = keys();
  if (!k) return Response.json({ ok: false, reason: "no_keys" }, { status: 503 });
  const token = await accessToken(k);
  if (!token) return Response.json({ ok: false, reason: "bad_keys" }, { status: 502 });

  /* อ่านก่อนว่าไฟล์อยู่ที่ไหน — ที่อยู่นอกโฟลเดอร์ของระบบไม่ใช่ไฟล์ที่เส้นทางนี้แตะได้ */
  const got = await fetch(
    `${FILES_URL}/${encodeURIComponent(fileId)}?fields=id,name,size,webViewLink,parents&supportsAllDrives=true`,
    { headers: { authorization: `Bearer ${token}` } },
  );
  if (!got.ok) return Response.json({ ok: false, reason: "read_failed" }, { status: 502 });
  const file = (await got.json()) as {
    id: string; name: string; size?: string; webViewLink?: string; parents?: string[];
  };
  if (!file.parents?.includes(k.folder)) {
    return Response.json({ ok: false, reason: "outside_folder" }, { status: 403 });
  }

  /* บันทึกก่อนเปิด — เขียนไม่ได้ก็ไม่เปิด ไฟล์ที่เป็นสาธารณะต้องบอกได้เสมอว่าใครเปิด */
  const admin = adminSupabase();
  const log = admin
    ? await admin.from("audit_log").insert({
        actor: caller.userId,
        action: "drive_share",
        detail: { file_id: file.id, name: file.name },
      })
    : null;
  if (!log || log.error) return Response.json({ ok: false, reason: "no_audit" }, { status: 500 });

  /* ใครมีลิงก์ก็อ่านได้ — ลิงก์ของไฟล์ผลงานส่งให้ลูกค้าทางอื่นอยู่แล้ว */
  const perm = await fetch(`${FILES_URL}/${encodeURIComponent(fileId)}/permissions?supportsAllDrives=true`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ role: "reader", type: "anyone" }),
  });
  if (!perm.ok) return Response.json({ ok: false, reason: "perm_failed" }, { status: 502 });

  return Response.json(
    { ok: true, id: file.id, name: file.name, size: file.size ?? "", url: file.webViewLink ?? "" },
    { headers: { "cache-control": "no-store" } },
  );
}
