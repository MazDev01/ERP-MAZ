"use client";

import Link from "next/link";

import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { bkkNow, todayIso } from "@/lib/format";
import { lockScroll } from "@/lib/scroll-lock";
import "@/styles/mobile/ot.css";
import {
  OT_KIND,
  otKindOf,
  paidHours,
  type OtKind,
  type OtRecord,
  type OtStatus,
} from "@/lib/ot-data";
import { cancelOtRequest, refreshOt, useOtRecords } from "@/lib/ot-store";
import { endEarlyOt, extendOt, fetchOtAdjustCfg, type OtAdjustCfg } from "@/lib/supabase/ot-adjust";
import {
  CalendarIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  CloseIcon,
  PlusIcon,
} from "./icons";
import { ApproverNote } from "./approver-note";
import { ConfirmDialog } from "./confirm-dialog";
import { OtDialog } from "./ot-dialog";
import { OtSelfieCapture } from "./ot-selfie-capture";
import { OtTodayCard, fmtAddMin } from "./ot-today-card";
import { OtMissReason } from "./ot-miss-reason";
import { DocFiles } from "./doc-files";
import {
  dueOtPrompts,
  flushSelfieQueue,
  hasOtConsent,
  promptStillOpen,
  type OtPrompt,
} from "@/lib/supabase/ot-selfie";
import { queuedCount } from "@/lib/supabase/ot-selfie-queue";
import { playSelfieAlert } from "@/lib/alert-sound";
import { otIdOf } from "@/lib/supabase/ot";
import { fetchOtSelfieMine, type MineReview } from "@/lib/supabase/ot-selfie-mine";

const PER_PAGE = 10;

const TH_MONTHS = [
  "มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน",
  "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม",
];
const TH_MONTHS_SHORT = [
  "ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.",
  "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค.",
];

const STATUS_CLASS: Record<OtStatus, string> = {
  รออนุมัติ: "t-early",
  อนุมัติแล้ว: "t-ok",
  ไม่อนุมัติ: "t-late",
  ยกเลิก: "t-miss",
};

const TABS: { key: "all" | OtStatus; label: string }[] = [
  { key: "all", label: "ทั้งหมด" },
  { key: "รออนุมัติ", label: "รออนุมัติ" },
  { key: "อนุมัติแล้ว", label: "อนุมัติแล้ว" },
  { key: "ไม่อนุมัติ", label: "ไม่อนุมัติ" },
  { key: "ยกเลิก", label: "ยกเลิก" },
];

const TH_WEEKDAYS = ["อา", "จ", "อ", "พ", "พฤ", "ศ", "ส"];

