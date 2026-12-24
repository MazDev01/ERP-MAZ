"use client";

import { signedIn, supabase } from "./client";
import { myId } from "./people";
import type {
  ClientReviewState,
  NewReviewFile,
  ReviewComment,
  ReviewFile,
  ReviewFileKind,
  ReviewRound,
  ReviewStatus,
} from "../client-review-store";

/*
 * ลูกค้าตรวจงานผ่านลิงก์ (รอบที่ 116)
 *
 * ฝั่งคนในบริษัทอ่านตารางตามปกติ (นโยบายของฝ่ายโครงการ)
 * ฝั่งลูกค้าไม่มีบัญชี จึงเรียกผ่านเส้นทาง /api/review/[token] — ตัวลิงก์คือกุญแจ
 *
 * ถังไฟล์ "review" เป็นถังปิด (รอบที่ 119) ใครถือที่อยู่ไฟล์ไว้ก็เปิดไม่ได้
 * คนในบริษัทขอลิงก์ชั่วคราวเองด้วยสิทธิ์ของตัวเอง ส่วนลูกค้าได้ลิงก์ชั่วคราว
 * จากเส้นทางฝั่งเซิร์ฟเวอร์ และได้เฉพาะรอบที่ยังไม่หมดอายุ
 */

const BUCKET = "review";

/*
 * รหัสผ่านของลิงก์ตรวจงาน (รอบที่ 128) — ลูกค้ากรอกครั้งเดียวต่อการเปิดหน้า
 * เก็บไว้ในตัวโมดูล ไม่ลงที่เก็บของเบราว์เซอร์ ปิดแท็บแล้วต้องกรอกใหม่
 */
let roundPass = "";

export function setReviewPass(v: string) {
  roundPass = v.trim();
}

export function reviewPass() {
  return roundPass;
}
const KINDS: ReviewFileKind[] = ["image", "video", "pdf", "link"];

/** "yyyy-mm-dd HH:mm" ตามเวลาไทย */
function stampOf(at: string | null): string {
  if (!at) return "";
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return at.slice(0, 16).replace("T", " ");
  const th = new Date(d.getTime() + 420 * 60_000 /* +7ชม. เวลาไทยตายตัว ไม่พึ่งเขตเวลาเครื่อง (GEN-P03) */);
  return th.toISOString().slice(0, 16).replace("T", " ");
}

const kindOf = (k: string) => (KINDS.includes(k as ReviewFileKind) ? k : "image") as ReviewFileKind;

type RoundRow = {
  id: string;
  task_name: string;
  round: number;
  created_by: string;
  created_at: string;
  expires_at: string;
  message: string;
  contact: string;
  project: string;
  status: string;
  submitted_at: string | null;
  forwarded_at: string | null;
  closed_at: string | null;
  projects: { pj: string } | null;
};

type FileRow = {
  id: string;
  round_id: string;
  name: string;
  kind: string;
  size_text: string;
  url: string | null;
  poster: string | null;
  duration: number | null;
  approved: boolean;
  name_only: boolean;
};

type CommentRow = {
  id: string;
  round_id: string;
  file_id: string;
  author: string;
  tx: string;
  at: string;
  t: number | null;
  frame: string | null;
  pin: { x: number; y: number; n: number } | null;
  page: number | null;
  attach: { name: string; data?: string } | null;
  done: boolean;
  by_client: boolean;
  by_id: string | null;
};

/* ─── ฝั่งคนในบริษัท ─────────────────────────────────────────────── */

