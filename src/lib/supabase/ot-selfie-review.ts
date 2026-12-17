"use client";

import { signedIn, supabase } from "./client";
import { fetchOtAdjustCfg } from "./ot-adjust";

/*
 * ฝั่งผู้อนุมัติ — เปิดดูคิวสุ่มเซลฟี่ของใบโอที (รอบที่ 356)
 * ผ่าน ot_selfie_review() ที่ตรวจสิทธิ์ให้แล้ว แล้วเซ็นลิงก์รูปชั่วคราวให้เปิดดูได้
 */

export type SelfieCheck = {
  seq: number;
  kind: "start" | "random" | "adjust";
  dueAt: string;
  deadlineAt: string;
  /* open = ยังไม่ถึง/รอถ่าย · done = ถ่ายแล้ว · missed = พลาด */
  state: "waiting" | "done" | "missed";
  /** เวลาที่ส่งขึ้นจริง (เวลาเซิร์ฟเวอร์) */
  takenAt: string | null;
  /** ถ่ายตอนออฟไลน์ (ติดธงเสมอ) */
  offline: boolean;
  /** เวลาที่อุปกรณ์บอกว่าถ่าย — มีเฉพาะรูปออฟไลน์ (ประกอบการตรวจ) */
  clientTakenAt: string | null;
  distM: number | null;
  geo: string;
  device: "mobile" | "desktop" | null;
  reference: boolean;
  flagged: boolean;
  /** ถ่ายช้า (เลยหน้าต่างปกติแต่ไม่เกิน late_min) */
  late: boolean;
  flagReason: string;
  /** เหตุผลที่พนักงานพิมพ์เมื่อพลาดคิว */
  missReason: string;
  imageUrl: string | null;
};

export type SelfieReview = {
  photoUrl: string | null;
  checks: SelfieCheck[];
  flaggedCount: number;
  /** พลาด/ติดธง/ถ่ายช้า ถึงเกณฑ์ flag_streak → หน้าอนุมัติขึ้น "ควรตรวจ" */
  shouldCheck: boolean;
  /* จุดบริษัทสำหรับวาดหมุด — มีเฉพาะงานแบบ office เท่านั้น (รอบ 367)
     งาน home/site เป็น null เพราะหมุดคือพิกัดส่วนตัวของพนักงาน */
  office: { lat: number; lng: number; radius: number } | null;
};

type Row = {
  seq: number;
  kind: string;
  due_at: string;
  deadline_at: string;
  prompt_status: string;
  miss_reason: string | null;
  taken_at: string | null;
  client_taken_at: string | null;
  offline: boolean | null;
  dist_m: number | string | null;
  geo_status: string | null;
  device: string | null;
  reference: boolean | null;
  flagged: boolean | null;
  late: boolean | null;
  flag_reason: string | null;
  image_path: string | null;
  photo_path: string | null;
  office_lat: number | null;
  office_lng: number | null;
  office_radius_m: number | null;
};

const URL_TTL = 3600;

/** คิว+รูปของใบโอที (otId = uuid จริง ไม่ใช่เลขที่ใบ) */
export async function fetchOtSelfieReview(otId: string): Promise<SelfieReview | null> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return null;
  const [{ data, error }, cfg] = await Promise.all([
    sb.rpc("ot_selfie_review", { p_ot: otId }),
    fetchOtAdjustCfg(),
  ]);
  if (error || !data) return null;
  const rows = data as Row[];
  if (rows.length === 0)
    return { photoUrl: null, checks: [], flaggedCount: 0, shouldCheck: false, office: null };

  /* จุดบริษัท — มีค่าเฉพาะใบ office (ทุกแถวค่าเดียวกัน) · null = งานบ้าน/หน้างาน ไม่ปักหมุด */
  const o0 = rows[0];
  const office =
    o0.office_lat != null && o0.office_lng != null && o0.office_radius_m != null
      ? { lat: Number(o0.office_lat), lng: Number(o0.office_lng), radius: Number(o0.office_radius_m) }
      : null;

  /* เซ็นลิงก์รูปโปรไฟล์ครั้งเดียว + ลิงก์เซลฟี่แต่ละรูปเป็นชุด */
  const photoPath = rows[0].photo_path || "";
  const photoUrl = photoPath
    ? (await sb.storage.from("avatars").createSignedUrl(photoPath, URL_TTL)).data?.signedUrl ?? null
    : null;

  const paths = rows.map((r) => r.image_path).filter((p): p is string => Boolean(p));
  const signed: { path?: string | null; signedUrl: string }[] = paths.length
    ? (await sb.storage.from("ot-selfies").createSignedUrls(paths, URL_TTL)).data ?? []
    : [];
  const urlByPath = new Map<string, string>(signed.map((s) => [s.path ?? "", s.signedUrl]));

  const now = Date.now();
  /* เส้น "พลาด" = due + lateMin (ตรงกับช่วงถ่ายช้า รอบ 372/373) */
  const lateCut = cfg.lateMin * 60_000;
  const checks: SelfieCheck[] = rows.map((r) => {
    const state: SelfieCheck["state"] =
      r.prompt_status === "done"
        ? "done"
        : r.prompt_status === "missed" || new Date(r.due_at).getTime() + lateCut < now
          ? "missed"
          : "waiting";
    return {
      seq: r.seq,
      kind: r.kind === "start" || r.kind === "adjust" ? r.kind : "random",
      dueAt: r.due_at,
      deadlineAt: r.deadline_at,
      state,
      takenAt: r.taken_at,
      offline: Boolean(r.offline),
      clientTakenAt: r.client_taken_at,
      distM: r.dist_m == null ? null : Number(r.dist_m),
      geo: r.geo_status ?? "",
      device: r.device === "mobile" || r.device === "desktop" ? r.device : null,
      reference: Boolean(r.reference),
      flagged: Boolean(r.flagged),
      late: Boolean(r.late),
      flagReason: r.flag_reason ?? "",
      missReason: r.miss_reason ?? "",
      imageUrl: r.image_path ? urlByPath.get(r.image_path) ?? null : null,
    };
  });
  /* ควรตรวจ — รวมพลาด/ติดธง/ถ่ายช้า ถึงเกณฑ์ flag_streak */
  const flaggedCount = checks.filter((c) => c.flagged || c.late || c.state === "missed").length;
  return {
    photoUrl,
    checks,
    flaggedCount,
    shouldCheck: flaggedCount >= cfg.flagStreak,
    office,
  };
}
