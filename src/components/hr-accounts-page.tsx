"use client";

/*
 * จัดการบัญชีผู้ใช้ของพนักงาน (ตามต้นแบบ dose-erp-maz/hr-accounts.html)
 *
 * ฝ่ายบุคคลเป็นคนสร้างบัญชีให้พนักงาน เพราะบริษัทไม่มีอีเมลพนักงาน
 * ชื่อผู้ใช้ระบบเสนอให้จากชื่อจริง แก้ได้ก่อนสร้าง และห้ามซ้ำกับคนอื่น
 *
 * รหัสที่ให้ไปเป็นรหัสชั่วคราว เข้าระบบครั้งแรกต้องตั้งรหัสใหม่เอง
 * ต่อจริงแล้ว — สร้าง/ระงับ/รีเซ็ตผ่าน /api/accounts/* ซึ่งตรวจสิทธิ์ที่ฐานข้อมูลก่อนทุกครั้ง
 *    ระบบไม่เก็บรหัสผ่านไว้ที่ไหน รหัสชั่วคราวแสดงครั้งเดียวให้ฝ่ายบุคคลส่งต่อ
 */

import { ConfirmDialog } from "./confirm-dialog";
import { HrUnlockPanel } from "./hr-unlock-panel";
import { useMemo, useState } from "react";
import { thaiDate, todayIso } from "@/lib/format";
import {
  HR_ACC_STATUS,
  HR_EMPTYPE,
  HR_MAX_ROLES,
  accountRoles,
  hrPos,
  posOf,
  type EmpAccount,
  type Employee,
} from "@/lib/hr-data";
import { createAccount, resetAccount, setAccountRoles, setAccountStatus, useHr } from "@/lib/hr-store";
import { rolesOfEmployee, suggestUserOf } from "@/lib/hr-data";
import { ROLES, roleLabel, type Role } from "@/lib/role";
import { Sheet } from "./lead-dialogs";
import { Field, Input, Select } from "./ui";
import { SearchBox } from "./sales-ui";
import { PhoneCard, PhoneList } from "./acchr-phone";

/* พนักงานหนึ่งคนมีบัญชีหนึ่งบัญชีเสมอ สร้างพร้อมข้อมูลพนักงาน (ต้นแบบ 6 ต.ค. 2569)
   แต่ถ้าตอนเพิ่มคนสร้างบัญชีไม่สำเร็จ คนนั้นจะค้างอยู่โดยไม่มีบัญชี และไม่มีทางได้บัญชีอีกเลย
   หน้านี้จึงมีสถานะ "ยังไม่มีบัญชี" กับปุ่มสร้างบัญชีย้อนหลังไว้ด้วย (รายงานปัญหา APV-P03) */
type Filter = "all" | "active" | "suspended" | "none";

const FILTER_LABEL: Record<Filter, string> = {
  all: "ทั้งหมด",
  active: "ใช้งานอยู่",
  suspended: "ถูกระงับ",
  none: "ยังไม่มีบัญชี",
};

/** รหัสชั่วคราว — ตัดตัวอักษรที่อ่านสลับกันง่าย (O 0 I l 1) ออก จะได้อ่านทางโทรศัพท์ได้ */
function tempPass() {
  const up = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const low = "abcdefghijkmnpqrstuvwxyz";
  const num = "23456789";
  const sym = "#@!";
  const pick = (s: string) => s.charAt(Math.floor(Math.random() * s.length));
  /* ยาว 10 ตัว — ฝั่งเซิร์ฟเวอร์ไม่รับรหัสสั้นกว่า 8 ตัว (createAccount ใน supabase/accounts.ts) */
  return (
    pick(up) + pick(low) + pick(low) + pick(low) + pick(low) +
    pick(num) + pick(num) + pick(num) + pick(sym) + pick(low)
  );
}