export async function fetchReviews(): Promise<ClientReviewState> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return { rounds: [] };

  const [rd, fl, cm, ln] = await Promise.all([
    sb
      .from("review_rounds")
      .select(
        "id, task_name, round, created_by, created_at, expires_at, message, contact," +
          " project, status, submitted_at, forwarded_at, closed_at, projects(pj)",
      )
      .order("created_at"),
    sb
      .from("review_files")
      .select("id, round_id, name, kind, size_text, url, poster, duration, approved, name_only")
      .order("idx"),
    sb
      .from("review_comments")
      .select("id, round_id, file_id, author, tx, at, t, frame, pin, page, attach, done, by_client, by_id")
      .order("at"),
    /* โทเคนกับที่อยู่ไฟล์อ่านจากตารางไม่ได้ ได้เฉพาะฝ่ายโครงการ คนอื่นได้ของว่าง (#42) */
    sb.rpc("review_links"),
  ]);
  if (rd.error || fl.error || cm.error) return { rounds: [] };

  /* ถังปิดแล้ว ที่อยู่ไฟล์เปิดตรง ๆ ไม่ได้ — ขอลิงก์ชั่วคราวให้คนในบริษัททีเดียวทั้งชุด */
  const links = (ln.data ?? {}) as { tokens?: Record<string, string>; paths?: Record<string, string> };
  const rows = (fl.data ?? []) as unknown as FileRow[];
  const signed = new Map<string, string>();
  const paths = [...new Set(Object.values(links.paths ?? {}))];
  if (paths.length) {
    const got = await sb.storage.from(BUCKET).createSignedUrls(paths, 3600);
    for (const s of got.data ?? []) if (s.path && s.signedUrl) signed.set(s.path, s.signedUrl);
  }

  const filesBy = new Map<string, ReviewFile[]>();
  for (const f of rows) {
    const path = links.paths?.[f.id];
    const item: ReviewFile = {
      id: f.id,
      name: f.name,
      kind: kindOf(f.kind),
      size: f.size_text,
      url: (path ? signed.get(path) : undefined) ?? f.url ?? undefined,
      poster: f.poster ?? undefined,
      duration: f.duration ?? undefined,
      approved: f.approved || undefined,
      /* ไฟล์ที่รู้แค่ชื่อ — ลูกค้าเปิดไม่ได้ ใช้ธงเดิมของหน้าจอ */
      local: f.name_only || undefined,
    };
    filesBy.set(f.round_id, [...(filesBy.get(f.round_id) ?? []), item]);
  }

  /* บันทึกของทีมที่เป็นของตัวเองแก้/ลบได้ ของคนอื่นดูได้อย่างเดียว (รอบที่ 295) */
  const me = myId();
  const cmBy = new Map<string, ReviewComment[]>();
  for (const c of (cm.data ?? []) as unknown as CommentRow[]) {
    const item: ReviewComment = {
      id: c.id,
      fileId: c.file_id,
      author: c.author,
      text: c.tx,
      at: stampOf(c.at),
      t: c.t ?? undefined,
      frame: c.frame ?? undefined,
      pin: c.pin ?? undefined,
      page: c.page ?? undefined,
      attach: c.attach ?? undefined,
      done: c.done || undefined,
      team: c.by_client ? undefined : true,
      mine: !c.by_client && c.by_id === me ? true : undefined,
    };
    cmBy.set(c.round_id, [...(cmBy.get(c.round_id) ?? []), item]);
  }

  const rounds = ((rd.data ?? []) as unknown as RoundRow[]).map<ReviewRound>((r) => ({
    id: r.id,
    /* ไม่มีสิทธิ์เห็นลิงก์ก็ยังต้องมีกุญแจอ้างรอบในหน้าจอ — ใช้เลขแถวแทน ซึ่งเปิดเป็นลิงก์ไม่ได้ */
    token: links.tokens?.[r.id] ?? r.id,
    noLink: links.tokens?.[r.id] ? undefined : true,
    pj: r.projects?.pj ?? "",
    taskName: r.task_name,
    round: r.round,
    createdAt: stampOf(r.created_at),
    createdBy: r.created_by,
    expiresAt: r.expires_at,
    message: r.message,
    contact: r.contact,
    project: r.project,
    files: filesBy.get(r.id) ?? [],
    status: r.status as ReviewStatus,
    submittedAt: r.submitted_at ? stampOf(r.submitted_at) : undefined,
    comments: cmBy.get(r.id) ?? [],
    forwardedAt: r.forwarded_at ? stampOf(r.forwarded_at) : undefined,
    closedAt: r.closed_at ? stampOf(r.closed_at) : undefined,
  }));
  return { rounds };
}

