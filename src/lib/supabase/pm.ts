"use client";

import { signedIn, supabase } from "./client";
import { myId } from "./people";
import { removeAttachment, uploadAttachment } from "./files";
import { withAuto } from "../task-deps";
import type {
  Activity,
  ChatMessage,
  InboxJob,
  Project,
  ProjectDoc,
  ProjectPhase,
  ProjectTask,
  ProjectTransfer,
  TaskFile,
  TaskStatus,
} from "../pm-data";

/*
 * งานฝ่ายโครงการจากฐานข้อมูล (รอบที่ 102–103 · SRS 1.5 M4)
 *
 * แปลงไปเป็นรูปเดียวกับที่หน้าจอใช้อยู่เดิมทุกช่อง หน้าจอจึงไม่ต้องแก้
 * ของที่ต้องระวังคือ "ลำดับงานย่อย" — หน้าจออ้างงานด้วยดัชนีในอาเรย์
 * ฐานข้อมูลจึงเก็บ idx ไว้ด้วย และเรียงตาม idx เสมอตอนอ่าน ไม่งั้นงานสลับใบกัน
 */


/** "YYYY-MM-DD HH:mm" ตามเวลาไทย — รูปเดียวกับที่ทุกหน้าใช้ */
function stampOf(at: string | null): string {
  if (!at) return "";
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return at.slice(0, 16).replace("T", " ");
  const th = new Date(d.getTime() + 420 * 60_000 /* +7ชม. เวลาไทยตายตัว ไม่พึ่งเขตเวลาเครื่อง (GEN-P03) */);
  return th.toISOString().slice(0, 16).replace("T", " ");
}

/* วันที่ตามเวลาไทยเสมอ — timestamptz จาก PostgREST มาเป็นเวลาสากล ตัดสิบตัวตรง ๆ จะเพี้ยน
   ช่วง 00:00–06:59 น. (บวก 7 ชม.ตายตัว ไม่พึ่งเขตเวลาเครื่อง เหมือน stampOf · PRJ-P45/GEN-P03) */
const dayOf = (v: string | null) => {
  if (!v) return "";
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return v.slice(0, 10);
  return new Date(d.getTime() + 420 * 60_000).toISOString().slice(0, 10);
};

type ProjectRow = {
  id: string;
  pj: string;
  deal_id: string | null;
  customer_id: string | null;
  service: string;
  name: string;
  cus: string;
  quo: string;
  scope: string;
  pm: string;
  start_on: string | null;
  due: string | null;
  status: string;
  cancel_at: string | null;
  cancel_by: string;
  cancel_why: string;
  work_cap: number | string | null;
  cap_at: string | null;
  cap_why: string;
  tone: string;
  phases: unknown;
  source: unknown;
  updated: string | null;
  deals: { no: string } | null;
  invoices: { no: string } | null;
};

type TaskRow = {
  id: string;
  project_id: string;
  idx: number;
  name: string;
  phase: number;
  whos: string[];
  reviewers: string[] | null;
  start_on: string | null;
  due: string | null;
  status: string;
  pct: number;
  brief: string;
  files: unknown;
  subs: unknown;
  back: unknown;
  assigned_at: string | null;
  done_at: string | null;
  last_change: unknown;
  after_names: string[] | null;
  waiting_on: unknown;
};

type InboxRow = {
  id: string;
  pj: string;
  service: string;
  cus: string;
  quo: string;
  quo_date: string | null;
  seqs: number;
  paid_at: string | null;
  sent_at: string | null;
  scope: string;
  items: unknown;
  due: string | null;
  stage: string;
  plan_start: string | null;
  plan_end: string | null;
  duration_days: number;
  phases: unknown;
  proposal: unknown;
  assign_whos: string[];
  assign_due: string | null;
  seen: boolean;
  project_start: string | null;
  contact: string;
  phone: string;
  tax_id: string;
  address: string;
  terms: string;
  valid_days: number;
  taken_by: string;
  taken_at: string | null;
  name: string;
  docs: unknown;
  deals: { no: string } | null;
  invoices: { no: string } | null;
};

export type TaskTalkRow = { who: string; at: string; tx: string; nudge?: boolean };

export type PmData = {
  inbox: InboxJob[];
  projects: Project[];
  talks: Record<string, TaskTalkRow[]>;
  drafts: Record<string, { phases: unknown[]; plan: unknown[][]; at: string; by: string }>;
  /** เลขที่โปรเจค → id ของฐานข้อมูล · เลขที่โปรเจค+ลำดับงาน → id ของงาน */
  projIdByPj: Record<string, string>;
  taskIdByKey: Record<string, string>;
};

export const EMPTY_PM: PmData = {
  inbox: [],
  projects: [],
  talks: {},
  drafts: {},
  projIdByPj: {},
  taskIdByKey: {},
};

/* ช่อง net อ่านตรง ๆ ไม่ได้แล้ว — ขอยอดผ่าน project_money()/inbox_money() ที่ไม่คืนอะไร
   ให้ผู้จัดการทั่วไป เพราะข้อกำหนดบอกว่าไม่เห็นเงินของบริษัท (รอบที่ 119) */
const PROJECT_COLS =
  "id, pj, deal_id, customer_id, service, name, cus, quo, scope, pm, start_on, due, status," +
  " cancel_at, cancel_by, cancel_why, work_cap, cap_at, cap_why, tone, phases, source, updated," +
  " deals(no), invoices(no)";

