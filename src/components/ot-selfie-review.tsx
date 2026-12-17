"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { AreaMap } from "./area-map";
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
    return {
      dot: "bg-[var(--destructive)]",
      text: c.missReason ? `พลาด — ${c.missReason}` : "พลาด — ไม่ได้ถ่าย",
      src: "",
    };
  const src = c.device === "desktop" ? "โน้ตบุ๊ก · อ้างอิง" : c.device === "mobile" ? "มือถือ" : "";
  const adj = c.kind === "adjust" ? "ตอนปรับเวลา · " : "";
  /* ออฟไลน์ — ติดธงเสมอ เวลาอุปกรณ์เชื่อ 100% ไม่ได้ นำหน้าคำอื่นสุด */
  if (c.offline)
    return {
      dot: "bg-[var(--warn)]",
      text: `${adj}${c.seq === 0 ? "รูปแรก (ถ่ายตอนออฟไลน์)" : "ถ่ายตอนออฟไลน์"}${
        c.late ? " · ถ่ายช้า" : ""
      }${c.distM != null ? ` · ห่าง ${c.distM} ม.` : ""}`,
      src,
    };
  if (c.seq === 0)
    return { dot: "bg-[var(--info)]", text: "รูปแรก · จุดตั้งต้น", src };
  /* ถ่ายช้า — นำหน้าคำอื่น ให้ผู้อนุมัติเห็นชัด */
  if (c.late)
    return {
      dot: "bg-[var(--warn)]",
      text: `${adj}ถ่ายช้า${c.distM != null ? ` · ห่าง ${c.distM} ม.` : ""}`,
      src,
    };
  if (c.flagged)
    return { dot: "bg-[var(--warn)]", text: `${adj}${c.distM != null ? `ห่าง ${c.distM} ม. (นอกรัศมี)` : "วัดระยะไม่ได้"}`, src };
  return { dot: "bg-[var(--ok)]", text: `${adj}${c.distM != null ? `ห่าง ${c.distM} ม.` : "ถ่ายแล้ว"}`, src };
}