/**
 * สร้างรอบตรวจ — เขียนหัวรอบ อัปโหลดไฟล์ที่เลือกจากเครื่อง แล้วเขียนรายการไฟล์
 * ไฟล์ส่งมอบที่รู้แค่ชื่อเก็บเป็น name_only ลูกค้าจึงเห็นชื่อแต่เปิดไม่ได้ (เหมือนของเดิม)
 */
export async function sbCreateRound(input: {
  token: string;
  pj: string;
  taskName: string;
  round: number;
  project: string;
  createdBy: string;
  message: string;
  contact: string;
  expiresAt: string;
  files: (NewReviewFile & { file?: File })[];
  /** รหัสผ่านของลิงก์ — ฐานข้อมูลตั้งให้ในคำสั่งเดียวกับที่สร้างรอบ ลิงก์ไม่เปิดโล่งแม้ชั่วครู่ (#52) */
  pass: string;
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return { ok: false, reason: "no_backend" };

  const made = await sb.rpc("review_round_create", {
    p: {
      token: input.token,
      pj: input.pj,
      taskName: input.taskName,
      round: input.round,
      createdBy: input.createdBy,
      expiresAt: input.expiresAt,
      message: input.message,
      contact: input.contact,
      project: input.project,
    },
    p_pass: input.pass,
  });
  if (made.error) return { ok: false, reason: made.error.message };
  const out = made.data as { ok?: boolean; reason?: string; id?: string } | null;
  if (!out?.ok || !out.id) return { ok: false, reason: out?.reason ?? "unknown" };
  const roundId = out.id;

  const rows: Record<string, unknown>[] = [];
  for (const [i, f] of input.files.entries()) {
    let url = f.url ?? null;
    let saved: string | null = null;
    let nameOnly = !url;
    if (f.file) {
      /* ที่อยู่ขึ้นต้นด้วยโทเคน เก็บไว้ออกลิงก์ชั่วคราวทีหลัง (ถังนี้เป็นถังปิด) */
      const safe = f.file.name.replace(/[^\w.\-]+/g, "_").slice(-80) || `file-${i}`;
      const path = `${input.token}/${Date.now()}-${i}-${safe}`;
      const up = await sb.storage.from(BUCKET).upload(path, f.file, {
        contentType: f.file.type || "application/octet-stream",
        upsert: false,
      });
      if (!up.error) {
        saved = path;
        url = null;
        nameOnly = false;
      }
    }
    rows.push({
      round_id: roundId,
      name: f.name,
      kind: f.kind,
      size_text: f.size,
      url,
      path: saved,
      poster: f.poster ?? null,
      duration: f.duration ?? null,
      name_only: nameOnly,
      idx: i,
    });
  }
  if (rows.length) await sb.from("review_files").insert(rows);
  return { ok: true };
}

/**
 * บันทึกของทีมบนไฟล์ (รอบที่ 295)
 *
 * ของเดิมคอมเมนต์เข้าได้ทางเดียวคือฟังก์ชันของฝั่งลูกค้า ทีมจึงชี้จุดบนไฟล์ไม่ได้
 * ฐานข้อมูลบังคับไว้ว่าต้องเป็นชื่อตัวเองและปลอมเป็นของลูกค้าไม่ได้ (นโยบาย RLS)
 * หน้าจอส่งค่าไปตรง ๆ ไม่ต้องกันเองซ้ำ
 */
export async function sbAddTeamNote(input: {
  roundId: string;
  fileId: string;
  author: string;
  text: string;
  pin?: { x: number; y: number; n: number };
  t?: number;
  page?: number;
}): Promise<boolean> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return false;
  /* by_id ต้องเป็นรหัสบัญชี (auth.uid()) ไม่ใช่รหัสพนักงาน — นโยบาย review_comments_team_write
     และ FK by_id→user_accounts.user_id บังคับไว้ ส่ง my_employee_id() จึงถูกปฏิเสธทุกครั้ง (PRJ-P28) */
  const uid = (await sb.auth.getUser()).data.user?.id ?? null;
  if (!uid) return false;
  if (!input.roundId) return false;
  const got = await sb.from("review_comments").insert({
    round_id: input.roundId,
    file_id: input.fileId,
    author: input.author,
    tx: input.text.trim(),
    pin: input.pin ?? null,
    t: input.t ?? null,
    page: input.page ?? null,
    by_client: false,
    by_id: uid,
  });
  return !got.error;
}

