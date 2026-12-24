"use client";

/*
 * รายละเอียดโปรเจคหนึ่งโปรเจค (ตามต้นแบบ pm-project.html) — เปิดจากการ์ดโฟลเดอร์ในหน้ารายการโปรเจค
 *
 *   หัวโปรเจค (ชื่อโปรเจค · สถานะ · ความคืบหน้า · วันเริ่ม/ส่งมอบ) + แก้ชื่อโปรเจค (PM-BR-03)
 *   สมาชิกในโปรเจค (นอกกริด สองคอลัมน์ล่างจะได้เริ่มที่ระดับเดียวกัน)
 *   ซ้าย: งานในโปรเจค · แชทโปรเจค
 *   ขวา: เอกสารจากฝ่ายขาย (PM-BR-08) · ไฟล์ล่าสุด · กิจกรรมล่าสุด
 *
 * ปุ่ม "วางแผนงาน" พาไปแก้แผนของโปรเจคนี้ในหน้าจัดคิวงาน
 * ทุกลิงก์ในหน้านี้อยู่ในหน้าของ PM เท่านั้น ไม่พาข้ามไปหน้าของบทบาทอื่น
 */

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { markTalkRead, unreadCount, useTalkRead } from "@/lib/talk-read";
import { latestRound, roundStatus, useClientReviews } from "@/lib/client-review-store";
import { ClientFeedbackSheet, ClientRoundChip, ClientSendSheet } from "./client-review-pm";
import { PmBillingAsk } from "./billing-ask";
import { ProjectChat } from "./project-chat";
import { AddDocButton, AddDocsDialog, docSub, RemoveDocDialog } from "./pm-project-tools";
import { openProjectDoc } from "@/lib/project-docs";
import { useHydrated } from "@/lib/pwa";
import type { PresalesRequest, PresalesRound } from "@/lib/crm-data";
import { useCrm } from "@/lib/crm-store";
import { baht, bkkStamp, daysBetween, initials, thaiDate, thaiStamp, todayIso } from "@/lib/format";
import {
  isRef,
  planHref,
  lastSub,
  projName,
  projectMembers,
  projectProgress,
  roleLabel,
  serviceLabel,
  TASK_STATUS,
  WAIT_KIND_LABEL,
  type InboxJob,
  type Project,
  type TaskFile,
  type TaskStatus,
} from "@/lib/pm-data";
import { manualWaitDays } from "@/lib/task-deps";
import {
  clearPlanDraft,
  closeProject,
  memberOf,
  nudgeTask,
  renameProject,
  taskTalks,
  transferProject,
  usePm,
  usePmRoster,
  type TaskTalk,
} from "@/lib/pm-store";
import { hrPos } from "@/lib/hr-data";
import { useHr } from "@/lib/hr-store";
import { ChevronLeftIcon, FileIcon, LinkIcon, PlanBoardIcon } from "./icons";
import { Sheet } from "./lead-dialogs";
import { QuotationPreview } from "./pm-docs";
import { ReadOnlyNote, usePmReadOnly } from "./pm-readonly";
import { isCanva, isCanvaUrl, ProposalDialog } from "./proposal-doc";
import { ConfirmDialog } from "./confirm-dialog";

/* สีแถบบนการ์ดงานตามสถานะ (ตามต้นแบบ) */
const STATUS_COLOR: Record<TaskStatus, string> = {
  todo: "var(--neutral)",
  doing: "var(--warning)",
  sent: "var(--info)",
  revise: "var(--destructive)",
  wait: "var(--info)",
  done: "var(--success)",
};

export function PmProjectPage({ pj }: { pj: string }) {
  const pm = usePm();
  /* ลิงก์เก่าส่งเลขที่ดีลมา — isRef หาเจอทั้งเลขโปรเจคและเลขดีล */
  const project = pm.projects.find((p) => isRef(p, pj));

  if (!project) {
    return (
      <div className="space-y-4">
        <div className="bar">
          <div>
            <h1>ไม่พบโปรเจค</h1>
            <p>เลขที่โปรเจค {pj} ไม่มีในระบบ หรือยังไม่ได้ยืนยันแผนงาน</p>
          </div>
        </div>
        <section className="glass rounded-[15px] px-5 py-14 text-center">
          <p className="text-[13.5px] text-muted-foreground">
            โปรเจคเกิดขึ้นเมื่อ PM ยืนยันแผนงานแล้วเท่านั้น
          </p>
          <Link href="/pm/projects" className="btn solid btn-solid mt-5 inline-flex">
            กลับไปหน้าโปรเจค
          </Link>
        </section>
      </div>
    );
  }

  return <Detail project={project} />;
}

/** รูปกลุ่มบนหัวหน้าแชท */

/** ไอคอนปุ่มแชทลอยบนมือถือ */

