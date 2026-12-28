"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { bkkNow } from "@/lib/format";
import { useHydrated } from "@/lib/pwa";
import { lockScroll } from "@/lib/scroll-lock";
import { OT_PLACE, type OtRecord, type OtStatus } from "@/lib/ot-data";
import type { OtPrompt } from "@/lib/supabase/ot-selfie";
import type { MineReview, MineSlot } from "@/lib/supabase/ot-selfie-mine";
import { CloseIcon } from "./icons";

const TH_MONTHS_SHORT = [
  "ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.",
  "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค.",
];
const TH_WEEKDAYS = ["อา.", "จ.", "อ.", "พ.", "พฤ.", "ศ.", "ส."];

function hhmmOfMin(min: number) {
  const h = Math.floor(min / 60) % 24;
  const m = min % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}
function hhmmOfIso(iso: string) {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
function thaiDateShort(iso: string) {
  const [y, m, d] = iso.split("-").map(Number);
  const wd = new Date(y, m - 1, d).getDay();
  return `${TH_WEEKDAYS[wd]} ${d} ${TH_MONTHS_SHORT[m - 1]}`;
}

/* กติกาสั้น ๆ — เท่าที่พนักงานต้องรู้ */
const RULES = [
  "เริ่มโอที ระบบเรียกถ่ายรูปแรกเป็นจุดตั้งต้น ทำที่ไหนก็ได้",
  "ระหว่างทำ สุ่มเรียกถ่ายเป็นระยะ ไม่บอกล่วงหน้า",
  "ถ่ายภายใน 10 นาทีที่เตือน ไม่งั้นติดธงว่าพลาด",
  "ต้องเป็นเซลฟี่เห็นหน้า และอยู่ในรัศมี 100 ม. จากจุดตั้งต้น",
];

const STATUS_DOT: Record<OtStatus, string> = {
  รออนุมัติ: "var(--warning)",
  อนุมัติแล้ว: "var(--success)",
  ไม่อนุมัติ: "var(--destructive)",
  ยกเลิก: "var(--neutral)",
};

function pipColor(s: MineSlot) {
  if (s.state === "done") return s.flagged ? "var(--warning)" : "var(--success)";
  if (s.state === "missed") return "var(--destructive)";
  if (s.state === "due") return "var(--primary)";
  return "var(--border)";
}
function pipTitle(s: MineSlot) {
  if (s.state === "done")
    return `${s.shownAt ? hhmmOfIso(s.shownAt) + " · " : ""}${s.flagged ? "ติดธง" : "ในรัศมี"}${s.distM != null ? ` · ห่าง ${s.distM} ม.` : ""}`;
  if (s.state === "missed") return "พลาด — ไม่ได้ถ่ายใน 10 นาที";
  if (s.state === "due") return "ถึงคิว — รอถ่าย";
  return "ยังไม่ถึงเวลา (สุ่ม)";
}

function Countdown({ deadlineAt }: { deadlineAt: string }) {
  const [left, setLeft] = useState(() => Math.max(0, new Date(deadlineAt).getTime() - Date.now()));
  useEffect(() => {
    const t = setInterval(() => {
      setLeft(Math.max(0, new Date(deadlineAt).getTime() - Date.now()));
    }, 1000);
    return () => clearInterval(t);
  }, [deadlineAt]);
  const total = Math.floor(left / 1000);
  const mm = String(Math.floor(total / 60)).padStart(2, "0");
  const ss = String(total % 60).padStart(2, "0");
  return <span className="num shrink-0 text-[14px] font-bold text-[var(--primary)]">เหลือ {mm}:{ss}</span>;
}

/**
 * "โอทีวันนี้" บนหน้า /ot (รอบที่ 364) — เน้นใช้ง่าย: ดูสถานะแวบเดียว + ปุ่มถ่ายเด่นตอนถึงคิว
 * ไทม์ไลน์ย่อเป็นจุดวงกลมบอกความคืบหน้า (รายละเอียดเต็มอยู่ฝั่งผู้อนุมัติ)
 */
export function OtTodayCard({
  record,
  due,
  review,
  maxExtendMin,
  onShoot,
  onEndEarly,
  onExtend,
}: {
  record: OtRecord;
  due: OtPrompt | null;
  review: MineReview | null;
  /** เพดานต่อเวลา (นาที) จาก ot_adjust_cfg — กำหนดจำนวนชิปชั่วโมง */
  maxExtendMin: number;
  onShoot: (p: OtPrompt) => void;
  /** กด "จบก่อนเวลา" — พ่อแม่เรียก RPC แล้วเปิดจอถ่ายยืนยัน */
  onEndEarly: () => void;
  /** กด "ต่อเวลา" addMin นาที */
  onExtend: (addMin: number) => void;
}) {
  /* เดินนาฬิกาเองทุก 30 วิ ให้ "ทำไปแล้ว" และสถานะกำลังทำ/เลิกแล้วอัปเดตเอง */
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);
  /* เลือกจำนวนชั่วโมงต่อเวลาแบบในการ์ด (null = ยังไม่เปิดตัวเลือก) */
  const [extendPick, setExtendPick] = useState<number | null>(null);

  const nowMin = (() => {
    const n = bkkNow();
    return n.getHours() * 60 + n.getMinutes();
  })();
  /* เวลาเลิกที่ใช้จริง = ที่ต่อไว้ ถ้ามี ไม่งั้นเวลาที่ขอ */
  const effEndMin =
    record.extendedEndMin != null && record.extendedEndMin > record.startMin
      ? record.extendedEndMin
      : record.endMin;
  const ended = record.actualEndMin != null;
  const extended = (record.extendCount ?? 0) > 0;
  const approved = record.status === "อนุมัติแล้ว";
  const inWindow = nowMin >= record.startMin && nowMin < effEndMin;
  /* แถวปุ่มจบ/ต่อ — เฉพาะใบที่อนุมัติแล้ว ยังไม่ปิดเวลา และอยู่ในช่วงโอทีจริง */
  const canAdjust = approved && !ended && inWindow;
  const elapsedMin = Math.max(0, nowMin - record.startMin);
  /* ปุ่มสำเร็จรูป: ทีละ 1 ชม. จนถึงเพดาน (1/2/3 ชม.) — ละเอียดกว่านี้ใช้ "กำหนดเอง" */
  const EXT_STEP_MIN = 60;
  const addChips = Array.from(
    { length: Math.max(1, Math.floor(maxExtendMin / EXT_STEP_MIN)) },
    (_, i) => (i + 1) * EXT_STEP_MIN,
  );
  const working = inWindow && !ended;
  const statusLabel = ended ? "จบแล้ว" : working ? "กำลังทำ" : record.status;
  const statusDot = working ? "var(--success)" : STATUS_DOT[record.status];
  const placeLabel = record.place ? OT_PLACE[record.place].label : "";

  const slots = review?.slots ?? [];
  const total = review?.total ?? 0;
  const done = slots.filter((s) => s.state === "done").length;
  const flagged = review?.flaggedCount ?? 0;
  const seqText = due ? (total ? `ครั้งที่ ${due.seq + 1}/${total}` : `ครั้งที่ ${due.seq + 1}`) : "";

  return (
    /* จอคอมจำกัดการ์ดที่ 760px ให้สัดส่วนปุ่มสมดุลตาม mockup (มือถือเต็มจอ) */
    <section aria-label="โอทีวันนี้" className="md:max-w-[760px]">
      <div className="glass space-y-3 rounded-2xl px-[17px] py-[15px]">
        {/* หัว + สถานะ */}
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <b className="text-[15px] font-semibold">โอทีวันนี้</b>
            <p className="num mt-0.5 text-[12.5px] text-muted-foreground">
              {record.id} · {thaiDateShort(record.date)} · {hhmmOfMin(record.startMin)}–{hhmmOfMin(record.endMin)}
              {placeLabel ? ` · ${placeLabel}` : ""}
            </p>
          </div>
          <span className="glass-thin inline-flex items-center gap-1.5 rounded-full px-[10px] py-0.5 text-[11.5px] font-semibold">
            <span className="size-1.5 rounded-full" style={{ background: statusDot }} />
            {statusLabel}
          </span>
        </div>

        {/* แถวหลัก — เปลี่ยนตามสถานการณ์ */}
        {due ? (
          /* ถึงคิวถ่าย = ปุ่มเด่น นับถอยหลัง */
          <div className="flex flex-wrap items-center gap-3 rounded-xl border border-[var(--primary)]/30 bg-[var(--accent)] px-3.5 py-2.5">
            <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="var(--primary)" strokeWidth="2">
              <path d="M4 8h3l2-3h6l2 3h3v11H4z" />
              <circle cx="12" cy="13" r="3.5" />
            </svg>
            <div className="min-w-[150px] flex-1">
              <div className="text-[14px] font-bold text-[var(--primary)]">
                ถึงเวลาถ่ายเซลฟี่ยืนยัน{seqText ? ` · ${seqText}` : ""}
              </div>
              <div className="text-[12px] text-muted-foreground">ถ่ายภายใน 10 นาที (ถึง {hhmmOfIso(due.deadlineAt)})</div>
            </div>
            <Countdown deadlineAt={due.deadlineAt} />
            <button type="button" onClick={() => onShoot(due)} className="btn solid btn-solid shrink-0 text-[13px]">
              ถ่ายเลย
            </button>
          </div>
        ) : total > 0 ? (
          /* กำลังทำ/ถ่ายไปแล้วบางครั้ง = จุดความคืบหน้า + ตัวเลข */
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <div className="flex items-center gap-1.5">
              {slots.map((s) => (
                <span
                  key={s.seq}
                  className="size-2.5 rounded-full ring-1 ring-black/5"
                  style={{ background: pipColor(s) }}
                  title={pipTitle(s)}
                />
              ))}
            </div>
            <span className="text-[13px] font-medium">ยืนยันแล้ว {done}/{total} ครั้ง</span>
            {flagged > 0 && (
              <span className="rounded-full bg-[var(--warning-soft)] px-2 py-0.5 text-[11px] font-semibold text-[var(--warning)]">
                ติดธง {flagged}
              </span>
            )}
          </div>
        ) : (
          /* ยังไม่ถึงเวลา/ยังไม่มีข้อมูล = บรรทัดเดียวใจเย็น */
          <p className="text-[12.5px] text-muted-foreground">
            ระบบจะสุ่มให้ถ่ายเซลฟี่ยืนยันระหว่างทำโอที — ถ่ายภายใน 10 นาทีที่เตือน
          </p>
        )}

        {/* ── ชุดจบก่อน/ต่อเวลา (รอบที่ 370) ── */}
        {ended ? (
          <div className="flex items-start gap-2.5 rounded-xl bg-[var(--success-soft)] px-3.5 py-3">
            <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" className="mt-0.5 shrink-0">
              <circle cx="12" cy="12" r="10" fill="var(--success)" />
              <path d="M7 12.5l3.2 3.2L17 9" fill="none" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <div className="text-[12.5px] leading-relaxed">
              <b className="text-[14px] font-semibold text-[var(--success)]">บันทึกจบก่อนเวลาแล้ว</b>
              <p className="num mt-0.5">
                จบจริง {hhmmOfMin(record.actualEndMin!)} · ขอไว้ถึง {hhmmOfMin(record.endMin)}
              </p>
              <p className="mt-0.5 text-muted-foreground">ส่งให้ผู้อนุมัติตรวจชั่วโมงจริงแล้ว</p>
            </div>
          </div>
        ) : canAdjust ? (
          <div className="rounded-xl bg-[var(--muted)]/40 p-3">
            <div className="mb-2.5 flex items-center justify-between text-[12.5px] text-muted-foreground">
              <span>
                เวลาจบ{extended ? "ที่ต่อไว้" : "ตามที่ขอ"}{" "}
                <b className="num text-foreground">{hhmmOfMin(effEndMin)}</b>
              </span>
              <span className="num">
                ทำไปแล้ว <b className="text-foreground">{Math.floor(elapsedMin / 60)}:{String(elapsedMin % 60).padStart(2, "0")}</b> ชม.
              </span>
            </div>

            {/* ปุ่มอยู่ในการ์ดเสมอ · "ต่อเวลา" เปิดกล่องเลือกชั่วโมง (modal จอคอม / sheet มือถือ ตาม mockup) */}
            <div className="grid grid-cols-2 gap-2">
              {/* จบก่อนเวลา = ปุ่มขอบแดง (outline) ตาม mockup · ต่อเวลา = แดงทึบ · สูง 44px */}
              <button
                type="button"
                className="btn h-[44px] justify-center border border-[var(--primary)] bg-card text-[14px] font-semibold text-[var(--primary)]"
                onClick={onEndEarly}
              >
                จบก่อนเวลา
              </button>
              <button
                type="button"
                className="btn solid btn-solid h-[44px] justify-center text-[14px]"
                onClick={() => setExtendPick(addChips[0] ?? EXT_STEP_MIN)}
              >
                ต่อเวลา
              </button>
            </div>
            <p className="mt-2 text-center text-[11.5px] text-[var(--faint,var(--muted-foreground))]">
              กดแล้วจะเปิดกล้องให้ถ่ายเซลฟี่ยืนยันเวลาทันที
            </p>

            <ExtendPickModal
              open={extendPick !== null}
              addChips={addChips}
              maxMin={maxExtendMin}
              pick={extendPick ?? addChips[0] ?? EXT_STEP_MIN}
              effEndMin={effEndMin}
              onPick={setExtendPick}
              onCancel={() => setExtendPick(null)}
              onConfirm={() => {
                const add = extendPick ?? addChips[0] ?? EXT_STEP_MIN;
                setExtendPick(null);
                onExtend(add);
              }}
            />
          </div>
        ) : null}

        {/* กติกาย่อ — พับไว้ ไม่เกะกะ */}
        <details className="text-muted-foreground">
          <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-[12px] marker:content-['']">
            <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="12" cy="12" r="9" /><path d="M12 11v5" /><path d="M12 8h.01" />
            </svg>
            วิธีถ่าย/กติกา
          </summary>
          <ul className="mt-2 space-y-1 text-[11.5px] leading-relaxed">
            {RULES.map((r) => (
              <li key={r}>· {r}</li>
            ))}
          </ul>
        </details>
      </div>
    </section>
  );
}

