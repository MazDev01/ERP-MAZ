"use client";

/*
 * อัตราและภาษี — VAT หัก ณ ที่จ่าย ค่าคอมมิชชั่น อัตราโอที ประกันสังคม
 * (การหักเงินมาสายอยู่ที่หน้าเวลาทำงาน — ผู้ใช้สั่งให้ตั้งคู่กับเวลาผ่อนผันสาย)
 *
 * ค่าใหม่มีวันเริ่มใช้ ค่าเดิมเก็บเป็นประวัติ (Full Proposal · M5)
 * หน้าจอสลับการแสดงผลให้เองเมื่อถึงวัน (ratesOn ใน system-settings)
 * แต่การคิดเงินจริงฝั่งเซิร์ฟเวอร์ยังอ่านอัตราชุดปัจจุบัน ไม่ได้ดูวันของแต่ละรายการ (ADM-P04)
 * ระหว่างที่ยังไม่ทำให้ pay_num อ่านตามวัน อัตราที่ตั้งล่วงหน้าจะมีผลกับการคิดเงินก็ต่อเมื่อ
 * กดบันทึกซ้ำในวันเริ่มใช้ — จึงบอกผู้ดูแลตรง ๆ บนกล่องแก้ค่า
 *
 * ข้อจำกัดที่ต้องบอกผู้ดูแลตรง ๆ: ระบบยังไม่ได้เก็บอัตราไว้ในเอกสารแต่ละใบ
 * ยอดของใบเสนอราคาและใบแจ้งหนี้จึงคิดด้วยอัตราที่ใช้อยู่วันนี้ ไม่ใช่อัตรา ณ วันออกเอกสาร
 * ยังไม่ทำ: บันทึกอัตรา ณ วันที่ออกเอกสารไว้กับตัวเอกสารเอง
 */

import { useState } from "react";
import {
  ratesOn,
  saveRatesFrom,
  SS_FLOOR_DEFAULT,
  useSystemSettings,
  type RateSettings,
  type SsCeiling,
} from "@/lib/system-settings";
import { ssBaseOf } from "@/lib/hr-data";
import { logChange } from "@/lib/admin-log";
import { thaiDate, todayIso } from "@/lib/format";
import { AdminHead, Input2, SaveBar, inputCls, useSectionDraft } from "./admin-ui";
import { PencilIcon, PlusIcon, TrashIcon } from "./icons";
import { Sheet } from "./lead-dialogs";
import { DateField } from "./thai-date-picker";

type NumKey = Exclude<keyof RateSettings, "lateMode" | "latePerMinute" | "lateFreeMinutes" | "leaveYearStart" | "vacationCarryMax">;
type Field = { key: NumKey; label: string; unit: string; hint: string; min: number; max: number; step: number };