function Detail({ project }: { project: Project }) {
  /* ปิดงาน (รอบที่ 132) — ข้อความบอกเหตุเมื่อปิดไม่ได้ */
  const [closeMsg, setCloseMsg] = useState("");
  const [closing, setClosing] = useState(false);
  /* ปิดงานแล้วเปิดกลับไม่ได้ — ต้องถามยืนยันก่อน (PRJ-P17) */
  const [askClose, setAskClose] = useState(false);
  const today = todayIso();
  /* ร่างแผนของโปรเจคนี้ที่ PM ยังไม่ได้ยืนยัน — คนอื่นที่เปิดโปรเจคต้องเห็นว่ามีร่างค้างอยู่ */
  const draft = usePm().drafts[project.pj];
  const pr = projectProgress(project);
  /* โปรเจคที่ยืนยันแผนตอนยังไม่มีเฟส ไม่มีวันส่งมอบ — นับวันไม่ได้ ไม่ใช่ว่าเลยกำหนด */
  const hasDue = Boolean(project.due);
  const left = hasDue ? daysBetween(today, project.due) : 0;
  const late = hasDue && project.status === "running" && left < 0;

  /* มือถือ: แชทโปรเจคเป็นปุ่มลอยมุมขวาล่าง กดแล้วเปิดหน้าต่างแชท
     (ต้นแบบ pm-project.html บล็อก pd-chat 1 ต.ค. 2569) — จอแคบมีที่ไม่พอให้แชทยาวอยู่ในหน้า */
  const [renaming, setRenaming] = useState(false);
  const title = projName(project);
  /* GM เปิดดูได้อย่างเดียว — ซ่อนปุ่มแก้ชื่อและช่องแชท (ต้นแบบ pm-project.html?as=gm) */
  const ro = usePmReadOnly();
  const [transferring, setTransferring] = useState(false);
  const lastTransfer = project.transfers?.[project.transfers.length - 1];

  const status =
    project.status === "cancelled"
      ? { text: "ยกเลิก", cls: "t-miss" }
      : project.status === "done"
      ? { text: "ส่งมอบแล้ว", cls: "t-ok" }
      : late
        ? { text: `เลยกำหนด ${Math.abs(left)} วัน`, cls: "t-late" }
        : { text: "กำลังดำเนินการ", cls: "t-info" };

  return (
    <div className={`space-y-4 ${ro ? "ro-gm" : ""}`}>
      <div className="bar">
        <div className="min-w-0">
          <p className="mb-1 text-xs text-muted-foreground">
            <Link href="/pm/projects" className="hover:text-primary">
              โปรเจค
            </Link>
            <span className="mx-1.5">/</span>
            <b className="font-semibold text-foreground">{project.cus}</b>
          </p>
          <h1>{title}</h1>
        </div>
        <div className="tools w-full flex-wrap sm:w-auto">
          {/* มือถือ: สองปุ่มแบ่งครึ่งแถว สูงพอให้นิ้วกด */}
          <Link href="/pm/projects" className="btn glass-thin max-sm:h-10 max-sm:flex-1 max-sm:justify-center">
            <ChevronLeftIcon className="size-[15px]" strokeWidth={2.2} />
            กลับไปหน้าโปรเจค
          </Link>
          <Link
            href={planHref(project.pj)}
            className="btn solid btn-solid max-sm:h-10 max-sm:flex-1 max-sm:justify-center"
          >
            <PlanBoardIcon className="size-3.5" strokeWidth={2} />
            {/* GM เข้าหน้าแผนได้แต่แก้ไม่ได้ — ป้ายจึงบอกตามจริงว่าเข้าไปดู ไม่ใช่เข้าไปวาง */}
            {ro ? "ดูแผนงาน" : "วางแผนงาน"}
          </Link>
        </div>
      </div>
      <ReadOnlyNote />

      {draft && (
        <div className="flex flex-wrap items-center gap-2.5 rounded-[10px] bg-[var(--warning-soft)] px-3.5 py-[9px] text-[12.5px] font-semibold text-[var(--warning)]">
          <span className="min-w-0 flex-1">
            มีร่างแผนงานที่ยังไม่ยืนยัน · แก้ล่าสุด {thaiStamp(draft.at)} น. โดย {draft.by}
          </span>
          {/* ทิ้งร่างที่ค้างไว้ได้โดยไม่ต้องเข้าไปบันทึกทั้งแผน (PRJ-P14) · GM ดูอย่างเดียวไม่มีปุ่ม */}
          {!ro && (
            <button
              type="button"
              className="btn glass-thin btn-mini shrink-0"
              title="ทิ้งร่างแผนที่ยังไม่ยืนยัน แล้วกลับไปใช้แผนที่ใช้อยู่"
              onClick={() => void clearPlanDraft(project.pj)}
            >
              ทิ้งร่าง
            </button>
          )}
        </div>
      )}

      {/* 1. หัวโปรเจค — ไปถึงไหนแล้ว · เหลือเวลาเท่าไร */}
      <section className="glass grid gap-6 rounded-[16px] px-[22px] py-[18px] max-sm:gap-4 max-sm:px-4 lg:grid-cols-[minmax(0,1.4fr)_216px_232px] lg:items-center">
        <div className="min-w-0">
          <span className={`tag ${status.cls}`}>
            <i />
            {status.text}
          </span>
          <p className="mt-[9px] flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[19px] font-extrabold">
            {title}
            {/* ชื่อโปรเจค PM ตั้งและแก้เองได้ ส่วนลูกค้า บริการ ขอบเขตมาจากดีล (PM-BR-03) */}
            <button
              type="button"
              data-ceo-hide
              onClick={() => setRenaming(true)}
              className="rounded-[8px] border border-border px-2 py-0.5 text-[11.5px] font-semibold text-muted-foreground hover:border-primary hover:text-primary max-sm:px-3 max-sm:py-1.5"
            >
              แก้ชื่อโปรเจค
            </button>
          </p>
          {/* โปรเจคมีเจ้าของคนเดียว — บอกให้ชัดว่าตอนนี้ใครดูแล แล้วโอนต่อได้จากตรงนี้ */}
          <p className="mt-[5px] flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-muted-foreground">
            ผู้ดูแลโปรเจค <b className="font-semibold text-foreground">{project.pm}</b>
            {project.status === "running" && (
              <button
                type="button"
                data-ceo-hide
                data-ro-hide
                onClick={() => setTransferring(true)}
                className="rounded-[8px] border border-border px-2 py-0.5 text-[11.5px] font-semibold text-muted-foreground hover:border-primary hover:text-primary max-sm:px-3 max-sm:py-1.5"
              >
                โอนโปรเจค
              </button>
            )}
          </p>
          {lastTransfer && (
            <p className="mt-[3px] text-[12px] text-muted-foreground">
              โอนล่าสุด {thaiDate(lastTransfer.at.slice(0, 10))} · {lastTransfer.from} → {lastTransfer.to} ·{" "}
              {lastTransfer.why}
            </p>
          )}
          <p className="mt-[3px] text-[12.5px] font-semibold text-muted-foreground">
            ลูกค้า {project.cus}
            {project.service ? ` · บริการ ${serviceLabel(project.service)}` : ""}
          </p>
          <p className="mt-[3px] text-[13px] text-muted-foreground">{project.scope}</p>
          {/* ปิดงานเป็นเรื่องที่ PM กดเอง (รอบที่ 132 · เจ้าของสั่ง 25 พ.ย. 2569)
              งาน DM ต้องยิงแอดครบก่อน ฐานข้อมูลกันไว้อีกชั้นและส่งเหตุผลกลับมาบอก */}
          {project.status === "running" && !ro && (
            <div className="mt-2.5">
              <button
                type="button"
                className="btn glass-thin btn-mini"
                disabled={closing}
                onClick={() => {
                  setCloseMsg("");
                  setAskClose(true);
                }}
              >
                ปิดงาน
              </button>
              {closeMsg && (
                <p className="mt-1.5 text-[12px] font-semibold text-destructive">{closeMsg}</p>
              )}
              <ConfirmDialog
                open={askClose}
                title="ปิดงานโปรเจคนี้"
                description={`ปิดงาน "${projName(project)}" แล้วโปรเจคจะย้ายไปกลุ่ม "ส่งมอบแล้ว"`}
                detail="ปิดแล้วเปิดกลับไม่ได้"
                confirmLabel="ปิดงาน"
                tone="destructive"
                onConfirm={() => {
                  setAskClose(false);
                  setClosing(true);
                  void closeProject(project.pj).then((r) => {
                    setClosing(false);
                    if (!r.ok) setCloseMsg(r.message);
                  });
                }}
                onCancel={() => setAskClose(false)}
              />
            </div>
          )}
          {/* ดีลถูกยกเลิกหลังลูกค้าจ่ายเงิน — ไม่คืนเงิน ทำงานต่อเท่าที่จ่าย (รอบที่ 140) */}
          {project.workCap != null && project.status !== "cancelled" && (
            <p className="mt-2 rounded-[11px] border border-[rgba(180,99,11,.25)] bg-[var(--warning-soft)] px-3.5 py-2.5 text-[12.5px] leading-relaxed text-[var(--warning)]">
              ดีลถูกยกเลิกแล้ว แต่ลูกค้าจ่ายมา <b className="num font-bold">{baht(project.workCap)}</b> บาท —
              ไม่คืนเงิน ทำงานต่อให้พอดีกับยอดที่จ่าย แล้วกดปิดงาน
              {project.cap?.why ? ` · ${project.cap.why}` : ""}
            </p>
          )}
          {project.status === "cancelled" && (
            /* ดีลถูกยกเลิก — บอกว่าใครยกเลิก เมื่อไร และเพราะอะไร ทีมจะได้ไม่ทำงานต่อ */
            <p className="mt-2 text-[12.5px] text-muted-foreground">
              ยกเลิกเมื่อ {thaiDate(project.cancelled?.at.slice(0, 10) ?? "")} โดย {project.cancelled?.by || "—"} ·{" "}
              {project.cancelled?.why ?? ""}
            </p>
          )}
        </div>

        <div className="min-w-0">
          <p className="flex items-baseline justify-between gap-2.5">
            <span className="text-[11.5px] font-semibold text-muted-foreground">ความคืบหน้า</span>
            <b className="num text-xl font-extrabold text-primary">{pr.pct}%</b>
          </p>
          <span className="mt-[7px] block h-2 overflow-hidden rounded-lg bg-muted">
            <i className="block h-full rounded-lg bg-primary" style={{ width: `${pr.pct}%` }} />
          </span>
          <p className="num mt-[5px] text-[11.5px] text-muted-foreground">
            {pr.done} จาก {pr.all} งาน
          </p>
        </div>

        <div className="grid min-w-0 grid-cols-2 gap-3.5">
          <div>
            <p className="text-[11px] font-bold text-muted-foreground">เริ่มโครงการ</p>
            <p className="num mt-[3px] text-[13.5px] font-bold">{thaiDate(project.start)}</p>
          </div>
          <div>
            <p className="text-[11px] font-bold text-muted-foreground">กำหนดส่งมอบ</p>
            <p className="num mt-[3px] text-[13.5px] font-bold">{thaiDate(project.due)}</p>
            <p className="num mt-0.5 text-[11px] text-muted-foreground">
              {project.status === "cancelled"
                ? "ยกเลิก งานหยุด"
                : project.status === "done"
                ? "ปิดงานแล้ว"
                : !hasDue
                  ? "ยังไม่มีแผนงาน จึงยังไม่มีวันส่งมอบ"
                  : left < 0
                  ? `เลยกำหนด ${Math.abs(left)} วัน`
                  : `เหลืออีก ${left} วัน`}
            </p>
          </div>
        </div>
      </section>

      <Members project={project} />

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0 space-y-5">
          <Tasks project={project} today={today} count={pr.all} />
        </div>
        <aside className="min-w-0 space-y-5">
          {/* ต่อบริการเดิม — ลูกค้าติดต่อ PM เอง แจ้งบัญชีออกเอกสารได้เลย (รอบที่ 139) */}
          <PmBillingAsk pj={project.pj} service={project.service} hasCustomer={project.hasCustomer !== false} readOnly={ro} />
          <SalesDocs project={project} />
          <RecentFiles project={project} />
          <RecentActs project={project} />
        </aside>
      </div>

      {/* แชทโปรเจคเป็นปุ่มลอยมุมขวาล่าง เปิดหน้าต่างแชทแบบเว็บทั่วไป ทุกขนาดจอ
          จอคอมเป็นกล่องลอยเหนือปุ่ม · มือถือเต็มจอ — คอมโพเนนต์กลางใช้ร่วมกับหน้างานที่ได้รับของทีม
          (ยกมาจากระบบต้นฉบับ ERP_Test 6 ต.ค. 2569 แทนแชทในหน้าเดิมที่ทีมเปิดไม่ได้) */}
      <ProjectChat project={project} title={title} />

      {renaming && <RenameDialog project={project} onClose={() => setRenaming(false)} />}
      {transferring && <TransferDialog project={project} onClose={() => setTransferring(false)} />}
    </div>
  );
}