export function HrAccountsPage() {
  /* กล่องกำหนดบทบาทของบัญชี — เดิมอยู่หน้าบทบาทและสิทธิ์ที่ยุบทิ้งไปแล้ว (29 ก.ย. 2569) */
  const [roling, setRoling] = useState<string | null>(null);
  const hr = useHr();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  /** บัญชีที่กำลังตั้งรหัสใหม่ */
  const [editing, setEditing] = useState<{ id: string; reset: boolean } | null>(null);
  /* ระงับบัญชีแล้วคนนั้นเข้าระบบไม่ได้ทันที — ต้องถามก่อน กดพลาดแล้วเพื่อนร่วมงานทำงานไม่ได้
     (พบตอนทดสอบแบบสวมบทบาท 7 ต.ค. 2569) · คืนสิทธิ์ไม่ต้องถาม เพราะเป็นการเปิดให้ใช้งาน */
  const [suspending, setSuspending] = useState<Employee | null>(null);
  /** พนักงานที่กำลังสร้างบัญชีย้อนหลังให้ (APV-P03) */
  const [creating, setCreating] = useState<string | null>(null);
  /* เหตุที่ทำไม่สำเร็จ — ปุ่มคืนสิทธิ์/ระงับไม่มีกล่องของตัวเอง จึงบอกไว้ที่หัวหน้าจอ */
  const [failed, setFailed] = useState("");
  const act = (job: Promise<{ ok: boolean; message?: string }>) =>
    void job.then((r) => setFailed(r.ok ? "" : r.message ?? "ทำรายการไม่สำเร็จ"));

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return hr.emp.filter((e) => {
      /* พ้นสภาพแล้วแต่บัญชียังเปิดอยู่ ต้องเห็นเพื่อกดระงับได้ (รายงานปัญหา HRM-P01)
         พ้นสภาพและระงับบัญชีแล้วไม่ต้องอยู่ในรายการนี้ */
      if (e.status !== "active" && e.account?.status !== "active") return false;
      /* คนที่ยังไม่มีบัญชีต้องเห็นด้วย ไม่งั้นสร้างบัญชีให้ย้อนหลังไม่ได้ (APV-P03) */
      if (!e.account) {
        if (filter !== "all" && filter !== "none") return false;
      } else {
        if (filter === "none") return false;
        if (filter !== "all" && e.account.status !== filter) return false;
      }
      if (q && !`${e.name} ${e.account?.user ?? ""}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [hr.emp, query, filter]);

  const target = editing ? hr.emp.find((e) => e.id === editing.id) : undefined;

  return (
    <div className="space-y-4">
      <div className="bar">
        {/* มุมซ้ายเดิมว่างเปล่า — ใส่หัวเรื่องกับจำนวนคนที่กำลังแสดง (เจ้าของสั่ง 6 ต.ค. 2569) */}
        <div className="max-md:hidden">
          <h1 className="text-[19px] leading-tight font-bold">จัดการบัญชีผู้ใช้</h1>
          <p className="num mt-1 text-[13px] text-muted-foreground">{rows.length} คน</p>
        </div>
        <div className="tools w-full flex-wrap items-end sm:w-auto">
          <Field label="ค้นหา" className="max-sm:w-full">
            <SearchBox value={query} onChange={setQuery} placeholder="ชื่อ หรือชื่อผู้ใช้" />
          </Field>
          <Field label="บัญชี" className="max-sm:w-full">
            <Select
              value={filter}
              onChange={(e) => setFilter(e.target.value as Filter)}
              aria-label="กรองตามสถานะบัญชี"
              className="w-auto min-w-[150px] max-sm:w-full"
            >
              {(Object.keys(FILTER_LABEL) as Filter[]).map((f) => (
                <option key={f} value={f}>
                  {FILTER_LABEL[f]}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      </div>

      {failed && (
        <p
          role="alert"
          className="rounded-[11px] border border-[rgba(192,18,31,.2)] bg-[var(--destructive-soft)] px-4 py-3 text-[13px] text-destructive"
        >
          ทำรายการไม่สำเร็จ · {failed}
        </p>
      )}

      {/* บัญชีที่ติดด่านเดารหัส — โผล่เฉพาะเมื่อมีคนติดอยู่จริง (R4-04) */}
      <HrUnlockPanel />

      <section className="panel glass flex flex-col">
        <div className="scroll-stable min-h-0 flex-1 overflow-auto max-sm:hidden">
          <table className="data-table cards-sm min-w-[1000px]">
            <thead>
              <tr>
                <th>พนักงาน</th>
                <th style={{ width: 150 }}>ชื่อผู้ใช้</th>
                <th style={{ width: 160 }}>เมนูที่ใช้ได้</th>
                <th style={{ width: 120 }}>สถานะบัญชี</th>
                <th style={{ width: 120 }}>สร้างเมื่อ</th>
                <th style={{ width: 320 }} aria-label="จัดการ" />
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-muted-foreground">
                    ไม่พบรายการ
                  </td>
                </tr>
              ) : (
                rows.map((e) => (
                  <AccountRow
                    key={e.id}
                    emp={e}
                    onReset={() => setEditing({ id: e.id, reset: true })}
                    onRoles={() => setRoling(e.id)}
                    onToggle={() => {
                      if (e.account?.status === "active") return setSuspending(e);
                      act(setAccountStatus(e.id, "active"));
                    }}
                    onCreate={() => setCreating(e.id)}
                  />
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* มือถือ: การ์ดย่อคนละใบ ปุ่มจัดการบัญชีเต็มความกว้างการ์ด */}
        <PhoneList empty={rows.length === 0 ? "ไม่พบรายการ" : undefined}>
          {rows.map((e) => {
            const a = e.account;
            const st = a ? HR_ACC_STATUS[a.status] : null;
            return (
              <PhoneCard
                key={e.id}
                title={e.name}
                sub={e.pos ? hrPos(e.pos).label : "ยังไม่ได้กรอกข้อมูล"}
                badge={
                  st ? (
                    <span className={`tag ${st.cls}`}>
                      <i />
                      {st.label}
                    </span>
                  ) : (
                    <span className="tag">
                      <i />
                      ยังไม่มีบัญชี
                    </span>
                  )
                }
                stats={
                  a
                    ? [
                        { label: "ชื่อผู้ใช้", value: a.user },
                        { label: "สร้างเมื่อ", value: thaiDate(a.createdAt) },
                      ]
                    : undefined
                }
                actions={
                  !a ? (
                    <button
                      type="button"
                      className="btn solid btn-solid"
                      onClick={() => setCreating(e.id)}
                    >
                      สร้างบัญชี
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="btn glass-thin"
                        onClick={() => setRoling(e.id)}
                      >
                        เมนูที่ใช้ได้
                      </button>
                      <button
                        type="button"
                        className="btn glass-thin"
                        onClick={() => setEditing({ id: e.id, reset: true })}
                      >
                        รีเซ็ตรหัสผ่าน
                      </button>
                      <button
                        type="button"
                        className="btn glass-thin"
                        onClick={() => {
                          if (a.status === "active") return setSuspending(e);
                          act(setAccountStatus(e.id, "active"));
                        }}
                      >
                        {a.status === "active" ? "ระงับบัญชี" : "คืนสิทธิ์"}
                      </button>
                    </>
                  )
                }
              />
            );
          })}
        </PhoneList>
      </section>

      {target && editing && (
        <AccountDialog key={target.id} emp={target} onClose={() => setEditing(null)} />
      )}

      {creating && hr.emp.find((e) => e.id === creating) && (
        <NewAccountDialog
          key={creating}
          emp={hr.emp.find((e) => e.id === creating)!}
          taken={hr.emp.filter((e) => e.account).map((e) => e.account!.user)}
          onClose={() => setCreating(null)}
        />
      )}

      {roling && hr.emp.find((e) => e.id === roling)?.account && (
        <RolesDialog emp={hr.emp.find((e) => e.id === roling)!} onClose={() => setRoling(null)} />
      )}

      <ConfirmDialog
        open={suspending !== null}
        tone="destructive"
        title="ระงับบัญชีนี้"
        description={suspending ? `${suspending.name} จะเข้าระบบไม่ได้ทันที` : ""}
        detail="งานที่ทำค้างไว้ยังอยู่ครบ · คืนสิทธิ์ให้ใหม่ได้ทุกเมื่อจากหน้านี้"
        confirmLabel="ระงับบัญชี"
        onConfirm={() => {
          if (suspending) act(setAccountStatus(suspending.id, "suspended"));
          setSuspending(null);
        }}
        onCancel={() => setSuspending(null)}
      />

    </div>
  );
}

function AccountRow({
  emp,
  onReset,
  onRoles,
  onToggle,
  onCreate,
}: {
  emp: Employee;
  onReset: () => void;
  onRoles: () => void;
  onToggle: () => void;
  onCreate: () => void;
}) {
  const a = emp.account;
  const st = a ? HR_ACC_STATUS[a.status] : null;
  return (
    /* กดตรงไหนของแถวก็ได้เพื่อเปิด "เมนูที่ใช้ได้" ตามต้นแบบ (เจ้าของสั่ง 6 ต.ค. 2569)
       กดปุ่มในแถวให้ทำงานของปุ่มเอง จึงเช็กก่อนว่าคลิกโดนปุ่มหรือเปล่า */
    <tr
      tabIndex={0}
      className="cursor-pointer"
      onClick={(ev) => {
        if ((ev.target as HTMLElement).closest("button,a,input,select,textarea,label")) return;
        onRoles();
      }}
      onKeyDown={(ev) => {
        if (ev.target !== ev.currentTarget) return;
        if (ev.key !== "Enter" && ev.key !== " ") return;
        ev.preventDefault();
        onRoles();
      }}
    >
      <td data-label="พนักงาน">
        <b className="block text-[13.5px] font-semibold">
          {emp.name}
          {/* พ้นสภาพแล้วแต่บัญชียังเปิด — ต้องสะดุดตา ฝ่ายบุคคลจะได้กดระงับ (HRM-P01) */}
          {emp.status !== "active" && (
            <span className="tag t-late ml-2 align-middle">
              <i />
              พ้นสภาพแล้ว · บัญชียังเปิดอยู่
            </span>
          )}
        </b>
        {/* ใต้ชื่อบอกตำแหน่งอย่างเดียวตามต้นแบบ — ประเภทการจ้างดูที่หน้าข้อมูลพนักงาน */}
        <span className="why">
          {emp.pos ? posOf(emp).map((v) => hrPos(v).label).join(" · ") : "ยังไม่ได้กรอกข้อมูล"}
        </span>
      </td>
      <td data-label="ชื่อผู้ใช้" className="font-mono text-[13px]">
        {a?.user ?? "—"}
      </td>
      <td data-label="เมนูที่ใช้ได้">
        {a ? (
          accountRoles(a).length ? (
            <span className="block">
              {accountRoles(a).map((r) => (
                <em key={r} className="block leading-[1.6] whitespace-nowrap not-italic">
                  {roleLabel(r)}
                </em>
              ))}
            </span>
          ) : (
            <span className="muted">ยังไม่ได้กำหนด</span>
          )
        ) : (
          <span className="muted">—</span>
        )}
      </td>
      <td data-label="สถานะบัญชี">
        {st ? (
          <span className={`tag ${st.cls}`}>
            <i />
            {st.label}
          </span>
        ) : (
          <span className="muted">ยังไม่มีบัญชี</span>
        )}
      </td>
      <td data-label="สร้างเมื่อ" className="num muted">
        {a ? thaiDate(a.createdAt) : "—"}
      </td>
      <td data-label="จัดการ">
        {a ? (
          <span className="flex flex-wrap justify-end gap-2">
            <button type="button" className="btn glass-thin btn-mini" onClick={onRoles}>
              เมนูที่ใช้ได้
            </button>
            <button type="button" className="btn glass-thin btn-mini" onClick={onReset}>
              รีเซ็ตรหัสผ่าน
            </button>
            <button type="button" className="btn glass-thin btn-mini" onClick={onToggle}>
              {a.status === "active" ? "ระงับบัญชี" : "คืนสิทธิ์"}
            </button>
          </span>
        ) : (
          <span className="flex flex-wrap justify-end gap-2">
            <button type="button" className="btn solid btn-solid btn-mini" onClick={onCreate}>
              สร้างบัญชี
            </button>
          </span>
        )}
      </td>
    </tr>
  );
}

/** ตั้งรหัสใหม่ให้บัญชีเดิม — บัญชีสร้างพร้อมพนักงานแล้ว จึงไม่มีการสร้างใหม่ที่นี่ */
function AccountDialog({ emp, onClose }: { emp: Employee; onClose: () => void }) {
  const user = emp.account?.user ?? "";
  const [pass, setPass] = useState(tempPass);
  /* เมนูที่ใช้ได้แก้ที่ปุ่ม "เมนูที่ใช้ได้" — ตั้งรหัสใหม่ไม่แตะของเดิม */
  const roles = accountRoles(emp.account);
  const [warn, setWarn] = useState("");

  function save() {
    /* รหัสชั่วคราวต้องถูกตั้งที่ระบบยืนยันตัวตนจริง ไม่ใช่แค่โชว์บนหน้าจอ */
    void resetAccount(emp.id, user.trim(), roles, pass).then((res) => {
      if (!res.ok) return setWarn(res.message);
      onClose();
    });
  }

  return (
    <Sheet
      title="รีเซ็ตรหัสผ่าน"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn glass-thin" onClick={onClose}>
            ยกเลิก
          </button>
          <button type="button" className="btn solid btn-solid" onClick={save}>
            ตั้งรหัสใหม่
          </button>
        </>
      }
    >
      <Field label="พนักงาน">
        <p className="text-[14px] font-semibold">
          {emp.name}
          <span className="ml-2 text-[12.5px] font-normal text-muted-foreground">
            {posOf(emp).map((v) => hrPos(v).label).join(" · ")} · {HR_EMPTYPE[emp.type].label}
          </span>
        </p>
        {/* บอกไปเลยว่าบัญชีนี้จะได้เมนูของตำแหน่งไหน จะได้ไม่ต้องเดาตอนสร้าง */}
        <p className="mt-1 text-[12.5px] text-muted-foreground">
          ได้เมนู {roles.map(roleLabel).join(" + ") || "—"}
        </p>
      </Field>

      <div className="mt-4 grid gap-3.5 sm:grid-cols-2">
        {/* ชื่อผู้ใช้แก้ที่นี่ไม่ได้ — ของเดิมให้พิมพ์ทับได้แต่ระบบส่งไปแค่รหัสใหม่
            ฝ่ายบุคคลจึงเข้าใจผิดว่าเปลี่ยนชื่อผู้ใช้แล้ว (รายงานปัญหา HRM-P22) */}
        <Field label="ชื่อผู้ใช้">
          <p className="num text-[14px] font-semibold">{user || "—"}</p>
          <p className="mt-1 text-[12.5px] text-muted-foreground">
            ข้อนี้ตั้งรหัสใหม่อย่างเดียว เปลี่ยนชื่อผู้ใช้ไม่ได้
          </p>
        </Field>
        <Field label="รหัสผ่านชั่วคราว">
          <span className="flex items-center gap-2">
            <span className="num flex h-9 flex-1 items-center rounded-[10px] border border-border bg-muted/60 px-3 text-[14px] font-bold tracking-wide">
              {pass}
            </span>
            <button
              type="button"
              className="btn glass-thin btn-mini"
              onClick={() => setPass(tempPass())}
            >
              สุ่มใหม่
            </button>
          </span>
        </Field>
      </div>


      {warn && (
        <p className="mt-3 rounded-[11px] border border-[rgba(192,18,31,.2)] bg-[var(--destructive-soft)] px-3.5 py-2.5 text-[12.5px] text-destructive">
          {warn}
        </p>
      )}
    </Sheet>
  );
}

/**
 * สร้างบัญชีย้อนหลังให้พนักงานที่ยังไม่มีบัญชี (รายงานปัญหา APV-P03)
 * ปกติบัญชีสร้างพร้อมพนักงาน แต่ถ้าตอนนั้นสร้างไม่สำเร็จ ต้องมีทางสร้างให้ทีหลัง
 */
function NewAccountDialog({
  emp,
  taken,
  onClose,
}: {
  emp: Employee;
  taken: string[];
  onClose: () => void;
}) {
  const roles = rolesOfEmployee({ pos: emp.pos, posMore: emp.posMore, type: emp.type });
  const [user, setUser] = useState(() =>
    suggestUserOf({ name: emp.name, firstEn: emp.firstEn, lastEn: emp.lastEn }, taken),
  );
  const [pass, setPass] = useState(tempPass);
  const [warn, setWarn] = useState("");
  const [busy, setBusy] = useState(false);

  function save() {
    const u = user.trim();
    /* กติกาเดียวกับฝั่งเซิร์ฟเวอร์ (createAccount ใน supabase/accounts.ts) */
    if (u.length < 4) return setWarn("ชื่อผู้ใช้ต้องยาวอย่างน้อย 4 ตัวอักษร");
    if (/[\s@]/.test(u)) return setWarn("ชื่อผู้ใช้ต้องไม่มีเว้นวรรคและเครื่องหมาย @");
    if (u.length > 40) return setWarn("ชื่อผู้ใช้ยาวเกิน 40 ตัวอักษร");
    if (taken.includes(u)) return setWarn("ชื่อผู้ใช้นี้มีคนใช้แล้ว");
    if (!roles.length) return setWarn("ตำแหน่งนี้ยังไม่ได้กำหนดเมนู — แก้ตำแหน่งที่หน้าข้อมูลพนักงานก่อน");
    setBusy(true);
    void createAccount(emp.id, u, todayIso(), roles, pass).then((res) => {
      setBusy(false);
      if (!res.ok) return setWarn(res.message);
      onClose();
    });
  }

  return (
    <Sheet
      title="สร้างบัญชีเข้าระบบ"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn glass-thin" onClick={onClose}>
            ยกเลิก
          </button>
          <button type="button" className="btn solid btn-solid" onClick={save} disabled={busy}>
            {busy ? "กำลังสร้าง…" : "สร้างบัญชี"}
          </button>
        </>
      }
    >
      <Field label="พนักงาน">
        <p className="text-[14px] font-semibold">
          {emp.name}
          <span className="ml-2 text-[12.5px] font-normal text-muted-foreground">
            {posOf(emp).map((v) => hrPos(v).label).join(" · ")} · {HR_EMPTYPE[emp.type].label}
          </span>
        </p>
        <p className="mt-1 text-[12.5px] text-muted-foreground">
          ได้เมนู {roles.map(roleLabel).join(" + ") || "—"}
        </p>
      </Field>

      <div className="mt-4 grid gap-3.5 sm:grid-cols-2">
        <Field label="ชื่อผู้ใช้" required>
          <Input
            value={user}
            onChange={(e) => setUser(e.target.value)}
            aria-label="ชื่อผู้ใช้"
            autoCapitalize="none"
            spellCheck={false}
          />
          <p className="mt-1 text-[12.5px] text-muted-foreground">
            ห้ามเว้นวรรคและเครื่องหมาย @ · ห้ามซ้ำกับคนอื่น
          </p>
        </Field>
        <Field label="รหัสผ่านชั่วคราว">
          <span className="flex items-center gap-2">
            <span className="num flex h-9 flex-1 items-center rounded-[10px] border border-border bg-muted/60 px-3 text-[14px] font-bold tracking-wide">
              {pass}
            </span>
            <button
              type="button"
              className="btn glass-thin btn-mini"
              onClick={() => setPass(tempPass())}
            >
              สุ่มใหม่
            </button>
          </span>
          <p className="mt-1 text-[12.5px] text-muted-foreground">
            จดไว้ส่งต่อให้พนักงาน · เข้าระบบครั้งแรกต้องตั้งรหัสใหม่เอง
          </p>
        </Field>
      </div>

      {warn && (
        <p className="mt-3 rounded-[11px] border border-[rgba(192,18,31,.2)] bg-[var(--destructive-soft)] px-3.5 py-2.5 text-[12.5px] text-destructive">
          {warn}
        </p>
      )}
    </Sheet>
  );
}

export type { EmpAccount };

/*
 * บทบาทของบัญชีผู้ใช้ — จอนี้ให้เลือก "บทบาท" อย่างเดียว (เจ้าของสั่ง 1 ต.ค. 2569)
 * บทบาทคือเมนูที่บัญชีนี้เปิดได้ ส่วนตำแหน่งงานแก้ที่หน้าข้อมูลพนักงาน
 * บัญชีใหม่ระบบตั้งบทบาทให้ตามตำแหน่งอยู่แล้ว จอนี้ไว้แก้เป็นรายคน
 */
function RolesDialog({ emp, onClose }: { emp: Employee; onClose: () => void }) {
  /* เมนูที่มาจากตำแหน่ง ติ๊กไว้และล็อก เอาออกไม่ได้ (ต้นแบบ hr-accounts 6 ต.ค. 2569)
     เปลี่ยนตำแหน่งเมื่อไหร่ เมนูชุดนี้เปลี่ยนตามเอง ที่เพิ่มเองคือสิทธิ์เพิ่มเติม */
  const own = rolesOfEmployee(emp);
  /* บทบาทที่มาจากตำแหน่งถือว่าได้เสมอ จึงติ๊กให้ก่อนและรวมกับบทบาทที่บัญชีมีอยู่
     ก่อนหน้านี้ถ้าบัญชีมีบทบาทเดิมอยู่แล้ว บทบาทของตำแหน่งใหม่จะขึ้นแบบไม่ติ๊กและกดไม่ได้
     (ล็อกเพราะมาจากตำแหน่ง แต่ไม่ได้ติ๊ก) ฝ่ายบุคคลจึงเพิ่มจากจอนี้ไม่ได้ (รายงานปัญหา HRM-P06) */
  const [picked, setPicked] = useState<Role[]>(() =>
    Array.from(new Set<Role>([...own, ...accountRoles(emp.account)])),
  );
  const [warn, setWarn] = useState("");

  function toggle(r: Role) {
    if (own.includes(r)) return;
    /* ควบได้ไม่เกิน HR_MAX_ROLES บทบาท — กันตั้งแต่ตอนติ๊ก ไม่ใช่ปล่อยให้ไปโดนปฏิเสธตอนบันทึก */
    if (!picked.includes(r) && picked.length >= HR_MAX_ROLES) {
      setWarn(`เลือกได้ไม่เกิน ${HR_MAX_ROLES} บทบาท — เอาบทบาทเดิมออกก่อน`);
      return;
    }
    setWarn("");
    setPicked((list) => (list.includes(r) ? list.filter((x) => x !== r) : [...list, r]));
  }

  return (
    <Sheet
      title="เมนูที่ใช้ได้"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn glass-thin" onClick={onClose}>
            ยกเลิก
          </button>
          <button
            type="button"
            className="btn solid btn-solid"
            onClick={() => {
              if (!picked.length) return setWarn("เลือกอย่างน้อยหนึ่งบทบาท");
              void setAccountRoles(emp.id, picked).then((res) => {
                if (!res.ok) return setWarn(res.message);
                onClose();
              });
            }}
          >
            บันทึก
          </button>
        </>
      }
    >
      <Field label="พนักงาน">
        <p className="text-[14px] font-semibold">
          {emp.name}
          <span className="ml-2 text-[12.5px] font-normal text-muted-foreground">{emp.account?.user}</span>
        </p>
      </Field>

      {/* CEO ไม่อยู่ในรายการ — ไม่ใช่บัญชีพนักงานในทะเบียน */}
      <div className="mt-4 grid gap-2">
        {ROLES.filter((r) => r.key !== "ceo").map((r) => {
          const lock = own.includes(r.key);
          return (
            <label
              key={r.key}
              className={`flex items-center gap-2.5 rounded-[12px] border px-3.5 py-2.5 ${
                lock ? "cursor-default" : "cursor-pointer"
              } ${picked.includes(r.key) ? "border-primary bg-primary/5" : "border-border bg-card"}`}
            >
              <input
                type="checkbox"
                checked={picked.includes(r.key)}
                disabled={lock}
                onChange={() => toggle(r.key)}
                className="size-4 accent-[var(--primary)]"
              />
              <span className="min-w-0 text-[13.5px] font-semibold">{r.label}</span>
              {lock && (
                <em className="ml-auto text-[11.5px] font-semibold text-muted-foreground not-italic">
                  มาจากตำแหน่ง
                </em>
              )}
            </label>
          );
        })}
      </div>
      {warn && <p className="mt-3 text-[12.5px] font-semibold text-destructive">{warn}</p>}
    </Sheet>
  );
}