/* นับถอยหลังเวลาถ่าย ตั้งแต่ระบบแจ้งเตือนจนหมดกำหนด (รอบที่ 365) */
function AlertCountdown({ deadlineAt }: { deadlineAt: string }) {
  const [left, setLeft] = useState(() => Math.max(0, new Date(deadlineAt).getTime() - Date.now()));
  useEffect(() => {
    const t = setInterval(() => setLeft(Math.max(0, new Date(deadlineAt).getTime() - Date.now())), 1000);
    return () => clearInterval(t);
  }, [deadlineAt]);
  const s = Math.floor(left / 1000);
  const mm = String(Math.floor(s / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return (
    <span className="num">
      {mm}:{ss}
    </span>
  );
}

export function OtPage() {
  const records = useOtRecords();
  /* ลิงก์จากแจ้งเตือน LINE — /ot?find=OT-2569-0123 เปิดเดือนของคำขอนั้นแล้วไฮไลต์ให้ */
  const findId = useSearchParams().get("find") ?? "";
  const found = records.find((r) => r.id === findId);
  /* เปิดมาที่เดือนปัจจุบันเสมอ — เดิมฝังเดือนกันยายนไว้ตายตัว พอถึงเดือนใหม่
     ใบที่เพิ่งยื่นวันนี้จะไม่อยู่ในเดือนที่เปิดมา ผู้ยื่นหาไม่เจอ (ไล่ทดสอบ 12 ต.ค. 2569)
     หน้าเบิกค่าใช้จ่าย บันทึกเวลา และฝั่งบัญชี ใช้วิธีเดียวกันนี้อยู่แล้ว */
  const [view, setView] = useState(() => {
    if (found) {
      const [y, m] = found.date.split("-").map(Number);
      return new Date(y, m - 1, 1);
    }
    const now = bkkNow();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });
  /*
   * ข้อมูลมาจากฐานข้อมูลทีหลังรอบวาดแรก ตอนตั้งค่า view ครั้งแรกจึงยังไม่เจอใบที่ลิงก์ชี้มา
   * ลิงก์ ?find= จากแจ้งเตือนเลยเปิดมาที่เดือนปัจจุบันเสมอ ผู้ใช้หาใบไม่เจอ
   * (เจอตอนไล่ทดลองใช้งาน 30 พ.ย. 2569) — เจอใบเมื่อไรค่อยเลื่อนไปเดือนของใบนั้น
   */
  const [jumpedFor, setJumpedFor] = useState("");
  if (found && jumpedFor !== findId) {
    /* ปรับค่าระหว่างวาด (วิธีที่ React แนะนำ) ไม่ใช่ใน effect — วาดรอบเดียวจบ ไม่กระพริบ */
    setJumpedFor(findId);
    const [fy, fm] = found.date.split("-").map(Number);
    setView(new Date(fy, fm - 1, 1));
  }

  const [tab, setTab] = useState<"all" | OtStatus>("all");
  const [page, setPage] = useState(1);
  /* หน้าบันทึกเวลาส่งลิงก์ ?new=1&date=... มาเปิดฟอร์มพร้อมวันที่ให้เลย */
  const params = useSearchParams();
  const presetDate = params.get("date") ?? undefined;
  const [dialogOpen, setDialogOpen] = useState(params.get("new") !== null);
  const [flash, setFlash] = useState<string | null>(null);
  /* มือถือ — กรองรายการเหลือวันเดียวจากแผ่นปฏิทิน (null = ทั้งเดือน) */
  const [day, setDay] = useState<string | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (flashTimer.current) clearTimeout(flashTimer.current);
    },
    [],
  );

  /*
   * คิวสุ่มถ่ายเซลฟี่ที่ถึงเวลาแล้ว (รอบที่ 355)
   * ฐานข้อมูลเผยเฉพาะคิวที่ถึงเวลา (RLS) — ดึงซ้ำทุกครึ่งนาทีและตอนกลับมาโฟกัสหน้า
   * ลิงก์จากแจ้งเตือน /ot?selfie=<id> เปิดจอถ่ายให้เลยเมื่อเจอคิวนั้น
   */
  const selfieId = params.get("selfie") ?? "";
  const [prompts, setPrompts] = useState<OtPrompt[]>([]);
  const [needConsent, setNeedConsent] = useState(false);
  const [activeSelfie, setActiveSelfie] = useState<OtPrompt | null>(null);
  /* หัวข้อจอถ่าย — ตั้งเฉพาะตอนยืนยันจบก่อน/ต่อเวลา (คิว kind='adjust') */
  const [selfieTitle, setSelfieTitle] = useState<string | undefined>(undefined);
  /*
   * โหมดปรับเวลา (จบก่อน/ต่อเวลา) — กดปุ่มแล้ว "แค่เปิดกล้อง" ยังไม่ปิด/ต่อเวลา
   * ปิด/ต่อเวลาจริงเกิดตอนกดชัตเตอร์ถ่าย (ดู beginAdjust) ปิดกล้องก่อน = ไม่เกิดอะไร
   */
  const [adjust, setAdjust] = useState<{ kind: "end" | "ext"; addMin: number; title: string } | null>(null);
  const [openedFor, setOpenedFor] = useState("");
  /* ค่าตั้งของ ot_adjust_cfg — ช่วงถ่ายช้า (lateMin) · เตือนซ้ำ (remindMin) · เพดานต่อเวลา */
  const [cfg, setCfg] = useState<OtAdjustCfg>({ extendMaxMin: 180, lateMin: 30, remindMin: 3, flagStreak: 2 });
  const cfgRef = useRef(cfg);
  useEffect(() => {
    let alive = true;
    void fetchOtAdjustCfg().then((c) => {
      if (!alive) return;
      cfgRef.current = c;
      setCfg(c);
    });
    return () => {
      alive = false;
    };
  }, []);

  const refreshPrompts = useRef(() => {});
  /* คิวที่เคยส่งเสียงเตือนแล้ว — กันเตือนซ้ำคิวเดิมทุกครั้งที่ดึงข้อมูล (ทุก 30 วิ) */
  const alertedPrompts = useRef<Set<string>>(new Set());
  /* คิวที่เตือนซ้ำ "เหลือ remindMin นาที" แล้ว — เตือนครั้งเดียวต่อคิว */
  const remindedSoon = useRef<Set<string>>(new Set());
  useEffect(() => {
    let alive = true;
    const load = async () => {
      const [due, consent] = await Promise.all([dueOtPrompts(), hasOtConsent()]);
      if (!alive) return;
      /* มีคิวสุ่มถึงเวลาใหม่ตอนเปิดหน้าอยู่ → เตือนด้วยเสียง (push เงียบเมื่อแอปโฟกัส) */
      if (due.some((p) => !alertedPrompts.current.has(p.id))) {
        for (const p of due) alertedPrompts.current.add(p.id);
        playSelfieAlert();
      }
      /* เตือนซ้ำเมื่อเหลือ remindMin นาทีก่อนหมดหน้าต่างปกติ (ก่อนเข้าช่วงถ่ายช้า) */
      const now = Date.now();
      const remindMs = cfgRef.current.remindMin * 60_000;
      if (
        due.some((p) => {
          const left = new Date(p.deadlineAt).getTime() - now;
          return left > 0 && left <= remindMs && !remindedSoon.current.has(p.id);
        })
      ) {
        for (const p of due) {
          const left = new Date(p.deadlineAt).getTime() - now;
          if (left > 0 && left <= remindMs) remindedSoon.current.add(p.id);
        }
        playSelfieAlert();
      }
      setPrompts(due);
      setNeedConsent(!consent);
    };
    refreshPrompts.current = () => void load();
    void load();
    const timer = setInterval(() => void load(), 30_000);
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => {
      alive = false;
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, []);
  /* รูปที่ถ่ายตอนออฟไลน์ยังค้างรออัป (รอบ 376) — อัปให้อัตโนมัติเมื่อมีเน็ต/กลับมาโฟกัส */
  const [queuedN, setQueuedN] = useState(0);
  const refreshQueue = useRef(() => {});
  useEffect(() => {
    let alive = true;
    const run = async () => {
      const done = await flushSelfieQueue();
      if (!alive) return;
      setQueuedN(await queuedCount());
      if (done > 0) {
        refreshPrompts.current();
        refreshOt();
      }
    };
    refreshQueue.current = () => void run();
    void run();
    const onOnline = () => void run();
    window.addEventListener("online", onOnline);
    window.addEventListener("focus", onOnline);
    const timer = setInterval(() => void run(), 60_000);
    return () => {
      alive = false;
      window.removeEventListener("online", onOnline);
      window.removeEventListener("focus", onOnline);
      clearInterval(timer);
    };
  }, []);

  /* เปิดจอถ่ายอัตโนมัติจากลิงก์แจ้งเตือน — ครั้งเดียวต่อลิงก์ */
  if (selfieId && openedFor !== selfieId && !activeSelfie) {
    const hit = prompts.find((p) => p.id === selfieId);
    if (hit) {
      setOpenedFor(selfieId);
      setActiveSelfie(hit);
    }
  }

  const inMonth = useMemo(() => {
    const prefix = `${view.getFullYear()}-${pad(view.getMonth() + 1)}`;
    return records.filter((r) => r.date.startsWith(prefix));
  }, [records, view]);

  const scoped = useMemo(() => {
    const list = tab === "all" ? inMonth : inMonth.filter((r) => r.status === tab);
    return [...list].sort((a, b) => b.date.localeCompare(a.date));
  }, [inMonth, tab]);

  const maxPage = Math.max(1, Math.ceil(scoped.length / PER_PAGE));
  const safePage = Math.min(page, maxPage);
  const from = (safePage - 1) * PER_PAGE;
  const list = scoped.slice(from, from + PER_PAGE);
  const totalPaid = inMonth.reduce((sum, r) => sum + paidHours(r), 0);

  /* มือถือ — ฐานของชิปและจำนวนคำขอ คือเดือนที่เลือก หรือวันเดียวถ้ากรองวันไว้ · แสดงทั้งหมดไม่แบ่งหน้า */
  const mBase = day ? inMonth.filter((r) => r.date === day) : inMonth;
  const mList = (tab === "all" ? [...mBase] : mBase.filter((r) => r.status === tab)).sort(
    (a, b) => b.date.localeCompare(a.date) || b.submittedAt.localeCompare(a.submittedAt),
  );

  function hoursOfKind(kind: OtKind) {
    return inMonth
      .filter((r) => otKindOf(r.date) === kind)
      .reduce((sum, r) => sum + paidHours(r), 0);
  }

  /* หน้า "โอทีวันนี้" (รอบที่ 364) — ใบโอทีของวันนี้ที่ยังมีผลอยู่
     แถบเตือนของใบนี้ไปอยู่ในการ์ดแล้ว แถบรวมด้านล่างจึงเหลือเฉพาะใบอื่น */
  const today = todayIso();
  const activeToday = useMemo(
    () =>
      records.find(
        (r) => r.date === today && (r.status === "อนุมัติแล้ว" || r.status === "รออนุมัติ"),
      ) ?? null,
    [records, today],
  );
  /* ตัดคิวที่พ้นช่วงถ่ายช้าแล้ว (เลย due เกิน lateMin) ออกจากคิวที่กดถ่ายได้ */
  const livePrompts = prompts.filter((p) => promptStillOpen(p, cfg.lateMin));
  const todayDue = activeToday ? livePrompts.find((p) => p.otNo === activeToday.id) ?? null : null;
  const otherPrompts = activeToday ? livePrompts.filter((p) => p.otNo !== activeToday.id) : livePrompts;
  /* คิวที่ใกล้หมดเวลาถ่ายสุด — ใช้โชว์ตัวนับถอยหลังรวมบนหัวแถบเตือน */
  const nearestPrompt =
    otherPrompts.length > 0
      ? otherPrompts.reduce((a, b) => (new Date(a.deadlineAt) < new Date(b.deadlineAt) ? a : b))
      : null;

  /* ไทม์ไลน์สุ่มถ่ายของใบวันนี้ — ดึงที่นี่ครั้งเดียว ส่งให้การ์ดทั้งจอคอมและมือถือ */
  const [todayReview, setTodayReview] = useState<MineReview | null>(null);
  const activeId = activeToday?.id ?? "";
  const dueId = todayDue?.id ?? "";
  useEffect(() => {
    let alive = true;
    void (async () => {
      if (!activeId) {
        if (alive) setTodayReview(null);
        return;
      }
      const id = await otIdOf(activeId);
      const data = id ? await fetchOtSelfieMine(id) : null;
      if (alive) setTodayReview(data);
    })();
    return () => {
      alive = false;
    };
  }, [activeId, dueId]);
  const flashFor = (msg: string) => {
    setFlash(msg);
    if (flashTimer.current) clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => setFlash(null), 6000);
  };
  /*
   * กดจบก่อน/ต่อเวลา = แค่เปิดกล้อง (ยังไม่เขียนอะไร) — ตาม mockup และกันกดพลาด
   * การปิด/ต่อเวลาจริงอยู่ที่ beginAdjust ซึ่งถูกเรียกตอนกดชัตเตอร์ถ่ายเท่านั้น
   */
  const openEndEarly = () => setAdjust({ kind: "end", addMin: 0, title: "ยืนยันจบก่อนเวลา" });
  const openExtend = (addMin: number) =>
    /* หัวข้อหน้ากล้องใช้ตัวจัดรูปแบบเดียวกับกล่องเลือกเวลา ไม่ปัด 20 นาทีเป็น "+0 ชม." (ME-P22) */
    setAdjust({ kind: "ext", addMin, title: `ยืนยันต่อเวลา +${fmtAddMin(addMin)}` });

  const todayCard = activeToday ? (
    <OtTodayCard
      record={activeToday}
      due={todayDue}
      review={todayReview}
      maxExtendMin={cfg.extendMaxMin}
      onShoot={(p) => {
        setSelfieTitle(undefined);
        setActiveSelfie(p);
      }}
      onEndEarly={openEndEarly}
      onExtend={openExtend}
    />
  ) : null;

  return (
    <>
    {/* คิวที่พลาดแล้ว — ให้พนักงานบอกเหตุผลเก็บไว้ให้ผู้อนุมัติ (รอบที่ 375) */}
    <OtMissReason lateMin={cfg.lateMin} />

    {/* รูปที่ถ่ายตอนออฟไลน์ยังรออัป (รอบที่ 376) — อัปอัตโนมัติเมื่อมีเน็ต */}
    {queuedN > 0 && (
      <div className="mb-3 rounded-[14px] border border-[var(--warn)]/25 bg-[var(--warn-soft)] px-4 py-3">
        <p className="text-[13.5px] font-semibold text-[var(--warn)]">
          มีรูปที่ถ่ายตอนออฟไลน์ {queuedN} รูป รออัปขึ้น
        </p>
        <p className="mt-0.5 text-[12px] text-[var(--warn)]/90">
          ระบบจะอัปให้อัตโนมัติเมื่อมีเน็ต — ต้องอัปภายใน 2 ชม. หลังจบโอที ไม่งั้นถือว่าพลาด
          <button
            type="button"
            className="ml-2 underline underline-offset-2"
            onClick={() => refreshQueue.current()}
          >
            ลองอัปเดี๋ยวนี้
          </button>
        </p>
      </div>
    )}

    {/* แถบเตือนคิวสุ่มถ่ายเซลฟี่ที่ถึงเวลาแล้ว — ขึ้นทั้งจอคอมและมือถือ (รอบที่ 355) */}
    {otherPrompts.length > 0 && (
      <div className="mb-3 rounded-[14px] border border-[var(--warn)]/25 bg-[var(--warn-soft)] px-4 py-3">
        <div className="flex items-start justify-between gap-3">
          <p className="text-[13.5px] font-semibold text-[var(--warn)]">
            ถึงเวลาถ่ายเซลฟี่ยืนยันโอที {otherPrompts.length} รายการ
          </p>
          {nearestPrompt && (
            <span className="shrink-0 rounded-full bg-[var(--primary)] px-2.5 py-0.5 text-[12.5px] font-bold text-[var(--primary-foreground)]">
              เหลือ <AlertCountdown deadlineAt={nearestPrompt.deadlineAt} />
            </span>
          )}
        </div>
        <p className="mt-0.5 text-[12px] text-[var(--warn)]/90">
          นับถอยหลังตั้งแต่ระบบเตือน — ถ่ายให้ทันก่อนหมดเวลา ไม่งั้นจะติดธงว่าพลาด
        </p>
        <div className="mt-2 flex flex-wrap gap-2">
          {otherPrompts.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setActiveSelfie(p)}
              className="btn solid btn-solid text-[12.5px]"
            >
              {p.seq === 0 ? "ถ่ายรูปแรก" : "ถ่ายเซลฟี่"} · ใบ {p.otNo} · เหลือ{" "}
              <AlertCountdown deadlineAt={p.deadlineAt} />
            </button>
          ))}
        </div>
      </div>
    )}

    {/* จอคอม (md ขึ้นไป) — หน้าตาเดิมทุกอย่าง · มือถืออยู่ในกล่อง .m-ot ข้างล่าง */}
    <div className="hidden space-y-4 md:block">
      <div className="bar">
        <div>
          <h1>โอทีของฉัน</h1>
          <ApproverNote kind="ot" />
        </div>
        <div className="tools w-full flex-wrap sm:w-auto">
          <div className="mo glass-thin w-full justify-center sm:w-auto">
            <button
              type="button"
              onClick={() => {
                setView((v) => new Date(v.getFullYear(), v.getMonth() - 1, 1));
                setPage(1);
              }}
              aria-label="เดือนก่อนหน้า"
            >
              <ChevronLeftIcon className="size-[15px]" strokeWidth={2.4} />
            </button>
            <span className="min-w-[150px]">
              {TH_MONTHS[view.getMonth()]} {view.getFullYear() + 543}
            </span>
            <button
              type="button"
              onClick={() => {
                setView((v) => new Date(v.getFullYear(), v.getMonth() + 1, 1));
                setPage(1);
              }}
              aria-label="เดือนถัดไป"
            >
              <ChevronRightIcon className="size-[15px]" strokeWidth={2.4} />
            </button>
          </div>
          <button
            type="button"
            className="btn solid btn-solid btn-block-mobile shrink-0"
            onClick={() => setDialogOpen(true)}
          >
            <PlusIcon className="size-[15px]" strokeWidth={2.2} />
            ขอทำล่วงเวลา
          </button>
        </div>
      </div>

      {flash && (
        <p className="flex items-center gap-2.5 rounded-xl border border-[var(--success)]/20 bg-[var(--success-soft)] px-4 py-3 text-sm font-medium text-[var(--success)]">
          <CheckIcon className="size-4 shrink-0" strokeWidth={2.4} />
          {flash}
        </p>
      )}

      {todayCard}

      {/* ── ชั่วโมงที่อนุมัติแล้วแยกตามเรต ── */}
      <div className="hidden gap-3.5 sm:grid sm:grid-cols-3">
        {(Object.keys(OT_KIND) as OtKind[]).map((kind) => (
          <div key={kind} className="glass rounded-2xl px-[17px] py-[15px]">
            <div className="flex items-center justify-between gap-2.5">
              <b className="text-[13.5px] font-semibold">
                โอที{OT_KIND[kind].label}
              </b>
              <em className="glass-thin rounded-full px-[9px] py-0.5 text-[11.5px] font-semibold text-muted-foreground not-italic">
                {OT_KIND[kind].rate} เท่า
              </em>
            </div>
            <p className="num mt-2 text-[27px] leading-tight font-bold">
              {hoursOfKind(kind).toFixed(2)}
              <span className="ml-1.5 text-[13px] font-semibold text-muted-foreground">
                ชั่วโมง
              </span>
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              อนุมัติแล้วในเดือนนี้
            </p>
          </div>
        ))}
      </div>

      <section className="panel glass flex flex-col">
        <div className="strip">
          <div className="tabs">
            {TABS.map((t) => {
              const count =
                t.key === "all"
                  ? inMonth.length
                  : inMonth.filter((r) => r.status === t.key).length;
              return (
                <button
                  key={t.key}
                  type="button"
                  className={tab === t.key ? "on" : ""}
                  onClick={() => {
                    setTab(t.key);
                    setPage(1);
                  }}
                >
                  {t.label} <b>{count}</b>
                </button>
              );
            })}
          </div>
          <div className="legend hidden sm:flex">
            <span><i style={{ background: "var(--warning)" }} />รออนุมัติ</span>
            <span><i style={{ background: "var(--success)" }} />อนุมัติแล้ว</span>
            <span><i style={{ background: "var(--destructive)" }} />ไม่อนุมัติ</span>
            <span><i style={{ background: "var(--neutral)" }} />ยกเลิก</span>
          </div>
        </div>

        <div className="scroll-stable hidden min-h-0 flex-1 overflow-auto md:block">
          <table className="data-table min-w-[760px]">
            <thead>
              <tr>
                <th style={{ width: 150 }}>วันที่ทำล่วงเวลา</th>
                <th style={{ width: 140 }}>ช่วงเวลา</th>
                <th className="c" style={{ width: 116 }}>ชั่วโมง</th>
                <th>งานที่ปฏิบัติ</th>
                <th style={{ width: 132 }}>สถานะ</th>
                <th className="c" style={{ width: 96 }}>จัดการ</th>
              </tr>
            </thead>
            <tbody>
              {list.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-[50px] text-center text-muted-foreground">
                    ไม่มีรายการในเดือนนี้
                  </td>
                </tr>
              ) : (
                list.map((r) => <Row key={r.id} row={r} hit={r.id === findId} />)
              )}
            </tbody>
          </table>
        </div>

        <div className="foot flex-col items-stretch gap-3 text-center sm:flex-row sm:items-center sm:text-left">
          <span>
            {scoped.length === 0
              ? "แสดง 0 รายการ"
              : `แสดง ${from + 1}–${from + list.length} จาก ${scoped.length} รายการ`}
          </span>
          <span className="sum">
            ชั่วโมงที่อนุมัติแล้วรวม<b>{totalPaid.toFixed(2)}</b> ชั่วโมง
          </span>
          <div className="pages justify-center sm:justify-start">
            <button
              type="button"
              className="glass-thin"
              disabled={safePage === 1}
              onClick={() => setPage(safePage - 1)}
              aria-label="ก่อนหน้า"
            >
              ‹
            </button>
            {Array.from({ length: maxPage }, (_, i) => i + 1).map((n) => (
              <button
                key={n}
                type="button"
                className={`glass-thin ${n === safePage ? "on" : ""}`}
                onClick={() => setPage(n)}
              >
                {n}
              </button>
            ))}
            <button
              type="button"
              className="glass-thin"
              disabled={safePage === maxPage}
              onClick={() => setPage(safePage + 1)}
              aria-label="ถัดไป"
            >
              ›
            </button>
          </div>
        </div>
      </section>
    </div>

    {/* ── มือถือ — ตามต้นแบบ attendance.html แท็บล่วงเวลา ──
        ชื่อหน้า "โอที" อยู่ที่แถบบนของ shell แล้ว แถวนี้จึงมีแค่เดือน · จำนวนคำขอ · ปุ่มปฏิทิน
        ซ่อนแถบเลื่อนเดือน การ์ดชั่วโมงแยกเรต และยอดรวมท้ายตาราง — เปลี่ยนเดือนผ่านแผ่นปฏิทิน */}
    <div className="m-ot md:hidden">
      <div className="m-ot-head">
        <p>
          <b>
            {TH_MONTHS[view.getMonth()]} {view.getFullYear() + 543}
          </b>
          <span className="num">{mBase.length} คำขอ</span>
        </p>
        <button
          type="button"
          className="m-ot-calbtn"
          aria-label="เลือกวันที่"
          onClick={() => setSheetOpen(true)}
        >
          <CalendarIcon strokeWidth={2} />
        </button>
      </div>
      <div className="m-ot-approver">
        <ApproverNote kind="ot" />
      </div>

      {todayCard && <div className="mb-3">{todayCard}</div>}

      {day && (
        <div className="m-ot-pill">
          <span>{thaiDate(day)}</span>
          <button type="button" aria-label="ล้างวันที่ที่เลือก" onClick={() => setDay(null)}>
            <CloseIcon strokeWidth={2.6} />
          </button>
        </div>
      )}

      {flash && (
        <p className="m-ot-flash flex items-center gap-2.5 rounded-xl border border-[var(--success)]/20 bg-[var(--success-soft)] px-4 py-3 text-sm font-medium text-[var(--success)]">
          <CheckIcon className="size-4 shrink-0" strokeWidth={2.4} />
          {flash}
        </p>
      )}

      <div className="m-ot-chips">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            className={tab === t.key ? "on" : ""}
            onClick={() => {
              setTab(t.key);
              setPage(1);
            }}
          >
            {t.label}
            <b className="num">
              {t.key === "all" ? mBase.length : mBase.filter((r) => r.status === t.key).length}
            </b>
          </button>
        ))}
      </div>

      <ul className="m-ot-list">
        {mList.length === 0 ? (
          <li className="m-ot-empty">{day ? "ไม่มีรายการในวันนี้" : "ไม่มีรายการในเดือนนี้"}</li>
        ) : (
          mList.map((r) => <MobileCard key={r.id} row={r} hit={r.id === findId} />)
        )}
      </ul>

      <button
        type="button"
        className="m-ot-fab"
        aria-label="ขอโอที"
        onClick={() => setDialogOpen(true)}
      >
        <PlusIcon strokeWidth={2.4} />
        <span className="sr-only">ขอโอที</span>
      </button>
    </div>

    {sheetOpen && (
      <DaySheet
        records={records}
        view={view}
        day={day}
        onClose={() => setSheetOpen(false)}
        onPick={(iso) => {
          const d = new Date(`${iso}T00:00:00`);
          setView(new Date(d.getFullYear(), d.getMonth(), 1));
          setDay(iso);
          setPage(1);
          setSheetOpen(false);
        }}
        onWholeMonth={(month) => {
          setView(month);
          setDay(null);
          setPage(1);
          setSheetOpen(false);
        }}
      />
    )}

      {dialogOpen && (
        <OtDialog
          records={records}
          presetDate={presetDate}
          onClose={() => setDialogOpen(false)}
          onSubmitted={(hours, date) => {
            setFlash(`ส่งคำขอโอที ${hours.toFixed(2)} ชั่วโมงเรียบร้อย — รอผู้อนุมัติ`);
            const d = new Date(`${date}T00:00:00`);
            setView(new Date(d.getFullYear(), d.getMonth(), 1));
            setTab("all");
            setDay(null);
            setPage(1);
            if (flashTimer.current) clearTimeout(flashTimer.current);
            flashTimer.current = setTimeout(() => setFlash(null), 6000);
          }}
        />
      )}

      {activeSelfie && (
        <OtSelfieCapture
          prompt={activeSelfie}
          needConsent={needConsent}
          title={selfieTitle}
          lateMin={cfg.lateMin}
          onClose={() => {
            setActiveSelfie(null);
            setSelfieTitle(undefined);
            refreshPrompts.current();
            refreshOt();
          }}
          onDone={(r) => {
            if (r.ok && r.queued) {
              setFlash("ไม่มีเน็ต — เก็บรูปไว้แล้ว ระบบจะอัปขึ้นให้เมื่อกลับมามีเน็ต");
              if (flashTimer.current) clearTimeout(flashTimer.current);
              flashTimer.current = setTimeout(() => setFlash(null), 6000);
            } else if (r.ok) {
              setFlash(
                r.late
                  ? "ส่งแล้ว — บันทึกว่าถ่ายช้า ผู้อนุมัติจะเห็น"
                  : r.flagged
                    ? "ส่งเซลฟี่แล้ว — รูปถูกติดธงให้ผู้อนุมัติตรวจเพิ่มเติม"
                    : "ส่งเซลฟี่ยืนยันโอทีเรียบร้อย",
              );
              if (flashTimer.current) clearTimeout(flashTimer.current);
              flashTimer.current = setTimeout(() => setFlash(null), 6000);
            }
            refreshPrompts.current();
            refreshQueue.current();
            refreshOt();
          }}
        />
      )}

      {/* จบก่อน/ต่อเวลา — เปิดกล้องก่อน ค่อยปิด/ต่อเวลาจริงตอนกดถ่าย (beginAdjust) */}
      {adjust && activeToday && (
        <OtSelfieCapture
          prompt={{
            id: "",
            otId: "",
            otNo: activeToday.id,
            seq: -1,
            kind: "adjust",
            place: activeToday.place ?? "",
            dueAt: new Date().toISOString(),
            deadlineAt: new Date(Date.now() + 10 * 60_000).toISOString(),
          }}
          needConsent={needConsent}
          title={adjust.title}
          lateMin={cfg.lateMin}
          beginAdjust={() =>
            adjust.kind === "end" ? endEarlyOt(activeId) : extendOt(activeId, adjust.addMin)
          }
          onClose={() => {
            setAdjust(null);
            refreshPrompts.current();
            refreshOt();
          }}
          onDone={(r) => {
            if (r.ok) {
              /* สำเร็จ: ปิดกล้องกลับไปที่การ์ด + โชว์แถบยืนยัน แล้วค่อยรีเฟรช
                 (เดิมไม่ปิด → refresh ทำให้ activeToday หายชั่วขณะ กล้อง remount
                  เปิดใหม่ ผู้ใช้ไม่เห็นว่าสำเร็จและกดถ่ายซ้ำได้) */
              flashFor(
                adjust.kind === "end"
                  ? "บันทึกจบก่อนเวลาแล้ว — ส่งให้ผู้อนุมัติตรวจชั่วโมงจริง"
                  : "ต่อเวลาเรียบร้อย — ถ่ายยืนยันแล้ว",
              );
              setAdjust(null);
              refreshPrompts.current();
              refreshOt();
            }
            /* ล้มเหลว: คงจอถ่ายไว้ให้เห็นเหตุผล/ลองใหม่ ไม่รีเฟรช (ยังไม่มีอะไรเปลี่ยน) */
          }}
        />
      )}
    </>
  );
}