// ─── โอนโปรเจค ────────────────────────────────────────────────────
/*
 * โอนโปรเจคให้คนใหม่ (Proposal · PM — Transfer Project)
 * รับโอนได้เฉพาะ PM, SA และ BD — ข้อเสนอโครงการเขียนไว้แค่ SA แต่เจ้าของสั่งเพิ่ม BD (5 ต.ค. 2569)
 * เพราะ BD ก็รับงานโปรเจคเหมือนกัน (docs/ตำแหน่งและหน้าที่.md)
 * ต้องใส่เหตุผลเสมอ เพราะเป็นการเปลี่ยนตัวคนรับผิดชอบ ไม่ใช่แก้ข้อมูลเฉย ๆ
 */
const TRANSFER_POS = ["pm", "sa", "bd"];

function TransferDialog({ project, onClose }: { project: Project; onClose: () => void }) {
  /* รายชื่อผู้รับโอนจากทะเบียนจริง (PRJ-P02/P36) — บัญชี PM อ่าน hr.emp ได้แค่แถวตัวเอง รายการจึงว่าง */
  const roster = usePmRoster();
  const people = roster.filter((r) => TRANSFER_POS.includes(r.posKey) && r.name !== project.pm);
  /* เลือกด้วยรหัสพนักงาน (empNo) ไม่ใช่ชื่อ — ชื่อซ้ำกันได้ และต้องย้าย pm_id ด้วย (PRJ-P10) */
  const [toEmp, setToEmp] = useState("");
  const [why, setWhy] = useState("");
  const [touched, setTouched] = useState(false);
  const pick = people.find((r) => r.empNo === toEmp);
  const missTo = !pick;
  const missWhy = !why.trim();

  function save() {
    setTouched(true);
    if (missTo || missWhy || !pick) return;
    transferProject(project.pj, pick.name, why, project.pm, pick.empNo);
    onClose();
  }

  return (
    <Sheet
      title="โอนโปรเจค"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn glass-thin" onClick={onClose}>
            ยกเลิก
          </button>
          <button type="button" className="btn solid btn-solid" onClick={save}>
            โอนโปรเจค
          </button>
        </>
      }
    >
      <p className="text-[13px] leading-relaxed text-muted-foreground">
        โปรเจคมีเจ้าของได้คนเดียว โอนแล้ว <b className="font-semibold text-foreground">{project.pm}</b>{" "}
        จะไม่ได้เป็นผู้ดูแลโปรเจคนี้อีก · งานย่อยและคนที่ถูกมอบหมายไว้แล้วไม่เปลี่ยน
      </p>

      <label className="mt-4 block text-[12.5px] font-semibold">โอนให้</label>
      {people.length === 0 ? (
        <p className="mt-1.5 text-[12.5px] text-muted-foreground">
          ยังไม่มีพนักงานตำแหน่ง PM หรือ SA คนอื่นในทะเบียน
        </p>
      ) : (
        <select
          value={toEmp}
          aria-label="โอนให้"
          onChange={(e) => setToEmp(e.target.value)}
          className="field-control mt-1.5 cursor-pointer"
        >
          <option value="">— เลือกผู้ดูแลคนใหม่ —</option>
          {people.map((r) => (
            <option key={r.empNo} value={r.empNo}>
              {r.name} · {hrPos(r.posKey).label}
            </option>
          ))}
        </select>
      )}
      {touched && missTo && (
        <p className="mt-1.5 text-[12px] font-semibold text-destructive">เลือกผู้ดูแลคนใหม่ก่อน</p>
      )}

      <label className="mt-4 block text-[12.5px] font-semibold">เหตุผลที่โอน</label>
      <textarea
        value={why}
        aria-label="เหตุผลที่โอน"
        onChange={(e) => setWhy(e.target.value)}
        placeholder="โอนหลังตกลงกันแล้ว เขียนไว้ให้คนอื่นย้อนดูได้ว่าเพราะอะไร"
        className="field-control mt-1.5 h-[84px] resize-y py-2.5 leading-relaxed"
      />
      {touched && missWhy && (
        <p className="mt-1.5 text-[12px] font-semibold text-destructive">ใส่เหตุผลก่อนโอน</p>
      )}
    </Sheet>
  );
}

