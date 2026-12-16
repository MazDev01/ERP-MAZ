"use client";

import { useEffect, useState } from "react";
import { bkkNow } from "@/lib/format";
import { OT_PLACE, type OtRecord, type OtStatus } from "@/lib/ot-data";
import type { OtPrompt } from "@/lib/supabase/ot-selfie";
import type { MineReview, MineSlot } from "@/lib/supabase/ot-selfie-mine";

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
  onShoot,
}: {
  record: OtRecord;
  due: OtPrompt | null;
  review: MineReview | null;
  onShoot: (p: OtPrompt) => void;
}) {
  const nowMin = (() => {
    const n = bkkNow();
    return n.getHours() * 60 + n.getMinutes();
  })();
  const working = nowMin >= record.startMin && nowMin < record.endMin;
  const statusLabel = working ? "กำลังทำ" : record.status;
  const statusDot = working ? "var(--success)" : STATUS_DOT[record.status];
  const placeLabel = record.place ? OT_PLACE[record.place].label : "";

  const slots = review?.slots ?? [];
  const total = review?.total ?? 0;
  const done = slots.filter((s) => s.state === "done").length;
  const flagged = review?.flaggedCount ?? 0;
  const seqText = due ? (total ? `ครั้งที่ ${due.seq + 1}/${total}` : `ครั้งที่ ${due.seq + 1}`) : "";

  return (
    <section aria-label="โอทีวันนี้">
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
