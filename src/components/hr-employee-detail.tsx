"use client";

/*
 * กล่องประวัติพนักงาน — แบบหน้าโปรไฟล์ (โครงใหม่ 24 ก.ย. 2569)
 *
 * แบนเนอร์แดงของแอป + รูป + แถบข้อมูลสี่ช่อง + แท็บห้าอัน
 * เอาเฉพาะ "โครง" จากต้นแบบที่เจ้าของส่งมา สีและฟอนต์ยังเป็นของแอปเดิม (พื้นเรียบ ไม่มีกระจก)
 *
 * แท็บเงินเดือนเปิดให้เฉพาะฝ่ายบุคคลกับผู้บริหาร — เป็นข้อมูลค่าจ้างของคนอื่น
 */

import { useEffect, useState } from "react";
import { bankText, fetchBank, saveBank, type BankAccount } from "@/lib/supabase/bank";
import { createPortal } from "react-dom";
import { baht, thaiDate } from "@/lib/format";
import { useHydrated } from "@/lib/pwa";
import { lockScroll } from "@/lib/scroll-lock";
import { useRole } from "@/lib/role";
import {
  HR_EMPTYPE,
  HR_STATUS,
  empYears,
  hrDept,
  hrDocs,
  hrPos,
  probDaysLeft,
  probLine,
  type Employee,
} from "@/lib/hr-data";
import { currentPeriod, leaveTypes } from "@/lib/leave-data";
import { entitlementDays, refreshLeave } from "@/lib/leave-store";
import { LEAVE_REASON, recordPastLeave } from "@/lib/supabase/leave";
import { empUuid } from "@/lib/hr-link";
import { setEmpLeaveDays } from "@/lib/hr-store";
import { logChange } from "@/lib/admin-log";
import { CloseIcon } from "./icons";

/**
 * ช่องรูปพนักงาน — ยังไม่มีที่ให้อัปโหลดรูป จึงเป็นกรอบว่างบอกตรง ๆ ว่ายังไม่มีรูป
 * ไม่เอารูปคนอื่นหรือรูปการ์ตูนมาแทน จะได้ไม่มีใครเข้าใจผิดว่าเป็นหน้าจริงของคนนั้น
 */
export function EmpPhoto({ className = "", note = true }: { className?: string; note?: boolean }) {
  return (
    <span
      className={`relative flex flex-none items-center justify-center overflow-hidden border border-border bg-muted/50 text-muted-foreground ${className}`}
      aria-hidden="true"
    >
      <svg
        width="30"
        height="30"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={note ? "mb-3" : ""}
      >
        <circle cx="12" cy="9" r="3.4" />
        <path d="M4.5 20c0-3.8 3.4-6.2 7.5-6.2s7.5 2.4 7.5 6.2" />
      </svg>
      {note && (
        <em className="absolute right-0 bottom-[7px] left-0 text-center text-[9.5px] leading-tight not-italic">
          ยังไม่มีรูป
        </em>
      )}
    </span>
  );
}