// ─── แก้ชื่อโปรเจค ─────────────────────────────────────────────────

function RenameDialog({ project, onClose }: { project: Project; onClose: () => void }) {
  const [value, setValue] = useState(project.name ?? "");
  const [err, setErr] = useState(false);
  function save() {
    const v = value.trim();
    if (!v) {
      setErr(true);
      return;
    }
    renameProject(project.pj, v);
    onClose();
  }
  return (
    <Sheet
      title="แก้ชื่อโปรเจค"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn glass-thin" onClick={onClose}>
            ปิด
          </button>
          <button type="button" className="btn solid btn-solid" onClick={save}>
            บันทึกชื่อ
          </button>
        </>
      }
    >
      <label htmlFor="nmIn" className="mb-1.5 block text-[12.5px] font-semibold text-muted-foreground">
        ชื่อโปรเจค
      </label>
      <input
        id="nmIn"
        autoFocus
        value={value}
        onChange={(e) => {
          setValue(e.target.value);
          setErr(false);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") save();
        }}
        placeholder="เช่น เว็บไซต์องค์กร เอ็มเทค"
        autoComplete="off"
        className="field-control w-full rounded-[11px] text-[13.5px]"
        style={{ height: 40 }}
      />
      {err && <p className="mt-1.5 text-[12px] font-semibold text-destructive">ใส่ชื่อโปรเจคก่อนบันทึก</p>}
      <p className="mt-2.5 text-[12px] text-muted-foreground">
        ลูกค้า {project.cus} · ขอบเขตงาน {project.scope}
      </p>
    </Sheet>
  );
}

// ─── เอกสารจากฝ่ายขาย (PM-BR-08 ติดมากับงานทั้งชุดตอนรับชำระงวดแรก) ─────────

type SalesDoc = {
  k: "pdf" | "canva" | "link" | "img" | "xlsx";
  name: string;
  from: string;
  at: string;
  url?: string;
  /** เปิดอะไรเมื่อกดดู */
  open: { t: "quo" } | { t: "round"; req: PresalesRequest; round: PresalesRound } | { t: "file" };
};