const INBOX_COLS =
  "id, pj, service, cus, quo, quo_date, seqs, paid_at, sent_at, scope, items, due," +
  " stage, plan_start, plan_end, duration_days, phases, proposal, assign_whos, assign_due," +
  " seen, project_start, contact, phone, tax_id, address, terms, valid_days," +
  " taken_by, taken_at, name, docs, deals(no), invoices(no)";

export async function fetchPm(): Promise<PmData> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return EMPTY_PM;

  const [pr, ib, pMoney, iMoney] = await Promise.all([
    sb.from("projects").select(PROJECT_COLS).order("pj", { ascending: false }),
    sb.from("project_inbox").select(INBOX_COLS).order("pj", { ascending: false }),
    sb.rpc("project_money"),
    sb.rpc("inbox_money"),
  ]);
  /* ยอดเงินมาคนละชุด — บทบาทที่ไม่มีสิทธิ์เห็นเงินจะได้ชุดว่าง แล้วหน้าจอขึ้นขีดแทน */
  const moneyOf = (rows: unknown) => {
    const map = new Map<string, number>();
    for (const r of (rows ?? []) as { id: string; net: number | string }[]) map.set(r.id, Number(r.net ?? 0));
    return map;
  };
  const projMoney = moneyOf(pMoney.data);
  const inboxMoney = moneyOf(iMoney.data);
  if (pr.error) return EMPTY_PM;
  const projRows = (pr.data ?? []) as unknown as ProjectRow[];
  const projIdByPj: Record<string, string> = {};
  const pjById: Record<string, string> = {};
  for (const r of projRows) {
    projIdByPj[r.pj] = r.id;
    pjById[r.id] = r.pj;
  }

  const [tk, ch, ac, dc, trf, tl, df, tr] = await Promise.all([
    sb
      .from("project_tasks")
      .select(
        "id, project_id, idx, name, phase, whos, reviewers, start_on, due, status, pct, brief," +
          " files, subs, back, assigned_at, done_at, last_change, after_names, waiting_on",
      )
      .order("idx"),
    sb.from("project_chat").select("project_id, who, at, tx, files").order("at"),
    sb.from("project_acts").select("project_id, kind, who, at, tx").order("at", { ascending: false }),
    sb.from("project_docs").select("project_id, name, size_text, by_name, at, url, file_id, path, drive_id").order("at"),
    sb.from("project_transfers").select("project_id, at, from_name, to_name, by_name, why").order("at"),
    sb.from("task_talks").select("pj, task_name, who, at, tx, nudge").order("at"),
    sb.from("project_drafts").select("pj, phases, plan, at, by_name"),
    /* ผลตรวจของผู้ตรวจแต่ละคน (รอบที่ 130) — หน้าจอต้องบอกว่าใครกดผ่านแล้ว */
    sb.from("task_reviews").select("task_id, who, ok, note, at").order("at"),
  ]);
  const reviewsByTask: Record<string, { who: string; ok: boolean; note: string; at: string }[]> = {};
  for (const r of (tr.data ?? []) as { task_id: string; who: string; ok: boolean; note: string; at: string }[])
    (reviewsByTask[r.task_id] ??= []).push({ who: r.who, ok: r.ok, note: r.note, at: stampOf(r.at) });

  const taskIdByKey: Record<string, string> = {};
  const tasksByProj: Record<string, ProjectTask[]> = {};
  for (const r of (tk.data ?? []) as unknown as TaskRow[]) {
    const pj = pjById[r.project_id];
    if (!pj) continue;
    taskIdByKey[pj + "::" + r.idx] = r.id;
    const task: ProjectTask = {
      name: r.name,
      idx: r.idx,
      phase: r.phase,
      whos: r.whos ?? [],
      reviewers: r.reviewers?.length ? r.reviewers : undefined,
      reviews: reviewsByTask[r.id],
      start: dayOf(r.start_on),
      due: dayOf(r.due),
      status: r.status as TaskStatus,
      pct: r.pct,
      files: (r.files as TaskFile[]) ?? [],
      brief: r.brief || undefined,
      subs: (r.subs as ProjectTask["subs"]) ?? undefined,
      back: (r.back as ProjectTask["back"]) ?? undefined,
      assignedAt: r.assigned_at ? stampOf(r.assigned_at) : undefined,
      doneAt: r.done_at ? stampOf(r.done_at) : undefined,
      lastChange: (r.last_change as ProjectTask["lastChange"]) ?? undefined,
      /* งานรอกันตามลำดับ และรอข้อมูลที่กดเอง (รอบที่ 145) */
      after: r.after_names?.length ? r.after_names : undefined,
      waitingOn: (r.waiting_on as ProjectTask["waitingOn"]) ?? undefined,
    };
    (tasksByProj[r.project_id] ??= []).push(task);
  }

  const chatByProj: Record<string, ChatMessage[]> = {};
  for (const r of (ch.data ?? []) as { project_id: string; who: string; at: string; tx: string; files: unknown }[]) {
    (chatByProj[r.project_id] ??= []).push({
      who: r.who,
      at: stampOf(r.at),
      tx: r.tx,
      files: (r.files as ChatMessage["files"]) ?? undefined,
    });
  }

  const actsByProj: Record<string, Activity[]> = {};
  for (const r of (ac.data ?? []) as { project_id: string; kind: string; who: string; at: string; tx: string }[]) {
    (actsByProj[r.project_id] ??= []).push({
      kind: r.kind as Activity["kind"],
      who: r.who,
      at: stampOf(r.at),
      tx: r.tx,
    });
  }

  const docsByProj: Record<string, ProjectDoc[]> = {};
  for (const r of (dc.data ?? []) as {
    project_id: string; name: string; size_text: string; by_name: string; at: string; url: string;
    file_id: string; path: string | null; drive_id: string | null;
  }[]) {
    (docsByProj[r.project_id] ??= []).push({
      n: r.name,
      sz: r.size_text,
      by: r.by_name,
      at: stampOf(r.at),
      url: r.url || undefined,
      fileId: r.file_id || undefined,
      path: r.path || undefined,
      driveId: r.drive_id || undefined,
    });
  }

  const trByProj: Record<string, ProjectTransfer[]> = {};
  for (const r of (trf.data ?? []) as {
    project_id: string; at: string; from_name: string; to_name: string; by_name: string; why: string;
  }[]) {
    (trByProj[r.project_id] ??= []).push({
      at: stampOf(r.at),
      from: r.from_name,
      to: r.to_name,
      by: r.by_name,
      why: r.why,
    });
  }

  const talks: Record<string, TaskTalkRow[]> = {};
  for (const r of (tl.data ?? []) as { pj: string; task_name: string; who: string; at: string; tx: string; nudge: boolean }[]) {
    /* คีย์ต้องตรงกับ talkKey() ที่ทุกหน้าใช้อ่าน = `${pj}|${ชื่องาน}` เดิมใช้ "::" ข้อความจึงไม่เคยถูกอ่าน (PRJ-P21) */
    (talks[`${r.pj}|${r.task_name}`] ??= []).push({
      who: r.who,
      at: stampOf(r.at),
      tx: r.tx,
      nudge: r.nudge || undefined,
    });
  }

  const drafts: PmData["drafts"] = {};
  for (const r of (df.data ?? []) as { pj: string; phases: unknown; plan: unknown; at: string; by_name: string }[]) {
    drafts[r.pj] = {
      phases: (r.phases as unknown[]) ?? [],
      plan: (r.plan as unknown[][]) ?? [],
      at: stampOf(r.at),
      by: r.by_name,
    };
  }

  const projects = projRows.map<Project>((r) => ({
    pj: r.pj,
    bill: r.invoices?.no ?? "",
    deal: r.deals?.no ?? undefined,
    service: r.service,
    name: r.name || undefined,
    cus: r.cus,
    /* โปรเจคที่ยังไม่ผูกลูกค้า แจ้งบัญชีไม่ได้ (เซิร์ฟเวอร์เช็ก customer_id) — ซ่อนปุ่มแจ้งบัญชี */
    hasCustomer: r.customer_id != null,
    quo: r.quo,
    net: projMoney.get(r.id) ?? 0,
    scope: r.scope,
    pm: r.pm,
    start: dayOf(r.start_on),
    due: dayOf(r.due),
    status: r.status as Project["status"],
    updated: dayOf(r.updated),
    cancelled: r.cancel_at ? { at: dayOf(r.cancel_at), by: r.cancel_by, why: r.cancel_why } : undefined,
    /* เพดานงานจากดีลที่ถูกยกเลิกหลังรับเงิน (รอบที่ 140) */
    workCap: r.work_cap === null ? undefined : Number(r.work_cap),
    cap: r.cap_at ? { at: dayOf(r.cap_at), why: r.cap_why } : undefined,
    tone: r.tone as Project["tone"],
    phases: (r.phases as ProjectPhase[]) ?? [],
    tasks: tasksByProj[r.id] ?? [],
    source: (r.source as InboxJob) ?? undefined,
    chat: chatByProj[r.id] ?? [],
    acts: actsByProj[r.id] ?? [],
    docs: docsByProj[r.id] ?? undefined,
    transfers: trByProj[r.id] ?? undefined,
  }));

  const inbox = ((ib.data ?? []) as unknown as InboxRow[]).map<InboxJob>((r) => ({
    pj: r.pj,
    bill: r.invoices?.no ?? "",
    deal: r.deals?.no ?? undefined,
    service: r.service,
    cus: r.cus,
    quo: r.quo,
    quoDate: dayOf(r.quo_date),
    net: inboxMoney.get(r.id) ?? 0,
    seqs: r.seqs,
    paidAt: dayOf(r.paid_at),
    sentAt: dayOf(r.sent_at),
    scope: r.scope,
    items: (r.items as string[]) ?? [],
    due: dayOf(r.due),
    stage: r.stage as InboxJob["stage"],
    planStart: dayOf(r.plan_start),
    planEnd: dayOf(r.plan_end),
    durationDays: r.duration_days,
    phases: (r.phases as InboxJob["phases"]) ?? [],
    proposal: (r.proposal as InboxJob["proposal"]) ?? undefined,
    assignWhos: r.assign_whos?.length ? r.assign_whos : undefined,
    assignDue: dayOf(r.assign_due) || undefined,
    seen: r.seen,
    projectStart: dayOf(r.project_start) || undefined,
    contact: r.contact,
    phone: r.phone,
    taxId: r.tax_id,
    address: r.address,
    terms: r.terms,
    validDays: r.valid_days,
    takenBy: r.taken_by || undefined,
    takenAt: dayOf(r.taken_at) || undefined,
    name: r.name || undefined,
    docs: (r.docs as InboxJob["docs"]) ?? undefined,
  }));

  return { inbox, projects, talks, drafts, projIdByPj, taskIdByKey };
}

