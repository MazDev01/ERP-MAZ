"use client";

/*
 * กล่องรายละเอียดนัดหมายแบบดูอย่างเดียว — ใช้กับใบที่ "คนเปิดไม่ได้เป็นคนสร้าง"
 * (ปฏิทินของ SA/BD · พนักงาน · GM ที่เปิดนัดของ PM) ตามกติกา 24 ก.ย. 2569 ที่เจ้าของสั่งไว้
 *
 * สร้างนัดหมายได้เฉพาะ PM กับ GM เท่านั้น และคนที่สร้างได้ก็แก้กับยกเลิกได้
 * แต่เฉพาะใบของตัวเอง — GM เปิดใบของ PM จึงมาที่กล่องนี้ ไม่มีช่องกรอกและไม่มีปุ่มบันทึก
 * คนอื่นเห็นได้แค่ว่าใครนัด เมื่อไร ที่ไหน มีใครร่วมบ้าง และใบนี้ถูกเลื่อนหรือยกเลิกไปแล้วหรือยัง
 * ถ้าอยากนัดต้องขอให้ PM หรือ GM เป็นคนตั้งนัดให้
 */

import { thaiDate } from "@/lib/format";
import { useCrm } from "@/lib/crm-store";
import { useHr } from "@/lib/hr-store";
import { isRef } from "@/lib/pm-data";
import { memberName, usePm } from "@/lib/pm-store";
import { endOf, eventKind, lastEdit, type PmEvent } from "@/lib/pm-schedule-data";
import { downloadIcs, gcalUrl, type CalEvent } from "@/lib/calendar-link";
import { Sheet } from "./lead-dialogs";

const DW_FULL = ["อาทิตย์", "จันทร์", "อังคาร", "พุธ", "พฤหัสบดี", "ศุกร์", "เสาร์"];

const longDate = (iso: string) => `วัน${DW_FULL[new Date(`${iso}T00:00:00`).getDay()]} ${thaiDate(iso)}`;

/** ตัวคั่นบรรทัด — แยกเป็นค่าคงที่ เพราะสตริงขึ้นบรรทัดใหม่ใน JSX อ่านยาก */
const NEWLINE = String.fromCharCode(10);

/** ชื่อฝ่ายที่ตั้งนัด — ครบทุกบทบาทที่สร้างนัดได้ ไม่ใช่เดาจาก gm/pm สองทางเท่านั้น (รอบที่ 363) */
const BY_LABEL: Record<NonNullable<PmEvent["by"]>, string> = {
  pm: "ผู้จัดการโครงการ",
  gm: "ผู้จัดการทั่วไป",
  ps: "ทีมก่อนการขาย",
  sales: "ฝ่ายขาย",
};

/** ช่วงวันในประวัติการแก้เก็บเป็น "เริ่ม~สิ้นสุด" — แปลงกลับเป็นวันไทยให้คนอ่าน */
const spanText = (v: string) => v.split("~").map(thaiDate).join(" – ");

/** ช่วงเวลาในประวัติการแก้เก็บเป็น "HH:mm-HH:mm" */
const timeText = (v: string) => `${v.replace("-", " – ")} น.`;

/** นัดหมายหนึ่งใบในรูปที่ปฏิทินข้างนอกเข้าใจ (รอบที่ 141) */
function calOf(event: PmEvent, who: string, note?: string): CalEvent {
  return {
    title: event.title,
    date: event.date,
    dateEnd: endOf(event),
    from: event.from || undefined,
    to: event.to || undefined,
    place: event.place || undefined,
    detail: [who && `ผู้เข้าร่วม ${who}`, note?.trim()].filter(Boolean).join("\n") || undefined,
  };
}

