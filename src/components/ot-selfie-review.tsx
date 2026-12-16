"use client";

import { useEffect, useState } from "react";
import { otIdOf } from "@/lib/supabase/ot";
import { fetchOtSelfieReview, type SelfieCheck, type SelfieReview } from "@/lib/supabase/ot-selfie-review";

function hhmm(iso: string | null) {
  if (!iso) return "—";
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** สี + คำของแต่ละครั้ง ตาม mockup Approve-Desktop */
function look(c: SelfieCheck): { dot: string; text: string; src: string } {
  if (c.state === "waiting")
    return { dot: "bg-muted-foreground/40", text: "ยังไม่ถึงเวลา", src: "" };
  if (c.state === "missed")
    return { dot: "bg-[var(--destructive)]", text: "ไม่ได้ถ่ายภายใน 10 นาที", src: "" };
  const src = c.device === "desktop" ? "โน้ตบุ๊ก · อ้างอิง" : c.device === "mobile" ? "มือถือ" : "";
  if (c.seq === 0)
    return { dot: "bg-[var(--info)]", text: "รูปแรก · จุดตั้งต้น", src };
  if (c.flagged)
    return { dot: "bg-[var(--warn)]", text: c.distM != null ? `ห่าง ${c.distM} ม. (นอกรัศมี)` : "วัดระยะไม่ได้", src };
  return { dot: "bg-[var(--ok)]", text: c.distM != null ? `ห่าง ${c.distM} ม.` : "ถ่ายแล้ว", src };
}

export function OtSelfieReview({ otNo }: { otNo: string }) {
  const [state, setState] = useState<{ loading: boolean; data: SelfieReview | null }>({
    loading: true,
    data: null,
  });

  useEffect(() => {
    let alive = true;
    void (async () => {
      const id = await otIdOf(otNo);
      if (!id) {
        if (alive) setState({ loading: false, data: null });
        return;
      }
      const data = await fetchOtSelfieReview(id);
      if (alive) setState({ loading: false, data });
    })();
    return () => {
      alive = false;
    };
  }, [otNo]);

  if (state.loading)
    return <p className="text-[12.5px] text-muted-foreground">กำลังโหลดรูปเซลฟี่…</p>;
  const data = state.data;
  if (!data || data.checks.length === 0)
    return <p className="text-[12.5px] text-muted-foreground">ใบนี้ไม่มีการสุ่มถ่ายเซลฟี่</p>;

  const shots = data.checks.filter((c) => c.imageUrl);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <h4 className="text-[13px] font-semibold">สุ่มถ่ายรูประหว่างโอที</h4>
        <span
          className={`rounded-full px-2 py-0.5 text-[11.5px] font-semibold ${
            data.flaggedCount > 0
              ? "bg-[var(--warn-soft)] text-[var(--warn)]"
              : "bg-[var(--ok)]/10 text-[var(--ok)]"
          }`}
        >
          {data.flaggedCount > 0 ? `ติดธง ${data.flaggedCount} ครั้ง` : "ผ่านทุกครั้ง"}
        </span>
      </div>

      {/* เทียบหน้า: รูปโปรไฟล์ + รูปเซลฟี่ที่ถ่าย */}
      <div className="flex gap-2.5 overflow-x-auto pb-1">
        {data.photoUrl && (
          <figure className="shrink-0">
            {/* รูปโปรไฟล์สำหรับเทียบใบหน้า */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={data.photoUrl}
              alt="รูปโปรไฟล์"
              className="size-[72px] rounded-[10px] object-cover ring-1 ring-border"
            />
            <figcaption className="mt-1 text-center text-[10.5px] text-muted-foreground">เทียบหน้า</figcaption>
          </figure>
        )}
        {shots.map((c) => (
          <figure key={c.seq} className="shrink-0">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={c.imageUrl!}
              alt={`เซลฟี่ครั้งที่ ${c.seq}`}
              className={`size-[72px] rounded-[10px] object-cover ring-1 ${
                c.flagged ? "ring-[var(--warn)]" : "ring-border"
              }`}
            />
            <figcaption className="mt-1 text-center text-[10.5px] text-muted-foreground">
              {hhmm(c.takenAt)}
            </figcaption>
          </figure>
        ))}
      </div>

      {/* รายการแต่ละครั้ง */}
      <ul className="space-y-1.5">
        {data.checks.map((c) => {
          const v = look(c);
          return (
            <li key={c.seq} className="flex items-center gap-2.5 text-[12.5px]">
              <span className={`size-2 shrink-0 rounded-full ${v.dot}`} />
              <span className="num w-[44px] shrink-0 text-muted-foreground">{hhmm(c.takenAt ?? c.dueAt)}</span>
              <span className="flex-1">{v.text}</span>
              {v.src && <span className="shrink-0 text-[11.5px] text-muted-foreground">{v.src}</span>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
