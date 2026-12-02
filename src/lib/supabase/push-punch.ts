import "server-only";

import { adminSupabase } from "./server";
import { hasPush, pushToEmployees, type PushResult } from "./push";

/*
 * เตือนลงเวลาเข้า-ออกงานเข้าเครื่องจริง (ATT-P20 · เจ้าของสั่ง 2 ธ.ค. 2569)
 *
 * ฐานข้อมูลเป็นนาฬิกา: pg_cron เรียก punch_tick() ทุกนาที ถ้ามีคนถึงคิว
 * จึงยิงมาที่ /api/push/hook (kind = punch_tick) แล้วไฟล์นี้เป็นคนส่ง
 *
 * ใครถึงคิวอะไร ฐานข้อมูลตัดสินเอง (punch_due) เพราะกะ ใบลา บัตรตอก
 * และค่าการแจ้งเตือนรายคนอยู่ที่นั่น ฝั่งนี้มีหน้าที่แต่งข้อความกับส่ง
 * ส่งแล้วจองคู่ (คน, วัน, เรื่อง) ไว้ด้วย punch_claim กันเตือนซ้ำรอบเดียวกัน
 */

type DueRow = {
  employee_id: string;
  kind: string;
  start_min: number;
  end_min: number;
  forgot_h: number | string;
  silent: boolean;
};

function hhmm(min: number) {
  const m = Math.max(0, Math.round(min));
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/** วันนี้ตามหน้าปัดไทย — คีย์ที่ใช้จองสิทธิ์ส่งต้องเป็นวันเดียวกับที่ฐานข้อมูลคิด */
function todayBkk() {
  return new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
}

/** ข้อความของแต่ละเรื่อง — ตรงกับที่หน้าจอสัญญาไว้ว่าจะเตือน */
function payloadOf(row: DueRow, day: string) {
  const start = hhmm(row.start_min);
  const end = hhmm(row.end_min);
  const base = { url: "/", silent: row.silent, event: undefined as undefined | "checkin" | "checkout" | "forgot" };

  if (row.kind.startsWith("checkin")) {
    const again = row.kind !== "checkin";
    return {
      ...base,
      title: again ? "ยังไม่ได้กดเข้างาน" : "ถึงเวลาเข้างานแล้ว",
      body: `กะวันนี้เริ่ม ${start} น. — กดเข้างานที่หน้าเวลาทำงาน`,
      tag: `maz-checkin-${day}`,
      level: again ? ("late" as const) : ("soon" as const),
      event: "checkin" as const,
      vibrate: [120, 60, 120],
      renotify: again,
    };
  }
  if (row.kind === "checkout") {
    return {
      ...base,
      title: "ถึงเวลาเลิกงานแล้ว",
      body: `กะวันนี้เลิก ${end} น. — อย่าลืมกดออกงาน`,
      tag: `maz-checkout-${day}`,
      level: "soon" as const,
      event: "checkout" as const,
    };
  }
  const h = Number(row.forgot_h) || 0;
  return {
    ...base,
    title: "ยังไม่ได้กดออกงาน",
    body: `เลิกงาน ${end} น. มาแล้ว ${h} ชม. ระบบยังไม่เห็นการกดออกงานของวันนี้`,
    tag: `maz-forgot-${day}`,
    level: "late" as const,
    event: "forgot" as const,
    requireInteraction: true,
  };
}

/** ส่งทุกรายการที่ถึงคิวแล้ว — ตอบจำนวนที่ส่งถึงเครื่องได้จริง */
export async function notifyPunchDue(): Promise<PushResult> {
  if (!hasPush) return { ok: false, reason: "no_push" };
  const sv = adminSupabase();
  if (!sv) return { ok: false, reason: "no_backend" };

  const { data, error } = await sv.rpc("punch_due");
  if (error) return { ok: false, reason: error.message };
  const rows = (data ?? []) as DueRow[];
  if (rows.length === 0) return { ok: true, sent: 0 };

  const day = todayBkk();
  let sent = 0;
  for (const row of rows) {
    /* จองก่อนส่ง — ยิงซ้อนกันสองรอบก็มีคนเดียวที่ส่งได้ */
    const { data: got } = await sv.rpc("punch_claim", {
      p_emp: row.employee_id,
      p_date: day,
      p_kind: row.kind,
    });
    if (got !== true) continue;
    const res = await pushToEmployees([row.employee_id], {
      id: `${row.kind}-${row.employee_id}-${day}`,
      ...payloadOf(row, day),
    });
    if (res.ok) sent += res.sent ?? 1;
  }
  return { ok: true, sent };
}
