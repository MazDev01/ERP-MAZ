import "server-only";

import { adminSupabase } from "./server";
import { hasPush, pushToEmployees, type PushResult } from "./push";

/*
 * สุ่มเตือนถ่ายเซลฟี่ยืนยันระหว่างทำโอที (เจ้าของสั่ง · รอบที่ 353)
 *
 * ฐานข้อมูลเป็นนาฬิกาและเป็นคนสุ่ม: pg_cron เรียก ot_selfie_tick() ทุกนาที
 * มันวางคิว (ot_selfie_plan) ปิดคิวที่พลาด แล้วถ้ามีใครถึงคิว (ot_selfie_due)
 * จึงยิงมาที่ /api/push/hook (kind = ot_selfie_tick) ให้ไฟล์นี้เป็นคนส่ง
 *
 * เวลาสุ่มตัดสินฝั่งเซิร์ฟเวอร์ทั้งหมด ฝั่งนี้ไม่รู้ล่วงหน้า มีหน้าที่แต่งข้อความกับส่ง
 * ส่งแล้วจองคิวด้วย ot_selfie_claim กันเตือนซ้ำ (หนึ่งคิวเตือนครั้งเดียว)
 */

type DueRow = {
  prompt_id: string;
  employee_id: string;
  ot_id: string;
  seq: number;
};

export async function notifyOtSelfieDue(): Promise<PushResult> {
  if (!hasPush) return { ok: false, reason: "no_push" };
  const sv = adminSupabase();
  if (!sv) return { ok: false, reason: "no_backend" };

  const { data, error } = await sv.rpc("ot_selfie_due");
  if (error) return { ok: false, reason: error.message };
  const rows = (data ?? []) as DueRow[];
  if (rows.length === 0) return { ok: true, sent: 0 };

  let sent = 0;
  for (const row of rows) {
    /* จองก่อนส่ง — ยิงซ้อนกันสองรอบก็มีคนเดียวที่ส่งได้ */
    const { data: got } = await sv.rpc("ot_selfie_claim", { p_prompt: row.prompt_id });
    if (got !== true) continue;

    const first = row.seq === 0;
    const res = await pushToEmployees([row.employee_id], {
      id: `ot-selfie-${row.prompt_id}`,
      url: "/ot?selfie=" + row.prompt_id,
      title: first ? "ถ่ายเซลฟี่เริ่มโอที" : "ถึงเวลาถ่ายเซลฟี่ยืนยัน",
      body: first
        ? "เปิดกล้องหน้าถ่ายเซลฟี่รูปแรก — เป็นจุดตั้งต้นของรอบนี้"
        : "เปิดกล้องหน้าถ่ายเซลฟี่ภายใน 10 นาที ไม่งั้นจะติดธงว่าพลาด",
      tag: `maz-ot-selfie-${row.prompt_id}`,
      level: "late" as const,
      event: undefined,
      vibrate: [120, 60, 120],
      requireInteraction: true,
    });
    if (res.ok) sent += res.sent ?? 1;
  }
  return { ok: true, sent };
}
