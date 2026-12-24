"use client";

/*
 * งานที่ได้รับ — มุมของพนักงาน (ตามดีไซน์ที่ผู้ใช้ส่งมา 16 ก.ย. 2569)
 *
 * คู่กับหน้า "งานรอตรวจ" ของ PM (pm-reviews-page.tsx) งานใบเดียวกันเดินสองทาง
 *   ได้รับ → กดส่ง → รอ PM ตรวจ → ผ่าน หรือ ตีกลับมาแก้ → ส่งใหม่
 *
 * ขั้นของงานอ่านจากสถานะจริงทุกครั้ง ไม่ได้เก็บแยกไว้ต่างหาก
 * เพราะขั้นที่เก็บแยกคือจุดที่จะเริ่มไม่ตรงกับสถานะจริงเป็นที่แรก
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { openTaskFile, uploadProjectFile } from "@/lib/project-docs";
import { blockers, manualWaitDays, waitText } from "@/lib/task-deps";
import { sbTaskWaitClear, sbTaskWaitSet } from "@/lib/supabase/pm";
import { fileReject } from "@/lib/supabase/files";
import { hasBackend } from "@/lib/supabase/env";
import { bkkStamp, daysBetween, thaiDate, thaiStamp, todayIso } from "@/lib/format";
import { fileKindLabel, lastSub, projName, WAIT_KIND_LABEL, type Project, type ProjectTask, type WaitKind } from "@/lib/pm-data";
import { memberName, openNudge, postTaskTalk, refreshPmNow, submitWork, taskTalks, usePm, type TaskTalk } from "@/lib/pm-store";
import { useProfile } from "@/lib/profile-data";
import { markTalkRead, unreadCount, useTalkRead } from "@/lib/talk-read";
import { useHydrated } from "@/lib/pwa";
import { latestRound, useClientReviews } from "@/lib/client-review-store";
import { ClientCommentList } from "./client-review-pm";
import { MyAskList, ProposeSheet, useTaskAsks } from "./task-ask-ui";
import { FileDrop, type PickedFile } from "./file-drop";
import { Field, Sheet } from "./lead-dialogs";
import { SearchBox } from "./sales-ui";
import { TalkList } from "./pm-project-page";
import { ProjectChat } from "./project-chat";
import {
  CheckCircleIcon,
  ClockIcon,
  DownloadIcon,
  FileIcon,
  InboxIcon,
  PencilIcon,
} from "./icons";

type Stage = "recv" | "sent" | "revise" | "done";

/*
 * หน้าตาของแต่ละขั้น — สีเดียวกันทั้งการ์ดสรุปข้างบนและไอคอนหน้าการ์ดงาน
 * คนใช้จะได้กวาดตาแล้วรู้ทันทีว่าใบไหนอยู่ขั้นไหน โดยไม่ต้องอ่านป้าย
 */
const LOOK: Record<Stage, { label: string; icon: typeof InboxIcon; tone: string }> = {
  recv: { label: "งานที่ได้รับ", icon: InboxIcon, tone: "bg-muted text-muted-foreground" },
  sent: {
    label: "รอ PM ตรวจ",
    icon: ClockIcon,
    tone: "bg-[var(--warning-soft)] text-[var(--warning)]",
  },
  revise: {
    label: "งานที่ต้องแก้ไข",
    icon: PencilIcon,
    tone: "bg-[var(--destructive-soft)] text-destructive",
  },
  done: {
    label: "งานเสร็จแล้ว",
    icon: CheckCircleIcon,
    tone: "bg-[var(--success-soft)] text-[var(--success)]",
  },
};

const STAGES: Stage[] = ["recv", "sent", "revise", "done"];

/* สิ่งที่ PM เปลี่ยนล่าสุดในงานใบนี้ — ผู้รับงานต้องรู้ว่าของเดิมไม่เหมือนเดิมแล้ว */
const CHANGE_LABEL: Record<"assign" | "due" | "owner", string> = {
  assign: "งานใหม่",
  due: "เลื่อนกำหนดส่ง",
  owner: "เปลี่ยนผู้รับผิดชอบ",
};


/* ไฟล์ที่แนบในกล่องส่งงานอัปโหลดจำลองนานเท่านี้ (ตรงกับ UPLOAD_MS ใน file-drop.tsx)
   ส่งก่อนครบเวลาไม่ได้ ต้องรอให้ไฟล์อัปโหลดเสร็จก่อน ตามต้นแบบ */
const UPLOAD_WAIT_MS = 1300;

type Row = { p: Project; t: ProjectTask };

/** ขั้นของงานตามเหตุการณ์จริง — ยังไม่เคยส่ง · รอตรวจ · ถูกตีกลับ · ผ่านแล้ว */
function stageOf(t: ProjectTask): Stage {
  if (t.status === "done") return "done";
  if (t.status === "revise") return "revise";
  if (t.status === "sent") return "sent";
  return "recv";
}

/**
 * อ่านลิงก์ที่มาจากกระดิ่ง — ?stage= บอกว่าเปิดแท็บไหน · ?find= บอกว่าเจาะหางานใบไหน
 *
 * ต้องสร้างหน้าใหม่ทุกครั้งที่พารามิเตอร์เปลี่ยน เพราะถ้าอยู่หน้านี้อยู่แล้วกดกระดิ่ง
 * URL เปลี่ยนแต่คอมโพเนนต์ไม่ได้โหลดใหม่ ค่าตั้งต้นใน useState จะไม่อ่านซ้ำ
 * แล้วกดไปก็จะไม่เห็นงานที่ต้องการ
 */
export function MyTasksPage() {
  const params = useSearchParams();
  return (
    <MyTasks
      key={params.toString()}
      initialStage={toStage(params.get("stage"))}
      initialQuery={params.get("find") ?? ""}
    />
  );
}

function toStage(v: string | null): Stage {
  return v === "sent" || v === "revise" || v === "done" ? v : "recv";
}