/* ─── เขียน ─────────────────────────────────────────────────────── */

export type PmWrite = { ok: true; pj?: string } | { ok: false; reason: string };

const NO_BACKEND: PmWrite = { ok: false, reason: "no_backend" };

export const PM_REASON: Record<string, string> = {
  no_backend: "ยังไม่ได้ต่อฐานข้อมูล",
  denied: "ไม่มีสิทธิ์แก้งานโครงการ",
  not_found: "ไม่พบรายการนี้แล้ว",
  need_sendback_reason: "ตีกลับงานต้องบอกเหตุผล",
  need_cancel_reason: "ยกเลิกโปรเจคต้องบอกเหตุผล",
};

function why(message: string): string {
  if (/row-level security/i.test(message)) return "denied";
  if (/projects_one_live_per_deal/.test(message)) return "deal_has_project";
  const hit = /need_sendback_reason|need_cancel_reason|project_no_locked|commission_owner_locked/.exec(message);
  return hit ? hit[0] : message.split("\n")[0].slice(0, 80);
}

async function projIdOf(pj: string): Promise<string | null> {
  const sb = supabase();
  if (!sb) return null;
  const got = await sb.from("projects").select("id").eq("pj", pj).maybeSingle();
  return (got.data as { id?: string } | null)?.id ?? null;
}

