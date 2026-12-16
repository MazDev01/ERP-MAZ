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
function hhmmOfIso(iso: string | null) {
  if (!iso) return "—";
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
function thaiDateShort(iso: string) {
  const [y, m, d] = iso.split("-").map(Number);
  const wd = new Date(y, m - 1, d).getDay();
  return `${TH_WEEKDAYS[wd]} ${d} ${TH_MONTHS_SHORT[m - 1]}`;
}

/* กติกา — ตามม็อก Desktop-Check (สุ่มถ่ายรูประหว่างโอที) */
const RULES = [
  "ถึงเวลาเริ่มโอที ระบบเรียกถ่ายรูปแรก ใช้เป็นจุดตั้งต้น ทำที่ออฟฟิศ บ้าน หรือหน้างานก็ได้",
  "หลังจากนั้นสุ่มเรียกชั่วโมงละ 1 ครั้ง ไม่บอกล่วงหน้า",
  "ใบที่ยังรออนุมัติก็ต้องถ่าย ตามเวลาที่ขอไว้",
  "ทุกรูปเป็นเซลฟี่ ต้องเห็นหน้าคนถ่าย กันฝากคนอื่นถ่ายแทน",
  "ย้ายออกจากที่เดิมเกิน 100 ม. หรือพลาด ระบบติดธงให้ผู้อนุมัติดู ไม่ตัดชั่วโมงเอง",
];

const STATUS_DOT: Record<OtStatus, string> = {
  รออนุมัติ: "var(--warning)",
  อนุมัติแล้ว: "var(--success)",
  ไม่อนุมัติ: "var(--destructive)",
  ยกเลิก: "var(--neutral)",
};

function slotLook(s: MineSlot): { dot: string; text: string; src: string } {
  const src = s.device === "desktop" ? "โน้ตบุ๊ก · อ้างอิง" : s.device === "mobile" ? "มือถือ" : "";
  if (s.seq === 0 && s.state === "done")
    return { dot: "var(--info)", text: "รูปแรก (ตอนเริ่ม) · จุดตั้งต้น", src };
  if (s.state === "missed")
    return { dot: "var(--destructive)", text: "ไม่ได้ถ่ายภายใน 10 นาที", src: "" };
  if (s.state === "due")
    return { dot: "var(--primary)", text: "รอถ่าย", src: "" };
  if (s.state === "waiting")
    return { dot: "var(--neutral)", text: "ยังไม่ถึงเวลา (สุ่ม)", src: "" };
  /* done */
  if (s.flagged)
    return {
      dot: "var(--warning)",
      text: s.distM != null ? `ห่าง ${s.distM} ม. (นอกรัศมี)` : "ติดธงให้ตรวจ",
      src,
    };
  return {
    dot: "var(--success)",
    text: s.distM != null ? `ห่าง ${s.distM} ม. · ในรัศมี` : "ถ่ายแล้ว",
    src,
  };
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
 * "โอทีวันนี้" — กลืนเข้าหน้า /ot (รอบที่ 364) ใช้การ์ด glass แบบเดียวกับหน้า
 * presentational: ข้อมูลไทม์ไลน์ (review) ดึงที่หน้า /ot แล้วส่งเข้ามา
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

  const total = review?.total ?? 0;
  const seqText = due ? (total ? `ครั้งที่ ${due.seq + 1} จาก ${total}` : `ครั้งที่ ${due.seq + 1}`) : "";
  const hasSlots = Boolean(review && review.slots.length > 0);

  return (
    <section aria-label="โอทีวันนี้" className="space-y-3">
      {/* แถบเตือน — เมื่อถึงคิวถ่าย */}
      {due && (
        <div
          role="alert"
          className="glass flex flex-wrap items-center gap-3 rounded-2xl border border-[var(--primary)]/35 bg-[var(--accent)] px-[17px] py-3"
        >
          <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--primary)" strokeWidth="2">
            <path d="M4 8h3l2-3h6l2 3h3v11H4z" />
            <circle cx="12" cy="13" r="3.5" />
          </svg>
          <div className="min-w-[180px] flex-1">
            <div className="text-[14px] font-bold text-[var(--primary)]">
              ถึงเวลาถ่ายเซลฟี่ยืนยันโอที{seqText ? ` · ${seqText}` : ""}
            </div>
            <div className="text-[12px] text-muted-foreground">
              ถ่ายภายใน 10 นาที (ถึง {hhmmOfIso(due.deadlineAt)}) · ระบบส่งแจ้งเตือนไปที่มือถือด้วย
            </div>
          </div>
          <Countdown deadlineAt={due.deadlineAt} />
          <button
            type="button"
            onClick={() => onShoot(due)}
            className="btn solid btn-solid shrink-0 text-[13px]"
          >
            ถ่ายรูปเลย
          </button>
        </div>
      )}

      {/* การ์ดสรุปวันนี้ — สไตล์เดียวกับการ์ดเรตด้านล่าง */}
      <div className="glass rounded-2xl px-[17px] py-[15px]">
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

        {/* ไทม์ไลน์การยืนยัน */}
        <div className="mt-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12.5px] font-semibold text-muted-foreground">การยืนยันระหว่างโอที</span>
            {hasSlots && (
              <span
                className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                  review!.flaggedCount > 0
                    ? "bg-[var(--warning-soft)] text-[var(--warning)]"
                    : "bg-[var(--success-soft)] text-[var(--success)]"
                }`}
              >
                {review!.flaggedCount > 0 ? `ติดธง ${review!.flaggedCount} ครั้ง` : "ผ่านทุกครั้ง"}
              </span>
            )}
          </div>
          {!hasSlots ? (
            <p className="mt-1.5 text-[12.5px] text-muted-foreground">
              ยังไม่มีการสุ่มถ่ายในกะนี้ — ระบบจะเรียกถ่ายรูปแรกเมื่อถึงเวลาเริ่มโอที แล้วสุ่มเรียกชั่วโมงละครั้ง · รัศมี 100 ม.
            </p>
          ) : (
            <ul className="mt-1">
              {review!.slots.map((s) => {
                const v = slotLook(s);
                return (
                  <li
                    key={s.seq}
                    className="flex items-center gap-3 border-t border-[var(--border)] py-2 text-[13.5px] first:border-t-0"
                  >
                    <span className="size-2.5 shrink-0 rounded-full" style={{ background: v.dot }} />
                    <span className="num w-[48px] shrink-0 font-semibold">
                      {s.shownAt ? hhmmOfIso(s.shownAt) : "—"}
                    </span>
                    <span className="flex-1">{v.text}</span>
                    {v.src && <span className="shrink-0 text-[11.5px] text-muted-foreground">{v.src}</span>}
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* กติกา — พับไว้ ไม่ให้บังเนื้อหน้า */}
        <details className="mt-3 border-t border-[var(--border)] pt-2.5">
          <summary className="cursor-pointer list-none text-[12.5px] font-semibold text-muted-foreground marker:content-['']">
            กติกาการสุ่มถ่ายเซลฟี่ ▾
          </summary>
          <div className="mt-2 space-y-1.5 text-[12px] leading-relaxed text-muted-foreground">
            {RULES.map((r) => (
              <div key={r}>· {r}</div>
            ))}
            <div className="text-[var(--warning)]">
              · ตำแหน่งจากโน้ตบุ๊กใช้อ้างอิงเท่านั้น (คลาดและปลอมได้ง่ายกว่ามือถือ) ผู้อนุมัติจะเห็นป้าย &quot;โน้ตบุ๊ก · อ้างอิง&quot;
            </div>
          </div>
        </details>
      </div>
    </section>
  );
}
