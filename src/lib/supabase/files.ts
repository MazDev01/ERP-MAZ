"use client";

import { signedIn, supabase } from "./client";
import { loadPeople, myId } from "./people";

/*
 * ไฟล์แนบของเอกสาร — ใบรับรองแพทย์ ใบเสร็จ ฯลฯ
 *
 * ตัวไฟล์อยู่ใน bucket "docs" ซึ่งเป็นถังส่วนตัว เปิดดูได้ด้วยลิงก์ชั่วคราวเท่านั้น
 * ส่วนตาราง attachments เก็บว่าไฟล์ไหนเป็นของเอกสารใบไหน และใครอัปโหลด
 *
 * ที่อยู่ไฟล์: <ประเภทเอกสาร>/<รหัสเอกสาร>/<เวลา>-<ชื่อไฟล์>
 * ใส่เวลาไว้ข้างหน้าเพราะชื่อไฟล์ซ้ำกันได้ (ทุกคนตั้งชื่อ "ใบรับรองแพทย์.pdf")
 * แต่ที่อยู่ต้องไม่ซ้ำทั้งถัง
 *
 * ของเดิมหน้าจอเก็บแค่ "ชื่อไฟล์" ไว้โชว์ ตัวไฟล์ไม่เคยถูกส่งไปไหนเลย
 * ผู้อนุมัติจึงเห็นชื่อไฟล์แต่เปิดดูไม่ได้
 */

/*
 * project = ไฟล์และรูปของโปรเจคฝ่ายโครงการ (เพิ่มรอบที่ 111)
 * lead    = ไฟล์ Proposal และเอกสารของผู้สนใจ (เพิ่มรอบที่ 115)
 */
/* template = ไฟล์เทมเพลตของคลังก่อนการขาย (เพิ่มรอบที่ 158) */
/* presales = ไฟล์ที่ฝ่ายขายแนบมากับคำขอก่อนการขาย (เพิ่มรอบที่ 228) */
/* issuer   = เอกสารบริษัทที่แนบไปกับใบเสนอราคา (เพิ่มรอบที่ 231) */
/* deal = สัญญาที่ฝ่ายขายแนบกับดีล (เพิ่มรอบที่ 462) */
export type OwnerKind =
  | "leave" | "ot" | "expense" | "employee" | "payroll" | "project" | "lead" | "template"
  | "presales" | "issuer" | "deal";

export type Attachment = {
  id: string;
  name: string;
  path: string;
  size: number;
  mime: string;
  at: string;
};

const BUCKET = "docs";
/* ถังรับได้ 10 MB ต่อไฟล์ — บอกผู้ใช้ตั้งแต่ก่อนอัปโหลด ไม่ปล่อยให้ไปเด้งที่เซิร์ฟเวอร์ */
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
/* PowerPoint รองรับทั้งสองสกุล — .ppt (เก่า) และ .pptx (ใหม่) เพราะคลังเทมเพลตเก็บสไลด์เป็น PowerPoint ได้ (PRS-P17) */
export const PPT_MIME = [
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
];
export const ALLOWED_MIME = ["image/jpeg", "image/png", "image/webp", "application/pdf", ...PPT_MIME];

/* ค่า accept ของช่องเลือกไฟล์ — สร้างจาก ALLOWED_MIME ที่เดียว ให้หน้าต่างเลือกไฟล์โชว์ครบทุกชนิดที่ระบบรับ
   ของเดิมตั้ง "image/*,application/pdf" ตายตัว เลยซ่อน PowerPoint ทั้งที่ระบบรับและข้อความ bad_type บอกว่ารับ (รายงานปัญหา ME-P23) */
export const ACCEPT_ATTR = ["image/*", "application/pdf", ...PPT_MIME].join(",");

/*
 * ชื่อไฟล์ที่ใช้เป็น "ที่อยู่" ในถังได้ — ต้องเป็นอักษรอังกฤษ ตัวเลข จุด ขีด เท่านั้น
 * ถังปฏิเสธที่อยู่ที่มีอักษรไทย (Invalid key) ซึ่งเจอทันทีเพราะคนไทยตั้งชื่อไฟล์เป็นไทย
 * ชื่อจริงที่ผู้ใช้เห็นเก็บไว้ในตาราง attachments.name ต่างหาก จึงไม่สูญหาย
 */
function safeName(name: string) {
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.slice(dot + 1).replace(/[^a-zA-Z0-9]/g, "").toLowerCase() : "";
  const base = (dot > 0 ? name.slice(0, dot) : name).replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  const head = base.slice(0, 60) || "file";
  return ext ? `${head}.${ext}` : head;
}

export type UploadResult =
  | { ok: true; attachment: Attachment }
  | { ok: false; reason: string };

/** ข้อความอธิบายเหตุที่แนบไม่สำเร็จ */
export const FILE_REASON: Record<string, string> = {
  no_backend: "ยังไม่ได้ต่อฐานข้อมูล",
  no_account: "บัญชีนี้ยังไม่ผูกกับพนักงาน — แจ้งฝ่ายบุคคล",
  too_big: `ไฟล์ใหญ่เกิน ${Math.round(MAX_FILE_BYTES / 1024 / 1024)} MB`,
  bad_type: "รับเฉพาะรูป (JPG · PNG · WebP) · PDF · PowerPoint (PPT · PPTX)",
};

/**
 * ตรวจไฟล์ก่อนแนบ — คืนข้อความเหตุผลที่รับไม่ได้ (ชนิด/ขนาด) หรือ null ถ้าผ่าน (PRJ-P19)
 * ใช้เตือนตั้งแต่ตอนเลือกไฟล์ ไม่ปล่อยให้ไปหายเงียบตอนอัปโหลด
 */
