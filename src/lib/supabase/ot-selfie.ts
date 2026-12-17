"use client";

import { signedIn, supabase } from "./client";
import { loadPeople, myId } from "./people";
import type { OtPlace } from "../ot-data";

/*
 * ฝั่งพนักงานของการสุ่มถ่ายเซลฟี่โอที (รอบที่ 355)
 *
 * ฐานข้อมูล (รอบ 353) เป็นคนสุ่มเวลาและตัดสินกันโกง ไฟล์นี้แค่:
 *   - ถาม/บันทึกความยินยอม PDPA (ot_consent)
 *   - อ่านคิวที่ถึงเวลาแล้ว (RLS เผยเฉพาะ due_at <= now)
 *   - ส่งรูป: อัปขึ้นถัง ot-selfies แล้วเรียก ot_selfie_submit (เวลา/ระยะ/กันโกงที่เซิร์ฟเวอร์)
 */

export type OtPrompt = {
  id: string;
  otId: string;
  otNo: string;
  seq: number;
  kind: "start" | "random" | "adjust";
  place: OtPlace | "";
  dueAt: string;
  deadlineAt: string;
};

function toKind(raw: string): OtPrompt["kind"] {
  return raw === "start" || raw === "adjust" ? raw : "random";
}

type PromptRow = {
  id: string;
  ot_id: string;
  seq: number;
  kind: string;
  due_at: string;
  deadline_at: string;
  ot_requests: { no: string; place: string } | { no: string; place: string }[] | null;
};

function one<T>(v: T | T[] | null): T | null {
  return Array.isArray(v) ? (v[0] ?? null) : v;
}

/** เคยยอมรับ PDPA หรือยัง — ยังไม่ต่อฐานข้อมูลถือว่ายังไม่ยอมรับ */
export async function hasOtConsent(): Promise<boolean> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return false;
  const { data } = await sb.from("ot_consent").select("employee_id").maybeSingle();
  return Boolean(data);
}

/** บันทึกความยินยอม PDPA */
export async function acceptOtConsent(): Promise<boolean> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return false;
  const { data, error } = await sb.rpc("ot_consent_accept", { p_version: "v1" });
  return !error && data === true;
}

/** คิวถ่ายของตัวเองที่ถึงเวลาแล้วและยังเปิดรับ (RLS เผยเฉพาะที่ถึงเวลา) */
export async function dueOtPrompts(): Promise<OtPrompt[]> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return [];
  const { data, error } = await sb
    .from("ot_selfie_prompts")
    .select("id, ot_id, seq, kind, due_at, deadline_at, ot_requests(no, place)")
    .eq("status", "open")
    .order("due_at", { ascending: true });
  if (error || !data) return [];
  return (data as PromptRow[])
    .map((r) => {
      const o = one(r.ot_requests);
      const raw = o?.place;
      const place: OtPlace | "" =
        raw === "office" || raw === "home" || raw === "site" ? raw : "";
      const prompt: OtPrompt = {
        id: r.id,
        otId: r.ot_id,
        otNo: o?.no ?? "",
        seq: r.seq,
        kind: toKind(r.kind),
        place,
        dueAt: r.due_at,
        deadlineAt: r.deadline_at,
      };
      return prompt;
    });
  /* ไม่กรองด้วย deadline ที่นี่แล้ว — ช่วง "ถ่ายช้า" (เลย deadline แต่ยังไม่เกิน late_min)
     ยังถ่ายได้ หน้า /ot เป็นคนตัดคิวที่พ้นช่วงถ่ายช้าออกด้วยค่า lateMin (รอบ 373) */
}

/** ยังถ่ายได้ไหม (รวมช่วงถ่ายช้า) — เลย due เกิน lateMin นาทีถือว่าพลาด */
export function promptStillOpen(p: OtPrompt, lateMin: number): boolean {
  return new Date(p.dueAt).getTime() + lateMin * 60_000 > Date.now();
}

/** ดึงคิวถ่ายรูปเดียวด้วย id — ใช้เปิดจอถ่ายทันทีหลังกดจบก่อน/ต่อเวลา (คิว kind='adjust') */
export async function fetchPromptById(promptId: string): Promise<OtPrompt | null> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return null;
  const { data, error } = await sb
    .from("ot_selfie_prompts")
    .select("id, ot_id, seq, kind, due_at, deadline_at, ot_requests(no, place)")
    .eq("id", promptId)
    .maybeSingle();
  if (error || !data) return null;
  const r = data as PromptRow;
  const o = one(r.ot_requests);
  const raw = o?.place;
  const place: OtPlace | "" =
    raw === "office" || raw === "home" || raw === "site" ? raw : "";
  return {
    id: r.id,
    otId: r.ot_id,
    otNo: o?.no ?? "",
    seq: r.seq,
    kind: toKind(r.kind),
    place,
    dueAt: r.due_at,
    deadlineAt: r.deadline_at,
  };
}

