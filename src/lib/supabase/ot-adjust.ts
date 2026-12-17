"use client";

import { signedIn, supabase } from "./client";
import { otIdOf } from "./ot";
import { fetchPromptById, type OtPrompt } from "./ot-selfie";

/*
 * ฝั่งพนักงานของชุด "จบก่อนเวลา / ต่อเวลาโอที" (รอบที่ 369 หลังบ้าน · 370 หน้าจอ)
 *
 * ฐานข้อมูล (รอบ 369) เป็นคนยึดเวลาเซิร์ฟเวอร์ ตรวจสิทธิ์ และลงหลักฐาน ot_time_events
 * ไฟล์นี้แค่เรียก RPC แล้วดึงคิวถ่าย kind='adjust' ที่เพิ่งสร้าง มาเปิดจอถ่ายยืนยันทันที
 *   ot_end_early(p_ot)              — กดจบก่อนเวลา
 *   ot_extend(p_ot, p_add, p_note)  — กดต่อเวลา
 * ทั้งคู่คืน id ของคิวถ่าย — ถ่ายเสร็จคือหลักฐานว่าอยู่จริงตอนปรับเวลา
 */

/** ค่าตั้งของชุดปรับเวลา/เซลฟี่ เท่าที่หน้าจอต้องใช้ — ปรับได้ที่ ot_adjust_cfg */
export type OtAdjustCfg = {
  /** เพดานต่อเวลา (นาที) */
  extendMaxMin: number;
  /** ยังถ่ายช้าได้ภายในกี่นาทีจากเวลาเตือน (เลยนี้ = พลาด) */
  lateMin: number;
  /** เตือนซ้ำเมื่อเหลือกี่นาที */
  remindMin: number;
  /** พลาด/ติดธงกี่ครั้งแล้วหน้าอนุมัติขึ้น "ควรตรวจ" */
  flagStreak: number;
};

const CFG_DEFAULT: OtAdjustCfg = { extendMaxMin: 120, lateMin: 30, remindMin: 3, flagStreak: 2 };

export async function fetchOtAdjustCfg(): Promise<OtAdjustCfg> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return CFG_DEFAULT;
  const { data, error } = await sb.rpc("ot_adjust_cfg");
  if (error) return CFG_DEFAULT;
  const row = Array.isArray(data) ? data[0] : data;
  const n = (v: unknown, d: number) => {
    const x = Number(v);
    return Number.isFinite(x) && x > 0 ? x : d;
  };
  return {
    extendMaxMin: n(row?.extend_max_min, CFG_DEFAULT.extendMaxMin),
    lateMin: n(row?.late_min, CFG_DEFAULT.lateMin),
    remindMin: n(row?.remind_min, CFG_DEFAULT.remindMin),
    flagStreak: n(row?.flag_streak, CFG_DEFAULT.flagStreak),
  };
}

/** เพดานต่อเวลาอย่างเดียว — ทางลัดเดิม (รอบ 370) */
export async function fetchExtendMaxMin(): Promise<number> {
  return (await fetchOtAdjustCfg()).extendMaxMin;
}

/** บันทึกเหตุผลที่พลาดคิวถ่าย (เฉพาะคิวของตัวเองที่พลาดแล้ว) */
export async function sendMissReason(promptId: string, reason: string): Promise<boolean> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return false;
  const { data, error } = await sb.rpc("ot_selfie_miss_reason", { p_prompt: promptId, p_reason: reason });
  return !error && (data as { ok?: boolean } | null)?.ok === true;
}

export type MissedPrompt = { id: string; otNo: string; seq: number; dueAt: string };

type MissRow = {
  id: string;
  seq: number;
  due_at: string;
  miss_reason: string | null;
  ot_requests: { no: string } | { no: string }[] | null;
};

