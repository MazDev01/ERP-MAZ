"use client";

import { signedIn, supabase } from "./client";

/*
 * ฝั่งผู้อนุมัติ — เปิดดูคิวสุ่มเซลฟี่ของใบโอที (รอบที่ 356)
 * ผ่าน ot_selfie_review() ที่ตรวจสิทธิ์ให้แล้ว แล้วเซ็นลิงก์รูปชั่วคราวให้เปิดดูได้
 */

export type SelfieCheck = {
  seq: number;
  kind: "start" | "random";
  dueAt: string;
  deadlineAt: string;
  /* open = ยังไม่ถึง/รอถ่าย · done = ถ่ายแล้ว · missed = พลาด */
  state: "waiting" | "done" | "missed";
  takenAt: string | null;
  distM: number | null;
  geo: string;
  device: "mobile" | "desktop" | null;
  reference: boolean;
  flagged: boolean;
  flagReason: string;
  imageUrl: string | null;
};

export type SelfieReview = {
  photoUrl: string | null;
  checks: SelfieCheck[];
  flaggedCount: number;
};

type Row = {
  seq: number;
  kind: string;
  due_at: string;
  deadline_at: string;
  prompt_status: string;
  taken_at: string | null;
  dist_m: number | string | null;
  geo_status: string | null;
  device: string | null;
  reference: boolean | null;
  flagged: boolean | null;
  flag_reason: string | null;
  image_path: string | null;
  photo_path: string | null;
};

const URL_TTL = 3600;

/** คิว+รูปของใบโอที (otId = uuid จริง ไม่ใช่เลขที่ใบ) */
export async function fetchOtSelfieReview(otId: string): Promise<SelfieReview | null> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return null;
  const { data, error } = await sb.rpc("ot_selfie_review", { p_ot: otId });
  if (error || !data) return null;
  const rows = data as Row[];
  if (rows.length === 0) return { photoUrl: null, checks: [], flaggedCount: 0 };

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
  const checks: SelfieCheck[] = rows.map((r) => {
    const state: SelfieCheck["state"] =
      r.prompt_status === "done"
        ? "done"
        : r.prompt_status === "missed" || new Date(r.deadline_at).getTime() < now
          ? "missed"
          : "waiting";
    return {
      seq: r.seq,
      kind: r.kind === "start" ? "start" : "random",
      dueAt: r.due_at,
      deadlineAt: r.deadline_at,
      state,
      takenAt: r.taken_at,
      distM: r.dist_m == null ? null : Number(r.dist_m),
      geo: r.geo_status ?? "",
      device: r.device === "mobile" || r.device === "desktop" ? r.device : null,
      reference: Boolean(r.reference),
      flagged: Boolean(r.flagged),
      flagReason: r.flag_reason ?? "",
      imageUrl: r.image_path ? urlByPath.get(r.image_path) ?? null : null,
    };
  });
  return {
    photoUrl,
    checks,
    flaggedCount: checks.filter((c) => c.flagged || c.state === "missed").length,
  };
}