function MyTasks({ initialStage, initialQuery }: { initialStage: Stage; initialQuery: string }) {
  const pm = usePm();
  const me = useProfile();
  const today = todayIso();
  /* แชทกลุ่มของโปรเจคที่เปิดอยู่ — มีได้ทีละหน้าต่าง กดของอีกงานก็สลับสาย (ยกจากระบบต้นฉบับ 6 ต.ค. 2569) */
  const [chatDeal, setChatDeal] = useState("");
  const [chatOpen, setChatOpen] = useState(false);
  const chatProject = pm.projects.find((p) => p.pj === chatDeal);
  /* ข้อความที่ยังไม่ได้อ่านของแต่ละงาน — ใช้ขึ้นจุดแดงบนปุ่มคุยกับ PM
     อ่านจากเครื่อง ฝั่งเซิร์ฟเวอร์จึงไม่มี ต้องรอ hydrate ก่อนค่อยขึ้นป้าย ไม่งั้น React ฟ้องว่าวาดไม่ตรงกัน */
  const marks = useTalkRead();
  const hydrated = useHydrated();

  const [stage, setStage] = useState<Stage>(initialStage);
  const [query, setQuery] = useState(initialQuery);
  /** การ์ดที่เปิดดูรายละเอียดอยู่ */
  const [viewing, setViewing] = useState<Row | null>(null);
  /** กำลังกรอกใบเสนองาน (รอบที่ 146) */
  const [proposing, setProposing] = useState(false);
  const asks = useTaskAsks();
  /** การ์ดที่กำลังกดรอข้อมูล (รอบที่ 145) */
  const [waiting, setWaiting] = useState<Row | null>(null);
  /** การ์ดที่กำลังกรอกฟอร์มส่งงาน */
  const [sending, setSending] = useState<Row | null>(null);
  /** การ์ดที่กำลังเปิดคุยกับ PM เรื่องงานใบนั้น */
  const [talking, setTalking] = useState<Row | null>(null);
  const [toast, setToast] = useState("");
  /* เคยเลื่อนหน้าลงไปที่รายการเองตอนกดชิปขั้นของงาน — ผู้ใช้แจ้ง 1 ต.ค. 2569 ว่ากดแล้วหน้าเลื่อนเอง
     ชิปอยู่ติดกับรายการอยู่แล้ว ไม่ต้องเลื่อนให้ */

  /* งานของตัวเองเท่านั้น — จับคู่ด้วยรหัสพนักงานที่อยู่ในทีมของโปรเจค */
  const mine = useMemo<Row[]>(
    () =>
      /* โปรเจคที่ถูกยกเลิก งานหยุด ไม่ต้องทำต่อ */
      pm.projects
        .filter((p) => p.status !== "cancelled")
        .flatMap((p) =>
          p.tasks.filter((t) => t.whos.includes(me.employeeId)).map((t) => ({ p, t })),
        ),
    [pm.projects, me.employeeId],
  );

  const counts = useMemo(() => {
    const out: Record<Stage, number> = { recv: 0, sent: 0, revise: 0, done: 0 };
    for (const x of mine) out[stageOf(x.t)] += 1;
    return out;
  }, [mine]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return mine
      .filter((x) => stageOf(x.t) === stage)
      .filter(
        (x) => !q || `${x.t.name} ${projName(x.p)} ${x.p.cus} ${x.t.brief ?? ""}`.toLowerCase().includes(q),
      )
      .sort((a, b) => a.t.due.localeCompare(b.t.due));
  }, [mine, stage, query]);

  /* ข้อความยืนยันหายเองหลังผ่านไปครู่หนึ่ง ไม่ต้องให้กดปิด */
  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast(""), 2600);
    return () => window.clearTimeout(id);
  }, [toast]);

  return (
    <div className="space-y-[18px]">
      {/* ชื่อหน้ากับวันที่วันนี้ (ต้นแบบ appbar tk-head) อยู่ในแถบบนของเปลือกแอปแล้วทุกขนาดจอ
          เคยมีหัวซ้ำเฉพาะมือถือ พอแถบบนของมือถือมีวันที่ด้วยจึงขึ้นซ้ำสองชั้น ตัดออก */}

      {/* แบนเนอร์ทักทาย — จอเล็กซ่อน ตามต้นแบบ (body.tk .tk-hero) */}
      <section className="relative hidden overflow-hidden rounded-[20px] bg-accent px-8 py-9 sm:block lg:px-[60px] lg:py-12">
        <h2 className="truncate text-[34px] leading-tight font-bold lg:text-[40px]">
          สวัสดี, {me.name.split(" ")[0]}
        </h2>
        <p className="mt-3 text-[16px] text-foreground/80">พร้อมเริ่มงานของวันนี้แล้วหรือยัง</p>
        <span
          aria-hidden="true"
          className="pointer-events-none absolute -top-10 right-10 hidden size-[220px] rounded-full bg-primary/10 lg:block"
        />
        <span
          aria-hidden="true"
          className="pointer-events-none absolute right-[200px] -bottom-12 hidden size-[120px] rounded-full bg-primary/10 lg:block"
        />
      </section>

      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* มือถือไม่ต้องมีคำว่า "ภาพรวม" — ชิปขั้นของงานบอกอยู่แล้ว (ต้นแบบ my-tasks.html บล็อก mt-mobile) */}
        <p className="text-[13px] text-muted-foreground max-sm:hidden">ภาพรวม</p>
        {/* ใช้ช่องค้นหากลางของระบบ — เคยเขียนเองแล้วไอคอนทับตัวอักษร
            เพราะ .field-control กำหนด padding ของตัวเองทับคลาส pl-* */}
        <div className="flex flex-wrap items-center gap-2">
          <SearchBox value={query} onChange={setQuery} placeholder="ค้นหางานหรือโครงการ" />
          {/* งานที่ลูกค้าหรือคนในบริษัทสั่งมาตรง ๆ เสนอเข้าระบบได้ ฝ่ายโครงการอนุมัติก่อน (รอบที่ 146) */}
          <button type="button" className="btn glass-thin" onClick={() => setProposing(true)}>
            เสนองาน
          </button>
        </div>
      </div>

      {/* การ์ดสรุปสี่ใบ — กดเพื่อกรองรายการข้างล่าง */}
      {/* มือถือวางสองคอลัมน์ให้เห็นครบสี่ใบ ไม่ต้องปัดไปด้านข้าง */}
      {/* มือถือ: ชิปเลื่อนแนวนอนแถวเดียว · จอใหญ่: การ์ดสรุปสี่ใบเหมือนเดิม */}
      <div className="chip-scroll flex gap-2 overflow-x-auto max-sm:-mx-4 max-sm:px-4 sm:grid sm:grid-cols-2 sm:gap-3 sm:overflow-visible lg:grid-cols-4">
        {STAGES.map((k) => (
          <StatCard
            key={k}
            stage={k}
            n={counts[k]}
            on={stage === k}
            onClick={() => setStage(k)}
          />
        ))}
      </div>

      <div className="flex flex-col gap-3.5">
        {rows.length === 0 ? (
          <p className="glass rounded-[18px] px-5 py-14 text-center text-[13.5px] text-muted-foreground">
            {query.trim() ? "ไม่พบงานที่ค้นหา" : "ไม่มีงานในกลุ่มนี้"}
          </p>
        ) : (
          rows.map((x) => (
            <TaskCard
              key={`${x.p.pj}-${x.t.name}`}
              row={x}
              today={today}
              talks={taskTalks(pm, x.p.pj, x.t.name)}
              unread={hydrated ? unreadCount(marks, me.employeeId, x.p.pj, x.t.name, taskTalks(pm, x.p.pj, x.t.name)) : 0}
              nudge={openNudge(pm, x.p.pj, x.t.name)}
              onOpen={() => setViewing(x)}
              onSend={() => setSending(x)}
              onTalk={() => setTalking(x)}
              onChat={() => {
                setChatDeal(x.p.pj);
                setChatOpen(true);
              }}
              onWait={() => (x.t.waitingOn ? void dropWait(x) : setWaiting(x))}
            />
          ))
        )}
      </div>

      {/* งานที่เสนอไว้เอง รอฝ่ายโครงการตัดสิน (รอบที่ 146) */}
      <MyAskList rows={asks.rows} />

      {proposing && (
        <ProposeSheet
          projects={[...new Map(mine.map((x) => [x.p.pj, x.p])).values()]}
          onClose={() => setProposing(false)}
          onSent={(no) => {
            setProposing(false);
            asks.reload();
            setToast(`ส่งใบเสนอ ${no} ให้ฝ่ายโครงการแล้ว`);
          }}
        />
      )}

      {viewing && (
        <DetailDialog row={viewing} today={today} onClose={() => setViewing(null)} />
      )}

      {/* รอข้อมูลที่กดเอง — ไม่ล็อกการส่งงาน แต่บอกทีมว่าค้างเพราะอะไร (รอบที่ 145) */}
      {waiting && (
        <WaitDialog
          row={waiting}
          onClose={() => setWaiting(null)}
          onDone={(msg) => {
            setWaiting(null);
            setToast(msg);
          }}
        />
      )}

      {/* แชทกลุ่มของโปรเจค — สายเดียวกับที่ PM ใช้ในหน้าโปรเจค ส่งในนามคนที่ล็อกอิน */}
      {chatProject && (
        <ProjectChat
          project={chatProject}
          title={projName(chatProject)}
          me={me.employeeId}
          fab={false}
          open={chatOpen}
          onOpenChange={setChatOpen}
        />
      )}

      {talking && (
        <TalkDialog
          row={talking}
          me={me.employeeId}
          onClose={() => setTalking(null)}
          /* ส่งแล้วกล่องยังเปิดอยู่ คุยต่อได้เลย (เจ้าของสั่ง 5 ต.ค. 2569 — ให้เหมือนแชททั่วไป) */
          onSent={() => setToast("ส่งข้อความถึง PM แล้ว")}
        />
      )}

      {sending && (
        <SubmitDialog
          row={sending}
          me={me.employeeId}
          onClose={() => setSending(null)}
          onSent={() => {
            setSending(null);
            setToast("ส่งงานแล้ว");
          }}
        />
      )}

      {toast && (
        <p
          role="status"
          className="fixed bottom-[calc(88px+env(safe-area-inset-bottom))] left-1/2 z-70 flex -translate-x-1/2 items-center gap-2 rounded-full bg-foreground px-5 py-3 text-[13.5px] font-semibold whitespace-nowrap text-background shadow-lg sm:bottom-8"
        >
          <CheckCircleIcon className="size-[18px] text-[var(--success)]" strokeWidth={2.2} />
          {toast}
        </p>
      )}
    </div>
  );
}