function docKindOf(name: string): SalesDoc["k"] {
  const x = name.toLowerCase();
  if (/^https?:\/\//.test(x)) return "link";
  if (/\.(png|jpe?g|gif|webp|svg)$/.test(x)) return "img";
  if (/\.(xlsx?|csv)$/.test(x)) return "xlsx";
  return "pdf";
}

function sdocKind(k: SalesDoc["k"]) {
  return k === "canva"
    ? "ลิงก์ Canva"
    : k === "link"
      ? "ลิงก์"
      : k === "img"
        ? "รูปภาพ"
        : k === "xlsx"
          ? "ไฟล์ Excel"
          : "ไฟล์ PDF";
}

function SalesDocs({ project }: { project: Project }) {
  const crm = useCrm();
  const ro = usePmReadOnly();
  const [open, setOpen] = useState<SalesDoc | null>(null);
  /* เอกสารอื่นที่ PM/GM แนบเพิ่มให้ทีมเห็น (ยกมาจากระบบต้นฉบับ) */
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const extra = project.docs ?? [];

  /* ชุดเดียวกับหน้าขายและคำขอก่อนการขาย — ใบเสนอราคา · สัญญา · ข้อเสนอทุกรอบ · ไฟล์จากลูกค้า */
  const deal = crm.deals.find((d) => d.no === project.deal);
  const quo = crm.quotations.find((q) => q.no === (deal?.quotationNo || project.quo));
  const list: SalesDoc[] = [];
  if (quo || project.quo) {
    list.push({
      k: "pdf",
      name: `ใบเสนอราคา ${quo?.no ?? project.quo}`,
      from: "ขอบเขตงานยึดตามใบนี้",
      at: quo?.issued ?? "",
      open: { t: "quo" },
    });
  }
  for (const c of deal?.contracts ?? []) {
    list.push({
      k: c.kind === "link" ? "link" : docKindOf(c.name),
      name: c.name,
      from: `สัญญา${c.no ? ` ${c.no}` : ""}${c.signed ? ` เซ็น ${thaiDate(c.signed)}` : ""}`,
      at: c.at,
      url: c.url,
      open: { t: "file" },
    });
  }
  /* ใบเสนอราคาที่ไม่ได้ออกจากลิงก์ ?ps= จะไม่มีเลขคำขอ — ใช้ข้อเสนอที่ติดมากับใบงานตอนรับงานแทน */
  const ps = quo?.ps || project.source?.proposal?.no;
  const req = ps ? crm.presales.find((r) => r.no === ps) : undefined;
  if (ps) {
    const rounds = crm.presalesRounds.filter((r) => r.requestNo === ps).sort((a, b) => b.round - a.round);
    const top = rounds[0]?.round;
    for (const r of rounds) {
      list.push({
        k: r.url ? (isCanvaUrl(r.url) ? "canva" : "link") : "pdf",
        name: r.file,
        from: `ข้อเสนอรอบที่ ${r.round}${r.round === top ? " (ฉบับล่าสุด)" : ""}`,
        at: r.at,
        url: r.url,
        open: req ? { t: "round", req, round: r } : { t: "file" },
      });
    }
    for (const f of req?.attachments ?? []) {
      const k = docKindOf(f);
      list.push({
        k,
        name: k === "link" ? "เว็บไซต์เดิมของลูกค้า" : f,
        from: "ไฟล์จากลูกค้า",
        at: "",
        url: k === "link" ? f : undefined,
        open: { t: "file" },
      });
    }
  }

  return (
    <section>
      <div className="flex items-start justify-between gap-2">
        <BlockTitle count={String(list.length + extra.length)}>เอกสารจากฝ่ายขาย</BlockTitle>
        {!ro && <AddDocButton className="h-7 px-2 max-sm:h-9" onClick={() => setAdding(true)} />}
      </div>
      <ul className="overflow-hidden rounded-[14px] border border-border bg-card">
        {extra.map((d) => (
          <FileRow
            key={`x-${d.n}`}
            kind={d.url ? "link" : "pdf"}
            name={d.n}
            sub={["เอกสารแนบของโปรเจค", docSub(d)]}
            tag={d.url ? "ลิงก์" : "เอกสารแนบ"}
          >
            {d.url ? (
              <a href={d.url} target="_blank" rel="noreferrer" className="btn glass-thin h-7 px-2.5 text-[11.5px] max-sm:h-9 max-sm:px-3">
                เปิด
              </a>
            ) : d.path || d.fileId ? (
              /* เปิดจากถังของระบบก่อน ไม่มีที่อยู่ในถังค่อยเปิดไฟล์ที่เก็บไว้ในเครื่อง */
              <button
                type="button"
                className="btn glass-thin h-7 px-2.5 text-[11.5px] max-sm:h-9 max-sm:px-3"
                onClick={() => void openProjectDoc(d)}
              >
                เปิด
              </button>
            ) : (
              <span className="text-[11.5px] text-muted-foreground">แนบไว้ให้ทีม</span>
            )}
            {!ro && (
              <button
                type="button"
                className="btn glass-thin h-7 px-2.5 text-[11.5px] text-destructive max-sm:h-9 max-sm:px-3"
                onClick={() => setRemoving(d.n)}
              >
                เอาออก
              </button>
            )}
          </FileRow>
        ))}
        {list.length === 0 && extra.length === 0 ? (
          <li className="px-3.5 py-3 text-[12.5px] text-muted-foreground">ยังไม่มีเอกสารจากฝ่ายขาย</li>
        ) : (
          list.map((x, i) => {
            const link = x.k === "link" || x.k === "canva";
            return (
              <FileRow
                key={`${x.name}-${i}`}
                kind={link ? "link" : x.k === "img" ? "image" : "pdf"}
                name={x.name}
                sub={[x.from, x.at ? thaiDate(x.at) : ""]}
                tag={sdocKind(x.k)}
              >
                {link && x.url ? (
                  <a href={x.url} target="_blank" rel="noreferrer" className="btn glass-thin h-7 px-2.5 text-[11.5px] max-sm:h-9 max-sm:px-3">
                    เปิด
                  </a>
                ) : (
                  <button type="button" className="btn glass-thin h-7 px-2.5 text-[11.5px] max-sm:h-9 max-sm:px-3" onClick={() => setOpen(x)}>
                    {link ? "เปิด" : "ดู"}
                  </button>
                )}
              </FileRow>
            );
          })
        )}
      </ul>

      {adding && <AddDocsDialog pj={project.pj} onClose={() => setAdding(false)} />}
      <RemoveDocDialog
        pj={project.pj}
        name={removing}
        fileId={extra.find((d) => d.n === removing)?.fileId}
        onClose={() => setRemoving(null)}
      />

      {open?.open.t === "quo" && (
        <Sheet
          wide
          title={open.name}
          onClose={() => setOpen(null)}
          footer={
            <button type="button" className="btn glass-thin" onClick={() => setOpen(null)}>
              ปิด
            </button>
          }
        >
          <QuotationPreview job={project.source ?? jobOf(project, crm)} />
        </Sheet>
      )}
      {open?.open.t === "round" && !isCanva(open.open.round) && (
        <ProposalDialog
          request={open.open.req}
          round={open.open.round}
          customerName={project.cus}
          onClose={() => setOpen(null)}
        />
      )}
      {open && (open.open.t === "file" || (open.open.t === "round" && isCanva(open.open.round))) && (
        <FileNotice name={open.name} onClose={() => setOpen(null)} />
      )}
    </section>
  );
}

/*
 * โปรเจคตั้งต้นไม่มีงานตอนรับเข้ามา (source) — ประกอบใบเสนอราคาจากข้อมูลฝ่ายขายแทน
 * เป็นสำเนาอ่านอย่างเดียวเหมือนตอนเปิดจากงานเข้าใหม่
 */
function jobOf(p: Project, crm: ReturnType<typeof useCrm>): InboxJob {
  const q = crm.quotations.find((x) => x.no === p.quo);
  const c = crm.customers.find((x) => x.code === q?.customerCode);
  return {
    pj: p.pj,
    bill: p.bill,
    deal: p.deal,
    service: p.service,
    cus: p.cus,
    quo: p.quo,
    quoDate: q?.issued ?? p.start,
    net: p.net,
    seqs: 1,
    paidAt: p.start,
    sentAt: p.start,
    scope: p.scope,
    items: [],
    due: p.due,
    stage: "plan",
    planStart: p.start,
    planEnd: p.due,
    durationDays: daysBetween(p.start, p.due),
    phases: [],
    contact: c?.contact ?? "—",
    phone: c?.phone ?? "—",
    taxId: c?.taxId ?? "—",
    address: c?.address ?? "—",
    terms: q?.terms ?? "—",
    validDays: q?.validDays ?? 30,
  };
}

/** ยังไม่มีที่เก็บไฟล์จริง — บอกชื่อไฟล์ที่จะเปิดไว้ก่อน (ต้นแบบใช้ alert) */
function FileNotice({ name, onClose }: { name: string; onClose: () => void }) {
  return (
    <Sheet
      title="เปิดดูไฟล์"
      onClose={onClose}
      footer={
        <button type="button" className="btn glass-thin" onClick={onClose}>
          ปิด
        </button>
      }
    >
      <p className="text-[13.5px] font-semibold break-words">{name}</p>
      <p className="mt-2 text-[12.5px] text-muted-foreground">
        ยังไม่ได้ต่อที่เก็บไฟล์จริง เปิดตัวไฟล์ได้เมื่อระบบต่อ backend แล้ว
      </p>
    </Sheet>
  );
}

/** แถวไฟล์ในคอลัมน์ขวา — ไอคอนตามชนิด ชื่อ บรรทัดรอง ป้ายชนิด แล้วปุ่ม */
function FileRow({
  kind,
  name,
  sub,
  tag,
  children,
}: {
  kind: TaskFile["k"];
  name: string;
  sub: string[];
  tag?: string;
  children: React.ReactNode;
}) {
  return (
    <li className="flex items-center gap-2.5 border-b border-border px-3.5 py-2.5 last:border-b-0">
      <span
        className={`grid size-8 flex-none place-items-center rounded-[9px] ${
          kind === "image"
            ? "bg-[var(--info-soft)] text-[var(--info)]"
            : kind === "link"
              ? "bg-[var(--success-soft)] text-[var(--success)]"
              : "bg-accent text-primary"
        }`}
      >
        {kind === "link" ? (
          <LinkIcon className="size-3.5" strokeWidth={2} />
        ) : (
          <FileIcon className="size-3.5" strokeWidth={2} />
        )}
      </span>
      <span className="min-w-0 flex-1">
        <b className="block truncate text-[12.5px] font-semibold" title={name}>
          {name}
        </b>
        <em className="flex flex-wrap gap-x-2 text-[11px] text-muted-foreground not-italic">
          {sub.filter(Boolean).map((x) => (
            <span key={x}>{x}</span>
          ))}
        </em>
      </span>
      {tag && (
        <span className="hidden flex-none rounded-full bg-muted px-2 py-0.5 text-[10.5px] font-semibold text-muted-foreground sm:inline">
          {tag}
        </span>
      )}
      <span className="flex flex-none gap-1">{children}</span>
    </li>
  );
}

// ─── ไฟล์ล่าสุด ─────────────────────────────────────────────────────

function RecentFiles({ project }: { project: Project }) {
  const [open, setOpen] = useState<string | null>(null);
  /* ไฟล์ส่งงานของทุกงาน + ไฟล์ที่ส่งในแชทโปรเจค — ใหม่สุดก่อน แสดงเฉพาะล่าสุดไม่ให้หน้าแน่น */
  const all = [
    ...project.tasks.flatMap((t) => t.files.map((f) => ({ f, where: t.name }))),
    ...(project.files ?? []).map((f) => ({ f, where: "แชทโปรเจค" })),
  ].sort((a, b) => b.f.at.localeCompare(a.f.at));
  const show = all.slice(0, 5);
  return (
    <section>
      <BlockTitle>ไฟล์ล่าสุด</BlockTitle>
      <ul className="overflow-hidden rounded-[14px] border border-border bg-card">
        {show.length === 0 ? (
          <li className="px-3.5 py-3 text-[12.5px] text-muted-foreground">ยังไม่มีไฟล์ส่งงาน</li>
        ) : (
          <>
            {show.map(({ f, where }, i) => (
              <FileRow key={`${f.n}-${i}`} kind={f.k} name={f.n} sub={[where, thaiDate(f.at)]}>
                <button type="button" className="btn glass-thin h-7 px-2.5 text-[11.5px] max-sm:h-9 max-sm:px-3" onClick={() => setOpen(f.n)}>
                  {f.k === "link" ? "เปิด" : "ดู"}
                </button>
                {f.k !== "link" && (
                  <button type="button" className="btn glass-thin h-7 px-2.5 text-[11.5px] max-sm:h-9 max-sm:px-3" onClick={() => setOpen(f.n)}>
                    โหลด
                  </button>
                )}
              </FileRow>
            ))}
            {all.length > show.length && (
              <li className="px-3.5 py-2.5 text-[11.5px] text-muted-foreground">
                และอีก {all.length - show.length} ไฟล์ในงานแต่ละชิ้น
              </li>
            )}
          </>
        )}
      </ul>
      {open && <FileNotice name={open} onClose={() => setOpen(null)} />}
    </section>
  );
}

// ─── กิจกรรมล่าสุด ───────────────────────────────────────────────────

/* ไอคอนตามชนิดกิจกรรม (ต้นแบบ AK) — เพิ่มไฟล์ · ข้อความ · อัปเดตสถานะ · ส่งงาน */
const ACT_ICON: Record<string, { i: string; cls: string }> = {
  file: { i: "📎", cls: "bg-[var(--info-soft)]" },
  chat: { i: "💬", cls: "bg-muted" },
  status: { i: "↻", cls: "bg-[var(--warning-soft)] text-[var(--warning)]" },
  done: { i: "✓", cls: "bg-[var(--success-soft)] text-[var(--success)]" },
};

function RecentActs({ project }: { project: Project }) {
  const list = [...project.acts].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 6);
  return (
    <section>
      <BlockTitle>กิจกรรมล่าสุด</BlockTitle>
      <ul className="space-y-1 rounded-[14px] border border-border bg-card px-3.5 py-2.5">
        {list.length === 0 ? (
          <li className="py-1 text-[12.5px] text-muted-foreground">ยังไม่มีกิจกรรม</li>
        ) : (
          list.map((a, i) => {
            const name = a.who === "PM" ? project.pm : (memberOf(a.who)?.name ?? a.who);
            const ic = ACT_ICON[a.kind] ?? ACT_ICON.status;
            return (
              <li key={`${a.at}-${i}`} className="flex gap-2.5 py-1.5">
                <span
                  className={`grid size-7 flex-none place-items-center rounded-full text-[12px] font-bold ${ic.cls}`}
                >
                  {ic.i}
                </span>
                <span className="min-w-0 text-[12.5px] leading-[1.55]">
                  <b className="font-semibold">{name}</b> {a.tx}
                  <em className="num flex gap-2 text-[11px] text-muted-foreground not-italic">
                    <span>{thaiDate(a.at.slice(0, 10))}</span>
                    <span>{a.at.split(" ")[1]}</span>
                  </em>
                </span>
              </li>
            );
          })
        )}
      </ul>
    </section>
  );
}