const TAX: Field[] = [
  { key: "vat", label: "ภาษีมูลค่าเพิ่ม", unit: "%", hint: "ใช้กับผู้ออกเอกสารที่จด VAT", min: 0, max: 30, step: 0.5 },
  { key: "wht", label: "ภาษีหัก ณ ที่จ่าย", unit: "%", hint: "งานรับจ้างทำของปกติ 3%", min: 0, max: 15, step: 0.5 },
  /* เกณฑ์ขั้นต่ำของกรมสรรพากร (รอบที่ 120) — ต่ำกว่านี้ไม่หัก */
  { key: "whtMinBase", label: "ยอดขั้นต่ำที่ต้องหักภาษี", unit: "บาท/ครั้ง", hint: "ต่ำกว่านี้ไม่หัก ณ ที่จ่าย · 0 = หักทุกยอด", min: 0, max: 100000, step: 100 },
  { key: "whtMinBaseGov", label: "ยอดขั้นต่ำเมื่อผู้จ่ายเป็นราชการ", unit: "บาท/ครั้ง", hint: "ส่วนราชการหัก 1% ตั้งแต่ยอดนี้ขึ้นไป", min: 0, max: 100000, step: 100 },
];
const PAY: Field[] = [
  /* คิดจากเงินที่ลูกค้าชำระจริง แยกตามโปรเจค · GM อนุมัติก่อนจ่าย (เจ้าของตัดสิน 3 ธ.ค. 2569) */
  { key: "commission", label: "ค่าคอมมิชชั่นฝ่ายขาย", unit: "% ของยอดที่ลูกค้าชำระ", hint: "คิดรายโปรเจคจากเงินที่เก็บได้จริง", min: 0, max: 50, step: 0.5 },
  { key: "commissionPm", label: "ค่าคอมมิชชั่นผู้จัดการโครงการ", unit: "% ของยอดที่ลูกค้าชำระ", hint: "ของ PM ที่ดูแลโปรเจคนั้น", min: 0, max: 50, step: 0.5 },
  { key: "commissionPayDay", label: "วันจ่ายค่าคอมมิชชั่น", unit: "ของเดือนถัดไป", hint: "ค่าคอมที่ผู้จัดการทั่วไปอนุมัติแล้วจ่ายรวมในเงินเดือนวันนี้", min: 1, max: 28, step: 1 },
  { key: "otAfterWork", label: "โอทีวันทำงาน", unit: "เท่า", hint: "ของค่าจ้างรายชั่วโมง", min: 1, max: 5, step: 0.5 },
  { key: "otHoliday", label: "โอทีเสาร์-อาทิตย์", unit: "เท่า", hint: "ของค่าจ้างรายชั่วโมง", min: 1, max: 5, step: 0.5 },
  { key: "otPublic", label: "โอทีวันหยุดบริษัท", unit: "เท่า", hint: "วันที่อยู่ในรายการวันหยุดบริษัท (/admin/holidays)", min: 1, max: 5, step: 0.5 },
  /* เจ้าของแจ้ง 25 ก.ย. 2569 — โอทีเสาร์-อาทิตย์ต้องขอตั้งแต่วันศุกร์ */
  { key: "otAheadDays", label: "ยื่นโอทีวันหยุดล่วงหน้า", unit: "วันทำงาน", hint: "เสาร์-อาทิตย์และวันหยุดบริษัทต้องยื่นก่อนถึงวัน · 0 = ยื่นวันไหนก็ได้", min: 0, max: 5, step: 1 },
  /* ด่านของฐานข้อมูลอ่านค่านี้มาตั้งแต่รอบที่ 278 แต่ไม่เคยมีช่องให้ดูหรือแก้ (ME-P05) */
  { key: "otMaxHours", label: "ชั่วโมงสูงสุดต่อใบโอที", unit: "ชั่วโมง", hint: "ยาวกว่านี้ยื่นไม่ได้ — กันกรณีสลับเวลาเริ่มกับเวลาเลิก", min: 1, max: 24, step: 1 },
  { key: "socialSecurity", label: "ประกันสังคม", unit: "% ของเงินเดือน", hint: "ไม่เกินเพดานของปีนั้น", min: 0, max: 10, step: 0.5 },
  { key: "probationMonths", label: "ระยะทดลองงาน", unit: "เดือน", hint: "นับจากวันเริ่มงาน ถอยหนึ่งวัน", min: 1, max: 4, step: 1 },
  /* ค่าน้ำมันในใบเบิกคิดจากอัตรานี้ (Full Proposal · M5) — เดิมเป็นค่าคงที่ในโค้ด */
  { key: "fuelPerKm", label: "ค่าน้ำมันรถยนต์ต่อกิโลเมตร", unit: "บาท/กม.", hint: "ใช้คิดยอดในใบเบิกที่เลือกประเภทรถยนต์", min: 0, max: 50, step: 0.5 },
  { key: "fuelPerKmBike", label: "ค่าน้ำมันมอเตอร์ไซค์ต่อกิโลเมตร", unit: "บาท/กม.", hint: "ใช้คิดยอดในใบเบิกที่เลือกประเภทมอเตอร์ไซค์ (เจ้าของกำหนด 2.5)", min: 0, max: 50, step: 0.5 },
  /* เพดานกันพิมพ์ผิดในใบเบิก (ตรวจระบบ 8 ต.ค. 2569) — เดิมพิมพ์ 999999 กม. ก็ยื่นผ่าน */
  { key: "fuelKmMax", label: "ระยะทางสูงสุดต่อครั้ง", unit: "กม.", hint: "เกินกว่านี้ยื่นใบเบิกไม่ได้ · 0 = ไม่จำกัด", min: 0, max: 5000, step: 10 },
  { key: "expenseItemMax", label: "ค่าใช้จ่ายสูงสุดต่อรายการ", unit: "บาท", hint: "ใช้กับค่าเดินทางและค่าใช้จ่ายอื่น · 0 = ไม่จำกัด", min: 0, max: 1000000, step: 1000 },
  /* ลงเวลาด้วยพิกัดที่คลาดมาก ๆ ไม่ควรผ่าน (ตรวจระบบ 26 พ.ย. 2569) */
  { key: "gpsAccMaxM", label: "ความแม่นยำพิกัดที่ยอมรับ", unit: "เมตร", hint: "ลงเวลาได้เมื่อพิกัดคลาดไม่เกินนี้ · 0 = ไม่ตรวจ", min: 0, max: 2000, step: 10 },
];
function describeSs(a: SsCeiling[], b: SsCeiling[]) {
  const out: string[] = [];
  for (const x of b) {
    const old = a.find((y) => y.from === x.from);
    if (!old) out.push(`เพิ่มช่วงปี ${x.from}–${x.to} เพดาน ${x.ceiling}`);
    else if (old.to !== x.to || old.ceiling !== x.ceiling || old.max !== x.max)
      out.push(`ช่วงปี ${x.from}: เพดาน ${old.ceiling} → ${x.ceiling} · สมทบสูงสุด ${old.max} → ${x.max}`);
  }
  for (const y of a) if (!b.some((x) => x.from === y.from)) out.push(`ลบช่วงปี ${y.from}–${y.to}`);
  return out;
}