/** กดรูปย่อแล้วเปิดดูเต็มจอ — portal ไป body กันกรอบ backdrop-filter ของโมดัลที่ครอบอยู่ */
function ZoomOverlay({ src, alt, onClose }: { src: string; alt: string; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);
  if (typeof document === "undefined") return null;
  return createPortal(
    <div
      className="fixed inset-0 z-[2000] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="ดูรูปเต็มจอ"
    >
      <button
        type="button"
        onClick={onClose}
        aria-label="ปิด"
        className="absolute right-4 top-4 grid size-10 place-items-center rounded-full bg-white/15 text-2xl leading-none text-white hover:bg-white/25"
      >
        ×
      </button>
      {/* กดที่รูปไม่ปิด เพื่อให้เทียบใบหน้าได้ — ปิดด้วยพื้นหลัง/ปุ่ม ×/Esc */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        alt={alt}
        onClick={(e) => e.stopPropagation()}
        className="max-h-[90vh] max-w-[92vw] rounded-[14px] object-contain shadow-2xl"
      />
    </div>,
    document.body,
  );
}

/** แผนที่หมุดจุดบริษัท + คำตัดสินรูปแรก — ใช้เฉพาะงานแบบ office (รอบ 367) */
function OfficePin({
  office,
  seq0,
}: {
  office: { lat: number; lng: number; radius: number };
  seq0: SelfieCheck | null;
}) {
  const verdict =
    !seq0 || seq0.state !== "done"
      ? null
      : seq0.geo === "inside"
        ? { t: "✓ รูปแรกอยู่ในจุดบริษัท", c: "text-[var(--info)]" }
        : seq0.flagged
          ? { t: "✗ รูปแรกอยู่นอกจุดบริษัท/ยืนยันตำแหน่งไม่ได้", c: "text-destructive" }
          : { t: "ยืนยันตำแหน่งไม่ได้", c: "text-muted-foreground" };
  return (
    <div className="overflow-hidden rounded-[12px] border border-border">
      <AreaMap lat={office.lat} lng={office.lng} radius={office.radius} className="h-[180px] w-full" />
      <p className="px-3 py-2 text-[12px] leading-relaxed text-muted-foreground">
        จุดบริษัท · รูปแรกต้องถ่ายในรัศมี {Math.round(office.radius)} ม. ถึงจะนับว่าอยู่หน้างาน
        {verdict && <span className={`ml-1 font-semibold ${verdict.c}`}>{verdict.t}</span>}
      </p>
    </div>
  );
}

export function OtSelfieReview({ otNo }: { otNo: string }) {
  const [state, setState] = useState<{ loading: boolean; data: SelfieReview | null }>({
    loading: true,
    data: null,
  });
  const [zoom, setZoom] = useState<{ src: string; alt: string } | null>(null);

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
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-[13px] font-semibold">สุ่มถ่ายรูประหว่างโอที</h4>
        <span
          className={`rounded-full px-2 py-0.5 text-[11.5px] font-semibold ${
            data.shouldCheck
              ? "bg-[var(--destructive-soft)] text-destructive"
              : data.flaggedCount > 0
                ? "bg-[var(--warn-soft)] text-[var(--warn)]"
                : "bg-[var(--ok)]/10 text-[var(--ok)]"
          }`}
        >
          {data.shouldCheck
            ? `⚠ ควรตรวจ · ${data.flaggedCount} ครั้ง`
            : data.flaggedCount > 0
              ? `ติดธง ${data.flaggedCount} ครั้ง`
              : "ผ่านทุกครั้ง"}
        </span>
      </div>

      {data.shouldCheck && (
        <p className="rounded-[11px] border border-destructive/20 bg-[var(--destructive-soft)] px-3 py-2 text-[12px] leading-relaxed text-destructive">
          คิวนี้มีพลาด/ถ่ายช้า/ติดธงรวมหลายครั้ง — ควรตรวจสอบก่อนอนุมัติ
        </p>
      )}

      {/* หมุดจุดบริษัท — เฉพาะงานแบบ office (home/site ไม่ปักหมุด กันเผยตำแหน่งส่วนตัว) */}
      {data.office && (
        <OfficePin office={data.office} seq0={data.checks.find((c) => c.seq === 0) ?? null} />
      )}

      {/* เทียบหน้า: รูปโปรไฟล์ + รูปเซลฟี่ที่ถ่าย */}
      <div className="flex gap-2.5 overflow-x-auto pb-1">
        {data.photoUrl && (
          <figure className="shrink-0">
            {/* รูปโปรไฟล์สำหรับเทียบใบหน้า — กดเพื่อซูมเต็มจอ */}
            <button
              type="button"
              onClick={() => setZoom({ src: data.photoUrl!, alt: "รูปโปรไฟล์" })}
              className="block cursor-zoom-in rounded-[10px] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--info)]"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={data.photoUrl}
                alt="รูปโปรไฟล์"
                className="size-[72px] rounded-[10px] object-cover ring-1 ring-border"
              />
            </button>
            <figcaption className="mt-1 text-center text-[10.5px] text-muted-foreground">เทียบหน้า</figcaption>
          </figure>
        )}
        {shots.map((c) => (
          <figure key={c.seq} className="shrink-0">
            <button
              type="button"
              onClick={() => setZoom({ src: c.imageUrl!, alt: `เซลฟี่ครั้งที่ ${c.seq}` })}
              className="block cursor-zoom-in rounded-[10px] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--info)]"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={c.imageUrl!}
                alt={`เซลฟี่ครั้งที่ ${c.seq}`}
                className={`size-[72px] rounded-[10px] object-cover ring-1 ${
                  c.flagged ? "ring-[var(--warn)]" : "ring-border"
                }`}
              />
            </button>
            <figcaption className="mt-1 text-center text-[10.5px] text-muted-foreground">
              {c.offline ? (
                <span className="text-[var(--warn)]">ออฟไลน์ {hhmm(c.takenAt)}</span>
              ) : (
                hhmm(c.takenAt)
              )}
            </figcaption>
          </figure>
        ))}
      </div>

      {/* รายการแต่ละครั้ง */}
      <ul className="space-y-1.5">
        {data.checks.map((c) => {
          const v = look(c);
          return (
            <li key={c.seq} className="flex items-start gap-2.5 text-[12.5px]">
              <span className={`mt-1.5 size-2 shrink-0 rounded-full ${v.dot}`} />
              <span className="num mt-px w-[44px] shrink-0 text-muted-foreground">{hhmm(c.takenAt ?? c.dueAt)}</span>
              <span className="min-w-0 flex-1">
                {v.text}
                {/* ออฟไลน์: เวลาที่ถ่าย (อุปกรณ์) กับเวลาที่ส่งขึ้นจริง (เซิร์ฟเวอร์) ต่างกัน */}
                {c.offline && (
                  <span className="mt-0.5 block text-[11px] text-muted-foreground">
                    ถ่าย {hhmm(c.clientTakenAt)} (เวลาอุปกรณ์) · ส่งขึ้น {hhmm(c.takenAt)}
                  </span>
                )}
              </span>
              {v.src && <span className="mt-px shrink-0 text-[11.5px] text-muted-foreground">{v.src}</span>}
            </li>
          );
        })}
      </ul>

      {zoom && <ZoomOverlay src={zoom.src} alt={zoom.alt} onClose={() => setZoom(null)} />}
    </div>
  );
}
