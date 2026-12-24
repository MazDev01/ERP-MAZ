"use client";

/*
 * ฝั่ง PM ของ "ลูกค้าตรวจงานผ่านลิงก์" (ดู lib/client-review-store.ts)
 *
 *   ClientSendSheet     — ส่งงานที่ตรวจผ่านแล้วให้ลูกค้า: เลือกไฟล์ ข้อความ อายุลิงก์ → ได้ลิงก์ /review/<token>
 *   ClientRoundChip     — ป้ายบนการ์ดงาน: รอลูกค้าตรวจ / ลูกค้าคอมเมนต์ N จุด / ลูกค้าอนุมัติแล้ว
 *   ClientFeedbackSheet — ความเห็นจากลูกค้าทีละไฟล์ ติ๊กแก้แล้ว ส่งให้ทีมแก้ หรือปิดงาน
 *   ClientCommentList   — รายการคอมเมนต์แบบอ่านอย่างเดียว ใช้ทั้งกล่องของ PM และหน้างานของทีม (my-tasks)
 *
 * GM ดูอย่างเดียว — ปุ่มที่เปลี่ยนข้อมูลซ่อนตาม usePmReadOnly เหมือนกล่องอื่นของ PM
 */

import { useState } from "react";
import { thaiDate, thaiStamp } from "@/lib/format";
import { useCrm, customerOfDeal } from "@/lib/crm-store";
import { lastSub, projName, type Project, type ProjectTask } from "@/lib/pm-data";
import {
  DEFAULT_EXPIRY_DAYS,
  closeFromClient,
  commentWhere,
  createRound,
  findRound,
  forwardToTeam,
  latestRound,
  reviewKindOf,
  roundStatus,
  sizeText,
  addTeamNote,
  delTeamNote,
  toggleCommentDone,
  totalSize,
  useClientReviews,
  type NewReviewFile,
  type ReviewFileKind,
  type ReviewRound,
} from "@/lib/client-review-store";
import { useProfile } from "@/lib/profile-data";
import { ImageStage } from "./client-review-page";
import { Sheet } from "./lead-dialogs";
import { usePmReadOnly } from "./pm-readonly";
import { fileUrl } from "@/lib/supabase/files";
import { CheckIcon, FileIcon, LinkIcon } from "./icons";
import "@/styles/review.css";

/** ลิงก์เต็มของรอบ — ฝั่งเซิร์ฟเวอร์ไม่มี location ใช้ path อย่างเดียว */
export function reviewUrl(token: string) {
  const path = `/review/${token}`;
  return typeof window === "undefined" ? path : `${window.location.origin}${path}`;
}

/*
 * เปิดหน้าลูกค้าเป็นแท็บใหม่ — ใช้ window.open (ไม่ใส่ noopener) เพื่อให้แท็บใหม่ได้สำเนา sessionStorage
 * ไฟล์ที่ PM เพิ่งเลือกจากเครื่องจะได้เปิดดูในหน้าลูกค้าได้ (ดู liveUrl)
 */
export function openAsClient(token: string) {
  window.open(`/review/${token}`, "_blank");
}

// ─── ป้ายบนการ์ดงาน ───────────────────────────────────────────────

export function roundChip(r: ReviewRound): { text: string; cls: string } {
  const st = roundStatus(r);
  if (r.closedAt) return { text: `ลูกค้าอนุมัติแล้ว · ปิดงาน`, cls: "t-ok" };
  if (r.forwardedAt) return { text: `ส่งความเห็นลูกค้าให้ทีมแก้แล้ว`, cls: "t-miss" };
  if (st === "approved") return { text: "ลูกค้าอนุมัติแล้ว", cls: "t-ok" };
  if (st === "submitted")
    return { text: `ลูกค้าคอมเมนต์ ${r.comments.filter((c) => !c.team).length} จุด`, cls: "t-late" };
  if (st === "expired") return { text: "ลิงก์ตรวจงานหมดอายุ", cls: "t-miss" };
  return { text: "รอลูกค้าตรวจ", cls: "t-leave" };
}

export function ClientRoundChip({ round, onOpen }: { round: ReviewRound; onOpen: () => void }) {
  const c = roundChip(round);
  return (
    <button
      type="button"
      onClick={onOpen}
      title="ดูความเห็นจากลูกค้า"
      className={`tag ${c.cls} mt-2 max-w-full cursor-pointer`}
    >
      <i />
      <span className="truncate">
        {c.text} · รอบที่ {round.round}
      </span>
    </button>
  );
}

