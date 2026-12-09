"use client";

/*
 * บัญชีที่ติดด่านเดารหัส — ฝ่ายบุคคลปลดล็อกให้ได้ (R4-04)
 *
 * ด่านของรอบ 275 ล็อกบัญชีทั้งใบเมื่อถูกเดารหัสจากหลายที่มา ซึ่งจำเป็นต้องมี
 * แต่คนนอกก็กดให้บัญชีคนอื่นใช้ไม่ได้ 30 นาทีได้เหมือนกัน หน้านี้คือทางออก
 * ที่ไม่ต้องลดความเข้มของด่าน: ฝ่ายบุคคลยืนยันตัวตนเจ้าของบัญชีแล้วปลดให้
 *
 * ต้องเขียนเหตุผลทุกครั้ง (ฐานข้อมูลไม่รับถ้าสั้นกว่า 10 ตัวอักษร)
 * เพราะรายการนี้เป็นหลักฐานว่าใครยืนยันตัวตนให้ใคร และลง audit_log ทุกครั้ง
 *
 * สิทธิ์ตัดสินที่ฐานข้อมูล ไม่ใช่ที่หน้าจอ — คนที่ไม่ใช่ฝ่ายบุคคลเรียกแล้วได้รายการว่าง
 * แผงนี้จึงไม่โผล่ให้คนอื่นเห็นเอง และกดก็ไม่สำเร็จอยู่ดี
 */

import { useCallback, useEffect, useState } from "react";
import { Field, Input } from "./ui";

type Locked = {
  username: string;
  locked_until: string;
  lock_level: number;
  sources: number;
  tries: number;
};

const WHY_MIN = 10;

/** เหลือเวลาอีกเท่าไรแบบอ่านง่าย */
function left(until: string) {
  const ms = new Date(until).getTime() - Date.now();
  if (!Number.isFinite(ms) || ms <= 0) return "กำลังหมด";
  const m = Math.ceil(ms / 60000);
  return m >= 60 ? `อีก ${Math.floor(m / 60)} ชม. ${m % 60} นาที` : `อีก ${m} นาที`;
}

export function HrUnlockPanel() {
  const [rows, setRows] = useState<Locked[]>([]);
  const [why, setWhy] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [done, setDone] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/accounts/unlock", { cache: "no-store" });
      if (!res.ok) return setRows([]);
      const body = (await res.json()) as { rows?: Locked[] };
      setRows(body.rows ?? []);
    } catch {
      /* เน็ตหลุด — ไม่ต้องขึ้นข้อความอะไร แผงนี้เป็นของเสริม */
    }
  }, []);

  useEffect(() => {
    /*
     * โหลดครั้งแรกผ่าน setTimeout(0) ไม่ใช่เรียกตรง ๆ ในตัว effect
     * กติกาของ react-hooks ห้ามตั้ง state แบบทันทีในตัว effect (cascading renders)
     * ด่านปลดเองเมื่อครบเวลา รายการจึงต้องสดพอจะไม่หลอกให้กดของที่หมดไปแล้ว
     */
    const first = window.setTimeout(() => void load(), 0);
    const t = window.setInterval(() => void load(), 60_000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(t);
    };
  }, [load]);

  async function unlock(username: string) {
    const reason = (why[username] ?? "").trim();
    if (reason.length < WHY_MIN) {
      setErr(`ต้องเขียนเหตุผลอย่างน้อย ${WHY_MIN} ตัวอักษร — เป็นหลักฐานว่ายืนยันตัวตนแล้ว`);
      return;
    }
    setBusy(username);
    setErr("");
    setDone("");
    try {
      const res = await fetch("/api/accounts/unlock", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username, reason }),
      });
      const body = (await res.json()) as { ok?: boolean; reason?: string };
      if (body.ok) {
        setDone(`ปลดล็อกบัญชี ${username} แล้ว · เจ้าของบัญชีเข้าระบบได้ทันที`);
        setWhy((w) => ({ ...w, [username]: "" }));
        await load();
      } else {
        setErr(
          body.reason === "not_hr" || body.reason === "not_allowed"
            ? "ปลดล็อกได้เฉพาะฝ่ายบุคคลและผู้บริหาร"
            : body.reason === "not_self"
              ? "ปลดล็อกบัญชีของตัวเองไม่ได้ ต้องให้อีกคนปลดให้"
              : body.reason === "reason_required"
                ? `ต้องเขียนเหตุผลอย่างน้อย ${WHY_MIN} ตัวอักษร`
                : "ปลดล็อกไม่สำเร็จ ลองใหม่อีกครั้ง",
        );
      }
    } catch {
      setErr("ติดต่อเซิร์ฟเวอร์ไม่ได้ ลองใหม่อีกครั้ง");
    } finally {
      setBusy("");
    }
  }

  /* ไม่มีใครติดล็อก = ไม่ต้องเกะกะหน้าจอ */
  if (rows.length === 0 && !done) return null;

  return (
    <section className="panel glass p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-[15px] font-bold">บัญชีที่ติดล็อกจากการเดารหัส</h2>
        <p className="num text-[13px] text-muted-foreground">{rows.length} บัญชี</p>
      </div>
      <p className="mt-1 text-[13px] text-muted-foreground">
        ด่านนี้ทำงานเองเมื่อมีคนเดารหัสผิดหลายครั้งจากหลายที่ · ยืนยันตัวตนเจ้าของบัญชีก่อนปลดทุกครั้ง
        และการปลดจะถูกบันทึกไว้ในประวัติพร้อมเหตุผล
      </p>

      {err && (
        <p role="alert" className="mt-3 rounded-[11px] border border-[rgba(192,18,31,.2)] bg-[var(--destructive-soft)] px-4 py-3 text-[13px] text-destructive">
          {err}
        </p>
      )}
      {done && <p className="mt-3 text-[13px] text-muted-foreground">{done}</p>}

      <ul className="mt-3 space-y-3">
        {rows.map((r) => (
          <li key={r.username} className="rounded-[11px] border border-border p-3">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <span className="font-semibold">{r.username}</span>
              <span className="num text-[13px] text-muted-foreground">
                {left(r.locked_until)} · เดาผิด {r.tries} ครั้ง จาก {r.sources} ที่
              </span>
            </div>
            <div className="mt-2 flex flex-wrap items-end gap-2">
              <Field label="เหตุผลที่ปลด" className="min-w-[260px] flex-1">
                <Input
                  value={why[r.username] ?? ""}
                  onChange={(e) => setWhy((w) => ({ ...w, [r.username]: e.target.value }))}
                  placeholder="เช่น เจ้าตัวโทรมาแจ้ง ยืนยันรหัสพนักงานและวันเกิดแล้ว"
                  aria-label={`เหตุผลที่ปลดล็อกบัญชี ${r.username}`}
                />
              </Field>
              <button
                type="button"
                className="btn glass-thin"
                disabled={busy === r.username}
                onClick={() => void unlock(r.username)}
              >
                {busy === r.username ? "กำลังปลด…" : "ปลดล็อก"}
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