async function taskIdOf(pj: string, idx: number): Promise<string | null> {
  const id = await projIdOf(pj);
  const sb = supabase();
  if (!sb || !id) return null;
  const got = await sb.from("project_tasks").select("id").eq("project_id", id).eq("idx", idx).maybeSingle();
  return (got.data as { id?: string } | null)?.id ?? null;
}

/** ผู้จัดการโครงการเปิดดูงานเข้าใหม่แล้ว — จุดแดงหน้าแถวหายไป */
export async function sbMarkInboxSeen(pj: string): Promise<PmWrite> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return NO_BACKEND;
  const got = await sb.from("project_inbox").update({ seen: true }).eq("pj", pj);
  if (got.error) return { ok: false, reason: why(got.error.message) };
  return { ok: true };
}

/** เก็บร่างแผนไว้ที่ฐานข้อมูล — เปิดจากอีกเครื่องมาทำต่อได้ */
export async function sbSaveDraft(
  pj: string,
  draft: { phases: unknown[]; plan: unknown[][]; by: string },
): Promise<PmWrite> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return NO_BACKEND;
  const got = await sb.from("project_drafts").upsert(
    {
      pj,
      phases: draft.phases,
      plan: draft.plan,
      at: new Date().toISOString(),
      by_name: draft.by,
      by_id: myId(),
    },
    { onConflict: "pj" },
  );
  if (got.error) return { ok: false, reason: why(got.error.message) };
  return { ok: true };
}

export async function sbClearDraft(pj: string): Promise<PmWrite> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return NO_BACKEND;
  const got = await sb.from("project_drafts").delete().eq("pj", pj);
  if (got.error) return { ok: false, reason: why(got.error.message) };
  return { ok: true };
}

/** อัปเดตสถานะหรือความคืบหน้าของงานย่อยใบเดียว — แตะเฉพาะแถวของงานนั้น */
export async function sbPatchTask(
  pj: string,
  idx: number,
  patch: Record<string, unknown>,
): Promise<PmWrite> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return NO_BACKEND;
  const id = await taskIdOf(pj, idx);
  if (!id) return { ok: false, reason: "not_found" };
  const got = await sb.from("project_tasks").update(patch).eq("id", id);
  if (got.error) return { ok: false, reason: why(got.error.message) };
  return { ok: true };
}

/* ── ผู้ตรวจหลายคนของใบงาน (รอบที่ 130) ─────────────────────────── */

export type MyReviewRow = {
  task: string;
  pj: string;
  project: string;
  cus: string;
  name: string;
  due: string | null;
  sent: string | null;
  sentBy: string | null;
  note: string | null;
  doers: string[];
  reviewers: { who: string; name: string; ok: boolean }[];
  /** ไฟล์ของรอบที่ส่งล่าสุดที่อัปโหลดขึ้นถังสำเร็จ (#52) */
  files?: { name: string; path: string }[];
};

/**
 * งานที่รอฉันตรวจ — ชื่อคนมาจากฐานข้อมูลพร้อมรายการ
 * (ผู้ตรวจอยู่คนละฝ่าย ฝ่ายขายเห็นทะเบียนพนักงานแค่ของตัวเอง ถ้าประกอบชื่อที่หน้าจอ
 *  จะขึ้นเป็นรหัสพนักงานของคนอื่น)
 */
export async function fetchMyReviews(): Promise<MyReviewRow[]> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return [];
  const got = await sb.rpc("my_review_tasks");
  if (got.error) return [];
  return (got.data as MyReviewRow[] | null) ?? [];
}

/** ฝ่ายโครงการตั้งว่าใบงานนี้ใครต้องตรวจ */
export async function sbSetReviewers(pj: string, idx: number, who: string[]): Promise<PmWrite> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return NO_BACKEND;
  const id = await taskIdOf(pj, idx);
  if (!id) return { ok: false, reason: "not_found" };
  const got = await sb.rpc("task_set_reviewers", { p_task: id, p_who: who });
  if (got.error) return { ok: false, reason: why(got.error.message) };
  const out = got.data as { ok?: boolean; reason?: string } | null;
  return out?.ok ? { ok: true } : { ok: false, reason: out?.reason ?? "unknown" };
}

