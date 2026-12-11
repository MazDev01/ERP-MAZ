"use client";

/*
 * ประเภทการลา — สิทธิ์วันลาต่อปีของรอบปีปัจจุบัน (leave-data.ts อ่านผ่าน entitlements() / leaveTypes())
 *
 * ผู้ดูแลระบบเพิ่มประเภทใหม่ได้ (ผู้ใช้สั่ง 18 ก.ย. 2569) — กดปุ่ม "เพิ่มประเภทการลา" เปิดกล่อง
 * ชื่อ + จำนวนวันต่อปี + คำอธิบายสั้น · ประเภทที่เพิ่มเองกดดินสอแก้ได้ทุกช่อง
 * เปลี่ยนชื่อแล้วใบลาที่ยื่นไปแล้วยังเก็บชื่อเดิม (กล่องเตือนให้เห็นก่อนบันทึก)
 * ประเภทตั้งต้นของระบบลบไม่ได้ · ประเภทที่เพิ่มเองลบได้ ใบลาเก่ายังเก็บชื่อเดิมไว้
 * ตั้ง 0 วัน = ไม่มีสิทธิ์ลาประเภทนี้ (ยังเห็นในรายการ แต่ยื่นแล้วจะเตือนว่าเกินสิทธิ์)
 * ฝ่ายบุคคลสรุปประเภทที่เพิ่มเองเป็นกลุ่ม "ลากิจ" (LEAVE_GROUP ใน hr-link.ts)
 *
 * รอบปีขึ้นใหม่เองทุก 1 ม.ค. · ลาพักร้อนที่เหลือยกไปปีถัดไปได้ตามเพดานที่ตั้งที่นี่
 * (ผู้ใช้สั่ง 22 ก.ย. 2569) ค่าเก็บใน rates.vacationCarryMax — 0 = ไม่ยกยอด หมดสิ้นปี
 */

import { useState } from "react";
import { LEAVE_TYPES, currentPeriod, isBuiltinLeave, leaveNote, leaveTypes } from "@/lib/leave-data";
import type { LeaveQuota, RateSettings } from "@/lib/system-settings";
import { thaiDate } from "@/lib/format";
import { AdminHead, Card, Input2, SaveBar, Switch, inputCls, useSectionDraft } from "./admin-ui";
import { useAllLeave } from "@/lib/leave-store";
import { PencilIcon, PlusIcon, TrashIcon } from "./icons";
import { Sheet } from "./lead-dialogs";
import { ConfirmDialog } from "./confirm-dialog";
import { Select } from "./ui";
import { hrPos, type Employee } from "@/lib/hr-data";
import { hrSnapshot, setEmpLeaveDays, useHr } from "@/lib/hr-store";
import { logChange } from "@/lib/admin-log";

/** รายการครบทุกประเภท — ประเภทตั้งต้นที่หายไปจากค่าที่บันทึกไว้เติมให้เป็น 0 วัน */
function withBuiltins(list: LeaveQuota[]): LeaveQuota[] {
  const have = new Set(list.map((q) => q.type));
  return [...list, ...LEAVE_TYPES.filter((t) => !have.has(t)).map((t) => ({ type: t, days: 0 }))];
}

function describe(a: LeaveQuota[], b: LeaveQuota[]) {
  const out: string[] = [];
  for (const q of b) {
    const was = a.find((x) => x.type === q.type);
    if (!was) out.push(`เพิ่มประเภท ${q.type} ${q.days} วัน`);
    else if (was.days !== q.days) out.push(`${q.type} ${was.days} → ${q.days} วัน`);
  }
  for (const q of a) if (!b.some((x) => x.type === q.type)) out.push(`ลบประเภท ${q.type}`);
  return out;
}

/* ตัวเลือกเพดานยกยอด — เลือกจากรายการ หรือ "กำหนดเอง" แล้วพิมพ์จำนวนวัน */
const CARRY_CHOICES = [0, 3, 5, 10];

const MONTHS = ["มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม"];
/* ไม่ให้เลือก 29–31 — บางเดือนไม่มีวันนั้น รอบปีจะเลื่อนไปมา */
const DAYS = Array.from({ length: 28 }, (_, i) => i + 1);
const pad2 = (n: number) => String(n).padStart(2, "0");
const startText = (md: string) => {
  const [m, d] = md.split("-").map(Number);
  return `${d} ${MONTHS[m - 1]}`;
};

