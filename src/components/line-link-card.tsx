"use client";

import { useEffect, useState } from "react";
import { askLineCode, fetchLineLink } from "@/lib/supabase/line-link";

/*
 * การ์ด "แจ้งเตือนทาง LINE" ในหน้าโปรไฟล์ (รอบที่ 262)
 *
 * ผูกไว้เพื่ออย่างเดียว คือให้ระบบแท็กถูกคนตอนงานเลยกำหนดในกลุ่ม LINE
 * ไม่ผูกก็ยังเห็นข้อความในกลุ่ม แค่ไม่ถูกแท็กให้เด้งเป็นรายคน
 *
 * รหัสต้องส่งให้บอทในแชตส่วนตัวเท่านั้น พิมพ์ในกลุ่มแล้วคนอื่นเอาไปใช้แทนได้
 */
export function LineLinkCard() {
  const [linked, setLinked] = useState<boolean | null>(null);
  const [code, setCode] = useState("");
  const [minutes, setMinutes] = useState(10);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    void fetchLineLink()
      .then((s) => {
        if (alive) setLinked(s.linked);
      })
      .catch(() => {
        if (alive) setLinked(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  async function ask() {
    setBusy(true);
    setErr("");
    const r = await askLineCode();
    setBusy(false);
    if (!r.ok) {
      setErr(r.message);
      /* ผูกไปแล้วจากอีกเครื่อง — ปรับหน้าให้ตรงความจริงแทนที่จะขึ้นข้อความค้าง */
      if (r.message.includes("ผูกบัญชี LINE ไว้แล้ว")) setLinked(true);
      return;
    }
    setCode(r.code);
    setMinutes(r.minutes);
  }

  return (
    <div className="glass-thin mt-5 rounded-[14px] px-4 py-4 text-[13.5px]">
      <b className="text-sm font-semibold">แจ้งเตือนทาง LINE</b>

      {linked === null && <p className="mt-1 text-muted-foreground">กำลังตรวจ…</p>}

      {linked === true && (
        <p className="mt-1 leading-relaxed text-[var(--success)]">
          ผูกบัญชี LINE แล้ว · ถ้ามีงานเลยกำหนด ระบบจะแท็กคุณในกลุ่ม
        </p>
      )}

      {linked === false && (
        <>
          <p className="mt-1 leading-relaxed text-muted-foreground">
            ผูกไว้เพื่อให้ระบบแท็กคุณในกลุ่ม LINE ตอนมีงานเลยกำหนด · ไม่ผูกก็ยังเห็นข้อความในกลุ่มตามปกติ
          </p>

          {code ? (
            <div className="mt-3">
              <p className="text-[12.5px] text-muted-foreground">
                ทักบอทของบริษัทในแชตส่วนตัว แล้วส่งรหัสนี้ (ห้ามพิมพ์ในกลุ่ม คนอื่นจะเอาไปใช้แทนได้)
              </p>
              <p className="num mt-1.5 text-[26px] font-bold tracking-[0.25em]">{code}</p>
              <p className="text-[12px] text-muted-foreground">ใช้ได้ครั้งเดียว ภายใน {minutes} นาที</p>
            </div>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => void ask()}
              className="btn-solid mt-3 h-10 rounded-[20px] px-4 text-[13px] font-semibold disabled:opacity-45"
            >
              {busy ? "กำลังขอรหัส…" : "ผูกบัญชี LINE"}
            </button>
          )}
        </>
      )}

      {err && <p className="mt-2 text-[12.5px] font-semibold text-destructive">{err}</p>}
    </div>
  );
}