/*
 * ยกเลิกใบโอที — เดิมเรียกแล้วทิ้งผลทันที (void) ถ้าฐานข้อมูลไม่รับ
 * (ใบถูกตัดสินไปแล้ว หรือรอบจ่ายปิดแล้ว) พนักงานกดแล้วไม่มีอะไรเกิดขึ้นและไม่รู้ว่าทำไม
 * ใบลาบอกเหตุอยู่แล้ว ใบโอทีจึงต้องบอกด้วย (เจอตอนไล่ทดสอบ 17 พ.ย. 2569)
 */
/*
 * ถอนใบโอที — ถามยืนยันก่อนเสมอ (รายงานปัญหา ME-P18)
 * ของเดิมกดปุ่ม "ยกเลิก" แล้วถอนทันที แก้คืนไม่ได้ (ใบลามีกล่องให้ใส่เหตุผลก่อนถอน)
 */
function useCancelOt() {
  const [err, setErr] = useState("");
  const [ask, setAsk] = useState<string | null>(null);
  const run = (id: string) => {
    setErr("");
    setAsk(id);
  };
  const go = () => {
    const id = ask;
    setAsk(null);
    if (!id) return;
    void cancelOtRequest(id).then((r) => {
      if (!r.ok) setErr(r.message);
    });
  };
  const dialog = (
    <ConfirmDialog
      open={ask !== null}
      title="ยกเลิกคำขอโอที"
      description={`ยกเลิกคำขอ ${ask ?? ""} ใช่หรือไม่ — ยกเลิกแล้วแก้คืนไม่ได้ ต้องยื่นใหม่`}
      confirmLabel="ยืนยันยกเลิกใบนี้"
      cancelLabel="ไม่ใช่"
      onCancel={() => setAsk(null)}
      onConfirm={go}
    />
  );
  return { err, run, dialog };
}

