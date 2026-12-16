"use client";

import { useEffect, useState } from "react";
import { bkkNow } from "@/lib/format";
import { otIdOf } from "@/lib/supabase/ot";
import { fetchOtSelfieMine, type MineReview, type MineSlot } from "@/lib/supabase/ot-selfie-mine";
import { OT_PLACE, type OtRecord } from "@/lib/ot-data";
import type { OtPrompt } from "@/lib/supabase/ot-selfie";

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
  "ถ่ายได้ทั้งมือถือและโน้ตบุ๊ก เครื่องไหนก็ได้",
  "ทุกรูปเป็นเซลฟี่ ต้องเห็นหน้าคนถ่าย กันฝากคนอื่นถ่ายแทน",
  "กดถ่ายครั้งเดียว ระบบเก็บรูป ตำแหน่ง และเวลาให้",
  "ย้ายออกจากที่เดิมเกิน 100 ม. หรือพลาด ระบบติดธงให้ผู้อนุมัติดู ไม่ตัดชั่วโมงเอง",
];

function slotLook(s: MineSlot): { dot: string; text: string; src: string } {
  const src = s.device === "desktop" ? "โน้ตบุ๊ก · อ้างอิง" : s.device === "mobile" ? "มือถือ" : "";
  if (s.seq === 0 && s.state === "done")
    return { dot: "var(--info)", text: "รูปแรก (ตอนเริ่ม) · จุดตั้งต้น", src };
  if (s.state === "missed")
    return { dot: "var(--destructive)", text: "ไม่ได้ถ่ายภายใน 10 นาที", src: "" };
  if (s.state === "due")
    return { dot: "var(--primary)", text: "รอถ่าย", src: "" };
  if (s.state === "waiting")
    return { dot: "var(--muted-foreground)", text: "ยังไม่ถึงเวลา (สุ่ม)", src: "" };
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
  return (
    <span className="num text-[15px] font-bold text-[var(--primary)]">
      เหลือ {mm}:{ss}
    </span>
  );
}

/**
 * หน้า "โอทีวันนี้" ฝั่งพนักงาน — แถบเตือนเต็ม + ไทม์ไลน์สุ่มถ่าย + กติกา
 * (ตามม็อก Desktop-Check / Mobile-Check รอบที่ 364)
 *
 * record = ใบโอทีของวันนี้ · due = คิวที่ถึงเวลาแล้วของใบนี้ (ถ้ามี)
 * ไทม์ไลน์เต็มมาจาก ot_selfie_mine() — ยังไม่ต่อฐานข้อมูลจะว่าง โชว์แค่หัว+กติกา
 */