/* กล่องเลือกชั่วโมงต่อเวลา — modal กลางจอ (คอม) / sheet เลื่อนขึ้น (มือถือ) ตาม mockup
   ต้อง portal ไป body เพราะการ์ดใช้ backdrop-filter เป็นกรอบอ้างอิงของ fixed */
/** ป้ายตัวเลือกต่อเวลา: <60 นาที = "N นาที", ครบชั่วโมง/ครึ่ง = "N ชม." */
/* ป้ายเวลาที่ต่อ — ต่ำกว่า 1 ชม. บอกเป็นนาที ไม่ปัดเป็นชั่วโมงเต็ม (ใช้ร่วมกับหัวข้อหน้ากล้องใน ot-page · ME-P22) */
export function fmtAddMin(min: number) {
  if (min < 60) return `${min} นาที`;
  const h = min / 60;
  return `${Number.isInteger(h) ? h : h.toFixed(1)} ชม.`;
}

/* กำหนดเอง: ปรับทีละ 10 นาที ขั้นต่ำ 10 นาที จนถึงเพดาน */
const CUSTOM_STEP = 10;
const CUSTOM_MIN = 10;

function ExtendPickModal({
  open,
  addChips,
  maxMin,
  pick,
  effEndMin,
  onPick,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  addChips: number[];
  maxMin: number;
  pick: number;
  effEndMin: number;
  onPick: (min: number) => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const hydrated = useHydrated();
  const [custom, setCustom] = useState(false);
  useEffect(() => {
    if (open) setCustom(false);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancel();
    };
    document.addEventListener("keydown", onKey);
    const unlock = lockScroll();
    return () => {
      document.removeEventListener("keydown", onKey);
      unlock();
    };
  }, [open, onCancel]);

  if (!open || !hydrated) return null;

  const bump = (d: number) =>
    onPick(Math.min(maxMin, Math.max(CUSTOM_MIN, pick + d)));

  return createPortal(
    <div
      className="fixed inset-0 z-80 flex items-end justify-center bg-black/50 sm:items-center sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ot-ext-title"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div className="glass-solid flex w-full max-w-[440px] flex-col overflow-hidden rounded-t-[18px] sm:rounded-[18px]">
        <div className="flex flex-none items-center justify-between gap-3 border-b border-border px-4 py-3.5 sm:px-5 sm:py-4">
          <h2 id="ot-ext-title" className="text-[16px] font-bold">
            ต่อเวลาโอที
          </h2>
          <button type="button" className="iconbtn glass-thin" onClick={onCancel} aria-label="ปิด">
            <CloseIcon className="size-[15px]" strokeWidth={2.2} />
          </button>
        </div>

        <div className="space-y-3 px-4 py-4 sm:px-5">
          <p className="text-[12.5px] font-medium text-muted-foreground">เลือกว่าจะต่ออีกเท่าไหร่</p>
          <div className="grid grid-cols-3 gap-2">
            {addChips.map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => {
                  setCustom(false);
                  onPick(m);
                }}
                className={`h-[46px] rounded-xl border text-[14px] font-semibold ${
                  !custom && pick === m
                    ? "border-[var(--primary)] bg-[var(--primary)] text-white"
                    : "border-border bg-card"
                }`}
              >
                {fmtAddMin(m)}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setCustom(true)}
            className={`h-[42px] w-full rounded-xl border text-[13.5px] font-semibold ${
              custom
                ? "border-[var(--primary)] bg-[var(--accent)] text-[var(--primary)]"
                : "border-border bg-card text-muted-foreground"
            }`}
          >
            กำหนดเอง
          </button>
          {custom && (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-border bg-card px-3 py-2.5">
              <button
                type="button"
                onClick={() => bump(-CUSTOM_STEP)}
                disabled={pick <= CUSTOM_MIN}
                aria-label={`ลด ${CUSTOM_STEP} นาที`}
                className="iconbtn glass-thin size-10 shrink-0 text-[20px] font-bold disabled:opacity-40"
              >
                −
              </button>
              <div className="text-center">
                <b className="num text-[17px]">{fmtAddMin(pick)}</b>
                <p className="text-[11px] text-muted-foreground">ปรับทีละ {CUSTOM_STEP} นาที</p>
              </div>
              <button
                type="button"
                onClick={() => bump(CUSTOM_STEP)}
                disabled={pick >= maxMin}
                aria-label={`เพิ่ม ${CUSTOM_STEP} นาที`}
                className="iconbtn glass-thin size-10 shrink-0 text-[20px] font-bold disabled:opacity-40"
              >
                +
              </button>
            </div>
          )}
          <div className="flex items-center justify-between rounded-xl bg-card px-3.5 py-3 text-[13px]">
            <span className="text-muted-foreground">เวลาจบใหม่</span>
            <b className="num text-[15px]">{hhmmOfMin((effEndMin + pick) % 1440)}</b>
          </div>
        </div>

        <div className="flex flex-none gap-2.5 border-t border-border px-4 py-3.5 pb-[max(14px,env(safe-area-inset-bottom))] sm:justify-end sm:px-5">
          <button
            type="button"
            className="btn glass-thin flex-1 justify-center sm:flex-none"
            onClick={onCancel}
          >
            ยกเลิก
          </button>
          <button
            type="button"
            className="btn solid btn-solid flex-1 justify-center sm:flex-none"
            onClick={onConfirm}
          >
            ถ่ายเซลฟี่ยืนยัน
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