function Row({ row, hit }: { row: OtRecord; hit?: boolean }) {
  const cancel = useCancelOt();
  const adjusted =
    row.status === "อนุมัติแล้ว" &&
    row.approvedHours != null &&
    row.approvedHours !== row.hours;

  return (
    <tr className={hit ? "ring-2 ring-primary ring-inset" : undefined}>
      <td>
        {/* กดวันที่เพื่อไปดูเวลาทำงานจริงของเดือนนั้น ว่าวันนั้นเข้าออกกี่โมง */}
        <Link
          href={`/records?month=${row.date.slice(0, 7)}`}
          className="whitespace-nowrap hover:text-primary hover:underline"
        >
          {thaiDate(row.date)}
        </Link>
        {/* เลขที่ใบ — ผู้อนุมัติอ้างเลขนี้ พนักงานจึงต้องเห็นเลขเดียวกันที่ใบของตัวเอง */}
        <span className="why">
          {row.id} · โอที{OT_KIND[otKindOf(row.date)].label}
        </span>
      </td>
      <td className="num whitespace-nowrap">
        {hhmm(row.startMin)}–{hhmm(row.endMin)}
      </td>
      <td className="c num">
        <b className="font-semibold">{row.hours.toFixed(2)}</b>
        {adjusted && (
          <span className="adj">อนุมัติ {row.approvedHours?.toFixed(2)}</span>
        )}
      </td>
      <td>
        <span className="clip">{row.reason}</span>
        <AdjustTag row={row} />
        {/* ผู้ตัดสินไม่ได้เป็นหัวหน้าเสมอไป — ใบของบางตำแหน่งส่งถึงผู้บริหาร (ME-P17) */}
        {row.comment && <span className="why">ผู้อนุมัติ: {row.comment}</span>}
        {/* ไฟล์ที่แนบไว้ของใบนี้ — ผู้ยื่นต้องเห็นของตัวเอง (รายงานปัญหา ME-P08) */}
        <DocFiles kind="ot" no={row.id} />
        {/* ใบที่ตัดสินแล้วต้องเห็นว่าใครเป็นคนกด (ผู้ใช้สั่ง 2 ธ.ค. 2569) */}
        {row.decidedBy && (row.status === "อนุมัติแล้ว" || row.status === "ไม่อนุมัติ") && (
          <span className="why">
            {row.status === "อนุมัติแล้ว" ? "อนุมัติโดย" : "ไม่อนุมัติโดย"} {row.decidedBy}
          </span>
        )}
      </td>
      <td>
        <span className={`tag ${STATUS_CLASS[row.status]}`}>
          <i />
          {row.status}
        </span>
      </td>
      <td className="c">
        {row.status === "รออนุมัติ" ? (
          <>
            <button type="button" className="lnk" onClick={() => cancel.run(row.id)}>
              ยกเลิก
            </button>
            {cancel.err && (
              <span role="alert" className="why text-destructive">
                {cancel.err}
              </span>
            )}
            {cancel.dialog}
          </>
        ) : (
          "—"
        )}
      </td>
    </tr>
  );
}