/** หัวข้อของบล็อกในหน้านี้ — ตัวเลขข้างหลังบอกจำนวนโดยไม่ต้องนับเอง */
function BlockTitle({ children, count }: { children: React.ReactNode; count?: string }) {
  return (
    <p className="mb-[11px] flex items-center gap-[9px] text-[13.5px] font-bold">
      {children}
      {count && (
        <b className="num rounded-[20px] bg-muted px-[9px] py-0.5 text-[11px] font-bold text-muted-foreground">
          {count}
        </b>
      )}
    </p>
  );
}

// ─── 2. งานในโปรเจค ───────────────────────────────────────────────

function Tasks({ project, today, count }: { project: Project; today: string; count: number }) {
  /* งานที่กำลังทวง — ทวงจากการ์ดงานใบนั้นตรง ๆ ไม่ใช่พิมพ์ลอย ๆ ในแชทโปรเจคที่ทีมเปิดไม่ได้ */
  const [nudging, setNudging] = useState<string | null>(null);
  const talks = usePm().talks;
  /* ข้อความที่ PM ยังไม่ได้อ่านของแต่ละงาน — รอ hydrate ก่อนค่อยขึ้นป้าย (ฝั่งเซิร์ฟเวอร์ไม่มีค่านี้) */
  const marks = useTalkRead();
  const hydrated = useHydrated();
  /* ลูกค้าตรวจงานผ่านลิงก์ — ส่งให้ลูกค้า (ชื่องาน) · ความเห็นจากลูกค้า (token)
     ลิงก์จากกระดิ่ง ?review=<token> เปิดกล่องความเห็นให้เลย */
  const reviews = useClientReviews();
  const [sending, setSending] = useState<string | null>(null);
  const reviewParam = useSearchParams().get("review");
  const [feedback, setFeedback] = useState<string | null>(reviewParam);
  const sendTask = sending ? project.tasks.find((t) => t.name === sending) : undefined;
  return (
    <section>
      <BlockTitle count={`${count} งาน`}>งานในโปรเจค</BlockTitle>
      {count === 0 ? (
        <p className="py-4 text-[12.5px] text-muted-foreground">ยังไม่มีงานย่อยในโปรเจคนี้</p>
      ) : (
        <div className="grid gap-[11px] [grid-template-columns:repeat(auto-fill,minmax(228px,1fr))]">
          {project.tasks.map((t, i) => {
            const phase = project.phases[t.phase];
            const st = TASK_STATUS[t.status];
            const n = daysBetween(today, t.due);
            /* วันที่ทีมส่งงานจริงมาจากรอบล่าสุดที่ส่ง ไม่ใช่กำหนดส่งที่ตั้งไว้ในคิวงาน */
            /* งานเสร็จที่ไม่มีรอบส่งในข้อมูล ใช้วันที่ตรวจผ่านจริง (doneAt) ถ้ามี
               ถ้าไม่มีทั้งรอบส่งและ doneAt (เช่นงานที่ติ๊กเสร็จตอนตั้งโปรเจค) ไม่แสดงวันส่งปลอม
               — การ์ดขึ้นแค่ป้าย "เสร็จแล้ว" พอ (PRJ-P38) */
            const sentAt =
              lastSub(t)?.at.split(" ")[0] ?? (t.status === "done" ? (t.doneAt?.slice(0, 10) ?? "") : "");
            const first = t.whos[0] ? (memberOf(t.whos[0])?.name ?? t.whos[0]) : "";
            const taskTalkList = talks[`${project.pj}|${t.name}`] ?? [];
            const talkCount = taskTalkList.length;
            /* ข้อความใหม่จากผู้รับงานที่ PM ยังไม่ได้อ่าน */
            const unread = hydrated ? unreadCount(marks, "PM", project.pj, t.name, taskTalkList) : 0;
            const latest = latestRound(reviews, project.pj, t.name);
            /* ส่งให้ลูกค้าได้เมื่อ PM ตรวจผ่านแล้ว และไม่มีรอบที่ลูกค้ายังตรวจค้างอยู่ / ปิดไปแล้ว */
            const canSendClient =
              project.status !== "cancelled" &&
              t.status === "done" &&
              (!latest || (roundStatus(latest) !== "open" && !latest.closedAt));
            return (
              <article
                key={`${t.name}-${i}`}
                title={phase ? `${phase.name} · ${roleLabel(phase.role)}` : undefined}
                className="rounded-[13px] border border-border bg-card p-[13px]"
                style={{ borderTop: `3px solid ${STATUS_COLOR[t.status]}` }}
              >
                <span className={`tag ${st.cls}`}>
                  <i />
                  {st.label}
                </span>
                {/* คนทำกด "รอข้อมูล" ค้างไว้ — บอกฝ่ายโครงการว่างานค้างเพราะอะไร (PRJ-P24) */}
                {t.waitingOn && (
                  <span className="tag t-job ml-1.5" title={t.waitingOn.note}>
                    <i />
                    {WAIT_KIND_LABEL[t.waitingOn.kind]}
                    {manualWaitDays(t, today) > 0 ? ` ${manualWaitDays(t, today)} วัน` : ""}
                  </span>
                )}
                <p className="mt-2 text-[13px] leading-[1.5] font-bold">{t.name}</p>
                {/* คนทำต้องได้โจทย์ ไม่ใช่แค่ชื่องาน — ใบที่ยังไม่มีขึ้นให้เห็นตั้งแต่หน้านี้ */}
                <p
                  className={`mt-1 line-clamp-2 text-[11.5px] leading-[1.5] ${
                    t.brief ? "text-muted-foreground" : "text-muted-foreground/70"
                  }`}
                >
                  {t.brief || "ยังไม่มีรายละเอียดงาน"}
                  {t.files.length > 0 ? ` · ${t.files.length} ไฟล์แนบ` : ""}
                </p>
                <div className="mt-2.5 flex items-center justify-between gap-[9px]">
                  <span className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
                    {first ? (
                      <>
                        <span
                          title={first}
                          className="grid size-[22px] flex-none place-items-center rounded-[7px] bg-accent text-[9px] font-bold text-primary"
                        >
                          {initials(first)}
                        </span>
                        <span className="truncate">{first}</span>
                      </>
                    ) : (
                      "ยังไม่มอบหมาย"
                    )}
                  </span>
                  <span
                    className={`num flex-none text-[11px] ${
                      !sentAt && t.status !== "done" && n < 0 ? "font-bold text-destructive" : "text-muted-foreground"
                    }`}
                  >
                    {sentAt
                      ? `ส่งเมื่อ ${thaiDate(sentAt)}`
                      : t.status === "done"
                        ? "เสร็จแล้ว"
                        : n < 0
                          ? `เลยกำหนด ${Math.abs(n)} วัน`
                          : `กำหนดส่ง ${thaiDate(t.due)}`}
                  </span>
                </div>

                {/* ทวงงานใบนี้ — งานที่ยังไม่ส่งและเลยกำหนดแล้วเท่านั้น · GM ดูอย่างเดียวจึงไม่มีปุ่ม */}
                {(t.status === "todo" || t.status === "doing" || t.status === "revise") && (
                  <button
                    type="button"
                    data-ro-hide
                    onClick={() => setNudging(t.name)}
                    className="mt-2.5 h-8 w-full rounded-[9px] border border-border text-[11.5px] font-semibold text-muted-foreground hover:border-primary hover:text-primary max-sm:h-10 max-sm:text-[13px]"
                  >
                    {n < 0 ? "ทวงงานนี้" : "คุยเรื่องงานนี้"}
                    {talkCount > 0 ? ` · ${talkCount}` : ""}
                    {unread > 0 && (
                      <i className="num ml-1.5 inline-grid h-[18px] min-w-[18px] place-items-center rounded-full bg-primary px-1 text-[11px] font-bold text-primary-foreground not-italic">
                        {unread}
                      </i>
                    )}
                  </button>
                )}

                {/* ลูกค้าตรวจงานผ่านลิงก์ — ป้ายของรอบล่าสุด (กดดูความเห็น) และปุ่มส่งรอบใหม่หลัง PM ตรวจผ่าน */}
                {latest && <ClientRoundChip round={latest} onOpen={() => setFeedback(latest.token)} />}
                {canSendClient && (
                  <button
                    type="button"
                    data-ro-hide
                    onClick={() => setSending(t.name)}
                    className="mt-2.5 h-8 w-full rounded-[9px] border border-primary/40 text-[11.5px] font-semibold text-primary hover:bg-accent max-sm:h-10 max-sm:text-[13px]"
                  >
                    ส่งให้ลูกค้าตรวจ{latest ? ` · รอบที่ ${latest.round + 1}` : ""}
                  </button>
                )}
              </article>
            );
          })}
        </div>
      )}

      {nudging && (
        <TaskTalkDialog project={project} taskName={nudging} onClose={() => setNudging(null)} />
      )}
      {sendTask && <ClientSendSheet project={project} task={sendTask} onClose={() => setSending(null)} />}
      {feedback && <ClientFeedbackSheet token={feedback} onClose={() => setFeedback(null)} />}
    </section>
  );
}

