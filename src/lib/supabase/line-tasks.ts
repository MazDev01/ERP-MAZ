import "server-only";

import { lineOf, lineReady, lineSay, mentionLine, type Mentionee } from "../line/send";
import { adminSupabase } from "./server";
import { APP_URL } from "../app-url";

/*
 * เตือนงานที่เลยกำหนดเข้ากลุ่ม LINE (รอบที่ 263)
 *
 * ทีมสรุป 4 ธ.ค. 2569 ว่างานเลยกำหนดให้แท็กคนที่เกี่ยวข้อง รวมเฮียกับ GM
 * ฐานข้อมูลเป็นคนปลุก (cron task_due_tick) แล้วยิงเข้า /api/push/hook เหมือนนาฬิกาตอกบัตร
 * จึงเตือนได้แม้ไม่มีใครเปิดเว็บทิ้งไว้
 *
 * ส่งเป็นข้อความเดียวรวมทุกงาน ไม่ใช่ข้อความละงาน ไม่งั้นกลุ่มจะรกจนไม่มีใครอ่าน
 */

type Overdue = {
  task_id: string;
  pj: string;
  customer: string;
  task_name: string;
  due: string;
  over_days: number;
  whos: string[];
};

export type TaskDueResult = { ok: true; tasks: number } | { ok: false; reason: string };

/** เฮียกับ GM ต้องเห็นทุกครั้ง ไม่ว่างานจะเป็นของใคร */
const WATCH_POS = ["ceo", "gm"];

export async function notifyTaskDue(): Promise<TaskDueResult> {
  const sb = adminSupabase();
  if (!sb) return { ok: false, reason: "no_backend" };

  const { data, error } = await sb.rpc("task_overdue");
  if (error) return { ok: false, reason: error.message };
  const rows = (data ?? []) as Overdue[];
  if (rows.length === 0) return { ok: true, tasks: 0 };

  /*
   * ยังไม่ได้ต่อ LINE ก็ไม่ต้องลงบันทึกว่าเตือนแล้ว
   * ไม่งั้นวันที่ต่อเสร็จ งานค้างพวกนี้จะเงียบไปเพราะถูกทำเครื่องหมายไปแล้ว
   */
  if (!lineReady()) return { ok: false, reason: "no_token" };

  /* รหัสพนักงานที่ต้องแท็ก = คนรับผิดชอบงานที่ค้าง + เฮีย + GM */
  const codes = new Set<string>();
  for (const r of rows) for (const w of r.whos) if (w) codes.add(w);

  const { data: emps } = await sb
    .from("employees")
    .select("id, emp_no, nick, first_name, pos_key, position, status")
    .eq("status", "active");
  const people = (emps ?? []) as {
    id: string;
    emp_no: string;
    nick: string | null;
    first_name: string | null;
    pos_key: string | null;
    position: string | null;
  }[];
  for (const p of people) {
    const pos = p.pos_key || p.position || "";
    if (WATCH_POS.includes(pos)) codes.add(p.emp_no);
  }

  const wanted = people.filter((p) => codes.has(p.emp_no));
  const line = await lineOf(wanted.map((p) => p.id));
  const who: Mentionee[] = wanted
    .map((p) => ({ name: (p.nick || p.first_name || p.emp_no).trim(), lineUserId: line[p.id] ?? null }))
    .filter((p) => p.name);

  const nameOf = new Map(people.map((p) => [p.emp_no, (p.nick || p.first_name || p.emp_no).trim()]));
  const lines = rows.map((r) => {
    const owners = r.whos.map((w) => nameOf.get(w) ?? w).filter(Boolean).join(" ");
    const where = [r.customer, r.pj].filter(Boolean).join(" · ");
    return `• ${r.task_name}${where ? ` (${where})` : ""} — เลยกำหนด ${r.over_days} วัน${owners ? ` · ${owners}` : " · ยังไม่มีผู้รับผิดชอบ"}`;
  });

  const head = `งานเลยกำหนด ${rows.length} งาน`;
  const tail = mentionLine(who);
  const text = `${head}\n${lines.join("\n")}${tail ? `\nถึง: ${tail}` : ""}\n${APP_URL}/pm/projects`;

  const sent = await lineSay(text, who);
  if (!sent.ok) return { ok: false, reason: sent.reason };

  /* ลงบันทึกหลังส่งสำเร็จเท่านั้น ส่งไม่ออกต้องได้เตือนใหม่พรุ่งนี้ */
  await sb.rpc("task_due_done", { p_tasks: rows.map((r) => r.task_id) });
  return { ok: true, tasks: rows.length };
}