/** การ์ดคำขอบนมือถือ — กริดตามต้นแบบ (#ot-rows > tr บนจอแคบ) เลขที่ใบซ่อน เหลือเวลายื่นแทน */
function MobileCard({ row, hit }: { row: OtRecord; hit?: boolean }) {
  const cancel = useCancelOt();
  const adjusted =
    row.status === "อนุมัติแล้ว" &&
    row.approvedHours != null &&
    row.approvedHours !== row.hours;

  return (
    <li className={`m-ot-card ${hit ? "hit" : ""}`}>
      <i className="ico">
        <ClockIcon strokeWidth={2.2} />
      </i>
      {/* กดวันที่เพื่อไปดูเวลาทำงานจริงของเดือนนั้น — เหมือนตารางจอคอม */}
      <Link href={`/records?month=${row.date.slice(0, 7)}`} className="dt">
        {thaiDate(row.date)}
      </Link>
      <span className="hr num">
        {row.hours.toFixed(2)} ชม.
        {adjusted && <span className="adj">อนุมัติ {row.approvedHours?.toFixed(2)} ชม.</span>}
      </span>
      {/* ชื่อคลาส rsn ไม่ใช่ wk — .wk ใน globals.css เป็นกริดปฏิทิน 7 ช่อง ทับกันแล้วข้อความแตกเป็นคำ ๆ (แก้ 5 ต.ค. 2569) */}
      <p className="rsn">
        {row.reason}
        <AdjustTag row={row} />
        {row.comment && <span className="cm">ผู้อนุมัติ: {row.comment}</span>}
        <DocFiles kind="ot" no={row.id} className="cm flex flex-wrap items-center gap-1.5" />
        {row.decidedBy && (row.status === "อนุมัติแล้ว" || row.status === "ไม่อนุมัติ") && (
          <span className="cm">
            {row.status === "อนุมัติแล้ว" ? "อนุมัติโดย" : "ไม่อนุมัติโดย"} {row.decidedBy}
          </span>
        )}
      </p>
      <hr className="line" />
      <span className="tm num">
        <ClockIcon strokeWidth={2} />
        {hhmm(row.startMin)}–{hhmm(row.endMin)}
      </span>
      <span className={`tag st ${STATUS_CLASS[row.status]}`}>
        <i />
        {row.status}
      </span>
      <span className="no num">ยื่น {submittedText(row.submittedAt)}</span>
      {row.status === "รออนุมัติ" && (
        <div className="ac">
          <button type="button" className="lnk" onClick={() => cancel.run(row.id)}>
            ยกเลิก
          </button>
          {cancel.err && (
            <span role="alert" className="why text-destructive">
              {cancel.err}
            </span>
          )}
          {cancel.dialog}
        </div>
      )}
    </li>
  );
}