function describeCarry(a: RateSettings, b: RateSettings) {
  const txt = (n: number) => (n > 0 ? `ยกได้ไม่เกิน ${n} วัน` : "ไม่ยกยอด");
  const out: string[] = [];
  if (a.leaveYearStart !== b.leaveYearStart)
    out.push(`วันเริ่มรอบปีการลา ${startText(a.leaveYearStart)} → ${startText(b.leaveYearStart)}`);
  if (a.vacationCarryMax !== b.vacationCarryMax)
    out.push(`ยกยอดลาพักร้อนข้ามปี ${txt(a.vacationCarryMax)} → ${txt(b.vacationCarryMax)}`);
  return out;
}

export function AdminLeavePage() {
  const allLeave = useAllLeave();
  /* ยังกดบันทึกเอง — หน้านี้เขียนสิทธิ์วันลารายคนที่เก็บคนละที่ไปพร้อมกัน ต้องเรียงลำดับเอง */
  const d = useSectionDraft("leave", "การลา", describe, () => "", false);
  const c = useSectionDraft("rates", "การลา", describeCarry, () => "", false);
  /*
   * สิทธิ์เฉพาะบุคคลเคยบันทึกทันทีที่ออกจากช่อง ทั้งที่หน้านี้มีแถบบันทึกอยู่แล้ว
   * ผู้ใช้สั่ง 1 ธ.ค. 2569 ให้ทุกหน้าบันทึกทีเดียวทั้งหน้า จึงพักไว้เป็นร่างก่อน
   * รูปแบบ: { รหัสพนักงาน: { ประเภทลา: จำนวนวัน | null } } · null = กลับไปใช้ค่ากลาง
   */
  const [perEmp, setPerEmp] = useState<Record<string, Record<string, number | null>>>({});
  const perEmpDirty = Object.keys(perEmp).length > 0;
  const carry = c.draft.vacationCarryMax;
  const [customCarry, setCustomCarry] = useState(!CARRY_CHOICES.includes(carry));
  const badCarry = !Number.isInteger(carry) || carry < 0 || carry > 365;
  const [from, to] = currentPeriod().split(" - ");
  const list = withBuiltins(d.draft);

  /* กล่องเพิ่ม/แก้ประเภท — null = ปิด · "" = เพิ่มใหม่ · ชื่อประเภท = แก้อันที่เพิ่มไว้ */
  const [editing, setEditing] = useState<string | null>(null);

  function setDaysOf(type: string, value: number) {
    d.setDraft(list.map((q) => (q.type === type ? { ...q, days: value } : q)));
  }

  function saveType(prev: string, next: LeaveQuota) {
    d.setDraft(prev ? list.map((q) => (q.type === prev ? next : q)) : [...list, next]);
    setEditing(null);
  }

  function toggleType(type: string) {
    d.setDraft(list.map((q) => (q.type === type ? { ...q, off: !q.off } : q)));
  }

  /* จำนวนใบลาที่ใช้ประเภทนี้ — ลบไม่ได้ถ้ามีใบอ้างอยู่ (ต้นแบบ HR-12 คอลัมน์การใช้งาน) */
  function usedOf(type: string) {
    /* useAllLeave คืนใบลาแยกตามบทบาท รวมให้เป็นชุดเดียวก่อนนับ */
    const n = Object.values(allLeave).flat().filter((r) => r.type === type).length;
    return n ? `ใบลา ${n}` : "";
  }

  function remove(type: string) {
    d.setDraft(list.filter((q) => q.type !== type));
  }

  const bad = list.some((q) => !Number.isFinite(q.days) || q.days < 0 || q.days > 365)
    ? "จำนวนวันต้องอยู่ระหว่าง 0 ถึง 365"
    : "";

  return (
    <div className="space-y-4">
      <AdminHead
        title="ประเภทการลา"
        desc="สิทธิ์วันลาต่อปีของพนักงานทุกบทบาท — พนักงานเห็นวันคงเหลือจากตัวเลขนี้ และระบบเตือนเมื่อยื่นลาเกินสิทธิ์"
      />

      <section className="glass overflow-hidden rounded-[18px]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3.5 sm:px-5">
          <div>
            <h2 className="text-[14.5px] font-bold">สิทธิ์วันลา</h2>
            <p className="mt-0.5 text-[12.5px] text-muted-foreground">
              รอบปี {thaiDate(from)} – {thaiDate(to)} · ตั้ง 0 วัน = ไม่มีสิทธิ์ลาประเภทนี้
            </p>
          </div>
          <button type="button" className="btn solid btn-solid" onClick={() => setEditing("")}>
            <PlusIcon className="size-4" strokeWidth={2.4} />
            เพิ่มประเภทการลา
          </button>
        </div>

        <div className="px-4 pt-3 pb-4 sm:px-5">
          {/* หัวตารางแบบเดียวกับหน้าข้อมูลหลัก (ต้นแบบ HR-12) */}
          <div className="grid grid-cols-[minmax(0,1fr)_96px_58px_84px] items-center gap-2 border-b border-border pb-2 text-[11.5px] font-bold text-muted-foreground sm:grid-cols-[26px_minmax(0,1fr)_150px_120px_58px_84px]">
            <span className="text-center max-sm:hidden">#</span>
            <span>ชื่อ</span>
            <span className="text-right sm:text-left">สิทธิ์ต่อปี</span>
            <span className="max-sm:hidden">การใช้งาน</span>
            <span className="text-center">เปิดใช้</span>
            <span />
          </div>

          {list.map((q, i) => {
            const was = d.saved.find((x) => x.type === q.type);
            const builtin = isBuiltinLeave(q.type);
            const used = usedOf(q.type);
            return (
              <div
                key={q.type}
                className="grid grid-cols-[minmax(0,1fr)_96px_58px_84px] items-center gap-2 border-b border-border py-2 last:border-b-0 hover:bg-muted/40 sm:grid-cols-[26px_minmax(0,1fr)_150px_120px_58px_84px]"
              >
                <span className="num text-center text-[12px] text-muted-foreground max-sm:hidden">{i + 1}</span>
                <span className="min-w-0">
                  <b className={`block text-[13.5px] ${q.off ? "font-medium text-muted-foreground" : "font-semibold"}`}>
                    {q.type}
                    {q.off && (
                      <em className="ml-1.5 rounded-full bg-muted px-2 py-0.5 text-[11px] font-semibold text-muted-foreground not-italic">
                        ปิดใช้งาน
                      </em>
                    )}
                    {!builtin && !was && (
                      <em className="ml-1.5 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-semibold text-primary not-italic">
                        ใหม่ · ยังไม่บันทึก
                      </em>
                    )}
                  </b>
                  <small className="block text-[11.5px] text-muted-foreground">
                    {q.note ?? leaveNote(q.type)}
                    {q.perYear ? ` · +${q.perYear} วัน/ปีตามอายุงาน` : ""}
                    {q.maxDays ? ` สูงสุด ${q.maxDays} วัน` : ""}
                    {q.fromProbat ? " · เริ่มหลังผ่านทดลองงาน" : ""}
                    {q.pool ? " · ใช้สิทธิ์ก้อนเดียวกับลากิจ/พักร้อน" : ""}
                    {was && q.days !== was.days && ` · เดิม ${was.days} วัน`}
                  </small>
                </span>
                <span className="flex items-center justify-end gap-1.5 sm:justify-start">
                  <input
                    type="number"
                    min={0}
                    max={365}
                    step={0.5}
                    value={q.days}
                    aria-label={`สิทธิ์${q.type} (วันต่อปี)`}
                    onChange={(e) => setDaysOf(q.type, Number(e.target.value))}
                    className="field-control num h-9 w-[78px] text-right text-[13.5px]"
                  />
                  <span className="text-[12px] whitespace-nowrap text-muted-foreground">วัน/ปี</span>
                </span>
                <span className="text-[12px] text-muted-foreground max-sm:hidden">{used || "ยังไม่ถูกใช้"}</span>
                <span className="flex justify-center">
                  <Switch
                    on={!q.off}
                    onToggle={() => toggleType(q.type)}
                    label={`เปิดหรือปิดใช้งาน ${q.type}`}
                  />
                </span>
                <span className="flex justify-end gap-1.5">
                  <button
                    type="button"
                    aria-label={`แก้ไขประเภท ${q.type}`}
                    onClick={() => setEditing(q.type)}
                    className="btn glass-thin btn-mini"
                  >
                    <PencilIcon className="size-4" strokeWidth={1.9} />
                  </button>
                  <button
                    type="button"
                    aria-label={`ลบประเภท ${q.type}`}
                    disabled={builtin || Boolean(used)}
                    title={builtin ? "ประเภทตั้งต้นของระบบลบไม่ได้ — ปิดใช้งานแทน" : used ? `ลบไม่ได้ — ${used}` : undefined}
                    onClick={() => remove(q.type)}
                    className="btn glass-thin btn-mini disabled:opacity-40"
                  >
                    <TrashIcon className="size-4" strokeWidth={1.9} />
                  </button>
                </span>
              </div>
            );
          })}
        </div>
      </section>

      <Card
        title="รอบปีการลา"
        note="รอบปีขึ้นใหม่เองทุกปีในวันที่เลือก · วันลาที่ใช้ไปเริ่มนับใหม่ และได้สิทธิ์เต็มตามที่ตั้งไว้ด้านบน"
      >
        <p className="mb-1.5 text-[12.5px] font-semibold text-muted-foreground">วันเริ่มรอบปีการลา</p>
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-[13px] text-muted-foreground">ทุกวันที่</span>
          <select
            value={Number(c.draft.leaveYearStart.slice(3))}
            onChange={(e) =>
              c.setDraft({ ...c.draft, leaveYearStart: `${c.draft.leaveYearStart.slice(0, 2)}-${pad2(Number(e.target.value))}` })
            }
            className={`${inputCls} max-w-[90px] cursor-pointer`}
            aria-label="วันที่เริ่มรอบ"
          >
            {DAYS.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
          <select
            value={Number(c.draft.leaveYearStart.slice(0, 2))}
            onChange={(e) =>
              c.setDraft({ ...c.draft, leaveYearStart: `${pad2(Number(e.target.value))}-${c.draft.leaveYearStart.slice(3)}` })
            }
            className={`${inputCls} max-w-[180px] cursor-pointer`}
            aria-label="เดือนที่เริ่มรอบ"
          >
            {MONTHS.map((m, i) => (
              <option key={m} value={i + 1}>
                {m}
              </option>
            ))}
          </select>
        </div>
        <p className="mt-2 mb-4 text-[12px] leading-relaxed text-muted-foreground">
          {c.draft.leaveYearStart === c.saved.leaveYearStart
            ? `รอบปัจจุบัน ${thaiDate(from)} – ${thaiDate(to)}`
            : `บันทึกแล้วรอบปีจะเริ่มทุกวันที่ ${startText(c.draft.leaveYearStart)} · ใบลาที่ยื่นไว้แล้วนับเข้ารอบใหม่ตามวันที่ลา`}
        </p>

        <p className="mb-1.5 text-[12.5px] font-semibold text-muted-foreground">ยกยอดลาพักร้อนข้ามปี</p>
        <div className="flex flex-wrap items-center gap-3">
          <select
            value={customCarry ? "custom" : String(carry)}
            onChange={(e) => {
              if (e.target.value === "custom") return setCustomCarry(true);
              setCustomCarry(false);
              c.setDraft({ ...c.draft, vacationCarryMax: Number(e.target.value) });
            }}
            className={`${inputCls} max-w-[260px] cursor-pointer`}
            aria-label="เพดานยกยอดลาพักร้อน"
          >
            {CARRY_CHOICES.map((n) => (
              <option key={n} value={n}>
                {n > 0 ? `ยกได้ไม่เกิน ${n} วัน` : "ไม่ยกยอด — หมดสิ้นปี"}
              </option>
            ))}
            <option value="custom">กำหนดเอง…</option>
          </select>
          {customCarry && (
            <span className="flex items-center gap-2">
              <input
                type="number"
                min={0}
                max={365}
                step={1}
                value={carry}
                onChange={(e) => c.setDraft({ ...c.draft, vacationCarryMax: Number(e.target.value) })}
                className={`${inputCls} num max-w-[100px] text-right`}
                aria-label="จำนวนวันที่ยกได้สูงสุด"
              />
              <span className="text-[13px] text-muted-foreground">วัน</span>
            </span>
          )}
        </div>
        <p className="mt-2.5 text-[12px] leading-relaxed text-muted-foreground">
          {badCarry
            ? "จำนวนวันต้องเป็นจำนวนเต็ม 0 ถึง 365"
            : carry > 0
              ? `ตัวอย่าง: สิทธิ์ลาพักร้อนปีละ ${list.find((q) => q.type === "ลาพักร้อน")?.days ?? 0} วัน ใช้ไป 2 วัน เหลือ ${Math.max(0, (list.find((q) => q.type === "ลาพักร้อน")?.days ?? 0) - 2)} วัน → ปีหน้ายกไปได้ ${Math.min(carry, Math.max(0, (list.find((q) => q.type === "ลาพักร้อน")?.days ?? 0) - 2))} วัน · วันที่ยกมาแล้วไม่ยกต่ออีกปี`
              : "วันลาพักร้อนที่ไม่ได้ใช้หมดไปเมื่อสิ้นปี ปีใหม่ได้สิทธิ์เต็มตามที่ตั้งไว้"}
        </p>
      </Card>

      <PersonQuota central={list} edits={perEmp} setEdits={setPerEmp} />

      <p className="text-[12px] leading-relaxed text-muted-foreground">
        ลดสิทธิ์ลงต่ำกว่าวันที่พนักงานใช้ไปแล้ว วันคงเหลือจะเป็นศูนย์ ไม่ติดลบ · สิทธิ์ของรอบปีก่อน ๆ ไม่เปลี่ยน ·
        ลบประเภทที่เพิ่มเองแล้ว ใบลาที่ยื่นไปแล้วยังอยู่ครบ
      </p>

      {editing !== null && (
        <TypeDialog
          initial={list.find((q) => q.type === editing)}
          lockName={isBuiltinLeave(editing)}
          taken={list.map((q) => q.type).filter((t) => t !== editing)}
          onClose={() => setEditing(null)}
          onSave={(next) => saveType(editing, next)}
        />
      )}

      <SaveBar
        dirty={d.dirty || c.dirty || perEmpDirty}
        isDefault={d.isDefault && c.saved.vacationCarryMax === 0 && c.saved.leaveYearStart === "01-01"}
        invalid={bad || (badCarry ? "จำนวนวันยกยอดต้องเป็นจำนวนเต็ม 0 ถึง 365" : "")}
        error={d.error || c.error}
        onSave={() => {
          /* เขียนทีละหมวดและรอให้จบ ไม่งั้นก้อนหลังทับก้อนแรก (ATT-P10) */
          void (async () => {
            if (d.dirty) await d.save();
            if (c.dirty) await c.save();
            if (perEmpDirty) {
              await savePerEmpQuota(perEmp);
              setPerEmp({});
            }
          })();
        }}
        onCancel={() => {
          d.cancel();
          c.cancel();
          setPerEmp({});
          setCustomCarry(!CARRY_CHOICES.includes(c.saved.vacationCarryMax));
        }}
        onDefault={() => {
          d.toDefault();
          /* คืนเฉพาะเพดานยกยอด — อัตราอื่นในหมวดเดียวกันเป็นของหน้าอัตราและภาษี */
          c.setDraft({ ...c.saved, vacationCarryMax: 0, leaveYearStart: "01-01" });
          setCustomCarry(false);
        }}
      />
    </div>
  );
}

/**
 * เพิ่ม/แก้ประเภทการลาที่เพิ่มเอง
 * เปลี่ยนชื่อได้ แต่ใบลาที่ยื่นไปแล้วยังเก็บชื่อเดิม (ไม่ถูกนับเข้าสิทธิ์ของชื่อใหม่)
 */
function TypeDialog({
  initial,
  lockName = false,
  taken,
  onClose,
  onSave,
}: {
  initial?: LeaveQuota;
  /** ประเภทตั้งต้นของระบบ — แก้ได้แค่วันและคำอธิบาย ชื่อผูกกับการสรุปของฝ่ายบุคคล */
  lockName?: boolean;
  taken: string[];
  onClose: () => void;
  onSave: (q: LeaveQuota) => void;
}) {
  const [name, setName] = useState(initial?.type ?? "");
  const [days, setDays] = useState(initial ? String(initial.days) : "");
  const [note, setNote] = useState(initial?.note ?? (initial ? leaveNote(initial.type) : ""));
  /* กติกาวันลาที่ฝ่ายบุคคลยืนยัน 25 พ.ย. 2569 — พักร้อนเพิ่มตามอายุงาน และใช้สิทธิ์ร่วมกับลากิจ */
  const [perYear, setPerYear] = useState(initial?.perYear ? String(initial.perYear) : "");
  const [maxDays, setMaxDays] = useState(initial?.maxDays ? String(initial.maxDays) : "");
  const [fromProbat, setFromProbat] = useState(Boolean(initial?.fromProbat));
  const [shared, setShared] = useState(Boolean(initial?.pool));
  const clean = name.trim();
  const dup = Boolean(clean) && taken.includes(clean);
  const n = Number(days) || 0;
  const badDays = n < 0 || n > 365;
  const renamed = Boolean(initial) && clean !== initial?.type;

  function save() {
    if (!clean || dup || badDays) return;
    onSave({
      type: clean,
      days: n,
      ...(note.trim() ? { note: note.trim() } : {}),
      ...(Number(perYear) > 0 ? { perYear: Number(perYear) } : {}),
      ...(Number(maxDays) > 0 ? { maxDays: Number(maxDays) } : {}),
      ...(fromProbat ? { fromProbat: true } : {}),
      ...(shared ? { pool: "personal" } : {}),
    });
  }

  return (
    <Sheet
      title={initial ? `แก้ไขประเภท ${initial.type}` : "เพิ่มประเภทการลา"}
      narrow
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn glass-thin" onClick={onClose}>
            ยกเลิก
          </button>
          <button type="button" className="btn solid btn-solid" disabled={!clean || dup || badDays} onClick={save}>
            {initial ? "บันทึกการแก้ไข" : "เพิ่ม"}
          </button>
        </>
      }
    >
      <div className="grid gap-3.5 sm:grid-cols-[minmax(0,1fr)_120px]">
        <Input2 label="ชื่อประเภท" error={dup ? "มีประเภทนี้อยู่แล้ว" : undefined}>
          <input
            autoFocus={!lockName}
            disabled={lockName}
            title={lockName ? "ประเภทตั้งต้นของระบบเปลี่ยนชื่อไม่ได้" : undefined}
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && save()}
            placeholder="เช่น ลาบวช · ลาเพื่อรับราชการทหาร"
            className={`${inputCls} disabled:cursor-not-allowed disabled:opacity-60`}
          />
        </Input2>
        <Input2 label="วัน/ปี" error={badDays ? "0–365 วัน" : undefined}>
          <input
            type="number"
            min={0}
            max={365}
            step={0.5}
            value={days}
            onChange={(e) => setDays(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && save()}
            placeholder="0"
            className={`${inputCls} num text-right`}
          />
        </Input2>
      </div>
      <div className="mt-3.5">
        <Input2 label="คำอธิบาย (ไม่บังคับ)">
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && save()}
            placeholder="เช่น ลาได้ครั้งเดียวตลอดการทำงาน"
            className={inputCls}
          />
        </Input2>
      </div>
      {/* สิทธิ์ตามอายุงาน และก้อนสิทธิ์ร่วม (รอบที่ 126) */}
      <div className="mt-3.5 grid gap-3.5 sm:grid-cols-2">
        <Input2 label="เพิ่มตามอายุงาน (วัน/ปี)">
          <input
            type="number"
            min={0}
            max={10}
            step={0.5}
            value={perYear}
            onChange={(e) => setPerYear(e.target.value)}
            placeholder="0 = ไม่เพิ่ม"
            className={`${inputCls} num text-right`}
          />
        </Input2>
        <Input2 label="เพดานรวม (วัน)">
          <input
            type="number"
            min={0}
            max={365}
            step={0.5}
            value={maxDays}
            onChange={(e) => setMaxDays(e.target.value)}
            placeholder="ว่าง = ไม่จำกัด"
            className={`${inputCls} num text-right`}
          />
        </Input2>
      </div>
      <label className="mt-3 flex items-center gap-2.5 text-[13px] font-medium">
        <input type="checkbox" checked={fromProbat} onChange={(e) => setFromProbat(e.target.checked)} />
        เริ่มมีสิทธิ์หลังผ่านทดลองงาน
      </label>
      <label className="mt-2 flex items-center gap-2.5 text-[13px] font-medium">
        <input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} />
        ใช้สิทธิ์ก้อนเดียวกับประเภทอื่นที่ติ๊กข้อนี้ (ลากิจ + ลาพักร้อน)
      </label>
      <p className="mt-3.5 rounded-[11px] bg-muted/60 px-3.5 py-2.5 text-[12.5px] leading-relaxed text-muted-foreground">
        {renamed
          ? "เปลี่ยนชื่อแล้ว ใบลาที่ยื่นไปแล้วยังใช้ชื่อเดิม และไม่ถูกนับเข้าสิทธิ์ของชื่อใหม่"
          : "ประเภทใหม่ขึ้นให้พนักงานเลือกในใบลาทันทีที่กดบันทึกที่แถบล่าง"}
      </p>
    </Sheet>
  );
}