/** ผู้ตรวจกดผลของตัวเอง — ครบทุกคนแล้วฐานข้อมูลปิดงานให้เอง */
export async function sbTaskReview(
  pj: string,
  idx: number,
  ok: boolean,
  note = "",
): Promise<PmWrite & { status?: string; left?: number }> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return NO_BACKEND;
  const id = await taskIdOf(pj, idx);
  if (!id) return { ok: false, reason: "not_found" };
  const got = await sb.rpc("task_review", { p_task: id, p_ok: ok, p_note: note });
  if (got.error) return { ok: false, reason: why(got.error.message) };
  const out = got.data as { ok?: boolean; reason?: string; status?: string; left?: number } | null;
  return out?.ok
    ? { ok: true, status: out.status, left: out.left }
    : { ok: false, reason: out?.reason ?? "unknown" };
}

/**
 * ผู้ตรวจกดผลด้วยรหัสงานตรง ๆ — ใช้กับหน้า "งานที่รอฉันตรวจ" ที่บทบาทผู้ตรวจ
 * (พนักงาน ฝึกงาน ฝ่ายบุคคล แม่บ้าน) อาจอ่านงานในโปรเจคไม่ได้ จึงหาใบงานผ่าน pmTask ไม่เจอ
 * ฟังก์ชัน task_review ตรวจสิทธิ์ผู้ตรวจอยู่แล้ว · รหัสงานมาจาก my_review_tasks (PRJ-P06)
 */
export async function sbTaskReviewById(
  taskId: string,
  ok: boolean,
  note = "",
): Promise<PmWrite & { status?: string; left?: number }> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return NO_BACKEND;
  const got = await sb.rpc("task_review", { p_task: taskId, p_ok: ok, p_note: note });
  if (got.error) return { ok: false, reason: why(got.error.message) };
  const out = got.data as { ok?: boolean; reason?: string; status?: string; left?: number } | null;
  return out?.ok
    ? { ok: true, status: out.status, left: out.left }
    : { ok: false, reason: out?.reason ?? "unknown" };
}

export async function sbPatchProject(pj: string, patch: Record<string, unknown>): Promise<PmWrite> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return NO_BACKEND;
  /* ต้องขอแถวที่ถูกแก้กลับมาด้วย — ถ้าสิทธิ์ (RLS) ไม่ให้แก้ จะได้ 0 แถวโดยไม่มี error
     ถ้าไม่ตรวจตรงนี้ บัญชีที่ไม่มีสิทธิ์ (เช่น SA/BD) จะถือว่าปิดงานสำเร็จแล้วลงกิจกรรมทั้งที่ไม่มีอะไรเปลี่ยน (PRJ-P10) */
  const got = await sb.from("projects").update(patch).eq("pj", pj).select("id");
  if (got.error) return { ok: false, reason: why(got.error.message) };
  if (!got.data?.length) return { ok: false, reason: "denied" };
  return { ok: true };
}

export async function sbPostChat(
  pj: string,
  msg: { who: string; tx: string; files?: { n: string; sz: string }[] },
): Promise<PmWrite> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return NO_BACKEND;
  const id = await projIdOf(pj);
  if (!id) return { ok: false, reason: "not_found" };
  const got = await sb.from("project_chat").insert({
    project_id: id,
    who: msg.who,
    tx: msg.tx,
    files: msg.files ?? null,
  });
  if (got.error) return { ok: false, reason: why(got.error.message) };
  return { ok: true };
}

export async function sbAddAct(pj: string, act: Activity): Promise<PmWrite> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return NO_BACKEND;
  const id = await projIdOf(pj);
  if (!id) return { ok: false, reason: "not_found" };
  const got = await sb.from("project_acts").insert({
    project_id: id,
    kind: act.kind,
    who: act.who,
    tx: act.tx,
  });
  if (got.error) return { ok: false, reason: why(got.error.message) };
  return { ok: true };
}

export async function sbPostTaskTalk(
  pj: string,
  taskName: string,
  msg: { who: string; tx: string; nudge?: boolean },
): Promise<PmWrite> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return NO_BACKEND;
  const got = await sb.from("task_talks").insert({
    pj,
    task_name: taskName,
    who: msg.who,
    tx: msg.tx,
    nudge: Boolean(msg.nudge),
  });
  if (got.error) return { ok: false, reason: why(got.error.message) };
  return { ok: true };
}

export async function sbTransferProject(
  pj: string,
  t: { toEmp: string; to: string; why: string },
): Promise<PmWrite> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return NO_BACKEND;
  /* โอนผ่านฟังก์ชันเดียว — ย้าย pm (ชื่อ) + handler_id (ผู้ดูแลที่ให้สิทธิ์แก้) + ลงประวัติในธุรกรรมเดียว
     ไม่แตะ pm_id เจ้าของค่าคอม (ถูกล็อก) · ผู้รับโอนอ้างด้วยรหัสพนักงาน แปลงเป็น uuid ฝั่งเซิร์ฟเวอร์ (PRJ-P10 · รอบ 510) */
  const got = await sb.rpc("pm_transfer_project", {
    p_pj: pj,
    p_to_emp: t.toEmp,
    p_to_name: t.to,
    p_why: t.why,
  });
  if (got.error) return { ok: false, reason: why(got.error.message) };
  const out = got.data as { ok?: boolean; reason?: string } | null;
  return out?.ok ? { ok: true } : { ok: false, reason: out?.reason ?? "unknown" };
}