// ─── ส่งให้ลูกค้าตรวจ ─────────────────────────────────────────────

/* path = ที่อยู่ไฟล์ในถัง docs — มีค่า = ดึงตัวไฟล์จริงไปส่งให้ลูกค้าได้ (PRJ-P29) */
type Pick = { key: string; name: string; kind: ReviewFileKind; size: string; from: string; path?: string };

/** ไฟล์ที่ส่งให้ลูกค้าได้ — ไฟล์ของรอบที่ส่งล่าสุดก่อน แล้วตามด้วยไฟล์ของงาน (ชื่อซ้ำเอาอันแรก) */
function candidates(t: ProjectTask): Pick[] {
  const out: Pick[] = [];
  const seen = new Set<string>();
  const sub = lastSub(t);
  /* ที่อยู่ไฟล์ของรอบที่ส่งมา เก็บใน refs (รอบที่ 154) — ชื่ออยู่ใน files เฉย ๆ */
  const refPath = new Map((sub?.refs ?? []).map((r) => [r.name, r.path]));
  for (const n of sub?.files ?? []) {
    if (seen.has(n)) continue;
    seen.add(n);
    out.push({ key: `s:${n}`, name: n, kind: reviewKindOf(n), size: "—", from: "ส่งตรวจรอบล่าสุด", path: refPath.get(n) });
  }
  for (const f of t.files) {
    if (seen.has(f.n)) continue;
    seen.add(f.n);
    const kind: ReviewFileKind = f.k === "link" ? "link" : f.k === "image" ? "image" : reviewKindOf(f.n);
    out.push({ key: `f:${f.n}`, name: f.n, kind, size: f.sz === "ลิงก์" ? "—" : f.sz, from: "ไฟล์ของงาน", path: f.path });
  }
  return out;
}

/** ดึงตัวไฟล์จริงจากถัง docs มาเป็น File เพื่อส่งขึ้นถังรอบตรวจให้ลูกค้าเปิดได้ (PRJ-P29) */
async function fetchDocFile(path: string, name: string): Promise<File | null> {
  try {
    const url = await fileUrl(path);
    if (!url) return null;
    const res = await fetch(url);
    if (!res.ok) return null;
    const blob = await res.blob();
    return new File([blob], name, { type: blob.type || "application/octet-stream" });
  } catch {
    return null;
  }
}

/* file = ตัวไฟล์จริง เก็บไว้เพื่อส่งขึ้นถังตอนกดสร้างลิงก์ (รอบที่ 116)
   ก่อนหน้านี้เก็บแต่ blobUrl ไฟล์จึงไม่เคยออกจากแท็บนี้ ลูกค้าเปิดไม่ได้ */
type Local = { id: string; name: string; kind: ReviewFileKind; bytes: number; blobUrl: string; file: File };

/* เหตุผลที่ฐานข้อมูลไม่ยอมสร้างรอบ */
const CREATE_FAIL: Record<string, string> = {
  pass_short: "รหัสของลิงก์ต้องยาวอย่างน้อย 8 ตัว",
  pass_weak: "รหัสของลิงก์ต้องมีทั้งตัวอักษรและตัวเลข",
  too_long: "ลิงก์ตรวจงานมีอายุได้ไม่เกิน 30 วัน",
  denied: "บัญชีนี้สร้างลิงก์ตรวจงานไม่ได้",
};

const KIND_LABEL: Record<ReviewFileKind, string> = { image: "รูปภาพ", video: "วิดีโอ", pdf: "เอกสาร", link: "ลิงก์" };

