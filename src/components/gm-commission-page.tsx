"use client";

/*
 * ค่าคอมมิชชัน — หน้าของผู้จัดการทั่วไป (เจ้าของตัดสิน 3 ธ.ค. 2569)
 *
 * คิดจากเงินที่ลูกค้าชำระจริงในเดือนนั้น แยกตามโปรเจค (ฝ่ายขายและ PM คนละอัตรา)
 * GM อนุมัติทีละรายการ แล้วฝ่ายบุคคลจ่ายในเงินเดือนงวดวันที่ 5 ของเดือนถัดไป
 * ค่าคอมของ GM เองผู้บริหารเป็นคนอนุมัติ (รอบที่ 301)
 *
 * ยอดทั้งหมดมาจากฐานข้อมูล หน้าจอไม่คิดเอง — กด "คิดยอดใหม่" เมื่อมีใบเสร็จเพิ่ม
 * รายการที่อนุมัติแล้วจะไม่ถูกคิดใหม่ทับ
 */

import { useCallback, useEffect, useState } from "react";
import { bkkNow, thaiMonth } from "@/lib/format";
import {
  buildCommissions,
  COMMISSION_REASON,
  decideCommission,
  revertCommission,
  fetchCommissions,
  fetchSignableCommissions,
  fetchRevertableCommissions,
  type CommissionRow,
} from "@/lib/supabase/commission";
import { useRole } from "@/lib/role";
import { useLiveSettings } from "@/lib/system-settings";

const baht = (n: number) => n.toLocaleString("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** หกเดือนล่าสุดให้เลือก — เดือนที่ลูกค้าชำระ */
function recentMonths(): string[] {
  const now = bkkNow();
  const out: string[] = [];
  for (let i = 0; i < 6; i += 1) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    out.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
  }
  return out;
}

