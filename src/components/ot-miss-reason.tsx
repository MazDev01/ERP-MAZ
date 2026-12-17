"use client";

import { useEffect, useState } from "react";
import {
  missedPromptsNeedingReason,
  sendMissReason,
  type MissedPrompt,
} from "@/lib/supabase/ot-adjust";

function hhmm(iso: string) {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/**
 * แถบ "คิวที่พลาด — บอกเหตุผลได้" บนหน้า /ot (รอบที่ 375)
 * คิวสุ่มที่เลยช่วงถ่ายช้าแล้วไม่ได้ถ่าย พนักงานพิมพ์เหตุผลสั้น ๆ เก็บไว้ให้ผู้อนุมัติเห็น
 */
export function OtMissReason({ lateMin }: { lateMin: number }) {
  const [list, setList] = useState<MissedPrompt[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const load = async () => {
    const rows = await missedPromptsNeedingReason(lateMin);
    setList(rows);
  };
  useEffect(() => {
    let alive = true;
    void (async () => {
      const rows = await missedPromptsNeedingReason(lateMin);
      if (alive) setList(rows);
    })();
    const t = setInterval(() => void load(), 60_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lateMin]);

  if (list.length === 0) return null;

  const submit = async (id: string) => {
    setBusy(true);
    setErr("");
    const ok = await sendMissReason(id, text.trim());
    setBusy(false);
    if (!ok) {
      setErr("บันทึกไม่สำเร็จ ลองใหม่อีกครั้ง");
      return;
    }
    setOpen(null);
    setText("");
    await load();
  };

  return (
    <div className="mb-3 rounded-[14px] border border-[var(--destructive)]/20 bg-[var(--destructive-soft)] px-4 py-3">
      <p className="text-[13.5px] font-semibold text-destructive">
        มีคิวถ่ายที่พลาด {list.length} รายการ — บอกเหตุผลได้
      </p>
      <p className="mt-0.5 text-[12px] text-destructive/90">
        เลยเวลาถ่ายแล้ว บอกสาเหตุสั้น ๆ เก็บไว้ให้ผู้อนุมัติเห็น (ไม่บังคับ)
      </p>
      <ul className="mt-2 space-y-2">
        {list.map((p) => (
          <li key={p.id} className="rounded-[11px] bg-card px-3 py-2.5">
            <div className="flex items-center justify-between gap-2 text-[12.5px]">
              <span className="num text-muted-foreground">
                ใบ {p.otNo} · คิวเวลา {hhmm(p.dueAt)}
              </span>
              {open !== p.id && (
                <button
                  type="button"
                  className="btn glass-thin btn-mini shrink-0"
                  onClick={() => {
                    setOpen(p.id);
                    setText("");
                    setErr("");
                  }}
                >
                  ใส่เหตุผล
                </button>
              )}
            </div>
            {open === p.id && (
              <div className="mt-2 space-y-2">
                <input
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  autoFocus
                  maxLength={300}
                  placeholder="เช่น รถเสียกลางทาง / ลืมถ่าย / สัญญาณหลุด"
                  aria-label="เหตุผลที่พลาดคิวถ่าย"
                  className="field-control h-9 w-full rounded-[10px] px-3 text-[13px]"
                />
                {err && <p className="text-[12px] text-destructive">{err}</p>}
                <div className="flex gap-2">
                  <button
                    type="button"
                    className="btn glass-thin btn-mini flex-1"
                    onClick={() => setOpen(null)}
                    disabled={busy}
                  >
                    ยกเลิก
                  </button>
                  <button
                    type="button"
                    className="btn solid btn-solid btn-mini flex-1"
                    onClick={() => void submit(p.id)}
                    disabled={busy || text.trim().length === 0}
                  >
                    {busy ? "กำลังบันทึก…" : "บันทึกเหตุผล"}
                  </button>
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