// ─── การ์ดสรุปหนึ่งใบ ──────────────────────────────────────────────

function StatCard({
  stage,
  n,
  on,
  onClick,
}: {
  stage: Stage;
  n: number;
  on: boolean;
  onClick: () => void;
}) {
  const look = LOOK[stage];
  const Icon = look.icon;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={on}
      /* การ์ดกระจกขาว ไอคอนพื้นอ่อน — ชุดเดียวกับการ์ดสรุปของหน้าอื่นทั้งระบบ */
      className={[
        /* มือถือเป็นชิปกลม สูง 38 ตามต้นแบบ · จอใหญ่เป็นการ์ดกระจกเหมือนเดิม */
        "flex min-w-0 flex-none items-center text-left transition-colors",
        "max-sm:h-[38px] max-sm:gap-1.5 max-sm:rounded-full max-sm:px-4 max-sm:text-[13.5px] max-sm:font-semibold",
        on
          ? "max-sm:bg-primary max-sm:text-primary-foreground"
          : "max-sm:bg-[#EDE8EA] max-sm:text-[#6E6164]",
        "sm:glass sm:flex-1 sm:gap-3 sm:rounded-[18px] sm:px-[18px] sm:py-4",
        on ? "sm:border-primary" : "sm:hover:border-primary",
      ].join(" ")}
    >
      <span
        className={`hidden flex-none items-center justify-center sm:flex sm:size-[42px] sm:rounded-[13px] ${look.tone}`}
        aria-hidden="true"
      >
        <Icon className="size-[21px]" strokeWidth={1.9} />
      </span>
      <span className="min-w-0 max-sm:contents">
        <b className="num max-sm:order-2 max-sm:text-[13px] max-sm:font-semibold max-sm:opacity-85 sm:block sm:text-[22px] sm:leading-none sm:font-extrabold">
          {n}
        </b>
        <span className="whitespace-nowrap max-sm:order-1 sm:mt-1 sm:block sm:truncate sm:text-[11.5px] sm:text-muted-foreground">
          {look.label}
        </span>
      </span>
    </button>
  );
}

// ─── การ์ดงานหนึ่งใบ ───────────────────────────────────────────────