// ─── 3. ทวงงาน / คุยเรื่องงานใบเดียว ────────────────────────────────

/**
 * สายข้อความของงานใบเดียว — PM ทวงที่นี่ ผู้รับงานเห็นในหน้างานที่ได้รับของตัวเอง
 * เดิมไม่มีทางทวงในระบบเลย PM จึงพิมพ์ลงแชทโปรเจคที่พนักงานเปิดไม่ได้ แล้วไปตามกันในไลน์
 */
function TaskTalkDialog({
  project,
  taskName,
  onClose,
}: {
  project: Project;
  taskName: string;
  onClose: () => void;
}) {
  const talks = taskTalks(usePm(), project.pj, taskName);
  const task = project.tasks.find((t) => t.name === taskName);
  const ro = usePmReadOnly();
  const [tx, setTx] = useState("");
  const [err, setErr] = useState(false);

  /* เปิดอ่านแล้วถือว่าอ่านถึงข้อความล่าสุด */
  const talkCount = talks.length;
  useEffect(() => {
    markTalkRead("PM", project.pj, taskName, talks);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.pj, taskName, talkCount]);

  /* ส่งแล้วกล่องยังเปิด คุยต่อได้ทันที (เจ้าของสั่ง 5 ต.ค. 2569 — ให้เหมือนแชททั่วไป) */
  function send() {
    const v = tx.trim();
    if (!v) return setErr(true);
    nudgeTask(project.pj, taskName, v, bkkStamp());
    setTx("");
  }

  return (
    <Sheet
      title={`คุยเรื่องงาน · ${taskName}`}
      onClose={onClose}
      footer={
        ro ? (
          <button type="button" className="btn glass-thin" onClick={onClose}>
            ปิด
          </button>
        ) : (
          <>
            <button type="button" className="btn glass-thin flex-1 justify-center sm:flex-none" onClick={onClose}>
              ปิด
            </button>
            <button type="button" className="btn solid btn-solid flex-1 justify-center sm:flex-none" onClick={send}>
              ส่งถึงผู้รับงาน
            </button>
          </>
        )
      }
    >
      <p className="text-[12.5px] text-muted-foreground">
        ผู้รับงาน{" "}
        <b className="font-semibold text-foreground">
          {task?.whos.map((w) => memberOf(w)?.name ?? w).join(" · ") || "ยังไม่มอบหมาย"}
        </b>{" "}
        · กำหนดส่ง {thaiDate(task?.due ?? "")}
      </p>
      <p className="mt-1 text-[12.5px] text-muted-foreground">
        ข้อความนี้ขึ้นที่หน้างานของผู้รับงานโดยตรง และเข้าแชทโปรเจคด้วย
      </p>

      <TalkList talks={talks} pmName={project.pm} me="PM" />

      {!ro && (
        <div className="mt-4">
          <label htmlFor="nudge-tx" className="mb-1.5 block text-[12.5px] font-semibold text-muted-foreground">
            ข้อความถึงผู้รับงาน
          </label>
          <textarea
            id="nudge-tx"
            autoFocus
            rows={3}
            value={tx}
            onChange={(e) => {
              setTx(e.target.value);
              setErr(false);
            }}
            placeholder="พิมพ์ข้อความถึงผู้รับงาน แล้วกด Enter"
            onKeyDown={(e) => {
              /* Enter ส่ง · Shift+Enter ขึ้นบรรทัดใหม่ */
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                send();
              }
            }}
            className="field-control w-full resize-y py-2.5 text-[13.5px] leading-relaxed"
          />
          {err && <p className="mt-2 text-[12.5px] text-destructive">เขียนข้อความก่อนส่ง</p>}
        </div>
      )}
    </Sheet>
  );
}