/** เดือนถัดไปของ "yyyy-MM" — ค่าคอมจ่ายในงวดเดือนถัดจากเดือนที่ลูกค้าชำระ (ฐานข้อมูลตั้ง pay_month แบบนี้) */
function nextMonthKey(key: string): string {
  const [y, m] = key.split("-").map(Number);
  const d = new Date(y, m, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

const ROLE_LABEL: Record<CommissionRow["role"], string> = { sales: "ฝ่ายขาย", pm: "ผู้จัดการโครงการ" };
const STATUS: Record<CommissionRow["status"], { label: string; cls: string }> = {
  pending: { label: "รออนุมัติ", cls: "t-late" },
  approved: { label: "อนุมัติแล้ว", cls: "t-ok" },
  rejected: { label: "ไม่อนุมัติ", cls: "t-miss" },
};

export function GmCommissionPage() {
  const role = useRole();
  /* วันจ่ายอ่านจากค่าตั้งค่าระบบ ไม่ใช่เลขตายตัว (/admin/rates) */
  const payDay = useLiveSettings().rates.commissionPayDay;
  const isGm = role === "gm";
  const months = recentMonths();
  const [month, setMonth] = useState(months[0]);
  const [rows, setRows] = useState<CommissionRow[]>([]);
  /* ฐานข้อมูลบอกว่าแถวไหนคนนี้เซ็นได้ หน้าจอไม่เดากติกาเอง */
  const [signable, setSignable] = useState<string[]>([]);
  /* แถวที่ตัดสินแล้วซึ่งคนนี้ย้อนได้จริง — DB เป็นคนบอก ไม่เดาจากบทบาท (รายงานปัญหา SAL-P39) */
  const [revertable, setRevertable] = useState<string[]>([]);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [why, setWhy] = useState<Record<string, string>>({});
  /* กล่องยืนยันก่อนอนุมัติ/ไม่อนุมัติ (SAL-P23) — บอกยอด คนรับ และเดือนที่จะจ่ายก่อนกดจริง */
  const [confirming, setConfirming] = useState<{ row: CommissionRow; ok: boolean } | null>(null);

  const load = useCallback(async (m: string) => {
    const [list, mine, mineRevert] = await Promise.all([
      fetchCommissions(m),
      fetchSignableCommissions(),
      fetchRevertableCommissions(),
    ]);
    setRows(list);
    setSignable(mine);
    setRevertable(mineRevert);
  }, []);

  useEffect(() => {
    let alive = true;
    void Promise.all([fetchCommissions(month), fetchSignableCommissions(), fetchRevertableCommissions()])
      .then(([list, mine, mineRevert]) => {
        if (!alive) return;
        setRows(list);
        setSignable(mine);
        setRevertable(mineRevert);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [month]);

  async function recalc() {
    setBusy("build");
    setErr("");
    setMsg("");
    const res = await buildCommissions(month);
    setBusy("");
    if (!res.ok) {
      setErr(COMMISSION_REASON[res.reason] ?? "คิดยอดใหม่ไม่สำเร็จ");
      return;
    }
    setMsg(`คิดยอดจากใบเสร็จล่าสุดแล้ว ${res.rows ?? 0} รายการ`);
    await load(month);
  }

  async function decide(row: CommissionRow, ok: boolean) {
    setBusy(row.id);
    setErr("");
    setMsg("");
    const res = await decideCommission(row.id, ok, why[row.id] ?? "");
    setBusy("");
    if (!res.ok) {
      setErr(COMMISSION_REASON[res.reason] ?? "บันทึกไม่สำเร็จ");
      return;
    }
    setWhy((w) => ({ ...w, [row.id]: "" }));
    await load(month);
  }

  /* ย้อนการตัดสินกลับเป็นรออนุมัติ — ได้จนกว่ารอบเงินเดือนของเดือนจ่ายจะปิด (SAL-P23) */
  async function revert(row: CommissionRow) {
    setBusy(row.id);
    setErr("");
    setMsg("");
    const res = await revertCommission(row.id);
    setBusy("");
    if (!res.ok) {
      setErr(COMMISSION_REASON[res.reason] ?? "ย้อนรายการไม่สำเร็จ");
      return;
    }
    setMsg("ย้อนรายการกลับเป็นรออนุมัติแล้ว");
    await load(month);
  }

  /* กดยืนยันในกล่อง — ไม่อนุมัติต้องมีเหตุผลก่อน */
  async function confirmDecide() {
    if (!confirming) return;
    const { row, ok } = confirming;
    if (!ok && !(why[row.id] ?? "").trim()) {
      setErr("ใส่เหตุผลก่อนไม่อนุมัติ");
      return;
    }
    setConfirming(null);
    await decide(row, ok);
  }

  const pending = rows.filter((r) => r.status === "pending");
  const approved = rows.filter((r) => r.status === "approved");
  /* "รวมทั้งเดือน" คือยอดที่จะจ่ายหรือยังอาจจ่าย — ไม่รวมแถวที่ไม่อนุมัติ (รายงานปัญหา EXE-P02) */
  const payable = rows.filter((r) => r.status !== "rejected");
  const sum = (list: CommissionRow[]) => list.reduce((a, r) => a + r.amount, 0);

  return (
    <div className="space-y-4">
      <div className="max-md:hidden">
        <div className="bar">
          <div>
            <h1>ค่าคอมมิชชัน</h1>
          </div>
        </div>
      </div>

      <section className="glass rounded-[18px] px-4 py-4 sm:px-5">
        <div className="flex flex-wrap items-end gap-3">
          <label className="field grid gap-1 text-[12.5px] text-muted-foreground">
            เดือนที่ลูกค้าชำระ
            <select
              value={month}
              onChange={(e) => setMonth(e.target.value)}
              className="field-control h-10 cursor-pointer rounded-[10px] px-3 text-[13.5px]"
            >
              {months.map((m) => (
                <option key={m} value={m}>
                  {thaiMonth(m)}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="btn glass-thin disabled:opacity-45"
            disabled={busy === "build"}
            onClick={() => void recalc()}
          >
            {busy === "build" ? "กำลังคิดยอด…" : "คิดยอดใหม่จากใบเสร็จ"}
          </button>
          <p className="ml-auto text-[12.5px] text-muted-foreground">
            จ่ายในเงินเดือนงวดวันที่ {payDay} ของ{" "}
            {/* ยังไม่มีรายการ: เดาเป็นงวดเดือนถัดไป ไม่ใช่เดือนที่ลูกค้าชำระ (รายงานปัญหา SAL-P38) */}
            <b className="font-semibold text-foreground">{thaiMonth(rows[0]?.payMonth ?? nextMonthKey(month))}</b>
          </p>
        </div>
        {msg && <p className="mt-2 text-[12.5px] font-semibold text-[var(--success)]">{msg}</p>}
        {err && <p className="mt-2 text-[12.5px] font-semibold text-destructive">{err}</p>}
        <p className="mt-2 text-[12px] leading-relaxed text-muted-foreground">
          คิดจากเงินที่ลูกค้าชำระจริงในเดือนนั้น แยกตามโปรเจค · รายการที่อนุมัติแล้วจะไม่ถูกคิดใหม่ทับ
        </p>
        {/* กติกาค่าคอมดีลที่ยกเลิกภายหลัง — เจ้าของเคาะ 24 ธ.ค. 2569: จ่ายต่อตามเดิม (รายงานปัญหา EXE-P01) */}
        <p className="mt-1 text-[12px] leading-relaxed text-muted-foreground">
          ค่าคอมคิดจากเงินที่บริษัทเก็บได้จริง — ถ้าดีลถูกยกเลิกภายหลังแต่เงินที่รับมาแล้วไม่ได้คืนลูกค้า
          ค่าคอมที่ “อนุมัติแล้ว” ยังจ่ายตามเดิม ระบบจะไม่ดึงคืนให้เอง
        </p>
      </section>

      <div className="grid gap-3 sm:grid-cols-3">
        <Tile label="รออนุมัติ" n={pending.length} baht={sum(pending)} />
        <Tile label="อนุมัติแล้ว" n={approved.length} baht={sum(approved)} />
        <Tile label="รวมทั้งเดือน" n={payable.length} baht={sum(payable)} />
      </div>

      <section className="glass overflow-hidden rounded-[18px]">
        <div className="border-b border-border px-4 py-3.5 sm:px-5">
          <h2 className="text-[14.5px] font-bold">รายการค่าคอม {thaiMonth(month)}</h2>
        </div>
        {rows.length === 0 ? (
          <p className="py-10 text-center text-[13px] text-muted-foreground">
            ยังไม่มีรายการของเดือนนี้ — กด “คิดยอดใหม่จากใบเสร็จ” เพื่อสร้างจากเงินที่เก็บได้จริง
          </p>
        ) : (
          <ul className="px-4 pb-4 sm:px-5">
            {rows.map((r) => (
              <li key={r.id} className="border-b border-border py-3 last:border-b-0">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <b className="text-[14px] font-semibold">
                    {r.who} <span className="text-[12px] font-normal text-muted-foreground">· {ROLE_LABEL[r.role]}</span>
                  </b>
                  <span className={`tag ${STATUS[r.status].cls}`}>
                    <i />
                    {STATUS[r.status].label}
                  </span>
                </div>
                <p className="num mt-1 text-[12.5px] text-muted-foreground">
                  {r.project || r.dealNo || "—"} · ลูกค้าชำระ {baht(r.base)} บาท × {r.rate}% ={" "}
                  <b className="font-semibold text-foreground">{baht(r.amount)} บาท</b> · จ่ายงวด {thaiMonth(r.payMonth)}
                </p>
                {r.status !== "pending" && (
                  <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
                    <p className="text-[12px] text-muted-foreground">
                      {r.decidedBy ? `ตัดสินโดย ${r.decidedBy}` : ""}
                      {r.note ? ` · ${r.note}` : ""}
                    </p>
                    {/* ย้อนได้เฉพาะแถวที่ DB บอกว่าคนนี้มีสิทธิ์ย้อนจริง (SAL-P39) — ไม่โชว์บนแถวคนอื่น/ของตัวเอง */}
                    {revertable.includes(r.id) && (
                      <button
                        type="button"
                        className="btn glass-thin btn-mini disabled:opacity-45"
                        disabled={busy === r.id}
                        onClick={() => void revert(r)}
                      >
                        ย้อนเป็นรออนุมัติ
                      </button>
                    )}
                  </div>
                )}
                {r.status === "pending" && signable.includes(r.id) && (
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <input
                      value={why[r.id] ?? ""}
                      onChange={(e) => setWhy((w) => ({ ...w, [r.id]: e.target.value }))}
                      placeholder="เหตุผล (ต้องกรอกเมื่อไม่อนุมัติ)"
                      aria-label={`เหตุผลของค่าคอม ${r.who}`}
                      className="field-control h-9 min-w-0 flex-1 rounded-[10px] px-3 text-[13px]"
                    />
                    <button
                      type="button"
                      className="btn glass-thin btn-mini disabled:opacity-45"
                      disabled={busy === r.id}
                      onClick={() => {
                        setErr("");
                        setConfirming({ row: r, ok: false });
                      }}
                    >
                      ไม่อนุมัติ
                    </button>
                    <button
                      type="button"
                      className="btn solid btn-solid btn-mini disabled:opacity-45"
                      disabled={busy === r.id}
                      onClick={() => {
                        setErr("");
                        setConfirming({ row: r, ok: true });
                      }}
                    >
                      อนุมัติ
                    </button>
                  </div>
                )}
                {r.status === "pending" && !signable.includes(r.id) && (
                  <p className="mt-1 text-[12px] text-muted-foreground">
                    {isGm ? "รอผู้บริหารอนุมัติ" : "รอผู้จัดการทั่วไปอนุมัติ"}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* กล่องยืนยันก่อนตัดสิน (SAL-P23) — บอกยอด คนรับ และเดือนที่จะจ่ายให้ชัดก่อนกดจริง */}
      {confirming && (
        <div
          className="fixed inset-0 z-80 flex items-center justify-center bg-black/45 px-4"
          role="dialog"
          aria-modal="true"
          aria-label="ยืนยันการตัดสินค่าคอมมิชชัน"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setConfirming(null);
          }}
        >
          <div className="glass-solid w-full max-w-sm rounded-[18px] px-5 py-5">
            <h2 className="text-[16px] font-bold">
              {confirming.ok ? "ยืนยันอนุมัติค่าคอม" : "ยืนยันไม่อนุมัติค่าคอม"}
            </h2>
            <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[13.5px]">
              <dt className="text-muted-foreground">คนรับ</dt>
              <dd className="font-semibold">{confirming.row.who} · {ROLE_LABEL[confirming.row.role]}</dd>
              <dt className="text-muted-foreground">ยอด</dt>
              <dd className="num font-semibold">{baht(confirming.row.amount)} บาท</dd>
              {confirming.ok && (
                <>
                  <dt className="text-muted-foreground">จ่ายในงวด</dt>
                  <dd className="font-semibold">{thaiMonth(confirming.row.payMonth)}</dd>
                </>
              )}
            </dl>
            {confirming.ok && (
              <p className="mt-3 rounded-[11px] bg-[var(--destructive-soft)] px-3 py-2.5 text-[12px] leading-relaxed text-destructive">
                อนุมัติแล้วเข้ารอบเงินเดือน · ย้อนได้จนกว่ารอบเงินเดือนของเดือนที่จะจ่ายจะปิด
              </p>
            )}
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" className="btn glass-thin btn-mini" onClick={() => setConfirming(null)}>
                ปิด
              </button>
              <button
                type="button"
                className="btn solid btn-solid btn-mini"
                onClick={() => void confirmDecide()}
              >
                {confirming.ok ? "ยืนยันอนุมัติ" : "ยืนยันไม่อนุมัติ"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Tile({ label, n, baht: total }: { label: string; n: number; baht: number }) {
  return (
    <div className="glass rounded-[16px] px-4 py-3.5">
      <p className="text-[12.5px] text-muted-foreground">{label}</p>
      <p className="num mt-0.5 text-[20px] font-bold">{baht(total)}</p>
      <p className="text-[12px] text-muted-foreground">{n} รายการ</p>
    </div>
  );
}