function TaskCard({
  row,
  today,
  talks,
  nudge,
  unread,
  onOpen,
  onSend,
  onTalk,
  onChat,
  onWait,
}: {
  row: Row;
  today: string;
  talks: TaskTalk[];
  /** ข้อความใหม่จาก PM ที่ยังไม่ได้อ่าน */
  unread: number;
  /** ทวงล่าสุดที่ยังไม่ได้ตอบ */
  nudge?: TaskTalk;
  onOpen: () => void;
  onSend: () => void;
  onTalk: () => void;
  /** เปิดแชทกลุ่มของโปรเจคที่งานใบนี้อยู่ */
  onChat: () => void;
  /** กดรอข้อมูล / เลิกรอข้อมูล (รอบที่ 145) */
  onWait: () => void;
}) {
  const { p, t } = row;
  const stage = stageOf(t);
  const look = LOOK[stage];
  const Icon = look.icon;
  const late = stage === "recv" && daysBetween(t.due, today) > 0;
  /*
   * รองานก่อนหน้าอยู่ ส่งงานไม่ได้ (รอบที่ 145) — ฐานข้อมูลกันอีกชั้น
   * ใบที่ถูกตีกลับมาแก้ไม่เข้ากติกานี้ เพราะเคยส่งไปแล้วและงานก่อนหน้าก็ผ่านไปแล้ว
   */
  const stuck = blockers(p.tasks, t);
  const canSend = (stage === "recv" || stage === "revise") && stuck.length === 0;

  return (
    <article className="glass-thin rounded-[16px] px-4 py-4 sm:px-5">
      <div className="flex gap-3 sm:gap-4">
        <span
          className={`grid size-10 flex-none place-items-center rounded-full sm:size-[58px] sm:rounded-[14px] ${look.tone}`}
          aria-hidden="true"
        >
          <Icon className="size-[22px] sm:size-[26px]" strokeWidth={1.8} />
        </span>

        <div className="min-w-0 flex-1">
          {/* ชื่อโปรเจคอยู่เหนือชื่องานบนมือถือ และไปอยู่ขวาสุดบนจอใหญ่ ตามดีไซน์ */}
          <p className="mb-0.5 text-[12.5px] font-semibold text-muted-foreground sm:hidden">
            {projName(p)}
          </p>
          <div className="flex items-start justify-between gap-4">
            <button
              type="button"
              onClick={onOpen}
              className="min-w-0 text-left text-[15px] font-bold hover:text-primary hover:underline max-sm:-my-1.5 max-sm:flex max-sm:min-h-9 max-sm:items-center"
            >
              {t.name}
            </button>
            <span className="hidden flex-none text-[12.5px] text-muted-foreground sm:block">
              {projName(p)}
            </span>
          </div>

          {t.brief ? (
            <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">{t.brief}</p>
          ) : (
            <p className="mt-1 text-[13px] text-muted-foreground/70">ยังไม่มีรายละเอียดงานจาก PM</p>
          )}

          {/* เหตุผลที่ถูกตีกลับอยู่บนการ์ด ไม่ใช่หลังการกดเปิดดู —
              เดิมต้องกดชื่องานถึงจะเห็น คนจึงกด "ส่งแก้ไข" โดยไม่รู้ว่าต้องแก้อะไร แล้วส่งของเดิมกลับไป */}
          {stage === "revise" && <BackNote back={t.back} />}
          {/* ความเห็นจริงจากลูกค้า (หมุด/ไฟล์แนบ) ให้ผู้รับงานเห็นตรง ไม่ใช่แค่สรุปของ PM (PRJ-P26) */}
          {stage === "revise" && <ClientComments pj={p.pj} taskName={t.name} />}

          {/* PM ทวงงานใบนี้ — ต้องเห็นบนการ์ด ไม่ใช่รอให้ไปตามกันในไลน์ */}
          {nudge && (
            <div className="mt-2 rounded-[13px] bg-[var(--warning-soft)] px-3.5 py-2.5">
              <p className="text-[12.5px] font-bold text-[var(--warning)]">PM ทวงงานนี้</p>
              <p className="mt-1 text-[13px] leading-relaxed break-words">{nudge.tx}</p>
              <em className="num mt-1 block text-[11.5px] text-muted-foreground not-italic">
                {thaiStamp(nudge.at)} น.
              </em>
            </div>
          )}

          {/* มอบหมายเมื่อไร และเปลี่ยนอะไรล่าสุด — แยกงานใหม่ออกจากงานเก่าได้โดยไม่ต้องเปิดดู */}
          <p className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11.5px] text-muted-foreground">
            {t.lastChange && (
              <span className="rounded-full bg-accent px-2.5 py-0.5 font-bold text-primary">
                {CHANGE_LABEL[t.lastChange.what]}
              </span>
            )}
            {t.assignedAt && <span className="num">มอบหมาย {thaiStamp(t.assignedAt)} น.</span>}
            <span>โดย {t.lastChange?.by || p.pm}</span>
            {t.files.length > 0 && (
              <span className="num inline-flex items-center gap-1">
                <FileIcon className="size-[13px]" strokeWidth={2} />
                {t.files.length} ไฟล์
              </span>
            )}
          </p>

          {/* มือถือ: เส้นประคั่นก่อนแถวกำหนดส่ง/ปุ่มส่งงาน ตามต้นแบบ my-tasks.html (mt-mobile) */}
          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-3 max-sm:mt-3 max-sm:gap-2 max-sm:border-t max-sm:border-dashed max-sm:border-[#ECE3E5] max-sm:pt-3">
            <p
              className={`text-[13px] font-semibold ${late ? "text-destructive" : "text-foreground"}`}
            >
              {whenText(t, stage, today)}
            </p>
            {/* แชทกลุ่มของโปรเจค — สายเดียวกับที่ PM ใช้ (ยกจากระบบต้นฉบับ 6 ต.ค. 2569) */}
            <ChatButton onClick={onChat} />
            {/* ตอบ PM ได้จากหน้าของตัวเอง ไม่ต้องเข้าหน้าโปรเจคของ PM ซึ่งบทบาทพนักงานเปิดไม่ได้ */}
            <button
              type="button"
              onClick={onTalk}
              className="text-[12.5px] font-semibold text-primary hover:underline max-sm:-my-1.5 max-sm:flex max-sm:min-h-9 max-sm:w-full max-sm:items-center max-sm:text-left"
            >
              {nudge ? "ตอบ PM" : "คุยกับ PM เรื่องงานนี้"}
              {talks.length > 0 ? ` (${talks.length})` : ""}
              {/* มีข้อความใหม่จาก PM — จุดแดงพร้อมจำนวน เหมือนแอปแชท */}
              {unread > 0 && (
                <i className="num ml-1.5 inline-grid h-[18px] min-w-[18px] place-items-center rounded-full bg-primary px-1 text-[11px] font-bold text-primary-foreground not-italic">
                  {unread}
                </i>
              )}
            </button>
            {stuck.length > 0 && (
              <span className="tag t-late" title={stuck.map((x) => x.name).join(" · ")}>
                <i />
                {waitText(p.tasks, t)}
              </span>
            )}
            {t.waitingOn && (
              <span className="tag t-job" title={t.waitingOn.note}>
                <i />
                {WAIT_KIND_LABEL[t.waitingOn.kind]} {manualWaitDays(t, today) > 0 ? `${manualWaitDays(t, today)} วัน` : ""}
              </span>
            )}
            {(stage === "recv" || stage === "revise") && (
              <button
                type="button"
                className="text-[12.5px] font-semibold text-muted-foreground hover:underline"
                onClick={onWait}
              >
                {t.waitingOn ? "เลิกรอข้อมูล" : "รอข้อมูล"}
              </button>
            )}
            {canSend && (
              <button
                type="button"
                onClick={onSend}
                /* มือถือขยายปุ่มเต็มแถว นิ้วกดง่าย */
                className="btn solid btn-solid btn-mini max-sm:h-[34px]! max-sm:rounded-[10px]! max-sm:px-4! max-sm:text-[13px]!"
              >
                {stage === "revise" ? "ส่งแก้ไข" : "ส่งงาน"}
              </button>
            )}
          </div>
        </div>
      </div>
    </article>
  );
}

/** บรรทัดวันของการ์ด — แต่ละขั้นสนใจคนละวัน */
function whenText(t: ProjectTask, stage: Stage, today: string) {
  if (stage === "recv") {
    const over = daysBetween(t.due, today);
    return over > 0 ? `เลยกำหนด ${over} วัน` : `กำหนดส่ง ${thaiDate(t.due)}`;
  }
  if (stage === "done") {
    return t.doneAt ? `อนุมัติเมื่อ ${stamp(t.doneAt)}` : "อนุมัติแล้ว";
  }
  const sub = lastSub(t);
  return sub ? `ส่งเมื่อ ${stamp(sub.at)}` : "—";
}

// ─── กล่องรายละเอียด ──────────────────────────────────────────────

