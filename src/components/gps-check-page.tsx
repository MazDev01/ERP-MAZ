"use client";

import { useCallback, useEffect, useState } from "react";
import {
  accMax,
  areaSettings,
  distanceM,
  GEO_LABEL,
  judge,
  locate,
  mapLink,
  meters,
  useAreaSettings,
  workplaceOf,
  type Fix,
  type PunchGeo,
} from "@/lib/work-area";
import { useHydrated } from "@/lib/pwa";

/*
 * หน้าตรวจตำแหน่งของเครื่องนี้ (รอบที่ 223 · ATT-P31)
 *
 * มีไว้ตอบคำถามเดียว: "เครื่องนี้กดเข้างานได้ไหม และถ้าไม่ได้ เพราะอะไร"
 * โชว์ตัวเลขดิบที่เบราว์เซอร์ให้มา (พิกัด · ความคลาด) เทียบกับหมุดกับรัศมีของบริษัท
 * แล้วบอกผลแบบเดียวกับที่หน้าตอกบัตรและฐานข้อมูลตัดสิน (judge)
 *
 * อ่านอย่างเดียว ไม่บันทึกอะไรลงระบบเลย — กดดูบนคอมที่ออฟฟิศได้โดยไม่เกิดบัตรตอก
 */

type State =
  | { phase: "idle" }
  | { phase: "locating" }
  | { phase: "ready"; fix: Fix; geo: PunchGeo; at: number }
  | { phase: "error"; error: string };

function Row({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border py-2.5 last:border-b-0">
      <span className="text-[12.5px] text-muted-foreground">{label}</span>
      <span className="num text-right text-[13.5px] font-semibold">
        {value}
        {note ? (
          <small className="ml-1.5 text-[11.5px] font-normal text-muted-foreground">{note}</small>
        ) : null}
      </span>
    </div>
  );
}