/** แก้ข้อความบันทึกของตัวเอง — ของลูกค้าแก้ไม่ได้ (ทริกเกอร์กันไว้) */
export async function sbEditTeamNote(id: string, text: string): Promise<boolean> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return false;
  const got = await sb.from("review_comments").update({ tx: text.trim() }).eq("id", id);
  return !got.error;
}

/** ลบบันทึกของตัวเอง — นโยบายฝั่งฐานข้อมูลกรองแถวของคนอื่นออกให้เอง */
export async function sbDelTeamNote(id: string): Promise<boolean> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return false;
  const got = await sb.from("review_comments").delete().eq("id", id);
  return !got.error;
}

export async function sbToggleCommentDone(id: string, done: boolean) {
  const sb = supabase();
  if (!sb || !(await signedIn())) return;
  await sb.from("review_comments").update({ done }).eq("id", id);
}

export async function sbStampRound(roundId: string, field: "forwarded_at" | "closed_at") {
  const sb = supabase();
  if (!sb || !(await signedIn())) return;
  await sb.from("review_rounds").update({ [field]: new Date().toISOString() }).eq("id", roundId);
}

/* ─── ฝั่งลูกค้า (ไม่ต้องล็อกอิน) ─────────────────────────────────
   เรียกฟังก์ชันที่รับโทเคน — ใช้ไคลเอนต์เดียวกัน ไม่ต้องมี session */

export type OpenedRound = {
  round: ReviewRound;
  expired: boolean;
};

/** ลิงก์นี้ตั้งรหัสไว้ — ยังไม่ใส่ หรือใส่ผิด */
export type NeedPass = { needPass: true; wrong: boolean };

/** ถูกพักชั่วคราว (ใส่รหัสผิดบ่อย หรือยิงคำขอถี่เกิน) — บอกให้รอกี่วินาที (PRJ-P30) */
export type Locked = { locked: true; retryAfter: number };

/** ลิงก์ไม่ถูกต้อง (พิมพ์ผิดหรือไม่มีในระบบ) — คนละเรื่องกับลิงก์ที่หมดอายุ (PRJ-P30) */
export type Invalid = { invalid: true };

