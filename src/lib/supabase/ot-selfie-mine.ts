"use client";

import { signedIn, supabase } from "./client";

/*
 * ฝั่งพนักงาน — ไทม์ไลน์สุ่มถ่ายเซลฟี่ของใบโอทีตัวเอง (รอบที่ 364)
 * ผ่าน ot_selfie_mine() ที่คืนเฉพาะใบของตัวเอง และปิดบังเวลาสุ่มในอนาคต
 * (คิวที่ยังไม่ถึงเวลาจะได้ shown_at = null, state = 'waiting')
 */

export type MineSlot = {
  seq: number;
  kind: "start" | "random";
  /* waiting = ยังไม่ถึงเวลา/ปิดบัง · due = ถึงเวลาแล้วรอถ่าย · done = ถ่ายแล้ว · missed = พลาด */
  state: "waiting" | "due" | "done" | "missed";
  /** เวลาที่เปิดให้เห็น — null คือคิวสุ่มในอนาคตที่ยังปิดบังอยู่ */
  shownAt: string | null;
  distM: number | null;
  device: "mobile" | "desktop" | null;
  flagged: boolean;
};

export type MineReview = {
  slots: MineSlot[];
  /** จำนวนครั้งทั้งรอบ — ใช้บอก "ครั้งที่ X จาก Y" */
  total: number;
  /** ติดธง/พลาดกี่ครั้ง */
  flaggedCount: number;
};

type Row = {
  seq: number;
  kind: string;
  state: string;
  shown_at: string | null;
  dist_m: number | string | null;
  device: string | null;
  flagged: boolean | null;
};

/** ไทม์ไลน์ของใบโอทีตัวเอง (otId = uuid จริง ไม่ใช่เลขที่ใบ) */
export async function fetchOtSelfieMine(otId: string): Promise<MineReview | null> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return null;
  const { data, error } = await sb.rpc("ot_selfie_mine", { p_ot: otId });
  if (error || !data) return null;
  const rows = data as Row[];
  const slots: MineSlot[] = rows.map((r) => ({
    seq: r.seq,
    kind: r.kind === "start" ? "start" : "random",
    state:
      r.state === "done" ? "done" : r.state === "missed" ? "missed" : r.state === "due" ? "due" : "waiting",
    shownAt: r.shown_at,
    distM: r.dist_m == null ? null : Number(r.dist_m),
    device: r.device === "mobile" || r.device === "desktop" ? r.device : null,
    flagged: Boolean(r.flagged),
  }));
  return {
    slots,
    total: slots.length,
    flaggedCount: slots.filter((s) => s.flagged || s.state === "missed").length,
  };
}
