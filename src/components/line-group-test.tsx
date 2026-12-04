"use client";

import { useState } from "react";

/*
 * ปุ่มส่งข้อความทดสอบเข้ากลุ่ม LINE (รอบที่ 262)
 *
 * มีไว้ให้ผู้ดูแลพิสูจน์ว่ากุญแจถูก บอทอยู่ในกลุ่มจริง และข้อความถึงกลุ่ม
 * โดยไม่ต้องรอให้มีใบจริง — แบบเดียวกับปุ่มส่งแจ้งเตือนทดสอบของ push
 */

const SAY: Record<string, string> = {
  no_session: "ยังไม่ได้เข้าสู่ระบบ",
  not_allowed: "เฉพาะฝ่ายบุคคลกับผู้บริหารเท่านั้น",
  no_token: "ระบบยังไม่ได้ใส่กุญแจของ LINE — แจ้งผู้ดูแลระบบ",
  no_chat: "ยังไม่ได้เชิญบอทเข้ากลุ่มไหนเลย",
  no_backend: "ยังไม่ได้ต่อฐานข้อมูล",
};

export function LineGroupTest() {
  const [msg, setMsg] = useState("");
  const [ok, setOk] = useState(false);
  const [busy, setBusy] = useState(false);

  async function send() {
    setBusy(true);
    setMsg("");
    try {
      const res = await fetch("/api/line/test", { method: "POST" });
      const r = (await res.json()) as { ok?: boolean; reason?: string; chats?: number };
      setOk(Boolean(r.ok));
      setMsg(
        r.ok
          ? `ส่งแล้ว ${r.chats ?? 0} กลุ่ม — เปิด LINE ดูได้เลย`
          : (SAY[r.reason ?? ""] ?? `ส่งไม่สำเร็จ: ${r.reason ?? "ไม่ทราบสาเหตุ"}`),
      );
    } catch {
      setOk(false);
      setMsg("ติดต่อเซิร์ฟเวอร์ไม่ได้");
    }
    setBusy(false);
  }

  return (
    <div className="glass-thin rounded-[14px] px-4 py-4 text-[13.5px]">
      <p className="leading-relaxed text-muted-foreground">
        ระบบส่งเรื่องเดียวกับกระดิ่งเข้ากลุ่ม LINE ด้วย (ไม่ใช่แทนที่) · บอทต้องอยู่ในกลุ่มก่อน
        คนที่ผูกบัญชีไว้ในหน้าโปรไฟล์จะถูกแท็กให้เด้งเป็นรายคน
      </p>
      <button
        type="button"
        disabled={busy}
        onClick={() => void send()}
        className="btn-solid mt-3 h-10 rounded-[20px] px-4 text-[13px] font-semibold disabled:opacity-45"
      >
        {busy ? "กำลังส่ง…" : "ส่งข้อความทดสอบเข้ากลุ่ม"}
      </button>
      {msg && (
        <p className={`mt-2 text-[12.5px] font-semibold ${ok ? "text-[var(--success)]" : "text-destructive"}`}>{msg}</p>
      )}
    </div>
  );
}
