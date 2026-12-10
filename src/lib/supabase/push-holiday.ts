import "server-only";

import { adminSupabase } from "./server";
import { hasPush, pushToEmployees, type PushResult } from "./push";

/*
 * เตือนฝ่ายบุคคลให้ลงวันหยุดของปีหน้า (รอบที่ 300)
 *
 * ทำไมต้องมี — สูตรเงินเดือนนับวันทำงานจากตาราง holidays ถ้าปีหน้ายังไม่มีวันหยุด
 * วันที่ 1 ม.ค. จะกลายเป็นวันทำการ ค่าล่วงเวลาวันนั้นคิด ×1.5 แทน ×3
 * และใบลาที่คร่อมปีจะกินสิทธิ์เกินจริง เส้นตายคือ 31 ธ.ค.
 *
 * ฐานข้อมูลเป็นนาฬิกา: pg_cron เรียก holiday_year_tick() วันละครั้ง
 * ถ้าถึง 1 ธ.ค. แล้วปีหน้ายังว่าง จึงยิงมาที่ /api/push/hook (kind = holiday_year)
 * ฝั่งนี้มีหน้าที่หาว่าใครคือฝ่ายบุคคล แต่งข้อความ แล้วส่ง
 */

type DueRow = { year_ce: number; year_be: number; days_left: number | string };

/** วันนี้ตามหน้าปัดไทย — ใช้เป็นป้ายกันเตือนซ้ำในวันเดียวกัน */
function todayBkk() {
  return new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
}

export async function notifyHolidayYear(): Promise<PushResult> {
  if (!hasPush) return { ok: false, reason: "no_push" };
  const sv = adminSupabase();
  if (!sv) return { ok: false, reason: "no_backend" };

  const { data, error } = await sv.rpc("holiday_year_due");
  if (error) return { ok: false, reason: error.message };
  const rows = (data ?? []) as DueRow[];
  if (rows.length === 0) return { ok: true, sent: 0 };
  const due = rows[0];

  /* ฝ่ายบุคคลคือคนที่ต้องลงวันหยุด — หาจากบทบาทในทะเบียนบัญชี ไม่ใช่รายชื่อที่เขียนไว้เอง */
  const { data: accs, error: accErr } = await sv
    .from("user_accounts")
    .select("employee_id, roles, status")
    .contains("roles", ["hr"]);
  if (accErr) return { ok: false, reason: accErr.message };
  const who = (accs ?? [])
    .filter((a) => a.status === "active" && a.employee_id)
    .map((a) => a.employee_id as string);
  if (who.length === 0) return { ok: true, sent: 0 };

  const left = Number(due.days_left) || 0;
  const day = todayBkk();
  const res = await pushToEmployees(who, {
    id: `holiday-year-${due.year_be}-${day}`,
    title: `ยังไม่ได้ลงวันหยุดปี ${due.year_be}`,
    body:
      left > 0
        ? `เหลือ ${left} วันก่อนขึ้นปีใหม่ — ไม่ลงไว้ 1 ม.ค. จะถูกนับเป็นวันทำการ และค่าล่วงเวลาวันนั้นคิดผิด`
        : `ขึ้นปีใหม่แล้วแต่ยังไม่มีวันหยุดปี ${due.year_be} ในระบบ — วันหยุดนักขัตฤกษ์จะถูกนับเป็นวันทำการ`,
    tag: `maz-holiday-year-${due.year_be}`,
    level: left > 7 ? "soon" : "late",
    url: "/admin/settings?s=holidays",
    requireInteraction: left <= 7,
    renotify: true,
  });
  return res.ok ? { ok: true, sent: res.sent ?? who.length } : res;
}