function DetailDialog({
  row,
  today,
  onClose,
}: {
  row: Row;
  today: string;
  onClose: () => void;
}) {
  const { p, t } = row;
  const stage = stageOf(t);
  const sub = lastSub(t);
  const late = stage === "recv" && daysBetween(t.due, today) > 0;
  /* รอบใหม่อยู่บนสุด คนอ่านจะได้เห็นของล่าสุดก่อนแล้วค่อยไล่ลงไปดูรอบก่อน */
  const subs = [...(t.subs ?? [])].reverse();

  return (
    <Sheet title={projName(p)} onClose={onClose} footer={null}>
      {/* โจทย์กับไฟล์จาก PM ขึ้นทุกขั้น — ส่งไปแล้วหรือถูกตีกลับก็ยังต้องเปิดอ่านโจทย์ได้ */}
      <h3 className="text-[15px] font-bold">{t.name}</h3>
      {t.brief ? (
        <p className="mt-1.5 text-[13.5px] leading-relaxed text-muted-foreground">{t.brief}</p>
      ) : (
        <p className="mt-1.5 text-[13.5px] text-muted-foreground/70">
          PM ยังไม่ได้เขียนรายละเอียดงานใบนี้
        </p>
      )}

      <p className="mt-5 mb-2 text-[11.5px] text-muted-foreground">ไฟล์จาก PM</p>
      <FileList names={t.files.map((f) => ({ n: f.n, sz: f.sz, fileId: f.fileId, path: f.path }))} empty="ไม่มีไฟล์แนบ" />

      {/* เอกสารของทั้งโปรเจค (บรีฟ คู่มือแบรนด์ ไฟล์จากลูกค้า) — ทีมที่ได้รับงานต้องเห็นด้วย (PRJ-P18)
          RLS my_project() ให้คนที่ถืองานในโปรเจคอ่าน project_docs ได้อยู่แล้ว */}
      {p.docs && p.docs.length > 0 && (
        <>
          <p className="mt-5 mb-2 text-[11.5px] text-muted-foreground">เอกสารโปรเจค</p>
          <ul className="flex flex-col gap-2">
            {p.docs.map((d) => (
              <li key={d.n} className="flex items-center gap-3">
                <FileIcon className="size-[15px] flex-none text-muted-foreground" strokeWidth={2} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] font-medium">{d.n}</span>
                  <em className="block text-[11.5px] text-muted-foreground not-italic">
                    {fileKindLabel(d.n)}
                    {d.sz ? ` · ${d.sz}` : ""}
                    {d.by ? ` · โดย ${d.by}` : ""}
                  </em>
                </span>
                {d.url ? (
                  <a
                    href={d.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="lnk flex flex-none items-center gap-1"
                  >
                    <DownloadIcon className="size-[14px]" strokeWidth={2} />
                    เปิดลิงก์
                  </a>
                ) : (
                  <DownloadLink fileId={d.fileId} path={d.path} />
                )}
              </li>
            ))}
          </ul>
        </>
      )}

      <dl className="mt-5 grid gap-4 sm:grid-cols-2">
        <Kv k="ผู้มอบหมาย" v={t.lastChange?.by || p.pm} />
        <Kv k="กำหนดส่ง" v={thaiDate(t.due)} warn={late} />
        {t.assignedAt && <Kv k="มอบหมายเมื่อ" v={`${thaiStamp(t.assignedAt)} น.`} />}
        {t.lastChange && (
          <Kv
            k="เปลี่ยนแปลงล่าสุด"
            v={`${CHANGE_LABEL[t.lastChange.what]} · ${thaiStamp(t.lastChange.at)} น.`}
          />
        )}
      </dl>

      {stage !== "recv" && <hr className="mt-5 border-border" />}

      {stage === "sent" && sub && (
        <>
          <dl className="mt-5 grid gap-4 sm:grid-cols-3">
            <Kv k="ส่งเมื่อ" v={stamp(sub.at)} />
            <div>
              <dt className="text-[11.5px] text-muted-foreground">สถานะ</dt>
              <dd className="mt-1">
                <span className="tag t-early">
                  <i />
                  รอตรวจสอบ
                </span>
              </dd>
            </div>
            {/* บอกรอบเฉพาะเมื่อเคยส่งแก้แล้ว (มากกว่า 1 รอบ) */}
            {subs.length > 1 && <Kv k="รอบที่" v={String(subs.length)} />}
          </dl>
          <div className="mt-4">
            {/* ส่งที่อยู่ไฟล์ของรอบนี้ให้ปุ่มด้วย ผู้ส่งจะได้เปิดไฟล์ที่ตัวเองส่งได้ (PRJ-P19) */}
            <FileList
              names={sub.files.map((n) => ({ n, path: sub.refs?.find((r) => r.name === n)?.path }))}
              empty="ไม่ได้แนบไฟล์"
            />
          </div>
          {sub.note && <p className="mt-3.5 text-[13.5px] leading-relaxed">{sub.note}</p>}
        </>
      )}

      {stage === "revise" && (
        <div className="mt-5">
          <BackNote back={t.back} />
        </div>
      )}

      {stage === "done" && (
        <ul className="mt-5 divide-y divide-border">
          {subs.map((sb, i) => (
            <li key={`${sb.at}-${i}`} className="py-3.5 first:pt-0 last:pb-0">
              <div className="flex flex-wrap items-center gap-2.5">
                <b className="text-[13px] font-bold">ครั้งที่ {subs.length - i}</b>
                <span className="num text-[12.5px] text-muted-foreground">{stamp(sb.at)}</span>
                <span className={`tag ${i === 0 ? "t-ok" : "t-miss"}`}>
                  <i />
                  {i === 0 ? "ผ่านแล้ว" : "ตีกลับให้แก้"}
                </span>
                <DownloadLink className="ml-auto" />
              </div>
              <p className="num mt-1 text-[12.5px] text-muted-foreground">
                {sb.files.join(" · ") || "ไม่ได้แนบไฟล์"}
              </p>
            </li>
          ))}
          {subs.length === 0 && (
            <li className="py-3 text-[13px] text-muted-foreground">ไม่มีประวัติการส่งงาน</li>
          )}
        </ul>
      )}
    </Sheet>
  );
}

// ─── กล่องส่งงาน ──────────────────────────────────────────────────