/**
 * แผ่นเลือกวันจากล่างจอ (ต้นแบบ .m-ot-sheet) — จุดแดงใต้วันที่มีคำขอ
 * เลือกวัน = เปลี่ยนเดือนไปเดือนนั้นแล้วกรองเหลือวันเดียว · "ดูทั้งเดือน" = ล้างวัน คงเดือนที่แสดงอยู่
 * เปิดจากการกดปุ่มเท่านั้น จึงอ่านวันนี้และ document ตอน render ได้ ไม่ชนกับ SSR
 */
function DaySheet({
  records,
  view,
  day,
  onClose,
  onPick,
  onWholeMonth,
}: {
  records: OtRecord[];
  view: Date;
  day: string | null;
  onClose: () => void;
  onPick: (iso: string) => void;
  onWholeMonth: (month: Date) => void;
}) {
  const today = useMemo(() => {
    const n = bkkNow();
    return `${n.getFullYear()}-${pad(n.getMonth() + 1)}-${pad(n.getDate())}`;
  }, []);
  const [month, setMonth] = useState(() => new Date(view.getFullYear(), view.getMonth(), 1));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    const unlock = lockScroll();
    return () => {
      document.removeEventListener("keydown", onKey);
      unlock();
    };
  }, [onClose]);

  const y = month.getFullYear();
  const m = month.getMonth();
  const prefix = `${y}-${pad(m + 1)}`;
  const hasReq = new Set(records.filter((r) => r.date.startsWith(prefix)).map((r) => r.date));
  const lead = new Date(y, m, 1).getDay();
  const count = new Date(y, m + 1, 0).getDate();
  /*
   * แผ่นนี้ใช้ "ดู" คำขอ ไม่ใช่ยื่น — ปิดเดือนหน้าไว้แปลว่าคำขอที่ยื่นล่วงหน้าไว้
   * ดูหรือยกเลิกบนมือถือไม่ได้เลย (รายงานปัญหา ME-P14) จอคอมเลื่อนไปได้อยู่แล้ว
   * เปิดให้เลื่อนไปข้างหน้าได้หนึ่งปี เท่ากับระยะที่ยื่นล่วงหน้าได้
   */
  const aheadLimit = `${Number(today.slice(0, 4)) + 1}-${today.slice(5, 7)}`;
  const atLatest = prefix >= aheadLimit;

  return createPortal(
    <div
      className="m-ot-sheet md:hidden"
      role="dialog"
      aria-modal="true"
      aria-label="เลือกวันที่"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="panel-s">
        <div className="grab" />
        <div className="sh-head">
          <button type="button" aria-label="เดือนก่อนหน้า" onClick={() => setMonth(new Date(y, m - 1, 1))}>
            <ChevronLeftIcon strokeWidth={2.4} />
          </button>
          <b>
            {TH_MONTHS[m]} {y + 543}
          </b>
          <button
            type="button"
            aria-label="เดือนถัดไป"
            disabled={atLatest}
            onClick={() => setMonth(new Date(y, m + 1, 1))}
          >
            <ChevronRightIcon strokeWidth={2.4} />
          </button>
        </div>
        <div className="wd">
          {TH_WEEKDAYS.map((w) => (
            <span key={w}>{w}</span>
          ))}
        </div>
        <div className="days">
          {Array.from({ length: lead }, (_, i) => (
            <span key={`b${i}`} />
          ))}
          {Array.from({ length: count }, (_, i) => {
            const iso = `${prefix}-${pad(i + 1)}`;
            const cls = [iso === today ? "today" : "", iso === day ? "sel" : ""].join(" ").trim();
            return (
              <button
                key={iso}
                type="button"
                className={cls}
                /* วันข้างหน้าก็มีคำขอได้ (ยื่นล่วงหน้า) — แตะดูได้ (ME-P14) */
                aria-label={thaiDate(iso)}
                aria-pressed={iso === day}
                onClick={() => onPick(iso)}
              >
                <em>{i + 1}</em>
                <i className={hasReq.has(iso) ? "" : "off"} />
              </button>
            );
          })}
        </div>
        <button type="button" className="all" onClick={() => onWholeMonth(month)}>
          ดูทั้งเดือน
        </button>
      </div>
    </div>,
    document.body,
  );
}

/* ป้ายเล็กบอกว่าใบนี้จบก่อนเวลา/ต่อเวลา (ชุดปรับเวลา รอบ 370) */
function AdjustTag({ row }: { row: OtRecord }) {
  const ended = row.actualEndMin != null;
  const extended = (row.extendCount ?? 0) > 0;
  if (!ended && !extended) return null;
  const text = ended
    ? `จบก่อนเวลา · จบจริง ${hhmm(row.actualEndMin!)}`
    : `ต่อเวลา · เลิก ${hhmm(row.extendedEndMin!)}`;
  return (
    <span
      className="why num"
      style={{
        color: ended ? "var(--warning)" : "var(--primary)",
        fontWeight: 600,
      }}
    >
      {text}
    </span>
  );
}

function submittedText(at: string) {
  const [d, t] = at.split(" ");
  return t ? `${thaiDate(d)} ${t}` : thaiDate(d);
}

function pad(n: number) {
  return String(n).padStart(2, "0");
}

function hhmm(m: number) {
  return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
}

function thaiDate(iso: string) {
  const d = new Date(`${iso}T00:00:00`);
  return `${d.getDate()} ${TH_MONTHS_SHORT[d.getMonth()]} ${d.getFullYear() + 543}`;
}