export function AdminRatesPage() {
  const saved = useSystemSettings();
  const today = todayIso();
  /* เพดานประกันสังคมเก็บเป็นช่วงปี บันทึกล่วงหน้าได้ (Full Proposal · M5) */
  const ss = useSectionDraft("ssCeiling", "อัตราและภาษี", describeSs, (x) =>
    x.some((c) => c.to < c.from || c.ceiling <= 0 || c.max <= 0 || (c.floor ?? 0) <= 0 || c.ceiling < (c.floor ?? 0))
      ? "ช่วงปีและจำนวนเงินของเพดานประกันสังคมไม่ถูกต้อง"
      : "");
  /* กล่องแก้ค่าทีละตัว (ต้นแบบ HR-14) · ประวัติที่กางอยู่ */
  const [editing, setEditing] = useState<Field | null>(null);
  const [openHist, setOpenHist] = useState<string[]>([]);

  const rates = ratesOn(today, saved);
  const fields = [...TAX, ...PAY];
  const history = [...saved.rateHistory].sort((a, b) => b.at.localeCompare(a.at));
  /* ค่าที่ตั้งไว้ล่วงหน้า — ชุดแรกที่วันเริ่มใช้ยังไม่ถึง */
  const nextSet = [...saved.rateHistory].sort((a, b) => a.at.localeCompare(b.at)).find((h) => h.at > today);

  const ssList = [...ss.draft].sort((a, b) => a.from - b.from);
  const setSs = (i: number, patch: Partial<SsCeiling>) =>
    ss.setDraft(ssList.map((x, k) => (k === i ? { ...x, ...patch } : x)));
  const badSs = ssList.some(
    (c) => c.to < c.from || c.ceiling <= 0 || c.max <= 0 || (c.floor ?? 0) <= 0 || c.ceiling < (c.floor ?? 0),
  )
    ? "ช่วงปีและจำนวนเงินของเพดานประกันสังคมไม่ถูกต้อง"
    : "";

  /* ค่านี้เริ่มใช้เมื่อไร — วันแรกของช่วงที่ค่าปัจจุบันเริ่มมีผลต่อเนื่องจนถึงวันนี้
     ไม่ใช่ชุดบันทึกล่าสุดที่บังเอิญค่าเท่ากัน (รายงานปัญหา ADM-P22) */
  const startedAt = (key: NumKey) => {
    const defs = saved.rateHistory
      .filter((h) => h.at <= today && h.rates[key] !== undefined)
      .sort((a, b) => a.at.localeCompare(b.at));
    let start: string | undefined;
    for (let i = defs.length - 1; i >= 0; i--) {
      if (defs[i].rates[key] === rates[key]) start = defs[i].at;
      else break;
    }
    return start ? thaiDate(start) : "ค่าตั้งต้นของระบบ";
  };

  function saveOne(f: Field, value: number, at: string) {
    saveRatesFrom(at, { ...ratesOn(at, saved), [f.key]: value }, `${f.label} ${rates[f.key]} → ${value} ${f.unit}`);
    logChange("อัตราและภาษี", `${f.label} = ${value} ${f.unit} · มีผล ${thaiDate(at)}`);
    setEditing(null);
  }

  const sal = 30000;
  const hourly = sal / 30 / 8;
  const capNow = ssList.filter((c) => c.from <= new Date().getFullYear() + 543).pop() ?? ssList[0];

  return (
    <div className="space-y-4">
      <AdminHead
        title="การคำนวณเงินเดือน"
        desc="ค่าที่ใช้คำนวณเงินเดือนและค่าจ้างรายวัน · ค่าใหม่มีวันเริ่มใช้ ค่าเดิมเก็บเป็นประวัติ"
      />

      <section className="glass overflow-hidden rounded-[18px]">
        <div className="border-b border-border px-4 py-3.5 sm:px-5">
          <h2 className="text-[14.5px] font-bold">ค่าที่ใช้คำนวณ</h2>
        </div>
        {fields.map((f) => {
          const open = openHist.includes(f.key);
          const next = nextSet && nextSet.rates[f.key] !== rates[f.key] ? nextSet : null;
          /* ประวัติเฉพาะชุดที่ "กำหนดค่านี้จริง" — ชุดที่ไม่มีคีย์นี้ไม่ได้เปลี่ยนค่า จึงไม่แสดงเป็นแถวว่าง (รายงานปัญหา ADM-P22) */
          const histRows = history.filter((h) => h.rates[f.key] !== undefined);
          return (
            <div key={f.key} className="grid gap-2 border-b border-border px-4 py-3.5 last:border-b-0 sm:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)_auto] sm:items-center sm:px-5">
              <div className="min-w-0">
                <b className="text-[13.5px] font-semibold">{f.label}</b>
                <small className="mt-0.5 block text-[12px] leading-relaxed text-muted-foreground">{f.hint}</small>
              </div>
              <div className="num text-[19px] font-bold">
                {rates[f.key]}
                <small className="ml-1 text-[12px] font-medium text-muted-foreground">{f.unit}</small>
                <em className="mt-0.5 block text-[11.5px] font-medium text-muted-foreground not-italic">
                  เริ่มใช้ {startedAt(f.key)}
                </em>
                {next && (
                  <em className="block text-[11.5px] font-semibold text-[var(--warning)] not-italic">
                    ล่วงหน้า: {next.rates[f.key]} {f.unit} ตั้งแต่ {thaiDate(next.at)}
                  </em>
                )}
              </div>
              <div className="flex gap-2 sm:justify-end">
                <button
                  type="button"
                  className="btn glass-thin btn-mini"
                  aria-expanded={open}
                  onClick={() => setOpenHist((v) => (open ? v.filter((x) => x !== f.key) : [...v, f.key]))}
                >
                  ประวัติ
                </button>
                <button type="button" className="btn glass-thin btn-mini" onClick={() => setEditing(f)}>
                  <PencilIcon className="size-4" strokeWidth={2.2} />
                  แก้ไข
                </button>
              </div>

              {open && (
                <div className="rounded-[11px] border border-border bg-card px-3 py-2.5 text-[12.5px] sm:col-span-3">
                  {histRows.length === 0 ? (
                    <span className="text-muted-foreground">ยังไม่เคยเปลี่ยนค่านี้ — ใช้ค่าตั้งต้นของระบบ</span>
                  ) : (
                    <ul className="grid gap-1.5">
                      {histRows.map((h) => (
                        <li key={h.at} className="flex flex-wrap items-center gap-2.5">
                          <span className="min-w-[130px] text-muted-foreground">ตั้งแต่ {thaiDate(h.at)}</span>
                          <b className="num font-semibold">
                            {h.rates[f.key]} {f.unit}
                          </b>
                          {h.at <= today && h === histRows.find((x) => x.at <= today) && (
                            <em className="rounded-full bg-[#E7F5EE] px-2 py-0.5 text-[11px] font-bold text-[#14875A] not-italic">
                              ใช้อยู่
                            </em>
                          )}
                          {h.at > today && (
                            <em className="rounded-full bg-[var(--warning-soft)] px-2 py-0.5 text-[11px] font-bold text-[var(--warning)] not-italic">
                              ล่วงหน้า
                            </em>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </section>

      <section className="glass overflow-hidden rounded-[18px]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3.5 sm:px-5">
          <div>
            <h2 className="text-[14.5px] font-bold">เพดานเงินเดือนประกันสังคม</h2>
            <p className="mt-0.5 text-[12.5px] text-muted-foreground">บันทึกล่วงหน้าเป็นช่วงปี พ.ศ. ได้</p>
          </div>
          <button
            type="button"
            className="btn solid btn-solid"
            onClick={() => {
              const last = ssList[ssList.length - 1];
              ss.setDraft([
                ...ssList,
                {
                  from: (last?.to ?? 2569) + 1,
                  to: 9999,
                  ceiling: last?.ceiling ?? 17500,
                  max: last?.max ?? 875,
                  /* ขั้นต่ำยกมาจากช่วงก่อน — ประกาศปัจจุบันคือ 1,650 บาท/เดือน (รอบที่ 291) */
                  floor: last?.floor ?? SS_FLOOR_DEFAULT,
                },
              ]);
            }}
          >
            <PlusIcon className="size-4" strokeWidth={2.4} />
            เพิ่มช่วงปี
          </button>
        </div>
        <div className="px-4 pt-3 pb-4 sm:px-5">
          <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-center gap-2 border-b border-border pb-2 text-[11.5px] font-bold text-muted-foreground sm:grid-cols-[82px_82px_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_44px]">
            <span className="max-sm:hidden">ปีเริ่ม</span>
            <span className="max-sm:hidden">ถึงปี</span>
            <span>ขั้นต่ำ (บาท)</span>
            <span>เพดานเงินเดือน (บาท)</span>
            <span>หักสูงสุด/เดือน (บาท)</span>
            <span className="max-sm:hidden" />
          </div>
          {ssList.map((c, i) => (
            <div
              key={c.from}
              className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-center gap-2 border-b border-border py-2 last:border-b-0 sm:grid-cols-[82px_82px_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_44px]"
            >
              {/* มือถือซ่อนคอลัมน์ปี — ใส่ป้ายช่วงปีเต็มแถวแทน จะได้รู้ว่าแก้แถวไหน (รายงานปัญหา ADM-P23) */}
              <span className="num col-span-2 text-[12.5px] font-semibold text-muted-foreground sm:hidden">
                ปี {c.from}–{c.to}
              </span>
              <input
                type="number"
                value={c.from}
                aria-label={`ปีเริ่มของช่วงที่ ${i + 1}`}
                onChange={(e) => setSs(i, { from: Number(e.target.value) })}
                className={`${inputCls} num h-9 text-right max-sm:hidden`}
              />
              <input
                type="number"
                value={c.to}
                aria-label={`ปีสุดท้ายของช่วงที่ ${i + 1}`}
                onChange={(e) => setSs(i, { to: Number(e.target.value) })}
                className={`${inputCls} num h-9 text-right max-sm:hidden`}
              />
              <input
                type="number"
                value={c.floor ?? SS_FLOOR_DEFAULT}
                aria-label={`ฐานขั้นต่ำของช่วงที่ ${i + 1}`}
                onChange={(e) => setSs(i, { floor: Number(e.target.value) })}
                className={`${inputCls} num h-9 text-right`}
              />
              <input
                type="number"
                value={c.ceiling}
                aria-label={`เพดานฐานของช่วงที่ ${i + 1}`}
                onChange={(e) => setSs(i, { ceiling: Number(e.target.value) })}
                className={`${inputCls} num h-9 text-right`}
              />
              {/* หักสูงสุด = เพดาน × อัตราประกันสังคม คิดสดทุกครั้งตอนอ่าน แก้ไม่ได้ (เก็บค่าที่แก้ไม่ได้จริง · รายงานปัญหา ADM-P17) */}
              <input
                type="number"
                value={Math.round((c.ceiling * rates.socialSecurity) / 100)}
                readOnly
                aria-label={`เงินสมทบสูงสุดของช่วงที่ ${i + 1} (คิดจากเพดาน × อัตรา)`}
                title="คิดจากเพดาน × อัตราประกันสังคม — แก้ไม่ได้"
                className={`${inputCls} num h-9 cursor-not-allowed text-right opacity-60`}
              />
              <button
                type="button"
                aria-label={`ลบช่วงปีที่ ${i + 1}`}
                disabled={ssList.length < 2}
                className="btn glass-thin btn-mini disabled:opacity-40 max-sm:hidden"
                onClick={() => ss.setDraft(ssList.filter((_, k) => k !== i))}
              >
                <TrashIcon className="size-4" strokeWidth={2.2} />
              </button>
            </div>
          ))}
        </div>
      </section>

      {/* ตัวอย่างการคำนวณตามต้นแบบ HR-14 — เห็นผลของค่าที่ตั้งไว้ทันที */}
      <section className="glass rounded-[18px] px-4 py-4 sm:px-5">
        <h2 className="text-[14.5px] font-bold">ตัวอย่างการคำนวณ (เงินเดือน 30,000 บาท)</h2>
        <div className="mt-3 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          <ExampleBox label="อัตรารายชั่วโมง = เงินเดือน ÷ 30 ÷ 8" value={`${round2(hourly)} บาท`} />
          <ExampleBox label={`โอทีวันทำงาน (× ${rates.otAfterWork})`} value={`${round2(hourly * rates.otAfterWork)} บาท/ชม.`} />
          <ExampleBox label={`โอทีวันหยุด (× ${rates.otHoliday})`} value={`${round2(hourly * rates.otHoliday)} บาท/ชม.`} />
          <ExampleBox
            label={`ประกันสังคมที่หัก (ฐาน ${
              capNow ? `${(capNow.floor ?? SS_FLOOR_DEFAULT).toLocaleString()}–${capNow.ceiling.toLocaleString()}` : "—"
            })`}
            value={`${round2(ssBaseOf(sal, today) * rates.socialSecurity / 100)} บาท`}
          />
        </div>
      </section>

      <p className="rounded-[14px] border border-[var(--warning)]/30 bg-[var(--warning-soft)] px-4 py-3 text-[13px] leading-relaxed text-[var(--warning)]">
        ระบบยังไม่ได้เก็บอัตราไว้กับเอกสารแต่ละใบ — ใบเสนอราคาและใบแจ้งหนี้ที่เปิดดูหลังจากนี้คิดด้วยอัตราที่ใช้อยู่วันนี้
        รวมเอกสารเก่า · เงินเดือนของรอบที่ปิดไปแล้วเก็บตัวเลขไว้ ไม่คิดใหม่
      </p>

      {/* อัตราแต่ละตัวมีกล่องแก้ของตัวเอง (ต้องเลือกวันเริ่มใช้) แถบนี้จึงคุมแค่เพดานประกันสังคม */}
      <SaveBar
        scope="เพดานประกันสังคม"
        dirty={ss.dirty}
        isDefault={history.length === 0 && ss.isDefault}
        invalid={badSs}
        saving={ss.saving}
        error={ss.error}
        onDefault={() => {
          /* แถบนี้ดูแลเฉพาะเพดานประกันสังคม จึงคืนค่าเฉพาะตารางเพดาน ไม่แตะอัตราอื่น (ADM-P06)
             อัตราแต่ละตัวมีกล่องแก้ของตัวเอง แก้/คืนทีละตัวที่กล่องนั้น */
          ss.toDefault();
          logChange("อัตราและภาษี", "คืนค่าตั้งต้นเพดานประกันสังคม");
        }}
      />

      {editing && <RateSheet field={editing} now={rates[editing.key]} onClose={() => setEditing(null)} onSave={saveOne} />}
    </div>
  );
}

function round2(n: number) {
  return (Math.round(n * 100) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function ExampleBox({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-[12px] border border-border bg-card px-3 py-2.5">
      <small className="block text-[11.5px] text-muted-foreground">{label}</small>
      <b className="num text-[16px] font-bold">{value}</b>
    </div>
  );
}

/** กล่องแก้ค่าทีละตัว พร้อมวันเริ่มใช้ (ต้นแบบ HR-14) */
function RateSheet({
  field,
  now,
  onClose,
  onSave,
}: {
  field: Field;
  now: number;
  onClose: () => void;
  onSave: (f: Field, value: number, at: string) => void;
}) {
  const [value, setValue] = useState(String(now));
  const [at, setAt] = useState(todayIso());
  const n = Number(value);
  const bad =
    value === "" || Number.isNaN(n)
      ? "กรอกค่าเป็นตัวเลข"
      : n < field.min || n > field.max
        ? `ค่าต้องอยู่ระหว่าง ${field.min} ถึง ${field.max} ${field.unit}`
        : "";

  return (
    <Sheet
      title={`แก้ไข${field.label}`}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn glass-thin" onClick={onClose}>
            ยกเลิก
          </button>
          <button
            type="button"
            className="btn solid btn-solid disabled:opacity-45"
            disabled={Boolean(bad)}
            onClick={() => onSave(field, n, at)}
          >
            บันทึก
          </button>
        </>
      }
    >
      <div className="grid gap-3">
        <p className="rounded-[11px] border border-border bg-card px-3 py-2.5 text-[12.5px] text-muted-foreground">
          ค่าปัจจุบัน{" "}
          <b className="num font-semibold text-foreground">
            {now} {field.unit}
          </b>
        </p>
        <Input2 label={`ค่าใหม่ (${field.unit})`} error={bad || undefined}>
          <input
            type="number"
            min={field.min}
            max={field.max}
            step={field.step}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            className={`${inputCls} num text-right`}
          />
        </Input2>
        <Input2
          label="วันที่เริ่มใช้"
          hint={
            at > todayIso()
              ? "ตั้งล่วงหน้าได้ แต่การคิดเงินจริงจะใช้อัตราใหม่ต่อเมื่อกลับมากดบันทึกซ้ำในวันเริ่มใช้"
              : "มีผลตั้งแต่วันที่เลือกเป็นต้นไป"
          }
        >
          <DateField
            value={at}
            onChange={setAt}
            label="วันเริ่มใช้อัตรา"
            placeholder="เลือกวันที่"
            className="h-[38px] rounded-[10px] text-[13.5px]"
          />
        </Input2>
      </div>
    </Sheet>
  );
}