export function fileReject(file: File): string | null {
  if (file.size > MAX_FILE_BYTES) return FILE_REASON.too_big;
  if (file.type && !ALLOWED_MIME.includes(file.type)) return FILE_REASON.bad_type;
  return null;
}

/** แนบไฟล์เข้ากับเอกสารหนึ่งใบ */
export async function uploadAttachment(
  kind: OwnerKind,
  ownerId: string,
  file: File,
): Promise<UploadResult> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return { ok: false, reason: "no_backend" };
  if (file.size > MAX_FILE_BYTES) return { ok: false, reason: "too_big" };
  if (file.type && !ALLOWED_MIME.includes(file.type)) return { ok: false, reason: "bad_type" };

  await loadPeople();
  const me = myId();
  if (!me) return { ok: false, reason: "no_account" };

  const path = `${kind}/${ownerId}/${Date.now()}-${safeName(file.name)}`;
  const up = await sb.storage.from(BUCKET).upload(path, file, {
    contentType: file.type || "application/octet-stream",
    upsert: false,
  });
  if (up.error) return { ok: false, reason: up.error.message };

  const { data, error } = await sb
    .from("attachments")
    .insert({
      owner_kind: kind,
      owner_id: ownerId,
      path,
      name: file.name,
      size_bytes: file.size,
      mime: file.type || "",
      uploaded_by: me,
    })
    .select("id, name, path, size_bytes, mime, uploaded_at")
    .single();

  if (error || !data) {
    /* ลงทะเบียนไม่ได้ก็อย่าทิ้งไฟล์ค้างไว้ในถัง ไม่งั้นไม่มีใครรู้ว่าไฟล์นี้ของใคร */
    await sb.storage.from(BUCKET).remove([path]);
    return { ok: false, reason: error?.message ?? "insert_failed" };
  }

  const row = data as { id: string; name: string; path: string; size_bytes: number; mime: string; uploaded_at: string };
  return {
    ok: true,
    attachment: { id: row.id, name: row.name, path: row.path, size: row.size_bytes, mime: row.mime, at: row.uploaded_at },
  };
}

/** ไฟล์แนบของเอกสารใบนั้น (RLS คัดให้ว่าใครเห็นได้) */
export async function listAttachments(kind: OwnerKind, ownerId: string): Promise<Attachment[]> {
  const sb = supabase();
  if (!sb || !ownerId || !(await signedIn())) return [];

  const { data, error } = await sb
    .from("attachments")
    .select("id, name, path, size_bytes, mime, uploaded_at")
    .eq("owner_kind", kind)
    .eq("owner_id", ownerId)
    .order("uploaded_at");
  if (error || !data) return [];

  return (data as { id: string; name: string; path: string; size_bytes: number; mime: string; uploaded_at: string }[]).map(
    (r) => ({ id: r.id, name: r.name, path: r.path, size: r.size_bytes, mime: r.mime, at: r.uploaded_at }),
  );
}

/**
 * ลิงก์เปิดไฟล์ — หมดอายุใน 5 นาที
 * ถังเป็นแบบส่วนตัว ลิงก์ถาวรจึงไม่มี ใครได้ลิงก์ไปก็เปิดได้แค่ช่วงสั้น ๆ
 */
export async function fileUrl(path: string): Promise<string> {
  const sb = supabase();
  if (!sb) return "";
  const { data } = await sb.storage.from(BUCKET).createSignedUrl(path, 300);
  return data?.signedUrl ?? "";
}

/**
 * เปิดไฟล์ในแท็บใหม่ — คืน false เมื่อขอลิงก์ไม่ได้
 *
 * ต้องเปิดแท็บไว้ตั้งแต่จังหวะที่ผู้ใช้กด แล้วค่อยพาไปที่ลิงก์หลังได้ URL
 * ถ้า await ก่อนแล้วค่อย window.open เบราว์เซอร์จะถือว่าเป็นป๊อปอัปที่ไม่ได้เกิดจากการกด
 * แล้วบล็อกทิ้งเงียบ ๆ (เจอตอนทดสอบไฟล์ในแชทโปรเจค 3 ธ.ค. 2569 · Safari เข้มกว่านี้อีก)
 */
export async function openFileInTab(path: string): Promise<boolean> {
  const tab = typeof window !== "undefined" ? window.open("", "_blank") : null;
  if (tab) tab.opener = null;
  const url = await fileUrl(path);
  if (!url) {
    tab?.close();
    return false;
  }
  if (tab) tab.location.href = url;
  else window.open(url, "_blank", "noopener,noreferrer");
  return true;
}

/**
 * เอาไฟล์ออก — เจ้าของไฟล์หรือฝ่ายบุคคลเท่านั้น (RLS)
 *
 * ลบไฟล์ในถังก่อน แล้วค่อยลบแถว — ห้ามสลับลำดับ
 * นโยบายลบของถังตรวจว่า "มีแถวที่ชี้มาที่ไฟล์นี้ และคนลบเป็นคนอัปโหลด"
 * ลบแถวก่อนจึงลบไฟล์ไม่ได้อีกเลย ไบต์ค้างอยู่ในถังตลอดไปโดยไม่มีใครรู้
 * (เจอตอนทดสอบ 25 พ.ย. 2569 — ไฟล์ที่ "เอาออก" ไปแล้วยังอยู่ในถังทุกใบ)
 */
export async function removeAttachment(id: string, path: string): Promise<boolean> {
  const sb = supabase();
  if (!sb) return false;
  const gone = await sb.storage.from(BUCKET).remove([path]);
  if (gone.error) return false;
  const { error } = await sb.from("attachments").delete().eq("id", id);
  return !error;
}