export async function sbAddDocs(pj: string, docs: ProjectDoc[]): Promise<PmWrite> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return NO_BACKEND;
  const id = await projIdOf(pj);
  if (!id) return { ok: false, reason: "not_found" };
  const got = await sb.from("project_docs").insert(
    docs.map((d) => ({
      project_id: id,
      name: d.n,
      size_text: d.sz,
      by_name: d.by,
      url: d.url ?? "",
      file_id: d.fileId ?? "",
      path: d.path ?? null,
      drive_id: d.driveId ?? null,
    })),
  );
  if (got.error) return { ok: false, reason: why(got.error.message) };
  return { ok: true };
}

/**
 * รับงานเข้าใหม่ — งานออกจากขั้น "ยังไม่มีใครรับ" ไปรอจัดคิวในหน้าวางแผน
 * ยังไม่เกิดโปรเจคตรงนี้ โปรเจคเกิดตอนยืนยันแผน
 */
export async function sbAcceptInbox(
  pj: string,
  patch: Record<string, unknown>,
): Promise<(PmWrite & { takenBy?: string }) | { ok: true; pj: string }> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return NO_BACKEND;
  /* ใครกดรับก่อนได้งาน — เช็กที่ฐานข้อมูลด้วย ไม่ใช่เช็กแค่ที่จอของตัวเอง */
  const got = await sb
    .from("project_inbox")
    .update(patch)
    .eq("pj", pj)
    .eq("stage", "new")
    .select("pj");
  if (got.error) return { ok: false, reason: why(got.error.message) };
  if (!got.data?.length) {
    /* มีคนรับไปก่อนแล้ว — อ่านชื่อคนที่รับจริงกลับมา ให้หน้าจอบอกได้ว่าใครรับไป (PRJ-P40) */
    const who = await sb.from("project_inbox").select("taken_by").eq("pj", pj).maybeSingle();
    return { ok: false, reason: "taken", takenBy: (who.data?.taken_by as string | null) ?? "" };
  }
  return { ok: true, pj };
}

/** ยืนยันแผน → เปิดโปรเจคจริง พร้อมงานย่อยทั้งชุด แล้วเอางานออกจากกล่องกับทิ้งร่าง */
export async function sbCreateProject(input: {
  project: Project;
  tasks: ProjectTask[];
  firstAct: Activity;
}): Promise<PmWrite> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return NO_BACKEND;
  const p = input.project;
  /* เติมลำดับงานตั้งต้น (เฟสถัดไปรอเฟสก่อนหน้า) ตั้งแต่เปิดโปรเจค เหมือนตอนบันทึกแผน (PRJ-P15) */
  const tasks = withAuto(input.tasks);

  /*
   * เปิดโปรเจคผ่านฟังก์ชันของฐานข้อมูล (#41) — ตารางไม่รับ insert ตรงแล้ว
   * ดีล ใบแจ้งหนี้ และลูกค้ามาจากงานในกล่องที่ฐานข้อมูลถืออยู่ หน้าเว็บไม่ต้องส่ง
   * pj ว่าง = โปรเจคที่ตั้งเอง เลขที่ออกจากฐานข้อมูล
   */
  const made = await sb.rpc("pm_project_create", {
    p: {
      pj: p.pj,
      service: p.service,
      name: p.name ?? "",
      cus: p.cus,
      quo: p.quo,
      scope: p.scope,
      pm: p.pm,
      start: p.start || "",
      due: p.due || "",
      tone: p.tone,
      phases: p.phases,
      source: p.source ?? null,
      updated: p.updated || "",
      /* งานย่อยไปกับคำขอเดียวกัน ใส่ไม่ผ่านต้องไม่เหลือโปรเจคเปล่าค้างไว้ (#40) */
      tasks: tasks.map((t) => ({
        name: t.name,
        phase: t.phase,
        whos: t.whos ?? [],
        start_on: t.start || null,
        due: t.due || null,
        status: t.status,
        pct: t.pct,
        brief: t.brief ?? "",
        files: t.files ?? [],
        subs: t.subs ?? [],
        back: t.back ?? null,
        /* เวลามอบหมาย/เสร็จ ต้องส่งไปด้วย ไม่งั้นบรรทัด "มอบหมาย … น." หายในหน้างานของพนักงาน (รายงานปัญหา PRJ-P55) */
        assigned_at: t.assignedAt ? new Date(t.assignedAt.replace(" ", "T") + ":00+07:00").toISOString() : null,
        done_at: t.doneAt ? new Date(t.doneAt.replace(" ", "T") + ":00+07:00").toISOString() : null,
        last_change: t.lastChange ?? null,
        /* ลำดับงานตามเฟส — งานในเฟสถัดไปรอทุกงานของเฟสก่อนหน้า (PRJ-P15) */
        after_names: t.after ?? [],
      })),
    },
  });
  if (made.error) return { ok: false, reason: why(made.error.message) };
  const out = made.data as { ok?: boolean; reason?: string; id?: string; pj?: string } | null;
  if (!out?.ok || !out.id) return { ok: false, reason: out?.reason ?? "unknown" };
  const id = out.id;
  /* ต้องอ่านเลขจริงกลับไปใช้ ไม่งั้นหน้าจอได้เลขว่าง แล้วไม่พาไปหน้าโปรเจคที่เพิ่งเปิด (เจอตอนทดสอบ 25 พ.ย. 2569) */
  const pj = out.pj || p.pj;

  if (p.docs?.length) await sbAddDocs(pj, p.docs);
  await sb.from("project_acts").insert({
    project_id: id,
    kind: input.firstAct.kind,
    who: input.firstAct.who,
    tx: input.firstAct.tx,
  });

  /* ยืนยันแล้วงานออกจากกล่อง และร่างหมดหน้าที่ */
  await sb.from("project_inbox").delete().eq("pj", pj);
  await sb.from("project_drafts").delete().eq("pj", pj);
  return { ok: true, pj };
}