function SubmitDialog({
  row,
  me,
  onClose,
  onSent,
}: {
  row: Row;
  me: string;
  onClose: () => void;
  onSent: () => void;
}) {
  const { p, t } = row;
  const revise = stageOf(t) === "revise";
  const [files, setFiles] = useState<PickedFile[]>([]);
  const [note, setNote] = useState("");
  /*
   * สลับไปอ่านโจทย์ได้ในหน้าต่างเดิม (ผู้ใช้กำหนด 23 ก.ย. 2569)
   * บังคับปิดแล้วเปิดใหม่ = สิ่งที่พิมพ์ค้างไว้หาย แล้วคนส่งงานผิดโจทย์
   * ไฟล์กับหมายเหตุอยู่ในสเตตของกล่องนี้ สลับมุมมองจึงไม่ล้างของที่กรอกไว้
   */
  const [brief, setBrief] = useState(false);
  const [touched, setTouched] = useState(false);
  /** ไฟล์ยังอัปโหลดไม่เสร็จตอนกดส่ง */
  const [busyWarn, setBusyWarn] = useState(false);
  /** กำลังส่ง / เหตุผลที่ส่งไม่สำเร็จ — ขึ้น "ส่งงานแล้ว" เฉพาะเมื่อฐานข้อมูลรับจริง (PRJ-P23) */
  const [sendBusy, setSendBusy] = useState(false);
  const [sendErr, setSendErr] = useState("");
  /* เวลาที่แนบแต่ละไฟล์ — ใช้บอกว่าอัปโหลด (จำลอง) เสร็จหรือยัง */
  const addedAt = useRef<Record<string, number>>({});

  /* ต้องมีอย่างน้อยอย่างหนึ่ง ไม่งั้น PM เปิดมาแล้วไม่รู้ว่าได้อะไรมา */
  const empty = files.length === 0 && !note.trim();

  return (
    <Sheet
      title={t.name}
      onClose={onClose}
      steady
      footer={
        <>
          <button
            type="button"
            className="btn glass-thin flex-1 justify-center sm:flex-none"
            onClick={brief ? () => setBrief(false) : onClose}
          >
            {brief ? "กลับไปกรอกฟอร์ม" : "ยกเลิก"}
          </button>
          <button
            type="button"
            className="btn solid btn-solid flex-1 justify-center sm:flex-none"
            disabled={sendBusy}
            onClick={() => {
              const now = Date.now();
              if (files.some((f) => now - (addedAt.current[f.id] ?? 0) < UPLOAD_WAIT_MS)) {
                setBusyWarn(true);
                return;
              }
              setTouched(true);
              if (empty) {
                /* เตือนที่ฟอร์ม ไม่ใช่ที่หน้าอ่านโจทย์ */
                setBrief(false);
                return;
              }
              /*
                * ส่งไฟล์ขึ้นถังของระบบก่อน (รอบที่ 154) — คนตรวจจะได้กดเปิดไฟล์ได้จริง
                * ไฟล์ไหนขึ้นไม่สำเร็จก็ยังส่งงานได้ แต่จะเห็นแค่ชื่อเหมือนเดิม
                * รอผลจากฐานข้อมูลก่อนปิดกล่อง/ขึ้น "ส่งงานแล้ว" — ไม่รับก็บอกเหตุผล (PRJ-P05/P23)
                */
              setSendErr("");
              setSendBusy(true);
              void (async () => {
                const refs: { name: string; path: string }[] = [];
                /* ไฟล์ที่อัปโหลดขึ้นถังไม่สำเร็จในโหมดจริง — เดิมส่งงานต่อโดยเก็บแค่ชื่อเงียบ ๆ
                   คนตรวจเปิดไม่ได้และได้เหตุผลผิด ต้องบอกผู้ส่งให้ลองใหม่ (PRJ-P22)
                   ชนิด/ขนาดถูกกันตั้งแต่ตอนเลือกด้วย fileReject แล้ว ที่เหลือคืออัปโหลดล้มชั่วคราว */
                const failed: string[] = [];
                for (const f of files) {
                  if (!f.fileId) continue;
                  const path = await uploadProjectFile(p.pj, f.fileId);
                  if (path) refs.push({ name: f.name, path });
                  else if (hasBackend) failed.push(f.name);
                }
                if (failed.length) {
                  setSendBusy(false);
                  setSendErr(`อัปโหลดไฟล์ไม่สำเร็จ: ${failed.join(", ")} — ลองใหม่อีกครั้ง`);
                  return;
                }
                const res = await submitWork(p.pj, t.name, {
                  by: me,
                  files: files.map((f) => f.name),
                  note: note.trim(),
                  at: bkkStamp(),
                  refs,
                });
                setSendBusy(false);
                if (!res.ok) {
                  setSendErr(res.message);
                  return;
                }
                onSent();
              })();
            }}
          >
            {sendBusy ? "กำลังส่ง…" : revise ? "ส่งแก้ไข" : "ส่งงาน"}
          </button>
        </>
      }
    >
      <div className="flex items-center justify-between gap-3 border-b border-border pb-3">
        <h3 className="text-[14px] font-bold">
          {brief ? "รายละเอียดงาน" : revise ? "ส่งแก้ไข" : "ส่งงาน"}
        </h3>
        <button
          type="button"
          onClick={() => setBrief((v) => !v)}
          className="text-[12.5px] font-semibold text-primary hover:underline"
        >
          {brief ? "‹ กลับไปกรอกฟอร์ม" : "ดูรายละเอียดงาน"}
        </button>
      </div>

      {brief && (
        <div className="mt-4">
          <p className="text-[13px] font-semibold text-muted-foreground">{projName(p)}</p>
          <h4 className="mt-1 text-[15px] font-bold">{t.name}</h4>
          {t.brief ? (
            <p className="mt-1.5 text-[13.5px] leading-relaxed text-muted-foreground">{t.brief}</p>
          ) : (
            <p className="mt-1.5 text-[13.5px] text-muted-foreground/70">
              PM ยังไม่ได้เขียนรายละเอียดงานใบนี้
            </p>
          )}
          {revise && (
            <div className="mt-4">
              <BackNote back={t.back} />
            </div>
          )}
          <p className="mt-5 mb-2 text-[11.5px] text-muted-foreground">ไฟล์จาก PM</p>
          <FileList names={t.files.map((f) => ({ n: f.n, sz: f.sz, fileId: f.fileId, path: f.path }))} empty="ไม่มีไฟล์แนบ" />
          <dl className="mt-5 grid gap-4 sm:grid-cols-2">
            <Kv k="ผู้มอบหมาย" v={t.lastChange?.by || p.pm} />
            <Kv k="กำหนดส่ง" v={thaiDate(t.due)} />
            {t.assignedAt && <Kv k="มอบหมายเมื่อ" v={`${thaiStamp(t.assignedAt)} น.`} />}
          </dl>
          <p className="mt-5 text-[12.5px] text-muted-foreground">
            สิ่งที่กรอกไว้ยังอยู่ กดกลับไปกรอกฟอร์มได้เลย
          </p>
        </div>
      )}

      <div className={brief ? "hidden" : undefined}>
      {/* ส่งแก้ไข = ต้องเห็นสิ่งที่ต้องแก้อยู่ตรงหน้า ไม่ต้องสลับไปหน้าโจทย์ก่อน */}
      {revise && (
        <div className="mt-4">
          <BackNote back={t.back} />
        </div>
      )}
      <div className="mt-4">
        <FileDrop
          files={files}
          onChange={(next) => {
            const now = Date.now();
            for (const f of next) if (!(f.id in addedAt.current)) addedAt.current[f.id] = now;
            setFiles(next);
            setBusyWarn(false);
            if (touched) setTouched(false);
          }}
          title="ลากไฟล์มาวางที่นี่ หรือกดเพื่อเลือกไฟล์"
          label="เลือกไฟล์ผลงาน"
          reject={fileReject}
        />
      </div>

      <div className="mt-4">
        <Field
          label="หมายเหตุถึง PM"
          error={
            busyWarn
              ? "รอให้ไฟล์อัปโหลดเสร็จก่อนส่ง"
              : touched && empty
                ? "แนบไฟล์หรือเขียนหมายเหตุอย่างน้อยหนึ่งอย่าง"
                : undefined
          }
        >
          <textarea
            value={note}
            onChange={(e) => {
              setNote(e.target.value);
              if (touched) setTouched(false);
            }}
            placeholder="บอกสั้นๆ ว่าทำอะไรไปบ้าง"
            className="field-control h-[86px] resize-y py-2.5 leading-relaxed"
          />
        </Field>
      </div>
      {sendErr && (
        <p className="mt-3 text-[12.5px] font-semibold text-destructive">{sendErr}</p>
      )}
      </div>
    </Sheet>
  );
}