export function ClientSendSheet({
  project,
  task,
  onClose,
}: {
  project: Project;
  task: ProjectTask;
  onClose: () => void;
}) {
  const crm = useCrm();
  const me = useProfile();
  const list = candidates(task);
  const [picked, setPicked] = useState<Set<string>>(() => new Set(list.map((x) => x.key)));
  const [locals, setLocals] = useState<Local[]>([]);
  const [message, setMessage] = useState("");
  const [days, setDays] = useState(DEFAULT_EXPIRY_DAYS);
  /* รหัสผ่านของลิงก์ (รอบที่ 128 · Requirement รอบ 9) — ไม่ใส่ก็ได้ */
  const [pass, setPass] = useState("");
  /* ผู้ติดต่อของดีล — งานที่รับผ่านกล่องงานเข้ามีในใบงาน ไม่มีก็ย้อนไปหาลูกค้าในฝ่ายขาย */
  const [contact, setContact] = useState(
    () => project.source?.contact || customerOfDeal(crm, project.deal ?? "", project.quo, project.cus)?.contact || "",
  );
  const [err, setErr] = useState(false);
  const [made, setMade] = useState<{ token: string; round: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [fail, setFail] = useState("");
  /* เตือนไฟล์ที่ลูกค้าจะเห็นแค่ชื่อไปแล้วหนึ่งครั้ง — กดส่งซ้ำ = ยืนยันส่งทั้งที่เป็นชื่ออย่างเดียว (PRJ-P29) */
  const [warned, setWarned] = useState(false);
  const [copied, setCopied] = useState(false);
  const reviews = useClientReviews();
  const nextRound = (latestRound(reviews, project.pj, task.name)?.round ?? 0) + 1;

  function toggle(key: string) {
    setErr(false);
    setWarned(false);
    setPicked((s) => {
      const n = new Set(s);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });
  }

  function addLocal(files: FileList | null) {
    if (!files) return;
    const add: Local[] = [...files].map((f) => ({
      id: `${f.name}-${f.size}-${f.lastModified}`,
      name: f.name,
      kind: f.type.startsWith("image/")
        ? "image"
        : f.type.startsWith("video/")
          ? "video"
          : reviewKindOf(f.name),
      bytes: f.size,
      blobUrl: URL.createObjectURL(f),
      file: f,
    }));
    setErr(false);
    setWarned(false);
    setFail("");
    setLocals((l) => [...l, ...add.filter((a) => !l.some((x) => x.id === a.id))]);
  }

  async function create() {
    const chosen = list.filter((x) => picked.has(x.key));
    if (!chosen.length && !locals.length) return setErr(true);
    setBusy(true);
    setFail("");
    /* ไฟล์ของงาน/รอบที่ส่งมา เก็บแต่ชื่อในรายการ — ต้องดึงตัวไฟล์จริงจากถัง docs มาส่งขึ้นถังรอบตรวจ
       ไม่งั้นลูกค้าได้แค่ชื่อเปิดไม่ได้ (PRJ-P29) · ลิงก์หรือไฟล์เก่าที่ไม่มีที่อยู่ก็ยังเป็นชื่ออย่างเดียว */
    const picks: NewReviewFile[] = [];
    const nameOnly: string[] = [];
    for (const x of chosen) {
      if (x.path) {
        const file = await fetchDocFile(x.path, x.name);
        if (file) {
          picks.push({ name: x.name, kind: x.kind, size: x.size === "—" ? sizeText(file.size) : x.size, local: true, file });
          continue;
        }
        nameOnly.push(x.name);
      } else if (x.kind !== "link") {
        nameOnly.push(x.name);
      }
      picks.push({ name: x.name, kind: x.kind, size: x.size });
    }
    const files: NewReviewFile[] = [
      ...picks,
      ...locals.map((l) => ({
        name: l.name,
        kind: l.kind,
        size: sizeText(l.bytes),
        local: true,
        blobUrl: l.blobUrl,
        file: l.file,
      })),
    ];
    if (!files.length) {
      setBusy(false);
      return setErr(true);
    }
    /* บอก PM ตรง ๆ ว่าไฟล์ไหนลูกค้าจะเห็นแค่ชื่อ (ดึงไฟล์จริงไม่ได้) จะได้แนบใหม่เองก่อนส่ง (PRJ-P29)
       เตือนครั้งแรกแล้วหยุด กดส่งอีกครั้ง = ยืนยันส่งทั้งที่เป็นชื่ออย่างเดียว */
    if (nameOnly.length && !warned) {
      setFail(`ไฟล์ต่อไปนี้ไม่มีตัวไฟล์จริง ลูกค้าจะเห็นแค่ชื่อ: ${nameOnly.join(", ")} — แนบไฟล์ใหม่จากเครื่อง หรือกดส่งอีกครั้งเพื่อส่งแบบเดิม`);
      setWarned(true);
      setBusy(false);
      return;
    }
    const res = await createRound({
      pj: project.pj,
      taskName: task.name,
      project: projName(project),
      /* ผู้ส่งคือคนที่กดสร้างลิงก์จริง ไม่ใช่ผู้ดูแลโปรเจคเสมอ (PRJ-P48) */
      createdBy: me.name || project.pm,
      message,
      contact,
      days,
      files,
      pass,
    });
    setBusy(false);
    if (res.ok) setMade(res);
    else setFail(CREATE_FAIL[res.reason] ?? "สร้างลิงก์ไม่สำเร็จ ลองใหม่อีกครั้ง");
  }

  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }

  if (made) {
    const { token } = made;
    const url = reviewUrl(token);
    return (
      <Sheet
        title={`ส่งให้ลูกค้าตรวจ · รอบที่ ${made.round}`}
        onClose={onClose}
        footer={
          <>
            <button type="button" className="btn glass-thin flex-1 justify-center sm:flex-none" onClick={onClose}>
              ปิด
            </button>
            <button
              type="button"
              className="btn solid btn-solid flex-1 justify-center sm:flex-none"
              onClick={() => openAsClient(token)}
            >
              เปิดดูแบบลูกค้า
            </button>
          </>
        }
      >
        <p className="flex items-center gap-2 text-[13.5px] font-semibold text-[var(--success)]">
          <CheckIcon className="size-4" /> สร้างลิงก์แล้ว · งานเปลี่ยนเป็น “รอลูกค้าตรวจ”
        </p>
        <p className="mt-1.5 text-[12.5px] text-muted-foreground">
          ส่งลิงก์นี้ให้ {contact || "ลูกค้า"} ทางอีเมลหรือไลน์ · ลูกค้าเปิดได้โดยไม่ต้องล็อกอิน
        </p>
        <div className="mt-3 flex items-center gap-2 rounded-[12px] border border-border bg-muted px-3 py-2.5">
          <code className="min-w-0 flex-1 truncate text-[12.5px]">{url}</code>
          <button type="button" className="btn glass-thin btn-mini flex-none" onClick={() => copy(url)}>
            {copied ? "คัดลอกแล้ว" : "คัดลอก"}
          </button>
        </div>
        <p className="mt-3 text-[11.5px] leading-relaxed text-muted-foreground">
          ลิงก์นี้เปิดได้จากทุกเครื่องโดยไม่ต้องล็อกอิน ไฟล์ที่แนบเก็บอยู่ในถังเอกสารของระบบแล้ว
          ลูกค้ากดดูและคอมเมนต์ได้ตามรอบที่เปิดไว้
        </p>
      </Sheet>
    );
  }

  return (
    <Sheet
      title={`ส่งให้ลูกค้าตรวจ · รอบที่ ${nextRound}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn glass-thin flex-1 justify-center sm:flex-none" onClick={onClose}>
            ยกเลิก
          </button>
          <button
            type="button"
            disabled={busy}
            className="btn solid btn-solid flex-1 justify-center sm:flex-none"
            onClick={() => void create()}
          >
            {busy ? "กำลังสร้าง…" : "สร้างลิงก์"}
          </button>
        </>
      }
    >
      <p className="text-[12.5px] text-muted-foreground">
        งาน <b className="font-semibold text-foreground">{task.name}</b> · {projName(project)}
      </p>

      <p className="mt-4 mb-1.5 text-[12.5px] font-semibold">ไฟล์ที่ให้ลูกค้าตรวจ</p>
      {list.length === 0 && locals.length === 0 && (
        <p className="text-[12.5px] text-muted-foreground">งานนี้ยังไม่มีไฟล์ · เลือกไฟล์จากเครื่องด้านล่าง</p>
      )}
      <ul className="flex flex-col gap-1.5">
        {list.map((x) => (
          <li key={x.key}>
            <label className="flex cursor-pointer items-center gap-2.5 rounded-[10px] border border-border px-3 py-2 hover:border-primary">
              <input
                type="checkbox"
                checked={picked.has(x.key)}
                onChange={() => toggle(x.key)}
                className="size-4 flex-none accent-[var(--primary)]"
              />
              <KindIcon kind={x.kind} />
              <span className="min-w-0 flex-1">
                <b className="block truncate text-[13px] font-semibold">{x.name}</b>
                <em className="block text-[11.5px] text-muted-foreground not-italic">
                  {KIND_LABEL[x.kind]} · {x.size} · {x.from}
                </em>
              </span>
            </label>
          </li>
        ))}
        {locals.map((l) => (
          <li
            key={l.id}
            className="flex items-center gap-2.5 rounded-[10px] border border-dashed border-border px-3 py-2"
          >
            <KindIcon kind={l.kind} />
            <span className="min-w-0 flex-1">
              <b className="block truncate text-[13px] font-semibold">{l.name}</b>
              <em className="block text-[11.5px] text-muted-foreground not-italic">
                {KIND_LABEL[l.kind]} · {sizeText(l.bytes)} · จากเครื่องนี้
              </em>
            </span>
            <button
              type="button"
              className="btn glass-thin btn-mini"
              onClick={() => {
                URL.revokeObjectURL(l.blobUrl);
                setLocals((all) => all.filter((x) => x.id !== l.id));
              }}
            >
              เอาออก
            </button>
          </li>
        ))}
      </ul>
      <label className="btn glass-thin btn-mini mt-2 inline-flex cursor-pointer">
        + เลือกไฟล์จากเครื่อง
        <input
          type="file"
          multiple
          accept="image/*,video/*,application/pdf"
          className="sr-only"
          onChange={(e) => {
            addLocal(e.target.files);
            e.target.value = "";
          }}
        />
      </label>
      <p className="mt-1.5 text-[11.5px] text-muted-foreground">
        รูป วิดีโอ หรือ PDF · อัปโหลดขึ้นที่เก็บไฟล์ของระบบตอนกดสร้างลิงก์ ลูกค้าจึงเปิดดูได้จากทุกเครื่อง
      </p>
      {err && <p className="mt-2 text-[12.5px] font-semibold text-destructive">เลือกอย่างน้อยหนึ่งไฟล์</p>}
      {fail && (
        <p role="alert" className="mt-2 text-[12.5px] font-semibold text-destructive">
          {fail}
        </p>
      )}

      <label htmlFor="cr-contact" className="mt-4 mb-1.5 block text-[12.5px] font-semibold">
        ผู้ตรวจฝั่งลูกค้า
      </label>
      <input
        id="cr-contact"
        value={contact}
        onChange={(e) => setContact(e.target.value)}
        placeholder="ชื่อผู้ติดต่อของลูกค้า"
        className="field-control"
      />

      <label htmlFor="cr-msg" className="mt-4 mb-1.5 block text-[12.5px] font-semibold">
        ข้อความถึงลูกค้า <span className="font-normal text-muted-foreground">(ไม่บังคับ)</span>
      </label>
      <textarea
        id="cr-msg"
        rows={3}
        value={message}
        onChange={(e) => setMessage(e.target.value)}
        placeholder="เช่น รบกวนดูสีและตัวอักษรหน้าแรก ติดตรงไหนคอมเมนต์ไว้ได้เลย"
        className="field-control h-auto resize-y py-2.5 leading-relaxed"
      />

      <label htmlFor="cr-days" className="mt-4 mb-1.5 block text-[12.5px] font-semibold">
        ลิงก์หมดอายุใน
      </label>
      <select
        id="cr-days"
        value={days}
        onChange={(e) => setDays(Number(e.target.value))}
        className="field-control cursor-pointer"
      >
        {[7, 14, 30].map((d) => (
          <option key={d} value={d}>
            {d} วัน
          </option>
        ))}
      </select>

      <label htmlFor="cr-pass" className="mt-4 mb-1.5 block text-[12.5px] font-semibold">
        รหัสผ่านของลิงก์ <span className="font-normal text-muted-foreground">(ไม่บังคับ)</span>
      </label>
      <input
        id="cr-pass"
        value={pass}
        onChange={(e) => setPass(e.target.value)}
        placeholder="ใส่ไว้กันลิงก์หลุด แล้วบอกรหัสกับลูกค้าแยกช่องทาง"
        className="field-control"
      />
      <p className="mt-1.5 text-[11.5px] text-muted-foreground">
        ตั้งไว้แล้วลูกค้าต้องใส่รหัสก่อนเปิดดูงาน · เว้นว่างคือใช้ตัวลิงก์เป็นกุญแจเหมือนเดิม
      </p>
    </Sheet>
  );
}

function KindIcon({ kind }: { kind: ReviewFileKind }) {
  const cls = "grid size-8 flex-none place-items-center rounded-[9px] bg-accent text-primary";
  if (kind === "link")
    return (
      <span className={cls}>
        <LinkIcon className="size-4" />
      </span>
    );
  if (kind === "video")
    return (
      <span className={cls} aria-hidden="true">
        <svg viewBox="0 0 24 24" className="size-4" fill="currentColor">
          <path d="M8 5.5v13l10.5-6.5z" />
        </svg>
      </span>
    );
  return (
    <span className={cls}>
      <FileIcon className="size-4" />
    </span>
  );
}

// ─── รายการคอมเมนต์ (อ่านอย่างเดียว / ติ๊กแก้แล้ว) ────────────────────

export function ClientCommentList({
  round,
  onToggle,
}: {
  round: ReviewRound;
  /** มี = PM ติ๊ก "แก้แล้ว" ได้ */
  onToggle?: (id: string) => void;
}) {
  const byFile = round.files
    .map((f) => ({
      f,
      list: round.comments
        .filter((c) => c.fileId === f.id)
        .sort((a, b) => (a.t ?? -1) - (b.t ?? -1) || (a.pin?.n ?? 0) - (b.pin?.n ?? 0)),
    }))
    .filter((x) => x.list.length > 0);

  if (byFile.length === 0) {
    return <p className="text-[12.5px] text-muted-foreground">ไม่มีคอมเมนต์</p>;
  }
  return (
    <div className="flex flex-col gap-3">
      {byFile.map(({ f, list }) => (
        <section key={f.id}>
          <h4 className="mb-1.5 flex items-center gap-2 text-[12.5px] font-bold">
            <span className="min-w-0 truncate">{f.name}</span>
            <span className="num flex-none rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
              {list.length} จุด
            </span>
          </h4>
          <ul className="flex flex-col gap-1.5">
            {list.map((c) => (
              <li key={c.id} className={`rvc-item ${c.done ? "is-done" : ""}`}>
                {c.frame ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={c.frame} alt="" className="rvc-frame" />
                ) : c.pin ? (
                  <span className="rvc-pin">{c.pin.n}</span>
                ) : null}
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-baseline gap-x-2 text-[11.5px] text-muted-foreground">
                    <b className="num font-semibold text-primary">{commentWhere(c)}</b>
                    <b className="font-semibold text-foreground">{c.author || "ลูกค้า"}</b>
                    <span className="num">{thaiStamp(c.at)} น.</span>
                  </p>
                  <p className="mt-0.5 text-[13px] leading-relaxed break-words whitespace-pre-line">{c.text}</p>
                  {c.attach && (
                    <p className="mt-1 flex items-center gap-2 text-[11.5px] text-muted-foreground">
                      {c.attach.data && (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={c.attach.data} alt="" className="size-10 rounded-md object-cover" />
                      )}
                      แนบ {c.attach.name}
                    </p>
                  )}
                </div>
                {onToggle ? (
                  <label className="flex flex-none cursor-pointer items-center gap-1.5 self-start text-[11.5px] font-semibold text-muted-foreground">
                    <input
                      type="checkbox"
                      checked={Boolean(c.done)}
                      onChange={() => onToggle(c.id)}
                      className="size-4 accent-[var(--success)]"
                    />
                    แก้แล้ว
                  </label>
                ) : (
                  c.done && <span className="tag t-ok flex-none self-start">แก้แล้ว</span>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

// ─── ความเห็นจากลูกค้า ────────────────────────────────────────────

export function ClientFeedbackSheet({ token, onClose }: { token: string; onClose: () => void }) {
  const reviews = useClientReviews();
  const r = findRound(reviews, token);
  const ro = usePmReadOnly();
  const [copied, setCopied] = useState(false);

  if (!r) {
    return (
      <Sheet
        title="ความเห็นจากลูกค้า"
        onClose={onClose}
        footer={
          <button type="button" className="btn glass-thin" onClick={onClose}>
            ปิด
          </button>
        }
      >
        <p className="text-[13px] text-muted-foreground">ไม่พบรอบตรวจงานนี้ในเครื่อง</p>
      </Sheet>
    );
  }

  const st = roundStatus(r);
  const chip = roundChip(r);
  const open = r.comments.filter((c) => !c.done).length;
  const canForward = !ro && st === "submitted" && !r.forwardedAt && !r.closedAt && open > 0;
  const canClose = !ro && st === "approved" && !r.closedAt && !r.forwardedAt;
  const url = reviewUrl(r.token);

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }

  return (
    <Sheet
      title={`ความเห็นจากลูกค้า รอบที่ ${r.round}`}
      onClose={onClose}
      steady
      footer={
        <>
          <button type="button" className="btn glass-thin flex-1 justify-center sm:flex-none" onClick={onClose}>
            ปิด
          </button>
          {canForward && (
            <button
              type="button"
              className="btn solid flex-1 justify-center !bg-destructive !text-white sm:flex-none"
              onClick={() => {
                forwardToTeam(r.token);
                onClose();
              }}
            >
              ส่งให้ทีมแก้ ({open} จุด)
            </button>
          )}
          {canClose && (
            <button
              type="button"
              className="btn solid flex-1 justify-center !bg-[var(--success)] !text-white sm:flex-none"
              onClick={() => {
                closeFromClient(r.token);
                onClose();
              }}
            >
              ปิดงาน
            </button>
          )}
        </>
      }
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className={`tag ${chip.cls}`}>
          <i />
          {chip.text}
        </span>
        <span className="text-[12px] text-muted-foreground">{r.taskName}</span>
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-[12.5px]">
        <div>
          <dt className="text-[11.5px] text-muted-foreground">ส่งเมื่อ</dt>
          <dd className="num font-medium">{thaiStamp(r.createdAt)} น.</dd>
        </div>
        <div>
          <dt className="text-[11.5px] text-muted-foreground">ผู้ตรวจ</dt>
          <dd className="font-medium">{r.contact || "—"}</dd>
        </div>
        <div>
          <dt className="text-[11.5px] text-muted-foreground">ไฟล์</dt>
          <dd className="num font-medium">
            {r.files.length} ไฟล์ · {totalSize(r.files)} · อนุมัติ {r.files.filter((f) => f.approved).length}
          </dd>
        </div>
        <div>
          <dt className="text-[11.5px] text-muted-foreground">
            {r.submittedAt ? "ลูกค้าตอบเมื่อ" : "ลิงก์หมดอายุ"}
          </dt>
          <dd className="num font-medium">
            {r.submittedAt ? `${thaiStamp(r.submittedAt)} น.` : thaiDate(r.expiresAt)}
          </dd>
        </div>
      </dl>

      {st === "open" && r.noLink && (
        <p className="mt-3 text-[12px] text-muted-foreground">
          ลูกค้ายังไม่ได้ส่งความเห็น · ลิงก์และไฟล์ตรวจงานเปิดได้เฉพาะฝ่ายโครงการ
        </p>
      )}

      {st === "open" && !r.noLink && (
        <div className="mt-3 rounded-[12px] border border-border bg-muted px-3 py-2.5">
          <p className="text-[12px] text-muted-foreground">ลูกค้ายังไม่ได้ส่งความเห็น · ลิงก์ตรวจงาน</p>
          <div className="mt-1.5 flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate text-[12.5px]">{url}</code>
            <button type="button" className="btn glass-thin btn-mini flex-none" onClick={copy}>
              {copied ? "คัดลอกแล้ว" : "คัดลอก"}
            </button>
            <button type="button" className="btn glass-thin btn-mini flex-none" onClick={() => openAsClient(r.token)}>
              เปิดดู
            </button>
          </div>
        </div>
      )}

      {r.message && (
        <p className="mt-3 rounded-[12px] bg-accent px-3 py-2 text-[12.5px] leading-relaxed">
          <b className="font-semibold">ข้อความถึงลูกค้า:</b> {r.message}
        </p>
      )}

      <h3 className="mt-4 mb-2 text-[13px] font-semibold">
        คอมเมนต์ {r.comments.length ? `${r.comments.length} จุด` : ""}
      </h3>
      <ClientCommentList round={r} onToggle={ro ? undefined : (id) => toggleCommentDone(r.token, id)} />

      <TeamNotes round={r} readOnly={ro} />

      {canForward && (
        <p className="mt-3 text-[11.5px] text-muted-foreground">
          “ส่งให้ทีมแก้” ส่งเฉพาะจุดที่ยังไม่ได้ติ๊กแก้แล้ว — ทีมเห็นในกล่อง “สิ่งที่ต้องแก้” ของงานนี้
        </p>
      )}
      {r.forwardedAt && (
        <p className="mt-3 text-[12px] text-muted-foreground">
          ส่งให้ทีมแก้เมื่อ {thaiStamp(r.forwardedAt)} น.
        </p>
      )}
      {r.closedAt && (
        <p className="mt-3 text-[12px] text-muted-foreground">ปิดงานเมื่อ {thaiStamp(r.closedAt)} น.</p>
      )}
    </Sheet>
  );
}


// ─── บันทึกของทีมบนไฟล์ (รอบที่ 295) ───────────────────────────────

/*
 * ของเดิมตีกลับงานได้แค่พิมพ์เหตุผลรวมหนึ่งก้อน ชี้จุดบนไฟล์ไม่ได้
 * (เทียบ ERP_Test · Issue #1) กล่องนี้ให้ทีมปักหมุดบนรูปแล้วเขียนบันทึกตรงจุดนั้น
 *
 * บันทึกของทีมเป็นเรื่องภายใน ลูกค้าไม่เห็น — ฐานข้อมูลคัดออกให้ที่ review_open
 * ไม่ใช่ซ่อนที่หน้าจอ
 */
function TeamNotes({ round, readOnly }: { round: ReviewRound; readOnly: boolean }) {
  const me = useProfile();
  const notes = round.comments.filter((c) => c.team);
  const [fileId, setFileId] = useState(round.files[0]?.id ?? "");
  const [pending, setPending] = useState<{ x: number; y: number } | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const file = round.files.find((f) => f.id === fileId);
  const mine = notes.filter((c) => c.fileId === fileId);
  const nextPin = Math.max(0, ...round.comments.filter((c) => c.fileId === fileId).map((c) => c.pin?.n ?? 0)) + 1;

  async function save() {
    if (!file || !text.trim() || busy) return;
    setBusy(true);
    setErr("");
    /* รอผลจริง — ล้างช่องเฉพาะเมื่อบันทึกสำเร็จ ไม่งั้นข้อความที่พิมพ์หายทั้งที่ยังไม่ได้บันทึก (PRJ-P28) */
    const ok = await addTeamNote(round.token, {
      fileId: file.id,
      author: me.name || "ทีมงาน",
      text,
      pin: pending ? { ...pending, n: nextPin } : undefined,
    });
    setBusy(false);
    if (!ok) {
      setErr("บันทึกไม่สำเร็จ ลองใหม่อีกครั้ง");
      return;
    }
    setText("");
    setPending(null);
  }

  return (
    <section className="mt-4 rounded-[12px] border border-border bg-card px-3 py-3">
      <h3 className="text-[13px] font-semibold">
        บันทึกของทีม {notes.length ? `${notes.length} จุด` : ""}
        <span className="ml-2 text-[11.5px] font-normal text-muted-foreground">ลูกค้าไม่เห็นกล่องนี้</span>
      </h3>

      {round.files.length > 1 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {round.files.map((f) => (
            <button
              key={f.id}
              type="button"
              className={`btn btn-mini ${f.id === fileId ? "solid btn-solid" : "glass-thin"}`}
              onClick={() => {
                setFileId(f.id);
                setPending(null);
              }}
            >
              <span className="max-w-[150px] truncate">{f.name}</span>
            </button>
          ))}
        </div>
      )}

      {file && file.kind === "image" && (
        <div className="mt-2.5 flex flex-col items-center">
          <ImageStage
            f={file}
            pins={round.comments.filter((c) => c.fileId === file.id && c.pin)}
            pending={pending}
            nextPin={nextPin}
            active={null}
            readOnly={readOnly}
            onPick={(p) => setPending(p)}
            onPin={() => {}}
          />
          {!readOnly && (
            <p className="mt-1.5 text-[11.5px] text-muted-foreground">
              {pending ? `ปักหมุดที่ ${nextPin} ไว้แล้ว — เขียนบันทึกข้างล่าง` : "กดบนรูปเพื่อปักหมุดตรงจุดที่ต้องการ"}
            </p>
          )}
        </div>
      )}

      {!readOnly && file && (
        <div className="mt-2 flex flex-col gap-2 sm:flex-row">
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={2}
            placeholder={pending ? "บันทึกตรงหมุดนี้ เช่น ขอให้แก้สีปุ่มก่อนส่งลูกค้า" : "บันทึกถึงทีมสำหรับไฟล์นี้"}
            className="field-control flex-1"
          />
          <button type="button" className="btn solid btn-solid flex-none self-start disabled:opacity-45" disabled={!text.trim() || busy} onClick={() => void save()}>
            {busy ? "กำลังบันทึก…" : "บันทึก"}
          </button>
        </div>
      )}
      {err && (
        <p role="alert" className="mt-1.5 text-[12px] font-semibold text-destructive">{err}</p>
      )}

      {mine.length > 0 && (
        <ul className="mt-2.5 flex flex-col gap-1.5">
          {mine.map((c) => (
            <li key={c.id} className="rvc-item">
              {c.pin ? <span className="rvc-pin">{c.pin.n}</span> : null}
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-baseline gap-x-2 text-[11.5px] text-muted-foreground">
                  <b className="font-semibold text-foreground">{c.author || "ทีมงาน"}</b>
                  <span className="num">{thaiStamp(c.at)} น.</span>
                  <span className="tag t-ok">ภายใน</span>
                </p>
                <p className="mt-0.5 text-[13px] leading-relaxed break-words whitespace-pre-line">{c.text}</p>
              </div>
              {!readOnly && c.mine && (
                <button
                  type="button"
                  className="btn glass-thin btn-mini flex-none self-start"
                  onClick={() => delTeamNote(round.token, c.id)}
                >
                  ลบ
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