/**
 * ยืนยันแผน — เขียนเฟสลงโปรเจค แล้ววางงานย่อยทั้งชุดใหม่
 * งานที่ยังไม่มีในฐานข้อมูลเพิ่มเข้าไป งานเดิมที่ลำดับเดียวกันเขียนทับ ส่วนที่เกินลบทิ้ง
 * ทุกอย่างเป็นคำขอเดียว ขั้นไหนไม่ผ่านฐานข้อมูลถอยคืนทั้งหมด
 */
export async function sbConfirmPlan(
  pj: string,
  phases: ProjectPhase[],
  tasksIn: ProjectTask[],
  /** ลำดับเดิมของแต่ละใบ (-1 = ใบใหม่) — แถวต้องย้ายตามใบงานไป ผู้ตรวจและผลตรวจจะได้ไม่สลับใบ (#40) */
  previousIndex: number[],
  due: string,
): Promise<PmWrite> {
  /* เติมลำดับงานตั้งต้นให้ก่อนบันทึก — ใบที่ตั้งไว้เองแล้วไม่ทับ */
  const tasks = withAuto(tasksIn);
  const sb = supabase();
  if (!sb || !(await signedIn())) return NO_BACKEND;
  const id = await projIdOf(pj);
  if (!id) return { ok: false, reason: "not_found" };

  const got = await sb.rpc("project_plan_save", {
    p_project: id,
    p_phases: phases,
    p_due: due || null,
    p_previous: previousIndex,
    p_tasks: tasks.map((t) => ({
      name: t.name,
      phase: t.phase,
      whos: t.whos ?? [],
      start_on: t.start || null,
      due: t.due || null,
      status: t.status,
      pct: t.pct,
      brief: t.brief ?? "",
      files: t.files ?? [],
      subs: t.subs ?? [],
      back: t.back ?? null,
      assigned_at: t.assignedAt ? new Date(t.assignedAt.replace(" ", "T") + ":00+07:00").toISOString() : null,
      done_at: t.doneAt ? new Date(t.doneAt.replace(" ", "T") + ":00+07:00").toISOString() : null,
      last_change: t.lastChange ?? null,
      /* ลำดับงาน — งานในเฟสถัดไปรอทุกงานของเฟสก่อนหน้า (รอบที่ 145) */
      after_names: t.after ?? [],
    })),
  });
  if (got.error) return { ok: false, reason: why(got.error.message) };
  const out = got.data as { ok?: boolean; reason?: string } | null;
  return out?.ok ? { ok: true } : { ok: false, reason: out?.reason ?? "unknown" };
}

/** ลบเอกสารของโปรเจค — ชื่อไฟล์เป็นตัวระบุ ตามที่หน้าจอใช้อยู่ */
export async function sbRemoveDoc(pj: string, name: string): Promise<PmWrite> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return NO_BACKEND;
  const id = await projIdOf(pj);
  if (!id) return { ok: false, reason: "not_found" };
  const got = await sb.from("project_docs").delete().eq("project_id", id).eq("name", name).select("id, path");
  if (got.error) return { ok: false, reason: why(got.error.message) };
  if (!got.data?.length) return { ok: false, reason: "denied" };
  /* ลบตัวไฟล์ในถังและแถว attachments ด้วย ไม่งั้นไบต์ค้างในถังตลอดไป (PRJ-P57)
     ทำหลังลบแถว project_docs แบบ best-effort — ลบไฟล์ไม่ได้ (ไม่ใช่ผู้แนบ/ลิงก์/ไฟล์เก่าไม่มีที่อยู่)
     ก็ยังถือว่าเอาเอกสารออกสำเร็จ หน้าจอไม่เห็นเอกสารนั้นแล้ว */
  const path = (got.data[0] as { path?: string | null }).path ?? null;
  if (path) {
    const att = await sb.from("attachments").select("id").eq("path", path).maybeSingle();
    if (att.data?.id) await removeAttachment(att.data.id as string, path);
  }
  return { ok: true };
}

/** งานใหม่เข้ากล่องของผู้จัดการโครงการ — เกิดตอนบัญชีรับเงินงวดแรก */
/**
 * งานเข้ากล่องของฝ่ายโครงการ — เรียกผ่านฟังก์ชันของฐานข้อมูล (รอบที่ 112)
 *
 * เดิมเขียนลงตารางตรง ๆ แต่คนที่กดออกใบเสร็จงวดแรกคือฝ่ายบัญชี ซึ่งนโยบายของ
 * ตารางกล่องงานไม่ให้เขียน งานจึงไม่เคยเข้ากล่องเลยและไม่มีข้อความบอกใคร
 * ฟังก์ชันของฐานข้อมูลตรวจซ้ำเองว่าใบแจ้งหนี้นั้นเป็นงวดแรกและชำระครบแล้วจริง
 * และกันงานซ้ำให้ด้วย (บัญชีแก้แล้วบันทึกเงินซ้ำได้)
 */