/**
 * สายข้อความของงานใบหนึ่ง — ใช้ทั้งฝั่ง PM และฝั่งผู้รับงาน (my-tasks)
 *
 * วางเป็นแชทจริง ๆ ตามที่เจ้าของสั่ง (5 ต.ค. 2569): ของเราชิดขวาสีแดง ของอีกฝ่ายชิดซ้ายสีเทา
 * ข้อความใหม่ไหลลงล่างสุดเองเหมือนแอปแชททั่วไป ไม่ต้องเลื่อนหาเอง
 */
export function TalkList({ talks, pmName, me }: { talks: TaskTalk[]; pmName: string; me?: string }) {
  const end = useRef<HTMLDivElement>(null);
  const count = talks.length;
  useEffect(() => {
    /* เลื่อนไปข้อความล่าสุดทุกครั้งที่มีข้อความเพิ่ม — instant ตอนเปิดครั้งแรก ไม่ให้เห็นภาพกระตุก */
    end.current?.scrollIntoView({ block: "nearest" });
  }, [count]);

  if (count === 0) {
    return (
      <p className="mt-4 rounded-[14px] bg-muted/60 px-3.5 py-6 text-center text-[12.5px] text-muted-foreground">
        ยังไม่มีข้อความเรื่องงานใบนี้ — พิมพ์ข้อความแรกได้เลย
      </p>
    );
  }
  return (
    <ul className="mt-4 flex max-h-[46dvh] flex-col gap-2.5 overflow-y-auto pr-0.5">
      {talks.map((m, i) => {
        const mine = me !== undefined && m.who === me;
        const name = m.who === "PM" ? pmName : (memberOf(m.who)?.name ?? m.who);
        return (
          <li key={`${m.at}-${i}`} className={`flex flex-col ${mine ? "items-end" : "items-start"}`}>
            <span className="px-1 text-[11px] text-muted-foreground">
              {mine ? "คุณ" : name}
              {m.nudge && <b className="ml-1.5 font-semibold text-[var(--warning)]">ทวงงาน</b>}
            </span>
            <div
              className={`max-w-[86%] rounded-[16px] px-3.5 py-2 ${
                m.nudge
                  ? "bg-[var(--warning-soft)] text-foreground"
                  : mine
                    ? "bg-primary text-primary-foreground"
                    : "bg-muted text-foreground"
              }`}
            >
              <p className="text-[13.5px] leading-relaxed break-words whitespace-pre-wrap">{m.tx}</p>
            </div>
            <span className={`num px-1 text-[10.5px] text-muted-foreground ${mine ? "text-right" : ""}`}>
              {thaiStamp(m.at)} น.
            </span>
          </li>
        );
      })}
      <div ref={end} />
    </ul>
  );
}


// ─── 3. สมาชิกในโปรเจค ─────────────────────────────────────────────

function Members({ project }: { project: Project }) {
  const mem = projectMembers(project);
  /* ตำแหน่งในป้ายชื่ออ่านจากทะเบียนฝ่ายบุคคล (hrPos) ตามต้นแบบ — ไม่พบในทะเบียน ใช้บทบาทในทีมแทน */
  const hr = useHr();
  return (
    <section>
      <BlockTitle count={`${mem.length} คน`}>สมาชิกในโปรเจค</BlockTitle>
      {mem.length === 0 ? (
        <p className="py-4 text-[12.5px] text-muted-foreground">ยังไม่มีใครถูกมอบหมาย</p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {mem.map((id) => {
            const m = memberOf(id);
            const name = m?.name ?? id;
            const open = project.tasks.filter((t) => t.whos.includes(id) && t.status !== "done").length;
            const emp = hr.emp.find((e) => e.id === id);
            const pos = emp ? hrPos(emp.pos).label : (m?.roles ?? []).map(roleLabel).join(" | ");
            const title = `${name} · ${pos} · เหลือ ${open} งาน`;
            return (
              <span
                key={id}
                title={title}
                aria-label={title}
                role="img"
                className={`block size-11 overflow-hidden rounded-full ${
                  open ? "ring-2 ring-primary ring-offset-2 ring-offset-[var(--background)]" : ""
                }`}
              >
                <Avatar id={id} />
              </span>
            );
          })}
        </div>
      )}
    </section>
  );
}

/*
 * รูปโปรไฟล์วาดเป็น SVG ในไฟล์ ไม่ดึงรูปจากภายนอก (ยังไม่มีที่เก็บรูปจริง)
 * สีเลือกจากรหัสพนักงานแบบคงที่ คนเดิมได้สีเดิมทุกครั้ง ไม่สุ่มใหม่ทุกครั้งที่วาด
 */
const AV_TONE = [
  { bg: "#FDECEE", fg: "#D0021B" },
  { bg: "#E9EEFB", fg: "#2F55B8" },
  { bg: "#E7F6EE", fg: "#1F7A4D" },
  { bg: "#FDF0E1", fg: "#B26414" },
  { bg: "#F1EBFA", fg: "#6B3FBF" },
  { bg: "#E4F5F6", fg: "#0B7C84" },
  { bg: "#FBEAF3", fg: "#B02A72" },
  { bg: "#EEF1F4", fg: "#4A5568" },
];

function Avatar({ id }: { id: string }) {
  let n = 0;
  for (const ch of id) n = (n * 31 + ch.charCodeAt(0)) >>> 0;
  const t = AV_TONE[n % AV_TONE.length];
  return (
    <svg viewBox="0 0 48 48" className="block size-full" aria-hidden="true">
      <rect width="48" height="48" fill={t.bg} />
      <circle cx="24" cy="21" r="8" fill={t.fg} />
      <path d="M9 44c0-7.7 6.7-12.3 15-12.3S39 36.3 39 44z" fill={t.fg} />
    </svg>
  );
}
