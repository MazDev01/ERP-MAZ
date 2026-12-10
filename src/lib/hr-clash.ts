/*
 * ลาแล้วแต่มีตอกบัตร — ตัวหาวันที่สองอย่างนี้ขัดกันเอง (รอบที่ 296)
 *
 * ที่มา: เทียบ ERP_Test กับ main (Issue #1) เจอว่าของเดิมมีตัวเตือนนี้ (lib/hr-clash.ts)
 * แต่ main ไม่มี · ตัวตรวจเวลาของระบบจัดการ "ลาแล้วไม่ถือว่าสาย" ไว้แล้ว (รอบที่ 260)
 * แต่ไม่มีใครบอกฝ่ายบุคคลว่า "วันนี้ลาเต็มวัน แล้วทำไมมีตอกบัตร"
 *
 * วันที่ขัดกันเองหมายถึงมีอย่างน้อยหนึ่งอย่างผิด
 *   - มาทำงานจริง แต่ใบลายังถูกหักสิทธิ์ (พนักงานเสียวันลาฟรี)
 *   - หรือไม่ได้มา แต่มีคนตอกบัตรให้ (เรื่องใหญ่กว่า)
 * ฝ่ายบุคคลต้องเห็นก่อนปิดรอบเวลา เพราะปิดแล้วแก้ไม่ได้
 *
 * ตัวนี้เป็น "คำเตือน" ไม่ใช่ด่าน — ไม่ห้ามปิดรอบ แค่บอกให้ไปดูก่อน
 * เขียนเป็นฟังก์ชันล้วน ไม่พึ่ง React หรือฐานข้อมูล จะได้ทดสอบตรง ๆ ได้
 */

/** ใบลาเท่าที่ตัวตรวจต้องใช้ — รับได้ทั้งของในเครื่องและของฐานข้อมูล */
export type ClashLeave = {
  id: string;
  /** yyyy-mm-dd */
  date: string;
  /** yyyy-mm-dd — ใบวันเดียวใส่เท่ากับ date */
  toDate: string;
  status: string;
  /** ลาครึ่งวันหรือลาเป็นชั่วโมงไม่นับว่าขัดกัน เพราะวันนั้นต้องมาทำงานอีกครึ่ง */
  half?: "morning" | "afternoon";
  hours?: number;
  type?: string;
  no?: string;
};

/** การตอกบัตรเท่าที่ตัวตรวจต้องใช้ */
export type ClashPunch = {
  /** "in" เท่านั้นที่บอกว่ามาทำงาน */
  type: string;
  /** วันทำงานที่ใบนี้ผูกไว้ (yyyy-mm-dd) — งานข้ามคืนใช้วันเข้างาน · ไม่มีค่าคือใบเก่าก่อนมีช่องนี้ */
  workDate?: string;
  /** เวลาเต็มไว้โชว์ให้ฝ่ายบุคคลดู */
  at?: string;
};

export type LeaveClash = {
  /** รหัสพนักงานในชุดข้อมูลที่ส่งมา (emp id หรือ role key) */
  who: string;
  /** yyyy-mm-dd ของวันที่ขัดกัน */
  date: string;
  leaveId: string;
  leaveNo?: string;
  leaveType?: string;
  /** จำนวนครั้งที่ตอกบัตรเข้าในวันนั้น */
  punches: number;
  /** เวลาตอกบัตรเข้าครั้งแรกของวันนั้น */
  firstAt?: string;
};

/** ทุกวันในช่วงของใบลา (รวมวันสุดท้าย) */
function daysOf(from: string, to: string): string[] {
  const out: string[] = [];
  if (!from) return out;
  const end = to && to >= from ? to : from;
  for (let d = new Date(`${from}T00:00:00`); ; d.setDate(d.getDate() + 1)) {
    const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    out.push(iso);
    if (iso >= end || out.length > 400) break;
  }
  return out;
}

/** ใบนี้ทำให้ "ไม่ต้องมาทำงานทั้งวัน" ไหม — ครึ่งวันและลาเป็นชั่วโมงไม่นับ */
export function isFullDayLeave(l: ClashLeave) {
  return l.status === "approved" && !l.half && !(typeof l.hours === "number" && l.hours > 0);
}

/**
 * หาวันที่ลาเต็มวันแต่มีตอกบัตรเข้า ของคนคนเดียว
 * เรียงตามวันที่ ไม่ซ้ำวัน
 */
export function leaveClashesOf(who: string, leaves: ClashLeave[], punches: ClashPunch[]): LeaveClash[] {
  const inByDay = new Map<string, ClashPunch[]>();
  for (const p of punches) {
    if (p.type !== "in" || !p.workDate) continue;
    inByDay.set(p.workDate, [...(inByDay.get(p.workDate) ?? []), p]);
  }
  if (inByDay.size === 0) return [];

  const seen = new Set<string>();
  const out: LeaveClash[] = [];
  for (const l of leaves) {
    if (!isFullDayLeave(l)) continue;
    for (const day of daysOf(l.date, l.toDate)) {
      const hit = inByDay.get(day);
      if (!hit || seen.has(day)) continue;
      seen.add(day);
      const first = [...hit].sort((a, b) => String(a.at ?? "").localeCompare(String(b.at ?? "")))[0];
      out.push({
        who,
        date: day,
        leaveId: l.id,
        leaveNo: l.no,
        leaveType: l.type,
        punches: hit.length,
        firstAt: first?.at,
      });
    }
  }
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * หาทุกคนในชุดข้อมูลที่แยกตามคน
 * ใส่ month ("yyyy-mm") เพื่อดูเฉพาะรอบนั้น — ไม่ใส่คือดูทั้งหมดเท่าที่มี
 */
export function leaveClashes(
  leaveByWho: Record<string, ClashLeave[]>,
  punchByWho: Record<string, ClashPunch[]>,
  month?: string,
): LeaveClash[] {
  const out: LeaveClash[] = [];
  for (const who of Object.keys(leaveByWho)) {
    const hits = leaveClashesOf(who, leaveByWho[who] ?? [], punchByWho[who] ?? []);
    for (const h of hits) if (!month || h.date.startsWith(month)) out.push(h);
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.who.localeCompare(b.who));
}