// ─── คุยกับ PM เรื่องงานใบนี้ ─────────────────────────────────────

/**
 * ผู้รับงานอ่านและตอบข้อความที่ PM ส่งมาเรื่องงานของตัวเอง
 *
 * แชทโปรเจคอยู่ในหน้าของ PM ซึ่งบทบาทพนักงานเปิดไม่ได้ (กติกาเมนูตามบทบาท)
 * เอาเฉพาะส่วนที่เกี่ยวกับงานของตัวเองมาไว้ตรงนี้แทน ไม่ต้องให้สิทธิ์เข้าหน้าของ PM
 */
function TalkDialog({
  row,
  me,
  onClose,
  onSent,
}: {
  row: Row;
  me: string;
  onClose: () => void;
  onSent: () => void;
}) {
  const { p, t } = row;
  const talks = taskTalks(usePm(), p.pj, t.name);
  const [tx, setTx] = useState("");
  const [err, setErr] = useState(false);

  /* เปิดอ่านแล้วถือว่าอ่านถึงข้อความล่าสุด — จุดแดงบนปุ่มจะได้หายไป */
  const talkCount = talks.length;
  useEffect(() => {
    markTalkRead(me, p.pj, t.name, talks);
    /* ใช้จำนวนข้อความเป็นตัวกระตุ้น ไม่ใช่ตัวอาเรย์ที่สร้างใหม่ทุกครั้งที่วาดจอ */
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me, p.pj, t.name, talkCount]);

  /* ส่งแล้วไม่ปิดกล่อง ข้อความต่อท้ายให้เห็นทันทีเหมือนแอปแชท (เจ้าของสั่ง 5 ต.ค. 2569) */
  function send() {
    const v = tx.trim();
    if (!v) return setErr(true);
    postTaskTalk(p.pj, t.name, me, v, bkkStamp());
    setTx("");
    onSent();
  }

  return (
    <Sheet
      title={t.name}
      onClose={onClose}
      steady
      footer={
        <>
          <button type="button" className="btn glass-thin flex-1 justify-center sm:flex-none" onClick={onClose}>
            ปิด
          </button>
          <button
            type="button"
            className="btn solid btn-solid flex-1 justify-center sm:flex-none"
            onClick={send}
          >
            ส่งถึง PM
          </button>
        </>
      }
    >
      <p className="text-[12.5px] text-muted-foreground">
        {projName(p)} · กำหนดส่ง {thaiDate(t.due)}
      </p>
      <TalkList talks={talks} pmName={p.pm} me={me} />
      <div className="mt-4">
        <label htmlFor="talk-tx" className="mb-1.5 block text-[12.5px] font-semibold text-muted-foreground">
          ข้อความถึง PM
        </label>
        <textarea
          id="talk-tx"
          autoFocus
          rows={3}
          value={tx}
          onChange={(e) => {
            setTx(e.target.value);
            setErr(false);
          }}
          placeholder="พิมพ์ข้อความถึง PM แล้วกด Enter"
          onKeyDown={(e) => {
            /* Enter ส่งเลย · Shift+Enter ขึ้นบรรทัดใหม่ — เหมือนแอปแชททั่วไป */
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
          className="field-control w-full resize-y py-2.5 text-[13.5px] leading-relaxed"
        />
        {err && <p className="mt-2 text-[12.5px] text-destructive">เขียนข้อความก่อนส่ง</p>}
      </div>
    </Sheet>
  );
}

// ─── ชิ้นเล็ก ─────────────────────────────────────────────────────

/**
 * สิ่งที่ PM สั่งให้แก้ — ขึ้นทุกที่ที่คนทำงานกำลังจะกดส่งใหม่ (การ์ดงาน กล่องส่งงาน กล่องรายละเอียด)
 * ตีกลับแล้วไม่บอกเหตุผลถือเป็นข้อมูลหาย ต้องบอกตรง ๆ ว่า PM ยังไม่ได้เขียน
 */
/*
 * ความเห็นจากลูกค้าแบบเต็ม (หมุดบนรูป + ไฟล์แนบ) สำหรับผู้รับงาน (PRJ-P26)
 * BackNote สรุปเป็นข้อความอย่างเดียว · ตรงนี้ให้ทีมเห็นคอมเมนต์จริงทีละไฟล์ อ่านอย่างเดียว
 * ทีมอ่าน review_rounds/comments/files ได้อยู่แล้ว (can_see_pm) ไม่ต้องเปิดสิทธิ์ใหม่
 */
function ClientComments({ pj, taskName }: { pj: string; taskName: string }) {
  const reviews = useClientReviews();
  const round = latestRound(reviews, pj, taskName);
  if (!round || round.comments.length === 0) return null;
  return (
    <div className="mt-2 rounded-[14px] border border-border bg-card px-4 py-3.5">
      <h5 className="mb-2 text-[13px] font-bold">ความเห็นจากลูกค้า</h5>
      <ClientCommentList round={round} />
    </div>
  );
}

function BackNote({ back }: { back?: ProjectTask["back"] }) {
  if (!back) {
    return (
      <p className="rounded-[14px] bg-muted px-4 py-3 text-[13px] text-muted-foreground">
        PM ตีกลับโดยไม่ได้เขียนเหตุผล · ถาม PM ก่อนส่งใหม่
      </p>
    );
  }
  return (
    <div className="rounded-[14px] bg-[var(--destructive-soft)] px-4 py-3.5">
      <h5 className="text-[13px] font-bold text-destructive">สิ่งที่ต้องแก้ตามที่ PM ตีกลับ</h5>
      {/* ความเห็นลูกค้าที่ PM ส่งต่อมาเป็นหลายบรรทัด (composeReason บรรทัดละจุด)
          ต้องคงบรรทัดไว้ ไม่งั้นยุบรวมเป็นก้อนเดียวจนทีมอ่านไม่รู้ว่ามีกี่จุด (PRJ-P26) */}
      <p className="mt-1.5 text-[13px] leading-relaxed whitespace-pre-line text-destructive">{back.why}</p>
      <em className="num mt-1.5 block text-[11.5px] text-muted-foreground not-italic">
        {/* บางใบเก็บเป็นรหัสพนักงาน — คนอ่านต้องเห็นชื่อ ไม่ใช่รหัส */}
        {back.by ? memberName(back.by) : "PM"} · {thaiDate(back.at.split(" ")[0])}
      </em>
    </div>
  );
}

function Kv({ k, v, warn }: { k: string; v: string; warn?: boolean }) {
  return (
    <div>
      <dt className="text-[11.5px] text-muted-foreground">{k}</dt>
      <dd className={`mt-1 text-[13.5px] font-semibold ${warn ? "text-destructive" : ""}`}>
        {v}
      </dd>
    </div>
  );
}

/** ไฟล์พร้อมขนาด (ถ้ารู้) — ไฟล์จาก PM มีขนาด ไฟล์ที่ส่งงานเก็บแต่ชื่อ ตามต้นแบบ fileRow */
function FileList({ names, empty }: { names: { n: string; sz?: string; fileId?: string; path?: string }[]; empty: string }) {
  if (names.length === 0) {
    return <p className="text-[13px] text-muted-foreground">{empty}</p>;
  }
  return (
    <ul className="flex flex-col gap-2">
      {names.map(({ n, sz, fileId, path }) => (
        <li key={n} className="flex items-center gap-3">
          <FileIcon className="size-[15px] flex-none text-muted-foreground" strokeWidth={2} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-medium">{n}</span>
            <em className="block text-[11.5px] text-muted-foreground not-italic">
              {fileKindLabel(n)}
              {sz ? ` · ${sz}` : ""}
            </em>
          </span>
          <DownloadLink fileId={fileId} path={path} />
        </li>
      ))}
    </ul>
  );
}

/*
 * ไฟล์ที่แนบหลังมีที่เก็บในเครื่องแล้ว (file-store) กดเปิดได้จริง
 * ไฟล์เก่าที่แนบไว้ก่อนหน้านี้ยังไม่มีไบต์ ปุ่มจึงบอกตรง ๆ แทนที่จะทำเป็นว่าโหลดได้
 */
function DownloadLink({ className = "", fileId, path }: { className?: string; fileId?: string; path?: string }) {
  return (
    <button
      type="button"
      className={`lnk flex flex-none items-center gap-1 ${className}`}
      onClick={() => {
        /* ไฟล์ที่อยู่ในถังของระบบเปิดได้จากทุกเครื่อง (รอบที่ 157) ไฟล์เก่าเปิดได้แค่เครื่องที่แนบ */
        void openTaskFile({ path, fileId }).then((msg) => msg && window.alert(msg));
      }}
    >
      <DownloadIcon className="size-[14px]" strokeWidth={2} />
      {path || fileId ? "เปิดไฟล์" : "ดาวน์โหลด"}
    </button>
  );
}



/** "2026-09-06 16:45" → "6 ก.ย. 2569 16:45 น." */
function stamp(value: string) {
  const [day, time] = value.split(" ");
  return time ? `${thaiDate(day)} ${time} น.` : thaiDate(day);
}

/** ปุ่มเปิดแชทกลุ่มของโปรเจค (ยกจากระบบต้นฉบับ ERP_Test) */
function ChatButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="btn glass-thin btn-mini gap-1.5 text-primary">
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20.5l1.4-4.6A8 8 0 1 1 21 12z" />
      </svg>
      แชทโปรเจค
    </button>
  );
}