export function OtTodayCard({
  record,
  due,
  onShoot,
}: {
  record: OtRecord;
  due: OtPrompt | null;
  onShoot: (p: OtPrompt) => void;
}) {
  const [review, setReview] = useState<MineReview | null>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const id = await otIdOf(record.id);
      if (!id) {
        if (alive) setReview(null);
        return;
      }
      const data = await fetchOtSelfieMine(id);
      if (alive) setReview(data);
    })();
    return () => {
      alive = false;
    };
    /* ดึงใหม่เมื่อเปลี่ยนใบ หรือเพิ่งถ่ายเสร็จ (due เปลี่ยน) */
  }, [record.id, due?.id]);

  const nowMin = (() => {
    const n = bkkNow();
    return n.getHours() * 60 + n.getMinutes();
  })();
  const working = nowMin >= record.startMin && nowMin < record.endMin;
  const statusLabel = working ? "กำลังทำ" : record.status;
  const placeLabel = record.place ? OT_PLACE[record.place].label : "";

  const total = review?.total ?? 0;
  const seqText = due ? (total ? `ครั้งที่ ${due.seq + 1} จาก ${total}` : `ครั้งที่ ${due.seq + 1}`) : "";

  return (
    <section className="mb-4 space-y-4" aria-label="โอทีวันนี้">
      {/* แถบเตือนเต็ม — เมื่อมีคิวถึงเวลาแล้ว */}
      {due && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 rounded-[16px] border-[1.5px] border-[var(--primary)] bg-[var(--accent)] px-4 py-3.5"
        >
          <svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="var(--primary)" strokeWidth="2">
            <path d="M4 8h3l2-3h6l2 3h3v11H4z" />
            <circle cx="12" cy="13" r="3.5" />
          </svg>
          <div className="min-w-[200px] flex-1">
            <div className="text-[15px] font-bold text-[var(--primary)]">
              ถึงเวลาถ่ายเซลฟี่ยืนยันโอที{seqText ? ` · ${seqText}` : ""}
            </div>
            <div className="text-[13px] text-muted-foreground">
              ถ่ายภายใน 10 นาที (ถึง {hhmmOfIso(due.deadlineAt)}) · ระบบส่งแจ้งเตือนไปที่มือถือด้วย
            </div>
          </div>
          <Countdown deadlineAt={due.deadlineAt} />
          <button
            type="button"
            onClick={() => onShoot(due)}
            className="h-11 rounded-[12px] bg-[var(--primary)] px-5 text-[15px] font-semibold text-[var(--primary-foreground)]"
          >
            ถ่ายรูปเลย
          </button>
        </div>
      )}

      {/* หัวข้อ โอทีวันนี้ */}
      <div>
        <h2 className="text-[20px] font-bold">โอทีวันนี้</h2>
        <div className="mt-0.5 text-[13px] text-muted-foreground">
          {record.id} · {thaiDateShort(record.date)} · {hhmmOfMin(record.startMin)}–{hhmmOfMin(record.endMin)} · {statusLabel}
        </div>
      </div>

      <div className="flex flex-wrap items-start gap-4">
        {/* ไทม์ไลน์การยืนยัน */}
        <div className="min-w-0 flex-[2_1_440px] rounded-[16px] bg-card p-5 ring-1 ring-border">
          <div className="text-[15px] font-semibold">การยืนยันระหว่างโอที</div>
          <div className="mb-2 mt-0.5 text-[12.5px] text-muted-foreground">
            จุดตั้งต้น: รูปแรก ถ่ายตอนเริ่มโอที {hhmmOfMin(record.startMin)} · รัศมี 100 ม.
            {placeLabel ? ` · ${placeLabel}` : ""}
          </div>
          {!review || review.slots.length === 0 ? (
            <p className="py-3 text-[12.5px] text-muted-foreground">
              ยังไม่มีข้อมูลการสุ่มถ่ายในกะนี้ — ระบบจะสุ่มเรียกถ่ายเมื่อถึงเวลาทำโอที
            </p>
          ) : (
            <ul>
              {review.slots.map((s) => {
                const v = slotLook(s);
                return (
                  <li
                    key={s.seq}
                    className="flex items-center gap-3 border-t border-[var(--border)] py-2.5 text-[14px] first:border-t-0"
                  >
                    <span className="size-3 shrink-0 rounded-full" style={{ background: v.dot }} />
                    <span className="num w-[52px] shrink-0 font-semibold">
                      {s.shownAt ? hhmmOfIso(s.shownAt) : "—"}
                    </span>
                    <span className="flex-1">{v.text}</span>
                    {v.src && <span className="shrink-0 text-[12px] text-muted-foreground">{v.src}</span>}
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* กติกา */}
        <div className="min-w-0 flex-[1_1_260px] space-y-2 rounded-[16px] bg-card p-5 text-[13.5px] ring-1 ring-border">
          <div className="text-[15px] font-semibold">กติกา</div>
          {RULES.map((r) => (
            <div key={r} className="leading-relaxed">· {r}</div>
          ))}
          <div className="leading-relaxed text-[var(--warning)]">
            ตำแหน่งจากโน้ตบุ๊กใช้อ้างอิงเท่านั้น (คลาดและปลอมได้ง่ายกว่ามือถือ) ผู้อนุมัติจะเห็นป้าย &quot;โน้ตบุ๊ก · อ้างอิง&quot;
          </div>
        </div>
      </div>
    </section>
  );
}
