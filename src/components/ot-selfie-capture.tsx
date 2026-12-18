"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { lockScroll } from "@/lib/scroll-lock";
import { useHydrated } from "@/lib/pwa";
import { locate } from "@/lib/work-area";
import {
  acceptOtConsent,
  detectDevice,
  isOnline,
  submitOtSelfie,
  type OtPrompt,
  type SelfieResult,
} from "@/lib/supabase/ot-selfie";
import { enqueueShot } from "@/lib/supabase/ot-selfie-queue";
import { fetchServerOffsetMs } from "@/lib/supabase/server-time";
import type { AdjustResult } from "@/lib/supabase/ot-adjust";
import { bkkOf } from "@/lib/format";
import { CloseIcon } from "./icons";

const TH_MON = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];
/** ป้ายเวลาเซิร์ฟเวอร์: "17 ธ.ค. 2569 · 20:10" (เวลาไทย) */
function stampOf(ms: number) {
  const d = bkkOf(new Date(ms));
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getDate()} ${TH_MON[d.getMonth()]} ${d.getFullYear() + 543} · ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** นับเวลาที่เหลือก่อนหมดกำหนดถ่าย (มิลลิวินาที) */
function useCountdown(deadlineIso: string) {
  const [left, setLeft] = useState(() => new Date(deadlineIso).getTime() - Date.now());
  useEffect(() => {
    const t = setInterval(() => setLeft(new Date(deadlineIso).getTime() - Date.now()), 1000);
    return () => clearInterval(t);
  }, [deadlineIso]);
  return left;
}