/** ป้ายสถานะ เขียว = ปฏิบัติงานอยู่ · เทา = พ้นสภาพ */
export function StatusPill({ emp, big }: { emp: Employee; big?: boolean }) {
  const gone = emp.status === "left";
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-[20px] font-semibold ${
        big ? "px-3 py-[4px] text-[12.5px]" : "px-[11px] py-[3px] text-xs"
      } ${gone ? "bg-muted text-muted-foreground" : "bg-[var(--success-soft)] text-[var(--success)]"}`}
    >
      <i className="size-[7px] rounded-full bg-current" />
      {HR_STATUS[emp.status].label}
    </span>
  );
}

type TabKey = "over" | "person" | "work" | "docs" | "pay" | "leave";

const TABS: { k: TabKey; label: string }[] = [
  { k: "over", label: "ภาพรวม" },
  { k: "person", label: "ข้อมูลส่วนตัว" },
  { k: "work", label: "ข้อมูลงาน" },
  { k: "docs", label: "เอกสาร" },
  { k: "pay", label: "เงินเดือน" },
  /* สิทธิ์วันลาเฉพาะคน — ฝ่ายบุคคลแก้ได้ที่นี่ (ผู้ใช้สั่ง 8 ต.ค. 2569) */
  { k: "leave", label: "สิทธิ์วันลา" },
];

export function EmployeeDetail({
  emp,
  today,
  onPass,
  onEdit,
  onClose,
}: {
  emp: Employee;
  today: string;
  onPass: () => void;
  onEdit: () => void;
  onClose: () => void;
}) {
  const hydrated = useHydrated();
  const role = useRole();
  const [tab, setTab] = useState<TabKey>("over");

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    const unlock = lockScroll();
    return () => {
      document.removeEventListener("keydown", onKey);
      unlock();
    };
  }, [onClose]);

  if (!hydrated) return null;

  const p = hrPos(emp.pos);
  /* ตำแหน่งควบ (ถ้ามี) — เงินเดือนกับสายอนุมัติยังอิงตำแหน่งหลัก */
  const more = (emp.posMore ?? []).map((v) => hrPos(v).label).join(" · ");
  const cur = emp.history[emp.history.length - 1];
  /* เงินเดือนเป็นข้อมูลค่าจ้างของคนอื่น — เปิดให้เฉพาะฝ่ายบุคคลกับผู้บริหาร */
  const seePay = role === "hr" || role === "ceo";
  /* เงินเดือนเห็นได้ทั้งบุคคลและผู้บริหาร · สิทธิ์วันลาแก้ได้เฉพาะฝ่ายบุคคล */
  const canEditLeave = role === "hr";
  const tabs = TABS.filter((t) => (t.k !== "pay" || seePay) && (t.k !== "leave" || canEditLeave));
  const onProbation = emp.type === "probat" && emp.status === "active";

  return createPortal(
    <div
      /* he-detail — มือถือเป็นแผ่นเต็มความกว้างจากด้านล่าง (styles/mobile/hr-employees.css) */
      className="he-detail fixed inset-0 z-80 flex items-end justify-center bg-black/50 sm:items-start sm:p-6 sm:pt-[max(24px,7vh)]"
      role="dialog"
      aria-modal="true"
      aria-label={`ประวัติของ ${emp.name}`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="glass-solid flex max-h-[92dvh] w-full max-w-[900px] flex-col overflow-hidden rounded-t-[18px] sm:max-h-full sm:rounded-[18px]">
        {/* แบนเนอร์แดงของแอป มีวงกลมจาง ๆ ประดับ ปุ่มปิดอยู่มุมขวาบนบนแบนเนอร์ */}
        <div
          /* เจ้าของทัก 28 ก.ย. 2569 ว่าแถบบนใหญ่ไป — ลดเหลือ 56px ขอบล่างตรงเหมือนเดิม
             รูปลอยทับแค่นิดเดียว เว้นระยะจากขอบบนให้เห็นชัด */
          className="relative h-[56px] flex-none overflow-hidden"
          style={{ background: "linear-gradient(105deg,var(--primary) 0%,var(--primary-hover) 100%)" }}
        >
          <span className="pointer-events-none absolute -top-8 -right-6 size-[100px] rounded-full bg-white/10" />
          <span className="pointer-events-none absolute -bottom-10 left-16 size-[86px] rounded-full bg-white/[.07]" />
          <button
            type="button"
            onClick={onClose}
            aria-label="ปิด"
            /* ปุ่มปิดเป็นสี่เหลี่ยมมนมีเส้นขอบ ไม่ใช่วงกลม (เจ้าของสั่ง 28 ก.ย. 2569) */
            className="absolute top-2.5 right-3 flex size-8 items-center justify-center rounded-[10px] border border-white/45 bg-white/15 text-white hover:bg-white/30"
          >
            <CloseIcon className="size-[15px]" strokeWidth={2.2} />
          </button>
        </div>

        <div className="he-dbody scroll-stable min-h-0 flex-1 overflow-auto px-4 pb-4 sm:px-5 sm:pb-[18px]">
          {/* รูปลอยขึ้นมาทับแบนเนอร์ */}
          <div className="flex items-end gap-3.5">
            <EmpPhoto
              note={false}
              className="mt-2 size-[68px] rounded-[16px] border-[3px]! border-white! shadow-[0_4px_14px_rgba(28,20,45,.18)]"
            />
            <div className="min-w-0 flex-1 pb-1">
              <h2 className="truncate text-[17px] font-bold">
                {emp.name}
                {emp.nick && <span className="ml-1.5 text-[13px] font-normal text-muted-foreground">({emp.nick})</span>}
              </h2>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <StatusPill emp={emp} big />
                <span className="text-[12.5px] text-muted-foreground">{p.label}</span>
              </div>
            </div>
          </div>

          {/* แถบข้อมูลสี่ช่อง — มือถือเหลือสองคอลัมน์ */}
          <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
            <InfoBox k="แผนก" v={hrDept(p.dept).label} />
            <InfoBox k="ประเภทพนักงาน" v={HR_EMPTYPE[emp.type].label} />
            <InfoBox k="อีเมล" v={emp.email || "—"} />
            <InfoBox k="โทรศัพท์" v={emp.phone || "—"} num />
          </div>

          <div
            className="seg mt-4 w-full overflow-x-auto whitespace-nowrap"
            role="tablist"
            aria-label="ข้อมูลพนักงาน"
          >
            {tabs.map((t) => (
              <button
                key={t.k}
                type="button"
                role="tab"
                aria-selected={tab === t.k}
                className={tab === t.k ? "on" : ""}
                style={{ flex: "none" }}
                onClick={() => setTab(t.k)}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div className="mt-3.5">
            {tab === "over" && (
              <>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Sect title="สรุปการจ้างงาน">
                    <Kv>
                      <Row k="ตำแหน่ง" v={p.label} />
                      {more && <Row k="ตำแหน่งควบ" v={more} />}
                      <Row k="แผนก" v={hrDept(p.dept).label} />
                      <Row k="ประเภทพนักงาน" v={HR_EMPTYPE[emp.type].label} />
                      <Row k="วันเริ่มงาน" v={thaiDate(emp.startedAt)} num />
                      <Row
                        k={emp.leftAt ? "ทำงานรวม" : "ทำงานมาแล้ว"}
                        v={empYears(emp.startedAt, today, emp.leftAt)}
                      />
                      {/* ไม่แสดงผู้บังคับบัญชาในหน้าข้อมูลพนักงาน (ผู้ใช้สั่ง 5 ต.ค. 2569) */}
                    </Kv>
                  </Sect>
                  <Sect title="สรุปส่วนตัว">
                    <Kv>
                      <Row k="ชื่อเล่น" v={emp.nick || "—"} />
                      <Row k="เพศ" v={emp.sex} />
                      <Row k="วันเกิด" v={emp.birth ? thaiDate(emp.birth) : "—"} num />
                      <Row k="วุฒิการศึกษา" v={emp.edu || "—"} />
                      <Row k="โทรศัพท์" v={emp.phone || "—"} num />
                      <Row k="อีเมล" v={emp.email || "ไม่มี"} muted={!emp.email} />
                    </Kv>
                  </Sect>
                </div>

                {onProbation && (
                  <div className="mt-3 rounded-[12px] border border-border bg-muted/50 px-3.5 py-3">
                    <p className="text-[12.5px] leading-relaxed text-muted-foreground">
                      ตอนนี้จ่ายค่าจ้างรายวัน ผ่านทดลองงานแล้วจะเปลี่ยนเป็นพนักงานประจำจ่ายรายเดือน
                      ฝ่ายบุคคลต้องระบุเงินเดือนที่จะใช้ตั้งแต่วันที่มีผล
                    </p>
                    <button type="button" className="btn solid btn-solid mt-2.5" onClick={onPass}>
                      บันทึกผ่านทดลองงาน
                    </button>
                  </div>
                )}

                {emp.edited && (
                  <p className="mt-3 text-[12px] text-muted-foreground">
                    แก้ไขข้อมูลล่าสุดโดย {emp.edited.by} · {thaiDate(emp.edited.at.slice(0, 10))}{" "}
                    {emp.edited.at.slice(11)} น.
                  </p>
                )}
              </>
            )}

            {tab === "person" && (
              <div className="space-y-3">
                <Sect title="ประวัติส่วนตัว">
                  <Kv>
                    <Row k="ชื่อ-สกุล" v={emp.nick ? `${emp.name} (${emp.nick})` : emp.name} />
                    <Row k="เพศ" v={emp.sex} />
                    <Row k="วันเกิด" v={emp.birth ? thaiDate(emp.birth) : "—"} num />
                    <Row k="วุฒิการศึกษา" v={emp.edu || "—"} />
                    <dt className="text-[12.5px] font-semibold text-muted-foreground">ประสบการณ์ทำงาน</dt>
                    <dd className="leading-relaxed">
                      {emp.exp.length ? (
                        <ul className="list-disc pl-5">
                          {emp.exp.map((x) => (
                            <li key={x}>{x}</li>
                          ))}
                        </ul>
                      ) : (
                        <span className="text-muted-foreground">ไม่มี</span>
                      )}
                    </dd>
                  </Kv>
                </Sect>
                <Sect title="ข้อมูลติดต่อ">
                  <Kv>
                    <Row k="โทรศัพท์" v={emp.phone || "—"} num />
                    <Row k="อีเมล" v={emp.email || "ไม่มี"} muted={!emp.email} />
                    <Row k="ที่อยู่" v={emp.address || "—"} />
                    <Row
                      k="ผู้ติดต่อฉุกเฉิน"
                      v={
                        emp.sos.name
                          ? `${emp.sos.name}${emp.sos.rel ? ` (${emp.sos.rel})` : ""}${
                              emp.sos.phone ? ` · ${emp.sos.phone}` : ""
                            }`
                          : "ยังไม่ได้บันทึก"
                      }
                      muted={!emp.sos.name}
                    />
                  </Kv>
                </Sect>
              </div>
            )}

            {tab === "work" && (
              <div className="space-y-3">
                <Sect title="ข้อมูลการจ้างงาน">
                  <Kv>
                    <Row k="ตำแหน่ง" v={p.label} />
                    <Row k="แผนก" v={hrDept(p.dept).label} />
                    {/* ไม่แสดงผู้บังคับบัญชาในหน้าข้อมูลพนักงาน (ผู้ใช้สั่ง 5 ต.ค. 2569) */}
                    <Row k="ประเภทพนักงาน" v={HR_EMPTYPE[emp.type].label} />
                    <Row k="วันเริ่มงาน" v={thaiDate(emp.startedAt)} num />
                  </Kv>
                </Sect>
                <Sect title="สถานะการทำงาน">
                  <Kv>
                    <Row k="สถานะ" v={HR_STATUS[emp.status].label} />
                    {emp.type === "probat" && (
                      <Row
                        k="ครบกำหนดทดลองงาน"
                        v={probLine(emp.startedAt, today)}
                        num
                        bad={probDaysLeft(emp.startedAt, today) < 0}
                      />
                    )}
                    <Row
                      k={emp.leftAt ? "ทำงานรวม" : "ทำงานมาแล้ว"}
                      v={empYears(emp.startedAt, today, emp.leftAt)}
                    />
                    {emp.leftAt && (
                      <Row k="พ้นสภาพ" v={`${thaiDate(emp.leftAt)} · ${emp.leftWhy ?? ""}`} num />
                    )}
                  </Kv>
                </Sect>
              </div>
            )}

            {tab === "leave" && canEditLeave && <LeaveQuotaTab emp={emp} />}

            {tab === "docs" && (
              <Sect title="เอกสารประกอบ">
                <Docs emp={emp} />
              </Sect>
            )}

            {tab === "pay" && seePay && (
              <div className="space-y-3">
                <Sect title="ประวัติตำแหน่งและเงินเดือน">
                  <p className="mb-2.5 text-[12.5px] text-muted-foreground">
                    เงินเดือนปัจจุบัน <b className="num text-foreground">{baht(cur.salary)}</b> บาท ·
                    เพิ่มเป็นแถวใหม่ทุกครั้งที่ปรับ ไม่ทับของเดิม
                  </p>
                  <History emp={emp} />
                </Sect>
                {/* บัญชีรับเงินเดือน — ฝ่ายบุคคลกรอก ผู้บริหารใช้โอนตามใบสรุปเงินเดือน (รอบที่ 144) */}
                <Sect title="บัญชีรับเงินเดือน">
                  <BankBox emp={emp} canEdit={role === "hr"} />
                </Sect>
              </div>
            )}
          </div>
        </div>

        <div className="he-dfoot flex flex-none items-center gap-2.5 border-t border-border px-4 py-3.5 pb-[max(14px,env(safe-area-inset-bottom))] sm:justify-end sm:px-5">
          <button type="button" className="btn glass-thin" onClick={onClose}>
            ปิด
          </button>
          <button type="button" className="btn solid btn-solid" onClick={onEdit}>
            แก้ไขข้อมูล
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

// ─── ชิ้นส่วนย่อย ─────────────────────────────────────────────────

/**
 * บัญชีรับเงินเดือนของพนักงานคนนี้ (รอบที่ 144)
 * อ่านผ่านฟังก์ชันของฐานข้อมูล — ฝ่ายบุคคล ผู้บริหาร และเจ้าของบัญชีเท่านั้นที่ได้ค่า
 * แก้ได้เฉพาะฝ่ายบุคคล · เลขบัญชีฐานข้อมูลตรวจซ้ำว่าเป็นตัวเลข
 */
function BankBox({ emp, canEdit }: { emp: Employee; canEdit: boolean }) {
  const [bank, setBank] = useState<BankAccount>({ name: "", no: "" });
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<BankAccount>({ name: "", no: "" });
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void fetchBank(emp.id).then((b) => {
      setBank(b);
      setDraft(b);
    });
  }, [emp.id]);

  async function save() {
    setBusy(true);
    const res = await saveBank(emp.id, draft);
    setBusy(false);
    if (!res.ok) {
      setMsg(res.message);
      return;
    }
    setBank(draft);
    setEditing(false);
    setMsg("บันทึกบัญชีแล้ว");
  }

  if (!editing) {
    return (
      <div>
        <p className="num text-[13.5px]">{bankText(bank) || "ยังไม่ได้กรอกบัญชี"}</p>
        {msg && <p className="mt-1 text-[12px] font-semibold text-primary">{msg}</p>}
        {canEdit && (
          <button
            type="button"
            className="btn glass-thin btn-mini mt-2"
            onClick={() => {
              setMsg("");
              setEditing(true);
            }}
          >
            {bankText(bank) ? "แก้บัญชี" : "กรอกบัญชี"}
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="grid gap-2 sm:grid-cols-2">
      <label className="block">
        <span className="mb-1 block text-[12px] font-semibold text-muted-foreground">ธนาคาร</span>
        <input
          value={draft.name}
          aria-label="ธนาคาร"
          className="field-control"
          placeholder="เช่น ธนาคารกสิกรไทย"
          onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
        />
      </label>
      <label className="block">
        <span className="mb-1 block text-[12px] font-semibold text-muted-foreground">เลขบัญชี</span>
        <input
          value={draft.no}
          aria-label="เลขบัญชี"
          inputMode="numeric"
          className="field-control num"
          placeholder="เช่น 123-4-56789-0"
          onChange={(e) => setDraft((d) => ({ ...d, no: e.target.value }))}
        />
      </label>
      <div className="flex items-center gap-2 sm:col-span-2">
        <button
          type="button"
          className="btn solid btn-solid btn-mini"
          aria-label="บันทึกบัญชีรับเงินเดือน"
          disabled={busy}
          onClick={() => void save()}
        >
          บันทึก
        </button>
        <button
          type="button"
          className="btn glass-thin btn-mini"
          onClick={() => {
            setDraft(bank);
            setEditing(false);
            setMsg("");
          }}
        >
          ยกเลิก
        </button>
        {msg && <span className="text-[12px] font-semibold text-destructive">{msg}</span>}
      </div>
    </div>
  );
}

function InfoBox({ k, v, num }: { k: string; v: string; num?: boolean }) {
  return (
    <div className="min-w-0 rounded-[10px] border border-border bg-muted/50 px-3 py-2">
      <div className="text-[11px] text-muted-foreground">{k}</div>
      <div className={`truncate text-[13px] font-semibold ${num ? "num" : ""}`} title={v}>
        {v}
      </div>
    </div>
  );
}

export function Sect({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="he-sect rounded-[12px] border border-border bg-muted/40 px-3.5 py-3">
      <h3 className="mb-2.5 text-[12.5px] font-bold text-primary">{title}</h3>
      {children}
    </section>
  );
}

function Kv({ children }: { children: React.ReactNode }) {
  return (
    <dl className="he-kv grid gap-2 text-[13.5px] sm:grid-cols-[130px_minmax(0,1fr)] sm:gap-x-3">{children}</dl>
  );
}

function Row({
  k,
  v,
  num,
  muted,
  bad,
}: {
  k: string;
  v: string;
  num?: boolean;
  muted?: boolean;
  bad?: boolean;
}) {
  return (
    <>
      <dt className="text-[12.5px] font-semibold text-muted-foreground">{k}</dt>
      <dd
        className={`leading-relaxed ${num ? "num font-semibold" : ""} ${
          bad ? "text-destructive" : muted ? "text-muted-foreground" : ""
        }`}
      >
        {v}
      </dd>
    </>
  );
}

/**
 * เอกสารประกอบ — บอกว่าขาดอะไรบ้าง ไม่ได้กันไม่ให้ทำอะไรต่อ (S-5)
 * เอกสารไม่ครบเป็นเรื่องที่ต้องตามเก็บ ไม่ใช่เหตุให้พนักงานใช้ระบบไม่ได้
 */
function Docs({ emp }: { emp: Employee }) {
  const missing = hrDocs().filter((d) => d.req && !emp.docs.includes(d.v));
  return (
    <>
      <ul className="text-[13px]">
        {hrDocs().map((d) => {
          const has = emp.docs.includes(d.v);
          const skin = has
            ? "bg-[var(--success-soft)] ring-[var(--success)]"
            : d.req
              ? "bg-[var(--destructive-soft)] ring-destructive"
              : "bg-muted ring-muted-foreground";
          return (
            <li
              key={d.v}
              className={`flex items-center gap-2.5 py-1.5 ${!has && !d.req ? "text-muted-foreground" : ""}`}
            >
              <i className={`size-4 flex-none rounded-full ring-[1.5px] ring-inset ${skin}`} />
              {d.label}
              {!has && (d.req ? " — ยังไม่ได้เก็บ" : " — ไม่มี")}
            </li>
          );
        })}
      </ul>
      <p
        className={`mt-2.5 rounded-[11px] border px-3.5 py-2.5 text-[12.5px] ${
          missing.length
            ? "border-[rgba(192,18,31,.2)] bg-[var(--destructive-soft)] text-destructive"
            : "border-border bg-card text-muted-foreground"
        }`}
      >
        {missing.length ? `ยังขาดเอกสารที่ต้องเก็บ ${missing.length} รายการ` : "เอกสารที่ต้องเก็บครบแล้ว"}
      </p>
    </>
  );
}

/** เรียงใหม่สุดขึ้นก่อน (BR-03) เพราะสิ่งที่ถามบ่อยที่สุดคือความเปลี่ยนแปลงล่าสุด */
function History({ emp }: { emp: Employee }) {
  const rows = [...emp.history].sort((a, b) => b.at.localeCompare(a.at));
  return (
    <div className="scroll-stable overflow-x-auto">
      <table className="data-table min-w-[420px] text-[12.5px]">
        <thead>
          <tr>
            <th style={{ width: 120 }}>วันที่มีผล</th>
            <th style={{ width: 120 }}>ตำแหน่ง</th>
            <th className="r" style={{ width: 110 }}>
              เงินเดือน
            </th>
            <th>หมายเหตุ</th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && (
            <tr>
              <td colSpan={4} className="py-8 text-center text-muted-foreground">
                ยังไม่มีประวัติการปรับเงินเดือน
              </td>
            </tr>
          )}
          {rows.map((r) => (
            <tr key={`${r.at}-${r.salary}-${r.note}`}>
              <td className="num muted">{thaiDate(r.at)}</td>
              <td>{hrPos(r.pos).label}</td>
              <td className="r num font-semibold">{baht(r.salary)}</td>
              <td className="muted">{r.note}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/*
 * สิทธิ์วันลาเฉพาะคน (ผู้ใช้สั่ง 8 ต.ค. 2569)
 * เว้นว่าง = ใช้จำนวนวันกลางที่ตั้งไว้ในตั้งค่าระบบ · กรอกตัวเลข = ใช้ของคนนี้แทน
 * ตั้งไว้แล้วค่ากลางเปลี่ยนทีหลังก็ไม่กระทบคนที่ตกลงกันไว้ต่างหาก
 */
function LeaveQuotaTab({ emp }: { emp: Employee }) {
  const types = leaveTypes();
  const [draft, setDraft] = useState<Record<string, string>>(() =>
    Object.fromEntries(types.map((t) => [t, emp.leaveDays?.[t] != null ? String(emp.leaveDays[t]) : ""])),
  );
  const [saved, setSaved] = useState("");
  const period = currentPeriod();
  const dirty = types.some(
    (t) => (draft[t] ?? "") !== (emp.leaveDays?.[t] != null ? String(emp.leaveDays[t]) : ""),
  );

  function save() {
    const out: Record<string, number> = {};
    for (const t of types) {
      const v = (draft[t] ?? "").trim();
      if (v === "") continue;
      const n = Number(v);
      if (Number.isFinite(n) && n >= 0) out[t] = n;
    }
    /* รอฐานข้อมูลตอบก่อน ไม่ขึ้นว่าบันทึกแล้วทั้งที่อาจไม่ผ่าน */
    void setEmpLeaveDays(emp.id, out).then((res) => {
      if (!res.ok) return setSaved(`บันทึกไม่สำเร็จ · ${res.message}`);
      logChange("การลา", `สิทธิ์วันลาเฉพาะคน ${emp.name}: ${Object.entries(out).map(([k, v]) => `${k} ${v} วัน`).join(" · ") || "กลับไปใช้ค่ากลาง"}`);
      setSaved("บันทึกสิทธิ์วันลาของคนนี้แล้ว");
    });
  }

  return (
    <Sect title="สิทธิ์วันลาเฉพาะคนนี้">
      <p className="mb-3 text-[12.5px] leading-relaxed text-muted-foreground">
        เว้นว่างไว้ = ใช้จำนวนวันกลางที่ตั้งไว้ในตั้งค่าระบบ · กรอกตัวเลขเมื่อคนนี้ตกลงกันไว้ต่างจากคนอื่น
      </p>
      {saved && (
        <p role="status" className="mb-3 rounded-[10px] bg-[var(--success-soft)] px-3 py-2 text-[12.5px] text-[var(--success)]">
          {saved}
        </p>
      )}
      <div className="flex flex-col gap-2.5">
        {types.map((t) => {
          /*
           * ตัวเลขที่ขึ้นจาง ๆ ต้องเป็นสิทธิ์ของ "คนที่เปิดดู" (รายงานปัญหา HRM-P17)
           * ของเดิมไม่ส่งรหัสพนักงาน จึงคิดจากอายุงานของฝ่ายบุคคลที่ล็อกอินอยู่
           * ลาพักร้อนเลยขึ้น 8 ทั้งที่ค่ากลางคือ 6 และคนที่ยังไม่ผ่านทดลองงานยังไม่มีสิทธิ์
           */
          const base = entitlementDays(t, period, undefined, emp.id);
          return (
            <label key={t} className="flex flex-wrap items-center gap-2.5 text-[13.5px]">
              <span className="min-w-[128px] flex-1 font-medium">{t}</span>
              <input
                value={draft[t] ?? ""}
                inputMode="numeric"
                placeholder={`ถ้าเว้นว่าง ${base}`}
                onChange={(e) => {
                  const v = e.target.value.replace(/[^0-9.]/g, "");
                  setDraft((d) => ({ ...d, [t]: v }));
                  setSaved("");
                }}
                className="field-control num h-10 w-[120px] text-right"
                aria-label={`สิทธิ์${t}ของ${emp.name} (วัน)`}
              />
              <span className="w-8 text-[12.5px] text-muted-foreground">วัน</span>
            </label>
          );
        })}
      </div>
      <div className="mt-3.5 flex items-center gap-2.5">
        <button type="button" className="btn solid btn-solid" disabled={!dirty} onClick={save}>
          บันทึกสิทธิ์วันลา
        </button>
        <button
          type="button"
          className="btn glass-thin"
          onClick={() => {
            setDraft(Object.fromEntries(types.map((t) => [t, ""])));
            setSaved("");
          }}
        >
          ใช้ค่ากลางทุกประเภท
        </button>
      </div>

      <PastLeave emp={emp} types={types} />
    </Sect>
  );
}

/*
 * ยกวันลาที่ใช้ไปแล้วจากระบบเดิมเข้ามา
 *
 * สิทธิ์คงเหลือในระบบคิดจาก "ใบลาที่อนุมัติแล้ว" ที่มีอยู่จริง ถ้าไม่ใส่ของเก่าเข้ามา
 * ระบบจะคิดว่าทุกคนยังมีสิทธิ์เต็ม แล้วอนุมัติเกินสิทธิ์โดยไม่มีใครรู้
 * ใบที่บันทึกทางนี้เป็น "อนุมัติแล้ว" ตั้งแต่ต้น เพราะมันเกิดขึ้นจริงไปแล้ว
 */
export function PastLeave({ emp, types }: { emp: Employee; types: string[] }) {
  const [type, setType] = useState(types[0] ?? "");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [days, setDays] = useState("");
  const [why, setWhy] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  /* ไม่ใส่วันที่สิ้นสุด = ลาวันเดียว ตามที่ป้ายช่องบอกไว้ (รายงานปัญหา HRM-P19)
     ของเดิมบังคับให้ใส่ ปุ่มบันทึกจึงกดไม่ได้ทั้งที่ป้ายบอกว่าเว้นว่างได้ */
  const ready = Boolean(type && from && Number(days) > 0 && why.trim());

  async function add() {
    const uuid = empUuid(emp.id);
    if (!uuid) return setMsg({ ok: false, text: "ไม่พบพนักงานคนนี้ในฐานข้อมูล" });
    setBusy(true);
    const res = await recordPastLeave({
      employeeId: uuid,
      type,
      from,
      to: to || from,
      days: Number(days),
      why: why.trim(),
    });
    setBusy(false);
    if (!res.ok) return setMsg({ ok: false, text: say(res.reason) });
    logChange("การลา", `ยกวันลาเดิมของ ${emp.name}: ${type} ${days} วัน (${thaiDate(from)}) — ${why.trim()}`);
    refreshLeave();
    setFrom("");
    setTo("");
    setDays("");
    setWhy("");
    setMsg({ ok: true, text: `บันทึกแล้ว เลขที่ ${res.no} — สิทธิ์คงเหลือของคนนี้ลดลงตามจริง` });
  }

  return (
    <div className="mt-5 border-t border-border pt-4">
      <h4 className="text-[13px] font-bold">ยกวันลาที่ใช้ไปแล้วจากระบบเดิม</h4>
      <p className="mt-1 mb-3 text-[12.5px] leading-relaxed text-muted-foreground">
        ใส่เฉพาะวันลาของปีนี้ที่อนุมัติไปแล้วก่อนเริ่มใช้ระบบ · ใบที่บันทึกจะนับเป็นลาที่อนุมัติแล้วทันที
        และหักสิทธิ์คงเหลือของคนนี้
      </p>

      {msg && (
        <p
          role="status"
          className="mb-3 rounded-[10px] px-3 py-2 text-[12.5px]"
          style={
            msg.ok
              ? { background: "var(--success-soft)", color: "var(--success)" }
              : { background: "var(--destructive-soft)", color: "var(--destructive)" }
          }
        >
          {msg.text}
        </p>
      )}

      <div className="grid gap-2.5 sm:grid-cols-2">
        <label className="text-[12.5px]">
          <span className="block text-muted-foreground">ประเภทการลา</span>
          <select
            value={type}
            onChange={(e) => setType(e.target.value)}
            aria-label="ประเภทวันลาที่ยกมา"
            className="field-control mt-1 h-10 w-full"
          >
            {types.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </label>
        <label className="text-[12.5px]">
          <span className="block text-muted-foreground">จำนวนวันที่ใช้ไป</span>
          <input
            value={days}
            inputMode="decimal"
            aria-label="จำนวนวันที่ใช้ไป"
            onChange={(e) => setDays(e.target.value.replace(/[^0-9.]/g, ""))}
            className="field-control num mt-1 h-10 w-full text-right"
          />
        </label>
        <label className="text-[12.5px]">
          <span className="block text-muted-foreground">วันที่เริ่มลา</span>
          <input
            type="date"
            value={from}
            aria-label="วันที่เริ่มลาที่ยกมา"
            onChange={(e) => setFrom(e.target.value)}
            className="field-control num mt-1 h-10 w-full"
          />
        </label>
        <label className="text-[12.5px]">
          <span className="block text-muted-foreground">วันที่สิ้นสุด (ไม่ใส่ = วันเดียว)</span>
          <input
            type="date"
            value={to}
            aria-label="วันที่สิ้นสุดที่ยกมา"
            onChange={(e) => setTo(e.target.value)}
            className="field-control num mt-1 h-10 w-full"
          />
        </label>
      </div>
      <label className="mt-2.5 block text-[12.5px]">
        <span className="block text-muted-foreground">เหตุผล / อ้างอิงใบเดิม</span>
        <input
          value={why}
          aria-label="เหตุผลของวันลาที่ยกมา"
          placeholder="เช่น ยกจากแฟ้มใบลากระดาษ เล่มที่ 2/2569"
          onChange={(e) => setWhy(e.target.value)}
          className="field-control mt-1 h-10 w-full"
        />
      </label>

      <button
        type="button"
        className="btn solid btn-solid mt-3 disabled:opacity-45"
        disabled={!ready || busy}
        onClick={() => void add()}
      >
        {busy ? "กำลังบันทึก…" : "บันทึกวันลาที่ใช้ไปแล้ว"}
      </button>
    </div>
  );
}

/*
 * เหตุที่ฐานข้อมูลไม่รับ — แปลให้อ่านรู้เรื่อง
 *
 * รหัสที่ไม่มีคำแปลที่นี่ ไปหาต่อในคำแปลกลางของใบลา แล้วค่อยถอยไปข้อความรวม
 * ของเดิมโชว์รหัสดิบอย่าง "no_workday" ให้ฝ่ายบุคคลอ่านเอง (รายงานปัญหา HRM-P20)
 */
function say(reason: string) {
  return (
    SAY[reason] ??
    LEAVE_REASON[reason] ??
    `บันทึกไม่สำเร็จ — ระบบไม่รับรายการนี้ (${reason})`
  );
}

const SAY: Record<string, string> = {
  not_hr: "ต้องเป็นฝ่ายบุคคลจึงบันทึกได้",
  need_reason: "ต้องระบุเหตุผล",
  bad_range: "วันสิ้นสุดต้องไม่อยู่ก่อนวันเริ่ม",
  bad_days: "จำนวนวันต้องมากกว่า 0",
  bad_type: "ประเภทการลานี้ปิดใช้งานอยู่",
  period_closed: "วันที่นี้อยู่ในรอบเงินเดือนที่ปิดแล้ว แก้ย้อนหลังไม่ได้",
  leave_overlap: "ช่วงวันนี้ซ้อนกับใบลาที่มีอยู่แล้ว",
  own_record: "บันทึกลาให้ตัวเองไม่ได้ — ให้ผู้บริหารทำแทน",
};