/*
 * สิทธิ์เฉพาะบุคคล — คนที่ตกลงกันไว้ไม่เท่าค่ากลางด้านบน (ผู้ใช้สั่ง 8 ต.ค. 2569)
 *
 * ค่ากลางคือสิทธิ์ที่ทุกคนได้เท่ากัน ส่วนตรงนี้เขียนทับเป็นรายคน เฉพาะประเภทที่กรอก
 * ประเภทที่เว้นว่างยังใช้ค่ากลางเหมือนเดิม — เก็บที่ emp.leaveDays ตัวเดียวกับแท็บในแฟ้มพนักงาน
 * บันทึกทันทีเมื่อกดในกล่อง ไม่ผ่านแถบบันทึกด้านล่างที่เป็นของค่ากลาง
 */
/** เขียนสิทธิ์รายคนที่พักไว้ทั้งหมดลงฐานข้อมูล — เรียกตอนกดบันทึกที่แถบล่าง */
async function savePerEmpQuota(edits: Record<string, Record<string, number | null>>) {
  const hr = hrSnapshot();
  for (const [id, byType] of Object.entries(edits)) {
    const emp = hr.emp.find((e: Employee) => e.id === id);
    if (!emp) continue;
    const next = { ...(emp.leaveDays ?? {}) };
    const words: string[] = [];
    for (const [type, days] of Object.entries(byType)) {
      if (days === null) {
        delete next[type];
        words.push(`${type} กลับไปใช้ค่ากลาง`);
      } else {
        next[type] = days;
        words.push(`${type} ${days} วัน`);
      }
    }
    /* ลงประวัติเมื่อฐานข้อมูลรับแล้วเท่านั้น ไม่ใช่ลงทันทีที่กด */
    const res = await setEmpLeaveDays(id, next);
    if (res.ok) logChange("การลา", `สิทธิ์วันลาเฉพาะคน ${emp.name}: ${words.join(" · ")}`);
  }
}