function mmss(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

type Phase = "consent" | "camera" | "sending" | "done";

export function OtSelfieCapture({
  prompt,
  needConsent,
  title: titleOverride,
  lateMin = 30,
  beginAdjust,
  onClose,
  onDone,
}: {
  prompt: OtPrompt;
  /** ยังไม่เคยยอมรับ PDPA — ต้องผ่านหน้ายินยอมก่อน */
  needConsent: boolean;
  /** หัวข้อจอถ่าย — ใช้ตอนยืนยันจบก่อน/ต่อเวลา ("ยืนยันจบก่อนเวลา") */
  title?: string;
  /** ถ่ายช้าได้ภายในกี่นาทีจากเวลาเตือน (จาก ot_adjust_cfg) — เลยนั้น = พลาด */
  lateMin?: number;
  /*
   * โหมดปรับเวลา (จบก่อน/ต่อเวลา) — ถ้าส่งมา จะยังไม่ปิด/ต่อเวลาตอนเปิดกล้อง
   * กดชัตเตอร์ถ่ายจริงเท่านั้นถึงเรียกตัวนี้ (ปิด/ต่อเวลาจริง) แล้วอัปรูปยืนยันทันที
   * ปิดกล้อง/กดพลาดก่อนถ่าย = ไม่เกิดอะไรเลย (กันกดพลาดของที่ย้อนไม่ได้ ตาม mockup)
   */
  beginAdjust?: () => Promise<AdjustResult>;
  onClose: () => void;
  onDone: (r: SelfieResult) => void;
}) {
  const hydrated = useHydrated();
  const [phase, setPhase] = useState<Phase>(needConsent ? "consent" : "camera");
  const [camErr, setCamErr] = useState("");
  const [result, setResult] = useState<SelfieResult | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const left = useCountdown(prompt.deadlineAt);
  /* ปลายช่วงถ่ายช้า = เวลาเตือน (due) + lateMin นาที — เลยนี้ถึงจะถือว่าพลาด */
  const lateIso = new Date(new Date(prompt.dueAt).getTime() + lateMin * 60_000).toISOString();
  const leftLate = useCountdown(lateIso);
  const inLate = left <= 0 && leftLate > 0; // เลยหน้าต่างปกติแต่ยังถ่ายช้าได้
  const expired = leftLate <= 0; // เลยช่วงถ่ายช้าแล้ว = พลาด
  const isDesktop = detectDevice() === "desktop";
  /* โหมดปรับเวลา — ไม่มีนับถอยหลัง/ถ่ายช้า/ออฟไลน์ (ต้องมีเน็ตแล้วถ่ายเดี๋ยวนั้น) */
  const adjustMode = Boolean(beginAdjust);
  /* สถานะเน็ต — ออฟไลน์ถ่ายเก็บไว้ก่อนได้ (เซิร์ฟเวอร์คุมกติกา 2 ชม. ตอนอัป รอบ 376) */
  const [online, setOnline] = useState(true);
  /* ป้ายเวลาเซิร์ฟเวอร์บนภาพ — เก็บส่วนต่างจากเครื่อง แล้วเดินนาฬิกาเองทุกวินาที */
  const [srvOffsetMs, setSrvOffsetMs] = useState<number | null>(null);
  const [tick, setTick] = useState(() => Date.now());

  useEffect(() => {
    const unlock = lockScroll();
    return unlock;
  }, []);

  /* ดึงเวลาเซิร์ฟเวอร์จริง (ครั้งเดียว) + เดินนาฬิกาทุกวินาทีสำหรับป้ายเวลา */
  useEffect(() => {
    let alive = true;
    void fetchServerOffsetMs().then((off) => {
      if (alive && off != null) setSrvOffsetMs(off);
    });
    const t = setInterval(() => setTick(Date.now()), 1000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);

  useEffect(() => {
    const sync = () => setOnline(isOnline());
    sync();
    window.addEventListener("online", sync);
    window.addEventListener("offline", sync);
    return () => {
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", sync);
    };
  }, []);

  /* เปิดกล้องหน้าเมื่อถึงขั้นถ่าย — ปิดสตรีมเสมอเมื่อออก */
  useEffect(() => {
    if (phase !== "camera") return;
    let alive = true;
    void (async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 1280 } },
          audio: false,
        });
        if (!alive) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
      } catch {
        if (alive) setCamErr("เปิดกล้องไม่ได้ — อนุญาตให้เว็บใช้กล้องหน้าแล้วลองใหม่");
      }
    })();
    return () => {
      alive = false;
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    };
  }, [phase]);

  async function shoot() {
    const video = videoRef.current;
    if (!video || !video.videoWidth) return;
    setPhase("sending");
    /* วาดเฟรมปัจจุบันลงผืนผ้าใบ — ถ่ายจากกล้องสด ไม่ใช่เลือกไฟล์ */
    const side = Math.min(video.videoWidth, video.videoHeight);
    const canvas = document.createElement("canvas");
    canvas.width = side;
    canvas.height = side;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      setPhase("camera");
      return;
    }
    ctx.drawImage(
      video,
      (video.videoWidth - side) / 2,
      (video.videoHeight - side) / 2,
      side,
      side,
      0,
      0,
      side,
      side,
    );
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/jpeg", 0.85));
    if (!blob) {
      setPhase("camera");
      return;
    }
    /* ปิดกล้องทันทีหลังได้ภาพ ไม่ค้างไฟกล้องระหว่างส่ง */
    streamRef.current?.getTracks().forEach((t) => t.stop());
    /* เวลาที่ถ่ายจริง (เวลาอุปกรณ์) — ส่งให้ผู้อนุมัติดูประกอบตอนถ่ายออฟไลน์ */
    const takenAt = new Date().toISOString();
    const loc = await locate();
    const geo = "fix" in loc ? loc.fix : null;

    /* ── ออฟไลน์: เก็บภาพ+พิกัด+เวลาไว้ในเครื่อง รออัปเมื่อมีเน็ต (รอบ 376) ──
       ไม่มีเน็ตตั้งแต่ก่อนส่ง หรือส่งแล้วเน็ตหลุด/อัปไม่ขึ้น → เข้าคิวออฟไลน์ */
    const queueIt = async (): Promise<SelfieResult> => {
      const stored = await enqueueShot({
        promptId: prompt.id,
        otId: prompt.otId,
        otNo: prompt.otNo,
        seq: prompt.seq,
        takenAt,
        blob,
        geo,
        device: detectDevice(),
      });
      return stored
        ? { ok: true, queued: true }
        : { ok: false, reason: "เก็บรูปออฟไลน์ไม่สำเร็จ ลองใหม่อีกครั้ง", code: "queue_failed" };
    };

    let r: SelfieResult;
    if (beginAdjust) {
      /* โหมดปรับเวลา: กดชัตเตอร์แล้วถึง "ค่อย" ปิด/ต่อเวลาจริง แล้วอัปรูปยืนยันทันที — ต้องมีเน็ต */
      if (!isOnline()) {
        r = { ok: false, reason: "ต้องมีเน็ตตอนจบก่อน/ต่อเวลา ลองใหม่เมื่อมีสัญญาณ", code: "offline_adjust" };
      } else {
        const started = await beginAdjust();
        if (!started.ok) {
          r = { ok: false, reason: started.reason, code: "adjust_failed" };
        } else if (started.prompt) {
          r = await submitOtSelfie(started.prompt, blob, geo);
        } else {
          r = { ok: false, reason: "ไม่พบคิวถ่ายหลังปรับเวลา ลองใหม่อีกครั้ง", code: "no_prompt" };
        }
      }
    } else if (!isOnline()) {
      r = await queueIt();
    } else {
      r = await submitOtSelfie(prompt, blob, geo);
      /* ส่งตอนออนไลน์แต่เน็ตหลุดกลางทาง (อัปไม่ขึ้น/ต่อฐานข้อมูลไม่ได้) → เก็บเข้าคิวแทน */
      if (!r.ok && (r.code === "upload_failed" || r.code === "no_backend")) {
        r = await queueIt();
      }
    }
    setResult(r);
    setPhase("done");
    onDone(r);
  }

  if (!hydrated) return null;

  const title =
    titleOverride ?? (prompt.seq === 0 ? "ถ่ายเซลฟี่เริ่มโอที (รูปแรก)" : "ถ่ายเซลฟี่ยืนยัน");

  return createPortal(
    <div
      className="fixed inset-0 z-80 flex items-end justify-center bg-black/60 sm:items-center sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="ot-selfie-title"
    >
      <div className="glass-solid flex max-h-[94dvh] w-full max-w-[460px] flex-col overflow-hidden rounded-t-[18px] sm:rounded-[18px]">
        <div className="flex flex-none items-center justify-between gap-3 border-b border-border px-4 py-3.5">
          <h2 id="ot-selfie-title" className="text-[16px] font-bold">
            {title}
          </h2>
          <button type="button" className="iconbtn glass-thin" onClick={onClose} aria-label="ปิด">
            <CloseIcon className="size-[15px]" strokeWidth={2.2} />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-auto px-4 py-4 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {/* ── ขั้นยินยอม PDPA ── */}
          {phase === "consent" && (
            <div className="space-y-3 text-[13px] leading-relaxed">
              <p className="font-semibold">ขอความยินยอมเก็บภาพและตำแหน่งระหว่างทำโอที</p>
              <p className="text-muted-foreground">
                ระหว่างทำโอที ระบบจะสุ่มให้ถ่ายเซลฟี่ยืนยันตัวตนเป็นระยะ แต่ละครั้งเก็บ
                ภาพใบหน้า ตำแหน่ง (GPS) และเวลา เพื่อให้ผู้อนุมัติตรวจสอบว่าทำงานจริง
                ตามที่ขอ ข้อมูลใช้เพื่อการนี้เท่านั้น เก็บไว้ตามระยะที่บริษัทกำหนด
                และผู้มีสิทธิ์ (ผู้อนุมัติของคุณและผู้บริหาร) เท่านั้นที่เปิดดูได้
              </p>
              <p className="text-muted-foreground">
                หากไม่ยินยอม จะยื่นและทำโอทีผ่านระบบนี้ไม่ได้
              </p>
              <button
                type="button"
                className="btn solid btn-solid w-full justify-center"
                onClick={async () => {
                  const ok = await acceptOtConsent();
                  if (ok) setPhase("camera");
                  else setCamErr("บันทึกความยินยอมไม่สำเร็จ ลองใหม่อีกครั้ง");
                }}
              >
                ยินยอมและเปิดกล้อง
              </button>
              {camErr && <p className="text-[12.5px] text-destructive">{camErr}</p>}
            </div>
          )}

          {/* ── ขั้นถ่าย ── */}
          {(phase === "camera" || phase === "sending") && (
            <div className="space-y-3">
              <div className="flex items-center justify-between text-[12.5px]">
                <span className="text-muted-foreground">
                  ใบ {prompt.otNo}
                  {!adjustMode && prompt.place === "office" && " · ต้องอยู่ในจุดทำงานบริษัท"}
                </span>
                {adjustMode ? (
                  <span className="font-semibold text-[var(--primary)]">ถ่ายเพื่อยืนยันเวลา</span>
                ) : inLate ? (
                  <span className="num font-semibold text-[var(--warning)]">
                    ถ่ายช้า · เหลือ {mmss(leftLate)}
                  </span>
                ) : (
                  <span className={`num font-semibold ${left < 120_000 ? "text-destructive" : "text-muted-foreground"}`}>
                    เหลือ {mmss(left)}
                  </span>
                )}
              </div>

              {!online && (
                <p className="rounded-[11px] border border-[var(--warn)]/25 bg-[var(--warn-soft)] px-3 py-2 text-[12px] leading-relaxed text-[var(--warn)]">
                  {adjustMode
                    ? "ตอนนี้ไม่มีเน็ต — จบก่อน/ต่อเวลาต้องมีเน็ต ถ่ายยืนยันตอนนี้ไม่ได้ ลองใหม่เมื่อมีสัญญาณ"
                    : "ตอนนี้ไม่มีเน็ต — ถ่ายเก็บไว้ก่อนได้ ระบบจะอัปขึ้นให้เมื่อกลับมามีเน็ต ต้องอัปภายใน 2 ชม. หลังจบโอที · รูปออฟไลน์จะถูกติดธงให้ผู้อนุมัติตรวจ"}
                </p>
              )}

              {!adjustMode && online && inLate && (
                <p className="rounded-[11px] border border-[var(--warning)]/25 bg-[var(--warning-soft)] px-3 py-2 text-[12px] leading-relaxed text-[var(--warning)]">
                  เลยเวลาปกติแล้ว — ถ่ายตอนนี้ยังได้ แต่จะถูกบันทึกเป็น “ถ่ายช้า” ให้ผู้อนุมัติเห็น
                  (เลยอีก {mmss(leftLate)} ถือว่าพลาด)
                </p>
              )}

              <div className="relative -mx-4 aspect-square w-[calc(100%+2rem)] overflow-hidden bg-black">
                {/* กล้องหน้าแบบกระจก (mirror) ให้เหมือนส่องกระจก */}
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  className="size-full scale-x-[-1] object-cover"
                />
                {/* กรอบวงรีเส้นประช่วยจัดใบหน้าให้อยู่กลางเฟรม (ตาม mockup) */}
                <div className="pointer-events-none absolute inset-0 grid place-items-center">
                  <div className="h-[64%] w-[48%] rounded-[50%] border-2 border-dashed border-white/75" />
                </div>
                {/* ป้ายเวลาเซิร์ฟเวอร์จริง (มุมล่างซ้าย) — ดึงไม่ได้ก็ไม่โชว์ */}
                {srvOffsetMs != null && (
                  <div className="pointer-events-none absolute bottom-3 left-3 rounded-[9px] bg-black/55 px-2.5 py-1.5 text-left leading-tight backdrop-blur-sm">
                    <span className="num block text-[12px] font-semibold text-white">
                      {stampOf(tick + srvOffsetMs)}
                    </span>
                    <span className="block text-[10px] text-white/75">เวลาจากเซิร์ฟเวอร์</span>
                  </div>
                )}
                {phase === "sending" && (
                  <div className="absolute inset-0 grid place-items-center bg-black/50 text-[13px] font-medium text-white">
                    กำลังตรวจและส่ง…
                  </div>
                )}
              </div>

              <p className="text-center text-[12.5px] text-muted-foreground">
                ให้ใบหน้าอยู่ในกรอบ แล้วกดถ่าย
              </p>

              {isDesktop && (
                <p className="rounded-[11px] border border-[var(--warn)]/20 bg-[var(--warn-soft)] px-3 py-2 text-[12px] leading-relaxed text-[var(--warn)]">
                  กำลังถ่ายจากคอมพิวเตอร์/โน้ตบุ๊ก — รูปนี้จะถูกบันทึกเป็น “อ้างอิง”
                  ถ้าทำได้ แนะนำให้ถ่ายจากมือถือเพื่อยืนยันตำแหน่งที่แม่นกว่า
                </p>
              )}

              {camErr && <p className="text-[12.5px] text-destructive">{camErr}</p>}

              <button
                type="button"
                className="btn solid btn-solid w-full justify-center"
                /* ออฟไลน์: เลยหน้าต่างก็ยังถ่ายเก็บไว้ได้ เซิร์ฟเวอร์คุมกติกา 2 ชม. ตอนอัป
                   โหมดปรับเวลา: ต้องมีเน็ตถึงกดได้ (ปิด/ต่อเวลาเกิดตอนนี้) */
                disabled={
                  phase === "sending" ||
                  (!adjustMode && online && expired) ||
                  (adjustMode && !online) ||
                  Boolean(camErr)
                }
                onClick={shoot}
              >
                {phase === "sending"
                  ? "กำลังส่ง…"
                  : adjustMode
                    ? "ถ่ายรูปยืนยัน"
                    : online && expired
                      ? "หมดเวลาถ่ายแล้ว"
                      : !online
                        ? "ถ่ายเก็บไว้ (ออฟไลน์)"
                        : inLate
                          ? "ถ่ายช้า (ยังส่งได้)"
                          : "ถ่ายเซลฟี่"}
              </button>
              <p className="text-center text-[11.5px] text-muted-foreground">
                กดครั้งเดียว ระบบเก็บภาพ ตำแหน่ง และเวลาให้พร้อมกัน
              </p>
            </div>
          )}

          {/* ── ผลลัพธ์ ── */}
          {phase === "done" && result && (
            <div className="space-y-3 text-center">
              {!result.ok ? (
                <p className="rounded-[11px] border border-destructive/20 bg-[var(--destructive-soft)] px-3 py-2.5 text-[13px] text-destructive">
                  {result.reason}
                </p>
              ) : result.queued ? (
                /* ── ถ่ายตอนออฟไลน์ เก็บไว้รออัป ── */
                <>
                  <p className="text-[15px] font-bold text-[var(--warn)]">
                    เก็บรูปไว้แล้ว — รออัปเมื่อมีเน็ต
                  </p>
                  <p className="rounded-[11px] border border-[var(--warn)]/20 bg-[var(--warn-soft)] px-3 py-2 text-[12.5px] leading-relaxed text-[var(--warn)]">
                    ตอนนี้ไม่มีเน็ต ระบบเก็บภาพ ตำแหน่ง และเวลาไว้ในเครื่องแล้ว
                    จะอัปขึ้นให้อัตโนมัติเมื่อกลับมามีเน็ต — ต้องอัปภายใน 2 ชม. หลังจบโอที
                    รูปที่ถ่ายออฟไลน์จะถูกติดธงให้ผู้อนุมัติตรวจ
                  </p>
                </>
              ) : (
                <>
                  <p className="text-[15px] font-bold text-[var(--ok,#16a34a)]">
                    {result.late ? "ส่งแล้ว — บันทึกว่าถ่ายช้า" : "ส่งเซลฟี่เรียบร้อย"}
                  </p>
                  <p className="text-[13px] text-muted-foreground">
                    {result.seq === 0
                      ? "บันทึกเป็นรูปแรก (จุดตั้งต้น) แล้ว"
                      : result.dist != null
                        ? `ห่างจากรูปแรกประมาณ ${result.dist} เมตร`
                        : "บันทึกแล้ว (วัดระยะไม่ได้)"}
                    {result.reference && " · บันทึกเป็นรูปอ้างอิง"}
                  </p>
                  {result.late && (
                    <p className="rounded-[11px] border border-[var(--warning)]/25 bg-[var(--warning-soft)] px-3 py-2 text-[12.5px] text-[var(--warning)]">
                      ถ่ายช้ากว่ากำหนด — ผู้อนุมัติจะเห็นว่าคิวนี้ถ่ายช้า
                    </p>
                  )}
                  {result.flagged && !result.late && (
                    <p className="rounded-[11px] border border-[var(--warn)]/20 bg-[var(--warn-soft)] px-3 py-2 text-[12.5px] text-[var(--warn)]">
                      รูปนี้ถูกติดธงให้ผู้อนุมัติตรวจเพิ่มเติม
                    </p>
                  )}
                </>
              )}
              <button type="button" className="btn glass-thin w-full justify-center" onClick={onClose}>
                ปิด
              </button>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