export type SelfieResult =
  | { ok: true; seq: number; geo: string; dist: number | null; flagged: boolean; late: boolean; reference: boolean }
  | { ok: false; reason: string };

const REASON_TH: Record<string, string> = {
  no_account: "ยังไม่ได้ผูกบัญชีพนักงาน",
  no_prompt: "ไม่พบคิวถ่ายนี้",
  not_yours: "คิวถ่ายนี้ไม่ใช่ของคุณ",
  already: "คิวนี้ถ่ายไปแล้ว",
  not_yet: "ยังไม่ถึงเวลาถ่าย",
  too_late: "เลยช่วงถ่ายช้าแล้ว — ถือว่าพลาดรอบนี้",
  fake_acc: "ความแม่นยำพิกัดผิดปกติ ลองใหม่อีกครั้ง",
  no_backend: "เชื่อมต่อฐานข้อมูลไม่ได้",
  upload_failed: "อัปโหลดรูปไม่สำเร็จ ลองใหม่อีกครั้ง",
};
const sayReason = (r: string) => REASON_TH[r] ?? r;

/** ถ่ายจากโน้ตบุ๊ก/คอมพิวเตอร์ไหม — รูปจากเครื่องตั้งโต๊ะปลอมพิกัดง่าย ติดป้าย "อ้างอิง" */
export function detectDevice(): "mobile" | "desktop" {
  if (typeof navigator === "undefined") return "mobile";
  const uaMobile = (navigator as Navigator & { userAgentData?: { mobile?: boolean } }).userAgentData?.mobile;
  if (typeof uaMobile === "boolean") return uaMobile ? "mobile" : "desktop";
  const coarse = typeof matchMedia !== "undefined" && matchMedia("(pointer: coarse)").matches;
  const touch = (navigator.maxTouchPoints ?? 0) > 0;
  return coarse || touch ? "mobile" : "desktop";
}

async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * ส่งเซลฟี่ของคิวหนึ่ง — อัปรูปขึ้นถังก่อน แล้วให้ฐานข้อมูลตัดสิน
 * พิกัดส่งไปตรง ๆ (null ได้) ฐานข้อมูลเป็นคนบอกว่าวัดได้/ติดธงหรือไม่
 */
export async function submitOtSelfie(
  prompt: OtPrompt,
  blob: Blob,
  geo: { lat: number; lng: number; acc: number } | null,
): Promise<SelfieResult> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return { ok: false, reason: sayReason("no_backend") };
  if (!myId()) await loadPeople();
  const me = myId();
  if (!me) return { ok: false, reason: sayReason("no_account") };

  const bytes = await blob.arrayBuffer();
  const hash = await sha256Hex(bytes);
  const path = `${me}/${prompt.otId}/${prompt.id}.jpg`;
  const up = await sb.storage.from("ot-selfies").upload(path, blob, {
    upsert: true,
    contentType: "image/jpeg",
  });
  if (up.error) return { ok: false, reason: sayReason("upload_failed") };

  const { data, error } = await sb.rpc("ot_selfie_submit", {
    p_prompt: prompt.id,
    p_lat: geo?.lat ?? null,
    p_lng: geo?.lng ?? null,
    p_acc: geo?.acc ?? null,
    p_device: detectDevice(),
    p_image_path: path,
    p_image_hash: hash,
  });
  if (error) return { ok: false, reason: sayReason(error.message) };
  const out = data as {
    ok?: boolean;
    reason?: string;
    seq?: number;
    geo?: string;
    dist?: number | null;
    flagged?: boolean;
    late?: boolean;
    reference?: boolean;
  } | null;
  if (!out?.ok) return { ok: false, reason: sayReason(out?.reason ?? "unknown") };
  return {
    ok: true,
    seq: out.seq ?? prompt.seq,
    geo: out.geo ?? "",
    dist: out.dist ?? null,
    flagged: Boolean(out.flagged),
    late: Boolean(out.late),
    reference: Boolean(out.reference),
  };
}