export function GpsCheckPage() {
  const hydrated = useHydrated();
  const areas = useAreaSettings();
  const place = workplaceOf(areas);
  const [state, setState] = useState<State>({ phase: "idle" });
  const [perm, setPerm] = useState("ยังไม่ทราบ");

  /* สถานะสิทธิ์ตำแหน่งของเว็บนี้ — บางเบราว์เซอร์ไม่มี permissions API ก็ปล่อยว่างไว้ */
  useEffect(() => {
    let alive = true;
    const nav = typeof navigator !== "undefined" ? navigator : undefined;
    if (!nav?.permissions?.query) return;
    void nav.permissions
      .query({ name: "geolocation" as PermissionName })
      .then((res) => {
        if (!alive) return;
        const say: Record<string, string> = {
          granted: "อนุญาตแล้ว",
          prompt: "ยังไม่ได้ตอบ (จะถามตอนกดตรวจ)",
          denied: "ถูกปฏิเสธ — ต้องเปิดสิทธิ์ในเบราว์เซอร์",
        };
        setPerm(say[res.state] ?? res.state);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const check = useCallback(async () => {
    setState({ phase: "locating" });
    const got = await locate();
    if ("error" in got) {
      setState({ phase: "error", error: got.error });
      return;
    }
    setState({
      phase: "ready",
      fix: got.fix,
      geo: judge(got.fix, areaSettings()),
      at: Date.now(),
    });
  }, []);

  const limit = accMax();
  const dist =
    state.phase === "ready"
      ? Math.round(distanceM(state.fix.lat, state.fix.lng, place.lat, place.lng))
      : null;
  const accOk = state.phase === "ready" && (limit === 0 || state.fix.acc <= limit);
  const inArea = state.phase === "ready" && dist !== null && dist <= place.radius;
  const pass = accOk && inArea;

  return (
    <div className="mx-auto max-w-[720px] space-y-4 px-4 py-5">
      <div className="max-md:hidden">
        <div className="bar">
          <div>
            <h1>ตรวจตำแหน่งของเครื่องนี้</h1>
          </div>
        </div>
      </div>

      <p className="text-[13px] leading-relaxed text-muted-foreground">
        หน้านี้ไม่บันทึกอะไรลงระบบ กดดูได้ตามสบาย — ใช้ตอบว่าเครื่องนี้กดเข้างานได้หรือไม่
        และถ้าไม่ได้ ติดด่านไหน
      </p>

      {/* ผลสรุป */}
      <section
        className={`glass rounded-[18px] px-4 py-4 sm:px-5 ${
          state.phase === "ready"
            ? pass
              ? "ring-2 ring-[var(--success)]/40"
              : "ring-2 ring-[var(--warning)]/40"
            : ""
        }`}
      >
        <h2 className="text-[14.5px] font-bold">
          {state.phase === "locating"
            ? "กำลังขอตำแหน่งจากเครื่อง…"
            : state.phase === "error"
              ? "หาตำแหน่งไม่ได้"
              : state.phase === "ready"
                ? pass
                  ? "เครื่องนี้กดเข้างานได้"
                  : "เครื่องนี้กดเข้างานไม่ได้"
                : "กด “ตรวจตำแหน่ง” เพื่อเริ่ม"}
        </h2>
        {state.phase === "idle" && (
          <p className="mt-1.5 text-[13px] leading-relaxed text-muted-foreground">
            เบราว์เซอร์จะถามขออนุญาตใช้ตำแหน่งตอนกดปุ่ม — ต้องกด “อนุญาต” จึงจะตรวจได้
          </p>
        )}
        {state.phase === "error" && (
          <p className="mt-1.5 text-[13px] text-destructive">{state.error}</p>
        )}
        {state.phase === "ready" && (
          <p className="mt-1.5 text-[13px] leading-relaxed text-muted-foreground">
            ระบบตัดสินว่า <b className="text-foreground">{GEO_LABEL[state.geo.status]}</b>
            {!accOk && ` · ความคลาด ${meters(state.fix.acc)} เกินเกณฑ์ ${meters(limit)}`}
            {accOk && !inArea && ` · ห่างจากหมุด ${meters(dist ?? 0)} เกินรัศมี ${meters(place.radius)}`}
          </p>
        )}
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            className="btn solid btn-solid disabled:opacity-45"
            disabled={state.phase === "locating"}
            onClick={() => void check()}
          >
            {state.phase === "idle" ? "ตรวจตำแหน่ง" : "ตรวจอีกครั้ง"}
          </button>
          {state.phase === "ready" && (
            <a
              className="btn glass-thin"
              href={mapLink(state.fix.lat, state.fix.lng)}
              target="_blank"
              rel="noopener"
            >
              เปิดจุดที่เครื่องบอกใน Google Maps ↗
            </a>
          )}
        </div>
      </section>

      {/* ตัวเลขดิบ */}
      <section className="glass overflow-hidden rounded-[18px]">
        <div className="border-b border-border px-4 py-3.5 sm:px-5">
          <h2 className="text-[14.5px] font-bold">ตัวเลขที่เบราว์เซอร์ให้มา</h2>
        </div>
        <div className="px-4 py-2 sm:px-5">
          <Row label="สิทธิ์ตำแหน่งของเว็บนี้" value={perm} />
          <Row
            label="พิกัดที่เครื่องบอก"
            value={state.phase === "ready" ? `${state.fix.lat.toFixed(6)}, ${state.fix.lng.toFixed(6)}` : "—"}
          />
          <Row
            label="ความคลาดเคลื่อนที่เครื่องบอก"
            value={state.phase === "ready" ? meters(state.fix.acc) : "—"}
            note={limit === 0 ? "ปิดการตรวจความแม่นไว้" : `เกณฑ์ไม่เกิน ${meters(limit)}`}
          />
          <Row
            label="ห่างจากหมุดบริษัท"
            value={dist === null ? "—" : meters(dist)}
            note={`รัศมีที่ตั้งไว้ ${meters(place.radius)}`}
          />
          <Row label="หมุดบริษัท" value={`${place.lat.toFixed(6)}, ${place.lng.toFixed(6)}`} note={place.name} />
          <Row
            label="เวลาที่ตรวจ"
            value={state.phase === "ready" ? new Date(state.at).toLocaleTimeString("th-TH") : "—"}
          />
          <Row
            label="เปิดผ่าน https หรือไม่"
            value={hydrated ? (window.isSecureContext ? "ใช่" : "ไม่ใช่ — เบราว์เซอร์จะไม่ให้ใช้ตำแหน่ง") : "—"}
          />
          <Row
            label="เครื่องนี้"
            value={hydrated ? (navigator.userAgent.length > 90 ? `${navigator.userAgent.slice(0, 90)}…` : navigator.userAgent) : "—"}
          />
        </div>
      </section>

      <p className="text-[12px] leading-relaxed text-muted-foreground">
        คอมตั้งโต๊ะส่วนใหญ่ไม่มี GPS จึงเดาตำแหน่งจาก Wi-Fi รอบตัวหรือเลขที่อยู่อินเทอร์เน็ต (IP)
        ซึ่งมักคลาดหลายร้อยเมตรถึงหลายกิโล · บน Windows ถ้าปิด “ตั้งค่า › ความเป็นส่วนตัว › ตำแหน่งที่ตั้ง”
        ไว้ เบราว์เซอร์จะเหลือแค่การเดาจาก IP ซึ่งไม่มีทางผ่านเกณฑ์
      </p>
    </div>
  );
}