export async function sbAddInbox(job: Omit<InboxJob, "pj">): Promise<PmWrite> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return NO_BACKEND;
  const got = await sb.rpc("pm_inbox_add", {
    p: {
      bill: job.bill ?? "",
      deal: job.deal ?? "",
      service: job.service,
      cus: job.cus,
      quo: job.quo,
      quoDate: job.quoDate ?? "",
      net: job.net,
      seqs: job.seqs,
      paidAt: job.paidAt ?? "",
      sentAt: job.sentAt ?? "",
      scope: job.scope,
      items: job.items ?? [],
      due: job.due ?? "",
      stage: job.stage,
      planStart: job.planStart ?? "",
      planEnd: job.planEnd ?? "",
      durationDays: job.durationDays,
      phases: job.phases ?? [],
      proposal: job.proposal ?? null,
      contact: job.contact ?? "",
      phone: job.phone ?? "",
      taxId: job.taxId ?? "",
      address: job.address ?? "",
      terms: job.terms ?? "",
      validDays: job.validDays ?? 0,
    },
  });
  if (got.error) return { ok: false, reason: why(got.error.message) };
  const out = got.data as { ok?: boolean; pj?: string; reason?: string } | null;
  if (!out?.ok) return { ok: false, reason: out?.reason ?? "unknown" };
  return { ok: true, pj: out.pj ?? "" };
}

/**
 * อัปโหลดไฟล์ของโปรเจคขึ้นถังของระบบ (รอบที่ 111) — คืนที่อยู่ไฟล์ในถัง
 *
 * ของเดิมเก็บไบต์ไว้ใน IndexedDB ของเครื่องที่แนบ ทีมบนเครื่องอื่นเห็นชื่อไฟล์
 * แต่เปิดไม่ได้ · ใช้ถังและตารางไฟล์แนบชุดเดียวกับใบรับรองแพทย์
 */
export async function sbUploadProjectFile(pj: string, file: File): Promise<string | null> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return null;
  const id = await projIdOf(pj);
  if (!id) return null;
  const got = await uploadAttachment("project", id, file);
  return got.ok ? got.attachment.path : null;
}

/* ── งานรอกันตามลำดับ และรอข้อมูล (รอบที่ 145) ──────────────────── */

/**
 * คนทำกด "รอข้อมูล" เอง — ฐานข้อมูลตรวจว่าเป็นคนถืองานใบนั้น (หรือฝ่ายโครงการ)
 * ไม่ล็อกการส่งงาน แค่บอกทีมว่าค้างเพราะอะไร และกันไม่ให้นับเป็นความช้าของคนทำ
 */
export async function sbTaskWaitSet(
  pj: string,
  idx: number,
  kind: "customer" | "file" | "other",
  note: string,
): Promise<PmWrite> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return NO_BACKEND;
  const id = await projIdOf(pj);
  if (!id) return { ok: false, reason: "not_found" };
  const got = await sb.rpc("task_wait_set", { p_project: id, p_idx: idx, p_kind: kind, p_note: note });
  if (got.error) return { ok: false, reason: why(got.error.message) };
  const out = got.data as { ok?: boolean; reason?: string } | null;
  return out?.ok ? { ok: true } : { ok: false, reason: out?.reason ?? "denied" };
}

/** เลิกรอข้อมูล — ได้ของที่รอแล้ว ทำงานต่อได้ */
export async function sbTaskWaitClear(pj: string, idx: number): Promise<PmWrite> {
  const sb = supabase();
  if (!sb || !(await signedIn())) return NO_BACKEND;
  const id = await projIdOf(pj);
  if (!id) return { ok: false, reason: "not_found" };
  const got = await sb.rpc("task_wait_clear", { p_project: id, p_idx: idx });
  if (got.error) return { ok: false, reason: why(got.error.message) };
  const out = got.data as { ok?: boolean; reason?: string } | null;
  return out?.ok ? { ok: true } : { ok: false, reason: out?.reason ?? "denied" };
}

/* ── ไฟล์ที่แนบมากับการส่งงาน (รอบที่ 154) ───────────────────────
   ของเดิมไฟล์อยู่ในเครื่องคนส่ง (IndexedDB) คนตรวจจึงเห็นแต่ชื่อไฟล์ กดเปิดไม่ได้
   ย้ายขึ้นถัง docs ใต้โฟลเดอร์ของโปรเจคนั้น สิทธิ์เปิดจึงเท่ากับสิทธิ์เห็นโปรเจค */

export type TaskFileRef = { name: string; path: string };

/** อัปไฟล์ของใบงานขึ้นระบบ แล้วคืนชื่อกับที่อยู่ไฟล์ไว้ผูกกับรอบที่ส่ง */
export async function sbUploadTaskFile(
  pj: string,
  file: File,
): Promise<{ ok: true; ref: TaskFileRef } | { ok: false; reason: string }> {
  const path = await sbUploadProjectFile(pj, file);
  if (!path) return { ok: false, reason: "upload_failed" };
  return { ok: true, ref: { name: file.name, path } };
}