/* ── รอข้อมูล (รอบที่ 145) ───────────────────────────────────────
   คนทำกดเองเมื่อค้างเพราะเรื่องนอกแผน เช่น รอรูปจากลูกค้า
   ไม่ล็อกการส่งงาน — แค่บอกทีม และกันไม่ให้เวลารอกลายเป็นความช้าของคนทำ */

const WAIT_KINDS: WaitKind[] = ["customer", "file", "other"];

/** เลิกรอข้อมูลของใบนี้ — ได้ของที่รอแล้ว */
async function dropWait(row: Row) {
  /* อ้างใบงานด้วย idx จริง — อาเรย์ของบทบาททีมงานถูกตัดตามสิทธิ์ (PRJ-P05/P24) */
  await sbTaskWaitClear(row.p.pj, row.t.idx ?? row.p.tasks.indexOf(row.t));
  refreshPmNow();
}

function WaitDialog({
  row,
  onClose,
  onDone,
}: {
  row: Row;
  onClose: () => void;
  onDone: (msg: string) => void;
}) {
  const [kind, setKind] = useState<WaitKind>("customer");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  async function save() {
    setBusy(true);
    const res = await sbTaskWaitSet(row.p.pj, row.t.idx ?? row.p.tasks.indexOf(row.t), kind, note);
    setBusy(false);
    if (!res.ok) {
      setErr(
        res.reason === "not_mine"
          ? "กดได้เฉพาะคนที่ถืองานใบนี้"
          : res.reason === "not_open"
            ? "งานที่ส่งไปแล้วหรือเสร็จแล้วกดรอข้อมูลไม่ได้ — ใช้กับงานที่กำลังทำอยู่หรือที่ต้องแก้ไข"
            : "บันทึกไม่สำเร็จ ลองใหม่อีกครั้ง",
      );
      return;
    }
    refreshPmNow();
    onDone(`บันทึกว่า${WAIT_KIND_LABEL[kind]}แล้ว`);
  }

  return (
    <Sheet
      title={`รอข้อมูล · ${row.t.name}`}
      narrow
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn glass-thin" onClick={onClose}>
            ยกเลิก
          </button>
          <button type="button" className="btn solid btn-solid" disabled={busy} onClick={() => void save()}>
            บันทึก
          </button>
        </>
      }
    >
      <div className="grid gap-3">
        <div>
          <span className="mb-1.5 block text-[12.5px] font-semibold text-muted-foreground">รออะไรอยู่</span>
          <div className="seg glass-thin" role="group" aria-label="เรื่องที่รอ">
            {WAIT_KINDS.map((k) => (
              <button
                key={k}
                type="button"
                className={kind === k ? "on" : ""}
                aria-pressed={kind === k}
                onClick={() => setKind(k)}
              >
                {WAIT_KIND_LABEL[k]}
              </button>
            ))}
          </div>
        </div>
        <label className="block">
          <span className="mb-1.5 block text-[12.5px] font-semibold text-muted-foreground">รายละเอียด</span>
          <input
            value={note}
            aria-label="รายละเอียดที่รอ"
            className="field-control"
            placeholder="เช่น รอรูปสินค้าจากลูกค้า แจ้งไปแล้วเมื่อวาน"
            onChange={(e) => setNote(e.target.value)}
          />
        </label>
        <p className="text-[11.5px] text-muted-foreground">
          กดแล้วยังส่งงานได้ตามปกติ · เวลาที่รอจะไม่ถูกนับเป็นความช้าของคนทำ
        </p>
        {err && <p className="text-[12.5px] font-semibold text-destructive">{err}</p>}
      </div>
    </Sheet>
  );
}