/** คิวถ่ายของตัวเองที่ "พลาด" (เลย due+lateMin ไม่มีรูป) และยังไม่ได้ใส่เหตุผล */
export async function missedPromptsNeedingReason(lateMin: number): Promise<MissedPrompt[]> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return [];
  const { data, error } = await sb
    .from("ot_selfie_prompts")
    .select("id, seq, due_at, status, miss_reason, ot_requests(no)")
    .in("status", ["open", "missed"])
    .order("due_at", { ascending: true });
  if (error || !data) return [];
  const now = Date.now();
  const cut = lateMin * 60_000;
  /* พลาดจริง = เลยช่วงถ่ายช้า และยังไม่พิมพ์เหตุผล */
  const past = (data as (MissRow & { status: string })[]).filter(
    (r) => !r.miss_reason && new Date(r.due_at).getTime() + cut < now,
  );
  if (past.length === 0) return [];
  /* ตัดคิวที่มีรูปแล้วออก (ถ่ายทันช่วงถ่ายช้า) */
  const ids = past.map((r) => r.id);
  const { data: shots } = await sb.from("ot_selfie_shots").select("prompt_id").in("prompt_id", ids);
  const hasShot = new Set((shots ?? []).map((s: { prompt_id: string }) => s.prompt_id));
  return past
    .filter((r) => !hasShot.has(r.id))
    .map((r) => {
      const o = Array.isArray(r.ot_requests) ? r.ot_requests[0] : r.ot_requests;
      return { id: r.id, otNo: o?.no ?? "", seq: r.seq, dueAt: r.due_at };
    });
}

export type AdjustResult =
  | { ok: true; prompt: OtPrompt | null; newEndMin: number }
  | { ok: false; reason: string };

const REASON_TH: Record<string, string> = {
  no_account: "ยังไม่ได้ผูกบัญชีพนักงาน",
  not_found: "ไม่พบใบโอทีนี้",
  not_yours: "ใบนี้ไม่ใช่ของคุณ",
  not_approved: "ใบนี้ยังไม่อนุมัติ จบก่อน/ต่อเวลาไม่ได้",
  already_ended: "ใบนี้ปิดเวลาไปแล้ว",
  not_started: "ยังไม่ถึงเวลาเริ่มโอที",
  already_over: "เลยเวลาเลิกที่ขอไว้แล้ว จบก่อนเวลาไม่ได้",
  bad_minutes: "จำนวนเวลาที่ต่อไม่ถูกต้อง",
  over_cap: "ต่อเวลาเกินเพดานที่กำหนด",
  too_long: "ช่วงโอทีรวมแล้วยาวเกินไป",
  no_backend: "เชื่อมต่อฐานข้อมูลไม่ได้",
};
const say = (r: string, max?: number) =>
  r === "bad_minutes" && max ? `ต่อได้ครั้งละไม่เกิน ${Math.floor(max / 60)} ชั่วโมง` : REASON_TH[r] ?? r;

type RpcOut = {
  ok?: boolean;
  reason?: string;
  prompt?: string | null;
  new_end_min?: number;
  max?: number;
} | null;

async function callAdjust(
  fn: "ot_end_early" | "ot_extend",
  args: Record<string, unknown>,
): Promise<AdjustResult> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return { ok: false, reason: say("no_backend") };
  const { data, error } = await sb.rpc(fn, args);
  if (error) return { ok: false, reason: say(error.message) };
  const out = data as RpcOut;
  if (!out?.ok) return { ok: false, reason: say(out?.reason ?? "unknown", out?.max) };
  const prompt = out.prompt ? await fetchPromptById(out.prompt) : null;
  return { ok: true, prompt, newEndMin: out.new_end_min ?? 0 };
}

/** กดจบโอทีก่อนเวลา — ยึดเวลาเซิร์ฟเวอร์ แล้วคืนคิวถ่ายยืนยันให้เปิดกล้องต่อ */
export async function endEarlyOt(otNo: string): Promise<AdjustResult> {
  const id = await otIdOf(otNo);
  if (!id) return { ok: false, reason: say("not_found") };
  return callAdjust("ot_end_early", { p_ot: id });
}

/** กดต่อเวลาโอที addMin นาที — คืนคิวถ่ายยืนยันให้เปิดกล้องต่อ */
export async function extendOt(otNo: string, addMin: number, note = ""): Promise<AdjustResult> {
  const id = await otIdOf(otNo);
  if (!id) return { ok: false, reason: say("not_found") };
  return callAdjust("ot_extend", { p_ot: id, p_add_min: addMin, p_note: note });
}