export function AppointmentSheet({
  event,
  note,
  onClose,
}: {
  event: PmEvent;
  /** บันทึกที่ผู้สร้างพิมพ์ไว้ — ไม่มีก็ไม่ต้องขึ้นหัวข้อ */
  note?: string;
  onClose: () => void;
}) {
  const kind = eventKind(event.kind);
  /* ชื่อผู้เข้าร่วมอ่านจากทะเบียนฝ่ายบุคคล — ครอบคลุมคนที่ไม่ได้อยู่ในทีมผลิตงาน เช่น PM และ GM */
  const emp = useHr().emp;
  /* นัดฝ่ายขาย/ก่อนการขายเก็บผู้เข้าร่วมเป็นรหัสผู้สนใจ (LEAD-…) ไม่ใช่รหัสพนักงาน จึงต้องเทียบทะเบียนลูกค้าด้วย (รอบที่ 363) */
  const customers = useCrm().customers;
  const project = usePm().projects.find((p) => isRef(p, event.pj));
  const end = endOf(event);
  /* บัญชี PM/พนักงานอ่าน hr.emp ได้แค่แถวตัวเอง ชื่อผู้เข้าร่วมคนอื่นจึงเคยตกเป็นรหัส
     ถอยไปหาทะเบียนจริง (invitable_staff ผ่าน memberName) ก่อนคืนรหัส (PRJ-P02) */
  const nameOf = (id: string) => {
    const e = emp.find((x) => x.id === id)?.name ?? customers.find((c) => c.code === id)?.name;
    if (e) return e;
    const m = memberName(id);
    return m && m !== id ? m : id;
  };
  /* บอกการแก้ครั้งล่าสุดครั้งเดียว — คนอ่านอยากรู้ว่า "ตกลงตอนนี้เป็นยังไง" ไม่ได้อยากอ่านประวัติทั้งเส้น */
  const edit = event.cancel ? undefined : lastEdit(event);
  const cal = calOf(event, event.who.map(nameOf).join(" · "), note);
  const editLines = edit
    ? [
        edit.date && `เลื่อนวันจาก ${spanText(edit.date.before)} เป็น ${spanText(edit.date.after)}`,
        edit.time && `เปลี่ยนเวลาจาก ${timeText(edit.time.before)} เป็น ${timeText(edit.time.after)}`,
        edit.added.length > 0 && `เพิ่มผู้เข้าร่วม ${edit.added.map(nameOf).join(" · ")}`,
        edit.removed.length > 0 && `ถอดออก ${edit.removed.map(nameOf).join(" · ")}`,
        `${edit.by} · ${edit.at}`,
      ].filter((x): x is string => Boolean(x))
    : [];

  return (
    <Sheet
      title={event.title}
      onClose={onClose}
      /*
       * เชื่อมปฏิทินภายนอก (Requirement รอบ 10, 12 · รอบที่ 141)
       * นัดที่ยกเลิกแล้วไม่ต้องมีปุ่ม — ไม่มีใครอยากได้นัดที่ยกเลิกไปลงปฏิทินตัวเอง
       */
      footer={
        event.cancel ? null : (
          <>
            <button
              type="button"
              className="btn glass-thin"
              onClick={() => downloadIcs(`นัดหมาย-${event.date}`, [cal], event.title)}
            >
              ไฟล์ .ics
            </button>
            <a className="btn solid btn-solid" href={gcalUrl(cal)} target="_blank" rel="noreferrer">
              เพิ่มลง Google Calendar
            </a>
          </>
        )
      }
    >
      <span
        className="inline-flex items-center gap-1.5 rounded-[20px] px-[11px] py-1 text-[12px] font-bold"
        style={{ color: kind.dot, background: `color-mix(in srgb, ${kind.dot} 12%, transparent)` }}
      >
        <i aria-hidden="true" className="size-[7px] rounded-full" style={{ background: kind.dot }} />
        {kind.label}
      </span>

      <dl className="mt-4 flex flex-col gap-3.5">
        <Kv k="วันที่" v={end > event.date ? `${thaiDate(event.date)} – ${thaiDate(end)}` : longDate(event.date)} />
        <Kv k="เวลา" v={event.from ? `${event.from} – ${event.to} น.` : "ทั้งวัน"} />
        <Kv k="สถานที่หรือลิงก์" v={event.place || "ไม่ระบุสถานที่"} />
        {project && <Kv k="โปรเจค" v={project.name || project.cus} />}
        <Kv
          k="ผู้เข้าร่วม"
          v={event.who.map(nameOf).join("\n") || "ไม่ระบุ"}
        />
        <Kv k="ผู้ตั้งนัด" v={(event.by && BY_LABEL[event.by]) || "ผู้จัดการโครงการ"} />
        {note?.trim() && <Kv k="บันทึก" v={note} />}
        {editLines.length > 0 && <Kv k="แก้ล่าสุด" v={editLines.join(NEWLINE)} />}
        {event.cancel && (
          <Kv k="ยกเลิกแล้ว" v={`${event.cancel.by} · ${event.cancel.at}${event.cancel.why ? `\n${event.cancel.why}` : ""}`} />
        )}
      </dl>
    </Sheet>
  );
}

function Kv({ k, v }: { k: string; v: string }) {
  return (
    <div>
      <dt className="text-[11.5px] text-muted-foreground">{k}</dt>
      {/* ผู้เข้าร่วมหลายคนขึ้นบรรทัดละคน อ่านง่ายกว่าเรียงต่อกันด้วยจุด */}
      <dd className="mt-[3px] text-[14px] leading-relaxed font-medium whitespace-pre-line">{v}</dd>
    </div>
  );
}