export async function sbOpenRound(token: string): Promise<OpenedRound | NeedPass | Locked | Invalid | null> {
  /* ลูกค้าไม่มีบัญชี — ขอผ่านเส้นทางฝั่งเซิร์ฟเวอร์ที่ออกลิงก์ชั่วคราวให้ */
  let data: unknown = null;
  let status = 0;
  try {
    /* ส่งรหัสลิงก์ทางหัวข้อคำขอ ไม่ใช่ที่อยู่ (query) — ที่อยู่ติดใน log เซิร์ฟเวอร์/พร็อกซี
       และประวัติเบราว์เซอร์ รหัสจึงรั่วได้ (PRJ-P49) · encode กัน header ไม่รับอักขระนอก ASCII */
    const res = await fetch(`/api/review/${encodeURIComponent(token)}`, {
      cache: "no-store",
      headers: roundPass ? { "x-review-pass": encodeURIComponent(roundPass) } : undefined,
    });
    status = res.status;
    /* อ่าน body ทุกสถานะ — 401 ต้องใส่รหัส · 429 ถูกพัก · 404 ลิงก์ไม่ถูกต้อง
       เดิมคืน null รวมกันหมด หน้าลูกค้าจึงขึ้น "หมดอายุ" ทุกกรณี (PRJ-P30) */
    data = await res.json().catch(() => null);
  } catch {
    return null;
  }
  const out = (data ?? {}) as {
    ok?: boolean;
    reason?: string;
    wrong?: boolean;
    retryAfter?: number;
    round?: Record<string, unknown>;
    files?: Record<string, unknown>[];
    comments?: Record<string, unknown>[];
  };
  if (out.reason === "need_pass") return { needPass: true, wrong: Boolean(out.wrong) };
  /* ถูกพักชั่วคราว — บอกเวลาที่ต้องรอ (อย่างน้อย 1 วินาที) */
  if (status === 429 || out.reason === "too_many")
    return { locked: true, retryAfter: Math.max(1, Math.ceil(Number(out.retryAfter ?? 60))) };
  /* รอบที่ยังมีอยู่แต่หมดอายุจริงมาเป็น round.expired (ด้านล่าง) — ที่เหลือคือลิงก์ไม่ถูกต้อง */
  if (!out.ok || !out.round) return { invalid: true };
  const r = out.round as {
    token: string;
    taskName: string;
    round: number;
    createdBy: string;
    createdAt: string;
    expiresAt: string;
    message: string;
    contact: string;
    project: string;
    status: string;
    submittedAt: string | null;
    expired: boolean;
  };
  const files = (out.files ?? []).map((raw) => {
    const f = raw as {
      id: string; name: string; kind: string; size: string; url: string | null;
      poster: string | null; duration: number | null; approved: boolean; nameOnly: boolean;
    };
    return {
      id: f.id,
      name: f.name,
      kind: kindOf(f.kind),
      size: f.size,
      url: f.url ?? undefined,
      poster: f.poster ?? undefined,
      duration: f.duration ?? undefined,
      approved: f.approved || undefined,
      local: f.nameOnly || undefined,
    } satisfies ReviewFile;
  });
  const comments = (out.comments ?? []).map((raw) => {
    const c = raw as {
      id: string; fileId: string; author: string; text: string; at: string;
      t: number | null; frame: string | null; pin: { x: number; y: number; n: number } | null;
      page: number | null; attach: { name: string; data?: string } | null; done: boolean;
    };
    return {
      id: c.id,
      fileId: c.fileId,
      author: c.author,
      text: c.text,
      at: stampOf(c.at),
      t: c.t ?? undefined,
      frame: c.frame ?? undefined,
      pin: c.pin ?? undefined,
      page: c.page ?? undefined,
      attach: c.attach ?? undefined,
      done: c.done || undefined,
    } satisfies ReviewComment;
  });

  return {
    expired: Boolean(r.expired),
    round: {
      token: r.token,
      pj: "",
      taskName: r.taskName,
      round: r.round,
      createdAt: stampOf(r.createdAt),
      createdBy: r.createdBy,
      expiresAt: r.expiresAt,
      message: r.message,
      contact: r.contact,
      project: r.project,
      files,
      status: r.status as ReviewStatus,
      submittedAt: r.submittedAt ? stampOf(r.submittedAt) : undefined,
      comments,
    },
  };
}

export async function sbAddComment(
  token: string,
  c: Omit<ReviewComment, "id" | "at">,
): Promise<string | null> {
  const sb = supabase();
  if (!sb) return null;
  const got = await sb.rpc("review_comment_add", {
    p_token: token,
    p_file: c.fileId,
    p_author: c.author,
    p_text: c.text,
    p_t: c.t ?? null,
    p_frame: c.frame ?? null,
    p_pin: c.pin ?? null,
    p_page: c.page ?? null,
    p_attach: c.attach ?? null,
    p_pass: roundPass,
  });
  const out = got.data as { ok?: boolean; id?: string } | null;
  return out?.ok ? (out.id ?? null) : null;
}

export async function sbEditComment(token: string, id: string, text: string) {
  const sb = supabase();
  if (!sb) return;
  await sb.rpc("review_comment_edit", { p_token: token, p_id: id, p_text: text, p_pass: roundPass });
}

export async function sbDeleteComment(token: string, id: string) {
  const sb = supabase();
  if (!sb) return;
  await sb.rpc("review_comment_del", { p_token: token, p_id: id, p_pass: roundPass });
}

export async function sbApproveFile(token: string, fileId: string, approved: boolean) {
  const sb = supabase();
  if (!sb) return;
  await sb.rpc("review_file_approve", { p_token: token, p_file: fileId, p_ok: approved, p_pass: roundPass });
}

export async function sbSubmitRound(token: string, all: boolean) {
  const sb = supabase();
  if (!sb) return null;
  const got = await sb.rpc("review_submit", { p_token: token, p_all: all, p_pass: roundPass });
  return (got.data as { ok?: boolean; status?: string } | null) ?? null;
}