function PersonQuota({
  central,
  edits,
  setEdits,
}: {
  central: LeaveQuota[];
  edits: Record<string, Record<string, number | null>>;
  setEdits: (v: Record<string, Record<string, number | null>>) => void;
}) {
  const hr = useHr();
  const types = leaveTypes();
  const people = hr.emp.filter((e) => e.status === "active");

  const [who, setWho] = useState("");
  const [clearing, setClearing] = useState<{ emp: Employee; type: string } | null>(null);
  /* ตัวเลขที่กำลังพิมพ์อยู่ — เก็บชั่วคราวจนออกจากช่องค่อยบันทึกจริง (คีย์ = รหัสคน|ประเภท) */
  const [typing, setTyping] = useState<Record<string, string>>({});

  const emp = people.find((e) => e.id === who);
  const centralOf = (t: string) => central.find((q) => q.type === t)?.days ?? 0;
  const mineCount = (e: Employee) => Object.keys(e.leaveDays ?? {}).length;

  /* พักไว้ในร่างก่อน ไปเขียนจริงตอนกดบันทึกที่แถบล่างของหน้า */
  function write(target: Employee, type: string, days: number | null) {
    setEdits({ ...edits, [target.id]: { ...(edits[target.id] ?? {}), [type]: days } });
  }

  /** ค่าที่ควรเห็นในช่อง — ของที่เพิ่งแก้มาก่อน แล้วค่อยเป็นของที่บันทึกไว้ */
  function valueOf(target: Employee, type: string) {
    const staged = edits[target.id];
    if (staged && type in staged) return staged[type];
    return target.leaveDays?.[type] ?? null;
  }

  return (
    <section className="glass overflow-hidden rounded-[18px]">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3.5 sm:px-5">
        <div className="min-w-0">
          <h2 className="text-[14.5px] font-bold">สิทธิ์เฉพาะบุคคล</h2>
          <p className="mt-0.5 text-[12.5px] text-muted-foreground">
            เลือกพนักงานทีละคน แล้วกรอกเฉพาะประเภทที่ได้ไม่เท่าคนอื่น · เว้นว่าง = ใช้ค่ากลางด้านบน
          </p>
        </div>
        <label className="flex items-center gap-2">
          <span className="text-[12.5px] font-semibold text-muted-foreground">พนักงาน</span>
          <Select
            value={who}
            onChange={(e) => setWho(e.target.value)}
            aria-label="เลือกพนักงาน"
            className="w-[260px] max-sm:w-full"
          >
            <option value="">เลือกพนักงาน…</option>
            {people.map((e) => (
              <option key={e.id} value={e.id}>
                {e.name} · {hrPos(e.pos).label}
                {mineCount(e) ? ` (ตั้งเอง ${mineCount(e)})` : ""}
              </option>
            ))}
          </Select>
        </label>
      </div>

      <div className="px-4 pt-3 pb-4 sm:px-5">
        {!emp ? (
          <p className="py-6 text-center text-[12.5px] text-muted-foreground">
            เลือกพนักงานที่ต้องการตั้งสิทธิ์เฉพาะตัวจากช่องด้านบน
          </p>
        ) : (
          <>
            {/* หัวตารางและความกว้างคอลัมน์ชุดเดียวกับตารางสิทธิ์วันลาด้านบน */}
            <div className="grid grid-cols-[minmax(0,1fr)_96px_58px_84px] items-center gap-2 border-b border-border pb-2 text-[11.5px] font-bold text-muted-foreground sm:grid-cols-[26px_minmax(0,1fr)_150px_120px_84px]">
              <span className="text-center max-sm:hidden">#</span>
              <span>ชื่อ</span>
              <span className="text-right sm:text-left">สิทธิ์ต่อปี</span>
              <span className="max-sm:hidden">ค่ากลาง</span>
              <span />
            </div>

            {types.map((t, i) => {
              const key = `${emp.id}|${t}`;
              const own = valueOf(emp, t);
              const mid = centralOf(t);
              return (
                <div
                  key={t}
                  className="grid grid-cols-[minmax(0,1fr)_96px_58px_84px] items-center gap-2 border-b border-border py-2 last:border-b-0 hover:bg-muted/40 sm:grid-cols-[26px_minmax(0,1fr)_150px_120px_84px]"
                >
                  <span className="num text-center text-[12px] text-muted-foreground max-sm:hidden">{i + 1}</span>
                  <span className="min-w-0">
                    <b className={`block text-[13.5px] ${own == null ? "font-medium text-muted-foreground" : "font-semibold"}`}>
                      {t}
                      {own != null && (
                        <em className="ml-1.5 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-semibold text-primary not-italic">
                          ตั้งเอง
                        </em>
                      )}
                    </b>
                    <small className="block text-[11.5px] text-muted-foreground">{leaveNote(t)}</small>
                  </span>
                  <span className="flex items-center justify-end gap-1.5 sm:justify-start">
                    <input
                      type="number"
                      min={0}
                      max={365}
                      step={0.5}
                      value={typing[key] ?? (own != null ? String(own) : "")}
                      placeholder={String(mid)}
                      aria-label={`สิทธิ์${t}ของ ${emp.name} (วันต่อปี)`}
                      onChange={(e) => setTyping({ ...typing, [key]: e.target.value })}
                      onBlur={() => {
                        const v = (typing[key] ?? "").trim();
                        setTyping((old) => {
                          const next = { ...old };
                          delete next[key];
                          return next;
                        });
                        if (typing[key] === undefined) return;
                        if (v === "") {
                          if (own != null) write(emp, t, null);
                          return;
                        }
                        const n = Number(v);
                        if (Number.isFinite(n) && n >= 0 && n <= 365 && n !== own) write(emp, t, n);
                      }}
                      className="field-control num h-9 w-[78px] text-right text-[13.5px]"
                    />
                    <span className="text-[12px] whitespace-nowrap text-muted-foreground">วัน/ปี</span>
                  </span>
                  <span className="text-[12px] text-muted-foreground max-sm:hidden">{mid} วัน</span>
                  <span className="flex justify-end">
                    <button
                      type="button"
                      aria-label={`คืนค่ากลาง ${t} ให้ ${emp.name}`}
                      title={own == null ? "ใช้ค่ากลางอยู่แล้ว" : "คืนไปใช้ค่ากลาง"}
                      disabled={own == null}
                      onClick={() => setClearing({ emp, type: t })}
                      className="btn glass-thin btn-mini disabled:opacity-40"
                    >
                      <TrashIcon className="size-4" strokeWidth={1.9} />
                    </button>
                  </span>
                </div>
              );
            })}

            <p className="mt-3 text-[12px] leading-relaxed text-muted-foreground">
              ช่องที่เว้นว่างใช้ค่ากลางของทั้งบริษัท · แก้แล้วกดบันทึกที่แถบล่างสุดของหน้า
            </p>
          </>
        )}
      </div>

      <ConfirmDialog
        open={Boolean(clearing)}
        title="คืนไปใช้ค่ากลาง"
        description={clearing ? `${clearing.emp.name} จะใช้สิทธิ์${clearing.type}เท่ากับคนอื่น (${centralOf(clearing.type)} วัน)` : ""}
        detail="วันลาที่ใช้ไปแล้วยังอยู่ครบ เปลี่ยนเฉพาะจำนวนวันที่มีสิทธิ์"
        confirmLabel="คืนค่ากลาง"
        onConfirm={() => {
          if (!clearing) return;
          write(clearing.emp, clearing.type, null);
          setClearing(null);
        }}
        onCancel={() => setClearing(null)}
      />
    </section>
  );
}
